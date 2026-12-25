import { createHash, randomUUID } from "node:crypto";
import type { McpCallEvidence } from "../domain/project/types";
import { type PersistedState } from "../server/stateStore";
import { callMcpTool as executeMcpTool, mcpConfigFingerprint, testMcpServer, validateMcpServerConfig, validateMcpToolArguments } from "./mcpClient";
import type { ProjectOperations } from './project-service-ports';
import { ProjectServiceError } from "./projectServiceHelpers";
import { MASKED_SECRET, maskMcpServer, maskMcpServers, mergeSecretMap } from "./mcp-secrets";

export { MASKED_SECRET, maskMcpServer, maskMcpServers, mergeSecretMap } from "./mcp-secrets";
export type ProjectMcpServiceState = Pick<PersistedState, "settings">;
export type ProjectMcpServicePorts = Pick<ProjectOperations, "get" | "persist" | "persistGlobals" | "isCurrentRuntime">;

export class ProjectMcpService {
  constructor(private readonly state: ProjectMcpServiceState, private readonly ports: ProjectMcpServicePorts) {}

  mcpServers() { return structuredClone(maskMcpServers(this.state.settings.mcpServers || [])); }

  projectMcpPermissions(projectId: string) {
    const project = this.ports.get(projectId);
    return project ? { projectId, serverIds: project.mcpAllowedServerIds ? [...project.mcpAllowedServerIds] : null } : undefined;
  }

  updateProjectMcpPermissions(projectId: string, serverIds: string[] | null) {
    const project = this.ports.get(projectId);
    if (!project) return undefined;
    const configuredIds = new Set((this.state.settings.mcpServers || []).map((server) => server.id));
    project.mcpAllowedServerIds = serverIds === null ? undefined : [...new Set(serverIds)].filter((id) => configuredIds.has(id));
    project.updatedAt = new Date().toISOString();
    this.ports.persist(projectId);
    return this.projectMcpPermissions(projectId);
  }

  updateMcpServers(servers: import("../domain/project/types").McpServerConfig[]) {
    const current = new Map((this.state.settings.mcpServers || []).map((server) => [server.id, server]));
    this.state.settings.mcpServers = structuredClone(servers).map((server) => {
      const previous = current.get(server.id);
      const merged = {
        ...server,
        ...(previous ? {
          env: mergeSecretMap(previous.env, server.env),
          headers: mergeSecretMap(previous.headers, server.headers)
        } : {})
      };
      validateMcpServerConfig(merged);
      return previous?.test?.configFingerprint === mcpConfigFingerprint(merged) ? { ...merged, test: previous.test } : merged;
    });
    this.ports.persistGlobals(); return this.mcpServers();
  }

  async testMcpServer(id: string) {
    const server = this.state.settings.mcpServers?.find((item) => item.id === id);
    if (!server) return undefined;
    const fingerprint = mcpConfigFingerprint(server);
    try {
      const result = await testMcpServer(server);
      server.test = { status: "passed", testedAt: new Date().toISOString(), configFingerprint: fingerprint, ...result };
    } catch (error) {
      server.test = { status: "failed", testedAt: new Date().toISOString(), configFingerprint: fingerprint, error: error instanceof Error ? error.message : String(error) };
    }
    this.ports.persistGlobals();
    return structuredClone(maskMcpServer(server));
  }

  mcpCallEvidence() { return structuredClone(this.state.settings.mcpCallEvidence || []); }

  async callMcpTool(id: string, toolName: string, args: Record<string, unknown>, confirmed: boolean, projectId?: string, signal?: AbortSignal) {
    if (!this.ports.isCurrentRuntime()) throw new ProjectServiceError("AGENT_OWNER_CHANGED", "执行状态已由新 Bridge 接替");
    if (signal?.aborted) throw new ProjectServiceError("MCP_TOOL_CALL_CANCELLED", "MCP 调用已取消");
    if (!confirmed) throw new ProjectServiceError("MCP_CONFIRMATION_REQUIRED", "调用 MCP 工具前必须由用户明确确认");
    const server = this.state.settings.mcpServers?.find((item) => item.id === id);
    if (!server) throw new ProjectServiceError("MCP_SERVER_NOT_FOUND", "MCP 服务不存在");
    if (!server.enabled) throw new ProjectServiceError("MCP_SERVER_DISABLED", "MCP 服务未启用");
    if (server.test?.status !== "passed" || server.test.configFingerprint !== mcpConfigFingerprint(server)) throw new ProjectServiceError("MCP_TEST_REQUIRED", "请先对当前 MCP 配置测试连接");
    const discoveredTool = (server.test.tools || []).find((tool) => tool.name === toolName);
    if (!discoveredTool) throw new ProjectServiceError("MCP_TOOL_NOT_DISCOVERED", `工具未在最近一次发现结果中出现：${toolName}`);
    if (projectId) {
      const project = this.ports.get(projectId);
      if (!project) throw new ProjectServiceError("PROJECT_NOT_FOUND", "项目不存在");
      if (project.mcpAllowedServerIds && !project.mcpAllowedServerIds.includes(id)) throw new ProjectServiceError("MCP_PROJECT_ACCESS_DENIED", "当前项目未允许使用此 MCP 服务");
    }
    try { validateMcpToolArguments(discoveredTool, args); } catch (error) { throw new ProjectServiceError("MCP_INVALID_ARGUMENTS", error instanceof Error ? error.message : "MCP 参数不符合工具 schema"); }
    const startedAt = new Date().toISOString();
    const evidence: McpCallEvidence = { id: `mcp_call_${randomUUID()}`, ...(projectId ? { projectId } : {}), serverId: id, toolName, argumentsHash: createHash("sha256").update(JSON.stringify(args)).digest("hex").slice(0, 16), status: "failed", startedAt, finishedAt: startedAt };
    try {
      const result = await executeMcpTool(server, toolName, args, signal);
      if (!this.ports.isCurrentRuntime()) throw new ProjectServiceError("AGENT_OWNER_CHANGED", "执行状态已由新 Bridge 接替");
      if (signal?.aborted) throw new ProjectServiceError("MCP_TOOL_CALL_CANCELLED", "MCP 调用已取消");
      evidence.status = "passed";
      evidence.finishedAt = new Date().toISOString();
      evidence.resultSummary = JSON.stringify(result).slice(0, 2000);
      this.state.settings.mcpCallEvidence = [evidence, ...(this.state.settings.mcpCallEvidence || [])].slice(0, 100);
      this.ports.persist(projectId, true);
      return { result, evidence: structuredClone(evidence) };
    } catch (error) {
      if (!this.ports.isCurrentRuntime()) throw new ProjectServiceError("AGENT_OWNER_CHANGED", "执行状态已由新 Bridge 接替");
      evidence.finishedAt = new Date().toISOString();
      evidence.error = signal?.aborted ? "MCP 调用已取消" : error instanceof Error ? error.message : String(error);
      this.state.settings.mcpCallEvidence = [evidence, ...(this.state.settings.mcpCallEvidence || [])].slice(0, 100);
      this.ports.persist(projectId, true);
      throw new ProjectServiceError(signal?.aborted ? "MCP_TOOL_CALL_CANCELLED" : "MCP_TOOL_CALL_FAILED", evidence.error);
    }
  }
}
