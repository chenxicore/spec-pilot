import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { database } from '../src/db';
import { startBridge } from '../src/index';
import { repository } from './repository';

test('sidebar v13 ↔ v14: offline guard, flags, history and search survive rollback', () => {
  const f = repository();
  let db = f.db;
  const down = readFileSync(new URL('phase-sidebar-down.sql', import.meta.url), 'utf8');
  const check = (version: number) => {
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, version);
    assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(db.prepare('SELECT title FROM task_graphs').get()?.title, 'retain');
    assert.equal(db.prepare("SELECT prompt FROM task_nodes WHERE id='n'").get()?.prompt, 'history');
    assert(db.prepare("SELECT 1 FROM search_index WHERE search_index MATCH 'retain'").get());
  };
  db.exec("UPDATE task_graphs SET title='retain', pinned=1, archived=1, status='running'");
  db.prepare("INSERT INTO task_nodes(id,graphId,status,prompt) VALUES('n',?,'done','history')").run(
    f.graphId,
  );
  for (const statement of [
    "UPDATE task_graphs SET status='running'",
    "UPDATE task_graphs SET status='done'; UPDATE task_nodes SET status='pending'",
  ]) {
    db.exec(statement);
    assert.throws(() => db.exec(down), /CHECK/);
    db.exec('ROLLBACK');
    check(14);
  }
  db.exec("UPDATE task_nodes SET status='done'");
  db.exec(down);
  check(13);
  assert.throws(() => db.prepare('SELECT pinned FROM task_graphs'), /no such column/);
  assert.throws(() => db.prepare('SELECT archived FROM task_graphs'), /no such column/);
  db.exec("INSERT INTO task_graphs(id,workspaceId,title) VALUES('other','w','new')");
  db.close();
  db = database(f.root);
  check(14);
  assert.deepEqual(
    db
      .prepare('SELECT pinned,archived FROM task_graphs ORDER BY rowid')
      .all()
      .map((r) => [r.pinned, r.archived]),
    [
      [1, 1],
      [0, 0],
    ],
  );
  assert.throws(() => db.exec('UPDATE task_graphs SET pinned=2'), /CHECK/);
  assert.throws(() => db.exec('UPDATE task_graphs SET archived=-1'), /CHECK/);
  assert(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='sidebar_v14_backup'").get());
  db.close();
});

test('sidebar patches are strict and admin only; state, SSE replay and persistence agree', async (t) => {
  const f = repository();
  const id = f.graphId,
    recent = randomUUID(),
    middle = randomUUID();
  f.db.exec("UPDATE task_graphs SET title='initial', updated=1");
  const insert = f.db.prepare("INSERT INTO task_graphs(id,workspaceId,title,updated) VALUES(?,'w','test',?)");
  insert.run(recent, 3);
  insert.run(middle, 2);
  f.db.close();
  const bridge = await startBridge({ mode: 'remote', directory: f.root, port: 0 });
  t.after(() => bridge.close());
  const base = 'http://127.0.0.1:' + bridge.config.port + '/api/';
  const headers = { authorization: 'Bearer ' + bridge.config.token, 'content-type': 'application/json' };
  const call = (body: unknown, auth = headers.authorization, task = id) =>
    fetch(base + 'tasks/' + task, {
      method: 'PATCH',
      headers: { ...headers, authorization: auth },
      body: JSON.stringify(body),
    });
  const state = async () => (await fetch(base + 'state', { headers })).json();
  const order = async () => (await state()).graphs.map((g: { id: string }) => g.id);
  assert.deepEqual(await order(), [recent, middle, id]);
  for (const bad of [
    {},
    { pinned: 1 },
    { archived: null },
    { pinned: 'false' },
    { title: null },
    { title: 'a\nb' },
    { title: ' ' },
    { title: bridge.config.token, archived: true },
    { pinned: true, extra: 0 },
    [],
    { archived: true, title: 'x'.repeat(81) },
  ])
    assert.equal((await call(bad)).status, 400);
  assert.equal((await call({ pinned: true }, headers.authorization, randomUUID())).status, 400);
  const op = await (
    await fetch(base + 'pair/exchange', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: bridge.createPairingCode({ scope: 'operator' }).code,
        transport: 'bearer',
        deviceName: 'Phone',
      }),
    })
  ).json();
  assert(op.token);
  for (const data of [{ pinned: true }, { archived: true }, { title: 'changed' }])
    assert.equal((await call(data, 'Bearer ' + op.token)).status, 403);
  const seq = (await state()).seq;
  const events = () => fetch(base + 'events?after=' + seq, { headers, signal: AbortSignal.timeout(4000) });
  const live = await events();
  assert.equal((await call({ pinned: true })).status, 200);
  for (const stream of [live, await events()]) {
    const reader = stream.body!.getReader();
    const frame = new TextDecoder().decode((await reader.read()).value);
    assert.match(frame, /event|id: /);
    assert.deepEqual(JSON.parse(frame.split('data: ')[1]), { type: 'sidebar' });
    await reader.cancel();
  }
  assert.deepEqual(await order(), [id, recent, middle]);
  assert.equal((await call({ archived: true, title: '  Saved  ' })).status, 200);
  const first = (await state()).graphs[0];
  assert.deepEqual([first.title, first.pinned, first.archived, first.updated], ['Saved', 1, 1, 1]);
  assert.equal((await call({ pinned: true }, headers.authorization, middle)).status, 200);
  assert.deepEqual(await order(), [middle, id, recent]);
  const db = database(f.root);
  assert.equal(db.prepare('SELECT archived FROM task_graphs WHERE id=?').get(id)?.archived, 1);
  db.close();
  assert.equal((await call({ archived: false, pinned: false })).status, 200);
  assert.deepEqual(await order(), [middle, recent, id]);
  assert.equal((await state()).graphs[2].archived, 0);
});
