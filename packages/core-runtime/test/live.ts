import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { probeLocalProviders, WarmProcessPool, readDurableRecord, buildCleanPrompt } from '../src/index';
import { Channel, type Handle } from '../src/channel';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'sp-live-')));
const providers = await probeLocalProviders(join(root, 'probe'));
console.log(providers.map(({ id, available, flags }) => ({ id, available, flags: flags.length })));
for (const provider of ['codex', 'antigravity'] as const) {
  if (!providers.some((p) => p.id === provider && p.available)) {
    console.error(provider, 'unavailable');
    process.exitCode = 1;
    continue;
  }
  const workingDir = join(root, provider);
  mkdirSync(workingDir);
  const handles: Handle[] = [],
    pids = new Set<number>();
  const pool = new WarmProcessPool(join(root, 'control'), { onStart: (h) => handles.push(h) });
  const prompts: string[] = [];
  const original = Channel.prototype.write;
  Channel.prototype.write = function (value: object) {
    const rpc = value as {
      method?: string;
      params?: { input?: { text: string }[]; prompt?: { text: string }[] };
    };
    if (rpc.method === 'turn/start' || rpc.method === 'session/prompt')
      prompts.push((rpc.params?.input ?? rpc.params?.prompt)![0].text);
    original.call(this, value);
  };
  const text = 'Do not use tools. Respond with just OK.';
  const input = {
    taskGraphId: crypto.randomUUID(),
    roleId: 'direct',
    workingDir,
    provider,
    prompt: buildCleanPrompt(text),
    timeout: 45000,
  };
  try {
    const a = await pool.run(input);
    pids.add(a.pid);
    console.log(provider, { first: a.usage, pid: a.pid, ok: a.text.trim() === 'OK' });
    const b = await pool.run({
      ...input,
      sessionId: a.sessionId,
      lastTurnId: a.lastTurnId,
      archiveRef: a.archiveRef,
    });
    pids.add(b.pid);
    console.log(provider, { second: b.usage, pid: b.pid, reused: b.reused, ok: b.text.trim() === 'OK' });
    assert.deepEqual(prompts, [text, text]);
    assert.equal(handles.length, 1);
    assert.ok(a.usage && b.usage && b.reused && a.pid === b.pid && a.sessionId === b.sessionId);
    assert.ok(a.text.trim() === 'OK' && b.text.trim() === 'OK');
    console.log(provider, 'wire prompts unchanged x2');
  } catch (error) {
    console.error(provider, String(error));
    process.exitCode = 1;
  } finally {
    Channel.prototype.write = original;
    await pool.close();
    for (const h of handles) {
      const record = readDurableRecord(h);
      assert.equal(record?.status, 'exited');
      assert.ok(record?.taskContextProcessGroup);
      pids.add(h.pid);
      pids.add(-record.taskContextProcessGroup);
    }
    for (const pid of pids) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    console.log(provider, 'ESRCH', [...pids]);
  }
}
