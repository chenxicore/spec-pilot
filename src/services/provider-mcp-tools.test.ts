// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { McpServerConfig } from '../domain/project/types';
import { emptyState } from '../server/stateStore';
import { mcpConfigFingerprint } from './mcpClient';
import { embeddedMcpTools } from './provider-mcp-tools';

function verified(id: string, toolName = 'lookup'): McpServerConfig {
  const server: McpServerConfig = { id, label: id, transport: 'stdio', enabled: true, command: 'fixture' };
  server.test = { status: 'passed', configFingerprint: mcpConfigFingerprint(server), tools: [{ name: toolName, inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] } }] };
  return server;
}

describe('embedded MCP tools', () => {
  it.each([
    ['filesystem', 'read_file', 'mcp_filesystem_read_file_'],
    ['api/tools', 'search.records v2', 'mcp_api_tools_search_records_v2_'],
    ['s'.repeat(100), 'read_' + 'x'.repeat(100), `mcp_${'s'.repeat(12)}_${('read_' + 'x'.repeat(100)).slice(0, 30)}_`],
    ['服务', '查询记录', 'mcp_server_tool_'],
    ['///', '!!!', 'mcp_server_tool_']
  ])('keeps callable names readable and bounded for %s / %s', (id, original, prefix) => {
    const [tool] = embeddedMcpTools({ ...emptyState().settings, mcpServers: [verified(id, original)] }, { execute: vi.fn() });
    const name = tool.definition.function.name;
    expect(name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    expect(name).toMatch(new RegExp(`^${prefix}[a-f0-9]{12}$`));
    expect(tool.definition.function.description).toContain(`${id} / ${original}`);
  });

  it('distinguishes same-name, sanitized and truncated collisions using the original identity', () => {
    const cases = [
      ['first', 'read_file'], ['second', 'read_file'],
      ['api', 'read.file'], ['api', 'read/file'],
      ['s'.repeat(12) + 'a', 'lookup'], ['s'.repeat(12) + 'b', 'lookup'],
      ['api', 'x'.repeat(30) + 'a'], ['api', 'x'.repeat(30) + 'b']
    ];
    const names = cases.map(([id, toolName]) => embeddedMcpTools({ ...emptyState().settings, mcpServers: [verified(id, toolName)] }, { execute: vi.fn() })[0].definition.function.name);
    expect(new Set(names).size).toBe(cases.length);
  });

  it('keeps aliases stable across metadata changes, mounting order and repeated discovery', () => {
    const first = verified('filesystem', 'read_file'); const other = verified('other', 'lookup');
    const mount = (servers: McpServerConfig[]) => embeddedMcpTools({ ...emptyState().settings, mcpServers: servers }, { execute: vi.fn() }).map(tool => tool.definition.function.name);
    const [name] = mount([first]);
    const renamed = { ...first, label: '新显示名称' };
    renamed.test = { ...renamed.test!, configFingerprint: mcpConfigFingerprint(renamed), testedAt: new Date().toISOString() };
    expect(mount([other, renamed])[1]).toBe(name);
    expect(mount([structuredClone(first)])[0]).toBe(name);
  });

  it('dispatches with original identities, never the sanitized aliases', async () => {
    const execute = vi.fn().mockResolvedValue({ result: { content: [] }, evidence: { id: 'evidence-1', status: 'passed', serverId: 'api/tools', toolName: 'search.records v2' } });
    const [tool] = embeddedMcpTools({ ...emptyState().settings, mcpServers: [verified('api/tools', 'search.records v2')] }, { execute });
    const output = await tool.execute({ key: 'value' });
    expect(execute).toHaveBeenCalledExactlyOnceWith('api/tools', 'search.records v2', { key: 'value' }, undefined);
    expect(JSON.parse(output).evidenceId).toBe('evidence-1');
  });

  it('mounts distinct callable schemas only with a host executor and verified project permission', () => {
    const allowed = verified('allowed'); const other = verified('other');
    const disabled = { ...verified('disabled'), enabled: false }; const stale = { ...verified('stale'), command: 'changed' };
    const settings = { ...emptyState().settings, mcpServers: [allowed, other, disabled, stale] };
    const execute = vi.fn();
    expect(embeddedMcpTools(settings, undefined)).toEqual([]);
    expect(embeddedMcpTools(settings, { allowedServerIds: [], execute })).toEqual([]);
    const tools = embeddedMcpTools(settings, { allowedServerIds: ['allowed'], execute });
    expect(tools).toHaveLength(1);
    expect(tools[0].definition.function.parameters).toMatchObject({ required: ['key'], properties: { key: { type: 'string' } } });
    const both = embeddedMcpTools(settings, { execute });
    expect(both).toHaveLength(2);
    expect(new Set(both.map(tool => tool.definition.function.name)).size).toBe(2);
    expect(JSON.stringify(both.map(tool => tool.definition))).not.toContain('command');
  });

  it('validates arguments before asking the host and rejects absent successful evidence', async () => {
    const server = verified('allowed'); const execute = vi.fn().mockResolvedValue({ result: {}, evidence: { status: 'failed' } });
    const [tool] = embeddedMcpTools({ ...emptyState().settings, mcpServers: [server] }, { execute });
    await expect(tool.execute({})).rejects.toThrow('必填参数');
    expect(execute).not.toHaveBeenCalled();
    await expect(tool.execute({ key: 'x' })).rejects.toThrow('成功证据');
    server.command = 'changed';
    await expect(tool.execute({ key: 'x' })).rejects.toThrow('配置已变更');
    expect(execute).toHaveBeenCalledTimes(1);
  });
});
