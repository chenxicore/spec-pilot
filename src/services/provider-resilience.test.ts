// @vitest-environment node
import { createServer, type ServerResponse, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import type { AgentProfile, AgentRunState, AgentTask, Project } from '../domain/project/types';
import { emptyState, StateStore } from '../server/stateStore';
import { ProjectService } from './projectService';
import { requestModel, type ModelMessage, type ModelRequestOptions } from './provider-model-client';
import { runEmbeddedModelAgent, embeddedTools } from './provider-agent-loop';
import { runProcess } from './provider-process';
import { createAgentCallRecorder, readAgentCallRecord } from '../server/process/agent-call-records.mjs';
import { runNativeWorkspaceTurn } from '../server/native-workspace-turn';
import { executeWithProvider } from './provider-execution';
import { FileMutationGuard } from './file-mutation-guard';
import type { AgentProcessHandle } from '../domain/project/types';

const roots: string[] = [], servers: Server[] = [], groups = new Set<number>();
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
afterEach(async () => {
  for (const group of groups) { try { process.kill(-group, 'SIGKILL'); } catch { /* already reaped */ } }
  groups.clear();
  for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  vi.restoreAllMocks(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true }));
});
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'specpilot-3b-'))); roots.push(root);
  const workspace = join(root, 'workspace'); mkdirSync(workspace); writeFileSync(join(workspace, 'a.txt'), 'before');
  return { root, workspace };
}
const action = (name: string, args: Record<string, unknown>) => ({ id: randomUUID(), type: 'function', function: { name, arguments: JSON.stringify(args) } });
const answer = (res: ServerResponse, content = 'clean final') => res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }));
const toolAnswer = (res: ServerResponse, tools: ReturnType<typeof action>[]) => res.end(JSON.stringify({ choices: [{ finish_reason: 'tool_calls', message: { tool_calls: tools } }] }));
const event = (res: ServerResponse, delta: object, finish_reason?: string) => res.write('data: ' + JSON.stringify({ choices: [{ delta, ...(finish_reason ? { finish_reason } : {}) }] }) + '\n\n');
async function host(handler: (body: { messages: ModelMessage[] }, res: ServerResponse, count: number) => unknown) {
  const requests: Array<{ messages: ModelMessage[] }> = [], errors: unknown[] = [];
  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')); requests.push(body);
      await handler(body, res, requests.length);
    } catch (error) { errors.push(error); if (!res.headersSent) res.statusCode = 400; res.end(JSON.stringify({ error: { message: 'fixture assertion failed' } })); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); servers.push(server);
  const profile: AgentProfile = { id: 'embedded', name: 'HTTP fixture', kind: 'model', enabled: true, endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, model: 'fixture', capabilities: ['implementation'] };
  return { profile, requests, errors };
}
const fastRetry = { maxRetries: 2, retryBaseMs: 2, retryMaxDelayMs: 5, idleTimeoutMs: 80 };
const messages: ModelMessage[] = [{ role: 'user', content: 'public request' }];
function ask(profile: AgentProfile, options?: ModelRequestOptions, signal?: AbortSignal, timeout = 2000) {
  return requestModel(profile, emptyState().settings, messages, [], signal, timeout, undefined, undefined, undefined, options);
}
it('retries real 429 Retry-After then 503 with one immutable request', async () => {
  let firstAt = 0;
  const wire = await host((_body, res, count) => {
    if (count === 1) { firstAt = Date.now(); res.statusCode = 429; res.setHeader('Retry-After', '0.04'); res.end('busy'); }
    else if (count === 2) { expect(Date.now() - firstAt).toBeGreaterThanOrEqual(30); res.statusCode = 503; res.end('busy'); }
    else answer(res);
  });
  expect(await ask(wire.profile, fastRetry)).toMatchObject({ content: 'clean final', toolCalls: [] });
  expect(wire.requests).toHaveLength(3); expect(wire.requests[1]).toEqual(wire.requests[0]); expect(wire.requests[2]).toEqual(wire.requests[0]); expect(wire.errors).toEqual([]);
}, 20000);
it('discards partial SSE text/tool arguments without exposing or executing them', async () => {
  const f = fixture();
  const wire = await host((_body, res, count) => {
    if (count === 1) { res.setHeader('Content-Type', 'text/event-stream'); event(res, { content: 'DIRTY_ATTEMPT', tool_calls: [{ index: 0, id: 'partial', function: { name: 'write_file', arguments: '{"path":"dirty.txt",' } }] }); res.end(); }
    else answer(res);
  });
  const result = await runEmbeddedModelAgent(wire.profile, emptyState().settings, f.workspace, 'bounded', undefined, undefined, [], { modelRetry: fastRetry });
  expect(result.summary).toBe('clean final'); expect(result.runState).toMatchObject({ turnCount: 1, toolCallCount: 0 });
  expect(existsSync(join(f.workspace, 'dirty.txt'))).toBe(false); expect(wire.requests).toHaveLength(2);
  expect(JSON.stringify(wire.requests[1])).not.toMatch(/DIRTY_ATTEMPT|partial|dirty.txt/); expect(wire.errors).toEqual([]);
}, 20000);
it('retries only the model after successful tools and credits 3A pending reads exactly once', async () => {
  const f = fixture(); writeFileSync(join(f.workspace, 'count.cjs'), "require('fs').appendFileSync('count.txt','1');");
  const wire = await host((body, res, count) => {
    if (count === 1) toolAnswer(res, [action('write_file', { path: 'created.txt', content: 'known' }), action('run_command', { command: 'node count.cjs' }), action('read_file', { path: 'a.txt' })]);
    else if (count === 2 || count === 3) { res.statusCode = count === 2 ? 429 : 503; res.end('temporarily busy'); }
    else if (count === 4) toolAnswer(res, [action('edit_file', { path: 'a.txt', oldText: 'before', newText: 'after' })]);
    else { expect(body.messages.at(-1)?.content).toContain('已局部编辑'); answer(res); }
  });
  const result = await runEmbeddedModelAgent(wire.profile, emptyState().settings, f.workspace, 'tools exactly once', undefined, undefined, [], { modelRetry: fastRetry });
  expect(readFileSync(join(f.workspace, 'count.txt'), 'utf8')).toBe('1'); expect(readFileSync(join(f.workspace, 'a.txt'), 'utf8')).toBe('after');
  expect(result.runState).toMatchObject({ turnCount: 3, toolCallCount: 4 });
  expect(result.runState.toolLedger.filter(item => item.toolName === 'write_file')).toHaveLength(1);
  expect(wire.requests.slice(1, 4).every(body => JSON.stringify(body) === JSON.stringify(wire.requests[1]))).toBe(true); expect(wire.errors).toEqual([]);
}, 20000);
it('isolates timed-out audit attempts and emits only the final redacted public delta', async () => {
  const f = fixture(), id = randomUUID(), secret = 'configured-resilience-key';
  const settings = emptyState().settings; settings.modelApiKey = secret;
  const recorder = createAgentCallRecorder({ root: f.root, id, projectId: 'p', taskId: 't', secrets: [secret] });
  const wire = await host((_body, res, count) => {
    res.setHeader('Content-Type', 'text/event-stream');
    if (count === 1) event(res, { content: 'AUDIT_FAILED_HALF ' + secret });
    else { event(res, { content: 'PUBLIC_SUCCESS ' + secret }, 'stop'); res.end('data: [DONE]\n\n'); }
  });
  const delta: string[] = [];
  await requestModel(wire.profile, settings, [{ role: 'user', content: secret }], [], undefined, 2000, recorder, text => delta.push(text), undefined, fastRetry);
  const record = readAgentCallRecord(f.root, id)!;
  expect(record.calls.map(item => [item.status, item.detail])).toEqual([['timed-out', 'MODEL_IDLE_TIMEOUT'], ['succeeded', '']]);
  expect(record.calls[0].reply).toContain('AUDIT_FAILED_HALF'); expect(record.calls[1].reply).toContain('PUBLIC_SUCCESS');
  expect(delta).toEqual(['PUBLIC_SUCCESS [已脱敏]']); expect(JSON.stringify(record)).not.toContain(secret); expect(wire.requests).toHaveLength(2);
}, 20000);
it('records HTTP failed attempts separately from their successful retry with legal bounded records', async () => {
  const f = fixture(), id = randomUUID(), secret = 'configured-retry-audit-secret';
  const settings = emptyState().settings; settings.modelApiKey = secret;
  const recorder = createAgentCallRecorder({ root: f.root, id, projectId: 'p', taskId: 't', secrets: [secret] });
  const wire = await host((_body, res, count) => { if (count === 1) { res.statusCode = 502; res.end(JSON.stringify({ error: { type: 'server_error', message: secret } })); } else answer(res, 'success ' + secret); });
  await requestModel(wire.profile, settings, [{ role: 'user', content: secret }], [], undefined, 2000, recorder, undefined, undefined, fastRetry);
  const record = readAgentCallRecord(f.root, id)!;
  expect(record.calls.map(item => item.status)).toEqual(['failed', 'succeeded']); expect(record.calls[0].detail).toBe('MODEL_TRANSIENT_HTTP'); expect(JSON.stringify(record)).not.toContain(secret);
}, 20000);
it('exhausts the retry limit and preserves the final transient error code', async () => {
  const wire = await host((_body, res) => { res.statusCode = 504; res.end('busy'); });
  await expect(ask(wire.profile, fastRetry)).rejects.toMatchObject({ code: 'MODEL_TRANSIENT_HTTP' }); expect(wire.requests).toHaveLength(3);
}, 20000);
it.each([400, 401, 403, 404, 422])('fails HTTP %s without retries', async status => {
  const wire = await host((_body, res) => { res.statusCode = status; res.end('definitive failure'); });
  await expect(ask(wire.profile, fastRetry)).rejects.toMatchObject({ code: 'MODEL_FAILED' }); expect(wire.requests).toHaveLength(1);
}, 20000);
it.each([
  { reason: 'length', code: 'MODEL_OUTPUT_TRUNCATED' }, { reason: 'content_filter', code: 'MODEL_CONTENT_FILTERED' },
  { reason: 'api-error', code: 'MODEL_PROTOCOL_INVALID' }, { reason: 'tool-json', code: 'MODEL_TOOL_ARGUMENTS_INVALID' }
])('fails completed $reason responses without retries', async ({ reason, code }) => {
  const wire = await host((_body, res) => {
    if (reason === 'api-error') res.end(JSON.stringify({ error: { message: 'definitive API error' } }));
    else if (reason === 'tool-json') res.end(JSON.stringify({ choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [{ id: 'bad', function: { name: 'write_file', arguments: '{bad' } }] } }] }));
    else res.end(JSON.stringify({ choices: [{ finish_reason: reason, message: { content: 'incomplete' } }] }));
  });
  await expect(ask(wire.profile, fastRetry)).rejects.toMatchObject({ code }); expect(wire.requests).toHaveLength(1);
}, 20000);
it.each([
  { status: 429, error: { type: 'rate_limit_error', message: 'Rate limit reached' } },
  { status: 503, error: { type: 'server_error', message: 'overloaded' } },
  ...[408, 429, 500, 502, 503, 504].map(status => ({ status, error: { message: 'invalid request' } }))
])('retries transient HTTP $status JSON error unless a permanent type/code is declared: $error', async ({ status, error }) => {
  const wire = await host((_body, res, count) => {
    if (count === 1) { res.statusCode = status; res.end(JSON.stringify({ error })); }
    else answer(res);
  });
  const codes: string[] = [];
  await expect(ask(wire.profile, { ...fastRetry, onRetry: event => codes.push(event.code) })).resolves.toMatchObject({ content: 'clean final' });
  expect(wire.requests).toHaveLength(2); expect(codes).toEqual(['MODEL_TRANSIENT_HTTP']);
  expect(wire.requests[1]).toEqual(wire.requests[0]); expect(wire.errors).toEqual([]);
}, 20000);
it.each(['insufficient_quota', 'billing_hard_limit_reached', 'invalid_request_error', 'authentication_error', 'permission_error'].flatMap(tag =>
  ['type', 'code'].map(field => ({ tag, field, status: tag === 'insufficient_quota' ? 429 : 503 }))
))('fails transient HTTP $status with explicit permanent error.$field=$tag without retry', async ({ tag, field, status }) => {
  const wire = await host((_body, res) => { res.statusCode = status; res.end(JSON.stringify({ error: { [field]: tag, message: 'definitive client failure' } })); });
  await expect(ask(wire.profile, fastRetry)).rejects.toMatchObject({ code: 'MODEL_PROTOCOL_INVALID' }); expect(wire.requests).toHaveLength(1);
}, 20000);
it('does not retry an HTTP 200 SSE API error even with a normally transient error type', async () => {
  const wire = await host((_body, res) => { res.setHeader('Content-Type', 'text/event-stream'); res.end('data: ' + JSON.stringify({ error: { type: 'server_error', message: 'overloaded' } }) + '\n\n'); });
  await expect(ask(wire.profile, fastRetry)).rejects.toMatchObject({ code: 'MODEL_PROTOCOL_INVALID' }); expect(wire.requests).toHaveLength(1);
}, 20000);
it.each(['abort', 'owner'] as const)('interrupts backoff on %s without issuing another HTTP request', async mode => {
  const controller = new AbortController(); let current = true;
  const wire = await host((_body, res) => { res.statusCode = 429; res.end('busy'); });
  await expect(ask(wire.profile, { ...fastRetry, retryBaseMs: 1000, retryMaxDelayMs: 1000, isCurrent: () => current,
    onRetry: () => { if (mode === 'abort') controller.abort(); else current = false; } }, controller.signal)).rejects.toMatchObject({ code: mode === 'abort' ? 'AGENT_CANCELLED' : 'AGENT_OWNER_CHANGED' });
  expect(wire.requests).toHaveLength(1);
}, 20000);
it('caps HTTP-date Retry-After by the remaining overall request budget', async () => {
  const wire = await host((_body, res) => { res.statusCode = 429; res.setHeader('Retry-After', new Date(Date.now() + 60000).toUTCString()); res.end('busy'); });
  await expect(ask(wire.profile, fastRetry, undefined, 200)).rejects.toMatchObject({ code: 'MODEL_TIMEOUT' }); expect(wire.requests).toHaveLength(1);
}, 20000);
it('keeps direct non-Agent calls single-attempt for HTTP 500 and total timeout', async () => {
  const wire = await host((_body, res) => { res.statusCode = 500; res.end('busy'); });
  await expect(ask(wire.profile)).rejects.toMatchObject({ code: 'MODEL_FAILED' }); expect(wire.requests).toHaveLength(1);
  const slow = await host(() => {});
  await expect(ask(slow.profile, undefined, undefined, 80)).rejects.toMatchObject({ code: 'MODEL_TIMEOUT' }); expect(slow.requests).toHaveLength(1);
}, 20000);

