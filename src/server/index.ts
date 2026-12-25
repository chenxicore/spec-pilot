import { memoryTarget } from "../domain/project/project-memory";
import { supportsNativeWorkspace } from "./native-workspace-turn";
import { registerConversationRoutes } from "./conversation-routes";
import { createProviderModelCatalogReader } from '../services/provider-models';
import { registerAgentCallRoutes } from './agent-call-routes';
import { registerIdeIntegrationRoutes } from './ide-integration-routes';
import { deliveryProfileSchema, implementationScopeIssue, proposalHandoffSchema, prototypeScopeIssue } from "../domain/project/delivery-profile";
import { agentMcpApprovals } from './agent-mcp-approval';
import { agentQueueGate, agentRetryStage, nextRunnableAgentTask } from "../domain/project/agent-task-readiness";
import express from "express";
import { staticPreviewCsp, createLocalRequestBoundary, type LocalRequestBoundaryOptions } from "./local-request-boundary";
import multer from "multer";
import { ZipArchive } from "archiver";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { ANALYSIS_IMAGE_MAX_COUNT, decodeAnalysisImage } from "../domain/material/analysisImage";
import { ProjectService, ProjectServiceError } from "../services/projectService";
import { publicPlanningFailure } from "../services/project-planning-service";
import { MAX_PROTOTYPE_INTERACTIONS, type AgentTaskQueryFilter, type Deliverable, type AppSettings } from "../domain/project/types";
import { recoverAgentTaskChanges, reviewAgentTaskFile, rollbackAgentWorkspace, requestAgentCancellation, requestProjectCancellation, runAgentTaskValidation, runNextAgentTask, startAgentProcessRecoveryMonitor } from "./agentRunner";
import { inspectWorkspaceHealth } from "./workspaceCheckpoint";
import { subscribeAgentEvents } from "./agentEventBus";
import { agentStateWindow } from "./agentLogs";
import { injectPrototypeRuntime } from "./prototypeRuntime";
import { rewriteWorkspacePreviewCss, rewriteWorkspacePreviewHtml } from "./workspacePreview";
import { prototypeArtifactSchema, ProviderRuntimeError } from "../services/providerRuntime";
import { projectBackupUpload, projectMaterialUpload, removeUploadedFile, secureUploadedFile, uploadedStorageKey, workspaceMaterialUpload, workspaceResourceUpload } from "./materialUpload";
import { projectRuntimeProcess, ProjectRuntimeError, runProjectRuntimeChecks, startProjectRuntime, startProjectRuntimeRepair, stopProjectRuntime } from "./projectRuntime";
import { runWorkspaceBrowserValidation, WorkspaceBrowserValidationError } from "./workspaceBrowserValidation";
import { browserAutomationReadiness } from "./browserAutomationReadiness";
import { PrototypeGenerationJobs, publicGenerationJob } from './prototype-generation-jobs';
import { isValidModelEndpoint } from '../services/provider-config';
export { PROTOTYPE_GENERATION_JOB_TIMEOUT_MS } from './prototype-generation-jobs';

const projectType = z.enum(["auto", "website", "saas", "mobile", "game", "existing"]);
const materialPurpose = z.enum(["constraint", "asset", "reference"]);
const materialSourceKind = z.enum(["document", "repository", "prototype", "asset", "link", "note"]);
const material = z.object({ type: z.enum(["idea", "document", "prototype", "code", "asset"]), purpose: materialPurpose.optional(), sourceKind: materialSourceKind.optional(), sourceUrl: z.string().url().max(2000).optional(), label: z.string(), content: z.string().max(100000).optional(), contentBase64: z.string().max(70 * 1024 * 1024).optional(), name: z.string().max(200).optional(), size: z.number().int().nonnegative().max(50 * 1024 * 1024).optional(), mimeType: z.string().max(120).optional() });
const analysisMaterial = material.superRefine((value, context) => {
  if (/\.(png|jpe?g|webp)$/i.test(value.name || value.label)) {
    const decoded = decodeAnalysisImage(value.name || value.label, value.mimeType, value.contentBase64);
    if (!decoded || (value.size !== undefined && value.size !== decoded.bytes.length)) context.addIssue({ code: z.ZodIssueCode.custom, path: ["contentBase64"], message: "图片原型需为有效的 PNG、JPEG 或 WebP，单张不超过 8MB" });
    return;
  }
  if (!value.content?.trim() || value.content.startsWith("[二进制文件")) context.addIssue({ code: z.ZodIssueCode.custom, path: ["content"], message: "项目分析材料必须包含 Agent 可读取的文本内容" });
});
const projectMaterialInput = z.object({ type: z.enum(["idea", "document", "prototype", "code", "asset"]), purpose: materialPurpose.optional(), sourceKind: materialSourceKind.optional(), sourceUrl: z.string().url().max(2000).optional(), label: z.string().min(1).max(200), content: z.string().max(100000).optional(), contentBase64: z.string().max(70 * 1024 * 1024).optional(), name: z.string().max(200).optional(), size: z.number().int().nonnegative().max(50 * 1024 * 1024).optional(), mimeType: z.string().max(120).optional() });
const projectMaterialUploadInput = z.object({ type: z.enum(["document", "prototype", "code", "asset"]), purpose: materialPurpose.optional(), sourceKind: materialSourceKind.optional() });
const workspaceMaterialLinkInput = z.object({ purpose: materialPurpose.optional() });
const officialMaterialLinkInput = z.object({ purpose: materialPurpose.optional(), filePaths: z.array(z.string().min(1).max(500)).max(100).optional() });
const designSystemInput = z.object({ name: z.string().trim().min(1).max(60), description: z.string().trim().min(1).max(300), tags: z.array(z.string().trim().min(1).max(30)).min(1).max(8), previewHtml: z.string().min(100).max(500000), tokensCss: z.string().min(30).max(100000), designMarkdown: z.string().min(100).max(200000) });
const projectTemplateInput = z.object({ name: z.string().trim().min(1).max(60), description: z.string().trim().min(1).max(300), tags: z.array(z.string().trim().min(1).max(30)).min(1).max(8), projectType, starterPrompt: z.string().trim().min(20).max(1000), scope: z.array(z.string().trim().min(1).max(200)).min(1).max(30), deliverables: z.array(z.object({ id: z.enum(["prd", "prototype", "technical", "plan", "task"]), title: z.string().trim().min(1).max(200), lines: z.array(z.string().trim().min(1).max(1000)).min(1).max(100) })).length(5) });
const prototypeStarterInput = z.object({ name: z.string().trim().min(1).max(60), description: z.string().trim().min(1).max(300), tags: z.array(z.string().trim().min(1).max(30)).min(1).max(8) });
const companyTemplateInput = z.object({ name: z.string().trim().min(1).max(60), files: z.array(z.object({ path: z.string().min(1).max(300), mimeType: z.string().max(120), content: z.string().max(12 * 1024 * 1024), encoding: z.literal("base64").optional() })).min(1).max(120), preserve: z.array(z.string().trim().min(1).max(120)).max(12).optional(), replace: z.array(z.string().trim().min(1).max(120)).max(12).optional() });
const prototypeGenerationInput = z.object({ visualMode: z.enum(["auto", "editorial", "product", "expressive"]).optional(), variantCount: z.union([z.literal(1), z.literal(2)]).optional(), starterId: z.string().min(1).max(200).optional(), designSystem: z.object({ source: z.enum(["official", "design-system"]), id: z.string().min(1).max(200) }).optional(), assetPackIds: z.array(z.string().min(1).max(200)).max(6).optional(), assetPackFilePaths: z.record(z.array(z.string().min(1).max(500)).min(1).max(100)).optional(), request: z.string().trim().min(1).max(2000).optional() });
const prototypeRepairInput = z.union([
  z.object({ version: z.number().int().positive(), reviewCheckedAt: z.string().min(1).max(100), findingIds: z.array(z.string().min(1).max(200)).length(1) }).strict(),
  z.object({ version: z.number().int().positive(), request: z.string().trim().min(10).max(4000), filePaths: z.array(z.string().min(1).max(500)).min(1).max(8), interactionIds: z.array(z.string().trim().min(1).max(80)).min(1).max(24) }).strict()
]);
const projectInput = z.object({ idea: z.string().min(1), projectType, materials: z.array(analysisMaterial).default([]), companyTemplateId: z.string().min(1).max(200).optional() }).superRefine((value, context) => {
  if (value.materials.filter((item) => /\.(png|jpe?g|webp)$/i.test(item.name || item.label)).length > ANALYSIS_IMAGE_MAX_COUNT) context.addIssue({ code: z.ZodIssueCode.custom, path: ["materials"], message: "项目分析最多添加 4 张图片原型" });
});
const proposalInput = projectInput.and(z.object({
  agentWorkspace: z.boolean().optional(), nativeWorkspace: z.boolean().optional(), starterId: z.string().trim().min(1).max(200).optional(),
  resources: z.array(z.object({ kind: z.enum(["workspace", "official", "design-system"]), id: z.string().trim().min(1).max(200) })).max(100).optional()
}));
const projectRenameInput = z.object({ name: z.string().trim().min(1).max(80) });
const agentTaskInput = z.object({ title: z.string().min(1).max(500), materialIds: z.array(z.string().min(1).max(200)).max(100).optional(), acceptanceCriteria: z.array(z.string().min(1).max(500)).max(20).optional(), allowedPaths: z.array(z.string().trim().min(1).max(500)).max(50).optional() });
const agentTaskMaterialsInput = z.object({ materialIds: z.array(z.string().min(1).max(200)).max(100) });
const implementationTarget = z.enum(["auto", "html", "react", "next", "vue"]);
const taskPackageInput = z.object({ materialIds: z.array(z.string().min(1).max(200)).max(100).optional(), implementationTarget: implementationTarget.default("auto") });
const taskPackageRebuildInput = z.object({ prototypeVersion: z.number().int().positive().optional() }).strict().default({});
const projectImplementationInput = z.object({ implementationTarget: implementationTarget.default("auto"), implementationMode: z.enum(["explore", "delivery"]).default("explore") });
const fileReviewInput = z.object({ path: z.string().min(1).max(1000), decision: z.enum(["accepted", "rejected"]) });
const revisionTargetInput = z.object({ deliverableId: z.enum(["prd", "prototype", "technical", "plan", "task"]), version: z.number().int().positive().optional() }).strict();
const revisionInput = z.object({
  userMessage: z.string().trim().min(1).max(2000).optional(),
  request: z.string().min(1).max(2000),
  expandPlan: z.boolean().optional(),
  target: revisionTargetInput.optional(),
  scope: z.enum(["target-only", "cascade"]).optional(),
  cascadeFromRevisionId: z.string().min(1).max(120).optional()
});
const deliverableEditInput = z.object({ title: z.string().min(1).max(200), lines: z.array(z.string().min(1)).min(1).max(100) });
const deliverableCommentInput = z.object({ body: z.string().min(1).max(2000) });
const deliverableChangesInput = z.object({ reason: z.string().min(1).max(2000) });
const prototypeViewport = z.enum(["desktop", "mobile", "tablet"]);
const browserValidationInput = z.object({ mappings: z.array(z.object({ interactionId: z.string().min(1).max(80), acceptanceCriterionIds: z.array(z.string().regex(/^AC-\d{2}$/i)).max(20) })).max(MAX_PROTOTYPE_INTERACTIONS).optional(), viewports: z.array(prototypeViewport).max(3).optional() }).strict();
const browserMappingInput = z.object({ mappings: z.array(z.object({ interactionId: z.string().min(1).max(80), acceptanceCriterionIds: z.array(z.string().regex(/^AC-\d{2}$/i)).max(20) })).max(MAX_PROTOTYPE_INTERACTIONS) }).strict();
const prototypeInteractionResultSchema = z.object({ interactionId: z.string().min(1).max(80), status: z.enum(["passed", "failed", "skipped"]), message: z.string().min(1).max(1000), viewport: prototypeViewport.optional(), phase: z.enum(["reset", "action", "assertion", "complete", "applicability"]).optional(), resetState: z.enum(["fresh-page", "failed", "not-run"]).optional(), classification: z.enum(["runner", "page", "contract"]).optional() });
const prototypeValidationInput = z.object({ version: z.number().int().min(1), results: z.array(prototypeInteractionResultSchema).min(1).max(MAX_PROTOTYPE_INTERACTIONS), evidence: z.array(prototypeInteractionResultSchema).max(MAX_PROTOTYPE_INTERACTIONS * 3).optional(), checks: z.object({ viewports: z.array(z.object({ viewport: prototypeViewport, width: z.number().int().positive().max(10000), height: z.number().int().positive().max(10000), overflow: z.boolean(), brokenImages: z.number().int().nonnegative().max(1000), aboveFold: z.object({ passed: z.boolean(), titleVisible: z.boolean(), actionVisible: z.boolean(), target: z.string().max(200).optional(), reason: z.string().max(240).optional() }).optional(), interactionIds: z.array(z.string().min(1).max(80)).max(MAX_PROTOTYPE_INTERACTIONS).optional() })).max(12) }).optional() });
const prototypeContractInput = z.object({ version: z.number().int().positive(), interactions: prototypeArtifactSchema.shape.interactions }).strict();
const prototypeVisualBaseInput = z.object({ version: z.number().int().positive(), source: z.enum(["starter", "design-system"]), resourceId: z.string().trim().min(1).max(160) }).strict();
const prototypeVariantInput = z.object({ variantId: z.string().min(1).max(100) });
const deliverableExportFormat = z.enum(["markdown", "html", "json"]);
const reviewInput = z.object({ checks: z.record(z.boolean()) });
const verificationImpactInput = z.object({ changedFiles: z.array(z.string().trim().min(1).max(400)).max(200) }).strict();
// Keep the request contract aligned with the profiles discovered by the
// runtime scanner. A detected profile must be persistable before it can be
// enabled or selected from the settings page.
const providerId = z.enum(["embedded", "codex", "claude", "opencode", "grok", "copilot", "gemini", "hermes", "kimi", "pi", "antigravity"]);
const endpointField = z.string().max(500).refine(isValidModelEndpoint, "接口必须是 HTTP 或 HTTPS 地址，且 URL 不得包含凭据");
const agentProfile = z.object({ id: z.enum(["embedded", "codex", "claude", "opencode", "grok", "copilot", "gemini", "hermes", "kimi", "pi", "antigravity"]), name: z.string().max(120), kind: z.enum(["model", "cli"]), enabled: z.boolean(), command: z.string().max(1000).optional(), endpoint: endpointField.optional(), model: z.string().max(120).optional(), apiKey: z.string().max(500).optional(), capabilities: z.array(z.enum(["analysis", "planning", "implementation", "testing"])) });
const agentRoleConfig = z.object({ providerId: z.union([providerId, z.literal("")]), model: z.string().max(120).optional() });
const agentRouting = z.object({ thinking: agentRoleConfig, execution: agentRoleConfig, review: agentRoleConfig });
const workflowSkillInput = z.object({ id: z.string().trim().min(1).max(64).optional(), name: z.string().trim().min(1).max(64), description: z.string().max(300).optional(), body: z.string().trim().min(1).max(500000), applicability: z.object({ stages: z.array(z.enum(["discovery", "planning", "prototype", "implementation", "verification", "repair", "handoff"])).min(1).max(7), capabilities: z.array(z.enum(["ui", "library", "http-api", "cli", "worker"])).max(5), projectKinds: z.array(z.string().min(1).max(80)).max(10).optional(), keywords: z.array(z.string().min(1).max(80)).max(10).optional() }).optional() });
const mcpTransport = z.enum(["stdio", "sse", "http"]);
const mcpServerInput = z.object({ id: z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/i), label: z.string().trim().min(1).max(120), transport: mcpTransport, enabled: z.boolean(), command: z.string().max(1000).optional(), args: z.array(z.string().max(500)).max(30).optional(), url: z.string().url().max(2000).optional(), env: z.record(z.string().max(120), z.string().max(2000)).optional(), headers: z.record(z.string().max(120), z.string().max(2000)).optional(), authMode: z.enum(["none", "oauth", "api-key"]).optional() }).superRefine((value, context) => { if (value.transport === "stdio" && !value.command?.trim()) context.addIssue({ code: z.ZodIssueCode.custom, path: ["command"], message: "stdio 服务需要命令" }); if (value.transport !== "stdio" && !value.url?.trim()) context.addIssue({ code: z.ZodIssueCode.custom, path: ["url"], message: "HTTP/SSE 服务需要 URL" }); });
const mcpServersInput = z.object({ servers: z.array(mcpServerInput).max(50) });
const mcpToolCallInput = z.object({ toolName: z.string().trim().min(1).max(200), arguments: z.record(z.unknown()).default({}), confirmed: z.literal(true), projectId: z.string().trim().min(1).max(100).optional() });
const projectMcpPermissionInput = z.object({ serverIds: z.array(z.string().trim().min(1).max(64)).max(50).nullable() });
const agentMcpDecisionInput = z.object({ approved: z.boolean() }).strict();
const skillEnabledInput = z.object({ enabled: z.boolean() });
const settingsInput = z.object({ modelEndpoint: endpointField.optional(), modelName: z.string().max(120).optional(), modelApiKey: z.string().max(500).optional(), defaultProviderId: z.union([providerId, z.literal("")]).optional(), agentProfiles: z.array(agentProfile).optional(), agentRouting: agentRouting.optional(), workspacePath: z.string().max(1000).optional(), testCommand: z.string().max(500).optional(), buildCommand: z.string().max(500).optional(), lintCommand: z.string().max(500).optional(), typecheckCommand: z.string().max(500).optional(), disabledSkillIds: z.array(z.string().max(64)).max(200).optional(), mcpServers: z.array(mcpServerInput).max(50).optional() });
const runtimeCheckPath = z.string().max(500).refine((value) => !value || value.startsWith("/"), "运行检查路径必须以 / 开头");
const projectRuntimeInput = z.object({ providerId: z.union([providerId, z.literal("")]), workspacePath: z.string().min(1).max(1000), startCommand: z.string().max(500).default(""), port: z.number().int().min(1).max(65535).optional(), pageCheckPath: runtimeCheckPath.default("/"), apiHealthCheckPath: runtimeCheckPath.default(""), databaseCheckCommand: z.string().max(500).default(""), testCommand: z.string().max(500), buildCommand: z.string().max(500), lintCommand: z.string().max(500), typecheckCommand: z.string().max(500) });
const runningProjects = new Set<string>();

