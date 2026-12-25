import { providerCallSecrets } from "./provider-call-records";
import { redactAgentCallText } from "../server/process/agent-call-records.mjs";
import { projectMemoryContext, projectMemoryEvidence, memoryPrecedence } from "./project-memory-context";
import type { MemoryMessage } from "../domain/project/project-memory";
import { mkdirSync, writeFileSync } from "node:fs";
import { workbenchTurn } from "./provider-workbench-turn";
import { projectDeliveryProfile, profileExcludesUi } from "../domain/project/delivery-profile";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { ANALYSIS_IMAGE_MAX_COUNT, analysisImageMimeType, decodeAnalysisImage } from "../domain/material/analysisImage";
import { createProjectFromAnalysis } from "../domain/project/analyzeProject";
import { deliveryProfileSchema, implementationScopeIssue, projectNeedsPrototype, type DeliveryProfile } from "../domain/project/delivery-profile";
import type { PlanningRun, PlanningUpdate } from "../domain/project/planning-progress";
import { type Deliverable, type Project, type ProjectAnalysis, type ProjectInput, type ResourceReference, type ProjectRevision, type ProjectRevisionTarget, type ProjectRuntimeConfig, type TaskPackageRebuildResult } from "../domain/project/types";
import { materializeState, type PersistedState } from "../server/stateStore";
import { resolveDraftResources } from "./project-resource-links";
import { generateProjectDeliverables } from "./generationProvider";
import type { ProjectMaterialService } from './project-material-service';
import type { ProjectRuntimeService } from './project-runtime-service';
import type { ProjectOperations } from './project-service-ports';
import { ProjectServiceError, projectWorkspacePath } from "./projectServiceHelpers";
import { analyzeWithProvider } from './provider-planning';
import { applyConversationActivity, type ConversationActivity, type ConversationRun } from "../domain/project/conversation-run";
import { discussProject } from './provider-project-discussion';
import type { DurableOptions } from '../server/process/durable-process';

export type ProjectPlanningServiceState = Pick<PersistedState, "companyTemplates" | "workspaceMaterials" | "designSystems" | "settings" | "projects" | "deliverables" | "agents" | "deliverableHistory" | "revisions" | "prototypeGenerationJobs">;
export type ProjectPlanningServicePorts = Pick<ProjectMaterialService, "addProjectMaterial"> & Pick<ProjectOperations, "persist" | "get" | "getDeliverables" | "isCurrentRuntime"> & Pick<ProjectRuntimeService, "settingsForProject"> & { acceptMemory?: (id: string, message: MemoryMessage) => void; waitForEarlierMemory?: (id: string, sourceId: string, signal?: AbortSignal) => Promise<void> | undefined };

/** Store the supplied brief as the source for later revisions and implementation. */
function proposalIntake(input: ProjectInput): ProjectAnalysis {
  const kinds = { auto: "other", website: "website", saas: "saas", mobile: "mobile-app", game: "game", existing: "existing-project" } as const;
  const labels = { auto: "项目", website: "网站", saas: "SaaS", mobile: "移动应用", game: "游戏", existing: "存量项目" };
  return {
    projectKind: kinds[input.projectType], projectType: labels[input.projectType],
    summary: input.idea.trim().split("\n", 1)[0].slice(0, 240),
    scope: [input.idea], coreLoop: [], users: [], missing: [], questions: [], confidence: 0,
    deliveryProfile: { capabilities: ["website", "saas", "mobile", "game"].includes(input.projectType) ? ["ui"] : [],
      outOfScope: [], outcome: "plan", planningDepth: "proposal" },
    source: { providerId: "user-input", providerName: "用户需求", createdAt: new Date().toISOString() }
  };
}

