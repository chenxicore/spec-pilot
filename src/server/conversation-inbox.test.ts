// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, mkdirSync, writeFileSync, realpathSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { ConversationInbox, type InboxPorts } from './conversation-inbox';
import { StateStore, emptyState } from './stateStore';
import { ProjectService } from '../services/projectService';
import { registerConversationRoutes } from './conversation-routes';
import { ConversationRuns } from './conversation-runs';
import type { Project } from '../domain/project/types';
import * as memory from '../services/provider-project-memory';
import * as skills from '../services/workflowRegistry';
import { readMessageReferences } from './conversation-input-context';
const roots: string[] = [], servers: Server[] = [], coordinators: ConversationRuns[] = [];
afterEach(async () => { for (const r of coordinators.splice(0)) { try { r.cancelProject('p'); } catch (e) { expect(e).toMatchObject({ code: 'AGENT_OWNER_CHANGED' }); } r.close(); } for (const s of servers.splice(0)) { s.closeAllConnections(); await new Promise<void>(resolve => s.close(() => resolve())); } vi.restoreAllMocks(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });
function temp() { const root = realpathSync(mkdtempSync(join(tmpdir(), 'specpilot-inbox-'))); roots.push(root); return root; }
function unit() {
  const root = temp(); let current = true, active: ReturnType<InboxPorts['active']>, ended = false, read = false;
  const deliver = vi.fn(async item => item.operation === 'steer' ? item.targetRunId : item.id);
  const ports: InboxPorts = { current: () => current, secrets: () => ['configured-inbox-secret'], active: () => active, terminal: () => ended, read: () => read, deliver };
  const inbox = new ConversationInbox(root, ports);
  return { root, inbox, ports, deliver, active(value: typeof active) { active = value; }, end() { ended = true; active = undefined; }, read() { read = true; }, lose() { current = false; } };
}
describe('durable conversation intent', () => {
  it('survives restart, preserves FIFO, supports explicit next and revision-checked editing/removal', async () => {
    const f = unit(); f.active({ id: 'old', ready: true, append: true });
    const first = f.inbox.enqueue('p', '一', { delivery: 'next' }); const second = f.inbox.enqueue('p', '二', {});
    await f.inbox.tick(); expect(f.deliver).not.toHaveBeenCalled();
    const fresh = new ConversationInbox(f.root, f.ports);
    expect(fresh.view('p').items.map(item => item.message)).toEqual(['一', '二']);
    fresh.edit('p', first.id, 1, '一改'); expect(() => fresh.edit('p', first.id, 1, '陈旧')).toThrow();
    expect(() => fresh.remove('foreign', second.id, 1)).toThrow(); fresh.remove('p', second.id, 1);
    f.end(); await fresh.tick(); expect(f.deliver.mock.calls[0][0].message).toBe('一改'); expect(fresh.get(first.id)?.status).toBe('started');
  });
  it('does not conflate accepted with read and reschedules unread messages after natural completion', async () => {
    const f = unit(); f.active({ id: 'old', ready: true, append: true }); const item = f.inbox.enqueue('p', '插话', {});
    await f.inbox.tick(); expect(f.inbox.get(item.id)?.status).toBe('received');
    await f.inbox.tick(); expect(f.deliver).toHaveBeenCalledOnce();
    f.end(); await f.inbox.tick(); expect(f.inbox.get(item.id)?.status).toBe('queued');
    await f.inbox.tick(); expect(f.deliver.mock.calls[1][0]).toMatchObject({ id: item.id, operation: 'restart' });
  });
  it('never replays read steers, fences ownership and retains Stop across restart', async () => {
    const f = unit(); f.active({ id: 'old', ready: true, append: true }); const item = f.inbox.enqueue('p', '插话', {});
    await f.inbox.tick(); f.read(); await f.inbox.tick(); f.end(); await f.inbox.tick(); expect(f.deliver).toHaveBeenCalledOnce(); expect(f.inbox.get(item.id)?.status).toBe('read');
    f.inbox.enqueue('p', '后续', {}); f.inbox.pause('p', true); const next = new ConversationInbox(f.root, f.ports); await next.tick(); expect(f.deliver).toHaveBeenCalledOnce();
    f.lose(); expect(() => next.pause('p', false)).toThrow(); await next.tick(); expect(f.deliver).toHaveBeenCalledOnce();
  });
  it('holds startup and configuration changes, rejects credentials, enforces quota and deduplicates identities', async () => {
    const f = unit(); f.active({ id: 'old', ready: false, append: true }); const item = f.inbox.enqueue('p', '一', {});
    expect(f.inbox.enqueue('p', '一', {}, item.id).id).toBe(item.id); expect(() => f.inbox.enqueue('p', '不同', {}, item.id)).toThrow();
    expect(() => f.inbox.enqueue('p', 'configured-inbox-secret', {})).toThrow(); expect(() => f.inbox.enqueue('p', '\u202e', {})).toThrow();
    for (let i = 0; i < 19; i++) f.inbox.enqueue('p', String(i), {}); expect(() => f.inbox.enqueue('p', '满', {})).toThrow();
    await f.inbox.tick(); expect(f.deliver).not.toHaveBeenCalled(); expect(f.inbox.view('p').items).toHaveLength(20);
  });
  it('pins retry identity/operation across ambiguous delivery and never overwrites a sending message', async () => {
    const f = unit(); f.active({ id: 'old', ready: true, append: true }); const item = f.inbox.enqueue('p', '一', {});
    f.deliver.mockRejectedValueOnce(new Error('lost ACK')); await f.inbox.tick(); expect(f.inbox.get(item.id)?.status).toBe('failed');
    const next = new ConversationInbox(f.root, f.ports); next.pause('p', false); await next.tick(); expect(f.deliver.mock.calls[0][0].id).toBe(f.deliver.mock.calls[1][0].id);
    expect(() => next.edit('p', item.id, 1, '迟到')).toThrow(); expect(() => next.remove('p', item.id, 1)).toThrow();
  });
});
async function until(check: () => unknown) { await vi.waitFor(() => expect(check()).toBeTruthy(), { timeout: 12000, interval: 25 }); }
async function httpFixture(respond: (body: any, count: number, res: import('node:http').ServerResponse) => void) {
  const root = temp(), workspace = join(root, 'workspace'); mkdirSync(workspace);
  const bodies: any[] = [];
  const model = createServer(async (req, res) => { let text = ''; for await (const chunk of req) text += chunk; const body = JSON.parse(text); bodies.push(body); respond(body, bodies.length, res); });
  await new Promise<void>(r => model.listen(0, '127.0.0.1', r)); servers.push(model);
  const state = emptyState(), createdAt = new Date().toISOString();
  state.projects = [{ id: 'p', name: 'inbox', type: '工具', summary: 'inbox', nativeWorkspace: true, workspacePath: workspace, materials: [], scope: [], missing: [], createdAt, analysis: { summary: 'inbox', coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, projectKind: 'other', projectType: '工具', source: { providerId: 'embedded', providerName: 'embedded', createdAt } } } as Project];
  state.settings.workspacePath = workspace; state.settings.defaultProviderId = 'embedded'; state.settings.modelEndpoint = `http://127.0.0.1:${(model.address() as AddressInfo).port}`; state.settings.modelName = 'fixture-model'; state.settings.agentProfiles = [{ id: 'embedded', kind: 'model', name: 'embedded', enabled: true, capabilities: ['analysis', 'implementation'] }];
  vi.spyOn(memory, 'extractProjectDecisions').mockResolvedValue({ operations: [] }); vi.spyOn(skills, 'listNativeWorkspaceSkills').mockReturnValue([]);
  const statePath = join(root, 'state.json'), store = new StateStore(statePath); store.write(state); const service = new ProjectService(store);
  const app = express(); app.use(express.json()); const runs = registerConversationRoutes(app, service); coordinators.push(runs);
  const http = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); }); servers.push(http);
  const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  const post = (path: string, body: object, method = 'POST') => fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { root, workspace, runs, service, bodies, base, post, statePath };
}
function answer(res: import('node:http').ServerResponse, message: object) { res.setHeader('Content-Type', 'text/event-stream'); res.end(`data: ${JSON.stringify({ choices: [{ delta: message, finish_reason: 'tool_calls' in message ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`); }
it('uses actual HTTP routes and a live embedded loop for ordered mid-run input without rerunning tools', async () => {
  let release!: () => void;
  const f = await httpFixture((_body, count, res) => {
    if (count === 1) answer(res, { tool_calls: [{ index: 0, id: 'write-once', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'once.txt', content: 'one' }) } }] });
    else if (count === 2) release = () => answer(res, { content: '初始结果' });
    else answer(res, { content: '已处理后续消息' });
  });
  const memoryInput = vi.spyOn(f.service, 'acceptMemory');
  const first = await (await f.post('/api/projects/p/conversation/runs', { message: '初始要求', clientRequestId: randomUUID() })).json();
  await until(() => release);
  const id = randomUUID(); expect((await f.post('/api/projects/p/conversation/inbox', { message: '运行中补充要求', clientRequestId: id, input: { delivery: 'steer' } })).status).toBe(202);
  await until(() => f.runs.inbox.get(id)?.status === 'received'); release();
  await until(() => f.runs.store.get(first.runId)?.status === 'completed' && f.runs.inbox.get(id)?.status === 'read');
  expect(memoryInput).toHaveBeenCalledWith('p', expect.objectContaining({ id, text: '运行中补充要求' }));
  expect(f.bodies).toHaveLength(3); expect(f.bodies[2].messages.at(-1)).toMatchObject({ role: 'user', content: '运行中补充要求' });
  expect(f.bodies[2].messages.filter((m: any) => m.tool_call_id === 'write-once')).toHaveLength(1);
  expect(readFileSync(join(f.workspace, 'once.txt'), 'utf8')).toBe('one'); expect(f.runs.store.get(first.runId)?.native?.steeringMessages).toEqual([{ id, message: '运行中补充要求', read: true }]);
}, 20000);
it('freezes per-message file regions, rejects foreign references, applies model/effort/readonly and exposes real context pressure', async () => {
  const f = await httpFixture((_body, _count, res) => answer(res, { content: 'done' }));
  writeFileSync(join(f.workspace, 'guide.md'), 'first\nSELECTED\nlast');
  const id = randomUUID(), input = { delivery: 'next', model: 'selected-model', effort: 'high', readOnly: true, attachments: [{ kind: 'workspace', path: 'guide.md', startLine: 2, endLine: 2 }] };
  f.runs.inbox.pause('p', true);
  expect((await f.post('/api/projects/p/conversation/inbox', { message: '只分析引用', clientRequestId: id, input })).status).toBe(202);
  writeFileSync(join(f.workspace, 'guide.md'), 'CHANGED');
  const refs = readMessageReferences(f.service.agentProcessRoot(), id, 'p', []); expect(Buffer.from(refs[0].base64, 'base64').toString()).toContain('SELECTED'); expect(Buffer.from(refs[0].base64, 'base64').toString()).not.toContain('first');
  for (const attachments of [[{ kind: 'workspace', path: '../outside.txt' }], [{ kind: 'message', runId: randomUUID() }]]) expect((await f.post('/api/projects/p/conversation/inbox', { message: 'bad', clientRequestId: randomUUID(), input: { attachments } })).status).toBe(400);
  await f.post('/api/projects/p/conversation/inbox/control', { paused: false });
  await until(() => f.runs.inbox.get(id)?.runId && f.runs.store.get(f.runs.inbox.get(id)!.runId!)?.status === 'completed');
  expect(f.bodies[0].model).toBe('selected-model'); expect(f.bodies[0].reasoning_effort).toBe('high');
  expect(f.bodies[0].tools.map((t: any) => t.function.name)).not.toEqual(expect.arrayContaining(['write_file', 'edit_file', 'run_command']));
  const record = f.runs.store.get(f.runs.inbox.get(id)!.runId!)!;
  expect(record.result?.revision.conversationRun?.context?.chars).toBeGreaterThan(0);
}, 20000);
it('forks at the selected history boundary without restoring files or resurrecting later-branch context', async () => {
  const f = await httpFixture((_body, count, res) => answer(res, { content: `answer-${count}` }));
  const send = async (message: string, input = {}) => {
    const result = await (await f.post('/api/projects/p/conversation/runs', { message, clientRequestId: randomUUID(), input })).json();
    await until(() => f.runs.store.get(result.runId)?.status === 'completed'); return f.runs.store.get(result.runId)!;
  };
  const first = await send('ROOT_FACT'); await send('EXCLUDE_LATER_BRANCH');
  writeFileSync(join(f.workspace, 'user.txt'), 'current disk');
  const fork = await send('NEW_BRANCH', { forkFromRunId: first.id, freshContext: true });
  const prompt = JSON.stringify(f.bodies[2].messages);
  expect(prompt).toContain('ROOT_FACT'); expect(prompt).not.toContain('EXCLUDE_LATER_BRANCH'); expect(fork.branchId).toBeTruthy();
  expect(readFileSync(join(f.workspace, 'user.txt'), 'utf8')).toBe('current disk');
  const continued = await send('CONTINUE_BRANCH'); expect(continued.branchId).toBe(fork.branchId); expect(JSON.stringify(f.bodies[3].messages)).not.toContain('EXCLUDE_LATER_BRANCH');
  expect(fork.result?.revision.conversationRun?.branchId).toBe(fork.branchId);
  expect((await f.post('/api/projects/p/conversation/runs', { message: 'bad branch', clientRequestId: randomUUID(), input: { forkFromRunId: randomUUID() } })).status).toBe(400);
}, 20000);
it('retains accepted waiting messages across a real coordinator reopen, handles stale edit/remove and pauses on Stop', async () => {
  const f = await httpFixture((_body, _count, res) => answer(res, { content: 'done' }));
  f.runs.inbox.pause('p', true); const id = randomUUID();
  const input = { message: '刷新后继续', clientRequestId: id, input: { delivery: 'next' } };
  expect((await f.post('/api/projects/p/conversation/inbox', input)).status).toBe(202);
  expect((await f.post('/api/projects/p/conversation/inbox', input)).status).toBe(202);
  expect((await f.post('/api/projects/p/conversation/inbox/' + id, { action: 'edit', revision: 1, message: '修改后继续' }, 'PATCH')).status).toBe(200);
  expect((await f.post('/api/projects/p/conversation/inbox/' + id, { action: 'remove', revision: 1 }, 'PATCH')).status).toBe(409);
  expect((await f.post('/api/projects/foreign/conversation/inbox/' + id, { action: 'remove', revision: 2 }, 'PATCH')).status).toBe(409);
  f.runs.close(); const service = new ProjectService(new StateStore(f.statePath)); const next = new ConversationRuns(service); coordinators.push(next);
  expect(next.inbox.view('p')).toMatchObject({ paused: true, items: [{ id, revision: 2, message: '修改后继续' }] });
  next.inbox.pause('p', false);
  await until(() => next.inbox.get(id)?.runId && next.store.get(next.inbox.get(id)!.runId!)?.status === 'completed');
  expect(f.bodies).toHaveLength(1); expect(JSON.stringify(f.bodies[0].messages)).toContain('修改后继续');
}, 20000);

