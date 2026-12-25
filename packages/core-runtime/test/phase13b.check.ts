import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import {
  AcpTransport,
  profiles,
  isProvider,
  agentCatalog,
  WarmProcessPool,
  readDurableRecord,
  type Turn,
  type Profile,
} from '../src';
import { piRpc } from '../src/pi-rpc';
import { fixture } from './fixture';

test('Pi RPC requires gate and exact model before prompt; abort does not complete a turn', () => {
  const sent: object[] = [];
  for (const ready of [true, false]) {
    const p = piRpc({ sessionId: 'test', model: 'real/one', send: (v) => sent.push(v) }, false);
    p.start();
    if (ready)
      p.push(JSON.stringify({ type: 'extension_ui_request', method: 'notify', message: 'SpecPilot Ready' }));
    p.push(
      JSON.stringify({
        type: 'response',
        id: 'state',
        command: 'get_state',
        success: true,
        data: {
          sessionId: 'test',
          messageCount: 0,
          model: { provider: 'real', id: ready ? 'wrong' : 'one' },
        },
      }),
    );
    assert.match(p.finish().protocolError!, ready ? /mismatch/ : /gate/);
    p.abort();
  }
  assert.deepEqual(
    sent.map((m: any) => m.type),
    ['get_state', 'abort', 'get_state', 'abort'],
  );
});

test('Pi native isolation, delta, archive binding, explicit approval, read-only denial, timeout/cancel fences and ESRCH', async (t) => {
  const f = fixture(),
    old = process.env.PATH;
  const binary = join(f.base, 'pi');
  writeFileSync(
    binary,
    '#!' + process.execPath + '\n' + readFileSync(new URL('./pi-peer.mjs', import.meta.url), 'utf8'),
    { mode: 0o700 },
  );
  process.env.PATH = f.path;
  const groups: (() => number)[] = [];
  const pool = new WarmProcessPool(f.root, {
    onStart: (h) => groups.push(() => readDurableRecord(h)!.taskContextProcessGroup!),
  });
  t.after(async () => {
    process.env.PATH = old;
    await pool.close();
    for (const group of groups) {
      assert(group() > 1);
      assert.throws(() => process.kill(-group(), 0), { code: 'ESRCH' });
    }
  });
  const job: Turn = {
    provider: 'pi',
    taskGraphId: randomUUID(),
    roleId: 'execution',
    mode: 'read-only',
    model: 'loop/mock',
    workingDir: f.workingDir,
    prompt: 'test',
    timeout: 5000,
    reasoningEffort: 'xhigh',
  };
  let deltas = 0;
  const a = await pool.run(job, (e) => {
    if (e.type === 'delta') deltas++;
  });
  assert(deltas >= 2);
  assert(a.text.endsWith('xhigh test'));
  assert(a.archiveRef);
  const again = { ...job, sessionId: a.sessionId, archiveRef: a.archiveRef };
  const b = await pool.run({ ...again, reasoningEffort: 'low' });
  assert.equal(a.sessionId, b.sessionId);
  assert.notEqual(a.pid, b.pid);
  assert(b.text.endsWith('low test'));
  await assert.rejects(pool.run({ ...again, slot: 'other' }), /mismatch/);
  await assert.rejects(pool.run({ ...job, prompt: 'write', approve: () => true }), /denied/);
  assert(!existsSync(join(f.workingDir, 'forbidden')));
  const write: Turn = {
    ...job,
    mode: 'workspace-write',
    prompt: 'write',
    approve: () => false,
    reasoningEffort: 'medium',
  };
  let asks = 0;
  const request = (value: boolean) =>
    pool.run(write, (e) => {
      if (e.type === 'pending' && e.pending) {
        asks++;
        assert(pool.decide(write, e.pending.id, value));
      }
    });
  await assert.rejects(request(false), /denied/);
  assert(!existsSync(join(f.workingDir, 'approved')));
  assert((await request(true)).text.endsWith('medium write'));
  assert.equal(asks, 2);
  const auto = await pool.run({ ...write, approve: (call) => call.title === 'write' }, (e) => {
    if (e.type === 'pending' && e.pending) asks++;
  });
  assert(auto.text.endsWith('medium write'));
  assert.equal(asks, 2);
  assert.equal(readFileSync(join(f.workingDir, 'approved'), 'utf8'), 'ok');
  const hang: Turn = { ...write, prompt: 'hang', reasoningEffort: 'high' };
  await assert.rejects(pool.run({ ...hang, timeout: 1200 }), /超时/);
  await assert.rejects(
    pool.run(hang, (e) => {
      if (e.type === 'tool') void pool.invalidate(hang, 'cancel');
    }),
    /取消/,
  );
  await wait(2600);
  assert(!existsSync(join(f.workingDir, 'late')));
});
test('Copilot 1.0.127 ACP trace: authentication failure or missing mode never prompts, even with loadSession=true', () => {
  assert(!isProvider('copilot'));
  assert(!agentCatalog.find((a) => a.id === 'copilot')!.dual);
  const spec: Profile = {
    ...profiles.opencode,
    name: 'GitHub Copilot',
    command: 'copilot',
    acp: { args: () => ['--acp'], readModes: ['read-only'], writeModes: ['default'] },
  };
  for (const mode of ['read-only', 'workspace-write'] as const)
    for (const resume of [false, true])
      for (const auth of [false, true]) {
        const sent: any[] = [];
        const p = AcpTransport(spec, {
          mode,
          sessionId: resume ? 'prior' : undefined,
          send: (m) => sent.push(m),
        });
        p.start();
        p.push(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: {
              protocolVersion: 1,
              agentInfo: { version: '1.0.127' },
              agentCapabilities: { loadSession: true },
            },
          }),
        );
        assert.equal(sent[1].method, resume ? 'session/load' : 'session/new');
        p.push(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            ...(auth
              ? { result: { sessionId: 'prior', modes: { availableModes: [] } } }
              : { error: { code: -32000, message: 'Authentication required' } }),
          }),
        );
        assert(p.finish().protocolError);
        assert(!sent.some((m) => m.method === 'session/prompt'));
      }
});

