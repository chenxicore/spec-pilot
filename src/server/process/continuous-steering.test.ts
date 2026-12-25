// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path'; import { tmpdir } from 'node:os'; import { randomUUID } from 'node:crypto';
import { createAgentProtocol } from './agent-protocol.mjs';
import { runDurableProcess, steerDurableProcess, cancelDurableProcess, readDurableRecord } from './durable-process';
import { runCli } from '../../services/provider-cli';
import { readSteerReceipt } from './steer-receipts.mjs';
import type { AgentProcessHandle } from '../../domain/project/types';
import { normalizeQuestions, validQuestionAnswers } from './workspace-interaction.mjs';
const roots: string[] = [], dispose: Array<() => Promise<void>> = [];
afterEach(async () => { for (const fn of dispose.splice(0)) await fn(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });
const until = (fn: () => unknown) => vi.waitFor(() => expect(fn()).toBeTruthy(), { timeout: 12000, interval: 25 });
it('credits Claude command start/result UUIDs, never a transport replay or discarded command', async () => {
  const send = vi.fn(), read = vi.fn(), completed = vi.fn();
  const p = createAgentProtocol('claude-control', { cwd: '/tmp', mode: 'workspace-write', sessionId: 'session', stdin: JSON.stringify({ type: 'user', message: { role: 'user', content: 'first' } }), send, steerRead: read, complete: completed });
  const push = (value: object) => p.push(JSON.stringify(value) + '\n');
  p.start(); push({ type: 'control_response', response: { request_id: 'specpilot-initialize', subtype: 'success', response: { current_permission_mode: 'default' } } });
  const id = randomUUID(), ack = vi.fn(); expect(p.steer?.('followup', id, ack)).toBe(true); expect(ack).toHaveBeenCalledWith(true);
  push({ type: 'user', isReplay: true, uuid: id }); expect(read).not.toHaveBeenCalled();
  push({ type: 'command_lifecycle', command_uuid: id, state: 'completed' }); expect(read).not.toHaveBeenCalled();
  push({ type: 'command_lifecycle', command_uuid: id, state: 'started' }); expect(read).toHaveBeenCalledWith(id);
  push({ type: 'result', subtype: 'success', session_id: 'session', result: 'followup done', user_message_uuids: [id] }); expect(completed).toHaveBeenCalledOnce(); p.abort();
});
it('preserves multiselect semantics and rejects invalid scalar/multi answer shapes', () => {
  const base = { id: 'q', header: '格式', question: '选两个', isOther: false, options: [{ label: 'A', description: '' }, { label: 'B', description: '' }] };
  const multi = normalizeQuestions([{ ...base, multiSelect: true }])!;
  expect(multi[0].multiSelect).toBe(true); expect(validQuestionAnswers(multi, { q: { answers: ['A', 'B'] } })).toBe(true);
  expect(validQuestionAnswers(normalizeQuestions([base])!, { q: { answers: ['A', 'B'] } })).toBe(false);
  expect(validQuestionAnswers(multi, { q: { answers: ['A', 'A'] } })).toBe(false); expect(normalizeQuestions([{ ...base, multiSelect: 'yes' }])).toBeUndefined();
});
it.each(['codex', 'claude'] as const)('records actual read receipts through the isolated %s supervisor without duplicate input', async provider => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'specpilot-live-steer-'))); roots.push(root); const workspace = join(root, 'workspace'); mkdirSync(workspace);
  let handle!: AgentProcessHandle; const sessionId = randomUUID();
  writeFileSync(join(workspace, 'fixture-behavior.json'), JSON.stringify({ delay: 1600, noInteraction: true, steerRead: true, dataDirectory: workspace }));
  const format = provider === 'codex' ? 'codex-app-server' as const : 'claude-control' as const;
  const script = resolve(provider === 'codex' ? 'src/server/process/fixtures/codex-app-server.mjs' : 'src/server/process/fixtures/claude-control.mjs');
  const promise = runDurableProcess({ command: process.execPath, args: provider === 'codex' ? [script, 'app-server'] : [script, '--session-id', sessionId, '--permission-mode', 'manual', '--replay-user-messages'], cwd: workspace, timeout: 12000, env: process.env, workspaceSandbox: provider === 'claude', outputFormat: format, transport: { cwd: workspace, mode: 'workspace-write', prompt: 'initial', sessionId: provider === 'claude' ? sessionId : undefined, stdin: provider === 'claude' ? JSON.stringify({ type: 'user', message: { role: 'user', content: 'initial' } }) : undefined } }, {
    root: join(root, 'processes'), isCurrent: () => true, run: { kind: 'conversation', runId: randomUUID(), projectId: 'p', clientRequestId: randomUUID() }, ...(provider === 'claude' ? { claudeSession: { id: sessionId, binding: 'binding' } } : {}), onStart: h => { handle = h; }, onProgress() {}
  });
  dispose.push(async () => { if (handle && readDurableRecord(handle)?.status === 'running') cancelDurableProcess(handle); await promise.catch(() => {}); });
  await until(() => handle && readDurableRecord(handle)?.status === 'running');
  // Wait for the fixture's prompt evidence, not just process spawn/handshake.
  await until(() => { try { return readFileSync(join(workspace, provider === 'codex' ? 'requests.ndjson' : 'wire.ndjson'), 'utf8').includes(provider === 'codex' ? 'turn/start' : '"type":"user"'); } catch { return false; } });
  const id = randomUUID(); expect(await steerDurableProcess(handle, { id, message: 'followup', deadline: Date.now() + 6000 })).toBe(true);
  await until(() => readSteerReceipt(handle.recordPath!, id));
  expect(await steerDurableProcess(handle, { id, message: 'followup', deadline: Date.now() + 6000 })).toBe(true);
  expect(await promise).toMatchObject({ code: 0 });
  const wire = readFileSync(join(workspace, provider === 'codex' ? 'requests.ndjson' : 'wire.ndjson'), 'utf8');
  expect(wire.split('\n').filter(line => line.includes(id))).toHaveLength(1);
  if (handle.pid) expect(() => process.kill(-handle.pid!, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
}, 20000);

