import type { ProjectService } from '../services/projectService';
import type { EmbeddedMcpContext } from '../services/provider-mcp-tools';
import { mcpConfigFingerprint } from '../services/mcpClient';
import { ProviderRuntimeError, throwIfCancelled } from '../services/provider-runtime-error';
import { agentMcpApprovals } from './agent-mcp-approval';

type McpHost = Pick<ProjectService, 'mcpServers' | 'callMcpTool'>;

export function createAgentMcpExecutor(host: McpHost, context: { projectId: string; taskId: string; isCurrent: () => boolean; log?: (message: string) => void }): EmbeddedMcpContext['execute'] {
  const assertCurrent = () => { if (!context.isCurrent()) throw new ProviderRuntimeError('AGENT_OWNER_CHANGED', 'MCP 请求所属任务已结束'); };
  return async (serverId, toolName, args, signal) => {
    throwIfCancelled(signal);
    assertCurrent();
    const server = host.mcpServers().find(server => server.id === serverId);
    if (!server) throw new Error('MCP 服务已移除');
    const fingerprint = mcpConfigFingerprint(server);
    context.log?.(`等待确认 MCP 工具：${toolName}；请在项目对话中核对参数（2分钟内）`);
    await agentMcpApprovals(host).request({ projectId: context.projectId, taskId: context.taskId, serverId, toolName, arguments: args }, { signal, isCurrent: context.isCurrent });
    throwIfCancelled(signal);
    assertCurrent();
    const current = host.mcpServers().find(server => server.id === serverId);
    if (!current || mcpConfigFingerprint(current) !== fingerprint) throw new Error('MCP 配置已变更，请重新发起调用确认');
    return host.callMcpTool(serverId, toolName, args, true, context.projectId, signal);
  };
}
