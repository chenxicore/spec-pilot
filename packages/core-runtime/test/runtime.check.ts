import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { codexLoginState } from '../src/providers';
import { fixture } from './fixture';
import { buildCleanPrompt, WarmProcessPool, readDurableRecord, type Turn } from '../src/index';

function setup(c: TestContext, behavior: object = {}, idleMs = 30000) {
  const f = fixture(behavior),
    path = process.env.PATH;
  process.env.PATH = f.path;
  const supervisors: Parameters<typeof readDurableRecord>[0][] = [];
  let group = 0;
  const pool = new WarmProcessPool(f.root, {
    idleMs,
    onStart: (h) => {
      supervisors.push(h);
      c.after(() => {
        group = readDurableRecord(h)?.taskContextProcessGroup ?? 0;
        assert.ok(group > 1);
        gone(-group);
      });
    },
  });
  c.after(async () => {
    process.env.PATH = path;
    await pool.close();
  });
  const t: Turn = {
    taskGraphId: 'graph',
    roleId: 'execute',
    workingDir: f.workingDir,
    provider: 'codex',
    prompt: '  你好\n',
    timeout: 6000,
  };
  return { pool, t, supervisors, read: (file: string) => readFileSync(join(f.workingDir, file), 'utf8') };
}
function gone(pid: number) {
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
}
test('Codex status checks stderr, stdout, exit code and timeout without echoing credentials', () => {
  const configured = { status: 0, stdout: '', stderr: 'Warning\n\x1b[32mAPI key configured\x1b[0m (masked)' };
  assert.equal(codexLoginState(configured), 'signedIn');
  assert.equal(codexLoginState({ status: 0, stdout: 'Logged in using ChatGPT', stderr: '' }), 'signedIn');
  assert.equal(codexLoginState({ status: 1, stdout: '', stderr: 'Not logged in' }), 'signedOut');
  assert.equal(codexLoginState({ ...configured, status: 1 }), 'unknown');
  assert.equal(codexLoginState({ ...configured, status: null, error: Error('ETIMEDOUT') }), 'unknown');
  assert.equal(codexLoginState({ ...configured, stderr: 'No API key configured' }), 'unknown');
});
test('exact prompt and bounded pointers', () => {
  assert.equal(buildCleanPrompt('  文\n', { paths: [] }), '  文\n');
  assert.match(buildCleanPrompt('x', { rollback: true, paths: ['a.txt'] }), /a.txt/);
  assert.throws(() => buildCleanPrompt('', { anchor: 'x'.repeat(401) }));
});
test('warm Codex over UDS, delta, redaction and idle ESRCH', async (c) => {
  const secret = 'sk-' + 'a'.repeat(32);
  const { t, pool, read } = setup(c, { text: secret + '字'.repeat(500), chunkSize: 13 }, 150);
  const events: unknown[] = [];
  const a = await pool.run(t, (v) => events.push(v)),
    b = await pool.run({ ...t, ...a });
  assert.equal(a.pid, b.pid);
  assert.ok(b.reused);
  assert.equal(read('requests.ndjson').match(/"initialize"/g)?.length, 1);
  assert.equal(JSON.parse(read('inferences.ndjson').split('\n')[0]).prompt, t.prompt);
  assert.ok(!JSON.stringify(events).includes(secret) && events.length > 3);
  assert.ok(!a.text.includes(secret));
  await sleep(900);
  gone(a.pid);
});
test('single decision and steer', async (c) => {
  const { t, pool } = setup(c, { interaction: 'command' });
  const result = await pool.run(t, (v) => {
    if (v.type === 'pending' && v.pending) {
      const id = v.pending.id;
      void pool.steer(t, 'hello').then((ok) => {
        assert.ok(ok);
        assert.ok(pool.decide(t, id, true));
        assert.equal(pool.decide(t, id, true), false);
      });
    }
  });
  assert.equal(result.text, 'DECISION_accept');
});
test('private ACP warm + cold archive and exact usage', async (c) => {
  const { t, pool } = setup(c);
  t.provider = 'antigravity';
  t.prompt = 'REMEMBER_ORCHARD';
  const a = await pool.run(t),
    b = await pool.run({ ...t, ...a, prompt: '?' });
  assert.equal(a.pid, b.pid);
  assert.equal(b.usage?.cachedInputTokens, 900);
  await pool.invalidate(t);
  const d = await pool.run({ ...t, ...b, prompt: '?' });
  assert.notEqual(d.pid, b.pid);
  assert.match(d.text, /ORCHARD_317/);
});
test('Claude archive is resumable', async (c) => {
  const { t, pool } = setup(c, { noInteraction: true });
  t.provider = 'claude';
  const a = await pool.run(t),
    b = await pool.run({ ...t, ...a });
  assert.ok(a.archiveRef && b.archiveRef);
  assert.equal(a.sessionId, b.sessionId);
});
test('cancel ignores late writes, TERM-resistant process group gone', async (c) => {
  const { t, pool, read } = setup(c);
  t.provider = 'antigravity';
  t.prompt = 'HANG_HISTORY';
  const running = assert.rejects(pool.run(t), /已取消/);
  for (let i = 0; i < 100 && !existsSync(join(t.workingDir, 'hang-pid')); i++) await sleep(40);
  const pid = Number(read('hang-pid'));
  await pool.invalidate(t, 'cancel');
  await running;
  gone(pid);
  assert.equal(existsSync(join(t.workingDir, 'late.txt')), false);
});