it('keeps a readonly Claude conversation inside private scratch without exposing interactive approval', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'specpilot-readonly-claude-'))); roots.push(root);
  const workspace = join(root, 'workspace'); mkdirSync(workspace); const sessionId = randomUUID();
  const command = join(root, 'claude'); writeFileSync(command, `#!${process.execPath}\nimport(${JSON.stringify(resolve('src/server/process/fixtures/claude-control.mjs'))});`); chmodSync(command, 0o700);
  writeFileSync(join(workspace, 'fixture-behavior.json'), JSON.stringify({ noInteraction: true, readOnlyObservation: true }));
  let handle!: AgentProcessHandle;
  const result = await runCli({ id: 'claude', name: 'Claude', kind: 'cli', command, enabled: true, capabilities: ['analysis'] }, workspace, 'analyze only', 'read-only', 8000, undefined, undefined, 'low', undefined, { root: join(root, 'processes'), isCurrent: () => true, run: { kind: 'conversation', runId: randomUUID(), projectId: 'p', clientRequestId: randomUUID() }, claudeSession: { id: sessionId, binding: 'readonly' }, onStart: value => { handle = value; }, onProgress() {} });
  expect(result.code).toBe(0); expect(result.sessionId).toBe(sessionId);
  const observation = JSON.parse(result.stdout); expect(observation.writeBlocked).toBe(true); expect(existsSync(join(workspace, 'blocked.txt'))).toBe(false);
  expect(observation.config).toBe(observation.tmp); expect(observation.tmp.startsWith(workspace + '/')).toBe(false);
  expect(existsSync(join(handle.recordPath!, 'approval.json'))).toBe(false); expect(existsSync(join(handle.recordPath!, 'claude-session.json'))).toBe(true);
}, 20000);
