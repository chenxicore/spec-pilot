import { type AgentProfile, type AppSettings, type Project, type ProjectRuntimeConfig } from "../domain/project/types";
import { publishAgentState } from "../server/agentEventBus";
import { type PersistedState } from "../server/stateStore";
import { inspectWorkspaceHealth } from "../server/workspaceCheckpoint";
import { prepareWorkspaceArchive, listWorkspaceFiles, readWorkspaceFile } from "../server/workspaceFiles";
import { providerCallSecrets } from "./provider-call-records";
import { inspectWorkspacePreview, readWorkspacePreviewFile } from "../server/workspacePreview";
import type { ProjectOperations } from './project-service-ports';
import { ProjectServiceError, nowTime, projectWorkspacePath, projectWorkspaceRoot, sameProjectRuntime } from "./projectServiceHelpers";
import { testProviderConnection } from './provider-connection';
import { getRuntimeReadiness } from './provider-readiness';
import { cloneWorkflowSkill, deleteWorkflowSkill, getWorkflowSkill, listWorkflowSkills, saveWorkflowSkill } from "./workflowRegistry";
import { maskMcpServers, mergeSecretMap } from "./mcp-secrets";
import { mcpConfigFingerprint, validateMcpServerConfig } from "./mcpClient";

export type ProjectRuntimeServiceState = Pick<PersistedState, "settings" | "agents">;
export type ProjectRuntimeServicePorts = Pick<ProjectOperations, "get" | "persist" | "persistGlobals">;

export class ProjectRuntimeService {
  constructor(private readonly state: ProjectRuntimeServiceState, private readonly ports: ProjectRuntimeServicePorts) {}

  async readiness() { return getRuntimeReadiness(this.state.settings); }

  async projectReadiness(projectId: string) { const project = this.ports.get(projectId); if (!project) return undefined; const settings = this.settingsForProject(project); return { ...await getRuntimeReadiness(settings), workspace: inspectWorkspaceHealth(settings.workspacePath) }; }

  workspacePreview(projectId: string) { const project = this.ports.get(projectId); return project ? inspectWorkspacePreview(this.settingsForProject(project).workspacePath) : undefined; }

  workspacePreviewFile(projectId: string, filePath: string) { const project = this.ports.get(projectId); return project ? readWorkspacePreviewFile(this.settingsForProject(project).workspacePath, filePath) : undefined; }

  workspaceFiles(projectId: string) { const project = this.ports.get(projectId); return project ? listWorkspaceFiles(this.settingsForProject(project).workspacePath) : undefined; }

  workspaceArchiveFiles(projectId: string) {
    const project = this.ports.get(projectId);
    if (!project) return;
    const settings = this.settingsForProject(project);
    return prepareWorkspaceArchive(settings.workspacePath, providerCallSecrets(settings));
  }

  workspaceFile(projectId: string, filePath: string) { const project = this.ports.get(projectId); return project ? readWorkspaceFile(this.settingsForProject(project).workspacePath, filePath) : undefined; }

  async testProvider(providerId: AgentProfile["id"]) { return testProviderConnection(this.state.settings, providerId); }

  settings() {
    return {
      ...this.state.settings,
      modelApiKey: this.state.settings.modelApiKey ? "••••••••" : "",
      agentProfiles: this.state.settings.agentProfiles.map((profile) => ({ ...profile, apiKey: profile.apiKey ? "••••••••" : "" })),
      mcpServers: maskMcpServers(this.state.settings.mcpServers || [])
    };
  }

  rawSettings() { return this.state.settings; }

  getRuntimeProviderSummary(projectId: string) {
    const project = this.ports.get(projectId);
    if (!project) return undefined;
    const settings = this.settingsForProject(project);
    const profiles = new Map((settings.agentProfiles || []).map((profile) => [profile.id, profile]));
    const profileInfo = (id?: string, modelOverride?: string) => id ? (() => { const profile = profiles.get(id as AgentProfile["id"]); return { name: profile?.name || id, model: modelOverride?.trim() || profile?.model || settings.modelName || undefined }; })() : undefined;
    const routing = settings.agentRouting;
    const reviewRouting = routing?.review?.providerId ? routing.review : routing?.thinking?.providerId ? routing.thinking : routing?.review;
    return {
      defaultId: settings.defaultProviderId || undefined,
      thinking: profileInfo(routing?.thinking?.providerId || settings.defaultProviderId)?.name,
      execution: profileInfo(routing?.execution?.providerId || settings.defaultProviderId)?.name,
      review: profileInfo(routing?.review?.providerId || routing?.thinking?.providerId || settings.defaultProviderId)?.name,
      models: {
        thinking: profileInfo(routing?.thinking?.providerId || settings.defaultProviderId, routing?.thinking?.model)?.model,
        execution: profileInfo(routing?.execution?.providerId || settings.defaultProviderId, routing?.execution?.model)?.model,
        review: profileInfo(routing?.review?.providerId || routing?.thinking?.providerId || settings.defaultProviderId, reviewRouting?.model)?.model
      }
    };
  }

