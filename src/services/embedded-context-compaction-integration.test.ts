// @vitest-environment node
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { AgentProfile, AgentTask, Project } from '../domain/project/types';
import type { ProjectDecision } from '../domain/project/project-memory';
import { emptyState, StateStore } from '../server/stateStore';
import { ProjectService } from './projectService';
import { runNativeWorkspaceTurn } from '../server/native-workspace-turn';
import { executeWithProvider } from './provider-execution';
import { runEmbeddedModelAgent } from './provider-agent-loop';
import { createToolOutputSpill } from './tool-output-spill';
import type { ModelMessage } from './provider-model-client';
const roots: string[] = [], servers: Server[] = [];
afterEach(async () => { for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); } vi.restoreAllMocks(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });
function fixture() { const root = realpathSync(mkdtempSync(join(tmpdir(), 'specpilot-3c-wire-'))); roots.push(root); const workspace = join(root, 'workspace'); mkdirSync(workspace); return { root, workspace }; }
const call = (name: string, args: Record<string, unknown>) => ({ id: randomUUID(), type: 'function', function: { name, arguments: JSON.stringify(args) } });
type Body = { messages: ModelMessage[]; tools: unknown[]; [key: string]: unknown };
function paired(messages: ModelMessage[]) {
  let pending = new Set<string>();
  for (const message of messages) { if (message.role === 'tool') expect(pending.delete(message.tool_call_id!)).toBe(true); else { expect(pending.size).toBe(0); pending = new Set(message.tool_calls?.map(call => call.id)); } }
  expect(pending.size).toBe(0);
}
async function host(handler: (body: Body, count: number) => { content?: string; tool_calls?: ReturnType<typeof call>[]; status?: number }) {
  const requests: Body[] = [], raw: string[] = [], errors: unknown[] = [];
  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const source = Buffer.concat(chunks).toString('utf8'), body = JSON.parse(source); raw.push(source); requests.push(body); paired(body.messages);
      const { status, ...message } = handler(body, requests.length); res.statusCode = status || 200;
      res.end(status ? JSON.stringify({ error: { type: 'rate_limit_error', message: 'busy' } }) : JSON.stringify({ choices: [{ message }] }));
    } catch (error) { errors.push(error); res.statusCode = 400; res.end(JSON.stringify({ error: { message: 'fixture assertion failed' } })); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); servers.push(server);
  const profile: AgentProfile = { id: 'embedded', name: 'context fixture', kind: 'model', enabled: true, endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, model: 'fixture', capabilities: ['implementation'] };
  return { profile, requests, raw, errors };
}
const retry = { maxRetries: 2, retryBaseMs: 2, retryMaxDelayMs: 5 };
it('sends shorter compacted HTTP bodies, reuses that immutable body on 3B retry and retains old sub-threshold output through 1B', async () => {
  const f = fixture(), secret = 'configured-compaction-secret';
  const settings = emptyState().settings; settings.modelApiKey = secret;
  const a = 'A_HEAD\n' + 'a'.repeat(5800) + secret + '\nA_TAIL', b = 'B_HEAD\n' + 'b'.repeat(5800) + '\nB_TAIL';
  writeFileSync(join(f.workspace, 'a.txt'), a); writeFileSync(join(f.workspace, 'b.txt'), b);
  const store = createToolOutputSpill({ directory: join(f.root, 'spills'), workspace: f.workspace, projectId: 'p', runId: 'r', secrets: [secret] });
  const wire = await host((_body, count) => count === 1 ? { tool_calls: [call('read_file', { path: 'a.txt' })] } : count === 2 ? { tool_calls: [call('read_file', { path: 'b.txt' })] } : count === 3 ? { tool_calls: [call('list_files', {})] } : count === 4 ? { status: 429 } : { content: 'done' });
  const result = await runEmbeddedModelAgent(wire.profile, settings, f.workspace, '保留目标', undefined, undefined, [], { contextBudgetChars: 23000, preserveRecentExchanges: 1, outputSpill: store, modelRetry: retry });
  expect(wire.requests).toHaveLength(5); expect(wire.requests[4]).toEqual(wire.requests[3]); expect(result.runState).toMatchObject({ turnCount: 4, toolCallCount: 3 });
  // Both measurements come from actual received HTTP bodies. The last small
  // list_files exchange crosses the threshold after the larger request arrived.
  const candidate = wire.requests[3], fullChars = wire.raw[2].length, compactedChars = wire.raw[3].length;
  expect(compactedChars).toBeLessThan(fullChars - 4000);
  const handle = JSON.stringify(candidate.messages).match(/spill_[a-f0-9]{32}/)![0];
  expect(store.read({ handle })).toMatchObject({ content: a.replace(secret, '[已脱敏]'), truncated: false }); expect(readdirSync(join(f.root, 'spills'))).toHaveLength(1);
  expect(JSON.stringify(candidate)).not.toContain(secret); expect(JSON.stringify(result.logs)).not.toContain(secret);
  expect(readFileSync(join(f.root, 'spills', handle + '.json'), 'utf8')).not.toContain(secret); expect(wire.errors).toEqual([]);
  console.info('3C_WIRE_METRICS', JSON.stringify({ entry: 'embedded-tools', fullChars, compactedChars, requests: 5, logicalTurns: 4, toolCalls: 3, spillFiles: 1 }));
}, 20000);
it('revokes pruned file receipts without increasing disk revision while recent reads/writes remain editable', async () => {
  const f = fixture(); writeFileSync(join(f.workspace, 'a.txt'), 'A_HEADER\n' + 'a'.repeat(5000)); writeFileSync(join(f.workspace, 'b.txt'), 'B_HEADER\n' + 'b'.repeat(5000));
  const wire = await host((_body, count) => {
    if (count === 1 || count === 5) return { tool_calls: [call('read_file', { path: 'a.txt' })] };
    if (count === 2) return { tool_calls: [call('read_file', { path: 'b.txt' })] };
    if (count === 3) return { tool_calls: [call('write_file', { path: 'a.txt', content: 'not allowed' }), call('edit_file', { path: 'b.txt', oldText: 'B_HEADER', newText: 'B_EDITED' })] };
    if (count === 4) return { tool_calls: [call('edit_file', { path: 'a.txt', oldText: 'A_HEADER', newText: 'not allowed' }), call('edit_file', { path: 'b.txt', oldText: 'B_EDITED', newText: 'B_TWICE' })] };
    if (count === 6) return { tool_calls: [call('write_file', { path: 'a.txt', content: 'fresh overwrite' })] };
    return { content: 'done' };
  });
  const result = await runEmbeddedModelAgent(wire.profile, emptyState().settings, f.workspace, 'visibility', undefined, undefined, [], { contextBudgetChars: 10000, preserveRecentExchanges: 1 });
  const writes = result.runState.toolLedger.filter(item => item.toolName === 'write_file'), edits = result.runState.toolLedger.filter(item => item.toolName === 'edit_file');
  expect(writes[0]).toMatchObject({ workspaceRevision: 0 }); expect(writes[0].lastOutput).toContain('read_file'); expect(edits.find(item => item.canonicalArgs.includes('a.txt'))!.lastOutput).toContain('read_file');
  expect(readFileSync(join(f.workspace, 'a.txt'), 'utf8')).toBe('fresh overwrite'); expect(readFileSync(join(f.workspace, 'b.txt'), 'utf8')).toContain('B_TWICE'); expect(result.runState.workspaceRevision).toBe(3); expect(wire.errors).toEqual([]);
}, 20000);
it('preserves the actual visible recent partial read after forgetting an older full read', async () => {
  const f = fixture(); writeFileSync(join(f.workspace, 'a.txt'), 'VISIBLE_HEADER\n' + 'a'.repeat(5900));
  const wire = await host((_body, count) => count === 1 ? { tool_calls: [call('read_file', { path: 'a.txt' })] } : count === 2 ? { tool_calls: [call('read_file', { path: 'a.txt', startLine: 1, endLine: 1 })] } : count === 3 ? { tool_calls: [call('edit_file', { path: 'a.txt', oldText: 'VISIBLE_HEADER', newText: 'VISIBLE_EDIT' }), call('write_file', { path: 'a.txt', content: 'whole' })] } : { content: 'done' });
  const result = await runEmbeddedModelAgent(wire.profile, emptyState().settings, f.workspace, 'partial', undefined, undefined, [], { contextBudgetChars: 8000, preserveRecentExchanges: 1 });
  expect(result.runState.toolLedger.find(item => item.toolName === 'edit_file')!.lastOutput).toContain('已局部编辑'); expect(result.runState.toolLedger.find(item => item.toolName === 'write_file')!.lastOutput).toContain('完整读取'); expect(result.runState.workspaceRevision).toBe(1); expect(wire.errors).toEqual([]);
}, 20000);
function png() {
  const crc = (buffer: Buffer) => { let c = 0xffffffff; for (const byte of buffer) { c ^= byte; for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; } return (c ^ 0xffffffff) >>> 0; };
  const chunk = (name: string, data: Buffer) => { const nameBytes = Buffer.from(name), length = Buffer.alloc(4), checksum = Buffer.alloc(4); length.writeUInt32BE(data.length); checksum.writeUInt32BE(crc(Buffer.concat([nameBytes, data]))); return Buffer.concat([length, nameBytes, data, checksum]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(128, 0); header.writeUInt32BE(128, 4); header[8] = 8; header[9] = 2;
  const pixels = Buffer.concat(Array.from({ length: 128 }, () => Buffer.concat([Buffer.from([0]), randomBytes(384)])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}
it('sends real base64 PNG on the first turn and unloads its bytes only on subsequent high-pressure requests', async () => {
  const f = fixture(), image = join(f.workspace, 'real-layout.png'); writeFileSync(image, png());
  const wire = await host((_body, count) => count === 1 ? { tool_calls: [call('list_files', {})] } : { content: 'done' });
  await runEmbeddedModelAgent(wire.profile, emptyState().settings, f.workspace, 'IMAGE_TASK_TEXT', undefined, undefined, [image], { contextBudgetChars: 10000 });
  expect(JSON.stringify(wire.requests[0].messages[1])).toContain('data:image/png;base64,'); expect(JSON.stringify(wire.requests[1].messages[1])).not.toContain('data:image/png'); expect(JSON.stringify(wire.requests[1].messages[1])).toMatch(/IMAGE_TASK_TEXT|real-layout.png/);
  expect(wire.raw[1].length).toBeLessThan(wire.raw[0].length / 3); expect(wire.errors).toEqual([]);
  console.info('3C_IMAGE_METRICS', JSON.stringify({ beforeChars: wire.raw[0].length, afterChars: wire.raw[1].length, imagesBefore: 1, imagesAfter: 0 }));
}, 20000);
function decision(id: string, text: string): ProjectDecision { return { id, text, scope: { kind: 'project' }, status: 'active', source: { id: 'source-' + id, quote: text }, createdAt: '2026-12-10T00:00:00.000Z' }; }
function projectFixture(f: ReturnType<typeof fixture>, profile: AgentProfile) {
  const state = emptyState(), createdAt = new Date().toISOString();
  state.settings.workspacePath = f.workspace; state.settings.defaultProviderId = 'embedded'; state.settings.agentProfiles = [profile]; state.settings.agentRouting = { thinking: { providerId: 'embedded' }, execution: { providerId: 'embedded' }, review: { providerId: 'embedded' } };
  const project = { id: 'context_project', name: 'context', type: '工具', summary: 'context', nativeWorkspace: true, workspacePath: f.workspace, materials: [], scope: [], missing: [], createdAt,
    memory: { version: 1, decisions: [decision('old', 'OLD_DECISION_WORDING'), decision('revoked', 'REVOKED_WORDING')], pending: [] },
    runtimeConfig: { providerId: 'embedded', workspacePath: f.workspace, testCommand: '', buildCommand: '', lintCommand: '', typecheckCommand: '' },
    analysis: { projectKind: 'other', projectType: '工具', summary: 'context', coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, source: { providerId: 'fixture', providerName: 'fixture', createdAt } } } as Project;
  state.projects = [project]; const store = new StateStore(join(f.root, 'state.json')); store.write(state); return { state, project, store, service: new ProjectService(store) };
}
it.each(['native', 'implementation'] as const)('reinjects fresh project.memory after repeated Stage 2 compaction over the real %s entry', async entry => {
  const f = fixture(); let updateMemory: () => void, fullChars = 0, compactedChars = 0;
  const wire = await host((body, count) => {
    const system = String(body.messages[0].content), summaries = body.messages.filter(message => String(message.content).startsWith('【上下文事实摘要'));
    if (count === 1) expect(system).toContain('OLD_DECISION_WORDING');
    if (count === 3) {
      expect(summaries).toHaveLength(1); expect(String(summaries[0].content)).not.toMatch(/OLD_DECISION_WORDING|REVOKED_WORDING/);
      const baseline = { ...body, messages: [body.messages[0], body.messages[1], ...wire.requests[1].messages.slice(2), ...body.messages.slice(-2)] };
      fullChars = JSON.stringify(baseline).length; compactedChars = JSON.stringify(body).length; expect(compactedChars).toBeLessThan(fullChars - 7000); updateMemory();
    }
    if (count === 4) {
      expect(system).toContain('NEW_REQUIRED'); expect(system).toContain('EXTRA_REQUIRED'); expect(system).toContain('"version":2'); expect(system).toContain('superseded'); expect(system).toContain('revoked'); expect(system).toContain('"replacedBy":"new"');
      expect(summaries).toHaveLength(1); expect(JSON.stringify(body.messages)).not.toMatch(/OLD_DECISION_WORDING|REVOKED_WORDING/); return { content: 'latest memory applied' };
    }
    return { ...(count === 1 ? { content: 'OLD_DECISION_WORDING REVOKED_WORDING' } : {}), tool_calls: [call('write_file', { path: `new-${count}.txt`, content: 'x'.repeat(9000) })] };
  });
  const { state, project, store, service } = projectFixture(f, wire.profile), id = randomUUID(), logs: string[] = [];
  updateMemory = () => { const latest = store.read(), current = service.get(project.id)!; current.memory = { version: 2, pending: [], decisions: [{ ...decision('old', 'OLD_DECISION_WORDING'), status: 'superseded', replacedBy: 'new', invalidatedAt: new Date().toISOString() }, { ...decision('revoked', 'REVOKED_WORDING'), status: 'revoked', invalidatedAt: new Date().toISOString() }, decision('new', 'NEW_REQUIRED'), decision('extra', 'EXTRA_REQUIRED')] }; latest.projects[0] = current; store.write(latest); };
  const context = { contextBudgetChars: 18000, preserveRecentExchanges: 1 };
  if (entry === 'native') {
    const directory = join(f.root, 'turn'); mkdirSync(directory);
    const result = await runNativeWorkspaceTurn({ service, run: { id, projectId: project.id, clientRequestId: randomUUID(), message: 'build current task', mode: 'discussion', status: 'running', createdAt: new Date().toISOString(), deadlineAt: new Date(Date.now() + 15000).toISOString() }, directory, embeddedContext: context, signal: new AbortController().signal,
      durable: { root: join(f.root, 'runtime'), isCurrent: () => true, onStart() {}, onProgress() {} }, reply() {}, activity: activity => { if (activity.type === 'progress') logs.push(activity.text); } });
    expect(result.result.stdout).toBe('latest memory applied');
  } else {
    const task = { id, title: 'build current task', agent: 'embedded', status: 'running', detail: '', progress: 0, decisionSnapshot: { version: 1, ids: ['old', 'revoked'] } } as AgentTask;
    const result = await executeWithProvider(project, task, state.settings, undefined, undefined, line => logs.push(line), undefined, undefined, undefined, { ...context, readProject: () => service.get(project.id) });
    expect(result.summary).toBe('latest memory applied'); expect(result.runState).toMatchObject({ turnCount: 4, toolCallCount: 3 });
  }
  expect(wire.errors).toEqual([]); expect(logs.some(line => line.includes('记忆版本 2'))).toBe(true); expect(wire.requests).toHaveLength(4);
  console.info('3C_MEMORY_METRICS', JSON.stringify({ entry, fullChars, compactedChars, latestVersion: 2, summaryCount: 1 }));
}, 20000);

it('revokes small read bodies removed only by Stage 2 without retaining old assistant prose', async () => {
  const f = fixture(); writeFileSync(join(f.workspace,'small.txt'),'short source');
  const secret = 'configured-stage-two-secret', settings = emptyState().settings; settings.modelApiKey = secret;
  const wire = await host((_body,count)=>count===1 ? {content:secret+'old decision'.repeat(1600),tool_calls:[call('read_file',{path:'small.txt'})]} : count===2 ? {tool_calls:[call('list_files',{})]} : count===3 ? {tool_calls:[call('write_file',{path:'small.txt',content:'blocked'})]} : {content:'done'});
  const result=await runEmbeddedModelAgent(wire.profile,settings,f.workspace,'small read',undefined,undefined,[],{contextBudgetChars:10000,preserveRecentExchanges:1});
  expect(result.runState.toolLedger.find(item=>item.toolName==='write_file')!.lastOutput).toContain('read_file');expect(result.runState.workspaceRevision).toBe(0);expect(readFileSync(join(f.workspace,'small.txt'),'utf8')).toBe('short source');
  expect(wire.requests[2].messages.some(message=>String(message.content).startsWith('【上下文事实摘要'))).toBe(true);expect(JSON.stringify(wire.requests[2])).not.toContain(secret);expect(JSON.stringify(result.logs)).not.toContain(secret);expect(wire.errors).toEqual([]);
},20000);
it('permits mandatory rereading after eviction even after three identical reads in the old context', async () => {
  const f=fixture();writeFileSync(join(f.workspace,'a.txt'),'a'.repeat(5000));
  const wire=await host((_body,count)=>{
    if(count<=3||count===6)return{tool_calls:[call('read_file',{path:'a.txt'})]};
    if(count===4)return{content:'old assistant context '.repeat(400),tool_calls:[call('list_files',{})]};
    if(count===5||count===7)return{tool_calls:[call('write_file',{path:'a.txt',content:'fresh'})]};
    return{content:'done'};
  });
  const result=await runEmbeddedModelAgent(wire.profile,emptyState().settings,f.workspace,'reread budget',undefined,undefined,[],{contextBudgetChars:20000,contextPruneRatio:0.9,contextCompactRatio:0.95,preserveRecentExchanges:1});
  const writes=result.runState.toolLedger.filter(item=>item.toolName==='write_file');expect(writes[0].lastOutput).toContain('read_file');expect(writes[1].lastOutput).toContain('已写入');expect(readFileSync(join(f.workspace,'a.txt'),'utf8')).toBe('fresh');expect(result.runState.workspaceRevision).toBe(1);expect(wire.errors).toEqual([]);
},20000);

it('retains recent edit regions but downgrades whole-file visibility when the original full read disappears', async () => {
  const f=fixture();writeFileSync(join(f.workspace,'a.txt'),'HEADER\n'+'a'.repeat(5500));
  const wire=await host((_body,count)=> count===1 ? {tool_calls:[call('read_file',{path:'a.txt'})]} : count===2 ? {tool_calls:[call('edit_file',{path:'a.txt',oldText:'HEADER',newText:'EDITED'})]} : count===3 ? {tool_calls:[call('write_file',{path:'a.txt',content:'blocked'}),call('edit_file',{path:'a.txt',oldText:'EDITED',newText:'TWICE'})]} : {content:'done'});
  const result=await runEmbeddedModelAgent(wire.profile,emptyState().settings,f.workspace,'recent edit',undefined,undefined,[],{contextBudgetChars:8000,preserveRecentExchanges:1});
  expect(result.runState.toolLedger.find(item=>item.toolName==='write_file')!.lastOutput).toContain('完整读取');expect(result.runState.toolLedger.filter(item=>item.toolName==='edit_file').every(item=>item.lastOutput.includes('已局部编辑'))).toBe(true);expect(readFileSync(join(f.workspace,'a.txt'),'utf8')).toBe('TWICE\n'+'a'.repeat(5500));expect(result.runState.workspaceRevision).toBe(2);expect(wire.errors).toEqual([]);
},20000);

it('reacquires a forgotten version-bound receipt by freshly paging the original Spill within the retained window', async () => {
  const f=fixture();writeFileSync(join(f.workspace,'a.txt'),'a'.repeat(12000));for(const name of ['b','c','d'])writeFileSync(join(f.workspace,name+'.txt'),name.repeat(6000));
  const store=createToolOutputSpill({directory:join(f.root,'spills'),workspace:f.workspace,projectId:'p',runId:'r'});let handle='';
  const wire=await host((body,count)=>{
    if(count===2)handle=String(body.messages.at(-1)!.content).match(/spill_[a-f0-9]{32}/)![0];
    if(count<=4)return{tool_calls:[call('read_file',{path:['a','b','c','d'][count-1]+'.txt'})]};
    if(count===5)return{tool_calls:[call('read_tool_output',{handle,offset:0,limit:8000})]};
    if(count===6)return{tool_calls:[call('read_tool_output',{handle,offset:8000,limit:8000})]};
    if(count===7)return{tool_calls:[call('write_file',{path:'a.txt',content:'paged current version'})]};
    return{content:'done'};
  });
  const result=await runEmbeddedModelAgent(wire.profile,emptyState().settings,f.workspace,'page after eviction',undefined,undefined,[],{contextBudgetChars:20000,preserveRecentExchanges:3,outputSpill:store});
  expect(result.runState.toolLedger.find(item=>item.toolName==='write_file')!.lastOutput).toContain('已写入');expect(readFileSync(join(f.workspace,'a.txt'),'utf8')).toBe('paged current version');expect(result.runState.workspaceRevision).toBe(1);expect(wire.errors).toEqual([]);
},20000);