function stubborn(f: ReturnType<typeof fixture>, delay = 1200, extraWrite = '', exitLeader = false, flood = false) {
  const child = `const fs=require('fs');process.on('SIGTERM',()=>{});fs.writeFileSync('child.ready','1');setTimeout(()=>fs.writeFileSync('late.txt','late'),${delay});setInterval(()=>{},1000);`;
  writeFileSync(join(f.workspace, 'hang.cjs'), `const fs=require('fs'),cp=require('child_process');process.on('SIGTERM',()=>{});fs.writeFileSync('group.pid',String(process.pid));fs.writeFileSync('a.txt','command');${extraWrite};cp.spawn(process.execPath,['-e',${JSON.stringify(child)}],{stdio:'inherit'});${flood ? "process.stdout.write('x'.repeat(9*1024*1024));" : ''}${exitLeader ? 'setTimeout(()=>process.exit(0),100);' : 'setInterval(()=>{},1000);'}`);
}
function groupOf(f: ReturnType<typeof fixture>) {
  const group = Number(readFileSync(join(f.workspace, 'group.pid'), 'utf8')); groups.add(group); return group;
}
function gone(group: number) {
  expect(() => process.kill(-group, 0)).toThrowError(expect.objectContaining({ code: 'ESRCH' }));
}
it.each(['timeout', 'abort', 'output', 'leader-exit'] as const)('confirms ESRCH before returning from %s and blocks delayed descendants', async mode => {
  const f = fixture(); stubborn(f, 1200, '', mode === 'leader-exit', mode === 'output');
  const controller = new AbortController(); let group = 0;
  const pending = runProcess(process.execPath, ['hang.cjs'], f.workspace, mode === 'timeout' ? 450 : 5000, controller.signal, process.env, undefined,
    event => { if (event.type === 'started') { group = event.pid; groups.add(group); } }, undefined, 'off', undefined, undefined, undefined, undefined, undefined, undefined, { terminationGraceMs: 30, groupPollMs: 10 }).then(value => value, error => error);
  if (mode === 'abort') { await vi.waitFor(() => expect(existsSync(join(f.workspace, 'child.ready'))).toBe(true), { timeout: 2000 }); controller.abort(); }
  const result = await pending;
  if (mode === 'leader-exit') expect(result).toMatchObject({ code: 0 });
  else expect(result).toMatchObject({ code: mode === 'timeout' ? 'AGENT_TIMEOUT' : mode === 'abort' ? 'AGENT_CANCELLED' : 'AGENT_OUTPUT_LIMIT' });
  gone(group); await pause(1300); expect(existsSync(join(f.workspace, 'late.txt'))).toBe(false);
}, 20000);
it('returns fast successful processes without an unconditional shutdown grace delay', async () => {
  const f = fixture(), started = Date.now(); let group = 0;
  const result = await runProcess(process.execPath, ['-e', "process.stdout.write('fast')"], f.workspace, 3000, undefined, process.env, undefined, event => { if (event.type === 'started') group = event.pid; });
  expect(result).toMatchObject({ code: 0, stdout: 'fast' }); gone(group); expect(Date.now() - started).toBeLessThan(1000);
}, 20000);
it('keeps timeout mutations visible to workspace revision and invalidates 3A receipts before later edits', async () => {
  const f = fixture(); stubborn(f);
  const wire = await host((body, res, count) => {
    if (count === 1 || count === 4) toolAnswer(res, [action('read_file', { path: 'a.txt' })]);
    else if (count === 2) toolAnswer(res, [action('run_command', { command: 'exec node hang.cjs' })]);
    else if (count === 3 || count === 5) {
      if (count === 3) { expect(body.messages.at(-1)?.content).toContain('超时'); gone(groupOf(f)); }
      toolAnswer(res, [action('edit_file', { path: 'a.txt', oldText: 'command', newText: 'fixed' })]);
    } else answer(res);
  });
  const result = await runEmbeddedModelAgent(wire.profile, emptyState().settings, f.workspace, 'timeout then reread', undefined, undefined, [], { commandTimeoutMs: 450, commandTerminationGraceMs: 30, modelRetry: fastRetry });
  const entries = result.runState.toolLedger;
  expect(entries.find(item => item.toolName === 'edit_file')?.lastOutput).toContain('已发生变化');
  expect(result.runState.workspaceRevision).toBe(2); expect(readFileSync(join(f.workspace, 'a.txt'), 'utf8')).toBe('fixed');
  expect(result.runState.plan.flatMap(step => step.evidence)).not.toContain('run_command(exec node hang.cjs)');
  await pause(1300); expect(existsSync(join(f.workspace, 'late.txt'))).toBe(false); expect(wire.errors).toEqual([]);
}, 20000);
it('still detects allowedPaths violations after a failed timed-out command', async () => {
  const f = fixture(); stubborn(f, 1200, "fs.writeFileSync('forbidden.txt','outside task')");
  const wire = await host((_body, res) => toolAnswer(res, [action('run_command', { command: 'exec node hang.cjs' })]));
  const states: AgentRunState[] = [];
  await expect(runEmbeddedModelAgent(wire.profile, emptyState().settings, f.workspace, 'bounded', undefined, undefined, [], { commandTimeoutMs: 450, commandTerminationGraceMs: 30, allowedPaths: ['a.txt', 'hang.cjs', 'group.pid', 'child.ready'], onRunStateChange: state => states.push(state) })).rejects.toMatchObject({ code: 'AGENT_OUT_OF_SCOPE_PATH' });
  expect(states.at(-1)?.workspaceRevision).toBe(1); gone(groupOf(f)); expect(wire.requests).toHaveLength(1);
}, 20000);
it('caps commandRunner timeouts by the remaining deadline and starts nothing after it expires', async () => {
  const f = fixture(), runner = vi.fn(async (_command: string, _env: NodeJS.ProcessEnv, _timeout: number) => ({ code: 0, stdout: 'ok', stderr: '' }));
  const tools = embeddedTools(f.workspace, undefined, undefined, runner, [], undefined, { commandTimeoutMs: 120000, deadlineAt: Date.now() + 300 });
  await tools.find(tool => tool.definition.function.name === 'run_command')!.execute({ command: 'echo ok' });
  expect(runner.mock.calls[0][2]).toBeGreaterThan(0); expect(runner.mock.calls[0][2]).toBeLessThanOrEqual(300);
  const expired = embeddedTools(f.workspace, undefined, undefined, runner, [], undefined, { deadlineAt: Date.now() - 1 });
  await expect(expired.find(tool => tool.definition.function.name === 'run_command')!.execute({ command: 'echo ok' })).rejects.toMatchObject({ code: 'AGENT_TIMEOUT' }); expect(runner).toHaveBeenCalledTimes(1);
}, 20000);
function projectState(f: ReturnType<typeof fixture>, profile: AgentProfile) {
  const state = emptyState(), createdAt = new Date().toISOString();
  state.settings.workspacePath = f.workspace; state.settings.defaultProviderId = 'embedded'; state.settings.agentProfiles = [profile];
  state.settings.agentRouting = { thinking: { providerId: 'embedded' }, execution: { providerId: 'embedded' }, review: { providerId: 'embedded' } };
  const project = { id: 'resilience_project', name: 'resilience', type: '工具', summary: 'resilience', nativeWorkspace: true, workspacePath: f.workspace, materials: [], scope: [], missing: [], createdAt,
    runtimeConfig: { providerId: 'embedded', workspacePath: f.workspace, testCommand: '', buildCommand: '', lintCommand: '', typecheckCommand: '' },
    analysis: { projectKind: 'other', projectType: '工具', summary: 'resilience', coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, source: { providerId: 'fixture', providerName: 'fixture', createdAt } } } as Project;
  state.projects = [project]; const store = new StateStore(join(f.root, 'state.json')); store.write(state);
  return { project, state, service: new ProjectService(store) };
}
it.each(['native', 'implementation'] as const)('enables bounded model retries over the actual %s entry and preserves tool side effects once', async entry => {
  const f = fixture(); const wire = await host((_body, res, count) => {
    if (count === 1) toolAnswer(res, [action('write_file', { path: 'new.txt', content: 'once' })]);
    else if (count === 2 || count === 3) { res.statusCode = 503; res.end('busy'); }
    else answer(res);
  });
  const { project, state, service } = projectState(f, wire.profile), id = randomUUID();
  if (entry === 'native') {
    const directory = join(f.root, 'turn'); mkdirSync(directory);
    const result = await runNativeWorkspaceTurn({ service, run: { id, projectId: project.id, clientRequestId: randomUUID(), message: 'write once', mode: 'discussion', status: 'running', createdAt: new Date().toISOString(), deadlineAt: new Date(Date.now() + 10000).toISOString() }, directory, signal: new AbortController().signal,
      durable: { root: join(f.root, 'runtime'), isCurrent: () => true, onStart() {}, onProgress() {} }, reply() {}, activity() {} });
    expect(result.result.stdout).toBe('clean final');
    expect(readAgentCallRecord(join(f.root, 'runtime'), id)?.calls.map(item => item.status)).toEqual(['succeeded', 'failed', 'failed', 'succeeded']);
  } else {
    const task = { id, title: 'write once', agent: 'embedded', status: 'running', detail: '', progress: 0, deadlineAt: new Date(Date.now() + 10000).toISOString() } as AgentTask;
    const result = await executeWithProvider(project, task, state.settings, undefined, undefined, undefined, { root: join(f.root, 'runtime'), isCurrent: () => true, onStart() {}, onProgress() {} });
    expect(result.runState).toMatchObject({ turnCount: 2, toolCallCount: 1 }); expect(readAgentCallRecord(join(f.root, 'runtime'), task.callRecordId!)?.calls.map(item => item.status)).toEqual(['succeeded', 'failed', 'failed', 'succeeded']);
  }
  expect(wire.requests).toHaveLength(4); expect(readFileSync(join(f.workspace, 'new.txt'), 'utf8')).toBe('once'); expect(wire.errors).toEqual([]);
}, 20000);
it.each(['native', 'implementation'] as const)('bounds %s commands by the total deadline and returns only after ESRCH', async entry => {
  const f = fixture(); stubborn(f, 6000);
  const wire = await host((_body, res) => toolAnswer(res, [action('run_command', { command: 'exec node hang.cjs' })]));
  const { project, state, service } = projectState(f, wire.profile), id = randomUUID(), deadlineAt = new Date(Date.now() + 3000).toISOString();
  let handle: AgentProcessHandle | undefined;
  const durable = { root: join(f.root, 'runtime'), deadlineAt, isCurrent: () => true, onStart: (next: AgentProcessHandle) => { handle = next; }, onProgress() {} };
  if (entry === 'native') {
    const directory = join(f.root, 'turn'); mkdirSync(directory);
    await expect(runNativeWorkspaceTurn({ service, run: { id, projectId: project.id, clientRequestId: randomUUID(), message: 'bounded command', mode: 'discussion', status: 'running', createdAt: new Date().toISOString(), deadlineAt }, directory, signal: new AbortController().signal, durable, reply() {}, activity() {} })).rejects.toMatchObject({ code: 'MODEL_TIMEOUT' });
    const record = JSON.parse(readFileSync(join(handle!.recordPath!, 'record.json'), 'utf8'));
    expect(Date.parse(record.deadlineAt)).toBeLessThanOrEqual(Date.parse(deadlineAt)); expect(record.result.reason).toBe('timeout');
  } else {
    const task = { id, title: 'bounded command', agent: 'embedded', status: 'running', detail: '', progress: 0, deadlineAt } as AgentTask;
    await expect(executeWithProvider(project, task, state.settings, undefined, undefined, undefined, durable)).rejects.toMatchObject({ code: 'MODEL_TIMEOUT' });
    expect(task.runState!.toolLedger.find(item => item.toolName === 'run_command')?.lastOutput).toContain('超时'); expect(task.runState!.workspaceRevision).toBe(1);
  }
  gone(groupOf(f)); expect(wire.requests).toHaveLength(1);
  // The implementation entry has preparation work before spawning. Wait past
  // the child's actual scheduled window rather than a fixed delay after return.
  const scheduled = statSync(join(f.workspace, 'child.ready')).mtimeMs + 6500;
  await pause(Math.max(0, scheduled - Date.now())); expect(existsSync(join(f.workspace, 'late.txt'))).toBe(false);
}, 20000);

