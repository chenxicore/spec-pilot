import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync, readFileSync, symlinkSync } from 'node:fs';
import { repository } from './repository';
import { Memory, reanchor, drift, conventions } from '../src/memory';
import { WorktreeManager } from '../src/worktree';
test('compaction, scope and atomic rollback invalidate every old thread', async (c) => {
  const f = repository(),
    m = new Memory(f.db, 'long-token'),
    trees = new WorktreeManager(f.db, f.root, 'long-token');
  c.after(async () => {
    await trees.close();
    f.db.close();
  });
  const id = f.graphId,
    a = { goal: 'ok', lockedDecisions: 'a', outOfScope: 'auth/ db/**', exitCriteria: 'tests' };
  assert.throws(() => m.set(id, { ...a, goal: '长'.repeat(400) }));
  m.set(id, a);
  assert.deepEqual(m.get(id), a);
  assert.equal(reanchor(500, 10000, 2000, 2), true);
  assert.equal(reanchor(700, 1000, 500, 7), false);
  assert.equal(reanchor(701, 1000, 500, 7), true);
  assert.equal(reanchor(500, 1000, 500, 8), true);
  assert.ok(drift(['auth/key.ts'], a) && drift(['db/data.ts'], a));
  assert.ok(drift(Array(16).fill('x'), a));
  assert.equal(drift(['lib/a.ts'], a), false);
  const t = await trees.create(id, f.workingDir);
  const path = join(t.path, 'a.txt');
  writeFileSync(path, 'good');
  const good = trees.fingerprint(t.id);
  writeFileSync(path, 'bad');
  const bad = trees.fingerprint(t.id);
  f.db
    .prepare(
      "INSERT INTO role_threads(graphId,roleId,provider,sessionId) VALUES(?,'execution','codex','old')",
    )
    .run(id);
  assert.throws(() =>
    m.restore(trees, id, t.id, bad, good, () => {
      throw Error('rollback');
    }),
  );
  assert.equal(readFileSync(path, 'utf8'), 'bad');
  m.restore(trees, id, t.id, bad, good, () => {});
  assert.equal(readFileSync(path, 'utf8'), 'good');
  assert.equal(f.db.prepare('SELECT status FROM role_threads').get()?.status, 'dirty');
  assert.throws(() => m.restore(trees, id, t.id, bad, good, () => {}));
  await trees.discard(t.id);
  const note = { name: 'AGENTS.md', text: 'use pnpm' };
  assert.match(conventions(f.workingDir, 'long-token', note)[0].text, /use pnpm/);
  symlinkSync('AGENTS.md', join(f.workingDir, 'CLAUDE.md'));
  assert.throws(() => conventions(f.workingDir, 'long-token', { ...note, name: 'CLAUDE.md' }));
});
