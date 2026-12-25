// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentMcpApprovalQueue, agentMcpApprovals } from './agent-mcp-approval';
import { createAgentMcpExecutor } from './agent-mcp-tools';
import type { McpServerConfig } from '../domain/project/types';

afterEach(() => vi.useRealTimers());
const input = () => ({ projectId: 'a', taskId: 'task-1', serverId: 'server-1', toolName: 'lookup', arguments: { key: 'value' } });

describe('Agent MCP confirmations', () => {
  it('binds an immutable request to one project and consumes a confirmation once', async () => {
    const queue = new AgentMcpApprovalQueue(); const args = input();
    const pending = queue.request(args, { isCurrent: () => true });
    args.arguments.key = 'mutated';
    const [request] = queue.list('a'); expect(request.arguments).toEqual({ key: 'value' });
    request.arguments.key = 'mutated again';
    expect(queue.list('a')[0].arguments).toEqual({ key: 'value' });
    expect(queue.list('b')).toEqual([]);
    expect(queue.decide('b', request.id, true)).toBe(false);
    expect(queue.decide('a', request.id, true)).toBe(true);
    await pending;
    expect(queue.decide('a', request.id, true)).toBe(false);
    expect(queue.list('a')).toEqual([]);
  });

  it.each(['reject', 'cancel', 'expired', 'owner'] as const)('clears %s requests without granting approval', async mode => {
    vi.useFakeTimers(); const controller = new AbortController(); let current = true;
    const queue = new AgentMcpApprovalQueue();
    const pending = queue.request(input(), { isCurrent: () => current, signal: controller.signal, timeoutMs: 100 });
    const rejection = expect(pending).rejects.toThrow();
    const [request] = queue.list('a');
    if (mode === 'reject') queue.decide('a', request.id, false);
    if (mode === 'cancel') controller.abort();
    if (mode === 'expired') await vi.advanceTimersByTimeAsync(100);
    if (mode === 'owner') { current = false; expect(queue.decide('a', request.id, true)).toBe(false); }
    await rejection;
    expect(queue.list('a')).toEqual([]);
  });

  it('executes only after confirmation and rechecks configuration before dispatch', async () => {
    const servers: McpServerConfig[] = [{ id: 'server-1', label: 'Fixture', transport: 'stdio', enabled: true, command: 'fixture' }];
    const host = { mcpServers: () => structuredClone(servers), callMcpTool: vi.fn() };
    const execute = createAgentMcpExecutor(host, { projectId: 'a', taskId: 'task-1', isCurrent: () => true });
    const pending = execute('server-1', 'lookup', { key: 'value' });
    expect(host.callMcpTool).not.toHaveBeenCalled();
    const [request] = agentMcpApprovals(host).list('a');
    servers[0].command = 'changed';
    agentMcpApprovals(host).decide('a', request.id, true);
    await expect(pending).rejects.toThrow('配置已变更');
    expect(host.callMcpTool).not.toHaveBeenCalled();
    const next = execute('server-1', 'lookup', { key: 'value' });
    agentMcpApprovals(host).decide('a', agentMcpApprovals(host).list('a')[0].id, true);
    await next;
    expect(host.callMcpTool).toHaveBeenCalledExactlyOnceWith('server-1', 'lookup', { key: 'value' }, true, 'a', undefined);
  });
});