it('routes a per-message CLI choice without borrowing the embedded model and safely continues unread native steers', async () => {
  const f = await httpFixture((_body, _count, res) => answer(res, { content: 'unexpected embedded inference' }));
  const command = join(f.root, 'codex'); writeFileSync(command, `#!${process.execPath}\nimport(${JSON.stringify(resolve('src/server/process/fixtures/codex-app-server.mjs'))});`); chmodSync(command, 0o700);
  f.service.updateSettings({ ...f.service.settings(), modelName: 'NEVER_SEND_TO_CODEX', agentProfiles: [...f.service.settings().agentProfiles.filter(item => item.id !== 'codex'), { id: 'codex', name: 'Codex fixture', kind: 'cli', command, enabled: true, capabilities: ['analysis'] }] });
  writeFileSync(join(f.workspace, 'fixture-behavior.json'), JSON.stringify({ delay: 700, dataDirectory: f.workspace }));
  const first = await (await f.post('/api/projects/p/conversation/runs', { message: 'original', clientRequestId: randomUUID(), input: { providerId: 'codex' } })).json();
  await until(() => f.runs.store.get(first.runId)?.process);
  const id = randomUUID(); expect((await f.post('/api/projects/p/conversation/inbox', { message: 'UNREAD_FOLLOWUP', clientRequestId: id, input: { delivery: 'steer' } })).status).toBe(202);
  await until(() => f.runs.inbox.get(id)?.status === 'received');
  await until(() => f.runs.inbox.get(id)?.status === 'started' && f.runs.inbox.get(id)?.runId !== first.runId);
  const successor = f.runs.inbox.get(id)!.runId!;
  await until(() => f.runs.store.get(successor)?.status === 'completed');
  expect(f.runs.store.get(successor)?.message).toBe('UNREAD_FOLLOWUP'); expect(f.runs.store.get(successor)?.replacesRunId).toBe(first.runId);
  const wire = readFileSync(join(f.workspace, 'requests.ndjson'), 'utf8');
  expect(JSON.parse(wire.split('\n').find(line => line.includes('turn/start'))!).params.model).toBeUndefined();
  expect(wire.split('\n').filter(line => line.includes('turn/steer'))).toHaveLength(1);
  // The follow-up inherits the project default unless explicitly configured; it
  // is a new user turn, not a retry of the already completed CLI/tool batch.
}, 20000);
it('lets an explicit immediate restart carry changed settings while identical settings still steer live', async () => {
  const f = unit(); f.active({ id: 'old', ready: true, append: true, providerId: 'claude', model: 'm', effort: 'high' });
  f.inbox.enqueue('p', 'same', { providerId: 'claude', model: 'm', effort: 'high' }); await f.inbox.tick(); expect(f.deliver.mock.calls[0][0].operation).toBe('steer');
  f.read(); await f.inbox.tick();
  f.inbox.enqueue('p', 'different', { providerId: 'embedded', delivery: 'restart' }); await f.inbox.tick(); expect(f.deliver.mock.calls[1][0].operation).toBe('restart');
});
it('orders asynchronous attachment preparation before later messages and fences removal during preparation', async () => {
  const f = unit(); let release!: () => void;
  f.ports.prepare = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
  const first = f.inbox.enqueue('p', 'with context', {}, randomUUID(), true); const second = f.inbox.enqueue('p', 'later', {});
  const preparing = f.inbox.tick(); await until(() => release); await f.inbox.tick(); expect(f.deliver).not.toHaveBeenCalled();
  expect(() => f.inbox.edit('p', first.id, 1, 'racing edit')).toThrow();
  f.inbox.remove('p', first.id, 1); release(); await preparing; expect(f.inbox.get(first.id)?.status).toBe('canceled');
  await f.inbox.tick(); expect(f.deliver.mock.calls[0][0].id).toBe(second.id);
});
it('promotes a waiting message ahead of an explicit next-turn head without changing its identity', async () => {
  const f = unit(); f.active({ id: 'old', ready: true, append: true });
  const first = f.inbox.enqueue('p', 'next', { delivery: 'next' }); const second = f.inbox.enqueue('p', 'urgent', { delivery: 'next' });
  const promoted = f.inbox.promote('p', second.id, 1); expect(promoted.id).toBe(second.id); expect(promoted.revision).toBe(2);
  await f.inbox.tick(); expect(f.deliver.mock.calls[0][0]).toMatchObject({ id: second.id, operation: 'steer' }); expect(f.inbox.get(first.id)?.status).toBe('queued');
  expect(() => f.inbox.promote('p', second.id, 1)).toThrow();
});
it('Stop targets every durable run in the project even when the browser still holds the predecessor ID', async () => {
  const f = await httpFixture(() => {});
  const first = await (await f.post('/api/projects/p/conversation/runs', { message: 'old', clientRequestId: randomUUID() })).json();
  await until(() => f.bodies.length === 1);
  const replacement = f.runs.steer(first.runId, { message: 'new', clientRequestId: randomUUID() });
  const queued = f.runs.inbox.enqueue('p', 'later', { delivery: 'next' });
  expect((await f.post('/api/projects/p/conversation/inbox/control', { paused: true, stopActive: true })).status).toBe(200);
  await until(() => f.runs.store.pendingRuns().length === 0);
  expect(f.runs.store.get(first.runId)?.status).toBe('canceled'); expect(f.runs.store.get(replacement.id)?.status).toBe('canceled');
  expect(f.runs.inbox.paused('p')).toBe(true); expect(f.runs.inbox.get(queued.id)?.status).toBe('queued');
}, 20000);
it('treats an actual read receipt as authoritative even when the transport acknowledgement is lost', async () => {
  const f = unit(); f.active({ id: 'old', ready: true, append: true });
  f.deliver.mockImplementationOnce(async () => { f.read(); throw new Error('ACK lost after read'); });
  const item = f.inbox.enqueue('p', 'read once', {}); await f.inbox.tick(); expect(f.inbox.get(item.id)?.status).toBe('read'); expect(f.inbox.paused('p')).toBe(false);
  await f.inbox.tick(); expect(f.deliver).toHaveBeenCalledOnce();
});