// Provider diagnostics may include input, local paths or connection details.
export function publicPlanningFailure(error: unknown): string {
  const code = String((error as { code?: unknown } | null)?.code || "");
  if (code === "GENERATION_RUNNING") return "当前项目已有方案正在生成。";
  if (code === "GENERATION_STALE" || code === "AGENT_OWNER_CHANGED") return "项目已发生变化，请刷新后重试。";
  if (code === "PLANNING_REFERENCE_UNREAD" || code === "PLANNING_INPUT_REQUIRED") return "请检查项目所需的参考资料后重试。";
  if (code.endsWith("_TIMEOUT") || (error instanceof Error && error.name === "TimeoutError")) return "方案生成超时，可重新生成。";
  if (code === "AGENT_REQUIRED" || code === "MODEL_REQUIRED" || code.includes("UNAVAILABLE") || code === "PROVIDER_NOT_CONFIGURED") return "请检查项目的 Agent 和工作区配置后重试。";
  if (["AGENT_PROTOCOL_INVALID", "MODEL_PROTOCOL_INVALID", "MODEL_EMPTY", "MODEL_OUTPUT_TRUNCATED", "PROPOSAL_INCOMPLETE"].includes(code)) return "未收到可保存的完整方案，项目需求已保留。";
  if (code === "AGENT_RATE_LIMITED") return "模型请求受限，请检查额度或稍后重试。";
  if (["DELIVERABLES_INVALID", "DOCUMENT_QUALITY_INCOMPLETE"].includes(code)) return "方案未通过完整性或质量检查，可重新生成。";
  return "本轮方案生成失败，请重试。";
}

export class ProjectPlanningService {
  private readonly planningProjects = new Set<string>();
  private readonly discussingProjects = new Set<string>();
  private readonly planningRuns = new Map<string, PlanningRun>();
  constructor(private readonly state: ProjectPlanningServiceState, private readonly ports: ProjectPlanningServicePorts) {}

