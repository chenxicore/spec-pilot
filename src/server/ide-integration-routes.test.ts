// @vitest-environment node
import express from 'express';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Deliverable, Project } from '../domain/project/types';
import { createLocalRequestBoundary } from './local-request-boundary';
import { registerIdeIntegrationRoutes } from './ide-integration-routes';

const servers: Server[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve())))); });
async function fixture() {
  const deliverables: Deliverable[] = [
    { id: 'prd', title: 'Requirements', status: 'approved', version: 2, lines: ['Approved requirement'] },
    { id: 'technical', title: 'Draft plan', status: 'draft', version: 3, lines: ['PRIVATE DRAFT'] },
    { id: 'prototype', title: 'Prototype', status: 'approved', version: 4, lines: [], artifact: { kind: 'html', entryPath: 'index.html', generatedAt: new Date().toISOString(), files: [{ path: 'index.html', mimeType: 'text/html', content: '<h1>Fixture</h1>' }] } }
  ];
  const service = {
    get: vi.fn((id: string): Project | undefined => id === 'project_one' ? { id, name: 'Fixture', summary: 'Summary', scope: ['Scope'], missing: [], type: 'tool', materials: [], createdAt: new Date().toISOString(), analysis: { projectKind: 'web-app', projectType: 'tool', summary: 'Summary', users: [], coreLoop: [], scope: ['Scope'], missing: [], questions: [], confidence: 1, source: { providerId: 'fixture', providerName: 'Fixture', createdAt: new Date().toISOString() } }, runtimeConfig: { providerId: '', workspacePath: '/private/path', testCommand: '', buildCommand: '', lintCommand: '', typecheckCommand: '' } } : undefined),
    getDeliverables: vi.fn(() => deliverables),
    agentStatusView: vi.fn(() => undefined)
  };
  const app = express(); app.use(createLocalRequestBoundary()); app.use(express.json());
  registerIdeIntegrationRoutes(app, service);
  const server = app.listen(0, '127.0.0.1'); servers.push(server);
  await new Promise<void>(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, deliverables, service };
}
async function mcp(url: string, messages: unknown[], projectId = 'project_one') {
  const child = spawn(process.execPath, [resolve('src/server/specpilot-mcp.mjs'), '--bridge-url', url, '--project-id', projectId], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
  const timer = setTimeout(() => child.kill('SIGKILL'), 4000);
  child.stdin.on('error', () => {});
  child.stdin.end(messages.map(message => JSON.stringify(message)).join('\n') + '\n');
  const code = await new Promise<number | null>((resolve, reject) => { child.once('close', resolve); child.once('error', reject); });
  clearTimeout(timer);
  return { code, stderr, responses: stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) };
}
const handshake = [
  { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } } },
  { jsonrpc: '2.0', method: 'notifications/initialized' }
];

describe('external IDE project-scoped MCP', () => {
  it('generates absolute executable/script paths and excludes user settings/drafts from the snapshot', async () => {
    const { url } = await fixture();
    const config = await (await fetch(`${url}/api/integrations/mcp/install-info`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId: 'project_one' }) })).json();
    expect(config.config.mcpServers.specpilot.command).toBe(process.execPath);
    expect(config.config.mcpServers.specpilot.args).toEqual([resolve('src/server/specpilot-mcp.mjs'), '--bridge-url', url, '--project-id', 'project_one']);
    const result = await mcp(url, [...handshake, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_project_context', arguments: {} } }]);
    expect(result.code).toBe(0); expect(result.stderr).toBe('');
    expect(result.responses[1].result.tools.map((tool: { name: string }) => tool.name)).toEqual(['get_project_context', 'get_prototype_file']);
    const text = result.responses[2].result.content[0].text;
    expect(text).toContain('Approved requirement'); expect(text).not.toContain('PRIVATE DRAFT'); expect(text).not.toContain('/private/path');
  });
  it('binds prototype reads to approval and the exact version', async () => {
    const { url, deliverables } = await fixture();
    const call = (version: number, path = 'index.html') => mcp(url, [...handshake, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_prototype_file', arguments: { version, path } } }]);
    const success = await call(4);
    expect(success.responses[1].result.content[0].text).toContain('<h1>Fixture</h1>');
    expect((await call(3)).responses[1].result.isError).toBe(true);
    expect((await call(4, '../secrets')).responses[1].result.isError).toBe(true);
    deliverables[2].status = 'draft';
    expect((await call(4)).responses[1].result.isError).toBe(true);
  });
  it('rejects cross-project parameters, execution tools and calls before initialization', async () => {
    const { url } = await fixture();
    const result = await mcp(url, [
      { jsonrpc: '2.0', id: 0, method: 'tools/list' }, ...handshake,
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_project_context', arguments: { projectId: 'project_two' } } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'execute', arguments: { command: 'touch file' } } }
    ]);
    expect(result.responses[0].error.code).toBe(-32000);
    expect(result.responses[2].error.code).toBe(-32602); expect(result.responses[3].error.code).toBe(-32602);
  });
  it('blocks foreign origins, absent projects, oversized files and non-loopback endpoints', async () => {
    const { url, deliverables } = await fixture();
    expect((await fetch(`${url}/api/integrations/projects/project_one/context`, { headers: { Origin: 'https://foreign.example' } })).status).toBe(403);
    expect((await fetch(`${url}/api/integrations/mcp/install-info`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId: 'project_missing' }) })).status).toBe(404);
    deliverables[2].artifact!.files[0].content = 'x'.repeat(1024 * 1024 + 1);
    expect((await fetch(`${url}/api/integrations/projects/project_one/prototype-file?path=index.html&version=4`)).status).toBe(413);
    expect((await mcp('https://example.com', handshake)).code).not.toBe(0);
  });
});
