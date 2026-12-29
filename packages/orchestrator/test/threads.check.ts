import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { WarmProcessPool } from '@specpilot/core-runtime';
import { RoleThreadPool, suspension, type Job } from '../src/threads';
import { Runner } from '../src/runner';
import { changeDecision } from '../src/memory/decisions';
import { repository, seed } from './repository';
test('AGY lead is warm-only even when a task directory marker blocks resumable archives', async (c) => {
  const f = repository(),
    old = process.env.PATH;
  const pool = new WarmProcessPool(join(f.root, 'pool'));
  const threads = new RoleThreadPool(f.db, pool, 'local-test');
  c.after(async () => {
    process.env.PATH = old;
    await pool.close();
    f.db.close();
  });
  // Reproduce the binary DB marker seen with a task-<UUID> path. Only
  // change the temporary CLI fixture, never the shared archive validator.
  const native = readFileSync(
    new URL('../../../src/server/process/fixtures/antigravity.mjs', import.meta.url),
    'utf8',
  );
  const marker = 'task-' + crypto.randomUUID();
  writeFileSync(join(f.base, 'agy'), '#!' + process.execPath + '\n' + native.replace('ORCHARD_317', marker));
  process.env.PATH = f.path;
  const job: Job = {
    workingDir: f.workingDir,
    taskGraphId: f.graphId,
    provider: 'antigravity',
    roleId: 'thinking',
    slot: 'lead',
    prompt: 'REMEMBER_ORCHARD',
    timeout: 7000,
  };
  const run = (j: Job) => threads.run(crypto.randomUUID(), j, () => {});
  const plan = await run(job);
  const summary = await run({ ...job, prompt: '?' });
  assert.equal(plan.archiveRef, undefined);
  assert.equal(summary.archiveRef, undefined);
  assert.equal(summary.sessionId, plan.sessionId);
  assert.equal(summary.pid, plan.pid);
  assert.equal(summary.reused, true);
  assert(summary.text.startsWith(marker));
  assert.equal(threads.get(job)?.status, 'clean');
  assert.equal(threads.get(job)?.archiveRef, null);
  assert(pool.hasWarm(job));
  await pool.invalidate(job);
  assert.throws(() => process.kill(plan.pid, 0), { code: 'ESRCH' });
  await assert.rejects(pool.run({ ...job, mode: 'read-only', sessionId: plan.sessionId }), /禁止续接/);
  await assert.rejects(pool.run({ ...job, mode: 'read-only', archiveRef: marker }), /只读热会话/);
  const cold = await run({ ...job, prompt: '?' });
  assert(!cold.reused && cold.sessionId !== plan.sessionId && !cold.text.includes(marker));
  await pool.invalidateGraph(f.graphId);
  await assert.rejects(pool.run({ ...job, roleId: 'review', mode: 'workspace-write' }), /只读模式/);
  await assert.rejects(
    pool.run({ ...job, roleId: 'review', mode: 'read-only', sessionId: plan.sessionId }),
    /禁止续接/,
  );
  const regular = { ...job, slot: 'resumable' };
  const first = await run({ ...regular, prompt: 'start' });
  assert(first.archiveRef);
  const root = join(f.root, 'pool');
  const archives = () =>
    readdirSync(root).filter(
      (name) =>
        /^[a-f0-9-]{36}$/.test(name) &&
        (!existsSync(join(root, name, 'record.json')) || existsSync(join(root, name, 'antigravity-session.json'))),
    );
  const before = archives();
  assert.equal(before.length, 1);
  const completed = await run(regular);
  assert.equal(completed.sessionId, first.sessionId);
  assert.match(completed.text, /promptChars=/);
  assert.equal(completed.archiveRef, undefined);
  assert.deepEqual(archives(), before);
  assert.equal(threads.get(regular)?.status, 'invalidated');
  assert.equal(threads.get(regular)?.archiveRef, null);
  assert.equal(pool.hasWarm(regular), false);
  assert.throws(() => process.kill(completed.pid, 0), { code: 'ESRCH' });
  const next = await run({ ...regular, prompt: 'next' });
  assert.notEqual(next.sessionId, first.sessionId);
  assert(!next.reused && next.archiveRef);
  const race: Job = { ...regular, roleId: 'execution', slot: 'race-b', prompt: 'clean trial' };
  const saved = archives();
  const result = await run(race);
  assert.equal(result.archiveRef, undefined);
  assert.deepEqual(archives(), saved);
  assert.equal(threads.get(race)?.status, 'invalidated');
  assert(!pool.hasWarm(race));
  assert.throws(() => process.kill(result.pid, 0), { code: 'ESRCH' });
});

