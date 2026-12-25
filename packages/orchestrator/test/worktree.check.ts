import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { repository, seed } from './repository';
import { WorktreeManager, strategy } from '../src/worktree';
import { readDurableRecord } from '@specpilot/core-runtime';
test('worktree: two isolated branches, sandbox bootstrap, preview ports, conflict and recovery', async (c) => {
  const f = repository(),
    m = new WorktreeManager(f.db, f.root, 'test-token');
  c.after(async () => {
    await m.close();
    f.db.close();
  });
  assert.equal(strategy(f.workingDir, { feature: true }), 'isolated');
  assert.equal(strategy(f.workingDir, { concurrent: true, readOnly: true }), 'direct');
  const [a, b] = await Promise.all(
    [1, 2].map(() =>
      m.create(f.graphId, f.workingDir, {
        bootstrap: { command: process.execPath, args: ['-e', "require('fs').writeFileSync('boot','ok')"] },
      }),
    ),
  );
  assert.notEqual(a.port, b.port);
  assert.notEqual(a.branch, b.branch);
  for (const t of [a, b]) assert.equal(m.get(t.id).branch, 'specpilot/' + t.id);
  f.db.prepare('UPDATE worktrees SET branch=? WHERE id=?').run('codex/' + a.id, a.id);
  assert.throws(() => m.get(a.id), /失效/);
  f.db.prepare('UPDATE worktrees SET branch=? WHERE id=?').run(a.branch, a.id);
  const groups: number[] = [];
  for (const t of [a, b]) {
    assert.equal(readFileSync(join(t.path, 'boot'), 'utf8'), 'ok');
    writeFileSync(join(t.path, 'same.txt'), t.id);
    const url = await m.preview(t.id, {
      command: process.execPath,
      args: [
        '-e',
        "require('http').createServer((q,r)=>r.end(process.env.PORT)).listen(+process.env.PORT,'127.0.0.1')",
      ],
    });
    let value = '';
    for (let i = 0; i < 60 && !value; i++) {
      await wait(50);
      value = await fetch(url)
        .then((r) => r.text())
        .catch(() => '');
    }
    assert.equal(value, String(t.port));
    groups.push(readDurableRecord(JSON.parse(m.get(t.id).handle!))!.taskContextProcessGroup!);
  }
  assert.ok(!existsSync(join(f.workingDir, 'same.txt')));
  const one = await m.merge(a.id, m.fingerprint(a.id));
  assert.equal(one.conflicts.length, 0);
  const two = await m.merge(b.id, m.fingerprint(b.id));
  assert.ok(two.conflicts.includes('same.txt'));
  assert.equal(readFileSync(join(f.workingDir, 'same.txt'), 'utf8'), a.id);
  m.prepareResolution(b.id);
  writeFileSync(join(b.path, 'same.txt'), 'resolved');
  await m.merge(b.id, m.fingerprint(b.id));
  assert.equal(readFileSync(join(f.workingDir, 'same.txt'), 'utf8'), 'resolved');
  assert.equal(m.list().length, 0);
  for (const group of groups) assert.throws(() => process.kill(-group, 0), { code: 'ESRCH' });
  console.log({ ports: [a.port, b.port], conflicts: two.conflicts, groups });
});

test('pnpm bootstrap is opt-in; explicit failure discards the worktree', async (t) => {
  const f = repository();
  const m = new WorktreeManager(f.db, f.root, 'test-token');
  const old = process.env.PATH;
  t.after(async () => {
    process.env.PATH = old;
    await m.close();
    f.db.close();
  });
  writeFileSync(join(f.workingDir, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
  seed(f.workingDir, 'pnpm-lock.yaml');
  writeFileSync(join(f.base, 'corepack'), '#!/bin/sh\necho "$*" > boot\n', { mode: 0o700 });
  process.env.PATH = f.path;
  const plain = await m.create(f.graphId, f.workingDir);
  assert(!existsSync(join(plain.path, 'boot')));
  await m.discard(plain.id);
  const opted = await m.create(f.graphId, f.workingDir, { bootstrap: true });
  assert.equal(readFileSync(join(opted.path, 'boot'), 'utf8').trim(),
    'pnpm install --offline --frozen-lockfile --ignore-scripts');
  await m.discard(opted.id);
  await assert.rejects(m.create(f.graphId, f.workingDir, {
    bootstrap: { command: process.execPath, args: ['-e', 'process.exit(1)'] },
  }), /离线初始化失败/);
  assert.equal(m.list().length, 0);
});
