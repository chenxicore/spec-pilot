// @vitest-environment node
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from './provider-cli';
import { readDurableRecord } from '../server/process/durable-process';
import type { AgentProcessHandle, AgentProfile } from '../domain/project/types';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));
const readLines = (path: string): Array<Record<string, any>> => existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
function fixture(mode = 'success', extra = {}) {
  const root = mkdtempSync(join(tmpdir(), 'specpilot-app-server-')); roots.push(root);
  const command = join(root, 'codex-fixture.mjs');
  writeFileSync(command, `#!${process.execPath}\n` + readFileSync(resolve('src/server/process/fixtures/codex-app-server.mjs'), 'utf8')); chmodSync(command, 0o700);
  writeFileSync(join(root, 'fixture-behavior.json'), JSON.stringify({ mode, ...extra }));
  const profile: AgentProfile = { id: 'codex', name: 'Fixture', kind: 'cli', command, enabled: true, capabilities: ['analysis'] };
  let handle: AgentProcessHandle | undefined;
  const events: unknown[] = [];
  const durable = { root: join(root, 'runs'), run: { runId: 'fixture_run', projectId: 'fixture_project', kind: 'conversation' as const }, codexSession: { binding: 'fixture_binding', resumePrompt: 'INCREMENTAL' }, isCurrent: () => true, onStart(value: AgentProcessHandle) { handle = value; }, onProgress() {}, onEvent(_handle: AgentProcessHandle, event: unknown) { events.push(event); } };
  const run = (signal?: AbortSignal, timeout = 8000) => runCli(profile, root, 'FULL_CONTEXT', 'read-only', timeout, signal, undefined, 'medium', undefined, durable);
  return { root, run, durable, events, handle: () => handle! };
}
describe('supervisor-owned native Codex transport', () => {
  it('streams public output through the original journal and returns a successful native thread', async () => {
    const f = fixture('success', { text: '公开回复'.repeat(150) });
    const result = await f.run();
    expect(result).toMatchObject({ code: 0, stdout: '公开回复'.repeat(150), sessionId: expect.any(String) });
    expect(f.events.some((event: any) => event.type === 'reply')).toBe(true);
    expect(JSON.stringify(f.events)).not.toMatch(/PRIVATE_/);
    expect(readDurableRecord(f.handle())).toMatchObject({ transport: 'codex-app-server', sessionBinding: 'fixture_binding' });
    expect(readLines(join(f.root, 'inferences.ndjson'))).toHaveLength(1);
  });
  it.each(['legacy', 'unsupported-method'])('falls back from %s before inference with the same Run and absolute deadline', async mode => {
    const f = fixture(mode); const result = await f.run();
    expect(result).toMatchObject({ code: 0, stdout: 'exec 兼容回复' });
    expect(readDurableRecord(f.handle())).toMatchObject({ transport: 'codex-jsonl', run: { runId: 'fixture_run' } });
    expect(readLines(join(f.root, 'inferences.ndjson'))).toEqual([{ transport: 'exec', prompt: 'FULL_CONTEXT' }]);
  });
  it.each(['turn-error', 'drop-turn', 'failed', 'permission'])('never retries inference after %s', async mode => {
    const f = fixture(mode);
    await expect(f.run()).rejects.toHaveProperty('code');
    expect(readLines(join(f.root, 'inferences.ndjson'))).toHaveLength(1);
    expect(readDurableRecord(f.handle())?.transport).toBe('codex-app-server');
    expect(readDurableRecord(f.handle())?.result?.sessionId).toBeUndefined();
  });
  it('sends interrupt and reaps an uncooperative process on explicit stop', async () => {
    const f = fixture('hang', { ignoreTerm: true }); const controller = new AbortController();
    const result = f.run(controller.signal);
    const until = Date.now() + 5000;
    while (!existsSync(join(f.root, 'inferences.ndjson'))) { if (Date.now() > until) throw new Error('start timeout'); await new Promise(resolveWait => setTimeout(resolveWait, 25)); }
    const pid = Number(readFileSync(join(f.root, 'provider-pid'), 'utf8'));
    controller.abort();
    await expect(result).rejects.toMatchObject({ code: 'AGENT_CANCELLED' });
    expect(existsSync(join(f.root, 'interrupted'))).toBe(true);
    // SIGKILL is asynchronous; require actual exit within the bounded reap window.
    const reapDeadline = Date.now() + 1000;
    while (true) {
      try { process.kill(pid, 0); } catch { break; }
      if (Date.now() >= reapDeadline) throw new Error('Provider still alive after cancellation');
      await new Promise(resolveWait => setTimeout(resolveWait, 20));
    }
    expect(readDurableRecord(f.handle())?.result?.sessionId).toBeUndefined();
  });
  it('uses the supervisor deadline when a native turn hangs', async () => {
    const f = fixture('hang');
    await expect(f.run(undefined, 700)).rejects.toMatchObject({ code: 'AGENT_TIMEOUT' });
    expect(readLines(join(f.root, 'inferences.ndjson'))).toHaveLength(1);
  });
});

it('completes a 3000-character single-token native stream without exhausting the journal', async () => {
  const text = '汉'.repeat(3000), f = fixture('success', { text, chunkSize: 1 });
  expect(await f.run(undefined, 20000)).toMatchObject({ code: 0, stdout: text });
  expect(f.events.filter((event: any) => event.type === 'reply').length).toBeGreaterThan(2000);
  expect(readLines(join(f.root, 'inferences.ndjson'))).toHaveLength(1);
}, 25000);
it('keeps split configured credentials out of every public native reply', async () => {
  const secret = 'configured-secret-123456789';
  const f = fixture('success', { text: 'public '.repeat(60) + secret + ' tail'.repeat(70), chunkSize: 1 });
  Object.assign(f.durable, { redactions: [secret] });
  expect(await f.run()).toMatchObject({ code: 0 });
  expect(f.events.some((event: any) => event.type === 'reply')).toBe(true);
  expect(JSON.stringify(f.events)).not.toContain(secret.slice(0, 6));
});

it('redacts split commentary credentials independently of the final answer', async () => {
  const secret = 'configured-commentary-secret-123456789';
  const f = fixture('success', { commentary: 'progress '.repeat(38) + secret + ' followup'.repeat(1000), text: '最终答案。', chunkSize: 1 });
  Object.assign(f.durable, { redactions: [secret] });
  expect(await f.run(undefined, 20000)).toMatchObject({ code: 0, stdout: '最终答案。' });
  const progress = f.events.filter((event: any) => event.type === 'progress') as Array<{ text: string }>;
  expect(progress.length).toBeGreaterThan(0);
  expect(progress.every(event => event.text.length <= 400)).toBe(true);
  expect(JSON.stringify(progress)).not.toContain(secret.slice(0, 12));
  expect(JSON.stringify(f.events.filter((event: any) => event.type === 'reply'))).not.toContain('progress');
}, 25000);
