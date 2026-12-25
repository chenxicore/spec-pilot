import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync, symlinkSync, linkSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fixture } from '../../core-runtime/test/fixture';
import { startBridge } from '../src/index';
import { seed } from './repository';
import { git } from '../src/worktree/git';
import { providerUpdates } from '@specpilot/core-runtime';

test('live sources reject traversal, secrets, links, foreign trees and non-Git isolation', async (c) => {
  const f = fixture(),
    b = await startBridge(f.root);
  c.after(() => b.close());
  const { token, port } = b.config;
  const url = `http://127.0.0.1:${port}/api/`;
  const call = (path: string, body?: object) =>
    fetch(url + path, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const { id } = await (await call('workspaces', { path: f.workingDir })).json();
  const base = 'workspaces/' + id + '/';
  const turn = { workspaceId: id, id: randomUUID(), text: 'Hi' };
  assert.equal((await call('turns', { ...turn, isolation: 'worktree' })).status, 400);
  const p = (name: string) => join(f.workingDir, name);
  writeFileSync(p('before.txt'), token);
  seed(f.workingDir, 'before.txt');
  unlinkSync(p('before.txt'));
  writeFileSync(p('private.txt'), token);
  writeFileSync(p('.env'), 'private');
  writeFileSync(p('ok.txt'), 'public');
  symlinkSync(p('ok.txt'), p('link'));
  linkSync(p('private.txt'), p('hard'));
  for (const path of ['../x', '/etc/passwd', '.env', 'private.txt', 'link', 'hard', './ok.txt']) {
    assert.equal((await call(base + 'file?path=' + encodeURIComponent(path))).status, 400);
    assert.equal((await call('turns', { ...turn, references: [path] })).status, 400);
  }
  git(f.workingDir, ['add', 'ok.txt']);
  writeFileSync(p('ok.txt'), 'latest');
  for (const endpoint of ['tree', 'diff']) {
    const r = await call(base + endpoint);
    assert.equal(r.status, 200);
    const json = await r.text();
    assert.ok(json.includes('ok.txt'));
    for (const s of [token, 'before.txt', 'private.txt', '.env', '"link"', '"hard"'])
      assert.ok(!json.includes(s));
    if (endpoint === 'diff') assert.match(json, /\+latest/);
    assert.equal((await call(base + endpoint + '?treeId=' + randomUUID())).status, 400);
  }
  assert.equal((await call('providers/updates', { url: 'invalid' })).status, 400);
  const realFetch = globalThis.fetch;
  let hits = 0;
  c.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    if (input.startsWith(url)) return realFetch(input, init);
    assert.equal(new URL(input).host, 'registry.npmjs.org');
    hits++;
    throw Error('offline');
  });
  const updates = await call('providers/updates', {});
  assert.equal(updates.status, 200);
  const rows = await updates.json();
  assert.equal(hits, 3);
  assert.equal(rows.filter((r: { status: string }) => r.status === 'offline').length, 3);
  assert.equal(rows.find((r: { id: string }) => r.id === 'antigravity').status, 'manual');
});

test('read-only update check: fixed registry URLs, semver, manual and offline', async () => {
  const calls: string[] = [];
  const result = await providerUpdates(
    [
      { id: 'codex', version: '1.9.9' },
      { id: 'claude', version: '1.10.0-beta.1' },
    ],
    async (url, init) => {
      calls.push(String(url));
      assert.equal(new URL(String(url)).origin, 'https://registry.npmjs.org');
      assert.equal(init?.redirect, 'error');
      assert.ok(init?.signal);
      if (String(url).includes('opencode')) throw Error('offline');
      return Response.json({ version: '1.10.0' });
    },
  );
  assert.equal(calls.length, 3);
  assert.equal(result.find((r) => r.id === 'antigravity')?.status, 'manual');
  assert.equal(result.find((r) => r.id === 'opencode')?.status, 'offline');
  assert.equal(result.find((r) => r.id === 'codex')?.upgradeCommand, 'npm install -g @openai/codex@latest');
  assert.equal(result.filter((r) => r.updateAvailable).length, 2);
});
