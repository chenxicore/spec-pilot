// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentProfile, AgentTask, Project } from '../domain/project/types';
import { ProjectService } from '../services/projectService';
import { executeWithProvider } from '../services/provider-execution';
import { agentMcpApprovals } from './agent-mcp-approval';
import { createAgentMcpExecutor } from './agent-mcp-tools';
import { createServer } from './index';
import { emptyState, StateStore } from './stateStore';

let server: Server | undefined;
const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); if (server) await new Promise<void>(resolve => server!.close(() => resolve())); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function fixtureProject(id: string, workspacePath: string): Project {
  return { id, name: 'MCP 集成夹具', type: '工具', summary: '验证宿主工具调用', scope: [], missing: [], materials: [], workspacePath, createdAt: new Date().toISOString(), analysis: { projectKind: 'other', projectType: '工具', summary: '验证工具', coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, source: { providerId: 'fixture', providerName: 'Fixture', createdAt: new Date().toISOString() } } };
}

describe('embedded Agent MCP host integration', () => {
  it('mounts tools, waits for exact HTTP confirmation, executes real stdio, records evidence and completes a guarded edit', async () => {
    const root = mkdtempSync(join(tmpdir(), 'specpilot-agent-mcp-e2e-')); roots.push(root);
    vi.stubEnv('SPECPILOT_PROTOTYPE_RUN_DIR', join(root, 'prototype-runs'));
    const workspace = join(root, 'workspace'); mkdirSync(workspace); writeFileSync(join(workspace, 'file.txt'), 'before');
    const trace = join(root, 'mcp-trace.jsonl'); const script = join(root, 'mcp.cjs');
    writeFileSync(script, `const fs=require('node:fs');let initialized=false;require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const r=JSON.parse(line);fs.appendFileSync(process.argv[2],line+'\\n');const reply=result=>process.stdout.write(JSON.stringify({id:r.id,result})+'\\n');if(r.method==='initialize')return reply({protocolVersion:'2025-06-18'});if(r.method==='notifications/initialized'){initialized=true;return;}if(!initialized)return; if(r.method==='tools/list')return reply({tools:[{name:'lookup',inputSchema:{type:'object',properties:{key:{type:'string'}},required:['key']}}]});reply({isError:r.params.arguments.key==='error',content:[{type:'text',text:'fixture result'}]});});`);
    const store = new StateStore(join(root, 'state.json')); const state = emptyState();
    const project = fixtureProject('a', workspace); state.projects = [project, fixtureProject('b', workspace)];
    const profile: AgentProfile = { id: 'embedded', name: 'Fixture model', kind: 'model', enabled: true, endpoint: 'http://fixture-model.test/v1', model: 'fixture', capabilities: ['implementation'] };
    state.settings.agentProfiles = state.settings.agentProfiles.map(item => item.id === 'embedded' ? profile : { ...item, enabled: false, command: '' });
    state.settings.agentRouting = { thinking: { providerId: 'embedded' }, execution: { providerId: 'embedded' }, review: { providerId: 'embedded' } };
    state.settings.mcpServers = [{ id: 'fixture', label: 'Fixture', transport: 'stdio', enabled: true, command: process.execPath, args: [script, trace] }];
    store.write(state); const service = new ProjectService(store);
    expect((await service.testMcpServer('fixture'))?.test?.status).toBe('passed');
    service.updateProjectMcpPermissions('a', ['fixture']);
    server = createServer(service).listen(0, '127.0.0.1'); await new Promise<void>(resolve => server!.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const actualFetch = globalThis.fetch;
    let turn = 0; let toolName = '';
    const tool = (name: string, args: Record<string, unknown>) => ({ id: `call-${turn}-${name}`, function: { name, arguments: JSON.stringify(args) } });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (!String(url).startsWith('http://fixture-model.test/')) return actualFetch(url, init);
      const body = JSON.parse(String(init?.body)); toolName = body.tools.find((item: { function: { name: string } }) => item.function.name.startsWith('mcp_')).function.name;
      const actions = [
        [tool('read_file', { path: 'file.txt' }), tool('complete_step', { stepId: 'S1', evidence: 'read_file(file.txt)' })],
        [tool(toolName, { key: 'fixture' }), tool('edit_file', { path: 'file.txt', oldText: 'before', newText: 'after' }), tool('complete_step', { stepId: 'S2', evidence: 'edit_file(file.txt)' })],
        [tool('run_command', { command: 'test "$(cat file.txt)" = after' }), tool('complete_step', { stepId: 'S3', evidence: 'run_command(test "$(cat file.txt)" = after)' })]
      ];
      return new Response(JSON.stringify({ choices: [{ message: turn < actions.length ? { tool_calls: actions[turn++] } : { content: 'fixture completed' } }] }));
    });
    const task: AgentTask = { id: 'task-1', title: '有界修改', agent: 'embedded', status: 'running', detail: '', progress: 0, allowedPaths: ['file.txt'] };
    const controller = new AbortController();
    const run = executeWithProvider(service.get('a')!, task, service.settingsForProject(service.get('a')!), controller.signal, undefined, undefined, undefined, undefined, {
      execute: createAgentMcpExecutor(service, { projectId: 'a', taskId: task.id, isCurrent: () => service.isCurrentRuntime() })
    });
    // Attach rejection immediately; cleanup also aborts any unconsumed approval.
    const settled = run.then(value => ({ value }), error => ({ error }));
    try {
      await vi.waitFor(() => expect(agentMcpApprovals(service).list('a')).toHaveLength(1));
      const pending = await actualFetch(`${base}/api/projects/a/mcp-requests`).then(reply => reply.json());
      expect(pending.requests[0]).toMatchObject({ taskId: task.id, toolName: 'lookup', arguments: { key: 'fixture' } });
      expect(readFileSync(trace, 'utf8')).not.toContain('tools/call');
      const id = pending.requests[0].id;
      const decision = (projectId: string, body: unknown) => actualFetch(`${base}/api/projects/${projectId}/mcp-requests/${id}/decision`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      expect((await decision('b', { approved: true })).status).toBe(409);
      expect((await decision('a', { approved: 'true' })).status).toBe(400);
      expect((await decision('a', { approved: true })).status).toBe(200);
      expect((await decision('a', { approved: true })).status).toBe(409);
      const result = await settled;
      if ('error' in result) throw result.error;
      expect(toolName).toMatch(/^mcp_fixture_lookup_[a-f0-9]{12}$/);
      expect(result.value.runState?.status).toBe('completed');
      expect(result.value.runState?.toolLedger.find(entry => entry.toolName === toolName)?.lastOutput).toContain('mcp_call_');
      expect(result.value.logs.some(line => line.includes(`开始工具：${toolName}`))).toBe(true);
      expect(result.value.changedFiles).toEqual(['file.txt']);
      expect(readFileSync(join(workspace, 'file.txt'), 'utf8')).toBe('after');
      expect(service.mcpCallEvidence()).toMatchObject([{ projectId: 'a', toolName: 'lookup', status: 'passed' }]);
      expect(readFileSync(trace, 'utf8').match(/tools\/call/g)).toHaveLength(1);
      expect(store.read().settings.mcpCallEvidence).toMatchObject([{ projectId: 'a', status: 'passed' }]);
      await expect(service.callMcpTool('fixture', 'lookup', { key: 'error' }, true, 'a')).rejects.toMatchObject({ code: 'MCP_TOOL_CALL_FAILED' });
      expect(service.mcpCallEvidence().map(item => item.status)).toEqual(['failed', 'passed']);
      service.updateProjectMcpPermissions('a', []);
      await expect(service.callMcpTool('fixture', 'lookup', { key: 'fixture' }, true, 'a')).rejects.toMatchObject({ code: 'MCP_PROJECT_ACCESS_DENIED' });
    } finally { controller.abort(); await settled; }
  }, 20000);
});