function agentDispatchConfiguration(settings: AppSettings) {
  const { workspacePath, defaultProviderId, agentProfiles, agentRouting, modelEndpoint, modelName, modelApiKey,
    testCommand, lintCommand, typecheckCommand, buildCommand } = settings;
  return { workspacePath, defaultProviderId, agentProfiles, agentRouting, modelEndpoint, modelName, modelApiKey,
    testCommand, lintCommand, typecheckCommand, buildCommand };
}

function checkpointWorkspaceIdentity(path: string) {
  try { return realpathSync(path); }
  catch { throw new ProjectServiceError("WORKSPACE_UNAVAILABLE", "请检查任务检查点与项目工作区的目录后重试。"); }
}





export async function runProjectImplementationQueue(service: ProjectService, projectId: string, executeNext = runNextAgentTask) {
  if (typeof service.get === "function" && service.get(projectId)?.role === "acceptance-fixture") return;
  while (true) {
    const before = service.agentStatus(projectId);
    const nextTask = before && nextRunnableAgentTask(before.tasks);
    if (!nextTask) return;
    const after = await executeNext(service, projectId);
    const executedTask = after?.tasks.find((task) => task.id === nextTask.id);
    if (!after || nextTask.reviewMode !== "automatic" || executedTask?.status !== "done" || executedTask.verificationStatus !== "passed" || executedTask.stale || after.tasks.some((task) => task.status === "failed" || task.status === "cancelled" || task.status === "interrupted" || task.status === "awaiting-review")) return;
  }
}

function runtimeError(response: express.Response, error: unknown, message = error instanceof Error ? error.message : "处理失败") {
  if (error instanceof ProjectRuntimeError || error instanceof WorkspaceBrowserValidationError || error instanceof ProjectServiceError) return response.status(409).json({ code: error.code, message });
  if (error instanceof ProviderRuntimeError) return response.status(error.code === "AGENT_REQUIRED" || error.code === "MODEL_REQUIRED" || error.code === "AGENT_ROLE_UNAVAILABLE" ? 428 : error.code === "PROJECT_TEMPLATE_NOT_READY" || error.code === "WORKSPACE_UNAVAILABLE" ? 409 : 502).json({ code: error.code, message });
  return response.status(500).json({ code: "INTERNAL_ERROR", message });
}



function resourceFilePath(request: express.Request) {
  const marker = "/files/";
  const index = request.path.indexOf(marker);
  return index >= 0 ? decodeURIComponent(request.path.slice(index + marker.length)) : "";
}

function isBrowserRenderableMaterialType(mimeType: string) {
  return mimeType === "text/html" || mimeType === "text/css" || mimeType === "text/javascript" || mimeType === "application/javascript" || mimeType === "image/svg+xml";
}

function agentTaskChangePath(request: express.Request) {
  const marker = "/changes/";
  const index = request.path.indexOf(marker);
  return index >= 0 ? decodeURIComponent(request.path.slice(index + marker.length)) : "";
}

function workspaceFilePath(request: express.Request) {
  const marker = "/workspace-files/";
  const index = request.path.indexOf(marker);
  return index >= 0 ? decodeURIComponent(request.path.slice(index + marker.length)) : "";
}



function projectBackupFileName(name: string) { return `${name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").replace(/\s+/g, " ").trim().slice(0, 60) || "specpilot-project"}.specpilot-project.json`; }
function workspaceArchiveFileName(name: string) { return `${name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").replace(/\s+/g, " ").trim().slice(0, 60) || "specpilot-project"}-workspace.zip`; }







