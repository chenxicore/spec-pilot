import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fixture } from '../../core-runtime/test/fixture';
import { startBridge } from '../src/index';
import { agent } from '../src/agents';
test('thread mutations require auth, validate, block active graphs and cascade safely', async (c) => {
  const f = fixture(),
    b = await startBridge(f.root);
  c.after(() => b.close());
  const { db } = b.runner,
    id = randomUUID(),
    space = randomUUID();
  db.prepare('INSERT INTO workspaces(id,path) VALUES(?,?)').run(space, f.workingDir);
  db.prepare("INSERT INTO task_graphs(id,workspaceId,status) VALUES(?,?,'running')").run(id, space);
  db.prepare("INSERT INTO task_nodes(id,graphId,status) VALUES(?,?,'done')").run(randomUUID(), id);
  const url = 'http://127.0.0.1:' + b.config.port + '/api/';
  const call = (path: string, method: string, body?: unknown, auth = true) =>
    fetch(url + path, {
      method,
      headers: { 'content-type': 'application/json', authorization: auth ? 'Bearer ' + b.config.token : '' },
      body: JSON.stringify(body),
    });
  const task = 'tasks/' + id;
  for (const method of ['PATCH', 'DELETE']) assert.equal((await call(task, method, {}, false)).status, 401);
  for (const title of ['', ' ', 'x'.repeat(81), b.config.token, 'sk-' + 'a'.repeat(40)])
    assert.equal((await call(task, 'PATCH', { title })).status, 400);
  assert.equal((await call(task, 'PATCH', { title: '   Updated   ' })).status, 200);
  assert.equal(db.prepare('SELECT title FROM task_graphs WHERE id=?').get(id)?.title, 'Updated');
  assert.equal((await call(task, 'DELETE')).status, 400);
  db.prepare("UPDATE task_graphs SET status='done' WHERE id=?").run(id);
  db.prepare("INSERT INTO worktrees(id,graphId,status) VALUES(?,?,'active')").run(randomUUID(), id);
  assert.equal((await call(task, 'DELETE')).status, 400);
  db.prepare('DELETE FROM worktrees WHERE graphId=?').run(id);
  assert.equal((await call(task, 'DELETE')).status, 200);
  assert.equal(db.prepare('SELECT * FROM task_nodes WHERE graphId=?').get(id), undefined);
  assert.equal((await call('providers/probe', 'POST', {}, false)).status, 401);
  assert.equal((await call('providers/codex', 'PATCH', { enabled: false }, false)).status, 401);
  assert.equal((await call('providers/codex', 'PATCH', { model: 'sk-' + 'x'.repeat(40) })).status, 400);
  assert.equal((await call('providers/codex', 'PATCH', { effort: 'invalid' })).status, 400);
  agent(db, 'codex', { enabled: false, model: 'test', effort: 'high' });
  assert.deepEqual(agent(db, 'codex'), { enabled: false, model: 'test', effort: 'high' });
  const turn = { workspaceId: space, id: randomUUID(), provider: 'codex', text: 'hello' };
  assert.equal((await call('turns', 'POST', turn)).status, 400);
  assert.equal((await call('turns', 'POST', { ...turn, effort: 'invalid' })).status, 400);
});