it('pauses waiting intent after a provider failure and resumes only on explicit user action', async () => {
  let reject!: () => void;
  const f = await httpFixture((_body, count, res) => {
    if (count === 1) reject = () => { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { type: 'invalid_request_error', message: 'invalid fixture request' } })); };
    else answer(res, { content: 'resumed' });
  });
  const first = await (await f.post('/api/projects/p/conversation/runs', { message: 'first', clientRequestId: randomUUID() })).json();
  await until(() => reject);
  const id = randomUUID();
  expect((await f.post('/api/projects/p/conversation/inbox', { message: 'wait for user', clientRequestId: id, input: { delivery: 'next' } })).status).toBe(202);
  reject(); await until(() => f.runs.store.get(first.runId)?.status === 'failed');
  expect(f.runs.inbox.paused('p')).toBe(true); await f.runs.inbox.tick();
  expect(f.bodies).toHaveLength(1); expect(f.runs.inbox.get(id)?.status).toBe('queued');
  await f.post('/api/projects/p/conversation/inbox/control', { paused: false });
  await until(() => f.runs.inbox.get(id)?.runId && f.runs.store.get(f.runs.inbox.get(id)!.runId!)?.status === 'completed');
  expect(f.bodies).toHaveLength(2); expect(f.runs.inbox.get(id)?.status).toBe('started');
}, 20000);
it('freezes snippet references once and blocks credentials including decoded JSON and BiDi', async () => {
  const f = await httpFixture((_body, _count, res) => answer(res, { content: 'done' }));
  f.runs.inbox.pause('p', true); const id = randomUUID();
  const input = { attachments: [{ kind: 'snippet', label: 'terminal', content: 'build passed: fixture observation' }] };
  const body = { message: 'read the snippet', clientRequestId: id, input };
  expect((await f.post('/api/projects/p/conversation/inbox', body)).status).toBe(202);
  expect((await f.post('/api/projects/p/conversation/inbox', body)).status).toBe(202);
  const snapshot = readMessageReferences(f.service.agentProcessRoot(), id, 'p', []);
  expect(snapshot).toHaveLength(1); expect(Buffer.from(snapshot[0].base64, 'base64').toString()).toContain('build passed: fixture observation');
  for (const content of ['sk-' + 'a'.repeat(25), JSON.stringify({ password: 'privatefixturevalue12345' }), '\u202e']) {
    expect((await f.post('/api/projects/p/conversation/inbox', { message: 'invalid', clientRequestId: randomUUID(), input: { attachments: [{ kind: 'snippet', label: 'terminal', content }] } })).status).toBe(400);
  }
}, 20000);
