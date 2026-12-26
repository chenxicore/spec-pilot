import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { repository } from './repository';
import { database } from '../src/db';
import { Runner } from '../src/runner';
import { changeDecision, decisionBlock, decisionView, savePreset, listPresets } from '../src/memory';
import { startBridge } from '../src/index';
import { fixture } from '../../core-runtime/test/fixture';
import type { Job } from '../src/threads';

test('v10 → v9 → v10 offline backup preserves v9 rows, FTS and invalidates native memory', () => {
  const { db, root, graphId } = repository();
  db.exec(readFileSync(new URL('phase-sidebar-down.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('phase-b-down.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('phase-remote-down.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('phase12b-down.sql', import.meta.url), 'utf8'));
  const down = readFileSync(new URL('phase10b-down.sql', import.meta.url), 'utf8');
  db.prepare(
    "INSERT INTO task_nodes(id,graphId,status,prompt) VALUES('n',?,'done','retain historical data')",
  ).run(graphId);
  db.prepare(
    "INSERT INTO role_threads(graphId,roleId,provider,sessionId,memoryVersion) VALUES(?,'execution','codex','old',1)",
  ).run(graphId);
  db.exec("INSERT INTO workspace_memory_meta VALUES('w',1);UPDATE task_graphs SET status='running'");
  assert.throws(() => db.exec(down), /CHECK/);
  db.exec("ROLLBACK;UPDATE task_graphs SET status='done'");
  function check(d: typeof db, v: number) {
    assert.equal(d.prepare('PRAGMA user_version').get()?.user_version, v);
    assert.equal(d.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
    assert.deepEqual(d.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(d.prepare('SELECT prompt FROM task_nodes').get()?.prompt, 'retain historical data');
    assert(d.prepare("SELECT 1 FROM search_index WHERE search_index MATCH 'historical'").get());
    console.log('SQLite', v, 'integrity_check=ok FK ok');
  }
  check(db, 10);
  db.exec(down);
  check(db, 9);
  db.close();
  const up = database(root);
  check(up, 14);
  const thread = up.prepare('SELECT * FROM role_threads').get()!;
  assert.equal(thread.status, 'invalidated');
  assert.equal(thread.memoryVersion, 0);
  assert.equal(thread.sessionId, 'old');
  up.close();
});
function setup(t: TestContext) {
  const f = repository(),
    token = randomUUID(),
    r = new Runner(f.db, f.root, token);
  t.after(async () => {
    await r.close();
    f.db.close();
  });
  return {
    ...f,
    r,
    token,
    change: (data: object, patch = false) => changeDecision(f.db, r.pool, token, 'w', data, patch),
    view: (all = false) => decisionView(f.db, 'w', token, all),
    block: () => decisionBlock(f.db, 'w', token),
  };
}
test('only original user evidence, no unsupported text, one-offs, questions, forged scope or worker', async (t) => {
  const { db, graphId, change, view, block } = setup(t);
  const fromNodeId = randomUUID(),
    quote = '订单使用分',
    data = { text: quote, fromNodeId, quote };
  db.prepare('INSERT INTO task_nodes(id,graphId,prompt,reply,detail) VALUES(?,?,?,?,?)').run(
    fromNodeId,
    graphId,
    quote,
    'fake',
    JSON.stringify({ batch: fromNodeId, kind: 'worker' }),
  );
  await assert.rejects(change(data));
  db.exec("UPDATE task_nodes SET detail=json_remove(detail,'$.kind')");
  for (const prompt of [quote + '？', '本轮' + quote, '这次先' + quote, 'just this once ' + quote, 'other']) {
    db.prepare('UPDATE task_nodes SET prompt=?').run(prompt);
    await assert.rejects(change(data));
  }
  db.prepare('UPDATE task_nodes SET prompt=?').run(quote);
  for (const d of [
    { text: 'other' },
    { quote: 'fake', text: 'fake' },
    { scope: { kind: 'project', extra: true } },
    { reply: 'fake' },
  ])
    await assert.rejects(change({ ...data, ...d }));
  db.exec(
    "INSERT INTO workspaces(id,path) VALUES('other','other'); UPDATE task_graphs SET workspaceId='other'",
  );
  await assert.rejects(change(data));
  db.exec("UPDATE task_graphs SET workspaceId='w'");
  assert.equal(block(), '');
  await change(data);
  assert.equal(view().decisions[0].source.id, fromNodeId);
  assert.equal(view().memoryVersion, 1);
  assert.match(block(), /订单使用分/);
  await assert.rejects(change(data));
});
const preset = { name: 'api', provider: 'auto', isolation: 'auto', skills: [], orchestrationMode: 'direct' };
test('memory and hints reject unsafe fragments, private agent/MCP values, and new secrets on read', async (t) => {
  const { db, change, token, block } = setup(t);
  await change({ text: 'private-future-123' });
  db.exec(`INSERT INTO local_agents VALUES('l','{}');INSERT INTO agent_private VALUES('l','{"value":"private-future-123"}');
 INSERT INTO mcp_servers(id,space,config) VALUES('m','w','{}');INSERT INTO mcp_private VALUES('m','{"headers":{"x":"private-mcp-123"}}')`);
  assert.throws(block);
  for (const text of [
    token,
    'private-future-123',
    'private-mcp-123',
    'sk-' + 'x'.repeat(36),
    'https://example.org',
    'file:///demo',
    'data:png',
    '<b>',
    '```js',
    '`id`',
    '$(echo)',
    'x | sh',
    '| bash',
    '|\tsh',
    'rm -rf /',
  ]) {
    await assert.rejects(change({ text }));
    await assert.rejects(change({ text: 'OK', reason: text }));
    assert.throws(() => savePreset(db, 'w', token, { ...preset, hint: text }));
  }
});
test('30 active, 2400 total JSON, latest project first, supersession and revocation history', async (t) => {
  const { change, view, block } = setup(t);
  for (let i = 0; i < 30; i++)
    await change({
      text: 'Rule ' + i + ' ' + 'x'.repeat(270),
      scope: i === 29 ? { kind: 'deliverable', id: 'prd' } : undefined,
    });
  await assert.rejects(change({ text: 'overflow' }), /30/);
  const payload = block();
  assert(payload.length <= 2400);
  const facts = JSON.parse(payload.split('\n').at(-1)!);
  assert.match(facts[0].text, /^Rule 28 /);
  assert(facts.length < 30);
  const targetId = view().decisions[0].id;
  await change({ op: 'supersede', targetId, text: 'new rule' }, true);
  const next = view().decisions[0];
  const old = view(true).decisions.find((d) => d.id === targetId)!;
  assert.equal(old.replacedBy, next.id);
  assert(old.invalidatedAt);
  assert.equal(old.status, 'superseded');
  await assert.rejects(change({ op: 'revoke', targetId }, true));
  await change({ op: 'revoke', targetId: next.id }, true);
  assert.equal(view(true).decisions.find((d) => d.id === next.id)?.revocationSource?.quote, 'revoke');
  assert.equal(view().decisions.length, 29);
  assert.doesNotMatch(block(), /new rule/);
});
test('one append per clean native thread, resets and releases only idle processes', async (t) => {
  const { r, change, view, base, path, workingDir, graphId, db } = setup(t);
  const prior = process.env.PATH;
  process.env.PATH = path;
  t.after(() => {
    process.env.PATH = prior;
  });
  writeFileSync(
    base + '/codex',
    '#!/bin/sh\nexec "' +
      process.execPath +
      '" "' +
      fileURLToPath(new URL('../../desktop/test/peer.mjs', import.meta.url)) +
      '" "$@"\n',
  );
  const job: Job = {
    provider: 'codex',
    roleId: 'execution',
    workingDir,
    taskGraphId: graphId,
    prompt: '记忆探针',
    timeout: 12000,
  };
  const run = (j = job) => r.threads.run(randomUUID(), j, () => {});
  const first = await run();
  assert.equal(first.text, 'Decision: none');
  assert(r.pool.hasWarm(job));
  await change({ text: 'blue' });
  assert.equal(r.threads.get(job)?.status, 'dirty');
  assert(!r.pool.hasWarm(job));
  const next = await run();
  assert.equal(next.text, 'Decision: blue');
  assert.notEqual(first.sessionId, next.sessionId);
  const hot = await run();
  assert.equal(hot.text, 'Decision: none');
  assert.equal(hot.sessionId, next.sessionId);
  assert.equal(r.threads.get(job)?.memoryVersion, 1);
  for (const slot of ['lead', 'worker', 'review']) {
    const res = await run({
      ...job,
      roleId: slot === 'lead' ? 'thinking' : slot === 'review' ? 'review' : 'execution',
      slot,
    });
    assert.equal(res.text, 'Decision: blue');
  }
  await change({ op: 'supersede', targetId: view().decisions[0].id, text: 'green' }, true);
  assert(!r.pool.hasWarm(job));
  assert(
    db
      .prepare('SELECT * FROM role_threads')
      .all()
      .every((t) => t.status === 'invalidated' && t.reanchor === 1),
  );
  const fresh = await run();
  assert.equal(fresh.text, 'Decision: green');
  assert.notEqual(hot.sessionId, fresh.sessionId);
  const flight = run({ ...job, prompt: '直连探针' });
  await change({ op: 'revoke', targetId: view().decisions[0].id }, true);
  assert.equal((await flight).text, '直连完成。');
  assert.equal(r.threads.get(job)?.status, 'invalidated');
  assert(!r.pool.hasWarm(job));
  const last = await run();
  assert.equal(last.text, 'Decision: none');
  assert.notEqual(last.sessionId, fresh.sessionId);
});
test('strict presets, workspace limits, experimental registration and direct-only', (t) => {
  const { db, token } = setup(t),
    provider = 'local-' + randomUUID();
  db.prepare('INSERT INTO local_agents VALUES(?,?)').run(
    provider,
    JSON.stringify({ id: provider, name: 'Test', models: ['tiny'] }),
  );
  db.prepare("INSERT INTO agent_private VALUES(?,'{}')").run(provider);
  const save = (data: object) => savePreset(db, 'w', token, { ...preset, ...data });
  for (const value of [
    { provider: 'unknown' },
    { skipApproval: true },
    { provider, orchestrationMode: 'coordinated' },
    { provider, model: 'fake' },
    { skills: Array(9).fill('personal:a') },
  ])
    assert.throws(() => save(value));
  save({ provider, model: 'tiny' });
  assert.throws(() => save({}));
  for (let i = 1; i < 20; i++) save({ name: 'p' + i });
  assert.throws(() => save({ name: 'extra' }), /20/);
  assert.equal(listPresets(db, 'w', token).length, 20);
});
test('authenticated workspace routes: presets CRUD, decisions history and strict requests', async (t) => {
  const f = fixture(),
    b = await startBridge(f.root);
  t.after(() => b.close());
  async function call(path: string, body?: object, method = body ? 'POST' : 'GET', expected = 200) {
    const res = await fetch('http://127.0.0.1:' + b.config.port + '/api/' + path, {
      method,
      headers: { authorization: 'Bearer ' + b.config.token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = await res.json();
    assert.equal(res.status, expected, JSON.stringify(json));
    return json;
  }
  const { id } = await call('workspaces', { path: f.workingDir }),
    url = 'workspaces/' + id + '/',
    p = url + 'presets',
    d = url + 'decisions';
  await call(d, { text: 'test', status: 'active' }, 'POST', 400);
  await call(d, { text: 'Always use cents' });
  const row = (await call(d)).decisions[0];
  await call(d, { op: 'revoke', targetId: row.id }, 'PATCH');
  assert.equal((await call(d)).decisions[0].status, 'revoked');
  const created = await call(p, preset);
  await call(p + '/' + created.id, { ...preset, name: 'updated' }, 'PUT');
  assert.equal((await call(p))[0].name, 'updated');
  await call(p + '/' + created.id, undefined, 'DELETE');
  assert.deepEqual(await call(p), []);
});