export function createServer(service = new ProjectService(), boundaryOptions: LocalRequestBoundaryOptions = {}) {
  const generationJobs = new PrototypeGenerationJobs(service);
  const prototypeGenerationJobs = generationJobs.jobs;
  service.registerProjectRemovalCleanup((projectId) => {
    conversations.cancelProject(projectId);
    generationJobs.cancelProject(projectId);
    requestProjectCancellation(projectId);
    try { stopProjectRuntime(service, projectId); } catch (error) {
      if (!(error instanceof ProjectRuntimeError) || error.code !== "RUNTIME_NOT_RUNNING") throw error;
    }
  });
  const app = express();
  const listen = app.listen;
  app.listen = ((...args: unknown[]) => {
    const server = Reflect.apply(listen, app, args) as import("node:http").Server;
    const stopRecovery = startAgentProcessRecoveryMonitor(service);
    server.once("close", () => { stopRecovery(); conversations.close(); });
    return server;
  }) as typeof app.listen;
  app.use(createLocalRequestBoundary(boundaryOptions));
  app.use(express.json({ limit: "80mb" }));

  function readPackageVersion() {
    try {
      const pkg = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../package.json"), "utf8")) as { version?: string };
      if (pkg.version) return pkg.version;
    } catch { /* fall back to environment */ }
    return process.env.npm_package_version || "0.1.0";
  }

  registerIdeIntegrationRoutes(app, service);
  registerAgentCallRoutes(app, service);
  const otherWriterActive = (id: string, includePlanning = true) => runningProjects.has(id)
    || service.prototypeOperationActive(id) || (includePlanning && service.planningProgress(id)?.status === "running")
    || projectRuntimeProcess(service, id).repair?.status === "running"
    || [...prototypeGenerationJobs.values()].some(job => job.projectId === id && ["queued", "running"].includes(job.status));
  const conversations = registerConversationRoutes(app, service, otherWriterActive);
  const nativeWorkspaceBusy = (id: string) => Boolean(service.get(id)?.nativeWorkspace && conversations.store.activeForProject(id));
  const rejectWorkspaceConflict = (id: string, response: express.Response, includePlanning = true) => {
    if (!nativeWorkspaceBusy(id) && !otherWriterActive(id, includePlanning)) return false;
    response.status(409).json({ code: "WORKSPACE_RUNNING", message: "当前项目正在执行其他写入操作。" });
    return true;
  };
  const readProviderModels = createProviderModelCatalogReader();
  app.get('/api/runtime/providers/:id/models', async (request, response, next) => {
    response.setHeader('Cache-Control', 'no-store');
    const parsed = providerId.safeParse(request.params.id);
    if (!parsed.success) return response.status(404).json({ code:'PROVIDER_NOT_FOUND', message:'Agent 配置不存在' });
    try { const catalog=await readProviderModels(service.settings(),parsed.data,request.query.refresh==='1'); return catalog ? response.json(catalog) : response.status(404).json({code:'PROVIDER_NOT_FOUND',message:'Agent 配置不存在'}); }
    catch(error) { next(error); }
  });

  app.get("/api/health", (_request, response) => response.json({ ok: true, service: "specpilot-local-bridge" }));
  app.get("/api/version", (_request, response) => response.json({ name: "specpilot", version: readPackageVersion(), environment: process.env.NODE_ENV || "development", build: process.env.SPECPILOT_BUILD_ID || "local" }));
  app.get("/api/startup-check", (_request, response) => {
    const distReady = existsSync(join(process.cwd(), "dist", "index.html"));
    const statePath = resolve(process.env.SPECPILOT_STATE_FILE || ".specpilot/state/app-state.json");
    const stateReady = existsSync(dirname(statePath));
    const storage = service.storageHealth();
    const browser = browserAutomationReadiness();
    const checks = [
      { id: "client-build", label: "客户端构建", status: distReady ? "passed" : "attention", detail: distReady ? "已找到 dist/index.html。" : "尚未找到 dist/index.html，请先执行 pnpm run build。" },
      { id: "state-directory", label: "状态目录", status: stateReady ? "passed" : "attention", detail: stateReady ? "状态目录可用，首次运行会自动创建缺失文件。" : "状态目录尚未创建，首次运行时会自动初始化。" },
      { id: "state-schema", label: "状态格式", status: "passed", detail: storage.migratedFromVersion === undefined ? `状态格式 v${storage.schemaVersion} 已就绪。` : `已从 v${storage.migratedFromVersion} 升级到 v${storage.schemaVersion}，原始快照已保留。` },
      { id: "browser-runtime", label: "浏览器验收", status: browser.status === "ready" ? "passed" : "attention", detail: browser.detail, ...(browser.installCommand ? { action: browser.installCommand } : {}) }
    ] as const;
    return response.json({ version: 1, status: checks.every((check) => check.status === "passed") ? "ready" : "attention", checks });
  });
  app.get("/api/workspace/backup", (_request, response) => { try { const backup = service.backupWorkspaceResources(); response.setHeader("Content-Type", "application/json; charset=utf-8"); response.setHeader("Content-Disposition", `attachment; filename*=UTF-8''specpilot-workspace-resources.specpilot-workspace.json`); return response.send(`${JSON.stringify(backup, null, 2)}\n`); } catch (error) { return runtimeError(response, error); } });
  app.post("/api/workspace/import", workspaceResourceUpload.single("backup"), (request, response) => { if (!request.file) return response.status(400).json({ code: "WORKSPACE_BACKUP_REQUIRED", message: "请选择工作区资源包" }); secureUploadedFile(request.file); try { const result = service.importWorkspaceResources(JSON.parse(readFileSync(request.file.path, "utf8"))); return response.status(201).json(result); } catch (error) { return response.status(400).json({ code: "WORKSPACE_IMPORT_INVALID", message: error instanceof Error ? error.message : "工作区资源包导入失败" }); } finally { removeUploadedFile(request.file); } });

  app.get("/api/official-materials", (_request, response) => response.json({ materials: service.officialMaterials() }));
  app.get("/api/official-materials/:materialId/files/*", (request, response) => { const material = service.downloadOfficialMaterial(request.params.materialId, resourceFilePath(request)); if (!material) return response.status(404).json({ code: "OFFICIAL_MATERIAL_FILE_NOT_FOUND", message: "官方素材文件不存在" }); response.setHeader("Content-Type", material.mimeType); response.setHeader("Content-Disposition", `${request.query.inline === "1" || isBrowserRenderableMaterialType(material.mimeType) ? "inline" : "attachment"}; filename="${encodeURIComponent(material.name)}"`); return response.send(material.content); });
  app.get("/api/official-materials/:materialId/download", (request, response) => { const material = service.downloadOfficialMaterial(request.params.materialId); if (!material) return response.status(404).json({ code: "OFFICIAL_MATERIAL_NOT_FOUND", message: "官方素材不存在" }); response.setHeader("Content-Type", material.mimeType); response.setHeader("Content-Disposition", `${request.query.inline === "1" ? "inline" : "attachment"}; filename="${encodeURIComponent(material.name)}"`); return response.send(material.content); });
  app.post("/api/projects/:id/official-materials/:materialId/link", (request, response) => { const parsed = officialMaterialLinkInput.safeParse(request.body || {}); if (!parsed.success) return response.status(400).json({ code: "INVALID_OFFICIAL_MATERIAL_LINK", message: "官方素材引用参数不正确" }); const project = service.linkOfficialMaterial(request.params.id, request.params.materialId, parsed.data.purpose, parsed.data.filePaths); return project ? response.status(201).json(project) : response.status(404).json({ code: "OFFICIAL_MATERIAL_NOT_FOUND", message: "项目、内置素材或所选文件不存在" }); });

  app.get("/api/design-systems", (_request, response) => response.json({ designSystems: service.designSystems() }));
  app.post("/api/projects/:id/design-systems/generate", async (request, response) => { try { const designSystem = await service.generateDesignSystem(request.params.id); return designSystem ? response.status(201).json(designSystem) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); } catch (error) { return runtimeError(response, error); } });
  app.put("/api/design-systems/:designSystemId", (request, response) => { const parsed = designSystemInput.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: "INVALID_DESIGN_SYSTEM", message: "设计体系草稿内容不完整" }); const designSystem = service.updateDesignSystem(request.params.designSystemId, parsed.data); return designSystem ? response.json(designSystem) : response.status(409).json({ code: "DESIGN_SYSTEM_NOT_EDITABLE", message: "设计体系不存在或已经发布" }); });
  app.post("/api/design-systems/:designSystemId/publish", (request, response) => { const designSystem = service.publishDesignSystem(request.params.designSystemId); return designSystem ? response.json(designSystem) : response.status(404).json({ code: "DESIGN_SYSTEM_NOT_FOUND", message: "设计体系不存在" }); });
  app.delete("/api/design-systems/:designSystemId", (request, response) => { const removed = service.removeDesignSystem(request.params.designSystemId); return removed ? response.json(removed) : response.status(409).json({ code: "DESIGN_SYSTEM_NOT_DELETABLE", message: "设计体系不存在或已经发布" }); });
  app.get("/api/design-systems/:designSystemId/files/*", (request, response) => { const file = service.downloadDesignSystemFile(request.params.designSystemId, resourceFilePath(request)); if (!file) return response.status(404).json({ code: "DESIGN_SYSTEM_FILE_NOT_FOUND", message: "设计体系文件不存在" }); response.setHeader("Content-Type", file.mimeType); response.setHeader("Content-Disposition", `${request.query.inline === "1" ? "inline" : "attachment"}; filename="${encodeURIComponent(file.name)}"`); return response.send(file.content); });
  app.post("/api/projects/:id/design-systems/:designSystemId/link", (request, response) => { const project = service.linkDesignSystem(request.params.id, request.params.designSystemId); return project ? response.status(201).json(project) : response.status(404).json({ code: "DESIGN_SYSTEM_NOT_AVAILABLE", message: "项目或已发布设计体系不存在" }); });

  app.get("/api/project-templates", (_request, response) => response.json({ templates: service.projectTemplates() }));
  app.get("/api/company-templates", (_request, response) => response.json({ templates: service.companyTemplates() }));
  app.post("/api/company-templates", (request, response) => { const parsed = companyTemplateInput.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: "COMPANY_TEMPLATE_INVALID", message: "公司模板文件或沿用规则不正确" }); try { return response.status(201).json(service.saveCompanyTemplate(parsed.data)); } catch (error) { return runtimeError(response, error); } });
  app.delete("/api/company-templates/:templateId", (request, response) => { const removed = service.removeCompanyTemplate(request.params.templateId); return removed ? response.json(removed) : response.status(404).json({ code: "COMPANY_TEMPLATE_NOT_FOUND", message: "公司模板不存在" }); });
  app.get("/api/projects/:id/company-template/files/*", (request, response) => { const template = service.get(request.params.id)?.companyTemplate; const file = template?.files.find((item) => item.path === resourceFilePath(request)); if (!file) return response.status(404).json({ code: "COMPANY_TEMPLATE_FILE_NOT_FOUND", message: "项目模板文件不存在" }); response.setHeader("Content-Type", file.mimeType); response.setHeader("X-Content-Type-Options", "nosniff"); response.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'"); response.setHeader("Content-Disposition", `${request.query.inline === "1" ? "inline" : "attachment"}; filename="${encodeURIComponent(file.label)}"`); return response.send(Buffer.from(file.content, file.encoding || "utf8")); });
  app.get("/api/projects/:id/project-template-readiness", (request, response) => { const readiness = service.projectTemplateReadiness(request.params.id); return readiness.reason === "项目不存在" ? response.status(404).json(readiness) : response.json(readiness); });
  app.post("/api/projects/:id/project-templates/generate", async (request, response) => { try { const template = await service.generateProjectTemplate(request.params.id); return template ? response.status(201).json(template) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); } catch (error) { return runtimeError(response, error); } });
  app.put("/api/project-templates/:templateId", (request, response) => { const parsed = projectTemplateInput.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: "INVALID_PROJECT_TEMPLATE", message: "项目模板草稿内容不完整" }); const template = service.updateProjectTemplate(request.params.templateId, parsed.data); return template ? response.json(template) : response.status(409).json({ code: "PROJECT_TEMPLATE_NOT_EDITABLE", message: "项目模板不存在或已经发布" }); });
  app.post("/api/project-templates/:templateId/publish", (request, response) => { const template = service.publishProjectTemplate(request.params.templateId); return template ? response.json(template) : response.status(404).json({ code: "PROJECT_TEMPLATE_NOT_FOUND", message: "项目模板不存在" }); });
  app.delete("/api/project-templates/:templateId", (request, response) => { const removed = service.removeProjectTemplate(request.params.templateId); return removed ? response.json(removed) : response.status(409).json({ code: "PROJECT_TEMPLATE_NOT_DELETABLE", message: "项目模板不存在或已经发布" }); });

  app.get("/api/prototype-starters", (_request, response) => response.json({ starters: service.prototypeStarters() }));
  app.get("/api/projects/:id/prototype-starter-readiness", (request, response) => { const readiness = service.prototypeStarterReadiness(request.params.id); return readiness.reason === "项目没有可运行原型制品" ? response.status(404).json(readiness) : response.json(readiness); });
  app.post("/api/projects/:id/prototype-starters", (request, response) => { try { const starter = service.createPrototypeStarter(request.params.id); return starter ? response.status(201).json(starter) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); } catch (error) { return runtimeError(response, error); } });
  app.put("/api/prototype-starters/:starterId", (request, response) => { const parsed = prototypeStarterInput.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: "INVALID_PROTOTYPE_STARTER", message: "原型样板内容不完整" }); const starter = service.updatePrototypeStarter(request.params.starterId, parsed.data); return starter ? response.json(starter) : response.status(409).json({ code: "PROTOTYPE_STARTER_NOT_EDITABLE", message: "原型样板不存在或已经发布" }); });
  app.post("/api/prototype-starters/:starterId/publish", (request, response) => { const starter = service.publishPrototypeStarter(request.params.starterId); return starter ? response.json(starter) : response.status(404).json({ code: "PROTOTYPE_STARTER_NOT_FOUND", message: "原型样板不存在" }); });
  app.delete("/api/prototype-starters/:starterId", (request, response) => { const removed = service.removePrototypeStarter(request.params.starterId); return removed ? response.json(removed) : response.status(409).json({ code: "PROTOTYPE_STARTER_NOT_DELETABLE", message: "原型样板不存在或已经发布" }); });
  app.get("/api/prototype-starters/:starterId/files/*", (request, response) => { const file = service.downloadPrototypeStarterFile(request.params.starterId, resourceFilePath(request)); if (!file) return response.status(404).json({ code: "PROTOTYPE_STARTER_FILE_NOT_FOUND", message: "原型样板文件不存在" }); response.setHeader("Content-Type", file.mimeType); response.setHeader("Content-Disposition", `${request.query.inline === "1" ? "inline" : "attachment"}; filename="${encodeURIComponent(file.name)}"`); return response.send(file.content); });

  app.get("/api/materials", (_request, response) => response.json({ materials: service.workspaceMaterials() }));
  app.post("/api/materials", (request, response) => { const parsed = projectMaterialInput.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: "INVALID_WORKSPACE_MATERIAL", message: "工作区素材内容不完整" }); return response.status(201).json(service.addWorkspaceMaterial(parsed.data)); });
  app.post("/api/materials/upload", workspaceMaterialUpload.single("file"), (request, response) => { if (!request.file) return response.status(400).json({ code: "MATERIAL_FILE_REQUIRED", message: "请选择一个素材文件" }); const parsed = projectMaterialUploadInput.safeParse(request.body); if (!parsed.success) { removeUploadedFile(request.file); return response.status(400).json({ code: "INVALID_WORKSPACE_MATERIAL", message: "工作区素材类型不正确" }); } const material = service.addUploadedWorkspaceMaterial({ type: parsed.data.type, purpose: parsed.data.purpose, sourceKind: parsed.data.sourceKind, label: request.file.originalname, name: request.file.originalname, size: request.file.size, mimeType: request.file.mimetype }, uploadedStorageKey(request.file)); return material ? response.status(201).json(material) : response.status(500).json({ code: "MATERIAL_SAVE_FAILED", message: "工作区素材保存失败" }); });
  app.get("/api/materials/storage", (_request, response) => response.json(service.workspaceMaterialStorageStats()));
  app.get("/api/materials/:materialId/references", (request, response) => { const references = service.workspaceMaterialReferences(request.params.materialId); return references ? response.json({ references }) : response.status(404).json({ code: "WORKSPACE_MATERIAL_NOT_FOUND", message: "工作区素材不存在" }); });
  app.get("/api/materials/:materialId/versions", (request, response) => { const versions = service.workspaceMaterialVersions(request.params.materialId); return versions ? response.json({ versions }) : response.status(404).json({ code: "WORKSPACE_MATERIAL_NOT_FOUND", message: "工作区素材不存在" }); });
  app.get("/api/materials/:materialId/compare", (request, response) => { const from = Number(request.query.from); const to = Number(request.query.to); if (!Number.isInteger(from) || from < 1 || !Number.isInteger(to) || to < 1) return response.status(400).json({ code: "INVALID_MATERIAL_VERSION", message: "素材版本不正确" }); const comparison = service.compareWorkspaceMaterialVersions(request.params.materialId, from, to); return comparison ? response.json(comparison) : response.status(404).json({ code: "WORKSPACE_MATERIAL_VERSION_NOT_FOUND", message: "工作区素材版本不存在或文件已丢失" }); });
  app.get("/api/materials/:materialId/versions/:version/download", (request, response) => { const version = Number(request.params.version); if (!Number.isInteger(version) || version < 1) return response.status(400).json({ code: "INVALID_MATERIAL_VERSION", message: "素材版本不正确" }); const material = service.downloadWorkspaceMaterial(request.params.materialId, version); if (!material) return response.status(404).json({ code: "WORKSPACE_MATERIAL_VERSION_NOT_FOUND", message: "工作区素材版本不存在" }); response.setHeader("Content-Type", material.mimeType); response.setHeader("Content-Disposition", `${request.query.inline === "1" ? "inline" : "attachment"}; filename="${encodeURIComponent(material.name)}"`); return response.send(material.content); });
  app.post("/api/materials/:materialId/versions/:version/restore", (request, response) => { const version = Number(request.params.version); if (!Number.isInteger(version) || version < 1) return response.status(400).json({ code: "INVALID_MATERIAL_VERSION", message: "素材版本不正确" }); try { const restored = service.restoreWorkspaceMaterialVersion(request.params.materialId, version); return restored ? response.json(restored) : response.status(404).json({ code: "WORKSPACE_MATERIAL_VERSION_NOT_FOUND", message: "工作区素材历史版本不存在" }); } catch { return response.status(404).json({ code: "WORKSPACE_MATERIAL_VERSION_NOT_FOUND", message: "工作区素材历史文件已丢失" }); } });
  app.delete("/api/materials/:materialId/versions/:version", (request, response) => { const version = Number(request.params.version); if (!Number.isInteger(version) || version < 1) return response.status(400).json({ code: "INVALID_MATERIAL_VERSION", message: "素材版本不正确" }); const removed = service.removeWorkspaceMaterialVersion(request.params.materialId, version); if (!removed) return response.status(404).json({ code: "WORKSPACE_MATERIAL_VERSION_NOT_FOUND", message: "工作区素材历史版本不存在" }); if ("code" in removed) return response.status(409).json({ code: "CURRENT_MATERIAL_VERSION", message: "当前版本需通过工作区素材删除操作处理" }); return response.json(removed); });
  app.get("/api/materials/:materialId/download", (request, response) => { const material = service.downloadWorkspaceMaterial(request.params.materialId); if (!material) return response.status(404).json({ code: "WORKSPACE_MATERIAL_FILE_NOT_FOUND", message: "工作区素材文件不存在" }); response.setHeader("Content-Type", material.mimeType); response.setHeader("Content-Disposition", `${request.query.inline === "1" ? "inline" : "attachment"}; filename="${encodeURIComponent(material.name)}"`); return response.send(material.content); });
  app.post("/api/projects/:id/materials/:materialId/link", (request, response) => { const parsed = workspaceMaterialLinkInput.safeParse(request.body || {}); if (!parsed.success) return response.status(400).json({ code: "INVALID_MATERIAL_LINK", message: "素材引用参数不正确" }); const project = service.linkWorkspaceMaterial(request.params.id, request.params.materialId, parsed.data.purpose); return project ? response.status(201).json(project) : response.status(404).json({ code: "WORKSPACE_MATERIAL_NOT_FOUND", message: "项目或工作区素材不存在" }); });
  app.delete("/api/materials/:materialId", (request, response) => { const removed = service.removeWorkspaceMaterial(request.params.materialId); if (!removed) return response.status(404).json({ code: "WORKSPACE_MATERIAL_NOT_FOUND", message: "工作区素材不存在" }); if ("code" in removed) { const references = removed.references || []; return response.status(409).json({ code: removed.code, message: `工作区素材被 ${references.length} 个项目引用`, references }); } return response.json(removed); });

  app.post("/api/projects/analyze", async (request, response) => {
    const parsed = projectInput.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ code: "INVALID_PROJECT_INPUT", message: "项目输入不完整", details: parsed.error.flatten() });
    try { return response.status(201).json(await service.analyze(parsed.data)); } catch (error) { return runtimeError(response, error); }
  });

  app.post("/api/projects", async (request, response) => {
    const parsed = proposalInput.safeParse(request.body);
    if (!parsed.success || !parsed.data.idea.trim()) return response.status(400).json({ code: "INVALID_PROJECT_INPUT", message: "请填写项目需求并检查所附资料。" });
    try {
      const { starterId, ...input } = parsed.data;
      if (input.nativeWorkspace) {
        input.agentWorkspace = true;
        input.nativeWorkspace = await supportsNativeWorkspace(service.settings());
      }
      const starter = starterId ? service.prototypeGenerationOptions().starters.find(item => item.id === starterId) : undefined;
      if (starterId && (!starter || input.companyTemplateId)) return response.status(400).json({ message: "请选择一个可用的原型样板" });
      return response.status(201).json(await service.createProposalProject({ ...input, ...(starter ? { selectedStarter: { id: starter.id, label: starter.label } } : {}) }));
    } catch (error) { return runtimeError(response, error); }
  });

  app.post("/api/projects/:id/deliverables", async (request, response) => {
    // The planning service owns conflicts between two planning requests.
    if (rejectWorkspaceConflict(request.params.id, response, false)) return;
    const parsed = z.object({ runId: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/).optional() }).safeParse(request.body ?? {});
    if (!parsed.success) return response.status(400).json({ code: "INVALID_PLANNING_RUN", message: "方案生成请求标识格式错误。" });
    try {
      const result = await service.generateAsync(request.params.id, parsed.data.runId);
      if (!result) return response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
      return response.json(result);
    } catch (error) {
      return runtimeError(response, error, publicPlanningFailure(error));
    }
  });
  app.get("/api/projects/:id/deliverables/progress", (request, response) => {
    response.set("Cache-Control", "no-store");
    if (!service.get(request.params.id)) return response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
    return response.json({ run: service.planningProgress(request.params.id) });
  });
  app.get("/api/prototype-resources", (request, response) => response.json(service.prototypeGenerationOptions(typeof request.query.projectId === "string" ? request.query.projectId : undefined)));
  app.put("/api/projects/:id/delivery-profile", (request, response) => {
    const parsed = deliveryProfileSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ code: "INVALID_DELIVERY_PROFILE", message: "交付设置不匹配：方案可暂不确定技术形态，界面原型需要用户界面，准备开发需要至少一种形态；请检查选择和排除范围。" });
    try {
      const project = service.updateDeliveryProfile(request.params.id, parsed.data);
      return project ? response.json(project) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
    } catch (error) { return runtimeError(response, error); }
  });

  app.post("/api/projects/:id/prototype/generate", async (request, response) => {
    if (rejectWorkspaceConflict(request.params.id, response)) return;
    const parsed = prototypeGenerationInput.safeParse(request.body || {});
    if (!parsed.success) return response.status(400).json({ code: "INVALID_PROTOTYPE_GENERATION_INPUT", message: "原型样板选择不完整", details: parsed.error.flatten() });
    try {
      const result = await service.generatePrototype(request.params.id, parsed.data);
      return result ? response.status(201).json(result) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
    } catch (error) { return runtimeError(response, error); }
  });
  function startPrototypeGenerationJob(response: express.Response, projectId: string, input: z.infer<typeof prototypeGenerationInput>, retryOf?: string) {
    const project = service.get(projectId);
    if (!project) return response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
    const issue = prototypeScopeIssue(project);
    if (issue) return response.status(409).json(issue);
    const running = [...prototypeGenerationJobs.values()].find(job => job.projectId === projectId && ["queued", "running"].includes(job.status));
    if (running) return response.status(409).json({ code: "PROTOTYPE_GENERATION_RUNNING", message: "当前项目已有原型生成任务", job: publicGenerationJob(running) });
    if (rejectWorkspaceConflict(projectId, response)) return;
    return response.status(202).json({ job: publicGenerationJob(generationJobs.start(projectId, input, retryOf)) });
  }

  app.post("/api/projects/:id/turns", async (request, response) => {
    const input = z.object({ message: z.string().trim().min(1).max(50000), viewed: memoryTarget.optional(), clientRequestId: z.string().uuid().optional(), starterId: z.string().trim().min(1).max(200).optional() }).safeParse(request.body);
    if (!input.success) return response.status(400).json({ message: "请检查项目消息" });
    const controller = new AbortController();
    const close = () => controller.abort();
    response.once("close", close);
    try {
      const id = request.params.id;
      if (conversations.store.activeForProject(id)) return response.status(409).json({ message: "当前对话正在运行。" });
      if (rejectWorkspaceConflict(id, response)) return;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(240000)]);
      const starter = input.data.starterId ? service.prototypeGenerationOptions().starters.find(s => s.id === input.data.starterId) : undefined;
      if (input.data.starterId && !starter) return response.status(409).json({ message: "先前选择的样板已不可用，请重新选择。" });
      const result = await service.runWorkbenchTurn(id, input.data.message, input.data.viewed, signal, starter && { id: starter.id, label: starter.label }, input.data.clientRequestId);
      if (result.kind === "revise") {
        if (rejectWorkspaceConflict(id, response)) return;
        const revised = await service.revise(id, result.instruction, false, result.target, "target-only", undefined, input.data.message, undefined, signal);
        if (!revised) return response.status(404).json({ message: "目标成果已变化" });
        return response.json({ ...revised, project: service.get(id), targetId: result.target.deliverableId });
      }
      if (result.prototypeInput) {
        if (rejectWorkspaceConflict(id, response)) return;
        const job = generationJobs.start(id, result.prototypeInput);
        return response.status(202).json({ ...result, job: publicGenerationJob(job) });
      }
      return response.json(result);
    } catch (error) { return runtimeError(response, error); }
    finally { response.off("close", close); }
  });

  app.post("/api/projects/:id/prototype/generate/async", (request, response) => {
    const parsed = prototypeGenerationInput.safeParse(request.body || {});
    if (!parsed.success) return response.status(400).json({ code: "INVALID_PROTOTYPE_GENERATION_INPUT", message: "原型样板选择不完整" });
    return startPrototypeGenerationJob(response, request.params.id, parsed.data);
  });
  app.get("/api/projects/:id/prototype/generate/active", (request, response) => {
    if (!service.get(request.params.id)) return response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
    const job = [...prototypeGenerationJobs.values()].find(item => item.projectId === request.params.id && ["queued", "running"].includes(item.status));
    return response.json({ job: job ? publicGenerationJob(job) : null });
  });
  app.get("/api/projects/:id/prototype/generate/jobs/:jobId", (request, response) => {
    const job = prototypeGenerationJobs.get(request.params.jobId);
    if (!job || job.projectId !== request.params.id) return response.status(404).json({ code: "PROTOTYPE_GENERATION_JOB_NOT_FOUND", message: "原型生成任务不存在" });
    return response.json({ job: publicGenerationJob(job) });
  });
  app.post("/api/projects/:id/prototype/generate/jobs/:jobId/cancel", (request, response) => {
    const job = prototypeGenerationJobs.get(request.params.jobId);
    if (!job || job.projectId !== request.params.id) return response.status(404).json({ code: "PROTOTYPE_GENERATION_JOB_NOT_FOUND", message: "原型生成任务不存在" });
    if (!["queued", "running"].includes(job.status)) return response.json({ job: publicGenerationJob(job) });
    generationJobs.cancel(job);
    return response.json({ job: publicGenerationJob(job) });
  });
  app.post("/api/projects/:id/prototype/generate/jobs/:jobId/retry", (request, response) => {
    const previous = prototypeGenerationJobs.get(request.params.jobId);
    if (!previous || previous.projectId !== request.params.id) return response.status(404).json({ code: "PROTOTYPE_GENERATION_JOB_NOT_FOUND", message: "原型生成任务不存在" });
    if (["queued", "running"].includes(previous.status)) return response.status(409).json({ code: "PROTOTYPE_GENERATION_RUNNING", message: "当前原型生成任务仍在运行", job: publicGenerationJob(previous) });
    if (previous.status === "completed") return response.status(409).json({ code: "PROTOTYPE_GENERATION_ALREADY_COMPLETED", message: "已完成的原型生成任务不需要重试", job: publicGenerationJob(previous) });
    return startPrototypeGenerationJob(response, request.params.id, previous.input, previous.id);
  });
  app.post("/api/projects/:id/prototype/generate/jobs/:jobId/recover", (request, response) => {
    const job = prototypeGenerationJobs.get(request.params.jobId);
    if (job && job.projectId !== request.params.id) return response.status(404).json({ code: "PROTOTYPE_GENERATION_JOB_NOT_FOUND", message: "原型生成任务不存在" });
    try {
      const workspaceParam = typeof request.body?.workspace === "string" && request.body.workspace.trim() ? request.body.workspace.trim() : job?.workspace;
      const recovered = service.recoverPrototypeGeneration(request.params.id, workspaceParam);
      return recovered ? response.status(201).json(recovered) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
    } catch (error) { return runtimeError(response, error); }
  });
  app.post("/api/projects/:id/deliverables/prototype/variant", (request, response) => {
    const parsed = prototypeVariantInput.safeParse(request.body || {});
    if (!parsed.success) return response.status(400).json({ code: "INVALID_PROTOTYPE_VARIANT", message: "原型方案选择不完整" });
    try {
      const result = service.selectPrototypeVariant(request.params.id, parsed.data.variantId);
      return result ? response.json(result) : response.status(409).json({ code: "PROTOTYPE_VARIANT_NOT_FOUND", message: "原型候选方案不存在" });
    } catch (error) { return runtimeError(response, error); }
  });

  app.get("/api/projects/:id/prototype/repair/jobs", (request, response) => {
    if (!service.get(request.params.id)) return response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
    return response.json({ jobs: service.prototypeRepairJobs(request.params.id) });
  });
  app.post("/api/projects/:id/prototype/repair/jobs/:jobId/recover", (request, response) => {
    if (rejectWorkspaceConflict(request.params.id, response)) return;
    try {
      const recovered = service.recoverPrototypeRepair(request.params.id, request.params.jobId);
      return recovered ? response.status(201).json(recovered) : response.status(404).json({ code: "PROTOTYPE_REPAIR_JOB_NOT_FOUND", message: "修复任务不存在" });
    } catch (error) { return runtimeError(response, error); }
  });
  app.post("/api/projects/:id/prototype/review/async", async (request, response) => {
    const parsed = z.object({ version: z.number().int().positive() }).strict().safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ code: "INVALID_PROTOTYPE_REVIEW", message: "请指定当前原型版本" });
    try {
      const job = await service.startPrototypeVisualReview(request.params.id, parsed.data.version);
      return job ? response.status(202).json({ job }) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
    } catch (error) { return runtimeError(response, error); }
  });
  app.post("/api/projects/:id/prototype/repair/async", async (request, response) => {
    if (rejectWorkspaceConflict(request.params.id, response)) return;
    const parsed = prototypeRepairInput.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ code: "INVALID_PROTOTYPE_REPAIR", message: "修复版本或所选问题不完整" });
    try {
      const job = await service.startPrototypeRepair(request.params.id, parsed.data);
      return job ? response.status(202).json({ job }) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
    } catch (error) { return runtimeError(response, error); }
  });
  app.post("/api/projects/:id/prototype/repair", async (request, response) => {
    if (rejectWorkspaceConflict(request.params.id, response)) return;
    const parsed = prototypeRepairInput.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ code: "INVALID_PROTOTYPE_REPAIR", message: "修复版本或所选问题不完整" });
    try {
      const result = await service.repairPrototype(request.params.id, parsed.data);
      return result ? response.status(201).json(result) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
    } catch (error) { return runtimeError(response, error); }
  });

  app.get("/api/projects", (_request, response) => response.json({ projects: service.listSummaries() }));
  app.post("/api/projects/import", projectBackupUpload.single("backup"), (request, response) => {
    if (!request.file) return response.status(400).json({ code: "PROJECT_BACKUP_REQUIRED", message: "请选择项目备份文件" });
    secureUploadedFile(request.file);
    try {
      const project = service.importProjectBackup(JSON.parse(readFileSync(request.file.path, "utf8")));
      return response.status(201).json(project);
    } catch (error) {
      return response.status(400).json({ code: "INVALID_PROJECT_BACKUP", message: error instanceof Error ? error.message : "项目备份导入失败" });
    } finally {
      removeUploadedFile(request.file);
    }
  });
  app.get("/api/projects/:id", (request, response) => { const project = service.get(request.params.id); return project ? response.json(project) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); });
  app.get("/api/projects/:id/improvement-runs", (request, response) => { const project = service.get(request.params.id); return project ? response.json({ runs: service.improvementRuns(request.params.id) }) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); });
  app.get("/api/projects/:id/improvement-runs/:runId", (request, response) => { const project = service.get(request.params.id); if (!project) return response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); const run = service.improvementRun(request.params.id, request.params.runId); return run ? response.json({ run }) : response.status(404).json({ code: "IMPROVEMENT_RUN_NOT_FOUND", message: "改进轮次不存在" }); });
  app.get("/api/projects/:id/truth", (request, response) => { const truth = service.projectTruth(request.params.id); return truth ? response.json(truth) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); });
  app.get("/api/projects/:id/traceability", (request, response) => { const traceability = service.projectTraceability(request.params.id); return traceability ? response.json(traceability) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); });
  app.get("/api/projects/:id/verification-impact", (request, response) => { const impact = service.projectVerificationImpact(request.params.id); return impact ? response.json(impact) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); });
  app.post("/api/projects/:id/verification-impact", (request, response) => { const parsed = verificationImpactInput.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: "INVALID_VERIFICATION_IMPACT_INPUT", message: "变更文件列表格式不正确" }); const impact = service.projectVerificationImpact(request.params.id, parsed.data.changedFiles); return impact ? response.json(impact) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); });
  app.get("/api/projects/:id/evaluation", (request, response) => { const evaluation = service.projectEvaluation(request.params.id); return evaluation ? response.json(evaluation) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); });
  app.get("/api/projects/:id/acceptance-audit", (request, response) => { const audit = service.projectAcceptanceAudit(request.params.id); return audit ? response.json(audit) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); });
  app.post("/api/projects/:id/deliverables/task/rebuild", async (request, response) => {
    const parsed = taskPackageRebuildInput.safeParse(request.body || {});
    if (!parsed.success) return response.status(400).json({ code: "INVALID_TASK_PACKAGE_REBUILD", message: "任务包重建参数不正确" });
    try {
      const result = await service.rebuildTaskPackage(request.params.id, parsed.data.prototypeVersion);
      return result ? response.status(201).json(result) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
    } catch (error) { return runtimeError(response, error); }
  });
  app.get("/api/projects/:id/release-readiness", async (request, response) => { const readiness = await service.projectReleaseReadiness(request.params.id); return readiness ? response.json(readiness) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); });
  app.get("/api/projects/:id/backup", (request, response) => { try { const backup = service.backupProject(request.params.id); if (!backup) return response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); response.setHeader("Content-Type", "application/json; charset=utf-8"); response.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(projectBackupFileName(backup.project.name))}`); return response.send(`${JSON.stringify(backup, null, 2)}\n`); } catch (error) { return runtimeError(response, error); } });
  app.patch("/api/projects/:id", (request, response) => { const parsed = projectRenameInput.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: "INVALID_PROJECT_NAME", message: "项目名称需为 1 到 80 个字符" }); const project = service.renameProject(request.params.id, parsed.data.name); return project ? response.json(project) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); });
  app.delete("/api/projects/:id", (request, response) => { const result = service.removeProject(request.params.id); return result ? response.json(result) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); });
  app.post("/api/projects/:id/materials", (request, response) => { const parsed = projectMaterialInput.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: "INVALID_PROJECT_MATERIAL", message: "项目素材内容不完整" }); const project = service.addProjectMaterial(request.params.id, parsed.data); return project ? response.status(201).json(project) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); });
  app.post("/api/projects/:id/materials/upload", (request, response, next) => service.get(String(request.params.id)) ? next() : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }), projectMaterialUpload.single("file"), (request, response) => {
    if (!request.file) return response.status(400).json({ code: "MATERIAL_FILE_REQUIRED", message: "请选择一个素材文件" });
    const parsed = projectMaterialUploadInput.safeParse(request.body);
    if (!parsed.success) { removeUploadedFile(request.file); return response.status(400).json({ code: "INVALID_PROJECT_MATERIAL", message: "素材类型不正确" }); }
    const project = service.addUploadedProjectMaterial(String(request.params.id), { type: parsed.data.type, purpose: parsed.data.purpose, sourceKind: parsed.data.sourceKind, label: request.file.originalname, name: request.file.originalname, size: request.file.size, mimeType: request.file.mimetype }, uploadedStorageKey(request.file));
    return project ? response.status(201).json(project) : response.status(500).json({ code: "MATERIAL_SAVE_FAILED", message: "素材保存失败" });
  });
  app.get("/api/projects/:id/materials/storage", (request, response) => { const stats = service.projectMaterialStorageStats(request.params.id); return stats ? response.json(stats) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); });
  app.put("/api/projects/:id/materials/:materialId/image-mapping", (request, response) => {
    try {
      const project = service.updateProjectImageMapping(request.params.id, request.params.materialId, request.body?.mapping);
      return project ? response.json(project) : response.status(404).json({ code: "MATERIAL_NOT_FOUND", message: "项目素材不存在" });
    } catch (error) { return runtimeError(response, error); }
  });
  app.get("/api/projects/:id/materials/:materialId/references", (request, response) => { const references = service.materialTaskReferences(request.params.id, request.params.materialId); return references ? response.json({ references }) : response.status(404).json({ code: "MATERIAL_NOT_FOUND", message: "项目素材不存在" }); });
  app.get("/api/projects/:id/materials/:materialId/versions", (request, response) => { const versions = service.projectMaterialVersions(request.params.id, request.params.materialId); return versions ? response.json({ versions }) : response.status(404).json({ code: "MATERIAL_NOT_FOUND", message: "项目素材不存在" }); });
  app.get("/api/projects/:id/materials/:materialId/compare", (request, response) => { const from = Number(request.query.from); const to = Number(request.query.to); if (!Number.isInteger(from) || from < 1 || !Number.isInteger(to) || to < 1) return response.status(400).json({ code: "INVALID_MATERIAL_VERSION", message: "素材版本不正确" }); const comparison = service.compareProjectMaterialVersions(request.params.id, request.params.materialId, from, to); return comparison ? response.json(comparison) : response.status(404).json({ code: "MATERIAL_VERSION_NOT_FOUND", message: "素材版本不存在或文件已丢失" }); });
  app.get("/api/projects/:id/materials/:materialId/versions/:version/download", (request, response) => { const version = Number(request.params.version); if (!Number.isInteger(version) || version < 1) return response.status(400).json({ code: "INVALID_MATERIAL_VERSION", message: "素材版本不正确" }); const material = service.downloadProjectMaterialVersion(request.params.id, request.params.materialId, version); if (!material) return response.status(404).json({ code: "MATERIAL_VERSION_NOT_FOUND", message: "素材版本不存在" }); response.setHeader("Content-Type", material.mimeType); response.setHeader("Content-Disposition", `${request.query.inline === "1" ? "inline" : "attachment"}; filename="${encodeURIComponent(material.name)}"`); return response.send(material.content); });
  app.post("/api/projects/:id/materials/:materialId/versions/:version/restore", (request, response) => { const version = Number(request.params.version); if (!Number.isInteger(version) || version < 1) return response.status(400).json({ code: "INVALID_MATERIAL_VERSION", message: "素材版本不正确" }); const restored = service.restoreProjectMaterialVersion(request.params.id, request.params.materialId, version); return restored ? response.json(restored) : response.status(404).json({ code: "MATERIAL_VERSION_NOT_FOUND", message: "历史版本不存在或文件已丢失" }); });
  app.delete("/api/projects/:id/materials/:materialId/versions/:version", (request, response) => { const version = Number(request.params.version); if (!Number.isInteger(version) || version < 1) return response.status(400).json({ code: "INVALID_MATERIAL_VERSION", message: "素材版本不正确" }); const removed = service.removeProjectMaterialVersion(request.params.id, request.params.materialId, version); if (!removed) return response.status(404).json({ code: "MATERIAL_VERSION_NOT_FOUND", message: "历史版本不存在" }); if ("code" in removed) return response.status(409).json({ code: "CURRENT_MATERIAL_VERSION", message: "当前版本需通过素材删除操作处理" }); return response.json(removed); });
  app.delete("/api/projects/:id/materials/:materialId", (request, response) => { const references = service.materialTaskReferences(request.params.id, request.params.materialId); if (references === undefined) return response.status(404).json({ code: "MATERIAL_NOT_FOUND", message: "项目素材不存在" }); if (references.length > 0 && request.query.force !== "1") return response.status(409).json({ code: "MATERIAL_IN_USE", message: `素材被 ${references.length} 个任务引用`, references }); const project = service.removeProjectMaterial(request.params.id, request.params.materialId); return project ? response.json(project) : response.status(404).json({ code: "MATERIAL_NOT_FOUND", message: "项目素材不存在" }); });
  app.get("/api/projects/:id/materials/:materialId/download", (request, response) => { const material = service.downloadProjectMaterial(request.params.id, request.params.materialId); if (!material) return response.status(404).json({ code: "MATERIAL_FILE_NOT_FOUND", message: "素材文件不存在" }); response.setHeader("Content-Type", material.mimeType); response.setHeader("Content-Disposition", `${request.query.inline === "1" ? "inline" : "attachment"}; filename="${encodeURIComponent(material.name)}"`); return response.send(material.content); });
  app.get("/api/projects/:id/materials/:materialId/files/*", (request, response) => { const material = service.downloadProjectMaterialFile(request.params.id, request.params.materialId, resourceFilePath(request)); if (!material) return response.status(404).json({ code: "MATERIAL_RESOURCE_FILE_NOT_FOUND", message: "项目素材资源文件不存在" }); response.setHeader("Content-Type", material.mimeType); response.setHeader("Content-Disposition", `${request.query.inline === "1" ? "inline" : "attachment"}; filename="${encodeURIComponent(material.name)}"`); return response.send(material.content); });
  app.get("/api/projects/:id/deliverables", (request, response) => { const project = service.get(request.params.id); return project ? response.json({ deliverables: service.getDeliverables(request.params.id) || [] }) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); });
  app.get("/api/projects/:id/deliverables/prototype/quality", (request, response) => { const quality = service.prototypeQuality(request.params.id); return quality ? response.json(quality) : response.status(404).json({ code: "PROTOTYPE_NOT_FOUND", message: "原型制品不存在" }); });
  app.get("/api/projects/:id/deliverables/prototype/versions/:version/artifact/files/*", (request, response) => { const version = Number(request.params.version); if (!Number.isInteger(version) || version < 1) return response.status(400).json({ code: "INVALID_DELIVERABLE_VERSION", message: "原型版本号无效" }); const file = service.downloadPrototypeArtifactFile(request.params.id, resourceFilePath(request), version); if (!file) return response.status(404).json({ code: "PROTOTYPE_ARTIFACT_FILE_NOT_FOUND", message: "原型制品文件不存在" }); const download = request.query.download === "1"; response.setHeader("Content-Type", file.mimeType); response.setHeader("Content-Disposition", `${download ? "attachment" : "inline"}; filename="${encodeURIComponent(file.name)}"`); response.setHeader("X-Content-Type-Options", "nosniff"); if (!download && file.mimeType === "text/html") return response.send(injectPrototypeRuntime(file.content.toString("utf8"))); return response.send(file.content); });
  app.get("/api/projects/:id/deliverables/prototype/artifact/files/*", (request, response) => { const file = service.downloadPrototypeArtifactFile(request.params.id, resourceFilePath(request)); if (!file) return response.status(404).json({ code: "PROTOTYPE_ARTIFACT_FILE_NOT_FOUND", message: "原型制品文件不存在" }); const download = request.query.download === "1"; response.setHeader("Content-Type", file.mimeType); response.setHeader("Content-Disposition", `${download ? "attachment" : "inline"}; filename="${encodeURIComponent(file.name)}"`); response.setHeader("X-Content-Type-Options", "nosniff"); if (!download && file.mimeType === "text/html") return response.send(injectPrototypeRuntime(file.content.toString("utf8"))); return response.send(file.content); });
  app.get("/api/projects/:id/agent/tasks/:taskId/prototype/files/*", (request, response) => { const file = service.downloadAgentTaskPrototypeFile(request.params.id, request.params.taskId, resourceFilePath(request)); if (!file) return response.status(404).json({ code: "TASK_PROTOTYPE_FILE_NOT_FOUND", message: "任务冻结原型文件不存在" }); response.setHeader("Content-Type", file.mimeType); response.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(file.name)}"`); response.setHeader("X-Content-Type-Options", "nosniff"); response.setHeader("Cache-Control", "no-store"); if (file.mimeType === "text/html") return response.send(injectPrototypeRuntime(file.content.toString("utf8"))); return response.send(file.content); });
  app.put("/api/projects/:id/deliverables/:deliverableId", (request, response) => { const parsed = deliverableEditInput.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: "INVALID_DELIVERABLE", message: "交付物内容不完整" }); const updated = service.updateDeliverable(request.params.id, request.params.deliverableId as "prd" | "prototype" | "technical" | "plan" | "task", parsed.data); return updated ? response.json(updated) : response.status(404).json({ code: "DELIVERABLE_NOT_FOUND", message: "交付物不存在" }); });
  app.post("/api/projects/:id/deliverables/prototype/validate", (request, response) => { const parsed = prototypeValidationInput.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: "INVALID_PROTOTYPE_VALIDATION", message: "原型交互验收结果不完整" }); try { const updated = service.recordPrototypeValidation(request.params.id, parsed.data.version, parsed.data.results, parsed.data.checks, parsed.data.evidence); return updated ? response.json(updated) : response.status(404).json({ code: "PROTOTYPE_INTERACTION_CONTRACT_NOT_FOUND", message: "当前原型没有可执行的交互契约" }); } catch (error) { return runtimeError(response, error); } });
  app.put("/api/projects/:id/deliverables/prototype/interactions", (request, response) => { const parsed = prototypeContractInput.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: "INVALID_PROTOTYPE_CONTRACT", message: "原型交互契约格式不完整" }); try { const updated = service.updatePrototypeInteractionContract(request.params.id, parsed.data.version, parsed.data.interactions); return updated ? response.json(updated) : response.status(404).json({ code: "PROTOTYPE_INTERACTION_CONTRACT_NOT_FOUND", message: "当前原型不存在" }); } catch (error) { return runtimeError(response, error); } });
  app.put("/api/projects/:id/deliverables/prototype/visual-base", (request, response) => { const parsed = prototypeVisualBaseInput.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: "INVALID_PROTOTYPE_VISUAL_BASE", message: "视觉基座参数不完整" }); try { const updated = service.adoptPrototypeVisualBase(request.params.id, parsed.data.version, parsed.data.source, parsed.data.resourceId); return updated ? response.json(updated) : response.status(404).json({ code: "PROTOTYPE_NOT_FOUND", message: "当前原型不存在" }); } catch (error) { return runtimeError(response, error); } });
  app.post("/api/projects/:id/deliverables/:deliverableId/approve", (request, response) => {
    const parsed = z.object({ version: z.number().int().positive().optional() }).strict().safeParse(request.body ?? {});
    if (!parsed.success) return response.status(400).json({ code: "INVALID_APPROVAL_INPUT", message: "批准版本号无效" });
    try {
      const updated = service.approveDeliverable(request.params.id, request.params.deliverableId as "prd" | "prototype" | "technical" | "plan" | "task", parsed.data.version);
      return updated ? response.json(updated) : response.status(404).json({ code: "DELIVERABLE_NOT_FOUND", message: "交付物不存在" });
    } catch (error) { return runtimeError(response, error); }
  });
  app.get("/api/projects/:id/deliverables/:deliverableId/markdown", (request, response) => {
    const input = request.query.version;
    let version: number | undefined;
    if (input !== undefined) {
      if (typeof input !== "string" || !/^[1-9][0-9]*$/u.test(input) || !Number.isSafeInteger(Number(input))) {
        return response.status(400).json({ code: "INVALID_DELIVERABLE_VERSION", message: "请指定正确的方案版本。" });
      }
      version = Number(input);
    }
    try {
      const file = service.documentMarkdownFile(request.params.id, request.params.deliverableId, version);
      if (!file) return response.status(404).json({ code: "DOCUMENT_FILE_NOT_FOUND", message: "此版本没有 Markdown 文档。" });
      response.setHeader("Content-Type", "text/markdown; charset=utf-8");
      response.setHeader("Content-Disposition", `attachment; filename="${file.kind}-v${file.version}.md"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`);
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.setHeader("Cache-Control", "no-store");
      return response.send(file.content);
    } catch (error) {
      return runtimeError(response, error, "读取此版本的方案文件失败。");
    }
  });
  app.get("/api/projects/:id/deliverables/:deliverableId/versions", (request, response) => { const versions = service.deliverableVersions(request.params.id, request.params.deliverableId as "prd" | "prototype" | "technical" | "plan" | "task"); return versions ? response.json({ versions }) : response.status(404).json({ code: "DELIVERABLE_NOT_FOUND", message: "交付物不存在" }); });
  app.get("/api/projects/:id/deliverables/:deliverableId/compare", (request, response) => { const from = Number(request.query.from); const to = Number(request.query.to); if (!Number.isInteger(from) || from < 1 || !Number.isInteger(to) || to < 1) return response.status(400).json({ code: "INVALID_DELIVERABLE_VERSION", message: "交付物版本不正确" }); const comparison = service.compareDeliverableVersions(request.params.id, request.params.deliverableId as "prd" | "prototype" | "technical" | "plan" | "task", from, to); return comparison ? response.json(comparison) : response.status(404).json({ code: "DELIVERABLE_VERSION_NOT_FOUND", message: "交付物版本不存在" }); });
  app.post("/api/projects/:id/deliverables/:deliverableId/versions/:version/restore", (request, response) => {
    const version = Number(request.params.version);
    const expected = request.body?.expectedCurrentVersion;
    if (!Number.isInteger(version) || version < 1 || (expected !== undefined && (!Number.isInteger(expected) || expected < 1))) {
      return response.status(400).json({ code: "INVALID_DELIVERABLE_VERSION", message: "交付物版本不正确" });
    }
    try {
      const restored = service.restoreDeliverableVersion(request.params.id, request.params.deliverableId as Deliverable["id"], version, expected);
      return restored ? response.json(restored) : response.status(404).json({ code: "DELIVERABLE_VERSION_NOT_FOUND", message: "历史版本不存在" });
    } catch (error) { return runtimeError(response, error); }
  });
  app.get("/api/projects/:id/deliverables/:deliverableId/comments", (request, response) => { const comments = service.deliverableComments(request.params.id, request.params.deliverableId as "prd" | "prototype" | "technical" | "plan" | "task"); return comments ? response.json({ comments }) : response.status(404).json({ code: "DELIVERABLE_NOT_FOUND", message: "交付物不存在" }); });
  app.post("/api/projects/:id/deliverables/:deliverableId/comments", (request, response) => { const parsed = deliverableCommentInput.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: "INVALID_DELIVERABLE_COMMENT", message: "评论内容不完整" }); const comment = service.addDeliverableComment(request.params.id, request.params.deliverableId as "prd" | "prototype" | "technical" | "plan" | "task", parsed.data.body); return comment ? response.status(201).json(comment) : response.status(404).json({ code: "DELIVERABLE_NOT_FOUND", message: "交付物不存在" }); });
  app.post("/api/projects/:id/deliverables/:deliverableId/request-changes", (request, response) => { const parsed = deliverableChangesInput.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: "INVALID_REVIEW_REASON", message: "请填写退回原因" }); const updated = service.requestDeliverableChanges(request.params.id, request.params.deliverableId as "prd" | "prototype" | "technical" | "plan" | "task", parsed.data.reason); return updated ? response.json(updated) : response.status(404).json({ code: "DELIVERABLE_NOT_FOUND", message: "交付物不存在" }); });
  app.post("/api/projects/:id/deliverables/:deliverableId/agent-tasks", (request, response) => {
    if (request.params.deliverableId !== "task") return response.status(400).json({ code: "TASK_PACKAGE_REQUIRED", message: "只有 Agent 任务包可以创建执行任务" });
    const parsed = taskPackageInput.safeParse(request.body || {});
    if (!parsed.success) return response.status(400).json({ code: "INVALID_TASK_PACKAGE", message: "任务包参数不正确" });
    try {
      const result = service.createAgentTasksFromDeliverable(request.params.id, "task", parsed.data.materialIds, parsed.data.implementationTarget);
      if (!result) return response.status(404).json({ code: "DELIVERABLE_NOT_FOUND", message: "交付物不存在" });
      if (result.code === "IMPLEMENTATION_NOT_REQUESTED") return response.status(409).json(result);
      if ("code" in result) {
        const message = result.code === "DELIVERABLE_NOT_APPROVED" ? "请先批准当前任务包版本" : result.code === "PROTOTYPE_NOT_APPROVED" ? "请先批准当前原型版本" : result.code === "PROTOTYPE_ARTIFACT_REQUIRED" ? "当前原型缺少真实 HTML 制品" : result.code === "UI_CAPABILITY_REQUIRED" ? "当前项目未选择用户界面。" : "验收样本已暂停，不再创建新的实施任务";
        return response.status(409).json({ code: result.code, message });
      }
      return response.status(result.createdTaskIds.length > 0 ? 201 : 200).json({ ...result, state: agentStateWindow(result.state) });
    } catch (error) { return runtimeError(response, error); }
  });
  app.post("/api/projects/:id/implementation/start", async (request, response) => {
    const project = service.get(request.params.id);
    if (!project) return response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
    if (project.role === "acceptance-fixture") return response.status(409).json({ code: "ACCEPTANCE_FIXTURE_PAUSED", message: "验收样本已暂停，不再启动新的完整项目实施" });
    const parsed = projectImplementationInput.safeParse(request.body || {});
    if (!parsed.success) return response.status(400).json({ code: "INVALID_IMPLEMENTATION_TARGET", message: "完整项目目标技术栈不正确" });
    const issue = implementationScopeIssue(project);
    if (issue) return response.status(409).json(issue);
    if (rejectWorkspaceConflict(request.params.id, response)) return;
    const readiness = await service.projectReadiness(request.params.id);
    if (rejectWorkspaceConflict(request.params.id, response)) return;
    if (!readiness) return response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
    if (readiness.status !== "ready") return response.status(409).json({ code: "PROJECT_RUNTIME_NOT_READY", message: "项目 Agent 当前未就绪" });
    if (readiness.workspace && ["missing", "not-directory"].includes(readiness.workspace.status)) return response.status(409).json({ code: "WORKSPACE_UNAVAILABLE", message: `${readiness.workspace.message}：${readiness.workspace.path || "未配置"}` });
    const result = service.startProjectImplementation(request.params.id, parsed.data.implementationTarget, parsed.data.implementationMode);
    if (!result) return response.status(404).json({ code: "PROJECT_DELIVERABLES_NOT_FOUND", message: "请先生成完整项目实施计划" });
    if (result.code === "IMPLEMENTATION_NOT_REQUESTED") return response.status(409).json(result);
    if ("code" in result) return response.status(409).json({ code: result.code, message: result.code === "PROJECT_REVIEW_NOT_APPROVED" ? "请先通过项目评审，再启动正式交付" : result.code === "DELIVERABLE_NOT_APPROVED" ? "请先批准当前任务包版本" : result.code === "PROTOTYPE_NOT_APPROVED" ? "请先批准当前原型版本" : result.code === "PROTOTYPE_ARTIFACT_REQUIRED" ? "当前项目缺少可运行原型制品" : result.code === "PROTOTYPE_INTERACTION_VALIDATION_REQUIRED" ? "请先通过当前原型版本的核心交互验收" : result.code === "PROTOTYPE_VISUAL_REVIEW_PENDING" ? "请先完成当前原型版本的视觉复评" : result.code === "PROTOTYPE_VISUAL_REVIEW_REQUIRED" ? "当前原型缺少视觉质量评审" : result.code === "PROTOTYPE_VISUAL_REVIEW_FAILED" || result.code === "PROTOTYPE_VISUAL_FINDINGS_BLOCK_APPROVAL" ? "当前原型仍有阻塞正式交付的视觉问题" : "完整项目实施上下文不完整" });
    if (parsed.data.implementationMode === "delivery" && !runningProjects.has(request.params.id) && result.state.tasks.some((task) => task.status === "queued")) {
      runningProjects.add(request.params.id);
      void runProjectImplementationQueue(service, request.params.id).catch(() => undefined).finally(() => runningProjects.delete(request.params.id));
    }
    return response.status(result.createdTaskIds.length > 0 ? 202 : 200).json({ ...result, state: agentStateWindow(result.state) });
  });
  app.get("/api/projects/:id/export", (request, response) => { const format = deliverableExportFormat.safeParse(request.query.format || "markdown"); if (!format.success) return response.status(400).json({ code: "INVALID_EXPORT_FORMAT", message: "导出格式不正确" }); const exported = service.exportProject(request.params.id, format.data); if (!exported) return response.status(404).json({ code: "PROJECT_DELIVERABLES_NOT_FOUND", message: "项目或交付物不存在" }); response.setHeader("Content-Type", exported.mimeType); response.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(exported.fileName)}`); return response.send(exported.content); });
  app.get("/api/projects/:id/revisions", (request, response) => response.json({ revisions: service.publicRevisions(request.params.id) }));
  app.post("/api/projects/:id/revisions", async (request, response) => {
    if (rejectWorkspaceConflict(request.params.id, response)) return;
    const parsed = revisionInput.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ code: "INVALID_REVISION", message: "修改要求不完整" });
    const input = parsed.data;
    const hasHandoff = Object.keys(proposalHandoffSchema.shape).some(key => key in request.body);
    const handoff = hasHandoff ? proposalHandoffSchema.safeParse(request.body) : undefined;
    if (handoff && !handoff.success) return response.status(400).json({ code: "PLAN_EXPANSION_INVALID", message: "请核对方案版本和所选交付形态。" });
    try {
      const result = await service.revise(request.params.id, input.request, input.expandPlan, input.target, input.scope, input.cascadeFromRevisionId, input.userMessage, handoff?.data);
      return result ? response.status(201).json(result) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
    } catch (error) { return runtimeError(response, error); }
  });
  app.get("/api/projects/:id/runtime", (request, response) => { const runtime = service.projectRuntime(request.params.id); return runtime ? response.json(runtime) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); });
  app.get("/api/projects/:id/runtime/process", (request, response) => { return service.get(request.params.id) ? response.json(projectRuntimeProcess(service, request.params.id)) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); });
  app.post("/api/projects/:id/runtime/start", (request, response) => { const project = service.get(request.params.id); const runtime = service.projectRuntime(request.params.id); if (!project || !runtime) return response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); try { return response.status(202).json(startProjectRuntime(service, project, runtime)); } catch (error) { return runtimeError(response, error); } });
  app.post("/api/projects/:id/runtime/check", async (request, response) => { const project = service.get(request.params.id); const runtime = service.projectRuntime(request.params.id); if (!project || !runtime) return response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); try { return response.json(await runProjectRuntimeChecks(service, project, runtime)); } catch (error) { return runtimeError(response, error); } });
  app.post("/api/projects/:id/runtime/repair", async (request, response) => { if (rejectWorkspaceConflict(request.params.id, response)) return; const project = service.get(request.params.id); const runtime = service.projectRuntime(request.params.id); if (!project || !runtime) return response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); if (project.role === "acceptance-fixture") return response.status(409).json({ code: "ACCEPTANCE_FIXTURE_PAUSED", message: "验收样本已暂停，不再启动自动修复" }); const readiness = await service.projectReadiness(request.params.id); if (!readiness || readiness.status !== "ready") return response.status(409).json({ code: "PROJECT_RUNTIME_NOT_READY", message: "项目 Agent 当前不可用" }); if (rejectWorkspaceConflict(request.params.id, response)) return; try { return response.status(202).json(startProjectRuntimeRepair(service, project, runtime)); } catch (error) { return runtimeError(response, error); } });
  app.post("/api/projects/:id/runtime/stop", (request, response) => { if (!service.get(request.params.id)) return response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); try { return response.json(stopProjectRuntime(service, request.params.id)); } catch (error) { return runtimeError(response, error); } });
  app.get("/api/projects/:id/runtime/readiness", async (request, response) => { const readiness = await service.projectReadiness(request.params.id); return readiness ? response.json(readiness) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); });
  app.get("/api/projects/:id/workspace-archive", (request, response) => {
    const project = service.get(request.params.id);
    let workspace: ReturnType<ProjectService["workspaceArchiveFiles"]>;
    try { workspace = service.workspaceArchiveFiles(request.params.id); }
    catch { return response.status(500).json({ code: "WORKSPACE_ARCHIVE_FAILED", message: "工作区归档失败" }); }
    if (!project || !workspace) return response.status(404).json({ code: "WORKSPACE_UNAVAILABLE", message: project ? "项目工作区不可用" : "项目不存在" });
    if (workspace.limit) return response.status(409).json({ code: "WORKSPACE_ARCHIVE_TOO_LARGE", message: workspace.limit === "files" ? "工作区文件超过 5000 项，请先移除依赖或生成目录后再下载" : "工作区文件超过归档采集上限 64 MiB，请缩小导出范围" });
    const fileName = workspaceArchiveFileName(project.name);
    response.setHeader("Content-Type", "application/zip");
    response.setHeader("Content-Disposition", `attachment; filename="workspace.zip"; filename*=UTF-8''${encodeURIComponent(fileName)}`);
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Cache-Control", "no-store");
    const archive = new ZipArchive({ zlib: { level: 9 } });
    const fail = (error: Error) => { if (!response.headersSent) response.status(500).json({ code: "WORKSPACE_ARCHIVE_FAILED", message: "工作区归档失败" }); else response.destroy(error); };
    archive.on("warning", fail); archive.on("error", fail); response.on("close", () => { if (!response.writableEnded) archive.abort(); });
    archive.pipe(response);
    workspace.files.forEach((file) => archive.append(file.content, { name: file.path }));
    void archive.finalize().catch(fail);
  });
  app.get("/api/projects/:id/workspace-files", (request, response) => { const files = service.workspaceFiles(request.params.id); return files ? response.json(files) : response.status(404).json({ code: "WORKSPACE_UNAVAILABLE", message: service.get(request.params.id) ? "项目工作区不可用" : "项目不存在" }); });
  app.get("/api/projects/:id/workspace-files/*", (request, response) => { const file = service.workspaceFile(request.params.id, workspaceFilePath(request)); if (!file) return response.status(404).json({ code: "WORKSPACE_FILE_NOT_FOUND", message: "工作区文件不存在或不允许下载" }); response.setHeader("Content-Type", "application/octet-stream"); response.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(file.name)}"`); response.setHeader("X-Content-Type-Options", "nosniff"); response.setHeader("Cache-Control", "no-store"); return response.send(file.content); });
  app.get("/api/projects/:id/workspace-preview", (request, response) => { const preview = service.workspacePreview(request.params.id); return preview ? response.json(preview) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); });
  app.get("/api/projects/:id/workspace-preview/files/*", (request, response) => { const projectId = String(request.params.id); const filePath = resourceFilePath(request); const file = service.workspacePreviewFile(projectId, filePath); if (!file) return response.status(404).json({ code: "WORKSPACE_PREVIEW_FILE_NOT_FOUND", message: "工作区预览文件不存在或不支持直接运行" }); const preview = service.workspacePreview(projectId); let content: Buffer | string = file.content; if (preview?.available && preview.entryPath && file.mimeType.startsWith("text/html")) content = rewriteWorkspacePreviewHtml(file.content.toString("utf8"), projectId, preview.entryPath); if (preview?.available && preview.entryPath && file.mimeType.startsWith("text/css")) content = rewriteWorkspacePreviewCss(file.content.toString("utf8"), projectId, preview.entryPath); response.setHeader("Content-Type", file.mimeType); response.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(file.name)}"`); response.setHeader("X-Content-Type-Options", "nosniff"); response.setHeader("Cache-Control", "no-store"); if (file.mimeType.startsWith("text/html")) response.setHeader("Content-Security-Policy", staticPreviewCsp(Boolean(response.locals.previewIsolatedOrigin))); return response.send(content); });
  app.put("/api/projects/:id/runtime", (request, response) => { const parsed = projectRuntimeInput.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: "INVALID_PROJECT_RUNTIME", message: "项目执行配置不完整" }); const runtime = service.updateProjectRuntime(request.params.id, parsed.data); return runtime ? response.json(runtime) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); });
  app.get("/api/projects/:id/review", (request, response) => { const review = service.review(request.params.id); return review ? response.json(review) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); });
  app.put("/api/projects/:id/review", (request, response) => { const parsed = reviewInput.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: "INVALID_REVIEW", message: "评审内容不完整" }); const review = service.updateReview(request.params.id, parsed.data.checks); return review ? response.json(review) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); });

  app.get("/api/projects/:id/agent", (request, response) => {
    const selectedTaskId = typeof request.query.taskId === "string" ? request.query.taskId : undefined;
    const state = service.agentStatusView(request.params.id, selectedTaskId);
    if (!state) return response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
    return response.json(state);
  });
  app.get("/api/projects/:id/agent/tasks", (request, response) => {
    const after = typeof request.query.after === "string" ? request.query.after : undefined;
    const limit = request.query.limit === undefined ? 20 : Number(request.query.limit);
    const filter = typeof request.query.status === "string" ? request.query.status : "all";
    const query = typeof request.query.q === "string" ? request.query.q.trim() : "";
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !["all", "running", "review", "attention", "queued", "done"].includes(filter) || query.length > 100) return response.status(400).json({ code: "INVALID_AGENT_TASK_PAGE", message: "任务分页或查询参数不正确" });
    const page = service.agentTasks(request.params.id, after, limit, filter as AgentTaskQueryFilter, query);
    if (!page) return response.status(service.get(request.params.id) ? 400 : 404).json({ code: service.get(request.params.id) ? "INVALID_AGENT_TASK_CURSOR" : "PROJECT_NOT_FOUND", message: service.get(request.params.id) ? "任务分页游标已失效" : "项目不存在" });
    return response.json(page);
  });
  app.get("/api/projects/:id/agent/tasks/:taskId", (request, response) => {
    const task = service.agentTaskView(request.params.id, request.params.taskId);
    return task ? response.json({ task }) : response.status(404).json({ code: "AGENT_TASK_NOT_FOUND", message: "Agent 任务不存在" });
  });
  app.get("/api/projects/:id/agent/tasks/:taskId/changes/*", (request, response) => {
    const change = service.agentTaskChange(request.params.id, request.params.taskId, agentTaskChangePath(request));
    return change ? response.json({ change }) : response.status(404).json({ code: "AGENT_TASK_CHANGE_NOT_FOUND", message: "任务文件变更不存在" });
  });
  app.get("/api/projects/:id/agent/tasks/:taskId/changes", (request, response) => {
    const changes = service.agentTaskChanges(request.params.id, request.params.taskId);
    return changes ? response.json({ changes }) : response.status(404).json({ code: "AGENT_TASK_NOT_FOUND", message: "Agent 任务不存在" });
  });
  app.post("/api/projects/:id/agent/tasks/:taskId/recover-changes", (request, response) => {
    try {
      const state = recoverAgentTaskChanges(service, request.params.id, request.params.taskId);
      return state ? response.json(agentStateWindow(state, undefined, undefined, request.params.taskId)) : response.status(409).json({ code: "AGENT_CHANGES_NOT_RECOVERABLE", message: "任务没有可从检查点恢复的文件变更" });
    } catch (error) { return runtimeError(response, error); }
  });
  app.post("/api/projects/:id/agent/tasks/:taskId/validate", async (request, response) => {
    try {
      const state = await runAgentTaskValidation(service, request.params.id, request.params.taskId);
      return state ? response.json(agentStateWindow(state, undefined, undefined, request.params.taskId)) : response.status(404).json({ code: "AGENT_TASK_NOT_FOUND", message: "Agent 任务不存在" });
    } catch (error) { return runtimeError(response, error); }
  });
  app.get("/api/projects/:id/agent/tasks/:taskId/validations", (request, response) => {
    const validations = service.agentTaskValidations(request.params.id, request.params.taskId);
    return validations ? response.json({ validations }) : response.status(404).json({ code: "AGENT_TASK_NOT_FOUND", message: "Agent 任务不存在" });
  });
  app.post("/api/projects/:id/agent/tasks/:taskId/browser-check", async (request, response) => {
    const parsed = browserValidationInput.safeParse(request.body || {});
    if (!parsed.success) return response.status(400).json({ code: "INVALID_BROWSER_VALIDATION", message: "浏览器验收映射或视口不完整" });
    try {
      const result = await runWorkspaceBrowserValidation(service, request.params.id, request.params.taskId, parsed.data.mappings, parsed.data.viewports);
      return result ? response.json(result) : response.status(404).json({ code: "AGENT_TASK_NOT_FOUND", message: "Agent 任务不存在" });
    } catch (error) { return runtimeError(response, error); }
  });
  app.put("/api/projects/:id/agent/tasks/:taskId/browser-mappings", (request, response) => {
    const parsed = browserMappingInput.safeParse(request.body || {});
    if (!parsed.success) return response.status(400).json({ code: "INVALID_BROWSER_MAPPING", message: "浏览器验收映射格式不正确" });
    try {
      const state = service.updateAgentTaskPrototypeMappings(request.params.id, request.params.taskId, parsed.data.mappings);
      return state ? response.json({ state: agentStateWindow(state, undefined, undefined, request.params.taskId) }) : response.status(404).json({ code: "AGENT_TASK_NOT_FOUND", message: "Agent 任务不存在" });
    } catch (error) { return runtimeError(response, error); }
  });
  app.get("/api/projects/:id/agent/logs", (request, response) => {
    const before = request.query.before === undefined ? undefined : Number(request.query.before);
    const limit = request.query.limit === undefined ? 80 : Number(request.query.limit);
    if ((before !== undefined && (!Number.isInteger(before) || before < 0)) || !Number.isInteger(limit) || limit < 1 || limit > 200) return response.status(400).json({ code: "INVALID_AGENT_LOG_PAGE", message: "日志分页参数不正确" });
    const page = service.agentLogs(request.params.id, before, limit);
    return page ? response.json(page) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
  });
  app.get("/api/projects/:id/agent/logs/search", (request, response) => {
    const query = typeof request.query.q === "string" ? request.query.q : "";
    const limit = request.query.limit === undefined ? 50 : Number(request.query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return response.status(400).json({ code: "INVALID_AGENT_LOG_SEARCH", message: "日志搜索参数不正确" });
    const result = service.searchAgentLogs(request.params.id, query, limit);
    return result ? response.json(result) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
  });

  app.get("/api/projects/:id/agent/events", (request, response) => {
    const selectedTaskId = typeof request.query.taskId === "string" ? request.query.taskId : undefined;
    const state = service.agentStatusView(request.params.id, selectedTaskId);
    if (!state) return response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
    response.status(200);
    response.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    response.setHeader("Cache-Control", "no-cache, no-transform");
    response.setHeader("Connection", "keep-alive");
    response.setHeader("X-Accel-Buffering", "no");
    response.flushHeaders();
    const send = (nextState: typeof state) => response.write(`data: ${JSON.stringify(nextState)}\n\n`);
    send(state);
    const unsubscribe = subscribeAgentEvents(request.params.id, send, state => agentStateWindow(state, undefined, undefined, selectedTaskId));
    const heartbeat = setInterval(() => response.write(": heartbeat\n\n"), 15000);
    request.on("close", () => { clearInterval(heartbeat); unsubscribe(); });
    return undefined;
  });

  app.post("/api/projects/:id/agent/tasks", (request, response) => {
    const parsed = agentTaskInput.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ code: "INVALID_AGENT_TASK", message: "任务标题不完整" });
    if (service.get(request.params.id)?.role === "acceptance-fixture") return response.status(409).json({ code: "ACCEPTANCE_FIXTURE_PAUSED", message: "验收样本已暂停，不再添加维护任务" });
    const state = service.startAgentTask(request.params.id, parsed.data.title, parsed.data.materialIds, parsed.data.acceptanceCriteria, parsed.data.allowedPaths);
    if (!state) return response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
    return response.status(201).json(agentStateWindow(state));
  });
  async function executeAgentRequest(projectId: string, response: express.Response, retryTaskId?: string) {
    const preflight = () => {
      const project = service.get(projectId);
      if (!project) throw new ProjectServiceError("PROJECT_NOT_FOUND", "项目不存在");
      if (project.role === "acceptance-fixture") throw new ProjectServiceError("ACCEPTANCE_FIXTURE_PAUSED", "验收样本已暂停，不再继续执行队列");
      const state = service.agentStatus(projectId)!;
      const task = retryTaskId ? state.tasks.find(item => item.id === retryTaskId) : undefined;
      if (retryTaskId && !task) throw new ProjectServiceError("AGENT_TASK_NOT_FOUND", "指定任务不存在");
      const gate = agentQueueGate(state.tasks, { targetTaskId: retryTaskId });
      if (gate.kind !== "ready") throw new ProjectServiceError("AGENT_QUEUE_NOT_READY", gate.message);
      if (otherWriterActive(projectId) || nativeWorkspaceBusy(projectId)) throw new ProjectServiceError("AGENT_QUEUE_NOT_READY", "当前项目已有执行请求，请等待结束。");
      if (task && !["failed", "cancelled", "interrupted"].includes(task.status)) {
        throw new ProjectServiceError("AGENT_TASK_NOT_RETRYABLE", "当前任务状态不支持重新执行。");
      }
      return { state, task, configuration: agentDispatchConfiguration(service.settingsForProject(project)) };
    };
    try {
      const probedConfiguration = structuredClone(preflight().configuration);
      const readiness = await service.projectReadiness(projectId);
      // Other requests may have changed the queue during the asynchronous provider check.
      const { state, task, configuration } = preflight();
      if (!isDeepStrictEqual(configuration, probedConfiguration)) {
        throw new ProjectServiceError("PROJECT_RUNTIME_CHANGED", "就绪检查期间执行配置已变更，请按当前配置重新执行。");
      }
      if (!readiness || readiness.status !== "ready") throw new ProjectServiceError("PROJECT_RUNTIME_NOT_READY", "项目 Agent 当前不可用");
      const savedWorkspace = task?.checkpointId && task.workspacePath && agentRetryStage(task) !== "implementation"
        ? inspectWorkspaceHealth(task.workspacePath) : undefined;
      const workspace = [readiness.workspace, savedWorkspace].find(item => item && ["missing", "not-directory"].includes(item.status));
      if (workspace) {
        throw new ProjectServiceError("WORKSPACE_UNAVAILABLE", `${workspace.message}：${workspace.path || "未配置"}`);
      }
      const restoresCheckpoint = task?.checkpointId || task?.changes?.some(change => change.review === "accepted");
      if (task?.workspacePath && restoresCheckpoint && agentRetryStage(task) === "implementation" &&
          checkpointWorkspaceIdentity(task.workspacePath) !== checkpointWorkspaceIdentity(configuration.workspacePath)) {
        throw new ProjectServiceError("AGENT_CHECKPOINT_WORKSPACE_CHANGED", "任务检查点属于另一个工作区。请切回原工作区重试，或在当前工作区新建任务。");
      }
      if (task) service.retryAgentTask(projectId, task.id);
      runningProjects.add(projectId);
      const run = task ? runNextAgentTask(service, projectId, { taskId: task.id }) : runProjectImplementationQueue(service, projectId);
      void run.catch(error => process.stderr.write(`Agent dispatch: ${error instanceof Error ? error.message : String(error)}\n`))
        .finally(() => runningProjects.delete(projectId));
      return response.status(202).json(agentStateWindow(state, undefined, undefined, retryTaskId));
    } catch (error) {
      if (error instanceof ProjectServiceError && ["PROJECT_NOT_FOUND", "AGENT_TASK_NOT_FOUND"].includes(error.code)) {
        return response.status(404).json({ code: error.code, message: error.message });
      }
      return runtimeError(response, error);
    }
  }
  app.post("/api/projects/:id/agent/run", (request, response) => executeAgentRequest(request.params.id, response));
  app.post("/api/projects/:id/agent/tasks/:taskId/retry-and-run", (request, response) =>
    executeAgentRequest(request.params.id, response, request.params.taskId));
  app.post("/api/projects/:id/agent/tasks/:taskId/retry", (request, response) => {
    if (service.get(request.params.id)?.role === "acceptance-fixture") return response.status(409).json({ code: "ACCEPTANCE_FIXTURE_PAUSED", message: "验收样本已暂停，不再重试执行" });
    try {
      const state = service.retryAgentTask(request.params.id, request.params.taskId);
      return state ? response.json(agentStateWindow(state, undefined, undefined, request.params.taskId)) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
    } catch (error) { return runtimeError(response, error); }
  });
  app.get("/api/projects/:id/agent/tasks/:taskId/materials/:materialId/download", (request, response) => { const material = service.downloadAgentTaskMaterial(request.params.id, request.params.taskId, request.params.materialId); if (!material) return response.status(404).json({ code: "TASK_MATERIAL_SNAPSHOT_NOT_FOUND", message: "任务素材快照不存在" }); response.setHeader("Content-Type", material.mimeType); response.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(material.name)}"`); return response.send(material.content); });
  app.get("/api/projects/:id/agent/tasks/:taskId/materials/:materialId/files/*", (request, response) => { const material = service.downloadAgentTaskMaterialFile(request.params.id, request.params.taskId, request.params.materialId, resourceFilePath(request)); if (!material) return response.status(404).json({ code: "TASK_MATERIAL_RESOURCE_FILE_NOT_FOUND", message: "任务素材资源文件不存在" }); response.setHeader("Content-Type", material.mimeType); response.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(material.name)}"`); return response.send(material.content); });
  app.put("/api/projects/:id/agent/tasks/:taskId/materials", (request, response) => { const parsed = agentTaskMaterialsInput.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: "INVALID_AGENT_TASK_MATERIALS", message: "任务素材范围格式不正确" }); try { const state = service.updateAgentTaskMaterials(request.params.id, request.params.taskId, parsed.data.materialIds); return state ? response.json(agentStateWindow(state)) : response.status(404).json({ code: "AGENT_TASK_NOT_FOUND", message: "项目或任务不存在" }); } catch (error) { return runtimeError(response, error); } });
  app.post("/api/projects/:id/agent/tasks/:taskId/changes/review", async (request, response) => { const parsed = fileReviewInput.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: "INVALID_FILE_REVIEW", message: "文件审阅参数不正确" }); try { const state = await reviewAgentTaskFile(service, request.params.id, request.params.taskId, parsed.data.path, parsed.data.decision); return state ? response.json(agentStateWindow(state)) : response.status(409).json({ code: "FILE_REVIEW_NOT_AVAILABLE", message: "该文件当前不在待审阅状态" }); } catch (error) { return runtimeError(response, error); } });
  app.post("/api/projects/:id/agent/tasks/:taskId/cancel", (request, response) => { const state = service.cancelAgentTask(request.params.id, request.params.taskId); if (!state) return response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); requestAgentCancellation(request.params.id, request.params.taskId); return response.json(agentStateWindow(state)); });
  app.post("/api/projects/:id/agent/rollback", (request, response) => { if (rejectWorkspaceConflict(request.params.id, response)) return; try { const state = rollbackAgentWorkspace(service, request.params.id); return state ? response.json(agentStateWindow(state)) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); } catch (error) { return runtimeError(response, error); } });

  app.get("/api/settings", (_request, response) => response.json(service.settings()));
  app.put("/api/settings", (request, response) => { const parsed = settingsInput.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: "INVALID_SETTINGS", message: "设置内容格式不正确" }); return response.json(service.updateSettings(parsed.data)); });
  app.get("/api/skills", (_request, response) => response.json({ skills: service.workflowSkills() }));
  app.get("/api/skills/:id", (request, response) => { const skill = service.workflowSkill(request.params.id); return skill ? response.json(skill) : response.status(404).json({ code: "SKILL_NOT_FOUND", message: "Skill 不存在" }); });
  app.post("/api/skills", (request, response) => { const parsed = workflowSkillInput.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: "INVALID_SKILL", message: parsed.error.issues[0]?.message || "Skill 内容不正确" }); try { return response.status(201).json(service.saveWorkflowSkill(parsed.data)); } catch (error) { return response.status(400).json({ code: "INVALID_SKILL", message: error instanceof Error ? error.message : "Skill 保存失败" }); } });
  app.put("/api/skills/:id", (request, response) => { const parsed = workflowSkillInput.safeParse({ ...request.body, id: request.params.id }); if (!parsed.success) return response.status(400).json({ code: "INVALID_SKILL", message: parsed.error.issues[0]?.message || "Skill 内容不正确" }); const current = service.workflowSkill(request.params.id); if (!current) return response.status(404).json({ code: "SKILL_NOT_FOUND", message: "Skill 不存在" }); if (!current.editable) return response.status(409).json({ code: "BUILTIN_SKILL_READ_ONLY", message: "内置 Skill 需要先复制为我的 Skill" }); try { return response.json(service.saveWorkflowSkill({ ...parsed.data, source: "user" })); } catch (error) { return response.status(400).json({ code: "INVALID_SKILL", message: error instanceof Error ? error.message : "Skill 保存失败" }); } });
  app.post("/api/skills/:id/clone", (request, response) => { try { return response.status(201).json(service.cloneWorkflowSkill(request.params.id, typeof request.body?.name === "string" ? request.body.name : undefined)); } catch (error) { return response.status(400).json({ code: "SKILL_CLONE_FAILED", message: error instanceof Error ? error.message : "Skill 复制失败" }); } });
  app.delete("/api/skills/:id", (request, response) => { const current = service.workflowSkill(request.params.id); if (!current) return response.status(404).json({ code: "SKILL_NOT_FOUND", message: "Skill 不存在" }); if (!current.editable || !service.deleteWorkflowSkill(request.params.id)) return response.status(409).json({ code: "BUILTIN_SKILL_READ_ONLY", message: "内置 Skill 不能删除" }); return response.json({ id: request.params.id }); });
  app.patch("/api/skills/:id/enabled", (request, response) => { const parsed = skillEnabledInput.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: "INVALID_SKILL_STATE", message: "Skill 状态不正确" }); try { const result = service.setWorkflowSkillEnabled(request.params.id, parsed.data.enabled); return result ? response.json(result) : response.status(404).json({ code: "SKILL_NOT_FOUND", message: "Skill 不存在" }); } catch (error) { return runtimeError(response, error); } });
  app.get("/api/mcp/servers", (_request, response) => response.json({ servers: service.mcpServers() }));
  app.put("/api/mcp/servers", (request, response) => { const parsed = mcpServersInput.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: "INVALID_MCP_SERVERS", message: parsed.error.issues[0]?.message || "MCP 配置不正确" }); if (new Set(parsed.data.servers.map((server) => server.id)).size !== parsed.data.servers.length) return response.status(400).json({ code: "DUPLICATE_MCP_ID", message: "MCP 服务 ID 不能重复" }); return response.json({ servers: service.updateMcpServers(parsed.data.servers) }); });
  app.post("/api/mcp/servers/:id/test", async (request, response) => { try { const server = await service.testMcpServer(request.params.id); return server ? response.json({ server }) : response.status(404).json({ code: "MCP_SERVER_NOT_FOUND", message: "MCP 服务不存在" }); } catch (error) { return runtimeError(response, error); } });
  app.get("/api/projects/:id/mcp-permissions", (request, response) => { const permissions = service.projectMcpPermissions(request.params.id); return permissions ? response.json(permissions) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); });
  app.put("/api/projects/:id/mcp-permissions", (request, response) => { const parsed = projectMcpPermissionInput.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: "INVALID_MCP_PERMISSIONS", message: "项目 MCP 权限格式不正确" }); const permissions = service.updateProjectMcpPermissions(request.params.id, parsed.data.serverIds); return permissions ? response.json(permissions) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" }); });
  app.get("/api/mcp/evidence", (request, response) => { const projectId = typeof request.query.projectId === "string" ? request.query.projectId : undefined; return response.json({ evidence: service.mcpCallEvidence().filter((item) => !projectId || item.projectId === projectId) }); });
  app.get("/api/projects/:id/mcp-requests", (request, response) => {
    if (!service.get(request.params.id)) return response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
    response.setHeader("Cache-Control", "no-store");
    return response.json({ requests: agentMcpApprovals(service).list(request.params.id) });
  });
  app.post("/api/projects/:id/mcp-requests/:requestId/decision", (request, response) => {
    const parsed = agentMcpDecisionInput.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ code: "INVALID_MCP_DECISION", message: "请明确确认或拒绝本次调用" });
    if (!service.get(request.params.id)) return response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
    if (!service.isCurrentRuntime() || !agentMcpApprovals(service).decide(request.params.id, request.params.requestId, parsed.data.approved)) return response.status(409).json({ code: "MCP_REQUEST_EXPIRED", message: "本次请求已结束，请查看任务状态" });
    return response.json({ accepted: true });
  });
  app.post("/api/mcp/servers/:id/call", async (request, response) => { const parsed = mcpToolCallInput.safeParse(request.body); if (!parsed.success) return response.status(400).json({ code: "MCP_CONFIRMATION_REQUIRED", message: "调用 MCP 工具必须提供 toolName、arguments 和 confirmed: true" }); const controller = new AbortController(); const abort = () => controller.abort(); request.once("aborted", abort); try { return response.json(await service.callMcpTool(request.params.id, parsed.data.toolName, parsed.data.arguments, parsed.data.confirmed, parsed.data.projectId, controller.signal)); } catch (error) { if (controller.signal.aborted) return response.status(499).json({ code: "MCP_TOOL_CALL_CANCELLED", message: "MCP 调用已取消" }); return runtimeError(response, error); } finally { request.removeListener("aborted", abort); } });
  app.get("/api/runtime/readiness", async (_request, response) => response.json(await service.readiness()));
  app.get("/api/storage/health", (_request, response) => response.json(service.storageHealth()));
  app.post("/api/runtime/providers/:id/test", async (request, response) => {
    const parsed = providerId.safeParse(request.params.id);
    if (!parsed.success) return response.status(400).json({ code: "INVALID_PROVIDER", message: "Agent 类型不受支持" });
    try { return response.json(await service.testProvider(parsed.data)); } catch (error) { return runtimeError(response, error); }
  });

  if (process.env.NODE_ENV === "production") {
    const dist = join(process.cwd(), "dist");
    if (existsSync(dist)) {
      app.get("/", (_request, response) => response.sendFile(join(dist, "index.html")));
      app.get("/index.html", (_request, response) => response.sendStatus(404));
      app.use(express.static(dist, { index: false }));
    }
  }

  app.use((error: unknown, _request: express.Request, response: express.Response, next: express.NextFunction) => {
    if (error instanceof multer.MulterError) return response.status(error.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({ code: error.code, message: error.code === "LIMIT_FILE_SIZE" ? error.field === "backup" ? "项目备份文件超过 500MB 上限" : "素材文件超过 50MB 上限" : "文件上传失败" });
    return next(error);
  });

  return app;
}

if (process.env.NODE_ENV !== "test" && process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const port = Number(process.env.PORT || 4317);
  const server = createServer().listen(port, "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address === "object") console.log(`SpecPilot Local Bridge: http://127.0.0.1:${address.port}`);
  });
}