test('AGY lead: decision, reset, config, HEAD and cancellation drain the old channel', async (t) => {
  const f = repository(), token = crypto.randomUUID(), old = process.env.PATH;
  process.env.PATH = f.path;
  const r = new Runner(f.db, f.root, token);
  t.after(async () => {
    process.env.PATH = old;
    await r.close();
    f.db.close();
  });
  const job: Job = {
    workingDir: f.workingDir, taskGraphId: f.graphId, roleId: 'thinking', slot: 'lead',
    provider: 'antigravity', configHash: 'a', prompt: 'lead', timeout: 7000,
  };
  const run = () => r.threads.run(crypto.randomUUID(), job, () => {});
  let last = await run();
  const gone = () => assert.throws(() => process.kill(last.pid, 0), { code: 'ESRCH' });
  const fresh = async () => {
    const next = await run();
    gone();
    assert(!next.reused && next.sessionId !== last.sessionId && !next.archiveRef);
    last = next;
  };
  await changeDecision(f.db, r.pool, token, 'w', { text: '订单金额统一使用分' });
  gone();
  await fresh();
  await r.resetThread(f.graphId);
  gone();
  await fresh();
  job.configHash = 'b';
  await fresh();
  writeFileSync(join(f.workingDir, 'new.txt'), 'next');
  seed(f.workingDir, 'new.txt');
  await fresh();
  const controller = new AbortController();
  await assert.rejects(r.threads.run(crypto.randomUUID(), { ...job, prompt: 'HANG_READ_ONLY' }, (event) => {
    if (event.type === 'tool') controller.abort();
  }, controller.signal), /取消/);
  assert(controller.signal.aborted);
  gone();
  assert(!r.pool.hasWarm(job));
  for (const name of readdirSync(join(f.root, 'control'))) {
    const record = join(f.root, 'control', name, 'record.json');
    if (!existsSync(record)) continue;
    const { pid, taskContextProcessGroup, status } = JSON.parse(readFileSync(record, 'utf8'));
    assert.equal(status, 'exited');
    for (const group of [pid, taskContextProcessGroup])
      assert.throws(() => process.kill(-group, 0), { code: 'ESRCH' });
  }
});