it('retries a real socket failure without a second Agent turn', async () => {
  const f = fixture(), wire = await host((_body, res, count) => { if (count === 1) res.destroy(); else answer(res); });
  const result = await runEmbeddedModelAgent(wire.profile, emptyState().settings, f.workspace, 'socket reset', undefined, undefined, [], {modelRetry:fastRetry});
  expect(result.runState).toMatchObject({turnCount:1,toolCallCount:0}); expect(wire.requests).toHaveLength(2);
}, 20000);
it('keeps pending read visibility uncommitted when every model attempt fails', async () => {
  const f = fixture(), observed = vi.spyOn(FileMutationGuard.prototype, 'observe'), states: AgentRunState[] = [];
  const wire = await host((_body, res, count) => { if (count === 1) toolAnswer(res, [action('read_file', {path:'a.txt'})]); else {res.statusCode=500;res.end('busy');} });
  await expect(runEmbeddedModelAgent(wire.profile, emptyState().settings, f.workspace, 'all fail', undefined, undefined, [], {modelRetry:fastRetry,onRunStateChange:state=>states.push(state)})).rejects.toMatchObject({code:'MODEL_TRANSIENT_HTTP'});
  expect(observed).not.toHaveBeenCalled(); expect(wire.requests).toHaveLength(4); expect(states.at(-1)).toMatchObject({turnCount:2,toolCallCount:1});
  expect(states.at(-1)!.toolLedger.map(item=>item.toolName)).toEqual(['read_file']); expect(readFileSync(join(f.workspace,'a.txt'),'utf8')).toBe('before');
}, 20000);
it('cancels a live SSE attempt without publishing its half response or retrying', async () => {
  const controller=new AbortController(), delta:string[]=[];
  const wire=await host((_body,res)=>{res.setHeader('Content-Type','text/event-stream');event(res,{content:'CANCELED_HALF'});setTimeout(()=>controller.abort(),25);});
  await expect(requestModel(wire.profile,emptyState().settings,messages,[],controller.signal,2000,undefined,text=>delta.push(text),undefined,fastRetry)).rejects.toMatchObject({code:'AGENT_CANCELLED'});
  expect(wire.requests).toHaveLength(1);expect(delta).toEqual([]);
}, 20000);
it('does not retry a response exceeding the physical output limit', async () => {
  const wire=await host((_body,res)=>res.end('x'.repeat(16*1024*1024+1)));
  await expect(ask(wire.profile,fastRetry)).rejects.toMatchObject({code:'MODEL_RESPONSE_TOO_LARGE'});expect(wire.requests).toHaveLength(1);
}, 20000);

it('retries EOF halfway through an SSE JSON event without retaining its fragments', async () => {
  const f = fixture(), wire = await host((_body, res, count) => {
    if (count === 1) {res.setHeader('Content-Type','text/event-stream');event(res,{content:'HALF_JSON_ATTEMPT'});res.end('data: {"choices":[{"delta":{"tool_calls":[');}
    else answer(res);
  });
  const result = await runEmbeddedModelAgent(wire.profile, emptyState().settings, f.workspace, 'partial JSON', undefined, undefined, [], {modelRetry:fastRetry});
  expect(result.summary).toBe('clean final');expect(result.runState.toolCallCount).toBe(0);expect(wire.requests).toHaveLength(2);expect(JSON.stringify(wire.requests[1])).not.toContain('HALF_JSON_ATTEMPT');
}, 20000);