  async discuss(projectId: string, input: { message: string; mode: "discussion" | "understanding" }, onDelta?: (text: string, replace?: boolean) => void, onActivity?: (event: ConversationActivity) => void, control?: { signal?: AbortSignal; durable?: DurableOptions; runId?: string; interruptedMessages?: string[]; viewed?: MemoryMessage["viewed"] }) {
    const project = this.ports.get(projectId);
    if (!project) return undefined;
    const message = redactAgentCallText(input.message.trim(), providerCallSecrets(this.ports.settingsForProject(project)));
    if (!message || message.length > 2000) throw new ProjectServiceError("INVALID_DISCUSSION", "消息需为 1 到 2000 个字符");
    if (this.discussingProjects.has(projectId)) throw new ProjectServiceError("DISCUSSION_RUNNING", "正在回复上一条消息，请稍后发送");
    const history = this.state.revisions[projectId] || [];
    if (history.filter(item => item.kind === "discussion" || item.kind === "understanding").length >= 500) throw new ProjectServiceError("DISCUSSION_LIMIT", "当前项目对话已达 500 轮，请先整理项目上下文");
    const assertRefinable = () => {
      const generating = Object.values(this.state.prototypeGenerationJobs).some(job => job.projectId === projectId && ["queued", "running"].includes(job.status));
      if (this.planningProjects.has(projectId) || generating || this.state.deliverables[projectId]?.length || this.state.agents[projectId]?.tasks.length) throw new ProjectServiceError("DELIVERY_PROFILE_LOCKED", "生成或实施已开始，请使用讨论或工作台的成果修改操作");
    };
    if (input.mode === "understanding") assertRefinable();
    const sourceId = control?.runId ?? randomUUID();
    if (!control?.runId) this.ports.acceptMemory?.(projectId, { id: sourceId, text: message, viewed: control?.viewed });
    const signal = control?.signal || AbortSignal.timeout(120_000);
    let run: ConversationRun = { ...(control?.runId ? { id: control.runId } : {}), startedAt: Date.now(), tools: [], ...(control?.interruptedMessages?.length ? { interruptedMessages: control.interruptedMessages } : {}) };
    const activity = (event: ConversationActivity) => { run = applyConversationActivity(run, event); onActivity?.(event); };
    this.discussingProjects.add(projectId);
    if (input.mode === "understanding") this.planningProjects.add(projectId);
    try {
      if (!control?.runId) {
        const waiting = this.ports.waitForEarlierMemory?.(projectId, sourceId, signal);
        if (waiting) await waiting;
        signal.throwIfAborted();
      }
      const base = structuredClone(materializeState(project));
      run.memory = projectMemoryEvidence(base, control?.viewed);
      const settings = this.ports.settingsForProject(project);
      const analysis = input.mode === "understanding" ? await analyzeWithProvider({ idea: `更新同一个项目的理解，保留原始要求，以用户最新明确补充为准；对话中的助手建议不视为已确认要求。不生成制品或执行代码。\n${JSON.stringify({ projectMemory: projectMemoryContext(base, history), memoryPrecedence, original: base.sourceIdea || base.summary, current: base.analysis, materials: base.materials.slice(0, 12).map(item => ({ label: item.name || item.label, purpose: item.purpose, content: item.content?.slice(0, 6000) })), previousUserMessages: history.filter(item => item.kind).slice(0, 12).reverse().map(item => item.request), latest: message })}`, projectType: "auto", materials: [] }, settings, signal, {
        // Model summaries and serialized profile keys are analysis context, not requirements.
        idea: [base.sourceIdea, ...history.filter(item => item.kind === "understanding").slice(0, 12).reverse().map(item => item.request), message].filter(Boolean).join("。"),
        projectType: "auto", materials: base.materials
      }) : undefined;
      const response = analysis ? { reply: `已更新项目理解。\n${analysis.summary}${analysis.questions.length ? `\n待确认：${analysis.questions.join("；")}` : ""}`, source: analysis.source } : await discussProject({ project: base, deliverables: structuredClone(materializeState(this.ports.getDeliverables(projectId) || [])), history: structuredClone(materializeState(history)), message, interruptedMessages: control?.interruptedMessages, viewed: control?.viewed }, settings, signal, onDelta, activity, control?.durable);
      signal.throwIfAborted();
      if (!this.ports.isCurrentRuntime()) throw new ProjectServiceError("AGENT_OWNER_CHANGED", "执行状态已由新 Bridge 接替");
      const current = this.ports.get(projectId);
      if (!current) throw new ProjectServiceError("DISCUSSION_STALE", "项目已被删除，回复未写入其他项目");
      if (analysis) {
        if (JSON.stringify({ ...current, memory: undefined, nativeWorkspaceThreadResetAt: undefined }) !== JSON.stringify({ ...base, memory: undefined, nativeWorkspaceThreadResetAt: undefined }) || this.state.deliverables[projectId]?.length || this.state.agents[projectId]?.tasks.length || Object.values(this.state.prototypeGenerationJobs).some(job => job.projectId === projectId && ["queued", "running"].includes(job.status))) throw new ProjectServiceError("DISCUSSION_STALE", "项目在回复期间发生变化，请核对后重新更新理解");
        current.analysis = analysis; current.summary = analysis.summary; current.scope = analysis.scope; current.missing = analysis.missing; current.type = analysis.projectType;
        current.updatedAt = new Date().toISOString();
      }
      const revision: ProjectRevision = { id: `conversation_${control?.runId || randomUUID()}`, projectId, kind: input.mode, request: message, reply: response.reply, source: response.source, conversationRun: { ...run, finishedAt: Date.now() }, affectedDeliverables: [], createdAt: new Date().toISOString() };
      this.state.revisions[projectId] = [revision, ...(this.state.revisions[projectId] || [])];
      this.ports.persist(projectId);
      return { revision, ...(analysis ? { project: current } : {}) };
    } finally {
      this.discussingProjects.delete(projectId);
      if (input.mode === "understanding") this.planningProjects.delete(projectId);
    }
  }

  /** Adopt a successful detached discussion without invoking the Provider again. */
  recoverDiscussion(projectId: string, input: { id: string; message: string; interruptedMessages?: string[]; reply: string; source: ProjectRevision["source"]; run: ConversationRun; steeringMessages?: string[]; workspaceTurn?: ProjectRevision["workspaceTurn"] }) {
    if (!this.ports.isCurrentRuntime()) throw new ProjectServiceError("AGENT_OWNER_CHANGED", "执行状态已由新 Bridge 接替");
    if (!this.ports.get(projectId)) throw new ProjectServiceError("DISCUSSION_STALE", "项目已被删除");
    const existing = this.state.revisions[projectId]?.find(item => item.id === `conversation_${input.id}`);
    if (existing) return { revision: existing };
    const revision: ProjectRevision = { id: `conversation_${input.id}`, projectId, kind: "discussion", request: input.message, reply: input.reply, source: input.source, workspaceTurn: input.workspaceTurn, steeringMessages: input.steeringMessages, conversationRun: { ...input.run, ...(input.interruptedMessages?.length ? { interruptedMessages: input.interruptedMessages } : {}) }, affectedDeliverables: [], createdAt: new Date().toISOString() };
    this.state.revisions[projectId] = [revision, ...(this.state.revisions[projectId] || [])];
    this.ports.persist(projectId);
    return { revision };
  }

