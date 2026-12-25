import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { repository } from './repository';
import { Terminals } from '../src/terminal';
test('PTY is interactive, scoped, resized, redacted, drained on close and shutdown', async (c) => {
  const f = repository(),
    sessions = new Terminals(f.root, 'test-token');
  c.after(async () => {
    await sessions.shutdown();
    f.db.close();
  });
  for (const close of [true, false]) {
    const { id, pid, group } = await sessions.open(f.workingDir, f.workingDir);
    const t = sessions.get(id);
    assert.ok(sessions.busy(f.workingDir));
    for (let i = 0; i < 80 && !t.read().text; i++) await wait(25);
    assert.throws(() => t.send({ input: 'test-token' }));
    assert.throws(() => t.send({ data: 'test-token' }));
    t.send({ data: '\x7f\x1b[A' });
    t.send({ rows: 37, cols: 96 });
    t.send({ input: "pwd; stty size; printf 's''k-'; printf '%032d\\n' 7; printf 'R''EADY\\n'; sleep 45" });
    for (let i = 0; i < 120 && !t.read().text?.includes('READY'); i++) await wait(30);
    const text = t.read().text!;
    assert.ok(text.includes(f.workingDir), text);
    assert.match(text, /37 96/);
    assert.match(text, /READY/);
    assert.doesNotMatch(text, /sk-/);
    if (process.platform === 'darwin') assert.doesNotMatch(text, /no job control/);
    t.send({ signal: 'interrupt' });
    await wait(80);
    t.send({ input: "printf 'AFTER_''CTRL_C\\n'" });
    for (let i = 0; i < 120 && !t.read().text?.includes('AFTER_CTRL_C'); i++) await wait(30);
    assert.match(t.read().text!, /AFTER_CTRL_C/);
    if (close) await sessions.close(id);
    else await sessions.shutdown();
    for (const p of [pid, -group]) assert.throws(() => process.kill(p, 0), { code: 'ESRCH' });
    console.log({ pid, group, drained: true });
  }
});
import { feedback } from '../src/feedback';
test('diff notes carry paths, lines and signed snippets through shared checks', () => {
  const row = { file: 'src/a.ts', line: 1, snippet: '+const a=1', comment: '改名' };
  assert.deepEqual(JSON.parse(feedback([row, { ...row, line: 2 }], 'secret-value')), [
    row,
    { ...row, line: 2 },
  ]);
  for (const invalid of [
    { line: 0 },
    { file: '../a' },
    { comment: ' ' },
    { snippet: 'text' },
    { comment: 'secret-value' },
    { comment: 'sk-' + 'a'.repeat(32) },
  ])
    assert.throws(() => feedback([{ ...row, ...invalid }], 'secret-value'));
  assert.throws(() => feedback(Array(21).fill(row), 'secret-value'));
});
import { Runner } from '../src/runner';
import { randomUUID } from 'node:crypto';
test('registered workspace and live tree only, no cross-workspace or concurrent writes', async (c) => {
  const f = repository(),
    runner = new Runner(f.db, f.root, 'bridge-secret');
  c.after(async () => {
    await runner.close();
    f.db.close();
  });
  const workspaceId = randomUUID(),
    graphId = randomUUID();
  f.db.prepare("UPDATE workspaces SET path=? WHERE id='w'").run(f.base + '/unused');
  f.db.prepare('INSERT INTO workspaces(id,path) VALUES(?,?)').run(workspaceId, f.workingDir);
  f.db.prepare("INSERT INTO task_graphs(id,workspaceId,status) VALUES(?,?,'done')").run(graphId, workspaceId);
  const tree = await runner.trees.create(graphId, f.workingDir);
  assert.throws(() => runner.openTerminal({ workspaceId, path: f.base }));
  assert.throws(() => runner.openTerminal({ workspaceId, graphId: f.graphId, treeId: tree.id }));
  const { id, group } = await runner.openTerminal({ workspaceId, graphId, treeId: tree.id });
  const t = runner.terminals.get(id);
  await assert.rejects(() => runner.start({ workspaceId, id: randomUUID(), text: 'change' }), /关闭终端/);
  t.send({ input: 'pwd; echo ALIVE' });
  // The PTY can echo the command before pwd produces its result.
  const outputReady = () => t.read().text?.replaceAll('\r', '').includes(tree.path + '\nALIVE');
  for (let i = 0; i < 80 && !outputReady(); i++) await wait(25);
  assert.ok(outputReady());
  t.send({ input: 'exit' });
  for (let i = 0; i < 80 && !t.exited; i++) await wait(30);
  assert.equal(t.exited, true);
  assert.equal(runner.terminals.busy(f.workingDir), false);
  assert.throws(() => process.kill(-group, 0), { code: 'ESRCH' });
  await runner.terminals.close(id);
  await runner.trees.discard(tree.id);
  assert.throws(() => runner.openTerminal({ graphId }), /任务归属错误/);
  const fallback = await runner.openTerminal({});
  assert.ok(fallback.cwd.endsWith('/workspace'), fallback.cwd);
  const pt = runner.terminals.get(fallback.id);
  pt.send({ input: 'pwd; echo PLATFORM_OK' });
  for (let i = 0; i < 80 && !pt.read().text?.includes('PLATFORM_OK'); i++) await wait(25);
  assert.ok(pt.read().text?.includes(fallback.cwd));
  await runner.terminals.close(fallback.id);
  assert.throws(() => process.kill(-fallback.group, 0), { code: 'ESRCH' });
});
