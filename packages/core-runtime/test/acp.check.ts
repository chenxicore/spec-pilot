import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, appendFileSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import {
  AcpTransport,
  profiles,
  WarmProcessPool,
  identity,
  readDurableRecord,
  type LocalAgent,
  selectModel,
  type Turn,
} from '../src/index';
import { fixture } from './fixture';
import { peer } from './acp-fixture';
test('native AGY review accepts tool updates without an activity callback and still denies permission', () => {
  const sessionId = crypto.randomUUID();
  const tools: string[] = [],
    sent: object[] = [];
  const acp = AcpTransport(profiles.antigravity, {
    mode: 'read-only',
    prompt: 'review',
    tool: (name, state) => tools.push(name + ':' + state),
    send: (packet) => sent.push(packet),
  });
  const frame = (packet: object) => acp.push(JSON.stringify({ jsonrpc: '2.0', ...packet }) + '\n');
  const update = (update: object) => frame({ method: 'session/update', params: { sessionId, update } });
  acp.start();
  frame({ id: 1, result: { protocolVersion: 1 } });
  frame({ id: 2, result: { sessionId, modes: { availableModes: [{ id: 'plan' }] } } });
  frame({ id: 3, result: {} });
  update({ sessionUpdate: 'tool_call', title: 'File', status: 'in_progress' });
  frame({
    id: 'ask',
    method: 'session/request_permission',
    params: {
      sessionId,
      toolCall: { title: 'File' },
      options: [{ kind: 'allow_once', optionId: 'once' }],
    },
  });
  assert.deepEqual(sent.at(-1), { jsonrpc: '2.0', id: 'ask', result: { outcome: { outcome: 'cancelled' } } });
  update({ sessionUpdate: 'tool_call_update', title: 'File', status: 'failed' });
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'REJECT' } });
  frame({ id: 4, result: { stopReason: 'end_turn' } });
  const result = acp.finish();
  assert.equal(result.protocolError, undefined);
  assert.equal(result.stdout, 'REJECT');
  assert.deepEqual(tools, ['File:in_progress', 'File:failed']);
});

test('ACP trust rejects dangerous environment, command, argv and hash drift; model precedence', () => {
  const { base } = fixture(),
    cmd = peer(base);
  for (const k of [
    'PATH',
    'HOME',
    'TMPDIR',
    'NODE_OPTIONS',
    'LD_PRELOAD',
    'DYLD_X',
    'ELECTRON_RUN_AS_NODE',
    'SP_AUTH',
    'SP_SOCKET',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'CODEX_HOME',
  ])
    assert.throws(() => identity(cmd, [], { [k]: 'forbidden' }));
  for (const cmd of ['/bin/sh', 'npx', 'uvx', 'sh -c', './app']) assert.throws(() => identity(cmd, [], {}));
  assert.throws(() => identity(cmd, ['-c', 'script'], {}));
  assert.equal(selectModel('a', 'b', 'c', 'd'), 'a');
  assert.equal(selectModel(undefined, 'b', 'c', 'd'), 'b');
  assert.equal(selectModel(undefined, undefined, 'c', 'd'), 'c');
  assert.equal(selectModel(undefined, undefined, undefined, 'd'), 'd');
  assert.equal(selectModel(), undefined);
});
test('local ACP process: private env, refusal, non-UUID, no usage, single approval, timeout, cancel, ESRCH', async (t) => {
  const f = fixture(),
    command = peer(f.base),
    handles: Parameters<typeof readDurableRecord>[0][] = [];
  const env = { PRIVATE_FIELD: 'hidden-123456789' },
    local: LocalAgent = {
      id: `local-${crypto.randomUUID()}`,
      name: 'Peer',
      command,
      argv: [],
      ...identity(command, [], env),
      env,
      models: ['local/tiny'],
      write: true,
    };
  const pool = new WarmProcessPool(f.root, { onStart: (h) => handles.push(h) });
  t.after(() => pool.close());
  const job: Turn = {
    provider: local.id,
    local,
    taskGraphId: crypto.randomUUID(),
    workingDir: f.workingDir,
    roleId: 'execution',
    mode: 'read-only',
    prompt: 'hello',
    model: 'local/tiny',
    timeout: 5000,
  };
  const a = await pool.run(job);
  assert.match(a.sessionId, /^local:/);
  assert.equal(a.usage, undefined);
  assert.match(a.text, /^read-only local\/tiny/);
  assert.ok(!existsSync(join(f.workingDir, 'forbidden')));
  await assert.rejects(pool.run({ ...job, model: 'other' }), /模型/);
  for (const scenario of ['wrong-mode', 'wrong-model']) {
    const argv = [scenario];
    await assert.rejects(
      pool.run({ ...job, local: { ...local, argv, ...identity(command, argv, env) } }),
      scenario === 'wrong-mode' ? /模式/ : /模型/,
    );
  }
  await assert.rejects(pool.run({ ...job, local: { ...local, models: [] } }), /模型/);
  for (const reason of ['refusal', 'max_tokens', 'cancelled'])
    await assert.rejects(pool.run({ ...job, prompt: 'stop ' + reason }), new RegExp(reason));
  const runId = crypto.randomUUID();
  await assert.rejects(pool.run({ ...job, runId, prompt: 'leak' }), /私有变量/);
  assert.ok(!JSON.stringify(pool.replay(runId)).includes(env.PRIVATE_FIELD));
  const split = crypto.randomUUID();
  await assert.rejects(pool.run({ ...job, runId: split, prompt: 'split' }), /私有变量/);
  assert.ok(!JSON.stringify(pool.replay(split)).includes('hidden'));
  const creds = join(f.base, 'other-cli');
  mkdirSync(creds);
  const argv = [join(creds, 'other.key')];
  writeFileSync(argv[0], 'test-only');
  const original = process.env.CODEX_HOME;
  process.env.CODEX_HOME = creds;
  try {
    for (const mode of ['read-only', 'workspace-write'] as const)
      assert.equal(
        (
          await pool.run({
            ...job,
            mode,
            local: { ...local, argv, ...identity(command, argv, env) },
            prompt: 'check-isolation',
          })
        ).text,
        'denied',
      );
  } finally {
    if (original === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = original;
  }
  const write = { ...job, mode: 'workspace-write' as const, prompt: 'write', approve: () => false };
  let asks = 0;
  const b = await pool.run(write, (e) => {
    if (e.type === 'pending' && e.pending) {
      asks++;
      pool.decide(write, e.pending.id, true);
    }
  });
  assert.equal(asks, 1);
  assert.equal(b.text, 'approved');
  assert.equal(readFileSync(join(f.workingDir, 'marker'), 'utf8'), 'ok');
  const auto = await pool.run({ ...write, approve: (call) => call.title === 'write' }, (e) => {
    if (e.type === 'pending' && e.pending) asks++;
  });
  assert.equal(auto.text, 'approved');
  assert.equal(asks, 1);
  const hang = { ...write, prompt: 'hang' };
  await assert.rejects(pool.run({ ...hang, timeout: 600 }), /超时/);
  const promise = pool.run(hang);
  await wait(500);
  await Promise.all([pool.invalidate(hang, 'cancel'), assert.rejects(promise, /取消/)]);
  for (const h of handles) {
    const g = readDurableRecord(h)?.taskContextProcessGroup;
    assert.ok(g);
    assert.throws(() => process.kill(-g, 0), { code: 'ESRCH' });
  }
  await wait(2500);
  assert.equal(existsSync(resolve(f.workingDir, 'late')), false);
  appendFileSync(command, '\n');
  await assert.rejects(pool.run(job), /信任/);
});
