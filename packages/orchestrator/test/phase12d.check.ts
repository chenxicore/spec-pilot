import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { repository, seed } from './repository';
import { Runner } from '../src/runner';
import { rules } from '../src/policy';
import { agent } from '../src/agents';
function setup(t: TestContext) {
  const f = repository(),
    old = process.env.PATH;
  process.env.PATH = f.path;
  writeFileSync(
    f.base + '/codex',
    '#!/bin/sh\nexec "' +
      process.execPath +
      '" "' +
      fileURLToPath(new URL('../../desktop/test/peer.mjs', import.meta.url)) +
      '" "$@"\n',
  );
  const token = randomUUID(),
    r = new Runner(f.db, f.root, token),
    workspaceId = randomUUID();
  t.after(async () => {
    process.env.PATH = old;
    await r.close();
    f.db.close();
  });
  f.db.prepare("UPDATE workspaces SET path=? WHERE id='w'").run(f.base + '/unused');
  f.db.prepare('INSERT INTO workspaces(id,path) VALUES(?,?)').run(workspaceId, f.workingDir);
  rules(f.db, workspaceId, { maxNodes: 16 }, randomUUID());

  const start = async (models = ['first', 'second'], text = 'Race fixture', graphId?: string, permission?: 'managed') =>
    String(
      (await r.start({
        id: randomUUID(),
        workspaceId,
        text,
        graphId,
        permission,
        race: models.map((model) => ({ provider: 'codex', model })),
      })).graphId,
    );
  const run = async (g: string) => {
    await r.runs.get(g)!.done;
    const nodes = r.nodes(g);
    console.log(nodes.map((n) => [n.slot, n.status, n.detail.model, (n as any).error]));
    return nodes;
  };
  return { ...f, r, start, run, workspaceId, token };
}
import { builtins, readDurableRecord } from '@specpilot/core-runtime';
import { setTimeout as wait } from 'node:timers/promises';
async function preview(r: Runner, n: Node) {
  const id = n.worktreeId!;
  await r.trees.preview(id, { command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'] });
  for (let i = 0; i < 60; i++) {
    await wait(50);
    const handle = r.trees.get(id).handle;
    const pg = handle && readDurableRecord(JSON.parse(handle))?.taskContextProcessGroup;
    if (pg) return pg;
  }
  throw Error('No supervised preview');
}
test('cancel one lane without aborting peers or merging in flight', async (t) => {
  const { start, r, run } = setup(t);
  const id = await start(['race-slow', 'second']);
  for (let i = 0; i < 80 && !r.nodes(id)[0].worktreeId; i++) await wait(50);
  const [a] = r.nodes(id);
  await assert.rejects(r.action(id, 'adopt', adopt(a)));
  await r.action(id, 'cancelCandidate', { nodeId: a.id });
  const nodes = await run(id);
  assert.deepEqual(
    nodes.map((n) => n.status),
    ['cancelled', 'passed'],
  );
  await r.action(id, 'adopt', adopt(nodes[1]));
});
import type { Node } from '../src/dag';
import { comparison, raceHandoff } from '../src/race';
import { existsSync, mkdirSync } from 'node:fs';
const choose = (n: Node) => ({ nodeId: n.id, approved: n.checkpoint, worktreeId: n.worktreeId });
const adopt = (n: Node) => ({ ...choose(n), confirmed: true });
for (const models of [['first', 'first'], ['first', 'second', 'first']]) {
  test(`Best-of-N: ${models.length} isolated lanes, judge and adopt the last sample`, async (t) => {
    const { r, start, run, workingDir } = setup(t);
    const id = await start(models, 'Race fixture', undefined, 'managed');
    const nodes = await run(id);
    assert(nodes.every((n) => n.detail.permission === 'managed'));
    const trees = nodes.map((n) => r.trees.get(n.worktreeId!));
    assert.deepEqual(nodes.map((n) => n.slot), ['race-a', 'race-b', 'race-c'].slice(0, models.length));
    assert.deepEqual(nodes.map((n) => n.detail.model), models);
    assert(nodes.every((n) => n.status === 'passed' && n.sessionId && n.detail.evidence === 'unreviewed'));
    assert.equal(new Set(nodes.map((n) => n.sessionId)).size, models.length);
    assert.equal(new Set(trees.map((tree) => tree.path)).size, models.length);
    assert.equal(new Set(trees.map((tree) => tree.branch)).size, models.length);
    assert(nodes[0].detail.started! < nodes[1].detail.ended! && nodes[1].detail.started! < nodes[0].detail.ended!);
    const samples = trees.map((tree) => readFileSync(tree.path + '/index.html', 'utf8'));
    assert.equal(new Set(samples).size, models.length);
    await r.action(id, 'compareReview', { batch: nodes[0].detail.batch, provider: 'codex' });
    const judge = (await run(id)).at(-1)!;
    assert.equal(judge.status, 'passed');
    assert.equal(judge.writeAccess, 0);
    assert.equal(judge.detail.permission, 'read-only');
    assert(!nodes.some((n) => n.sessionId === judge.sessionId));
    assert(!existsSync(workingDir + '/index.html'));
    await r.action(id, 'adopt', adopt(nodes.at(-1)!));
    assert.equal(readFileSync(workingDir + '/index.html', 'utf8'), samples.at(-1));
    assert.equal(r.trees.list(id).length, 0);
    assert(trees.every((tree) => !existsSync(tree.path)));
  });
}
test('isolated candidates, failed lane, bounded redaction, fresh judge and explicit merge', async (t) => {
  const { r, start, run, workingDir, db, workspaceId } = setup(t);
  const id = await start(['first', 'race-fail', 'third']);
  const nodes = await run(id);
  assert.deepEqual(
    nodes.map((n) => n.status),
    ['passed', 'failed', 'passed'],
  );
  assert.deepEqual(
    nodes.map((n) => n.slot),
    ['race-a', 'race-b', 'race-c'],
  );
  assert.equal(new Set(nodes.map((n) => n.worktreeId)).size, 3);
  const [a, b, c] = nodes;
  assert(a.detail.started! < b.detail.ended! && b.detail.started! < a.detail.ended!);
  assert.notEqual(a.sessionId, c.sessionId);
  const trees = r.trees.list(id);
  assert.equal(trees.length, 3);
  assert(!existsSync(workingDir + '/index.html'));
  await assert.rejects(() => start(undefined, undefined, id));
  await assert.rejects(r.start({ workspaceId, graphId: id, id: randomUUID(), text: 'continue' }), /候选分支/);
  assert.equal(r.trees.list(id).length, 3);
  await assert.rejects(r.action(id, 'adopt', choose(c)));
  await assert.rejects(r.action(id, 'adopt', { ...adopt(c), nodeId: a.id }));
  await assert.rejects(r.action(id, 'merge', { node: c.id, tree: c.worktreeId, approved: c.checkpoint }));
  assert.throws(() => r.openTerminal({ workspaceId, graphId: id, treeId: c.worktreeId }));
  const data = comparison(r.trees, [a, c], ['<title>first']);
  assert(!data.includes('<title>first'));
  assert(data.includes('[redacted]'));
  assert(data.includes('<title>third'));
  assert(data.includes('Created first') && data.includes('Created third'));
  assert.match(data, /Score each candidate/);
  assert(!data.includes('integrated best answer'));
  assert(!data.includes('Synthesize primarily from the candidate answers'));
  const batch = a.detail.batch;
  await r.action(id, 'compareReview', { batch });
  const judge = (await run(id)).at(-1)!;
  assert.equal(judge.status, 'passed');
  assert.equal(judge.writeAccess, 0);
  assert(judge.sessionId);
  assert.notEqual(judge.provider, 'codex');
  assert(!nodes.some((n) => n.sessionId === judge.sessionId));
  assert.equal(r.trees.list(id).length, 3);
  await r.action(id, 'compareReview', { batch, provider: 'codex' });
  const other = (await run(id)).at(-1)!;
  assert.match(other.reply, /92/);
  assert.equal(other.writeAccess, 0);
  const group = await preview(r, a);
  await r.action(id, 'adopt', adopt(c));
  assert.throws(() => process.kill(-group, 0), { code: 'ESRCH' });
  assert.match(readFileSync(workingDir + '/index.html', 'utf8'), /third/);
  assert(!r.trees.list(id).length);
  assert(trees.every((t) => !existsSync(t.path)));
  assert(!db.prepare("SELECT 1 FROM role_threads WHERE graphId=? AND status!='invalidated'").get(id));
});
test('conflict preserves both trees and local file, confirmed discard removes only candidates', async (t) => {
  const { r, start, run, workingDir } = setup(t);
  const id = await start();
  const [a, b] = await run(id);
  const batch = a.detail.batch;
  writeFileSync(workingDir + '/index.html', 'local');
  const result = await r.action(id, 'adopt', adopt(a));
  assert.deepEqual((result as { conflicts: string[] }).conflicts, ['index.html']);
  assert.equal(r.trees.list(id).length, 2);
  assert.equal(readFileSync(workingDir + '/index.html', 'utf8'), 'local');
  await assert.rejects(r.action(id, 'discardAll', { batch }));
  const path = r.trees.get(b.worktreeId!).path;
  writeFileSync(path + '/many.txt', '界'.repeat(25000));
  const large = comparison(r.trees, [{ ...b, checkpoint: r.trees.fingerprint(b.worktreeId!) }], []);
  assert(Buffer.byteLength(large) <= 65536 && large.includes('"truncated":true'));
  await assert.rejects(r.action(id, 'adopt', adopt(b)));
  const group = await preview(r, b);
  await r.action(id, 'discardAll', { confirmed: true, batch });
  assert.throws(() => process.kill(-group, 0), { code: 'ESRCH' });
  assert.equal(readFileSync(workingDir + '/index.html', 'utf8'), 'local');
  assert.equal(r.trees.list(id).length, 0);
});
test('high risk requires separate audit and explicit checkpoint approval', async (t) => {
  const { r, start, run, db } = setup(t);
  const id = await start(undefined, 'Race fixture risk-file', undefined, 'managed');
  const [a] = await run(id);
  assert.equal(a.detail.permission, 'managed');
  assert(a.detail.high);
  await assert.rejects(r.action(id, 'adopt', adopt(a)));
  await r.action(id, 'compareReview', { batch: a.detail.batch, provider: 'codex' });
  await run(id);
  await assert.rejects(r.action(id, 'adopt', adopt(a)));
  for (const p of builtins) if (p !== 'codex') agent(db, p, { enabled: false });
  await r.action(id, 'raceReview', choose(a));
  const audit = (await run(id)).at(-1)!;
  assert.equal(audit.provider, 'codex');
  assert.equal(audit.status, 'passed');
  assert(audit.detail.verified);
  await assert.rejects(r.action(id, 'adopt', choose(a)));
  await r.action(id, 'adopt', adopt(a));
});
test('strict admission rejects invalid models, providers and non-Git', async (t) => {
  const { start, r, db, workspaceId, base, token } = setup(t);
  await assert.rejects(() => start([token, 'other']));
  for (const models of [['a'], ['a', 'b', 'c', 'd'], ['a', 'bad\nvalue']])
    await assert.rejects(() => start(models));
  await assert.rejects(() =>
    r.start({
      workspaceId,
      id: randomUUID(),
      text: 'x',
      race: [{ provider: 'local-test' }, { provider: 'codex' }],
    }),
  );
  agent(db, 'codex', { enabled: false });
  await assert.rejects(() => start(['first', 'first']), /unavailable/);
  agent(db, 'codex', { enabled: true, runMode: 'cli' });
  await assert.rejects(() => start());
  agent(db, 'codex', { runMode: 'chat' });
  mkdirSync(base + '/plain');
  db.prepare('UPDATE workspaces SET path=? WHERE id=?').run(base + '/plain', workspaceId);
  await assert.rejects(() => start(), /Git/);
});

test('deadline of a single entry preserves the finished candidate for comparison', async (t) => {
  const { start, r, run, db, workspaceId } = setup(t);
  rules(db, workspaceId, { timeout: 5, bootstrap: false }, randomUUID());
  const id = await start(['race-slow', 'second']);
  const [slow, fast] = await run(id);
  assert.equal(slow.status, 'failed');
  assert.equal(fast.status, 'passed');
  assert.equal(fast.detail.evidence, 'unreviewed');
  await r.action(id, 'compareReview', { batch: fast.detail.batch, provider: 'codex' });
  const report = (await run(id)).at(-1)!;
  assert.equal(report.status, 'passed');
  await r.action(id, 'adopt', adopt(fast));
});

test('default race runs both lanes in a pnpm repository without offline bootstrap', async (t) => {
  const { workingDir, base, db, workspaceId, start, run, r } = setup(t);
  assert.equal(rules(db, workspaceId).bootstrap, false);
  writeFileSync(base + '/corepack', '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  writeFileSync(workingDir + '/pnpm-lock.yaml', "lockfileVersion: '9.0'\n");
  seed(workingDir, 'pnpm-lock.yaml');
  const id = await start();
  const nodes = await run(id);
  assert.deepEqual(nodes.map((n) => n.status), ['passed', 'passed']);
  for (const n of nodes) assert(existsSync(r.trees.get(n.worktreeId!).path + '/pnpm-lock.yaml'));
  await r.action(id, 'discardAll', { confirmed: true, batch: nodes[0].detail.batch });
  assert.equal(r.trees.list(id).length, 0);
});

function judgePeer(base: string) {
  writeFileSync(base + '/agy', '#!/bin/sh\nexec "' + process.execPath + '" "' +
    fileURLToPath(new URL('./agy-judge.mjs', import.meta.url)) + '" "$@"\n');
}

test('AGY workspace-write denial remains cancelled even with reject_once', async (t) => {
  const { r, base, workingDir } = setup(t);
  judgePeer(base);
  const job = { provider: 'antigravity', mode: 'workspace-write', workingDir, roleId: 'execution',
    taskGraphId: randomUUID(), prompt: 'host decision', timeout: 8000 } as const;
  let asked = false;
  const reply = await r.pool.run(job, (event) => {
    if (event.type === 'pending' && event.pending) {
      asked = true;
      assert(r.pool.decide(job, event.pending.id, false));
    }
  });
  assert(asked);
  assert.match(reply.text, /拒绝命令/);
});

test('three answer-only lanes reach a fresh read-only judge and survive empty-tree cleanup', async (t) => {
  const { start, run, r, token, base, workingDir } = setup(t);
  judgePeer(base);
  writeFileSync(workingDir + '/cache-policy.txt', '缓存有效期为 45 秒。');
  const id = await start(['plan-cache', 'plan-fresh', 'plan-guard'], '如何兼顾查询速度与数据时效？');
  const nodes = await run(id);
  assert.deepEqual(nodes.map((n) => n.status), ['passed', 'passed', 'passed']);
  assert(nodes.every((n) => n.detail.files === 0 && n.reply));
  assert.equal(new Set(nodes.map((n) => n.reply)).size, 3);
  const trees = r.trees.list(id);
  assert.equal(trees.length, 3);
  const pack = comparison(r.trees, nodes, [token]);
  assert(pack.includes('Read only. Synthesize primarily from the candidate answers below; if candidates disagree or make uncertain claims about the codebase, inspect the relevant project files read-only to verify facts. Do not modify files, run write commands, or rescan the whole repository.'));
  assert.match(pack, /consensus and disagreements, combine their strengths and fill gaps.*综合最优结论/);
  assert(!pack.includes('Score each'));
  for (const n of nodes) assert(pack.includes(n.reply));

  const huge = '中🌏"\\\n'.repeat(12000);
  const bounded = comparison(r.trees, nodes.map((n) => ({ ...n, reply: huge })), [token]);
  assert(Buffer.byteLength(bounded) <= 65536);
  for (const row of JSON.parse(bounded.split('\n').at(-1)!)) {
    assert(row.truncated && row.reply.length > 1000 && huge.startsWith(row.reply));
    assert(!/[\uD800-\uDBFF]$/.test(row.reply));
  }
  const secret = 'private-sentinel-never-split';
  const unsafe = comparison(r.trees, [
    { ...nodes[0], reply: 'a'.repeat(20975) + secret + huge },
    { ...nodes[1], reply: token },
    nodes[2],
  ], [secret, token]);
  assert(!unsafe.includes('private-sentinel') && !unsafe.includes(token));
  assert.deepEqual(JSON.parse(unsafe.split('\n').at(-1)!).map((row: any) => row.reply),
    ['[redacted]', '[redacted]', nodes[2].reply]);

  const batch = nodes[0].detail.batch;
  await r.action(id, 'compareReview', { batch, provider: 'antigravity' });
  const agy = (await run(id)).at(-1)!;
  assert.equal(agy.status, 'passed');
  assert.equal(agy.writeAccess, 0);
  assert.match(agy.reply, /拒绝命令后继续综合。缓存有效期为 45 秒。/);
  const judged = [...nodes, agy];
  assert(agy.detail.autoClosed);
  assert(!nodes.some((n) => n.sessionId === agy.sessionId));
  assert(r.nodes(id).every((n) => n.detail.raceResult === 'discarded'));
  assert.equal(r.trees.list(id).length, 0);
  assert(trees.every((tree) => !existsSync(tree.path)));
  assert.deepEqual(r.nodes(id).map((n) => n.reply), judged.map((n) => n.reply));
});

test('answer-only finish protects late edits in a failed lane before removing any tree', async (t) => {
  const { r, start, run } = setup(t);
  const id = await start(['race-fail', 'race-fail']);
  const nodes = await run(id);
  const batch = nodes[0].detail.batch;
  const trees = r.trees.list(id);
  writeFileSync(trees[1].path + '/late.txt', 'keep');
  assert.deepEqual(await r.action(id, 'discardAll', { batch, confirmed: true, emptyOnly: true }),
    { needsConfirmation: true });
  assert.equal(r.trees.list(id).length, 2);
  assert.equal(readFileSync(trees[1].path + '/late.txt', 'utf8'), 'keep');
  await r.action(id, 'discardAll', { batch, confirmed: true });
});

test('a credential straddling the reply budget reaches the judge only as [redacted]', async (t) => {
  const { start, run, db, r } = setup(t);
  const id = await start(['plan-cache', 'plan-fresh', 'plan-guard'], '如何兼顾查询速度与数据时效？redaction-fixture');
  const [a] = await run(id);
  // Simulate an unsafe historical reply, bypassing the live provider's own output filtering.
  db.prepare('UPDATE task_nodes SET reply=? WHERE id=?').run(
    'x'.repeat(20975) + ' sk-' + 'z'.repeat(40), a.id,
  );
  const batch = a.detail.batch;
  await r.action(id, 'compareReview', { batch, provider: 'codex' });
  const judge = (await run(id)).at(-1)!;
  assert.equal(judge.status, 'passed');
  assert.match(judge.reply, /综合最优结论/);
  assert(judge.detail.autoClosed);
  assert.equal(r.trees.list(id).length, 0);
});

test('race preserves a non-A lead and compacts live Codex prefixes and interleaved ACP tools', async (t) => {
  const { r, base, db, workspaceId, run } = setup(t);
  const fixture = readFileSync(
    new URL('../../../src/server/process/fixtures/antigravity.mjs', import.meta.url),
    'utf8',
  );
  const events = [
    ['a.ts', 'in_progress'], ['b.ts', 'in_progress'], ['a.ts', 'completed'], ['b.ts', 'failed'],
  ].map(([path, status]) => ({
    sessionUpdate: status === 'in_progress' ? 'tool_call' : 'tool_call_update',
    toolCallId: path, title: 'File ' + path, status,
  }));
  const send = "for (const update of " + JSON.stringify(events) +
    ") send({method:'session/update', params:{ sessionId:id, update }});";
  writeFileSync(base + '/agy', '#!' + process.execPath + '\n' +
    fixture.replace('const prompt = r.params', send + 'const prompt = r.params'));
  const id = String((await r.start({
    id: randomUUID(), workspaceId, text: 'Race fixture stream', provider: 'antigravity',
    race: [{ provider: 'codex', model: 'first' }, { provider: 'antigravity' }],
  })).graphId);
  const lead = () => db.prepare('SELECT lead FROM task_graphs WHERE id=?').get(id)?.lead;
  assert.equal(lead(), 'antigravity');
  const nodes = await run(id);
  assert.deepEqual(nodes.map((n) => n.status), ['passed', 'passed']);
  const tools = (i: number) =>
    JSON.parse(String(db.prepare('SELECT tools FROM task_nodes WHERE id=?').get(nodes[i].id)?.tools));
  assert.deepEqual(tools(0), ['我会先检查项目结构']);
  assert.deepEqual(tools(1), ['File a.ts completed', 'File b.ts failed']);
  const rows = db.prepare('SELECT status, archiveRef FROM role_threads WHERE graphId=?').all(id);
  assert.equal(rows.length, 2);
  assert(rows.every((r) => r.status === 'invalidated' && r.archiveRef === null));
  await r.action(id, 'discardAll', { batch: nodes[0].detail.batch, confirmed: true });
  assert.equal(lead(), 'antigravity');
});

test('15.8 direct, triple read-only race and judge warn without token approval; OS rejects writes', async (t) => {
  const { r, run, db, workspaceId } = setup(t);
  rules(db, workspaceId, { tokenLimit: 1, timeout: 12 }, randomUUID());
  const start = async (options: object) => String((await r.start({
    workspaceId, id: randomUUID(), provider: 'codex', text: '直连探针', ...options,
  })).graphId);
  const [direct] = await run(await start({ permission: 'workspace-write' }));
  assert.equal(direct.status, 'done');
  assert.equal(direct.detail.permission, 'workspace-write');
  assert(direct.detail.tokenWarning);
  const id = await start({
    text: '如何兼顾查询速度与数据时效？os-proof', permission: 'read-only',
    race: ['plan-cache', 'plan-fresh', 'plan-guard'].map((model) => ({ provider: 'codex', model })),
  });
  let overlap = false;
  for (let i = 0; i < 150 && r.runs.has(id); i++) {
    if (db.prepare("SELECT count(*) AS n FROM task_nodes WHERE graphId=? AND status='running' AND tools LIKE '%ls docs%'").get(id)?.n === 3) {
      overlap = true;
      break;
    }
    await wait(50);
  }
  const nodes = await run(id);
  assert(overlap, 'three supervised CLI processes overlap after OS rejection');
  assert.equal(new Set(nodes.map((n) => n.worktreeId)).size, 3);
  assert(nodes.every((n) => n.status === 'passed' && !n.writeAccess && n.detail.permission === 'read-only' &&
    n.detail.files === 0 && n.detail.tokenWarning));
  const batch = nodes[0].detail.batch;
  await r.action(id, 'compareReview', { batch, provider: 'codex' });
  const judge = (await run(id)).at(-1)!;
  assert.equal(judge.status, 'passed');
  assert(judge.detail.tokenWarning && !judge.writeAccess);
  assert(judge.detail.autoClosed);
  assert.equal(r.trees.list(id).length, 0);
});
test('15.8 token approval gates a future team dispatch, then executes rather than skips it', async (t) => {
  const { r, run, db, workspaceId } = setup(t);
  rules(db, workspaceId, { tokenLimit: 1 }, randomUUID());
  const id = String((await r.start({ workspaceId, id: randomUUID(), provider: 'codex',
    orchestrationMode: 'coordinated', text: '动态订单' })).graphId);
  const paused = await run(id);
  assert.equal(paused[0].status, 'passed');
  const next = paused.find((n) => n.status === 'waiting_approval')!;
  assert.equal(next.detail.reason, 'tokens');
  assert(!next.detail.started);
  await r.action(id, 'approve', { node: next.id });
  const completed = await run(id);
  assert(completed.find((n) => n.id === next.id)?.reply);
  assert.equal(completed.at(-1)?.detail.final, true);
});
test('16C: managed local and isolated, explicit defaults, read-only locks and per-tool MCP decisions', async (t) => {
  const { r, run, db, workspaceId, workingDir, base } = setup(t);
  const start = async (options: object) => String((await r.start({
    workspaceId, id: randomUUID(), provider: 'codex', text: 'edit probe', permission: 'managed',
    isolation: 'worktree', ...options,
  })).graphId);
  await assert.rejects(start({ permission: 'other' }));
  await assert.rejects(start({ discuss: { participants: [{ provider: 'codex' }, { provider: 'codex' }] } }), /自动放行/);
  rules(db, workspaceId, { timeout: 7 }, randomUUID());
  const [local] = await run(await start({ isolation: 'direct' }));
  assert.equal(local.detail.permission, 'managed');
  assert.equal(local.reply, 'Approved edit');
  assert.equal(readFileSync(workingDir + '/controlled.txt', 'utf8'), 'safe');
  unlinkSync(workingDir + '/controlled.txt');
  const [cmd] = await run(await start({ isolation: 'direct', text: 'command probe' }));
  assert.equal(cmd.reply, 'Approved command');
  const highRun = await start({ text: 'command probe auth' });
  const [high, audit] = await run(highRun);
  assert.equal(high.detail.permission, 'managed');
  assert(high.detail.high);
  assert.equal(audit.detail.permission, 'read-only');
  assert.equal(audit.detail.reason, 'risk');
  await r.cancel(highRun);
  const [read] = await run(await start({ isolation: 'direct', text: '只读分析' }));
  assert.equal(read.detail.permission, 'read-only');
  const server = r.servers.save(workspaceId, {
    label: 'Offline', transport: 'stdio', command: process.execPath,
    args: [fileURLToPath(new URL('./tools.mjs', import.meta.url))], enabled: true,
  });
  await r.servers.probe(workspaceId, server.id);
  r.servers.grant(workspaceId, server.id, true);
  judgePeer(base);
  const mcp = await start({ provider: 'antigravity', isolation: 'direct', text: 'managed MCP' });
  const external = await approval(db, mcp);
  assert.match(external.detail, /sp_.*lookup_local/);
  assert(r.pool.decide(r.active(mcp), external.id, false));
  const [result] = await run(mcp);
  assert.equal(result.detail.permission, 'managed');
  assert.equal(result.status, 'done');
  r.servers.grant(workspaceId, server.id, false);
  rules(db, workspaceId, { timeout: 7 }, randomUUID());
  const [n] = await run(await start({}));
  assert.equal(n.detail.permission, 'managed');
  assert.equal(n.reply, 'Approved edit');
  assert.equal(readFileSync(r.trees.get(n.worktreeId!).path + '/controlled.txt', 'utf8'), 'safe');
  assert(!existsSync(workingDir + '/controlled.txt'));
  rules(db, workspaceId, { managed: true }, randomUUID());
  const [inherited] = await run(await start({ permission: undefined, isolation: 'direct', text: 'command probe' }));
  assert.equal(inherited.reply, 'Approved command');
  assert.equal(inherited.detail.permission, 'managed');
  const manual = await start({ permission: 'workspace-write', isolation: 'direct', text: 'command probe' });
  assert.match((await approval(db, manual)).detail, /pnpm run typecheck/);
  await r.cancel(manual);
  const g = await start({ permission: 'workspace-write' });
  const pending = () => db.prepare('SELECT pending FROM task_nodes WHERE graphId=?').get(g)?.pending;
  for (let i = 0; i < 150 && !pending(); i++) await wait(50);
  assert(pending());
  assert.equal(r.nodes(g)[0].detail.permission, 'workspace-write');
  await r.cancel(g);
  rules(db, workspaceId, { execution: { readOnly: true } }, randomUUID());
  await assert.rejects(() => start({}));
  const [locked] = await run(await start({ text: '直连探针', permission: 'workspace-write' }));
  assert.equal(locked.writeAccess, 0);
  assert.equal(locked.detail.permission, 'read-only');
});

test('16A empty race: late edit blocks cleanup, clean follow-up preserves answers and injects only the latest synthesis', async (t) => {
  const { r, start, run, workspaceId } = setup(t);
  const graphId = await start(['plan-cache', 'plan-fresh', 'plan-guard'], '如何兼顾查询速度与数据时效？');
  const request = () => ({ workspaceId, graphId, id: randomUUID(), text: 'P0 那个怎么改？', provider: 'codex' });
  await assert.rejects(r.start(request()), /候选分支/);
  const lanes = await run(graphId);
  const batch = lanes[0].detail.batch;
  const secret = 'private-race-sentinel';
  const fallback = raceHandoff(lanes.map((n, i) => ({
    ...n, reply: i === 0 ? 'x'.repeat(2600) + secret : n.reply + '🌏'.repeat(4000),
  })), [secret]);
  assert(Buffer.byteLength(fallback) <= 8192 && fallback.includes('[redacted]') && !fallback.includes(secret));
  assert(fallback.includes(lanes[1].reply) && fallback.includes(lanes[2].reply) && !fallback.includes('�'));
  const trees = r.trees.list(graphId);
  const late = trees[2].path + '/late.txt';
  const stop = r.trees.stop.bind(r.trees);
  // Simulate an untracked file appearing after comparison, just as previews are stopped.
  r.trees.stop = async (id) => {
    await stop(id);
    writeFileSync(late, 'preserve');
  };
  await r.action(graphId, 'compareReview', { batch, provider: 'codex' });
  const history = await run(graphId);
  const judge = history.at(-1)!;
  assert.match(judge.reply, /综合最优结论/);
  const context = raceHandoff([...lanes, { ...judge, reply: 'older conclusion' }, judge], []);
  assert(context.includes('综合最优结论') && !context.includes('older conclusion') && !context.includes(lanes[0].reply));
  r.trees.stop = stop;
  assert(judge.detail.raceCleanupPending && !judge.detail.raceResult);
  await assert.rejects(r.start(request()), /候选分支/);
  assert.equal(readFileSync(late, 'utf8'), 'preserve');
  assert(trees.every((tree) => existsSync(tree.path)));
  assert.equal(r.trees.list(graphId).length, 3);
  unlinkSync(late);
  const group = await preview(r, lanes[0]);
  const next = request();
  await r.start({ ...next, afterBatch: batch });
  assert.throws(() => process.kill(-group, 0), { code: 'ESRCH' });
  const all = await run(graphId);
  assert.equal(r.trees.list(graphId).length, 0);
  assert(trees.every((tree) => !existsSync(tree.path)));
  assert.deepEqual(all.slice(0, -1).map((n) => n.reply), history.map((n) => n.reply));
  assert(all.slice(0, -1).every((n) => n.detail.raceResult === 'discarded'));
  assert.equal(all.at(-1)!.prompt, next.text);
  assert.equal(all.at(-1)!.reply, '先按用户隔离热点缓存。');
  assert(!history.some((n) => n.sessionId === all.at(-1)!.sessionId));
  await assert.rejects(r.start({ ...request(), afterBatch: batch }), /待发队列/);
});

test('16A latest successful judge supersedes the old failure, closes clean trees and hands off once', async (t) => {
  const { start, run, r, db, workspaceId, base } = setup(t);
  const graphId = await start(['plan-cache', 'plan-fresh', 'plan-guard'], '如何兼顾查询速度与数据时效？');
  const lanes = await run(graphId);
  const batch = lanes[0].detail.batch;
  const status = () => db.prepare('SELECT status FROM task_graphs WHERE id=?').get(graphId)?.status;
  writeFileSync(base + '/agy', '#!/bin/sh\nexit 1\n');
  await r.action(graphId, 'compareReview', { batch, provider: 'antigravity' });
  const failed = (await run(graphId)).at(-1)!;
  assert.equal(failed.status, 'failed');
  assert.equal(status(), 'failed');
  const group = await preview(r, lanes[0]);
  await r.action(graphId, 'compareReview', { batch, provider: 'codex' });
  const all = await run(graphId);
  assert.equal(status(), 'done');
  assert.equal(all[3].status, 'failed');
  assert.equal(all[4].status, 'passed');
  assert(all[4].detail.autoClosed && all.every((n) => n.detail.raceResult === 'discarded'));
  assert.equal(r.trees.list(graphId).length, 0);
  assert.throws(() => process.kill(-group, 0), { code: 'ESRCH' });
  for (const text of ['P0 那个怎么改？', '下一轮不重复交接']) {
    await r.start({ workspaceId, graphId, id: randomUUID(), text, provider: 'codex' });
    const n = (await run(graphId)).at(-1)!;
    assert.equal(n.status, 'done');
    assert.equal(n.detail.raceContext, text.startsWith('P0') ? batch : undefined);
    assert.equal(n.reply, text.startsWith('P0') ? '先按用户隔离热点缓存。' : '没有重复交接。');
  }
});

test('16A.2: a blocked race audit can only retry the same checkpoint or cancel', async (t) => {
  const { r, start, run, db } = setup(t);
  const id = await start(undefined, 'Race fixture risk-file blocked16');
  const [a] = await run(id);
  for (const p of builtins) if (p !== 'codex') agent(db, p, { enabled: false });
  await r.action(id, 'raceReview', choose(a));
  const audit = (await run(id)).at(-1)!;
  assert.equal(audit.detail.verdict, 'BLOCKED');
  await assert.rejects(r.action(id, 'approve', { node: audit.id }));
  await assert.rejects(r.action(id, 'adopt', adopt(a)));
  await r.action(id, 'retryNode', { node: audit.id });
  assert.equal((await run(id)).at(-1)!.detail.reason, 'blocked');
  writeFileSync(r.trees.get(a.worktreeId!).path + '/late', 'change');
  await assert.rejects(r.action(id, 'retryNode', { node: audit.id }), /Candidate changed/);
  await r.cancel(id);
  assert.equal(r.nodes(id).at(-1)!.status, 'cancelled');
});

import { discussSynthesis, discussHandoff } from '../src/discuss';
import { readdirSync } from 'node:fs';

function discussion(t: TestContext) {
  const f = setup(t);
  const path = f.base + '/plain';
  mkdirSync(path);
  f.db.prepare('UPDATE workspaces SET path=? WHERE id=?').run(path, f.workspaceId);
  const seat = (model: string) => ({ provider: 'codex', model });
  const send = async (more: object = {}) => String((await f.r.start({
    id: randomUUID(), workspaceId: f.workspaceId, provider: 'codex', model: 'first-judge',
    text: 'Discuss16', ...more,
  })).graphId);
  t.after(() => assert.deepEqual(readdirSync(path), []));
  return { ...f, seat, path, send, participants: ['fast-a', 'fast-b', 'fast-c'].map(seat) };
}

test('16B: non-Git concurrent OS read-only lanes, resynthesis and clean one-shot handoff', async (t) => {
  const { db, r, participants, send, run, seat } = discussion(t);
  const before = await send({ text: 'Follow16 prior', permission: 'read-only' });
  const [old] = await run(before);
  const id = await send({ graphId: before, discuss: { participants }, permission: 'workspace-write' });
  const nodes = (await run(id)).slice(1);
  assert.deepEqual(nodes.map((n) => n.slot), ['discuss-a', 'discuss-b', 'discuss-c', 'discuss-summary']);
  assert(nodes.every((n) => n.status === 'passed' && !n.worktreeId && !n.writeAccess && n.detail.permission === 'read-only'));
  assert.equal(new Set(nodes.map((n) => n.sessionId)).size, 4);
  assert.equal(r.trees.list(id).length, 0);
  const lanes = nodes.slice(0, 3);
  assert(Math.max(...lanes.map((n) => n.detail.started!)) < Math.min(...lanes.map((n) => n.detail.ended!)));
  assert(nodes[3].detail.started! >= Math.max(...lanes.map((n) => n.detail.ended!)));
  assert.match(nodes[3].reply, /first-judge:3/);
  assert.equal(db.prepare("SELECT count(*) n FROM role_threads WHERE slot LIKE 'discuss-%' AND (status='clean' OR archiveRef IS NOT NULL)").get()?.n, 0);
  const batch = nodes[0].id;
  await assert.rejects(r.action(id, 'rerun', { node: batch }));
  await assert.rejects(r.action(id, 'discussSynthesis', { batch: randomUUID(), synthesizer: seat('second-judge') }));
  await r.action(id, 'discussSynthesis', { batch, synthesizer: seat('second-judge') });
  const second = (await run(id)).at(-1)!;
  assert.match(second.reply, /second-judge:3/);
  assert.notEqual(second.sessionId, nodes[3].sessionId);
  for (const [i, expected] of ['fresh:latest', 'existing:none'].entries()) {
    await send({ graphId: id, text: 'Follow16 ' + i, permission: 'read-only', model: 'first-judge' });
    const next = (await run(id)).at(-1)!;
    assert.notEqual(next.sessionId, old.sessionId);
    assert.equal(next.reply, expected);
  }
  const large = { ...nodes[0], reply: '中文'.repeat(50000) };
  const token = 'ghp_' + 'x'.repeat(36);
  const unsafe = { ...nodes[1], reply: 'a'.repeat(31475) + ' ' + token };
  const packet = discussSynthesis([large, unsafe], []);
  assert(Buffer.byteLength(packet) <= 65536 && !packet.includes('ghp_') && packet.includes('[redacted]'));
  assert(Buffer.byteLength(discussHandoff(large, [])) <= 8192);
  assert(!discussHandoff({ ...unsafe, reply: 'a'.repeat(7780) + token }, [token]).includes('ghp_'));
  assert(discussSynthesis([large, { ...unsafe, reply: 'a'.repeat(31475) + token }], [token]).includes('[redacted]'));
});

test('16B: cancel a single lane, partial success still done; all failures skip synthesis', async (t) => {
  const { db, r, seat, send, run } = discussion(t);
  const id = await send({ discuss: { participants: ['stop-lane', 'fail-lane', 'fast-c'].map(seat), synthesizer: seat('solo') } });
  for (let i = 0; i < 100 && r.nodes(id)[0].status !== 'running'; i++) await wait(30);
  await r.action(id, 'cancelCandidate', { nodeId: r.nodes(id)[0].id });
  const nodes = await run(id);
  assert.deepEqual(nodes.map((n) => n.status), ['cancelled', 'failed', 'passed', 'passed']);
  assert.match(nodes[3].reply, /solo:1/);
  const status = (key: string) => db.prepare('SELECT status FROM task_graphs WHERE id=?').get(key)?.status;
  assert.equal(status(id), 'done');
  const bad = await send({ discuss: { participants: [seat('fail-lane'), seat('fail-lane')] } });
  assert.deepEqual((await run(bad)).map((n) => n.status), ['failed', 'failed']);
  assert.equal(status(bad), 'failed');
});

test('16B: strict admission, unavailable, conflicting options and sensitive models', async (t) => {
  const { db, seat, participants, send, token } = discussion(t);
  const discuss = { participants };
  for (const options of [
    { race: participants }, { playbookId: randomUUID() }, { orchestrationMode: 'coordinated' },
    { discuss: { participants: [participants[0]] } }, { discuss: { participants: [...participants, seat('four')] } },
    { discuss: { participants, writeAccess: 1 } }, { discuss: { participants, synthesizer: seat(token) } },
    { discuss: { participants: [seat('a b'), seat('ok')] } }, { discuss: { participants: [{ ...seat('a'), extra: true }, seat('b')] } },
  ]) await assert.rejects(send({ discuss, ...options }));
  agent(db, 'claude', { runMode: 'cli' });
  await assert.rejects(send({ discuss: { participants, synthesizer: { provider: 'claude' } } }));
  await assert.rejects(send({ discuss: { participants: [seat('ok'), { provider: 'claude' }] } }));
});

async function approval(db: Runner['db'], graphId: string) {
  for (let i = 0; i < 150; i++) {
    const row = db.prepare('SELECT pending,status,error FROM task_nodes WHERE graphId=?').get(graphId);
    if (row?.pending) return JSON.parse(String(row.pending));
    if (row?.status === 'failed') assert.fail(String(row.error));
    await wait(50);
  }
  assert.fail('missing approval');
}

test('16C: Pi RPC writes require a decision unless the workspace edit is managed', async (t) => {
  const { db, r, base, workspaceId, workingDir, run } = setup(t);
  writeFileSync(base + '/pi', '#!' + process.execPath + '\n' +
    readFileSync(new URL('../../core-runtime/test/pi-peer.mjs', import.meta.url), 'utf8'), { mode: 0o700 });
  rules(db, workspaceId, { timeout: 8 }, randomUUID());
  const start = async (permission: string) => String((await r.start({
    workspaceId, id: randomUUID(), provider: 'pi', model: 'loop/mock', isolation: 'direct', text: 'write', permission,
  })).graphId);
  const manual = await start('workspace-write');
  assert.match((await approval(db, manual)).detail, /approved/);
  assert(!existsSync(workingDir + '/approved'));
  await r.cancel(manual);
  const [result] = await run(await start('managed'));
  assert.equal(result.detail.permission, 'managed');
  assert.equal(result.status, 'done');
  assert.equal(readFileSync(workingDir + '/approved', 'utf8'), 'ok');
});

test('16C: managed race grants each isolated edit but never merges automatically', async (t) => {
  const { db, r, run, start, workspaceId, workingDir } = setup(t);
  rules(db, workspaceId, { timeout: 8 }, randomUUID());
  const id = await start(['first', 'second'], 'edit probe', undefined, 'managed');
  const nodes = await run(id);
  assert.equal(nodes.length, 2);
  for (const n of nodes) {
    assert.equal(n.reply, 'Approved edit');
    assert.equal(n.detail.permission, 'managed');
    assert.equal(readFileSync(r.trees.get(n.worktreeId!).path + '/controlled.txt', 'utf8'), 'safe');
  }
  assert(!existsSync(workingDir + '/controlled.txt'));
  await r.action(id, 'discardAll', { confirmed: true, batch: nodes[0].id });
});
