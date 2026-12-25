import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fixture } from '../../core-runtime/test/fixture';
import { startBridge } from '../src/index';
import { database, dataRoot, transaction } from '../src/db';

test('WAL schema, foreign keys and rollback', () => {
  const root = dataRoot(fixture().root),
    db = database(root);
  assert.equal(db.prepare('PRAGMA journal_mode').get()?.journal_mode, 'wal');
  assert.throws(
    () =>
      transaction(db, () => {
        db.exec(
          "INSERT INTO workspaces(id,path) VALUES('w','p'); INSERT INTO task_graphs(id,workspaceId) VALUES('g','w'); INSERT INTO policy_rules(id,roleId) VALUES('p','direct'); INSERT INTO worktrees(id,graphId) VALUES('t','g'); INSERT INTO task_anchors(id,graphId) VALUES('a','g')",
        );
        assert.equal(db.prepare('SELECT graphId FROM task_anchors').get()?.graphId, 'g');
        throw Error('rollback');
      }),
    /rollback/,
  );
  assert.equal(db.prepare('SELECT * FROM workspaces').get(), undefined);
  db.close();
});
test('random authenticated loopback, file bounds, SSE, durable restart and resume', async (c) => {
  const f = fixture({ workspaceDocument: 'new text' }),
    old = process.env.PATH;
  process.env.PATH = f.path;
  let bridge = await startBridge(f.root);
  c.after(async () => {
    process.env.PATH = old;
    await bridge.close();
  });
  const url = (p: string) => 'http://127.0.0.1:' + bridge.config.port + '/api/' + p;
  const get = (p: string, body?: object, method = body ? 'POST' : 'GET') =>
    fetch(url(p), {
      headers: { Authorization: 'Bearer ' + bridge.config.token, 'Content-Type': 'application/json' },
      method,
      body: JSON.stringify(body),
    });
  assert.notEqual(bridge.config.port, 4317);
  for (const p of ['health', 'events', 'workspaces']) assert.equal((await fetch(url(p))).status, 401);
  assert.equal((await get('health')).status, 200);
  const { id: workspaceId } = await (await get('workspaces', { path: f.workingDir })).json();
  assert.ok(workspaceId);
  const file = 'workspaces/' + workspaceId + '/file?path=';
  symlinkSync(f.root, join(f.workingDir, 'link'));
  writeFileSync(join(f.workingDir, 'private.txt'), 'sk-' + 'x'.repeat(32));
  for (const name of ['link/specpilot.db', '../data/specpilot.db', 'private.txt'])
    assert.equal((await get(file + encodeURIComponent(name))).status, 400);
  const body = { workspaceId, id: crypto.randomUUID(), text: 'exact' };
  const { graphId } = await (await get('turns', body)).json();
  assert.ok(graphId);
  assert.equal((await (await get('turns', body)).json()).graphId, graphId);
  assert.equal((await get('turns', { ...body, id: crypto.randomUUID() })).status, 400);
  const done = async () => {
    for (let i = 0; i < 100; i++) {
      const state = await (await get('state')).json();
      const last = state.nodes.at(-1);
      if (last.status !== 'running') {
        assert.equal(last.status, 'done', last.error);
        return state;
      }
      await wait(50);
    }
    throw Error('timeout');
  };
  const state = await done();
  assert.equal((await (await get(file + 'GUIDE.md')).json()).text, 'new text');
  const art = state.artifacts.find((v: { path: string }) => v.path === 'GUIDE.md');
  assert.match((await (await get('artifacts/' + art.id)).json()).diff, /\+new text/);
  const reader = (await get('events')).body!.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /running/);
  await reader.cancel();
  const token = bridge.config.token;
  await bridge.close();
  bridge = await startBridge(f.root);
  assert.notEqual(token, bridge.config.token);
  await get('turns', { ...body, graphId, id: crypto.randomUUID() });
  assert.equal((await done()).nodes.length, 2);
  assert.deepEqual(await (await get('workspaces/' + workspaceId, undefined, 'DELETE')).json(), []);
});

import { execFileSync } from 'node:child_process';
import { truncateSync, renameSync } from 'node:fs';
import { changes, snapshot } from '../src/files';

for (const git of [false, true])
  test(
    (git ? 'Git' : 'plain') + ' 70 MiB unchanged assets, incremental turn and sensitive output',
    async (c) => {
      const f = fixture({ workspaceDocument: 'new text' });
      const previous = process.env.PATH;
      process.env.PATH = f.path;
      c.after(() => {
        process.env.PATH = previous;
      });
      const path = (name: string) => join(f.workingDir, name);
      for (let i = 0; i < 70; i++) {
        writeFileSync(path('large ' + i), '');
        truncateSync(path('large ' + i), 1024 * 1024);
      }
      writeFileSync(path('GUIDE.md'), 'previous');
      writeFileSync(path('removed.txt'), 'old content');
      if (git) {
        execFileSync('git', ['init', '-q'], { cwd: f.workingDir });
        execFileSync('git', ['add', '--', 'GUIDE.md', 'removed.txt'], { cwd: f.workingDir });
      }
      const bridge = await startBridge(f.root);
      c.after(() => bridge.close());
      const db = bridge.runner.db;
      const workspaceId = crypto.randomUUID(),
        id = crypto.randomUUID();
      db.prepare('INSERT INTO workspaces(id,path) VALUES(?,?)').run(workspaceId, f.workingDir);
      const finished = new Promise<void>((ok, fail) => {
        const timer = setTimeout(() => fail(Error('turn timeout')), 10000);
        bridge.runner.events.on('frame', (_, body) => {
          const { type, error } = JSON.parse(body);
          if (type === 'tool') {
            renameSync(path('removed.txt'), path('renamed file.txt'));
            writeFileSync(path('private.txt'), 'sk-' + 'x'.repeat(32));
            writeFileSync(path('.env'), 'no');
          }
          if (type === 'done' || type === 'failed') {
            clearTimeout(timer);
            if (type === 'failed') fail(Error(error ?? 'failed'));
            else ok();
          }
        });
      });

      const before = await snapshot(f.workingDir);
      writeFileSync(path('late secret.txt'), 'sk-' + 'a'.repeat(32));
      renameSync(path('removed.txt'), path('renamed file.txt'));
      const diff = await changes(f.workingDir, before, await snapshot(f.workingDir), bridge.config.token);
      assert.deepEqual(diff.map((a) => a.kind).sort(), ['added', 'deleted']);
      renameSync(path('renamed file.txt'), path('removed.txt'));
      await bridge.runner.start({ workspaceId, id, text: 'exact', provider: 'codex' });
      await finished;
      const items = db.prepare('SELECT path,kind,diff FROM artifacts WHERE nodeId=?').all(id);
      const guide = items.find((i) => i.path === 'GUIDE.md');
      assert.equal(guide?.kind, 'modified');
      assert.match(String(guide?.diff), /\+new text/);
      if (git) assert.match(String(guide?.diff), /-previous/);
      assert.ok(items.some((i) => i.path === 'removed.txt' && i.kind === 'deleted'));
      assert.ok(items.some((i) => i.path === 'renamed file.txt' && i.kind === 'added'));
      assert.ok(items.some((i) => i.path === 'inferences.ndjson' && i.kind === 'added'));
      assert.ok(
        !items.some(
          (i) => String(i.path).startsWith('large ') || i.path === 'private.txt' || i.path === '.env',
        ),
      );
    },
  );