// Same stdio boundary as a candidate --acp profile. Synthetic successful capabilities
// do not confer those permissions on the installed Copilot binary.
import { peer } from './acp-fixture';
import { identity, type LocalAgent } from '../src';
test('offline --acp fixture: OS read denial, allow once, cancel, timeout, late write fence', async (t) => {
  const f = fixture(),
    command = peer(f.base),
    argv = ['--acp'];
  const local: LocalAgent = {
    id: ('local-' + randomUUID()) as LocalAgent['id'],
    name: 'Offline ACP',
    argv,
    command,
    write: true,
    models: ['local/tiny'],
    env: {},
    ...identity(command, argv, {}),
  };
  const groups: (() => number)[] = [];
  const pool = new WarmProcessPool(f.root, {
    onStart: (h) => groups.push(() => readDurableRecord(h)!.taskContextProcessGroup!),
  });
  t.after(async () => {
    await pool.close();
    for (const group of groups) {
      assert(group() > 1);
      assert.throws(() => process.kill(-group(), 0), { code: 'ESRCH' });
    }
  });
  const turn: Turn = {
    provider: local.id,
    local,
    taskGraphId: randomUUID(),
    roleId: 'execution',
    workingDir: f.workingDir,
    model: 'local/tiny',
    prompt: 'hello',
    mode: 'read-only',
    timeout: 5000,
  };
  assert.match((await pool.run(turn)).text, /read-only local\/tiny/);
  assert.equal((await pool.run({ ...turn, prompt: 'write' })).text, 'denied');
  assert(!existsSync(join(f.workingDir, 'marker')));
  const write: Turn = { ...turn, mode: 'workspace-write', prompt: 'write' };
  const reply = await pool.run(write, (e) => {
    if (e.type === 'pending' && e.pending) assert(pool.decide(write, e.pending.id, true));
  });
  assert.equal(reply.text, 'approved');
  const hang = { ...write, prompt: 'hang' };
  await assert.rejects(pool.run({ ...hang, timeout: 1100 }), /超时/);
  const result = assert.rejects(pool.run(hang), /取消/);
  await wait(700);
  await pool.invalidate(hang, 'cancel');
  await result;
  await wait(2500);
  assert(!existsSync(join(f.workingDir, 'late')));
});