  settingsForProject(project: Project): AppSettings {
    const runtime = project.runtimeConfig || this.defaultProjectRuntime(project.workspacePath, project.id);
    return { ...this.state.settings, defaultProviderId: runtime.providerId, workspacePath: runtime.workspacePath, testCommand: runtime.testCommand, buildCommand: runtime.buildCommand, lintCommand: runtime.lintCommand, typecheckCommand: runtime.typecheckCommand };
  }

  projectRuntime(projectId: string) {
    const project = this.ports.get(projectId);
    if (!project) return undefined;
    project.runtimeConfig ||= this.defaultProjectRuntime(project.workspacePath, project.id);
    return { ...project.runtimeConfig };
  }

  updateProjectRuntime(projectId: string, input: ProjectRuntimeConfig) {
    const project = this.ports.get(projectId);
    if (!project) return undefined;
    const changed = !sameProjectRuntime(project.runtimeConfig || this.defaultProjectRuntime(project.workspacePath, project.id), input);
    project.runtimeConfig = { ...input };
    project.workspacePath = input.workspacePath;
    project.updatedAt = new Date().toISOString();
    const agent = this.state.agents[projectId];
    if (changed && agent?.runtime && (agent.runtime.checks || agent.runtime.repair)) {
      agent.runtime.checks = undefined;
      agent.runtime.repair = undefined;
      agent.runtime.logs = [...agent.runtime.logs, `[${nowTime()}] INFO 项目运行配置已变更，旧运行检查结果已失效`].slice(-200);
      agent.logs.push(`[${nowTime()}] INFO 项目运行配置已变更，需按新配置重新启动检查`);
      agent.timeline.unshift({ id: `event_${Date.now()}_runtime_config`, color: "orange", title: "运行检查结果已失效", detail: "项目运行配置发生变化，需要重新启动并检查", time: nowTime() });
    }
    this.ports.persist(projectId);
    if (changed && agent) publishAgentState(projectId, agent);
    return { ...project.runtimeConfig };
  }

  updateSettings(input: Partial<AppSettings>) {
    const nextProfiles = input.agentProfiles?.map((profile) => ({ ...profile, apiKey: profile.apiKey === "••••••••" ? this.state.settings.agentProfiles.find((current) => current.id === profile.id)?.apiKey : profile.apiKey })) || this.state.settings.agentProfiles;
    const nextMcpServers = input.mcpServers === undefined ? this.state.settings.mcpServers : input.mcpServers.map((server) => {
      const previous = this.state.settings.mcpServers?.find((current) => current.id === server.id);
      const merged = { ...server, ...(previous ? { env: mergeSecretMap(previous.env, server.env), headers: mergeSecretMap(previous.headers, server.headers) } : {}) };
      validateMcpServerConfig(merged);
      return previous?.test?.configFingerprint === mcpConfigFingerprint(merged) ? { ...merged, test: previous.test } : { ...merged, test: undefined };
    });
    this.state.settings = { ...this.state.settings, ...input, mcpServers: nextMcpServers, agentProfiles: nextProfiles, modelApiKey: input.modelApiKey === "••••••••" ? this.state.settings.modelApiKey : (input.modelApiKey ?? this.state.settings.modelApiKey) };
    this.ports.persistGlobals();
    return this.settings();
  }

  workflowSkills() { const disabled = new Set(this.state.settings.disabledSkillIds || []); return listWorkflowSkills().map((skill) => ({ ...skill, enabled: skill.source === "built-in" || !disabled.has(skill.id) })); }

  workflowSkill(id: string) { return getWorkflowSkill(id); }

  saveWorkflowSkill(input: { id?: string; name: string; description?: string; body: string; source?: "built-in" | "user"; applicability?: import("../domain/project/types").SkillApplicability }) { const saved = saveWorkflowSkill(input); return saved; }

  cloneWorkflowSkill(id: string, name?: string) { return cloneWorkflowSkill(id, name); }

  deleteWorkflowSkill(id: string) { return deleteWorkflowSkill(id); }

  setWorkflowSkillEnabled(id: string, enabled: boolean) {
    const skill = this.workflowSkill(id);
    if (!skill) return undefined;
    if (skill.requiredForCoding) throw new ProjectServiceError("BUILTIN_SKILL_CORE", "安全编码规则在写代码时始终生效");
    if (skill.source === "built-in") throw new ProjectServiceError("BUILTIN_SKILL_CORE", "内置 Skill 是平台核心能力，请复制为我的技能后再单独管理");
    const disabled = new Set(this.state.settings.disabledSkillIds || []);
    if (enabled) disabled.delete(id); else disabled.add(id);
    this.state.settings.disabledSkillIds = [...disabled];
    this.ports.persistGlobals();
    return { id, enabled };
  }

  defaultProjectRuntime(workspacePath?: string, projectId?: string): ProjectRuntimeConfig {
    return { providerId: this.state.settings.defaultProviderId as ProjectRuntimeConfig["providerId"], workspacePath: workspacePath || (projectId ? projectWorkspacePath(projectId) : projectWorkspaceRoot()), startCommand: "", pageCheckPath: "/", apiHealthCheckPath: "", databaseCheckCommand: "", testCommand: "", buildCommand: "", lintCommand: "", typecheckCommand: "" };
  }
}
