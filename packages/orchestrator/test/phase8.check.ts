import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, statSync, appendFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { join } from 'node:path';
import { fixture } from '../../core-runtime/test/fixture';
import { peer } from '../../core-runtime/test/acp-fixture';
import { dataRoot, database } from '../src/db';
import { startBridge } from '../src/index';
import { route, directPlan } from '../src/coordinator';
test('Phase 8 SQLite v5 → v6 → v5 → v6 preserves history, 0600', () => {
  const root = dataRoot(fixture().root);
  const db = database(root);
  db.exec(
    "INSERT INTO workspaces(id,path) VALUES('w','path');INSERT INTO task_graphs(id,workspaceId,title) VALUES('g','w','keep');INSERT INTO local_agents VALUES('local-x','{}');INSERT INTO agent_private VALUES('local-x','{}')",
  );
  db.exec(readFileSync(new URL('phase-sidebar-down.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('phase-b-down.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('phase-remote-down.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('phase12b-down.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('phase10b-down.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('phase10a-down.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('phase9b-down.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('phase9a-down.sql', import.meta.url), 'utf8'));
  const downgrade = readFileSync(new URL('phase8-down.sql', import.meta.url), 'utf8');
  db.exec("UPDATE task_graphs SET status='waiting_approval'");
  assert.throws(() => db.exec(downgrade), /CHECK/);
  db.exec("ROLLBACK;UPDATE task_graphs SET status='done'");
  db.prepare("INSERT INTO policy_rules(id,kind,rule) VALUES('r','desktop',?)").run(
    JSON.stringify({
      execution: { provider: 'opencode', model: 'a/b' },
      thinking: { provider: 'local-x' },
      review: { provider: 'codex' },
    }),
  );
  db.exec(downgrade);
  assert.deepEqual(JSON.parse(String(db.prepare("SELECT rule FROM policy_rules WHERE id='r'").get()?.rule)), {
    execution: {},
    thinking: {},
    review: { provider: 'codex' },
  });
  assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 5);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='agent_private'").get(), undefined);
  db.close();
  const upgraded = database(root);
  assert.equal(upgraded.prepare('PRAGMA user_version').get()?.user_version, 14);
  upgraded.exec(readFileSync(new URL('phase-sidebar-down.sql', import.meta.url), 'utf8'));
  upgraded.exec(readFileSync(new URL('phase-b-down.sql', import.meta.url), 'utf8'));
  upgraded.exec(readFileSync(new URL('phase-remote-down.sql', import.meta.url), 'utf8'));
  upgraded.exec(readFileSync(new URL('phase12b-down.sql', import.meta.url), 'utf8'));
  upgraded.exec(readFileSync(new URL('phase10b-down.sql', import.meta.url), 'utf8'));
  upgraded.exec(readFileSync(new URL('phase10a-down.sql', import.meta.url), 'utf8'));
  assert.equal(upgraded.prepare('PRAGMA user_version').get()?.user_version, 8);
  upgraded.exec(readFileSync(new URL('phase9b-down.sql', import.meta.url), 'utf8'));
  upgraded.exec(readFileSync(new URL('phase9a-down.sql', import.meta.url), 'utf8'));
  assert.equal(upgraded.prepare('PRAGMA user_version').get()?.user_version, 6);
  assert.equal(upgraded.prepare('SELECT title FROM task_graphs').get()?.title, 'keep');
  assert.equal(upgraded.prepare('SELECT * FROM agent_private').get(), undefined);
  assert.equal(statSync(join(root, 'specpilot.db')).mode & 0o777, 0o600);
  assert.equal(upgraded.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
  upgraded.close();
});
test('ACP probe admission, explicit write, snapshot, replay, reset and revocation', async (t) => {
  const f = fixture(),
    old = process.env.PATH,
    command = peer(f.base);
  process.env.PATH = f.path;
  const bridge = await startBridge(f.root);
  t.after(async () => {
    process.env.PATH = old;
    await bridge.close();
  });
  const call = async (path: string, body?: object, method = body ? 'POST' : 'GET', status = 200) => {
    const r = await fetch(`http://127.0.0.1:${bridge.config.port}/api/${path}`, {
      method,
      headers: { authorization: 'Bearer ' + bridge.config.token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await r.text();
    assert.ok(!text.includes('test-private-73911'));
    assert.equal(r.status, status, text.slice(0, 120));
    return JSON.parse(text);
  };
  const { id: workspaceId } = await call('workspaces', { path: f.workingDir });
  const form = {
    name: 'Local ACP',
    command,
    argv: [],
    trusted: true,
    env: { PRIVATE_FIELD: 'test-private-73911' },
  };
  for (const argv of [['unsafe'], ['host']]) await call('local-agents', { ...form, argv }, 'POST', 400);
  await call('local-agents', { ...form, trusted: false }, 'POST', 400);
  const list = await call('local-agents', form);
  const local = list.find((x: any) => x.experimental);
  assert.deepEqual(local.envKeys, ['PRIVATE_FIELD']);
  assert.equal(local.matrix.workspaceWrite, false);
  assert.ok(local.canWrite && local.version === '1.2.3');
  writeFileSync(join(f.workingDir, 'private.txt'), form.env.PRIVATE_FIELD);
  await call('workspaces/' + workspaceId + '/file?path=private.txt', undefined, 'GET', 400);
  const provider = local.id;
  await call('providers/' + provider, { enabled: true, model: 'local/large' }, 'PATCH');
  await call('settings/' + workspaceId, { thinking: { model: 'local/large' }, advisory: true });
  const body = {
    workspaceId,
    provider,
    orchestrationMode: 'direct',
    isolation: 'direct',
    model: 'local/tiny',
    id: randomUUID(),
    text: '只读解释',
  };
  await call('turns', { ...body, model: 'bad/model' }, 'POST', 400);
  const { graphId } = await call('turns', { ...body, stepModels: ['local/large'] });
  await call('turns', body);
  const done = async () => {
    for (let i = 0; i < 150; i++) {
      if (!bridge.runner.runs.has(graphId)) return (await call('state')).nodes.at(-1);
      await wait(50);
    }
    throw Error('timeout');
  };
  const first = await done();
  assert.equal(first.status, 'done', first.error);
  assert.match(first.reply, /read-only local\/tiny/);
  assert.equal(first.usage, null);
  assert.equal(JSON.parse(first.detail).model, body.model);
  assert.equal((await call('state')).nodes.length, 1);
  const anchor = await call('anchor/' + graphId);
  await call('graphs/' + graphId + '/reset-thread', {});
  assert.deepEqual(await call('anchor/' + graphId), anchor);
  await call('turns', { ...body, graphId, id: randomUUID() });
  const second = await done();
  assert.equal(second.status, 'done', second.error);
  assert.notEqual(second.sessionId, first.sessionId);
  assert.match(second.reply, /anchor/);
  await call('turns', { ...body, graphId, id: randomUUID(), model: undefined, stepModels: ['local/tiny'] });
  assert.match((await done()).reply, /local\/tiny/);
  await call('turns', { ...body, graphId, id: randomUUID(), text: 'write' });
  assert.match((await done()).error, /写权限/);
  await call('local-agents/' + provider, { write: true }, 'PATCH');
  await call('turns', { ...body, graphId, id: randomUUID(), text: 'hello' });
  assert.match((await done()).reply, /build local\/tiny/);
  await call('turns', { ...body, graphId, id: randomUUID(), text: 'risk' });
  await done();
  const review = bridge.runner.nodes(graphId).at(-1)!;
  assert.equal(review.roleId, 'review');
  assert.equal(review.detail.mandatory, true);
  appendFileSync(command, '\n');
  await call('turns', { ...body, graphId, id: randomUUID() }, 'POST', 400);
  await call('local-agents/' + provider, undefined, 'DELETE');
  assert.equal(bridge.runner.db.prepare('SELECT 1 FROM agent_private').get(), undefined);
});
test('native reset closes warm worker, preserves history and starts a new session', async (t) => {
  const f = fixture(),
    old = process.env.PATH;
  process.env.PATH = f.path;
  const bridge = await startBridge(f.root);
  t.after(async () => {
    process.env.PATH = old;
    await bridge.close();
  });
  const runner = bridge.runner,
    workspaceId = randomUUID();
  runner.db.prepare('INSERT INTO workspaces(id,path) VALUES(?,?)').run(workspaceId, f.workingDir);
  async function turn(graphId?: string) {
    const n = await runner.start({
      id: randomUUID(),
      graphId,
      workspaceId,
      text: 'REMEMBER_ORCHARD',
      provider: 'antigravity',
      orchestrationMode: 'direct',
      isolation: 'direct',
    });
    const id = String(n.graphId);
    await runner.runs.get(id)?.done;
    const row = runner.db.prepare('SELECT * FROM task_nodes WHERE id=?').get(n.id)!;
    assert.equal(row.status, 'done', String(row.error));
    return row;
  }
  const a = await turn(),
    id = String(a.graphId);
  const b = await turn(id);
  assert.equal(b.sessionId, a.sessionId);
  assert.equal(b.reused, 1);
  await runner.resetThread(id);
  assert.throws(() => process.kill(Number(b.pid), 0), { code: 'ESRCH' });
  const c = await turn(id);
  assert.notEqual(c.sessionId, b.sessionId);
  assert.equal(runner.nodes(id).length, 3);
});
test('direct keeps safety flags and read-only but skips routing', () => {
  const text = '先方案后实施 billing';
  assert.equal(route(text).steps.length, 3);
  assert.equal(directPlan(text).steps.length, 1);
  assert.equal(directPlan(text).high, true);
  assert.equal(directPlan('只读解释').steps[0].role, 'thinking');
});
