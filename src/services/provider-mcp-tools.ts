import { createHash } from 'node:crypto';
import type { AppSettings, McpCallEvidence } from '../domain/project/types';
import { mcpConfigFingerprint, validateMcpToolArguments } from './mcpClient';
import type { ModelTool } from './provider-model-client';
import { throwIfCancelled } from './provider-runtime-error';

export type EmbeddedMcpContext = {
  allowedServerIds?: string[];
  execute: (serverId: string, toolName: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<{ result: Record<string, unknown>; evidence: McpCallEvidence }>;
};

/** ASCII callable names stay below 64 characters; identity uses the full original pair. */
function mcpFunctionName(serverId: string, toolName: string) {
  const slug = (value: string) => value.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  const server = slug(serverId).slice(0, 12) || 'server';
  const tool = slug(toolName).slice(0, 30) || 'tool';
  const suffix = createHash('sha256').update(JSON.stringify([serverId, toolName])).digest('hex').slice(0, 12);
  return `mcp_${server}_${tool}_${suffix}`;
}

export function embeddedMcpTools(settings: AppSettings, context: EmbeddedMcpContext | undefined, signal?: AbortSignal): ModelTool[] {
  if (!context) return [];
  return (settings.mcpServers || []).filter(server => server.enabled && server.test?.status === 'passed' && server.test.configFingerprint === mcpConfigFingerprint(server) && (!context.allowedServerIds || context.allowedServerIds.includes(server.id))).flatMap(server => (server.test?.tools || []).map(tool => {
    const fingerprint = mcpConfigFingerprint(server);
    const name = mcpFunctionName(server.id, tool.name);
    return {
      definition: { type: 'function' as const, function: {
        name,
        description: `${server.label} / ${tool.name}：${tool.description || 'MCP 工具'}。调用会等待用户确认本次参数；返回真实调用证据。`,
        parameters: { ...(tool.inputSchema || {}), type: 'object' }
      } },
      execute: async (args: Record<string, unknown>) => {
        throwIfCancelled(signal);
        if (!server.enabled || server.test?.status !== 'passed' || mcpConfigFingerprint(server) !== fingerprint || server.test.configFingerprint !== fingerprint) throw new Error('MCP 配置已变更，请重新测试连接');
        validateMcpToolArguments(tool, args);
        const called = await context.execute(server.id, tool.name, args, signal);
        throwIfCancelled(signal);
        if (called.evidence.status !== 'passed' || called.evidence.serverId !== server.id || called.evidence.toolName !== tool.name || called.result.isError === true) throw new Error('MCP 调用没有成功证据');
        // The embedded loop applies shared filtering, Spill and inline bounds.
        return JSON.stringify({ result: called.result, evidenceId: called.evidence.id });
      }
    };
  }));
}