  markWorkspaceTurnReverted(projectId: string, runId: string) {
    const revision = this.state.revisions[projectId]?.find(item => item.id === "conversation_" + runId);
    if (revision?.workspaceTurn) {
      revision.workspaceTurn.reverted = true;
      revision.workspaceTurn.revertedAt = new Date().toISOString();
      this.ports.persist(projectId);
    }
    return revision;
  }

  createProposalProject(input: ProjectInput & { resources?: ResourceReference[]; agentWorkspace?: boolean; nativeWorkspace?: boolean; selectedStarter?: Project["selectedStarter"] }) { return this.createProject(input, "proposal", input.resources); }
  analyze(input: ProjectInput) { return this.createProject(input, "analysis"); }

  private async createProject(input: ProjectInput & { agentWorkspace?: boolean; nativeWorkspace?: boolean; selectedStarter?: Project["selectedStarter"] }, mode: "proposal" | "analysis", resources: ResourceReference[] = []) {
    const linked = resolveDraftResources(resources, this.state);
    const selectedTemplate = input.companyTemplateId ? this.state.companyTemplates.find((item) => item.id === input.companyTemplateId) : undefined;
    if (input.companyTemplateId && !selectedTemplate) throw new ProjectServiceError("COMPANY_TEMPLATE_NOT_FOUND", "选中的公司模板不存在");
    const templateMaterial = selectedTemplate ? [{ type: "document" as const, purpose: "constraint" as const, sourceKind: "document" as const, label: `公司模板 ${selectedTemplate.name} v${selectedTemplate.version}`, name: "COMPANY_TEMPLATE.md", content: `公司模板：${selectedTemplate.name}。技术栈：${selectedTemplate.manifest.framework}。沿用：${selectedTemplate.manifest.preserve.join("、")}。可替换：${selectedTemplate.manifest.replace.join("、")}。文件：${selectedTemplate.files.map((file) => file.path).join("、")}。` }] : [];
    const visualFiles = selectedTemplate?.capability === "visual" ? selectedTemplate.files.filter((file) => analysisImageMimeType(file.path, file.mimeType)) : [];
    const inputVisualCount = input.materials.filter((material) => (material.sourceKind === "prototype" || material.type === "prototype") && analysisImageMimeType(material.name || material.label, material.mimeType)).length;
    if (inputVisualCount + visualFiles.length > ANALYSIS_IMAGE_MAX_COUNT) throw new ProjectServiceError("ANALYSIS_IMAGE_LIMIT", `原型图片总数最多 ${ANALYSIS_IMAGE_MAX_COUNT} 张，请精简公司模板或本次上传`);
    const visualMaterials = visualFiles.map((file) => {
      if (!decodeAnalysisImage(file.path, file.mimeType, file.content)) throw new ProjectServiceError("COMPANY_TEMPLATE_INVALID", `模板图片内容不正确：${file.path}`);
      return { type: "prototype" as const, purpose: "reference" as const, sourceKind: "prototype" as const, label: `${selectedTemplate!.name} · ${file.path}`, name: `company-template-${file.path.replaceAll("/", "-")}`, mimeType: file.mimeType, contentBase64: file.content, content: "" };
    });
    const analysis = mode === "proposal" ? proposalIntake(input) : await analyzeWithProvider({ ...input, materials: [...input.materials, ...templateMaterial, ...visualMaterials] }, this.state.settings, undefined, input);
    const project = createProjectFromAnalysis({ ...input, materials: [] }, analysis, {
      providerId: this.state.settings.defaultProviderId as ProjectRuntimeConfig["providerId"],
      workspacePath: "",
      testCommand: "",
      buildCommand: "",
      lintCommand: "",
      typecheckCommand: ""
    });
    if (mode === "proposal" && (input.agentWorkspace || input.nativeWorkspace)) {
      project.agentWorkspace = true;
      if (input.nativeWorkspace) project.nativeWorkspace = true;
      project.analysis.deliveryProfile = { outcome: "plan", capabilities: [], outOfScope: [], planningDepth: "detailed" };
    }
    if (input.selectedStarter) project.selectedStarter = input.selectedStarter;
    const workspacePath = projectWorkspacePath(project.id);
    mkdirSync(workspacePath, { recursive: true });
    project.workspacePath = workspacePath;
    project.runtimeConfig = { ...project.runtimeConfig!, workspacePath };
    if (selectedTemplate) {
      project.companyTemplate = structuredClone(selectedTemplate);
      if (selectedTemplate.capability === "code") {
        for (const file of selectedTemplate.files) {
          const target = join(workspacePath, file.path);
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, Buffer.from(file.content, file.encoding || "utf8"));
        }
      }
    }
    project.updatedAt = project.createdAt;
    this.state.projects = [project, ...this.state.projects.filter((item) => item.id !== project.id)];
    for (const material of [...input.materials, ...visualMaterials]) this.ports.addProjectMaterial(project.id, material);
    project.materials.push(...linked);
    if (linked.length || input.materials.length + visualMaterials.length === 0) this.ports.persist(project.id);
    return project;
  }

  updateDeliveryProfile(projectId: string, input: DeliveryProfile) {
    const project = this.ports.get(projectId);
    if (!project) return undefined;
    if (this.planningProjects.has(projectId) || this.state.deliverables[projectId]?.length || this.state.agents[projectId]?.tasks.length) throw new ProjectServiceError("DELIVERY_PROFILE_LOCKED", "项目已有生成或实施内容，请保留当前能力范围；跨形态调整需新建项目。");
    project.analysis.deliveryProfile = deliveryProfileSchema.parse(input);
    project.updatedAt = new Date().toISOString();
    this.ports.persist(projectId);
    return project;
  }

  async runWorkbenchTurn(projectId: string, message: string, viewed: MemoryMessage["viewed"], signal: AbortSignal, legacyStarter?: Project["selectedStarter"], clientRequestId?: string) {
    const project = this.ports.get(projectId);
    if (!project) throw new ProjectServiceError("PROJECT_NOT_FOUND", "项目不存在");
    message = redactAgentCallText(message, providerCallSecrets(this.ports.settingsForProject(project)));
    const activePrototype = () => Object.values(this.state.prototypeGenerationJobs).some(job => job.projectId === projectId && ["queued", "running"].includes(job.status));
    if (this.planningProjects.has(projectId) || this.discussingProjects.has(projectId) || activePrototype()) {
      throw new ProjectServiceError("GENERATION_RUNNING", "请等当前任务结束后发送。");
    }
    const items = this.ports.getDeliverables(projectId) || [];
    const history = this.state.revisions[projectId] || [];
    const fingerprint = () => JSON.stringify([this.ports.get(projectId)?.updatedAt, this.ports.get(projectId)?.analysis.deliveryProfile,
      (this.ports.getDeliverables(projectId) || []).map(d => [d.id, d.version, d.status, d.updatedAt]), this.state.revisions[projectId]?.[0]?.id]);
    const initial = fingerprint();
    const sourceId = clientRequestId ? "turn:" + clientRequestId : randomUUID();
    this.ports.acceptMemory?.(projectId, { id: sourceId, text: message, viewed });
    const assertCurrent = () => {
      signal.throwIfAborted();
      if (!this.ports.isCurrentRuntime() || !this.ports.get(projectId) || fingerprint() !== initial || activePrototype()) throw new ProjectServiceError("REVISION_STALE", "项目内容已变化，请重新发送。");
    };
    this.planningProjects.add(projectId);
    try {
      const waiting = this.ports.waitForEarlierMemory?.(projectId, sourceId, signal);
      if (waiting) await waiting;
      assertCurrent();
      const snapshot = structuredClone(materializeState(project));
      if (!snapshot.selectedStarter && !snapshot.companyTemplate && legacyStarter) snapshot.selectedStarter = legacyStarter;
      const settings = this.ports.settingsForProject(project);
      const startedAt = Date.now();
      const { action, source } = await workbenchTurn(snapshot, message, items, history, viewed, settings, signal);
      assertCurrent();
      const existing = (id: Deliverable["id"]) => items.find(item => item.id === id);
      const revise = (id: Deliverable["id"], instruction: string) => {
        const item = existing(id);
        if (!item) throw new ProjectServiceError("DELIVERABLE_NOT_FOUND", "需要修改的成果尚未生成");
        return { kind: "revise" as const, target: { deliverableId: id, version: viewed?.deliverableId === id ? viewed.version : item.version ?? 1 }, instruction };
      };
      if (action.action === "revise") return revise(action.id, action.instruction);
      if (action.action === "prototype" && existing("prototype")) return revise("prototype", action.instruction);
      if (action.action === "tasks" && existing("task")) return revise("task", action.instruction);
      if (action.action === "document" && existing(action.id)) return revise(action.id, message);
      const profile = projectDeliveryProfile(snapshot);
      let nextProfile: DeliveryProfile | undefined;
      let artifact: Deliverable | undefined;
      let reply: string;
      if (action.action === "document") {
        artifact = { id: action.id, title: action.title, lines: [action.markdown], version: 1, status: "draft", source, updatedAt: source.createdAt };
        reply = "已生成" + action.title + "。";
      } else if (action.action === "prototype") {
        if (profileExcludesUi(profile.outOfScope)) throw new ProjectServiceError("UI_SCOPE_EXCLUDED", "项目当前范围已排除用户界面，请先调整范围。");
        nextProfile = { ...profile, capabilities: [...new Set([...profile.capabilities, "ui" as const])], outcome: existing("task") ? "delivery" : "prototype", planningDepth: "detailed" };
        reply = "本轮制作界面原型" + (snapshot.selectedStarter ? "，沿用「" + snapshot.selectedStarter.label + "」" : "") + "。";
      } else if (action.action === "tasks") {
        nextProfile = deliveryProfileSchema.parse({ ...profile, capabilities: [...new Set([...profile.capabilities, ...action.capabilities])], outcome: "delivery", planningDepth: "detailed" });
        snapshot.analysis.deliveryProfile = nextProfile;
        snapshot.agentWorkspace = true;
        const generated = await generateProjectDeliverables(snapshot, settings, message, undefined, items, signal, { handoffTarget: "task" });
        if (generated.length !== 1 || generated[0].id !== "task" || !generated[0].acceptancePlan) throw new ProjectServiceError("DELIVERABLES_INVALID", "未收到有效的开发任务包");
        artifact = { ...generated[0], version: 1, status: "review", updatedAt: new Date().toISOString() };
        reply = "开发任务已生成，可以审阅。";
      } else if (action.action === "implementation") {
        reply = existing("task") ? "可在开发任务中审阅范围并启动实施。" : "建议在项目工作区执行：" + action.title + "。验收依据：" + action.acceptanceCriteria.join("；");
      } else reply = action.text;

      assertCurrent();
      const now = new Date().toISOString();
      const revision: ProjectRevision = { id: "turn_" + randomUUID(), projectId, request: message, reply, source,
        kind: "discussion", affectedDeliverables: artifact ? [artifact.id] : [], createdAt: now,
        conversationRun: { startedAt, finishedAt: Date.now(), tools: [], memory: projectMemoryEvidence(snapshot, viewed) } };
      if (artifact) this.state.deliverables[projectId] = [...items, artifact];
      if (snapshot.selectedStarter) project.selectedStarter = snapshot.selectedStarter;
      if (nextProfile) project.analysis.deliveryProfile = nextProfile;
      if (nextProfile || artifact) project.agentWorkspace = true;
      this.state.revisions[projectId] = [revision, ...history];
      project.updatedAt = now;
      this.ports.persist(projectId);
      return { kind: action.action, project, revision, deliverables: this.ports.getDeliverables(projectId) || [],
        ...(action.action === "prototype" ? { prototypeInput: { request: action.instruction === message ? message : action.instruction + "\n用户原话：" + message, ...(project.selectedStarter ? { starterId: project.selectedStarter.id } : {}) } } : {}),
        ...(action.action === "implementation" && !existing("task") ? { maintenance: { title: action.title, acceptanceCriteria: action.acceptanceCriteria } } : {}),
        targetId: artifact?.id ?? (action.action === "implementation" && existing("task") ? "task" as const : undefined) };
    } finally { this.planningProjects.delete(projectId); }
  }

  planningProgress(projectId: string): PlanningRun | null {
    const run = this.planningRuns.get(projectId);
    return run ? { ...run, details: [...run.details] } : null;
  }

  async generateAsync(projectId: string, runId: string = randomUUID()): Promise<{ project: Project; deliverables: Deliverable[] } | undefined> {
    const project = this.ports.get(projectId);
    if (!project) return undefined;
    const existing = this.state.deliverables[projectId];
    if (existing?.length) return { project, deliverables: existing };
    if (this.planningProjects.has(projectId)) throw new ProjectServiceError("GENERATION_RUNNING", "当前项目正在生成，请等待当前请求结束");
    this.planningProjects.add(projectId);
    const run: PlanningRun = { id: runId, projectId, status: "running", stage: "preparing", startedAt: Date.now(), details: [] };
    this.planningRuns.delete(projectId);
    this.planningRuns.set(projectId, run);
    const record = (update: PlanningUpdate) => {
      if (run.status !== "running" || this.planningRuns.get(projectId) !== run) return;
      run.stage = update.stage;
      if (update.preview) run.preview = update.preview.slice(0, 240);
      if (update.detail && run.details.length < 6 && !run.details.includes(update.detail)) run.details.push(update.detail.slice(0, 180));
    };
    const baseUpdatedAt = project.updatedAt || project.createdAt;
    const signal = AbortSignal.timeout(600_000);
    try {
      const deliverables = await generateProjectDeliverables(structuredClone(project), this.ports.settingsForProject(project), undefined, undefined, undefined, signal, { onPlanningProgress: record });
      signal.throwIfAborted();
      if (!this.ports.isCurrentRuntime()) throw new ProjectServiceError("AGENT_OWNER_CHANGED", "执行状态已由新 Bridge 接替");
      const current = this.ports.get(projectId);
      if (!current || (current.updatedAt || current.createdAt) !== baseUpdatedAt || this.state.deliverables[projectId]?.length) throw new ProjectServiceError("GENERATION_STALE", "项目在生成期间发生变化，请刷新后重新生成");
      const previousUpdatedAt = current.updatedAt;
      this.state.deliverables[projectId] = deliverables;
      current.updatedAt = new Date().toISOString();
      try {
        this.ports.persist(projectId);
      } catch (error) {
        if (existing) this.state.deliverables[projectId] = existing;
        else delete this.state.deliverables[projectId];
        current.updatedAt = previousUpdatedAt;
        throw error;
      }
      run.status = "completed";
      return { project: current, deliverables };
    } catch (error) {
      run.status = "failed";
      run.error = publicPlanningFailure(error);
      throw error;
    } finally {
      run.finishedAt = Date.now();
      this.planningProjects.delete(projectId);
      for (const [id, candidate] of this.planningRuns) {
        if (this.planningRuns.size <= 128) break;
        if (candidate.status !== "running") this.planningRuns.delete(id);
      }
    }
  }

  /**
   * Rebuild only the implementation task package against the current prototype.
   * Historical task packages and their execution evidence stay in deliverable
   * history; the new package is deliberately left in review until the user
   * approves it.
   */
  async rebuildTaskPackage(projectId: string, expectedPrototypeVersion?: number): Promise<TaskPackageRebuildResult | undefined> {
    const project = this.ports.get(projectId);
    const deliverables = this.ports.getDeliverables(projectId);
    if (!project || !deliverables) return undefined;
    const prototype = deliverables.find((item) => item.id === "prototype");
    const issue = implementationScopeIssue(project);
    if (issue) throw new ProjectServiceError(issue.code, issue.message);
    const lightweight = project.agentWorkspace || Boolean(project.analysis.deliveryProfile?.handoffProposalVersion);
    if ((prototype || (!lightweight && projectNeedsPrototype(project))) && !prototype?.artifact) throw new ProjectServiceError("PROTOTYPE_ARTIFACT_REQUIRED", "当前原型缺少可运行制品，暂时无法重建任务包");
    const prototypeVersion = prototype ? prototype.version || 1 : undefined;
    if (expectedPrototypeVersion !== undefined && expectedPrototypeVersion !== prototypeVersion) {
      throw new ProjectServiceError("PROTOTYPE_VERSION_CHANGED", "原型版本已变化，请刷新后重新发起任务包重建");
    }
    if (this.planningProjects.has(projectId)) throw new ProjectServiceError("GENERATION_RUNNING", "当前项目已有生成任务，请等待完成后再重建任务包");
    const previousTask = deliverables.find((item) => item.id === "task");
    const inheritedGenerationContext = prototype?.artifact?.generationContext;
    const snapshot = JSON.stringify({ project, deliverables });
    const request = lightweight ? "根据当前方案、操作范围与任务包重建实施任务。" : `只重建实施任务包，不要改变当前原型、PRD、技术方案或开发计划。${prototypeVersion ? `当前原型版本为 v${prototypeVersion}` : "当前项目不要求原型，依据项目范围和现有方案重建，不添加页面"}，任务包来源已经过期。请依据当前原型的真实交互契约、页面模块、项目需求和现有交付上下文，生成一份新的 task 交付物；输出仍需遵守完整交付物 JSON 协议，但除 task 外的交付物保持现有内容语义。任务必须按依赖顺序覆盖实现、联调、测试、构建、启动和最终验收，并为每条验收标准给出 evidence matrix。`;
    this.planningProjects.add(projectId);
    const signal = AbortSignal.timeout(600_000);
    try {
      const generated = await generateProjectDeliverables(structuredClone(project), this.ports.settingsForProject(project), request, structuredClone(inheritedGenerationContext), structuredClone(deliverables), signal, { taskOnly: true });
      signal.throwIfAborted();
      // Check ownership and every input before touching history or publishing
      // the response. A slow Provider must not undo edits, resurrect a deleted
      // project, or attach an old task package to a newer prototype.
      if (!this.ports.isCurrentRuntime()) throw new ProjectServiceError("AGENT_OWNER_CHANGED", "执行状态已由新 Bridge 接替");
      if (JSON.stringify({ project: this.ports.get(projectId), deliverables: this.ports.getDeliverables(projectId) }) !== snapshot) {
        throw new ProjectServiceError("TASK_PACKAGE_REBUILD_STALE", "重建期间项目或交付物已变化，结果未覆盖当前版本，请刷新后重新发起");
      }
      const candidate = generated.find((item) => item.id === "task");
      if (!candidate || candidate.lines.length === 0) throw new ProjectServiceError("TASK_PACKAGE_INVALID", "Agent 没有返回可执行的任务包，当前版本保持不变");
      const now = new Date().toISOString();
      const history = this.state.deliverableHistory[projectId] ||= {};
      if (previousTask) history.task = [structuredClone(previousTask), ...(history.task || [])].slice(0, 20);
      const updated: Deliverable = {
        ...candidate,
        version: (previousTask?.version || 0) + 1,
        status: "review",
        reviewReason: undefined,
        linkedTaskIds: [],
        executionStatus: "idle",
        implementationTarget: undefined,
        updatedAt: now
      };
      this.state.deliverables[projectId] = previousTask ? deliverables.map((item) => item.id === "task" ? updated : item) : [...deliverables, updated];
      const revision: ProjectRevision = { id: `revision_${Date.now()}`, projectId, request: prototypeVersion ? `基于当前原型 v${prototypeVersion} 重建实施任务包` : "基于当前项目范围重建实施任务包", affectedDeliverables: ["task"], createdAt: now };
      this.state.revisions[projectId] = [revision, ...(this.state.revisions[projectId] || [])];
      project.updatedAt = now;
      this.ports.persist(projectId);
      return { deliverable: updated, ...(previousTask ? { previousVersion: previousTask.version || 1 } : {}), prototypeVersion, revisionId: revision.id };
    } finally {
      this.planningProjects.delete(projectId);
    }
  }
}