test('L1 adopted supervisor replays pending turn without duplicate inference', async (c) => {
  const f = repository(),
    root = join(f.root, 'pool');
  writeFileSync(join(f.workingDir, 'fixture-behavior.json'), JSON.stringify({ interaction: 'command' }));
  const job = {
    taskGraphId: f.graphId,
    workingDir: f.workingDir,
    provider: 'codex',
    roleId: 'execution',
    runId: 'takeover',
    prompt: 'exact',
  };
  const child = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      `import {WarmProcessPool} from '@specpilot/core-runtime';await new WarmProcessPool(${JSON.stringify(root)}).run(${JSON.stringify(job)},v=>{if(v.pending)process.exit(0)})`,
    ],
    { env: { ...process.env, PATH: f.path }, stdio: 'inherit', timeout: 10000 },
  );
  assert.equal((await once(child, 'exit'))[0], 0);
  const pool = new WarmProcessPool(root);
  c.after(async () => {
    await pool.close();
    f.db.close();
  });
  await pool.recover(new Set(['takeover']));
  assert.equal(pool.replay('takeover').at(-1).type, 'pending');
  const result = await pool.resume('takeover', (v) => {
    if (v.type === 'pending' && v.pending) assert.ok(pool.decide(job, v.pending.id, true));
  });
  assert.equal(result.text, 'DECISION_accept');
  assert.equal(readFileSync(join(f.workingDir, 'inferences.ndjson'), 'utf8').trim().split('\n').length, 1);
});
test('L2 clean archive, AGY steer drains and resumes; L3 dirty creates fresh session', async (c) => {
  const f = repository(),
    pool = new WarmProcessPool(join(f.root, 'pool')),
    old = process.env.PATH;
  process.env.PATH = f.path;
  c.after(async () => {
    process.env.PATH = old;
    await pool.close();
    f.db.close();
  });
  const threads = new RoleThreadPool(f.db, pool, 'secret-token');
  const job: Job = {
    workingDir: f.workingDir,
    taskGraphId: f.graphId,
    provider: 'antigravity',
    roleId: 'execution',
    prompt: 'REMEMBER_ORCHARD',
    timeout: 7000,
  };
  const run = (prompt: string) => threads.run('a', { ...job, prompt }, () => {});
  const a = await run(job.prompt);
  await pool.invalidate(job);
  assert.equal((await run('?')).sessionId, a.sessionId);
  const hang = run('HANG_HISTORY');
  const path = join(f.workingDir, 'hang-pid');
  for (let i = 0; i < 80 && !existsSync(path); i++) await wait(40);
  const pid = Number(readFileSync(path));
  assert.ok(await threads.control.steer('a', '?'));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  assert.equal((await hang).sessionId, a.sessionId);
  threads.invalidate(f.graphId);
  const b = await run('?');
  assert.notEqual(a.sessionId, b.sessionId);
  const sessions = new Set([b.sessionId]);
  for (let i = 0; i < 2; i++) {
    const review = await threads.run('r', { ...job, roleId: 'review' }, () => {});
    assert(!review.reused && !review.archiveRef && !sessions.has(review.sessionId));
    sessions.add(review.sessionId);
    assert.throws(() => process.kill(review.pid, 0), { code: 'ESRCH' });
  }
  assert.equal(suspension('429'), 'rate_limit');
  assert.equal(suspension('Auth Expired'), 'auth_expired');
});
test('Claude in-turn steer and Codex stale turn reset', async (c) => {
  const f = repository(),
    pool = new WarmProcessPool(join(f.root, 'pool')),
    old = process.env.PATH;
  process.env.PATH = f.path;
  c.after(async () => {
    process.env.PATH = old;
    await pool.close();
    f.db.close();
  });
  const threads = new RoleThreadPool(f.db, pool, 'secret-token');
  const job: Job = {
    workingDir: f.workingDir,
    taskGraphId: f.graphId,
    provider: 'claude',
    roleId: 'execution',
    prompt: 'original',
    timeout: 8000,
  };
  writeFileSync(
    join(f.workingDir, 'fixture-behavior.json'),
    JSON.stringify({ steerRead: true, noInteraction: true, delay: 600 }),
  );
  const response = threads.run('c', job, () => {});
  for (let i = 0; i < 100 && !existsSync(join(f.workingDir, 'observation.json')); i++) await wait(25);
  assert.equal(await threads.control.steer('c', 'extra'), true);
  assert.ok((await response).sessionId);
  job.provider = 'codex';
  const a = await threads.run('a', job, () => {});
  f.db.prepare("UPDATE role_threads SET lastTurnId='drift' WHERE provider='codex'").run();
  const b = await threads.run('b', { ...job, handoff: () => ' use actual changes' }, () => {});
  assert.notEqual(a.sessionId, b.sessionId);
  assert.match(readFileSync(join(f.workingDir, 'inferences.ndjson'), 'utf8'), /use actual changes/);
});
