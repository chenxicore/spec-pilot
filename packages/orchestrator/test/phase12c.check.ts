import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { agentCatalog, packageCommand } from '@specpilot/core-runtime';
import { agent, hostedAgent } from '../src/agents';
import { offlineCatalog } from './catalog-probe';
import { repository, seed } from './repository';
import { fixture } from '../../core-runtime/test/fixture';
import { startBridge } from '../src/index';
test('catalog is immutable; CLI cannot become ACP, override policy or pass sensitive argv', () => {
  const { db } = repository();
  try {
    assert.equal(new Set(agentCatalog.map((a) => a.id)).size, 33);
    assert.ok(agentCatalog.every((a) => Object.isFrozen(a)));
    assert.equal(agentCatalog.filter((a) => a.dual).length, 5);
    assert.deepEqual(packageCommand('codex', 'update'), ['npm', 'install', '-g', '@openai/codex@latest']);
    assert.equal(packageCommand('amp', 'install'), undefined);
    assert.throws(() => agent(db, 'gemini', { runMode: 'chat' }));
    assert.throws(() => agent(db, 'unknown', {}));
    for (const cliArgs of [
      ['--model', 'a;b'],
      ['--model', '$(id)'],
      ['--model', 'sk-' + 'a'.repeat(32)],
      ['-m', 'private-model'],
      ['--yolo'],
      ['--dangerously-skip-permissions'],
      ['--dangerously-bypass-approvals-and-sandbox'],
      ['--config', 'a'],
      ['run'],
    ])
      assert.throws(() => agent(db, 'codex', { cliArgs }, ['private-model']));
    const prefs = { enabled: true, model: 'fast', runMode: 'cli', cliArgs: ['--verbose'] };
    agent(db, 'codex', prefs);
    assert.deepEqual(agent(db, 'codex'), prefs);
    agent(db, 'codex', { enabled: false, runMode: 'cli' });
    assert.throws(() => hostedAgent(db, 'codex', []));
  } finally {
    db.close();
  }
});
test('isolated confirmed installer, redacted progress and cancellation, CLI worktree lifecycle', async (t) => {
  const f = fixture(),
    old = process.env.PATH;
  process.env.PATH = offlineCatalog(f.base);
  t.after(() => {
    process.env.PATH = old;
  });
  seed(f.workingDir);
  const b = await startBridge(f.root);
  t.after(() => b.close());
  async function call(path: string, body?: object, method = body ? 'POST' : 'GET', status = 200) {
    const res = await fetch('http://127.0.0.1:' + b.config.port + '/api/' + path, {
      method,
      headers: { authorization: 'Bearer ' + b.config.token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const row = await res.json();
    assert.equal(res.status, status, JSON.stringify(row).slice(0, 240));
    return row;
  }
  const workspaceId = (await call('workspaces', { path: f.workingDir })).id;
  writeFileSync(join(f.workingDir, 'npm'), '#!/bin/sh\nexit 9\n', { mode: 0o700 });
  process.env.PATH = f.workingDir + ':' + process.env.PATH;
  const path = 'providers/gemini/install',
    ok = { confirmed: true };
  for (const body of [{}, { confirmed: false }, { ...ok, args: ['x'] }, { ...ok, command: 'x' }])
    await call(path, body, 'POST', 400);
  await call('providers/grok/install', ok, 'POST', 400);
  await call('providers/gemini/update', ok, 'POST', 400);
  const hold = join(f.base, 'hold');
  writeFileSync(hold, '');
  async function poll(id: string, check: (r: any) => boolean) {
    for (let i = 0; i < 160; i++) {
      const r = await call('provider-jobs/' + id);
      if (check(r)) return r;
      await wait(45);
    }
    assert.fail('installer timeout');
  }
  const first = await call(path, ok);
  const progress = await poll(first.id, (r) => r.log.includes('OFFLINE'));
  assert.doesNotMatch(progress.log, /sk-a/);
  await call(path, ok, 'POST', 400);
  await call('provider-jobs/' + first.id, undefined, 'DELETE');
  assert.equal((await call('provider-jobs/' + first.id)).status, 'cancelled');
  unlinkSync(hold);
  for (const action of ['install', 'update']) {
    const { id } = await call('providers/gemini/' + action, ok);
    const r = await poll(id, (r) => r.status !== 'running');
    assert.equal(r.status, 'done', r.log);
    assert.equal(r.log.includes('@latest'), action === 'update');
  }
  const rows = await call('providers');
  const a = rows.find((x: any) => x.id === 'gemini');
  assert.equal(a.version, '1.2.3');
  assert.equal(a.selectable, false);
  assert.equal(a.runMode, 'cli');
  assert.equal(rows.find((x: any) => x.id === 'codex').runMode, 'chat');
  assert.deepEqual(hostedAgent(b.runner.db, 'claude-teams', []).env, {
    CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1',
  });
  await call('providers/gemini', { model: 'fast', cliArgs: ['--verbose'] }, 'PATCH');
  const input = { workspaceId, agentId: 'gemini', isolation: 'worktree' };
  await call('terminal', { ...input, env: {} }, 'POST', 400);
  const s = await call('terminal', input);
  assert.notEqual(s.cwd, f.workingDir);
  assert.equal(s.cwd, b.runner.trees.get(s.treeId).path);
  await call('terminal', input, 'POST', 400);
  const term = 'terminal/' + s.id;
  await call(term, { input: 'write' });
  for (let i = 0; i < 100 && !existsSync(join(s.cwd, 'hosted.txt')); i++) await wait(50);
  assert.equal(readFileSync(join(s.cwd, 'hosted.txt'), 'utf8'), 'PTY_FILE_OK');
  assert.ok(!existsSync(join(f.workingDir, 'hosted.txt')));
  assert.match((await call(term)).text, /--verbose --model fast/);
  const discard = 'graphs/' + s.graphId + '/discard-cli',
    body = { ...ok, tree: s.treeId };
  await call(discard, body, 'POST', 400);
  await call(term, undefined, 'DELETE');
  for (const p of [s.pid, -s.pid, -s.group]) assert.throws(() => process.kill(p, 0), { code: 'ESRCH' });
  const next = await call('terminal', { ...input, graphId: s.graphId });
  assert.equal(next.cwd, s.cwd);
  await call('terminal/' + next.id, undefined, 'DELETE');
  await call(discard, body);
  assert.ok(!existsSync(s.cwd));
});

test('a short-lived hosted CLI permits late geometry only, preserves output and drains', async (t) => {
  const f = fixture(),
    old = process.env.PATH;
  process.env.PATH = offlineCatalog(f.base);
  t.after(() => {
    process.env.PATH = old;
  });
  writeFileSync(join(f.base, 'codex'), '#!/bin/sh\necho SHORT_OUTPUT\n', { mode: 0o700 });
  const b = await startBridge(f.root);
  t.after(() => b.close());
  const workspaceId = crypto.randomUUID();
  b.runner.db.prepare('INSERT INTO workspaces(id,path) VALUES(?,?)').run(workspaceId, f.workingDir);
  agent(b.runner.db, 'codex', { runMode: 'cli', cliArgs: ['--version'] });
  const session = await b.runner.openTerminal({ agentId: 'codex', workspaceId });
  const terminal = b.runner.terminals.get(session.id);
  for (let i = 0; i < 120 && !terminal.exited; i++) await wait(40);
  assert.ok(terminal.exited);
  assert.match(terminal.read().text!, /SHORT_OUTPUT/);
  terminal.send({ rows: 25, cols: 80 });
  assert.throws(() => terminal.send({ rows: 25, cols: 80, data: 'bad' }));
  assert.throws(() => terminal.send({ input: 'pwd' }));
  for (const pid of [session.pid, -session.pid, -session.group])
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});
