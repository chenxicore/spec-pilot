// @vitest-environment node
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import type { AgentProfile, AgentTask, Project } from '../domain/project/types';
import { emptyState, StateStore } from '../server/stateStore';
import { ProjectService } from './projectService';
import { ConversationRuns } from '../server/conversation-runs';
import { conversationIsTerminal } from '../server/conversation-run-store';
import { executeWithProvider } from './provider-execution';
import { runEmbeddedModelAgent } from './provider-agent-loop';
import { createToolOutputSpill } from './tool-output-spill';
import * as memory from './provider-project-memory';
import type { ModelMessage } from './provider-model-client';
const roots: string[] = [], servers: Server[] = [], coordinators: ConversationRuns[] = [];
afterEach(async () => { coordinators.splice(0).forEach(r => r.close()); for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise<void>(r => s.close(() => r()));
} vi.restoreAllMocks(); roots.splice(0).forEach(p => rmSync(p, { recursive: true, force: true })); });
function fixture(text = 'before') { const root = realpathSync(mkdtempSync(join(tmpdir(), 'specpilot-3a-wire-'))); roots.push(root); const workspace = join(root, 'workspace'); mkdirSync(workspace); writeFileSync(join(workspace, 'a.txt'), text); return { root, workspace, path: join(workspace, 'a.txt') }; }
const call = (name: string, args: Record<string, unknown>) => ({ id: randomUUID(), type: 'function', function: { name, arguments: JSON.stringify(args) } });
const profile: AgentProfile = { id: 'embedded', name: 'fixture', kind: 'model', enabled: true, endpoint: 'http://fixture-model.test/v1', model: 'fixture', capabilities: ['implementation'] };
function mock(sequence: Array<{
    name: string;
    args: Record<string, unknown>;
}>, before?: (turn: number) => void) { let turn = 0; const requests: any[] = []; vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => { const body = JSON.parse(String(init?.body)); requests.push(body); before?.(turn); const action = sequence[turn++]; return Response.json({ choices: [{ message: action ? { tool_calls: [call(action.name, action.args)] } : { content: 'done' } }] }); }); return requests; }
const outputs = (requests: any[]) => requests.at(-1).messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content as string);
it('recovers from an unread rejection using the same edit arguments after reading, then evolves monotonically', async () => {
    const f = fixture();
    const edit = { path: 'a.txt', oldText: 'before', newText: 'after' };
    const requests = mock([{ name: 'edit_file', args: edit }, { name: 'read_file', args: { path: 'a.txt' } }, { name: 'edit_file', args: edit }, { name: 'write_file', args: { path: 'a.txt', content: 'final' } }]);
    const result = await runEmbeddedModelAgent(profile, emptyState().settings, f.workspace, 'read then edit');
    expect(fsText(f.path)).toBe('final');
    expect(outputs(requests)[0]).toContain('先调用 read_file');
    expect(outputs(requests)[2]).toContain('已局部编辑');
    expect(result.runState.workspaceRevision).toBe(2);
    expect(result.runState.toolLedger.filter(e => e.toolName === 'edit_file')).toHaveLength(2);
}, 20000);
const fsText = (path: string) => readFileSync(path, 'utf8');
it('credits read results only after a model has received them, not within a parallel read/write batch', async () => {
    const f = fixture();
    let turn = 0;
    const requests: any[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        requests.push(body);
        if (turn === 1) expect(fsText(f.path)).toBe('before');
        const actions = turn === 0 ? [call('read_file', {path:'a.txt'}), call('write_file', {path:'a.txt',content:'after'})] : turn === 1 ? [call('write_file', {path:'a.txt',content:'after'})] : [];
        turn++;
        return Response.json({choices:[{message:actions.length ? {tool_calls:actions} : {content:'done'}}]});
    });
    await runEmbeddedModelAgent(profile, emptyState().settings, f.workspace, 'parallel calls');
    expect(outputs(requests)[1]).toContain('完整读取');
    expect(outputs(requests)[2]).toContain('已写入');
    expect(fsText(f.path)).toBe('after');
}, 20000);
it('does not reuse a cached read or a failed edit after same-length/same-mtime external changes', async () => {
    const f = fixture('value A');
    utimesSync(f.path, 1000, 1000);
    const edit = { path: 'a.txt', oldText: 'value B', newText: 'fixed' };
    const requests = mock([{ name: 'read_file', args: { path: 'a.txt' } }, { name: 'edit_file', args: edit }, { name: 'read_file', args: { path: 'a.txt' } }, { name: 'edit_file', args: edit }], turn => { if (turn === 1) {
        writeFileSync(f.path, 'value B');
        utimesSync(f.path, 1000, 1000);
    } if (turn === 2)
        expect(fsText(f.path)).toBe('value B'); });
    const result = await runEmbeddedModelAgent(profile, emptyState().settings, f.workspace, 'external change');
    expect(fsText(f.path)).toBe('fixed');
    expect(outputs(requests)[1]).toContain('已发生变化');
    expect(outputs(requests)[2]).toBe('value B');
    expect(result.runState.toolLedger.filter(e => e.toolName === 'read_file').map(e => e.lastOutput)).toEqual(['value A', 'value B']);
}, 20000);
it('detects external drift before the repeated-read budget and always reads the fresh version', async () => {
    const f = fixture('before');
    const requests = mock([{ name: 'read_file', args: { path: 'a.txt' } }, { name: 'read_file', args: { path: 'a.txt' } }, { name: 'read_file', args: { path: 'a.txt' } }, { name: 'read_file', args: { path: 'a.txt' } }, { name: 'edit_file', args: { path: 'a.txt', oldText: 'external', newText: 'fixed' } }], turn => { if (turn === 3)
        writeFileSync(f.path, 'external'); });
    await runEmbeddedModelAgent(profile, emptyState().settings, f.workspace, 'fresh read');
    expect(outputs(requests)[3]).toBe('external');
    expect(fsText(f.path)).toBe('fixed');
}, 20000);
it('requires rereading after a command changes a file, without double-counting the same drift', async () => {
    const f = fixture();
    const edit = { path: 'a.txt', oldText: 'command result', newText: 'fixed' };
    const requests = mock([{ name: 'read_file', args: { path: 'a.txt' } }, { name: 'run_command', args: { command: 'update fixture' } }, { name: 'edit_file', args: edit }, { name: 'read_file', args: { path: 'a.txt' } }, { name: 'edit_file', args: edit }]);
    const result = await runEmbeddedModelAgent(profile, emptyState().settings, f.workspace, 'command change', undefined, undefined, [], { commandRunner: async () => { writeFileSync(f.path, 'command result'); return { code: 0, stdout: 'done', stderr: '' }; } });
    expect(outputs(requests)[2]).toContain('已发生变化');
    expect(fsText(f.path)).toBe('fixed');
    expect(result.runState.workspaceRevision).toBe(2);
}, 20000);
it('partial reads support local edits, merged coverage and full replacement only after all lines are visible', async () => {
    const f = fixture('one\ntwo\nthree\nfour');
    const requests = mock([{ name: 'read_file', args: { path: './a.txt', startLine: 1, endLine: 2 } }, { name: 'edit_file', args: { path: 'a.txt', oldText: 'three', newText: 'hidden' } }, { name: 'write_file', args: { path: 'a.txt', content: 'whole' } }, { name: 'edit_file', args: { path: 'a.txt', oldText: 'two', newText: 'second' } }, { name: 'read_file', args: { path: 'a.txt', startLine: 3, endLine: 4 } }, { name: 'write_file', args: { path: 'a.txt', content: 'whole' } }]);
    await runEmbeddedModelAgent(profile, emptyState().settings, f.workspace, 'ranges');
    const out = outputs(requests);
    expect(out[1]).toContain('未完整读取');
    expect(out[2]).toContain('完整读取');
    expect(out[3]).toContain('已局部编辑');
    expect(fsText(f.path)).toBe('whole');
}, 20000);
const longText = () => Array.from({ length: 420 }, (_, i) => `row_${String(i).padStart(4, '0')} 文🙂abcdef\n`).join('');
it('a Spill preview enables fully visible head edits but neither unseen edits nor whole-file overwrites', async () => {
    const text = longText(), f = fixture(text), store = createToolOutputSpill({ directory: join(f.root, 'spills'), workspace: f.workspace, projectId: 'p', runId: 'r', inlineChars: 300 });
    const requests = mock([{ name: 'read_file', args: { path: 'a.txt' } }, { name: 'write_file', args: { path: 'a.txt', content: 'whole' } }, { name: 'edit_file', args: { path: 'a.txt', oldText: 'row_0200', newText: 'hidden' } }, { name: 'edit_file', args: { path: 'a.txt', oldText: 'row_0000', newText: 'head_000' } }, { name: 'edit_file', args: { path: 'a.txt', oldText: 'head_000', newText: 'final000' } }]);
    await runEmbeddedModelAgent(profile, emptyState().settings, f.workspace, 'preview', undefined, undefined, [], { outputSpill: store });
    const out = outputs(requests);
    expect(out[0]).toContain('受控句柄');
    expect(out[1]).toContain('完整读取');
    expect(out[2]).toContain('未完整读取');
    expect(out[3]).toContain('已局部编辑');
    expect(fsText(f.path)).toBe(text.replace('row_0000', 'final000'));
}, 20000);
it('credits actual Spill pages to their source file and allows overwrite only after complete paging', async () => {
    const text = longText(), f = fixture(text), store = createToolOutputSpill({ directory: join(f.root, 'spills'), workspace: f.workspace, projectId: 'p', runId: 'r', inlineChars: 300 });
    let turn = 0, handle = '', restored = '', pages = 0;
    const requests: any[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        requests.push(body);
        let action;
        if (turn === 0)
            action = call('read_file', { path: 'a.txt' });
        else if (turn === 1) {
            handle = body.messages.at(-1).content.match(/spill_[a-f0-9]{32}/)[0];
            action = call('write_file', { path: 'a.txt', content: 'whole' });
        }
        else if (turn === 2) {
            expect(body.messages.at(-1).content).toContain('完整读取');
            action = call('read_tool_output', { handle, offset: 0, limit: 2000 });
        }
        else {
            const last = body.messages.at(-1);
            if (last.role === 'tool' && last.tool_call_id && last.content.startsWith('{')) {
                const page = JSON.parse(last.content);
                if (page.handle) {
                    expect(page.content).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u);
                    restored += page.content;
                    pages++;
                    action = page.nextOffset === null ? call('write_file', { path: 'a.txt', content: 'whole' }) : call('read_tool_output', { handle, offset: page.nextOffset, limit: 2000 });
                }
            }
        }
        turn++;
        return Response.json({ choices: [{ message: action ? { tool_calls: [action] } : { content: 'done' } }] });
    });
    await runEmbeddedModelAgent(profile, emptyState().settings, f.workspace, 'page then overwrite', undefined, undefined, [], { outputSpill: store });
    expect(restored).toBe(text);
    expect(pages).toBeGreaterThan(1);
    expect(fsText(f.path)).toBe('whole');
    console.info('3A_SPILL_METRICS', JSON.stringify({ sourceChars: text.length, pages, initialChars: outputs(requests)[0].length }));
}, 20000);
it('uses range rereads to complete coverage after an unavailable Spill fallback', async () => {
    const f = fixture(Array.from({ length: 90 }, (_, i) => String(i).padStart(3, '0') + 'x'.repeat(180) + '\n').join(''));
    const requests = mock([{ name: 'read_file', args: { path: 'a.txt' } }, { name: 'write_file', args: { path: 'a.txt', content: 'whole' } }, { name: 'read_file', args: { path: 'a.txt', startLine: 1, endLine: 30 } }, { name: 'read_file', args: { path: 'a.txt', startLine: 31, endLine: 60 } }, { name: 'read_file', args: { path: 'a.txt', startLine: 61, endLine: 90 } }, { name: 'write_file', args: { path: 'a.txt', content: 'whole' } }]);
    await runEmbeddedModelAgent(profile, emptyState().settings, f.workspace, 'range fallback');
    expect(outputs(requests)[0]).toContain('SPILL_NOT_CONFIGURED');
    expect(outputs(requests)[1]).toContain('完整读取');
    expect(fsText(f.path)).toBe('whole');
}, 20000);
it('never issues file receipts for unrelated handles, redacted source bodies or restored tool ledgers', async () => {
    const f = fixture('before'), store = createToolOutputSpill({ directory: join(f.root, 'spills'), workspace: f.workspace, projectId: 'p', runId: 'r', inlineChars: 300 });
    const handle = store.project('read_file', longText()).match(/spill_[a-f0-9]{32}/)![0];
    let requests = mock([{ name: 'read_tool_output', args: { handle } }, { name: 'write_file', args: { path: 'a.txt', content: 'changed' } }]);
    await runEmbeddedModelAgent(profile, emptyState().settings, f.workspace, 'unrelated handle', undefined, undefined, [], { outputSpill: store });
    expect(outputs(requests)[1]).toContain('先调用 read_file');
    expect(fsText(f.path)).toBe('before');
    vi.restoreAllMocks();
    const secret = 'configured-file-guard-secret';
    writeFileSync(f.path, 'public\n' + secret);
    const settings = emptyState().settings;
    settings.modelApiKey = secret;
    requests = mock([{ name: 'read_file', args: { path: 'a.txt' } }, { name: 'write_file', args: { path: 'a.txt', content: 'changed' } }]);
    await runEmbeddedModelAgent(profile, settings, f.workspace, 'redacted');
    expect(JSON.stringify(outputs(requests))).not.toContain(secret);
    expect(outputs(requests)[1]).toContain('完整读取');
    vi.restoreAllMocks();
    writeFileSync(f.path, 'before');
    mock([{ name: 'read_file', args: { path: 'a.txt' } }, { name: 'edit_file', args: { path: 'a.txt', oldText: 'before', newText: 'after' } }]);
    const initial = await runEmbeddedModelAgent(profile, emptyState().settings, f.workspace, 'first');
    vi.restoreAllMocks();
    requests = mock([{ name: 'edit_file', args: { path: 'a.txt', oldText: 'after', newText: 'resumed' } }, { name: 'read_file', args: { path: 'a.txt' } }, { name: 'edit_file', args: { path: 'a.txt', oldText: 'after', newText: 'resumed' } }]);
    await runEmbeddedModelAgent(profile, emptyState().settings, f.workspace, 'resume', undefined, undefined, [], { initialRunState: initial.runState });
    expect(outputs(requests)[0]).toContain('先调用 read_file');
    expect(fsText(f.path)).toBe('resumed');
}, 20000);
it('rejects stale Spill pages after an external edit without granting a new-version overwrite', async () => {
    const f = fixture(longText()), store = createToolOutputSpill({ directory: join(f.root, 'spills'), workspace: f.workspace, projectId: 'p', runId: 'r', inlineChars: 300 });
    let turn = 0, handle = '';
    const requests: any[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => { const body = JSON.parse(String(init?.body)); requests.push(body); let action; if (turn === 0)
        action = call('read_file', { path: 'a.txt' }); if (turn === 1) {
        handle = body.messages.at(-1).content.match(/spill_[a-f0-9]{32}/)[0];
        writeFileSync(f.path, 'external current');
        action = call('read_tool_output', { handle, limit: 16000 });
    } if (turn === 2)
        action = call('write_file', { path: 'a.txt', content: 'unsafe' }); turn++; return Response.json({ choices: [{ message: action ? { tool_calls: [action] } : { content: 'done' } }] }); });
    await runEmbeddedModelAgent(profile, emptyState().settings, f.workspace, 'stale page', undefined, undefined, [], { outputSpill: store });
    expect(outputs(requests)[2]).toContain('已发生变化');
    expect(fsText(f.path)).toBe('external current');
}, 20000);
async function host(handler: (body: {
    messages: ModelMessage[];
}) => object) { const errors: unknown[] = []; const server = createServer(async (req, res) => { try {
    const chunks: Buffer[] = [];
    for await (const chunk of req)
        chunks.push(Buffer.from(chunk));
    res.end(JSON.stringify({ choices: [{ message: handler(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }] }));
}
catch (e) {
    errors.push(e);
    res.statusCode = 500;
    res.end('{"error":{"message":"fixture assertion failed"}}');
} }); await new Promise<void>(r => server.listen(0, '127.0.0.1', r)); servers.push(server); return { errors, profile: { ...profile, endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` } }; }
it.each(['native', 'implementation'])('enables the same guarded file tools over the actual HTTP model entry: %s', async (entry) => {
    const f = fixture();
    let turn = 0;
    const wire = await host(body => { const actions = [call('edit_file', { path: 'a.txt', oldText: 'before', newText: 'after' }), call('read_file', { path: 'a.txt' }), call('edit_file', { path: 'a.txt', oldText: 'before', newText: 'after' }), call('write_file', { path: 'a.txt', content: 'final' })]; if (turn === 1)
        expect(body.messages.at(-1)!.content).toContain('先调用 read_file'); if (turn === 3)
        expect(body.messages.at(-1)!.content).toContain('已局部编辑'); const action = actions[turn++]; return action ? { tool_calls: [action] } : { content: 'done' }; });
    const state = emptyState(), createdAt = new Date().toISOString();
    state.settings.workspacePath = f.workspace;
    state.settings.defaultProviderId = 'embedded';
    state.settings.agentProfiles = [wire.profile];
    state.settings.agentRouting = { thinking: { providerId: 'embedded' }, execution: { providerId: 'embedded' }, review: { providerId: 'embedded' } };
    state.projects = [{ id: 'guard_project', name: 'guard', type: '工具', summary: 'guard', nativeWorkspace: true, workspacePath: f.workspace, materials: [], scope: [], missing: [], createdAt, runtimeConfig: { providerId: 'embedded', workspacePath: f.workspace, testCommand: '', buildCommand: '', lintCommand: '', typecheckCommand: '' }, analysis: { projectKind: 'other', projectType: '工具', summary: 'guard', coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, source: { providerId: 'fixture', providerName: 'fixture', createdAt } } } as Project];
    const store = new StateStore(join(f.root, 'state.json'));
    store.write(state);
    const service = new ProjectService(store);
    vi.spyOn(memory, 'extractProjectDecisions').mockResolvedValue({ operations: [] });
    if (entry === 'native') {
        const runs = new ConversationRuns(service);
        coordinators.push(runs);
        const run = runs.start('guard_project', { message: '受控编辑', clientRequestId: randomUUID() });
        await vi.waitFor(() => expect(conversationIsTerminal(runs.store.get(run.id)!.status)).toBe(true), { timeout: 15000 });
        expect(runs.store.get(run.id), JSON.stringify(runs.store.get(run.id)?.error)).toMatchObject({ status: 'completed' });
    }
    else {
        const task = { id: 'guard_task', title: '受控编辑', agent: 'embedded', status: 'running', detail: '', progress: 0, allowedPaths: ['a.txt'] } as AgentTask;
        const result = await executeWithProvider(state.projects[0], task, state.settings, new AbortController().signal);
        expect(result.runState?.status).toBe('completed');
    }
    expect(wire.errors).toEqual([]);
    expect(fsText(f.path)).toBe('final');
}, 20000);

it('requires a fresh read after resume without letting old file repetition counts block that read', async () => {
    const f = fixture();
    mock(Array.from({length:3},()=>({name:'read_file',args:{path:'a.txt'}})));
    const previous = await runEmbeddedModelAgent(profile, emptyState().settings, f.workspace, 'previous');
    vi.restoreAllMocks();
    const edit = {path:'a.txt',oldText:'before',newText:'after'};
    const requests = mock([{name:'edit_file',args:edit},{name:'read_file',args:{path:'a.txt'}},{name:'edit_file',args:edit}]);
    await runEmbeddedModelAgent(profile, emptyState().settings, f.workspace, 'resume', undefined, undefined, [], {initialRunState:previous.runState});
    expect(outputs(requests)[0]).toContain('先调用 read_file');
    expect(outputs(requests)[1]).toBe('before');
    expect(fsText(f.path)).toBe('after');
}, 20000);
