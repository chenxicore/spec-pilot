import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixture } from '../../core-runtime/test/fixture';
import { seed } from './repository';
import { startBridge } from '../src/index';
import { searchHistory } from '../src/search';
import { cliKey } from '../src/discovery';

async function setup(t: TestContext, peer = false) {
  const f = fixture();
  if (peer) {
    const script = fileURLToPath(new URL('../../desktop/test/peer.mjs', import.meta.url));
    writeFileSync(join(f.base, 'codex'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  }
  seed(f.workingDir, 'fixture-behavior.json');
  const old = process.env.PATH;
  process.env.PATH = f.path;
  const bridge = await startBridge({ directory: f.root, port: 0 });
  t.after(async () => {
    await bridge.close();
    process.env.PATH = old;
  });
  const r = bridge.runner, db = r.db, token = bridge.config.token;
  const workspaceId = bridge.addWorkspace(f.workingDir).id;
  const api = (url: string, body?: object) => fetch('http://127.0.0.1:' + bridge.config.port + '/api/tasks/' + url, {
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    method: body ? 'POST' : 'GET', body: JSON.stringify(body),
  });
  async function turn(text: string, graphId?: string, isolation = 'direct') {
    const id = randomUUID();
    const g = String((await r.start({ workspaceId, id, text, graphId, isolation, provider: 'codex' })).graphId);
    await r.runs.get(g)!.done;
    const node = r.nodes(g).find(n => n.id === id)!;
    assert.equal(node.status, 'done');
    return node;
  }
  return { ...f, r, db, api, turn, token };
}

test('edit-turn: strict admission, fresh first turn, cascade, title, search, SSE and thread reset', async t => {
  const { r, db, api, turn, token } = await setup(t, true);
  const { id: nodeId, graphId: g } = await turn('First request 直连探针');
  const next = await turn('Later request 直连探针', g);
  db.prepare('UPDATE task_nodes SET reply=? WHERE id=?').run('FormerAnswer', next.id);
  assert.ok(searchHistory(db, { q: 'FormerAnswer' }, []).length);
  const old = db.prepare('SELECT max(seq) AS seq FROM events').get()!.seq;
  const edit = { nodeId, text: '  New request  ', mode: 'keep-files' };
  for (const invalid of [{ text: ' ' }, { text: token }, { text: cliKey(token) }, { mode: 'overwrite' },
    { nodeId: randomUUID() }, { admin: true }, { effort: 'xhigh' }]) {
    const result = await api(g + '/edit-turn', { ...edit, ...invalid });
    assert.equal(result.status, 400);
    assert.ok(!(await result.text()).includes(token));
  }
  assert.equal(r.nodes(g).length, 2);
  const impact = await api(g + '/edit-impact/' + nodeId);
  assert.equal(impact.status, 200);
  const info = await impact.json();
  assert.equal(info.targetTurns, 2);
  assert.equal(info.hasFileChanges, false);
  const frames: number[] = [];
  r.events.on('frame', (seq, data) => { if (JSON.parse(data).type === 'sidebar') frames.push(seq); });
  const result = await api(g + '/edit-turn', edit);
  assert.equal(result.status, 200, await result.text());
  assert.ok(frames[0] > Number(old));
  await assert.rejects(r.editTurn(g, { ...edit, nodeId: r.nodes(g)[0].id }));
  await r.runs.get(g)!.done;
  const nodes = r.nodes(g);
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].prompt, 'New request');
  assert.equal(nodes[0].status, 'done');
  assert.ok(nodes[0].reply);
  assert.notEqual(db.prepare('SELECT sessionId FROM task_nodes').get()?.sessionId, next.sessionId);
  assert.equal(db.prepare('SELECT title FROM task_graphs').get()?.title, 'New request');
  assert.equal(r.memory.get(g).goal, 'New request');
  assert.equal(searchHistory(db, { q: 'FormerAnswer' }, []).length, 0);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('middle edit retains only earlier exchanges in real provider input, not stored prompt', async t => {
  const { r, db, turn, workingDir, token } = await setup(t);
  const first = await turn('Earlier question');
  const g = first.graphId;
  const second = await turn('Superseded question', g);
  const edit = { nodeId: second.id, text: 'Revised request', mode: 'keep-files' };
  const version = r.editImpact(g, second.id).version;
  await turn('Deleted question', g);
  await assert.rejects(r.editTurn(g, edit, version), /决策过期/);
  db.prepare('UPDATE task_nodes SET reply=? WHERE id=?').run('Earlier answer ' + token, first.id);
  const saved = r.nodes(g)[0];
  await r.editTurn(g, edit);
  await r.runs.get(g)!.done;
  const nodes = r.nodes(g);
  assert.deepEqual(nodes[0], saved);
  assert.equal(nodes.length, 2);
  assert.equal(nodes[1].prompt, edit.text);
  assert.equal(nodes[1].status, 'done');
  const prompt = JSON.parse(readFileSync(join(workingDir, 'inferences.ndjson'), 'utf8').trim().split('\n').at(-1)!).prompt;
  assert.match(prompt, /Earlier question/);
  assert.match(prompt, /Earlier answer/);
  assert.match(prompt, /以磁盘为准/);
  assert.doesNotMatch(prompt, /Superseded|Deleted/);
  assert.ok(!prompt.includes(token));
});

for (const isolation of ['direct', 'worktree'])
  test('edit rollback: ' + isolation + ' checks drift again and compensates failed SQL', async t => {
    const { r, db, turn, workingDir } = await setup(t, true);
    const { graphId: g, id: nodeId, worktreeId } = await turn('change', undefined, isolation);
    const path = join(worktreeId ? r.trees.get(worktreeId).path : workingDir, 'good.txt');
    const original = readFileSync(path, 'utf8');
    const edit = { nodeId, text: 'Revised question', mode: 'rollback-files', permission: 'read-only' };
    assert.ok(r.editImpact(g, nodeId).canRollback);
    writeFileSync(path, 'external');
    assert.equal(r.editImpact(g, nodeId).canRollback, false);
    await assert.rejects(r.editTurn(g, edit), /外部改动/);
    assert.equal(readFileSync(path, 'utf8'), 'external');
    writeFileSync(path, original);
    db.exec("CREATE TEMP TRIGGER fail_edit BEFORE INSERT ON task_nodes BEGIN SELECT RAISE(ABORT,'blocked'); END");
    await assert.rejects(r.editTurn(g, edit), /blocked/);
    assert.equal(readFileSync(path, 'utf8'), original);
    assert.equal(r.nodes(g)[0].id, nodeId);
    db.exec('DROP TRIGGER fail_edit');
    await r.editTurn(g, edit);
    assert.throws(() => readFileSync(path), /ENOENT/);
    assert.equal(db.prepare('SELECT status FROM role_threads').get()?.status, 'invalidated');
    await r.runs.get(g)!.done;
    assert.equal(r.nodes(g)[0].status, 'done');
    assert.throws(() => readFileSync(path), /ENOENT/);
  });

test('manual changes between writes block rollback; keep-files preserves them and custom title', async t => {
  const { r, db, turn, workingDir } = await setup(t, true);
  const { id: nodeId, graphId: g } = await turn('change');
  const path = join(workingDir, 'mine.txt');
  writeFileSync(path, 'user');
  await turn('change again', g);
  db.exec("UPDATE task_graphs SET title='Custom'");
  assert.equal(r.editImpact(g, nodeId).canRollback, false);
  await r.editTurn(g, { nodeId, text: 'Changed', mode: 'keep-files' });
  await r.runs.get(g)!.done;
  assert.equal(readFileSync(path, 'utf8'), 'user');
  assert.equal(db.prepare('SELECT title FROM task_graphs').get()?.title, 'Custom');
  assert.equal(r.nodes(g).length, 1);
});

test('continuous multi-turn rollback restores the earliest baseline; synthetic worker targets rejected', async t => {
  const { r, db, turn, workingDir } = await setup(t, true);
  const { id: nodeId, graphId: g } = await turn('change');
  const second = await turn('change again', g);
  db.prepare("UPDATE task_nodes SET slot='worker' WHERE id=?").run(second.id);
  assert.throws(() => r.editImpact(g, second.id), /节点无效/);
  await assert.rejects(r.editTurn(g, { nodeId: second.id, text: 'No', mode: 'keep-files' }), /节点无效/);
  db.prepare("UPDATE task_nodes SET slot='' WHERE id=?").run(second.id);
  assert.equal(r.editImpact(g, nodeId).canRollback, true);
  await r.editTurn(g, { nodeId, text: 'Start over', mode: 'rollback-files', permission: 'read-only' });
  await r.runs.get(g)!.done;
  for (const name of ['good.txt', 'bad.txt'])
    assert.throws(() => readFileSync(join(workingDir, name)), /ENOENT/);
  assert.equal(r.nodes(g).length, 1);
  assert.equal(r.nodes(g)[0].status, 'done');
});