test('branch change revokes an idle worker without another turn', async (c) => {
  const { t, pool } = setup(c);
  mkdirSync(join(t.workingDir, '.git'));
  const ref = join(t.workingDir, '.git', 'HEAD');
  writeFileSync(ref, 'ref: refs/heads/a');
  const a = await pool.run(t);
  writeFileSync(ref, 'ref: refs/heads/b');
  await sleep(1000);
  gone(a.pid);
});

import { DatabaseSync } from 'node:sqlite';
import { renameSync } from 'node:fs';
import { codexEnvironment } from '../src/providers';
test('BYOS respects both an unset and a custom Codex home', (c) => {
  const prior = process.env.CODEX_HOME;
  c.after(() => {
    if (prior === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prior;
  });
  delete process.env.CODEX_HOME;
  assert.equal(codexEnvironment().CODEX_HOME, undefined);
  process.env.CODEX_HOME = fixture().base;
  assert.equal(codexEnvironment().CODEX_HOME, process.env.CODEX_HOME);
});
test('recover removes missing control records only with confirmed dead groups', async (c) => {
  const f = fixture(),
    previous = process.env.PATH;
  process.env.PATH = f.path;
  const pool = new WarmProcessPool(f.root);
  const db = new DatabaseSync(join(f.root, 'control.db'));
  c.after(async () => {
    process.env.PATH = previous;
    db.close();
    await pool.close();
  });
  const turn: Turn = {
    workingDir: f.workingDir,
    taskGraphId: 'test',
    roleId: 'r',
    provider: 'codex',
    prompt: 'test',
  };
  await pool.run(turn);
  const owner = db.prepare('SELECT * FROM owners').get()!;
  const handle = JSON.parse(String(owner.handle));
  assert.ok(handle.taskContextProcessGroup > 1);
  await pool.invalidate(turn);
  renameSync(handle.recordPath, join(f.root, 'missing'));
  const seed = db.prepare('INSERT OR REPLACE INTO owners VALUES(?,?)');
  seed.run(owner.id, JSON.stringify({ ...handle, pid: process.pid }));
  await assert.rejects(pool.recover(), /未确认退出/);
  assert.ok(db.prepare('SELECT 1 FROM owners').get());
  seed.run(owner.id, owner.handle);
  await pool.recover();
  assert.equal(db.prepare('SELECT 1 FROM owners').get(), undefined);
});
test('read-only ACP cannot write to the workspace and does not reuse writable group', async (c) => {
  const { t, pool } = setup(c);
  t.provider = 'antigravity';
  const a = await pool.run(t);
  const cli = join(t.workingDir, '..', 'agy');
  const wrapper = readFileSync(cli, 'utf8');
  writeFileSync(
    cli,
    wrapper.replace('exec "', 'if (printf probe > denied.txt) 2>/dev/null; then exit 2; fi\nexec "'),
  );
  const b = await pool.run({ ...t, ...a, mode: 'read-only' });
  assert.equal(existsSync(join(t.workingDir, 'denied.txt')), false);
  assert.notEqual(a.pid, b.pid);
  gone(a.pid);
  assert.equal(b.reused, false);
});
test('malformed handshake yields a controlled error and drains the group', async (c) => {
  const { t, pool } = setup(c);
  writeFileSync(join(t.workingDir, '..', 'codex'), '#!/bin/sh\necho malformed\ncat >/dev/null\n');
  await assert.rejects(pool.run(t), /握手事件格式错误/);
});

import { prepare } from '../src/session';
import { realpathSync } from 'node:fs';
test('read-only Codex top-level config precedes app-server and profile remains read-only', (c) => {
  const f = fixture();
  const previous = process.env.CODEX_HOME;
  const path = process.env.PATH;
  process.env.PATH = f.path;
  process.env.CODEX_HOME = f.base;
  c.after(() => {
    process.env.PATH = path;
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  });
  const instructions = join(f.base, 'instructions.md');
  writeFileSync(instructions, 'fixture');
  writeFileSync(join(f.base, 'config.toml'), 'model_instructions_file = "instructions.md"');
  const { invocation } = prepare(
    f.root,
    {
      provider: 'codex',
      mode: 'read-only',
      workingDir: f.workingDir,
      taskGraphId: 'test',
      roleId: 'thinking',
      prompt: 'test',
    },
    [],
  );
  const scratch = invocation.env.TMPDIR!;
  try {
    assert.deepEqual(invocation.args.slice(-5), [
      '-c',
      'sqlite_home=' + JSON.stringify(scratch),
      '-c',
      'log_dir=' + JSON.stringify(scratch),
      'app-server',
    ]);
    assert.equal(invocation.env.CODEX_SQLITE_HOME, scratch);
    assert.equal(realpathSync(join(invocation.env.CODEX_HOME!, 'instructions.md')), instructions);
    assert.equal(realpathSync(join(invocation.env.CODEX_HOME!, 'config.toml')), join(f.base, 'config.toml'));
  } finally {
    invocation.cleanup();
  }
  assert.equal(existsSync(scratch), false);
  assert.equal(readFileSync(instructions, 'utf8'), 'fixture');
});

test('Phase 9A identical model + role isolates slot, config and graph-wide invalidation', async (c) => {
  const { t, pool } = setup(c);
  const lead = { ...t, slot: 'lead', configHash: 'a' };
  const a = await pool.run(lead);
  const b = await pool.run({ ...lead, slot: 'worker' });
  const d = await pool.run({ ...lead, configHash: 'b' });
  assert.equal(new Set([a.pid, b.pid, d.pid]).size, 3);
  assert.ok(pool.hasWarm(lead));
  assert.ok(!pool.hasWarm({ ...lead, provider: 'claude' }));
  await pool.invalidateGraph(t.taskGraphId);
  for (const item of [a, b, d]) gone(item.pid);
});

import { codexHome } from '../src/codex-home';
import { statSync, symlinkSync } from 'node:fs';
test('private Codex writer separates BYOS roots, config, sqlite and sessions; rejects nested or linked homes', (t) => {
  const prior = process.env.CODEX_HOME;
  t.after(() => {
    if (prior === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prior;
  });
  const f = fixture(),
    profile = join(f.base, 'profile');
  mkdirSync(profile);
  mkdirSync(f.root);
  process.env.CODEX_HOME = profile;
  const auth = join(profile, 'auth.json');
  const config = join(profile, 'config.toml');
  const source =
    'model_provider = "custom"\nmodel="fixture"\nnotify=["forbidden"]\n[model_providers.custom]\nbase_url="https://example.invalid/v1"\nwire_api="responses"\nrequires_openai_auth=true\n[permissions.sp_other]';
  writeFileSync(config, source);
  writeFileSync(auth, '{}');
  const home = codexHome(f.root);
  assert.equal(statSync(home).mode & 0o777, 0o700);
  assert.equal(realpathSync(join(home, 'auth.json')), auth);
  assert.notEqual(realpathSync(join(home, 'config.toml')), config);
  const projected = readFileSync(join(home, 'config.toml'), 'utf8');
  assert.match(projected, /example.invalid/);
  assert.doesNotMatch(projected, /forbidden|permissions|sp_other/);
  mkdirSync(join(home, 'sessions'));
  assert.equal(codexHome(f.root), home);
  assert(!existsSync(join(profile, 'sessions')));
  assert.equal(readFileSync(config, 'utf8'), source);
  assert.throws(() => codexHome(profile), /Overlapping/);
  process.env.CODEX_HOME = join(f.base, 'second');
  const second = codexHome(f.root);
  assert.notEqual(second, home);
  assert(!existsSync(join(second, 'auth.json')));
  assert(!existsSync(join(second, 'sessions')));
  symlinkSync(auth, join(second, 'auth.json'));
  assert.throws(() => codexHome(f.root), /Unexpected/);
  process.env.CODEX_HOME = join(f.base, 'third');
  const third = codexHome(f.root);
  symlinkSync(profile, join(third, 'sessions'));
  assert.throws(() => codexHome(f.root), /Linked/);
  process.env.CODEX_HOME = 'relative';
  assert.throws(() => codexHome(f.root), /absolute/);
});

import { renewRelayLease } from '../src/index';
import { turnClock, turnDeadline } from '../src/turn-clock';
test('silence windows renew beyond an hour and pause for bounded interactions', (c) => {
  c.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const tick = (ms: number) => c.mock.timers.tick(ms);
  for (const timeout of [undefined, 300000, 5000]) {
    const idle = timeout ?? 300000;
    let expired = 0;
    const clock = turnClock(turnDeadline(timeout), () => { expired++; }, timeout);
    for (let elapsed = 0; elapsed < 3700000; elapsed += idle - 1) {
      tick(idle - 1);
      clock.activity();
    }
    clock.activity(Date.now() + 120000);
    tick(119999);
    clock.activity();
    tick(idle - 1);
    assert.equal(expired, 0);
    tick(1);
    assert.equal(expired, 1);
    clock.clear();
  }
});

test('idle persistence throttles streams, not the timer or approval transitions', (c) => {
  c.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const tick = (ms: number) => c.mock.timers.tick(ms);
  for (const [timeout, interval] of [[120, 50], [603, 150], [300000, 5000]]) {
    const writes: number[] = [];
    let expired = 0;
    const start = turnDeadline(timeout);
    const clock = turnClock(start, () => expired++, timeout, next => writes.push(next));
    for (let i = 1; i < interval * 2; i++) {
      tick(1);
      clock.activity();
      assert.equal(writes.length, i < interval ? 0 : 1);
    }
    tick(1);
    clock.activity();
    assert.deepEqual(writes, [start + interval, start + interval * 2]);
    const until = Date.now() + 10;
    clock.activity(until);
    clock.activity(until);
    clock.activity();
    assert.deepEqual(writes.slice(2), [until + timeout, Date.now() + timeout]);
    tick(1);
    clock.activity();
    tick(timeout - 1);
    assert.equal(expired, 0);
    assert.equal(writes.length, 4);
    tick(1);
    assert.equal(expired, 1);
    clock.clear();
  }
  const writes: number[] = [];
  const recovered = turnClock(turnDeadline(120600), assert.fail, 600, next => writes.push(next));
  recovered.activity(Date.now() + 120000, true);
  assert.deepEqual(writes, []);
  recovered.activity();
  assert.deepEqual(writes, [Date.now() + 600]);
  recovered.clear();
});

test('600ms idle: real reasoning pulses renew; subsequent silence expires and drains', async (c) => {
  const { pool, t, supervisors } = setup(c, { delay: 1700, pulses: 7 });
  // Measure turn silence independently of cold CLI startup under load.
  const warm = await pool.run(t);
  const start = Date.now();
  const events: string[] = [];
  const result = await pool.run({ ...t, ...warm, timeout: 600 }, event => events.push(JSON.stringify(event)));
  assert(result.reused);
  assert.equal(events.filter(e => e.includes('webSearch')).length, 3);
  assert(Date.now() - start > 1200);
  const active = readDurableRecord(supervisors[0])!;
  assert(Date.parse(active.deadlineAt) > Date.parse(active.startedAt) + 24 * 3600_000);
  assert.throws(() => renewRelayLease({ ...supervisors[0], ownerToken: crypto.randomUUID() }), /所有权/);
  assert.match(result.text, /公开回复/);
  assert(!JSON.stringify(events).includes('PRIVATE_REASONING'));
  const since = Date.now();
  await assert.rejects(pool.run({ ...t, ...result, timeout: 600,
    prompt: 'STALL_AFTER_PULSES' }), /执行超时/);
  assert(Date.now() - since >= 7 * 200 + 590);
  const stalled = readDurableRecord(supervisors[0])!;
  assert.equal(stalled.status, 'exited');
  gone(-stalled.taskContextProcessGroup!);
});

import { archiveSession } from '../src/session';
test('delayed AGY database flush publishes only the validated retry', async () => {
  const f = fixture();
  const data = join(f.base, 'state');
  mkdirSync(f.root);
  mkdirSync(join(data, 'conversations'), { recursive: true });
  const archive = archiveSession(f.root, {
    taskGraphId: 'g', roleId: 'execution', workingDir: f.workingDir, provider: 'antigravity', prompt: '?',
  }, [], { data, claudeId: '' });
  const id = crypto.randomUUID();
  const pending = archive.archive(id, () => false);
  writeFileSync(join(data, 'conversations', id + '.db'), 'SQLite format 3\0ready');
  const ref = await pending;
  assert.ok(ref);
  assert.equal(JSON.parse(readFileSync(join(f.root, ref, 'record.json'), 'utf8')).result.sessionId, id);
});

test('real pending ACP interaction survives two idle intervals and still drains', async (c) => {
  const { pool, t } = setup(c);
  const acp = { ...t, provider: 'antigravity' as const };
  const turn = { ...acp, ...await pool.run(acp), prompt: 'ASK_PERMISSION', timeout: 600 };
  let asked = false;
  const result = await pool.run(turn, (e) => {
    if (e.type !== 'pending' || !e.pending) return;
    asked = true;
    const id = e.pending.id;
    setTimeout(() => assert(pool.decide(turn, id, false)), 1300);
  });
  assert.ok(asked);
  assert.equal(result.text, 'DECLINED_CONTINUED');
  await pool.invalidateGraph(t.taskGraphId);
  assert(!pool.hasWarm(t));
});

import { codexStep, codexSteps } from '../src/codex-step';
test('Codex summaries redact before truncation and correlate sparse completions', () => {
  const command = (command: string) => codexStep({ type: 'commandExecution', command }, ['private-value']);
  assert.equal(command("/bin/zsh -lc 'rg abc packages/'"), 'rg abc packages/');
  assert.equal(command('ls ' + 'a/dir/'.repeat(32))?.length, 120);
  for (const unsafe of ['cat .env', 'rg $HOME', 'cat private-value', 'rg sk-' + 'x'.repeat(36),
    'ls ' + 'dir/'.repeat(40) + 'private-value', 'cat key.pem', 'rg --token abc', 'ls; env'])
    assert.equal(command(unsafe), undefined);
  const summarize = codexSteps([]);
  const a = { type: 'fileChange', id: '1' }, b = { type: 'commandExecution', id: '2' };
  assert.equal(summarize({ ...a, changes: [{ path: 'docs/a.md', diff: 'private-value' }] }, true).label, 'docs/a.md');
  assert.equal(summarize({ ...b, command: 'git status' }, true).label, 'git status');
  assert.deepEqual(summarize(a, false), { label: 'docs/a.md', stepId: 1 });
  assert.deepEqual(summarize(b, false), { label: 'git status', stepId: 2 });
  assert.equal(summarize(a, true).label, 'fileChange');
  assert.deepEqual(summarize({ ...a, changes: [{ path: 'docs/final.md' }] }, false),
    { label: 'docs/final.md', stepId: 3 });
});
test('Codex stream and final redact across the 256 KiB display boundary', async (c) => {
  const secret = 'sk-' + 'b'.repeat(36);
  const text = 'a'.repeat(262130) + ' ' + secret + ' end'.repeat(200);
  const { t, pool } = setup(c, { text, chunkSize: 32768 });
  let live = '';
  const result = await pool.run(t, (e) => {
    if (e.type === 'delta') {
      live = e.replace ? e.text : live + e.text;
      assert(!live.includes('sk-') && live.length <= 262144);
    }
  });
  assert.equal(result.text.length, 262144);
  assert(result.text.startsWith(text.slice(0, 262130)));
  assert.equal(live, result.text);
  assert(!result.text.includes('sk-'));
});

test('Claude plan handshake is normalized only in read-only; sandbox and tool denial remain active', async (c) => {
  const { pool, t } = setup(c, { readOnlyObservation: true });
  const result = await pool.run({ ...t, provider: 'claude', mode: 'read-only', roleId: 'review' },
    (event) => assert.notEqual(event.type, 'pending'));
  assert.equal(JSON.parse(result.text).writeBlocked, true);
  for (const name of ['blocked.txt', 'controlled.txt']) assert(!existsSync(join(t.workingDir, name)));
});

for (const [mode, returned] of [['workspace-write', 'plan'], ['read-only', 'unknown']] as const) {
  test('Claude rejects ' + returned + ' handshake in ' + mode, async (c) => {
    const { pool, t } = setup(c);
    const peer = join(t.workingDir, '..', 'claude');
    writeFileSync(peer, '#!' + process.execPath + '\n' + `
      require('readline').createInterface({ input: process.stdin }).on('line', line => {
        const request = JSON.parse(line);
        if (request.request.subtype === 'initialize') console.log(JSON.stringify({
          type: 'control_response', response: { request_id: request.request_id, subtype: 'success',
            response: { current_permission_mode: '${returned}' } }
        }));
      });
    `);
    await assert.rejects(pool.run({ ...t, provider: 'claude', mode }), /Claude 未确认手动工具审批模式/);
  });
}
