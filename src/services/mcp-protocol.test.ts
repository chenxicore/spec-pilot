// @vitest-environment node
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { McpServerConfig } from '../domain/project/types';
import { callMcpTool, testMcpServer } from './mcpClient';

const roots: string[] = [];
const servers: Server[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve())))); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function fixture(mode = 'success') {
  const root = mkdtempSync(join(tmpdir(), 'specpilot-mcp-protocol-')); roots.push(root);
  const trace = join(root, 'trace.jsonl');
  const script = join(root, 'server.cjs');
  writeFileSync(script, `
const fs = require('node:fs');
const readline = require('node:readline');
let initialized = false;
const mode = process.argv[2];
const reply = (id, result, error) => process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,...(error?{error:{message:error}}:{result})})+'\\n');
readline.createInterface({input:process.stdin}).on('line', line => {
  const message = JSON.parse(line);
  fs.appendFileSync(process.argv[3], JSON.stringify(message)+'\\n');
  if (message.method === 'initialize') return setTimeout(() => {
    reply(999, {tools:[]});
    reply(message.id, {protocolVersion:'2025-06-18',serverInfo:{name:'Strict MCP'}}, mode === 'fail-init' ? 'initialization failed' : undefined);
  }, 20);
  if (message.method === 'notifications/initialized') { initialized = true; return; }
  if (!initialized) return reply(message.id, {}, 'not initialized');
  if (message.method === 'tools/list') return reply(message.id, {tools:[{name:'lookup',inputSchema:{type:'object',properties:{key:{type:'string'}},required:['key'],additionalProperties:false}}]}, mode === 'fail-list' ? 'list failed' : undefined);
  if (message.method === 'tools/call') return reply(message.id, {isError:mode === 'tool-error',content:[{type:'text',text:message.params.arguments.key}]});
});
`);
  const config: McpServerConfig = { id: 'strict', label: 'Strict MCP', transport: 'stdio', enabled: true, command: process.execPath, args: [script, mode, trace] };
  return { config, messages: () => readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { method: string }) };
}

describe('MCP sequential protocol', () => {
  it('waits for initialization, notifies readiness and validates discovery before calling', async () => {
    const { config, messages } = fixture();
    expect(await callMcpTool(config, 'lookup', { key: '商品🌏' })).toMatchObject({ content: [{ text: '商品🌏' }] });
    expect(messages().map(message => message.method)).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
    const discovery = await testMcpServer(config);
    expect(discovery.tools[0].inputSchema).toMatchObject({ additionalProperties: false });
  });

  it.each([
    ['fail-init', 'lookup', { key: 'x' }, 'initialization failed', ['initialize']],
    ['fail-list', 'lookup', { key: 'x' }, 'list failed', ['initialize', 'notifications/initialized', 'tools/list']],
    ['success', 'missing', {}, '不存在', ['initialize', 'notifications/initialized', 'tools/list']],
    ['success', 'lookup', { key: 42 }, '字符串', ['initialize', 'notifications/initialized', 'tools/list']]
  ] as const)('stops before side effects for %s / %s', async (mode, tool, args, error, methods) => {
    const { config, messages } = fixture(mode);
    await expect(callMcpTool(config, tool, args)).rejects.toThrow(error);
    expect(messages().map(message => message.method)).toEqual(methods);
  });

  it('rejects protocol-successful tool errors instead of calling them successful evidence', async () => {
    const { config } = fixture('tool-error');
    await expect(callMcpTool(config, 'lookup', { key: 'failed operation' })).rejects.toThrow('工具执行失败');
  });

  it('accepts HTTP 202 for notifications, carries the session and matches the response ID', async () => {
    const methods: string[] = []; let initialized = false;
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', chunk => chunks.push(chunk));
      request.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')); methods.push(body.method);
        if (body.method === 'initialize') { response.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'session-1' }); response.end(JSON.stringify({ id: body.id, result: { protocolVersion: '2025-06-18' } })); return; }
        expect(request.headers['mcp-session-id']).toBe('session-1');
        expect(request.headers['mcp-protocol-version']).toBe('2025-06-18');
        if (body.method === 'notifications/initialized') { initialized = true; response.writeHead(202).end(); return; }
        expect(initialized).toBe(true);
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.end(`data: ${JSON.stringify({ method: 'notifications/progress' })}\n\ndata: ${JSON.stringify({ id: body.id, result: body.method === 'tools/list' ? { tools: [{ name: 'lookup' }] } : { content: [{ type: 'text', text: 'ok' }] } })}\n\n`);
      });
    });
    servers.push(server); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const config: McpServerConfig = { id: 'http', label: 'HTTP', enabled: true, transport: 'http', url: `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp` };
    expect(await callMcpTool(config, 'lookup', {})).toMatchObject({ content: [{ text: 'ok' }] });
    expect(methods).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
  });

  it('does not issue HTTP requests after pre-cancellation', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch'); const controller = new AbortController(); controller.abort();
    await expect(callMcpTool({ id: 'http', label: 'HTTP', enabled: true, transport: 'http', url: 'http://127.0.0.1:1/mcp' }, 'lookup', {}, controller.signal)).rejects.toThrow('取消');
    expect(fetch).not.toHaveBeenCalled();
  });
});
