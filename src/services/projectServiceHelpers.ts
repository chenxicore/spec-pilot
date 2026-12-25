import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { projectDeliveryProfile, projectHasUi } from "../domain/project/delivery-profile";
import { companyTemplateManifest, normalizeCompanyTemplateFiles } from "../domain/project/companyTemplate";
import { documentSections } from "../domain/project/documentQuality";
import { renderProposalHtml } from "./proposal-html";
import { isMarkdownDocumentId, proposalMarkdown } from "../domain/project/proposal-markdown";
import { getOfficialMaterialFile, officialMaterials, prototypeResourceMaterials } from "../domain/material/officialCatalog";
import { extractDocxToMarkdown, extractXlsxToMarkdown, isOfficeDocument } from "../domain/material/officeDocument";
import { acceptanceCriterionCategory, acceptanceCriterionId, acceptanceCriterionRef, criterionValidationKinds, processCriterionPassed, requiredTaskEvidenceKinds, requiredValidationKinds, validationEvidenceKinds, type AcceptanceEvidenceKind } from "../domain/project/acceptanceCriteria";
import { AGENT_CHECKPOINT_LOG_ENTRIES } from "../server/agentLogs";
import { prototypeApprovalReadiness } from "../domain/project/prototypeReviewPolicy";
import {
  PROJECT_REVIEW_ITEMS,
  type ImprovementRun,
  type AgentResumeStage,
  type AgentState,
  type AgentTask,
  type CompanyTemplate,
  type Deliverable,
  type DeliverableComment,
  type DesignSystem,
  type ImplementationTarget,
  type Material,
  type MaterialSnapshot,
  type MaterialStorageStats,
  type MaterialVersionComparison,
  type OfficialMaterial,
  type OfficialMaterialFile,
  type Project,
  type ProjectEvaluationItem,
  type ProjectEvaluationStatus,
  type ProjectReview,
  type ProjectRevision,
  type ProjectRuntimeCheckResult,
  type ProjectRuntimeConfig,
  type ProjectTemplate,
  type ProjectTraceabilityTask,
  type ProjectTruth,
  type ProjectTruthPhase,
  type PrototypeArtifact,
  type PrototypeGenerationContext,
  type PrototypeGenerationResource,
  type PrototypeInteraction,
  type PrototypeInteractionAcceptanceMapping,
  type PrototypeInteractionResult,
  type PrototypeStarter,
  type TaskVerificationRequirement,
  type ValidationResult
} from "../domain/project/types";

export type ProjectMaterialInput = Omit<Material, "id" | "createdAt" | "storageKey"> & { contentBase64?: string; storageKey?: string };
export type DesignSystemContent = { name: string; description: string; tags: string[]; previewHtml: string; tokensCss: string; designMarkdown: string };
export type ProjectTemplateContent = Pick<ProjectTemplate, "name" | "description" | "tags" | "projectType" | "starterPrompt" | "scope" | "deliverables">;

export class ProjectServiceError extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = "ProjectServiceError"; }
}

export type ProjectBackup = {
  format: "specpilot-project-backup";
  version: 1;
  exportedAt: string;
  project: Project;
  deliverables: Deliverable[];
  agent?: AgentState;
  agentCheckpoints: AgentState[];
  revisions: ProjectRevision[];
  deliverableHistory: Record<string, Deliverable[]>;
  deliverableComments: Record<string, DeliverableComment[]>;
  review?: ProjectReview;
  improvementRuns?: ImprovementRun[];
  materialHistory: Record<string, Material[]>;
  files: Record<string, { name: string; mimeType: string; contentBase64: string }>;
};

export type WorkspaceResourceBundle = {
  format: "specpilot-workspace-resources";
  version: 1;
  exportedAt: string;
  workspaceMaterials: Material[];
  workspaceMaterialHistory: Record<string, Material[]>;
  designSystems: DesignSystem[];
  projectTemplates: ProjectTemplate[];
  prototypeStarters: PrototypeStarter[];
  companyTemplates: CompanyTemplate[];
  files: Record<string, { name: string; mimeType: string; contentBase64: string }>;
};

export const MAX_IMPORT_FILE_COUNT = 10_000;
export const MAX_IMPORT_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_IMPORT_TOTAL_FILE_BYTES = 256 * 1024 * 1024;
const MAX_IMPORT_NODES = 250_000;
const MAX_IMPORT_DEPTH = 64;
const MAX_IMPORT_ARRAY_ITEMS = 20_000;
const MAX_IMPORT_OBJECT_KEYS = 20_000;


export function evaluationItem(id: ProjectEvaluationItem["id"], label: string, result: Omit<ProjectEvaluationItem, "id" | "label">): ProjectEvaluationItem {
  return { id, label, ...result };
}

export function evaluationEvidenceStatus(status: ProjectEvaluationStatus, detail: string, evidence: string[]) {
  return { status, detail, evidence };
}

export function traceabilityTaskVerified(task: ProjectTraceabilityTask) {
  const requirementCriteria = task.acceptanceCriteria.filter((criterion) => criterion.category === "requirement");
  const criteriaCovered = requirementCriteria.length === 0 || requirementCriteria.every((criterion) => criterion.status === "passed");
  const executedValidations = task.validations.filter((validation) => validation.status !== "skipped");
  return !task.stale && task.status === "done" && executedValidations.length > 0 && executedValidations.every((validation) => validation.status === "passed") && criteriaCovered;
}

export function taskAcceptanceCriteriaCoverage(task: AgentState["tasks"][number], runtimeEvidence: ProjectRuntimeCheckResult[] = []): ProjectTraceabilityTask["acceptanceCriteria"] {
  return (task.acceptanceCriteria || []).map((label, index) => {
    const id = acceptanceCriterionId(index);
    const category = acceptanceCriterionCategory(label);
    const requiredKinds = requiredTaskEvidenceKinds(label, id, task.acceptanceEvidenceMatrix);
    const explicitValidationKinds = criterionValidationKinds(task, id);
    const validationKinds = category === "process"
      ? uniqueStrings([...explicitValidationKinds, ...(task.validations || []).filter((validation) => !validation.stale && validation.status === "passed" && requiredValidationKinds(label).includes(validation.kind)).map((validation) => validation.kind)]) as ValidationResult["kind"][]
      : explicitValidationKinds;
    const validationEvidence = (task.validations || []).flatMap((validation) => validationEvidenceKinds(validation, id));
    const criterionRef = acceptanceCriterionRef(task.id, id);
    const runtimeKinds = runtimeEvidence.filter((result) => result.acceptanceCriterionRefs?.includes(criterionRef) && requiredKinds.includes(result.kind)).map((result) => result.kind) as AcceptanceEvidenceKind[];
    const evidenceKinds = [...new Set<AcceptanceEvidenceKind>([...validationEvidence, ...runtimeKinds])];
    const passed = category === "requirement"
      ? requiredKinds.every((kind) => evidenceKinds.includes(kind))
      : processCriterionPassed(task, label, validationKinds);
    return { id, label, category, status: passed ? "passed" as const : "gap" as const, requiredEvidenceKinds: requiredKinds, evidenceKinds, validationKinds };
  });
}

export function runtimeCheckEvaluation(results: ProjectRuntimeCheckResult[], suiteStatus?: string, updatedAt?: string) {
  if (results.some((result) => result.status === "failed")) return { status: "failed" as const, detail: "最近一次运行检查存在失败结果。", evidence: results.filter((result) => result.status === "failed").slice(0, 3).map((result) => `${result.label}：${result.message}`), updatedAt };
  if (results.some((result) => result.status === "skipped")) return { status: "attention" as const, detail: "运行检查已记录，但该检查被跳过。", evidence: results.slice(0, 3).map((result) => `${result.label}：${result.status}`), updatedAt };
  if (results.length > 0 && results.every((result) => result.status === "passed")) return { status: "passed" as const, detail: "最近一次运行检查已通过。", evidence: results.slice(0, 3).map((result) => `${result.label}：${result.message}`), updatedAt };
  if (suiteStatus === "running") return { status: "attention" as const, detail: "运行检查正在进行。", evidence: [], updatedAt };
  return { status: "gap" as const, detail: "还没有该项的真实运行检查证据。", evidence: [], updatedAt };
}

export function validationEvaluation(validations: ValidationResult[], label: string) {
  const configured = validations.filter((validation) => validation.command.trim());
  if (configured.some((validation) => validation.status === "failed")) return { status: "failed" as const, detail: `${label}存在失败结果。`, evidence: configured.filter((validation) => validation.status === "failed").slice(0, 3).map((validation) => `${validation.command}：失败`) };
  if (configured.length > 0 && configured.every((validation) => validation.status === "passed")) return { status: "passed" as const, detail: `${label}已有通过结果。`, evidence: configured.slice(0, 4).map((validation) => `${validation.command}：通过`) };
  if (configured.some((validation) => validation.status === "skipped")) return { status: "attention" as const, detail: `${label}已配置但结果被跳过。`, evidence: configured.slice(0, 3).map((validation) => `${validation.command}：跳过`) };
  return { status: "gap" as const, detail: `还没有${label}的真实结果。`, evidence: [] };
}

export function projectUsesDatabaseEvidence(project: Pick<Project, "analysis" | "runtimeConfig">, tasks: AgentState["tasks"]) {
  return Boolean(project.runtimeConfig?.databaseCheckCommand || tasks.some((task) => task.acceptanceEvidenceMatrix?.some((row) => row.requiredEvidenceKinds.includes("database"))));
}

export function projectVerificationSummary(project: Pick<Project, "analysis" | "runtimeConfig">, tasks: AgentState["tasks"], runtime?: AgentState["runtime"]) {
  const currentTasks = tasks.filter((task) => !(task.mode === "maintenance" && ["cancelled", "interrupted"].includes(task.status)));
  const runtimeResults = runtime?.staleChecks ? [] : runtime?.checks?.results || [];
  const capabilities = projectDeliveryProfile(project).capabilities;
  const categories = [
    ...(projectHasUi(project) ? [runtimeCheckEvaluation(runtimeResults.filter((result) => result.kind === "page"), runtime?.checks?.status, runtime?.finishedAt || runtime?.startedAt)] : []),
    ...(capabilities.includes("http-api") ? [runtimeCheckEvaluation(runtimeResults.filter((result) => result.kind === "api"), runtime?.checks?.status, runtime?.finishedAt || runtime?.startedAt)] : []),
    ...(projectUsesDatabaseEvidence(project, currentTasks) ? [runtimeCheckEvaluation(runtimeResults.filter((result) => result.kind === "database"), runtime?.checks?.status, runtime?.finishedAt || runtime?.startedAt)] : []),
    validationEvaluation(currentTasks.flatMap((task) => (task.validations || []).filter((validation) => !validation.stale && validation.kind === "test")), "测试"),
    validationEvaluation(currentTasks.flatMap((task) => (task.validations || []).filter((validation) => !validation.stale && ["build", "lint", "typecheck"].includes(validation.kind))), "构建、Lint 和类型检查")
  ];
  return {
    allPassed: categories.every((category) => category.status === "passed"),
    failedCount: categories.filter((category) => category.status === "failed").length,
    passedCount: categories.filter((category) => category.status === "passed").length,
    hasEvidence: categories.some((category) => category.status !== "gap")
  };
}

export function projectTruthState(project: Project, deliverables: Deliverable[], tasks: AgentState["tasks"], runtime?: AgentState["runtime"]): ProjectTruth["currentState"] {
  const updatedAt = latestProjectTruthTimestamp([project.updatedAt, project.createdAt, ...deliverables.map((item) => item.updatedAt), ...tasks.flatMap((task) => [task.startedAt, task.finishedAt]), runtime?.startedAt, runtime?.finishedAt]);
  if (deliverables.length === 0) return { phase: "discovery", label: "需求理解", detail: "项目分析已完成，实施上下文尚未生成。", updatedAt };
  const deliverableTasks = currentDeliverableTasks(tasks, deliverables);
  const currentTasks = deliverableTasks.filter((task) => !(task.mode === "maintenance" && ["cancelled", "interrupted"].includes(task.status)));
  const activeTasks = currentTasks.filter((task) => task.status === "queued" || task.status === "running").length;
  if (activeTasks > 0) return { phase: "implementing", label: "持续实现中", detail: `${activeTasks} 个 Agent 任务正在处理真实工作区。`, updatedAt };
  if (currentTasks.some((task) => ["failed", "interrupted", "cancelled"].includes(task.status))) return { phase: "blocked", label: "需要处理", detail: "任务存在失败、中断或取消记录，请查看执行证据后继续。", updatedAt };
  const onlyStaleTasksRemain = tasks.length > 0 && deliverableTasks.length === 0;
  if (onlyStaleTasksRemain || runtime?.staleChecks) return { phase: "stale", label: "需求变更待同步", detail: "需求或决策发生变化，旧任务、文件或运行检查需要重新实施或验证。", updatedAt };
  if (runtime?.repair?.status === "running" || runtime?.checks?.status === "running" || currentTasks.some((task) => task.status === "awaiting-review")) return { phase: "verifying", label: "验证中", detail: "项目正在等待运行、文件或任务验证结果。", updatedAt };
  const verification = projectVerificationSummary(project, currentTasks, runtime);
  if (currentTasks.length > 0 && currentTasks.every((task) => task.status === "done") && verification.allPassed) {
    const profile = projectDeliveryProfile(project);
    const evidenceLabels = [
      ...(projectHasUi(project) ? ["页面"] : []),
      ...(profile.capabilities.includes("http-api") ? ["接口"] : []),
      ...(projectUsesDatabaseEvidence(project, currentTasks) ? ["数据"] : []),
      "测试",
      "构建"
    ];
    return { phase: "completed", label: "已完成并通过验证", detail: `实施任务和${evidenceLabels.join("、")}证据均已通过。`, updatedAt };
  }
  if (currentTasks.length > 0 && currentTasks.every((task) => task.status === "done")) return { phase: "verifying", label: verification.failedCount > 0 ? "验证存在失败" : "实现完成，验证待补齐", detail: verification.failedCount > 0 ? "实施任务已完成，但至少一类验证存在失败结果。" : "实施任务已完成，页面、接口、数据、测试或构建证据仍需补齐。", updatedAt };
  return { phase: "context-ready", label: "实施上下文已准备", detail: `${deliverables.length} 项真实实施上下文已生成，可以启动 Agent 实现项目。`, updatedAt };
}

export function materialSourceKindLabel(kind?: Material["sourceKind"]) {
  return kind === "repository" ? "代码仓库" : kind === "prototype" ? "原型文件" : kind === "asset" ? "设计资产" : kind === "link" ? "外部链接" : kind === "note" ? "文字说明" : "文档资料";
}

export function projectRequirementIds(requirements: string[], text: string, additionalText = "") {
  const normalizedText = `${text} ${additionalText}`.trim().toLocaleLowerCase();
  if (!normalizedText) return [];
  return requirements.map((requirement, index) => {
    const normalizedRequirement = requirement.trim().toLocaleLowerCase();
    const terms = [...(normalizedRequirement.match(/[a-z0-9]+/g) || []), ...[...normalizedRequirement.matchAll(/[\u4e00-\u9fff]+/g)].flatMap((match) => {
      const value = match[0];
      return Array.from({ length: Math.max(0, value.length - 1) }, (_, termIndex) => value.slice(termIndex, termIndex + 2));
    })];
    const directMatch = normalizedText.includes(normalizedRequirement) || normalizedRequirement.includes(normalizedText);
    const uniqueTerms = [...new Set(terms)];
    const matchedTerms = uniqueTerms.filter((term) => normalizedText.includes(term));
    const termThreshold = uniqueTerms.length <= 2 ? 1 : uniqueTerms.length <= 5 ? 2 : 3;
    const requirementPaths = normalizedRequirement.match(/\/[a-z0-9_./:-]+/g) || [];
    const hasPathEvidence = requirementPaths.some((path) => path !== "/" && normalizedText.includes(path));
    const termMatch = matchedTerms.length >= termThreshold;
    const finalAcceptanceRequirement = /最终.*验收/.test(normalizedRequirement);
    const finalAcceptanceEvidence = finalAcceptanceRequirement && /最终.*验收/.test(normalizedText);
    const backendEvidence = normalizedRequirement.includes("后端") && normalizedText.includes("src/server");
    const apiContext = /api|接口|路由|请求|curl|状态码/i.test(normalizedText);
    const createReadApiEvidence = /\bget\b/.test(normalizedRequirement) && /\bpost\b/.test(normalizedRequirement) && apiContext && /列表|读取|查询/.test(normalizedText) && /新增|创建|提交/.test(normalizedText);
    const updateDeleteApiEvidence = /\bpatch\b/.test(normalizedRequirement) && /\bdelete\b/.test(normalizedRequirement) && apiContext && /更新|修改|完成切换|勾选/.test(normalizedText) && /删除/.test(normalizedText);
    const databaseEvidence = /sqlite|数据库/i.test(normalizedRequirement) && !/check|检查命令/i.test(normalizedRequirement) && /sqlite|数据库/i.test(normalizedText);
    const databaseCheckEvidence = /db:check|数据库检查命令/i.test(normalizedRequirement) && /db:check/i.test(normalizedText);
    const browserTestEvidence = /前端.*交互.*测试/i.test(normalizedRequirement) && /playwright|cypress|chromium|webkit|firefox|浏览器/i.test(normalizedText);
    const buildStartEvidence = /构建.*启动|build.*start/i.test(normalizedRequirement) && /构建.*启动|build.*start/i.test(normalizedText);
    const matched = finalAcceptanceRequirement
      ? directMatch || finalAcceptanceEvidence
      : directMatch || termMatch || backendEvidence || hasPathEvidence || createReadApiEvidence || updateDeleteApiEvidence || databaseEvidence || databaseCheckEvidence || browserTestEvidence || buildStartEvidence || entryPathRequirementMatches(normalizedRequirement, normalizedText);
    return matched ? `requirement_${index + 1}` : undefined;
  }).filter((id): id is string => Boolean(id));
}

/**
 * Prototype Briefs use IDs such as `requirement-1`, while project scope
 * traceability historically uses `requirement_1`.  They describe the same
 * requirement but must be compared canonically when a task is created.  Keep
 * the persisted project IDs unchanged; normalize only at this boundary.
 */
export function canonicalRequirementId(id: string) {
  const trimmed = id.trim();
  const numeric = trimmed.match(/^requirement[-_](\d+)$/i);
  return numeric ? `requirement-${numeric[1]}` : trimmed;
}

export function buildPrototypeAcceptanceMappings(
  interactions: PrototypeInteraction[],
  requirementIds: string[],
  taskText = ""
) {
  const taskRequirements = new Set(requirementIds.map(canonicalRequirementId));
  const focusedText = focusedTaskText(taskText);
  const normalizedTaskText = focusedText.title.toLocaleLowerCase();
  const acceptanceText = focusedText.acceptance.toLocaleLowerCase();
  const taskTerms = new Set(textTerms(normalizedTaskText));
  const finalTask = /(?:全链路|最终验收|全部交互|核心交互|完整浏览|逐视口)/i.test(`${normalizedTaskText} ${acceptanceText}`);
  const shellTask = /(?:首屏|入口|初始状态|页面骨架|响应式)/i.test(`${normalizedTaskText} ${acceptanceText}`);
  const baselineTask = /(?:运行基线|初始化|基线)/i.test(normalizedTaskText);
  const bookingTask = /(?:预约|表单)/i.test(`${normalizedTaskText} ${acceptanceText}`);
  const portfolioTask = /(?:作品|筛选|搜索)/i.test(`${normalizedTaskText} ${acceptanceText}`);
  const lightboxTask = /灯箱/i.test(`${normalizedTaskText} ${acceptanceText}`);
  const navigationTask = /导航/i.test(`${normalizedTaskText} ${acceptanceText}`);
  return interactions.flatMap((interaction) => {
    const linkedByRequirement = (interaction.requirementIds || []).some((id) => taskRequirements.has(canonicalRequirementId(id)));
    const interactionTerms = new Set(textTerms(`${interaction.id} ${interaction.label} ${interaction.description}`.toLocaleLowerCase()));
    const overlap = [...interactionTerms].filter((term) => taskTerms.has(term));
    const linkedByText = overlap.length >= 2;
    const linkedByShell = shellTask && /(?:initial|brand|portfolio-entry|mobile-nav|hero|首屏|入口|初始)/i.test(`${interaction.id} ${interaction.label}`);
    const linkedByBaseline = baselineTask && /(?:initial|brand|portfolio-entry)/i.test(`${interaction.id} ${interaction.label}`);
    const linkedByDomain = bookingTask && /^booking-/.test(interaction.id)
      || portfolioTask && /^portfolio-/.test(interaction.id)
      || lightboxTask && /^lightbox-/.test(interaction.id)
      || navigationTask && /^mobile-nav-/.test(interaction.id);
    const linked = linkedByRequirement || linkedByText || linkedByShell || linkedByBaseline || linkedByDomain || (finalTask && interactions.length <= 24);
    return linked ? [{ interactionId: interaction.id, acceptanceCriterionIds: ["AC-01"] }] : [];
  });
}

export function focusedTaskText(taskText: string) {
  return {
    title: taskText.split("｜", 1)[0] || taskText,
    acceptance: taskText.match(/验收：([^｜]+)/)?.[1] || ""
  };
}

export function textTerms(value: string) {
  const words = value.match(/[a-z0-9][a-z0-9_-]*/g) || [];
  const cjk = [...value.matchAll(/[\u4e00-\u9fff]+/g)].flatMap((match) => {
    const text = match[0];
    return Array.from({ length: Math.max(0, text.length - 1) }, (_, index) => text.slice(index, index + 2));
  });
  return [...new Set([...words, ...cjk].filter((term) => !["当前", "项目", "需要", "实现", "支持", "验证", "执行", "确认", "测试", "命令", "状态", "完成", "页面", "模拟", "提交", "浏览", "打开", "记录"].includes(term)))];
}

export function supplementalProjectRequirementIds(requirements: string[], text: string, additionalText = "") {
  const normalizedText = `${text} ${additionalText}`.trim().toLocaleLowerCase();
  return requirements
    .map((requirement, index) => entryPathRequirementMatches(requirement.trim().toLocaleLowerCase(), normalizedText) ? `requirement_${index + 1}` : undefined)
    .filter((id): id is string => Boolean(id));
}

export function entryPathRequirementMatches(normalizedRequirement: string, normalizedText: string) {
  const entryPathRequirement = /(?:页面|首页|入口).*(?:路径|路由)/i.test(normalizedRequirement);
  const entryPathEvidence = /(?:index\.html|首页|入口).{0,40}(?:可访问|可运行|启动|检查)/i.test(normalizedText);
  return entryPathRequirement && entryPathEvidence;
}

export function materialPurposeLabel(purpose?: Material["purpose"]) {
  return purpose === "asset" ? "最终使用" : purpose === "reference" ? "参考" : "约束";
}

export function deliverableStatusLabel(status?: Deliverable["status"]) {
  return status === "approved" ? "已批准" : status === "changes-requested" ? "需修改" : status === "review" ? "待审阅" : "草案";
}

export function runtimeStatusLabel(status: string) {
  return status === "passed" || status === "running" ? status === "passed" ? "通过" : "进行中" : status === "failed" ? "失败" : status === "starting" ? "启动中" : status === "stopped" ? "已停止" : "未启动";
}

export function latestProjectTruthTimestamp(values: Array<string | undefined>) {
  return values.filter((value): value is string => Boolean(value)).sort().at(-1) || new Date(0).toISOString();
}

function assertBackupFileEncoding(contentBase64: string, name: string) {
  // Buffer's decoder silently ignores invalid characters and truncated padding.
  // Exported v1 bundles use canonical base64, including the empty-file encoding.
  if (Buffer.from(contentBase64, "base64").toString("base64") !== contentBase64) throw new Error(`备份素材文件编码损坏：${name}`);
}

function assertImportShape(input: unknown) {
  const pending: Array<{ value: unknown; depth: number }> = [{ value: input, depth: 0 }];
  let nodes = 0;
  while (pending.length) {
    const current = pending.pop()!;
    nodes += 1;
    if (nodes > MAX_IMPORT_NODES) throw new Error("导入包结构过大");
    if (current.depth > MAX_IMPORT_DEPTH) throw new Error("导入包嵌套层级过深");
    if (Array.isArray(current.value)) {
      if (current.value.length > MAX_IMPORT_ARRAY_ITEMS) throw new Error("导入包数组项目过多");
      current.value.forEach((item) => pending.push({ value: item, depth: current.depth + 1 }));
    } else if (isRecord(current.value)) {
      const entries = Object.entries(current.value);
      if (entries.length > MAX_IMPORT_OBJECT_KEYS) throw new Error("导入包对象字段过多");
      entries.forEach(([, value]) => pending.push({ value, depth: current.depth + 1 }));
    }
  }
}

function decodedBase64Bytes(contentBase64: string) {
  const padding = contentBase64.endsWith("==") ? 2 : contentBase64.endsWith("=") ? 1 : 0;
  return Math.floor(contentBase64.length * 3 / 4) - padding;
}

function assertImportFiles(files: Record<string, unknown>) {
  const keys = Object.keys(files);
  if (keys.length > MAX_IMPORT_FILE_COUNT) throw new Error("导入包文件数量超过上限");
  let totalBytes = 0;
  for (const [storageKey, file] of Object.entries(files)) {
    if (!storageKey || !isRecord(file) || typeof file.name !== "string" || typeof file.mimeType !== "string" || typeof file.contentBase64 !== "string") throw new Error("备份素材文件不完整");
    const bytes = decodedBase64Bytes(file.contentBase64);
    if (bytes < 0 || bytes > MAX_IMPORT_FILE_BYTES) throw new Error(`备份素材文件超过 ${MAX_IMPORT_FILE_BYTES / 1024 / 1024}MB 上限：${file.name}`);
    totalBytes += bytes;
    if (totalBytes > MAX_IMPORT_TOTAL_FILE_BYTES) throw new Error(`备份素材总大小超过 ${MAX_IMPORT_TOTAL_FILE_BYTES / 1024 / 1024}MB 上限`);
    assertBackupFileEncoding(file.contentBase64, file.name);
  }
}

export function parseProjectBackup(input: unknown): ProjectBackup {
  assertImportShape(input);
  if (!isRecord(input) || input.format !== "specpilot-project-backup" || input.version !== 1) throw new Error("项目备份格式或版本不正确");
  if (!isRecord(input.project) || typeof input.project.id !== "string" || typeof input.project.name !== "string" || !Array.isArray(input.project.materials)) throw new Error("项目备份缺少项目数据");
  if (!Array.isArray(input.deliverables) || !Array.isArray(input.agentCheckpoints) || !Array.isArray(input.revisions) || !isRecord(input.deliverableHistory) || !isRecord(input.deliverableComments) || !isRecord(input.materialHistory) || !isRecord(input.files)) throw new Error("项目备份内容不完整");
  assertImportFiles(input.files);
  if (isRecord(input.project.companyTemplate)) {
    if (!Array.isArray(input.project.companyTemplate.files)) throw new Error("项目备份公司模板缺少文件");
    normalizeCompanyTemplateFiles(input.project.companyTemplate.files as CompanyTemplate["files"]);
  }
  return structuredClone(input) as ProjectBackup;
}

export function parseWorkspaceResourceBundle(input: unknown): WorkspaceResourceBundle {
  assertImportShape(input);
  if (!isRecord(input) || input.format !== "specpilot-workspace-resources" || input.version !== 1) throw new Error("工作区资源包格式或版本不正确");
  if (!Array.isArray(input.workspaceMaterials) || !isRecord(input.workspaceMaterialHistory) || !Array.isArray(input.designSystems) || !Array.isArray(input.projectTemplates) || !isRecord(input.files)) throw new Error("工作区资源包内容不完整");
  assertImportFiles(input.files);
  const bundle = { ...structuredClone(input), prototypeStarters: Array.isArray(input.prototypeStarters) ? input.prototypeStarters : [], companyTemplates: Array.isArray(input.companyTemplates) ? input.companyTemplates : [] } as WorkspaceResourceBundle;
  for (const template of bundle.companyTemplates) {
    if (!template || typeof template.id !== "string" || typeof template.name !== "string" || !Array.isArray(template.files)) throw new Error("工作区公司模板不完整");
    normalizeCompanyTemplateFiles(template.files);
  }
  const storageKeys = new Set([...bundle.workspaceMaterials, ...Object.values(bundle.workspaceMaterialHistory).flat()].flatMap((material) => material.storageKey ? [material.storageKey] : []));
  storageKeys.forEach((storageKey) => { if (!bundle.files[storageKey]) throw new Error(`工作区资源包缺少素材文件：${storageKey}`); });
  return bundle;
}

export function remapWorkspaceBundleMaterial(material: Material, idMap: Map<string, string>, storageMap: Map<string, string>): Material {
  return { ...structuredClone(material), id: material.id ? idMap.get(material.id) || material.id : material.id, storageKey: material.storageKey ? storageMap.get(material.storageKey) : undefined, workspaceMaterialId: undefined };
}

export function uniqueImportedId(originalId: string, prefix: string, existing: Set<string>) {
  let id = originalId;
  while (existing.has(id)) id = `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  existing.add(id); return id;
}

export function importedResourceName(name: string, existingNames: string[]) {
  let candidate = name;
  if (existingNames.includes(candidate)) {
    let index = 1; candidate = `${name}（导入）`;
    while (existingNames.includes(candidate)) { index += 1; candidate = `${name}（导入 ${index}）`; }
  }
  existingNames.push(candidate); return candidate;
}

export function projectBackupStorageKeys(backup: ProjectBackup) {
  const records: Array<Material | MaterialSnapshot> = [
    ...backup.project.materials,
    ...Object.values(backup.materialHistory).flat(),
    ...(backup.agent?.tasks || []).flatMap((task) => task.materialSnapshots || []),
    ...backup.agentCheckpoints.flatMap((checkpoint) => checkpoint.tasks).flatMap((task) => task.materialSnapshots || [])
  ];
  return new Set(records.flatMap((record) => record.storageKey ? [record.storageKey] : []));
}

export function remapBackupProject(project: Project, projectId: string, storageMap: Map<string, string>, name: string, now: string, workspacePath: string): Project {
  // A backup contains user-authored shell commands, but importing it creates a
  // new local workspace whose dependencies and trust boundary are unknown.
  // Never execute those commands implicitly in the new project; require the
  // user to review and save fresh runtime/validation settings first.
  const importedRuntimeConfig = project.runtimeConfig || { providerId: "" as const, testCommand: "", lintCommand: "", typecheckCommand: "", buildCommand: "" };
  return {
    ...structuredClone(project),
    memory: project.memory && { ...structuredClone(project.memory), pending: [] },
    id: projectId,
    name,
    workspacePath,
    runtimeConfig: {
      providerId: importedRuntimeConfig.providerId,
      workspacePath,
      startCommand: "",
      pageCheckPath: "",
      apiHealthCheckPath: "",
      databaseCheckCommand: "",
      testCommand: "",
      lintCommand: "",
      typecheckCommand: "",
      buildCommand: ""
    },
    materials: project.materials.map((material) => remapBackupMaterial(material, storageMap)),
    createdAt: now,
    updatedAt: now
  };
}

export function remapBackupAgent(agent: AgentState, projectId: string, storageMap: Map<string, string>, workspacePath: string): AgentState {
  // This bundle restores project records, not the implementation workspace.
  // Historical outputs remain inspectable but never certify the new directory.
  const now = new Date().toISOString();
  const reason = "项目由备份导入，实施工作区代码未恢复，历史实现与运行证据需要重新验证";
  const marker = { staleAt: now, reason, revisionId: `backup-import:${projectId}` };
  const validations = (items: ValidationResult[]) => items.map(item => ({ ...structuredClone(item), stale: marker }));
  const changes = (items: AgentState["changes"]) => items.map(item => ({ ...structuredClone(item), stale: marker }));
  const runtime = agent.runtime ? {
    ...structuredClone(agent.runtime), status: "stopped" as const, workspacePath,
    pid: undefined, port: undefined, url: undefined, finishedAt: now, error: reason, staleChecks: marker,
    checks: agent.runtime.checks ? { ...structuredClone(agent.runtime.checks), ...(agent.runtime.checks.status === "running" ? { status: "failed" as const, finishedAt: now } : {}) } : undefined,
    repair: agent.runtime.repair ? { ...structuredClone(agent.runtime.repair), status: "stopped" as const, message: reason, finishedAt: now } : undefined
  } : undefined;
  return {
    ...structuredClone(agent),
    projectId,
    taskStats: undefined, taskNextCursor: undefined, hasMoreTasks: undefined,
    tasks: agent.tasks.map((task) => ({
      ...structuredClone(task),
      status: ["queued", "running", "awaiting-review"].includes(task.status) ? "interrupted" : task.status,
      detail: reason,
      stale: marker,
      verificationStatus: "gaps",
      checkpointId: undefined,
      process: undefined,
      allowedPaths: undefined,
      resumeFrom: undefined,
      executionStage: undefined,
      stageStartedAt: undefined,
      lastHeartbeatAt: undefined,
      deadlineAt: undefined,
      runState: task.runState ? { ...structuredClone(task.runState), status: "paused" as const, allowedPaths: [], lastCheckpointId: undefined, pauseReason: reason, updatedAt: now } : undefined,
      workspacePath,
      validations: task.validations ? validations(task.validations) : undefined,
      changes: task.changes ? changes(task.changes) : undefined,
      materialSnapshots: task.materialSnapshots?.map((snapshot) => remapBackupMaterial(snapshot, storageMap))
    })),
    validations: validations(agent.validations || []),
    changes: changes(agent.changes || []),
    tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 },
    runtime,
    rollback: { version: "—", checkedAt: "—", canRollback: false }
  };
}

export function remapBackupImprovementRun(run: ImprovementRun, projectId: string): ImprovementRun {
  const active = ["queued", "running", "awaiting-validation"].includes(run.status);
  const now = new Date().toISOString();
  return { ...structuredClone(run), projectId, jobId: undefined, ...(active ? {
    status: "interrupted" as const, updatedAt: now, finishedAt: now,
    error: { code: "BACKUP_IMPORTED", message: "项目由备份导入，原改进任务未恢复，请基于当前版本重新发起" }
  } : {}) };
}

export function remapMaterialHistory(history: Record<string, Material[]>, storageMap: Map<string, string>) {
  return Object.fromEntries(Object.entries(history).map(([materialId, versions]) => [materialId, versions.map((material) => remapBackupMaterial(material, storageMap))]));
}

export function remapBackupMaterial<T extends Material | MaterialSnapshot>(material: T, storageMap: Map<string, string>): T {
  const storageKey = material.storageKey ? storageMap.get(material.storageKey) : undefined;
  const remapped = { ...structuredClone(material), ...(storageKey ? { storageKey } : { storageKey: undefined }) } as T & { workspaceMaterialId?: string };
  if ("workspaceMaterialId" in remapped) remapped.workspaceMaterialId = undefined;
  return remapped;
}

export function importedProjectName(name: string, existingNames: string[]) {
  if (!existingNames.includes(name)) return name;
  let candidate = `${name}（导入）`;
  let index = 2;
  while (existingNames.includes(candidate)) candidate = `${name}（导入 ${index++}）`;
  return candidate;
}

export function isRecord(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === "object" && !Array.isArray(value); }

export function nowTime() { return new Date().toLocaleTimeString("zh-CN", { hour12: false }).slice(0, 8); }
export function agentResumeStageLabel(stage: AgentResumeStage) { return stage === "implementation" ? "Agent 实现阶段" : stage === "test" ? "测试" : stage === "lint" ? "Lint" : stage === "typecheck" ? "类型检查" : "构建"; }
export function interruptedResumeStage(task: AgentState["tasks"][number]): AgentResumeStage {
  if (task.resumeFrom) return task.resumeFrom;
  if (task.changes === undefined || !task.checkpointId || !task.workspacePath) return "implementation";
  const order: AgentResumeStage[] = ["test", "lint", "typecheck", "build"];
  return order.find((stage) => !task.validations?.some((validation) => validation.kind === stage && validation.status !== "failed")) || "build";
}

export function materialStorageRoot() { return resolve(process.env.SPECPILOT_MATERIAL_DIR || ".specpilot/materials"); }
export function projectWorkspaceRoot() {
  if (process.env.SPECPILOT_PROJECT_WORKSPACE_DIR) return resolve(process.env.SPECPILOT_PROJECT_WORKSPACE_DIR);
  if (process.env.SPECPILOT_DATA_DIR) return resolve(process.env.SPECPILOT_DATA_DIR, "workspaces");
  if (process.platform === "win32" && process.env.APPDATA) return resolve(process.env.APPDATA, "SpecPilot", "workspaces");
  if (process.platform === "darwin") return resolve(homedir(), "Library", "Application Support", "SpecPilot", "workspaces");
  return resolve(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "specpilot", "workspaces");
}
export function projectWorkspacePath(projectId: string) { return resolve(projectWorkspaceRoot(), projectId); }
export function prototypeRunRoot(projectId: string) {
  const segment = safeSegment(projectId);
  return resolve(process.env.SPECPILOT_PROTOTYPE_RUN_DIR || join(projectWorkspaceRoot(), ".prototype-runs"), !segment || /^\.{1,2}$/.test(segment) ? "project" : segment);
}
export function resolvePrototypeRecoveryWorkspace(projectId: string, workspace?: string) {
  const runRoot = prototypeRunRoot(projectId);
  const directory = (path: string) => {
    try { return lstatSync(path).isDirectory(); } catch { return false; }
  };
  // The configured parent may be an alias, but individual projects and runs
  // must remain real directories rather than links into another project.
  const roots = [runRoot, resolve(process.cwd(), ".specpilot", "prototype-runs", basename(runRoot))].filter(directory);
  const trusted = (candidate: string) => {
    const path = resolve(candidate);
    if (!directory(path)) return false;
    let owned = false;
    try { owned = roots.some(root => dirname(path) === root && dirname(realpathSync(path)) === realpathSync(root)); }
    catch { return false; }
    if (!owned) return false;
    return ["PROJECT.md", "generation-context.json", "prototype-brief.json"].every(name => {
      try { return lstatSync(join(path, name)).isFile(); }
      catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT"; }
    });
  };
  if (workspace) {
    if (!trusted(workspace)) throw new ProjectServiceError("PROTOTYPE_RECOVERY_WORKSPACE_INVALID", "请选择当前项目的原型生成目录；其他项目目录和符号链接不适用于恢复");
    return resolve(workspace);
  }
  return roots.flatMap(root => readdirSync(root).map(name => join(root, name)))
    .filter(trusted)
    .filter(path => existsSync(join(path, "artifact", "index.html")))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
}
export function safeSegment(value: string) { return value.replace(/[^a-zA-Z0-9._-]/g, "_"); }
export function safeFileName(value: string) { return basename(value).replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "material.bin"; }
export function safeExportFileName(value: string) { return value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").replace(/\s+/g, " ").trim().slice(0, 80) || "specpilot"; }
export function defaultMaterialSourceKind(type: Material["type"]): NonNullable<Material["sourceKind"]> { return type === "idea" ? "note" : type === "code" ? "repository" : type === "prototype" ? "prototype" : type === "asset" ? "asset" : "document"; }
export function isTextMaterial(name: string, mimeType: string) { return isOfficeDocument(name, mimeType) || mimeType.startsWith("text/") || ["application/json", "application/xml", "image/svg+xml"].includes(mimeType) || /\.(md|txt|csv|json|ya?ml|xml|html?|css|js|jsx|mjs|cjs|ts|tsx|py|go|rs|java|sh|sql|toml|ini|vue|svelte|svg)$/i.test(name); }
export function extractMaterialContent(path: string, name: string, mimeType: string, size?: number): string {
  if (isOfficeDocument(name, mimeType)) {
    try {
      const buf = readFileSync(path);
      if (/\.xlsx$/i.test(name)) {
        return extractXlsxToMarkdown(buf).markdown;
      }
      return extractDocxToMarkdown(buf).markdown;
    } catch {
      // Fallback to textLike
    }
  }
  const textLike = isTextMaterial(name, mimeType);
  return textLike ? readFileSync(path, "utf8").slice(0, 100000) : `[二进制文件 ${Math.round((size || 0) / 1024)}KB]`;
}
export function storedMaterialPath(storageKey: string) {
  const root = materialStorageRoot();
  const path = resolve(root, storageKey);
  if (path !== root && !path.startsWith(`${root}/`)) throw new Error("素材存储路径无效");
  return path;
}
export function removeStoredMaterial(storageKey: string) { rmSync(storedMaterialPath(storageKey), { force: true }); }
export function readMaterialContent(material: Material) {
  if (material.storageKey) {
    const path = storedMaterialPath(material.storageKey);
    if (!existsSync(path)) return undefined;
    return { content: readFileSync(path), name: material.name || material.label, mimeType: material.mimeType || "application/octet-stream" };
  }
  if (material.content !== undefined) return { content: Buffer.from(material.content, "utf8"), name: material.name || material.label, mimeType: material.mimeType || "text/plain" };
  return undefined;
}

export function materialStorageStats(records: Array<Material | MaterialSnapshot>, materialCount: number, historyVersions: number, taskSnapshots: number): MaterialStorageStats {
  const storageKeys = new Set(records.flatMap((material) => material.storageKey ? [material.storageKey] : []));
  let totalBytes = records.reduce((sum, material) => sum + (!material.storageKey && material.content !== undefined ? Buffer.byteLength(material.content) : 0), 0);
  let storedFiles = 0;
  storageKeys.forEach((storageKey) => {
    const path = storedMaterialPath(storageKey);
    if (!existsSync(path)) return;
    storedFiles += 1;
    totalBytes += statSync(path).size;
  });
  return { materialCount, currentVersions: materialCount, historyVersions, taskSnapshots, storedFiles, totalBytes };
}

export function compareMaterialVersions(versions: Material[] | undefined, fromVersion: number, toVersion: number): MaterialVersionComparison | undefined {
  const from = versions?.find((material) => (material.version || 1) === fromVersion);
  const to = versions?.find((material) => (material.version || 1) === toVersion);
  const fromContent = from ? readMaterialContent(from) : undefined;
  const toContent = to ? readMaterialContent(to) : undefined;
  if (!from || !to || !fromContent || !toContent) return undefined;
  const binary = !isTextMaterial(from.name || from.label, from.mimeType || "") || !isTextMaterial(to.name || to.label, to.mimeType || "");
  if (binary) {
    const fromHash = createHash("sha256").update(fromContent.content).digest("hex");
    const toHash = createHash("sha256").update(toContent.content).digest("hex");
    const changed = fromHash !== toHash;
    return { binary: true, fromVersion, toVersion, summary: changed ? `二进制内容已变化，大小 ${fromContent.content.length} → ${toContent.content.length} 字节` : "二进制内容一致", diff: `v${fromVersion}  ${fromContent.content.length} bytes  sha256:${fromHash}\nv${toVersion}  ${toContent.content.length} bytes  sha256:${toHash}` };
  }
  const result = createTextDiff(fromContent.content.toString("utf8"), toContent.content.toString("utf8"));
  return { binary: false, fromVersion, toVersion, summary: result.summary, diff: result.diff };
}

export function createTextDiff(fromText: string, toText: string) {
  const fromLines = fromText.split("\n");
  const toLines = toText.split("\n");
  let prefix = 0;
  while (prefix < fromLines.length && prefix < toLines.length && fromLines[prefix] === toLines[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < fromLines.length - prefix && suffix < toLines.length - prefix && fromLines[fromLines.length - 1 - suffix] === toLines[toLines.length - 1 - suffix]) suffix += 1;
  const removed = fromLines.slice(prefix, fromLines.length - suffix);
  const added = toLines.slice(prefix, toLines.length - suffix);
  const unchangedBefore = fromLines.slice(Math.max(0, prefix - 3), prefix).map((line) => `  ${line}`);
  const unchangedAfter = suffix > 0 ? fromLines.slice(fromLines.length - suffix, Math.min(fromLines.length, fromLines.length - suffix + 3)).map((line) => `  ${line}`) : [];
  const diff = [...unchangedBefore, ...removed.map((line) => `- ${line}`), ...added.map((line) => `+ ${line}`), ...unchangedAfter].join("\n") || "  内容一致";
  return { summary: removed.length || added.length ? `新增 ${added.length} 行，删除 ${removed.length} 行` : "文本内容一致", diff };
}

export function formatDeliverable(deliverable: Deliverable) {
  return [`# ${deliverable.title}`, ...deliverable.lines].join("\n");
}

export function agentTaskStatusLabel(status: AgentState["tasks"][number]["status"]) {
  return status === "done" ? "已完成" : status === "running" ? "执行中" : status === "queued" ? "待执行" : status === "awaiting-review" ? "待审阅" : status === "failed" ? "失败" : status === "cancelled" ? "已取消" : "已中断";
}

export function validationKindLabel(kind: AgentState["validations"][number]["kind"]) {
  return kind === "test" ? "测试" : kind === "lint" ? "Lint" : kind === "typecheck" ? "类型检查" : "构建";
}

export function validationStatusLabel(status: AgentState["validations"][number]["status"]) {
  return status === "passed" ? "通过" : status === "failed" ? "失败" : "跳过";
}

export function agentTaskProviderLabel(task: AgentState["tasks"][number]) {
  const provider = task.providerName || task.agent || "未记录";
  return `${provider}${task.providerId ? ` (${task.providerId})` : ""}${task.model ? ` · ${task.model}` : ""}`;
}

export function agentTaskDurationLabel(durationMs?: number) {
  if (durationMs === undefined) return "未记录";
  if (durationMs < 1000) return `${durationMs} 毫秒`;
  const seconds = durationMs / 1000;
  return seconds < 60 ? `${seconds.toFixed(seconds < 10 ? 1 : 0)} 秒` : `${Math.floor(seconds / 60)} 分 ${Math.round(seconds % 60)} 秒`;
}

export const HANDOFF_LOG_LIMIT = 30;

export function projectReviewStatusLabel(review?: ProjectReview) {
  return review?.status === "approved" ? "已通过" : review?.status === "changes-requested" ? "需修改" : "待完成";
}

export function handoffStatusItems(deliverables: Deliverable[], review?: ProjectReview, agent?: AgentState) {
  const approvedDeliverables = deliverables.filter((deliverable) => deliverable.status === "approved").length;
  const completedTasks = agent?.tasks.filter((task) => task.status === "done").length || 0;
  const executionReady = Boolean(agent?.tasks.length) && completedTasks === agent?.tasks.length;
  const handoffReady = review?.status === "approved" && approvedDeliverables === deliverables.length && executionReady;
  return [
    `最终交接：${handoffReady ? "已就绪" : "待完成"}`,
    `项目检查：${projectReviewStatusLabel(review)}`,
    `交付物批准：${approvedDeliverables}/${deliverables.length}`,
    `Agent 任务：${completedTasks}/${agent?.tasks.length || 0} 已完成`
  ];
}

export function projectReviewItems(review?: ProjectReview) {
  return PROJECT_REVIEW_ITEMS.map((item) => `${review?.checks[item] ? "已确认" : "待确认"} · ${item}`);
}

export function revisionItems(revisions: ProjectRevision[], deliverables: Deliverable[]) {
  return revisions.filter(revision => !revision.kind).map((revision) => {
    const affected = revision.affectedDeliverables.map((id) => deliverables.find((deliverable) => deliverable.id === id)?.title || id).join("、");
    return `${revision.createdAt} · ${revision.request}${affected ? ` · 影响：${affected}` : ""}`;
  });
}

export function createExecutionMarkdown(agent?: AgentState) {
  if (!agent || (agent.tasks.length === 0 && agent.logs.length === 0)) return "";
  const taskSections = agent.tasks.map((task) => [
    `### ${task.title}`,
    `- Provider：${agentTaskProviderLabel(task)}`,
    `- 状态：${agentTaskStatusLabel(task.status)}`,
    `- 进度：${task.progress}%`,
    `- 结果：${task.detail}`,
    task.implementationTarget ? `- 目标技术栈：${implementationTargetLabel(task.implementationTarget)}` : "",
    `- 开始时间：${task.startedAt || "未记录"}`,
    `- 结束时间：${task.finishedAt || "未记录"}`,
    `- 执行耗时：${agentTaskDurationLabel(task.durationMs)}`,
    task.workspacePath ? `- 工作区：${task.workspacePath}` : "",
    task.acceptanceCriteria?.length ? "- 验收标准：" : "",
    ...(task.acceptanceCriteria || []).map((item) => `  - ${item}`),
    task.changes?.length ? "- 文件变更：" : "",
    ...(task.changes || []).map((change) => `  - ${change.type === "added" ? "新增" : change.type === "deleted" ? "删除" : "修改"} ${change.path} · ${change.review === "accepted" ? "已接受" : change.review === "rejected" ? "已拒绝" : "待审阅"}`),
    task.validations?.length ? "- 验证结果：" : "",
    ...(task.validations || []).map((validation) => `  - ${validationKindLabel(validation.kind)}：${validationStatusLabel(validation.status)}${validation.command ? ` · ${validation.command}` : ""}`)
  ].filter(Boolean).join("\n")).join("\n\n");
  const recentLogs = agent.logs.slice(-HANDOFF_LOG_LIMIT);
  return [
    "## Agent 执行记录",
    `- 任务：${agent.tasks.length} 个`,
    `- 已完成：${agent.tasks.filter((task) => task.status === "done").length} 个`,
    `- 待审阅：${agent.tasks.filter((task) => task.status === "awaiting-review").length} 个`,
    `- 文件变更：${agent.tasks.reduce((total, task) => total + (task.changes?.length || 0), 0)} 个`,
    `- 运行日志：${agent.logs.length} 条`,
    "",
    taskSections,
    recentLogs.length ? "\n### 运行日志" : "",
    recentLogs.length && recentLogs.length < agent.logs.length ? `> 最近 ${recentLogs.length} / ${agent.logs.length} 条；JSON 导出包含完整日志。` : "",
    ...recentLogs.map((entry) => `- ${entry}`)
  ].filter(Boolean).join("\n");
}

export function createHandoffMarkdown(project: Project, deliverables: Deliverable[], revisions: ProjectRevision[], review?: ProjectReview, agent?: AgentState) {
  const statusLabel = (status?: Deliverable["status"]) => status === "approved" ? "已批准" : status === "changes-requested" ? "已退回" : status === "review" ? "待审阅" : "草案";
  const execution = createExecutionMarkdown(agent);
  const changeHistory = revisionItems(revisions, deliverables);
  const sections = deliverables.map((deliverable) => [
    `## ${deliverable.title}`,
    `- 类型：${deliverable.id}`,
    `- 版本：v${deliverable.version || 1}`,
    `- 状态：${statusLabel(deliverable.status)}`,
    ...(deliverable.reviewReason ? [`- 退回原因：${deliverable.reviewReason}`] : []),
    "",
    ...(isMarkdownDocumentId(deliverable.id) ? [proposalMarkdown(deliverable.lines)] : documentMarkdownLines(deliverable.lines))
  ].join("\n")).join("\n\n");
  return [
    `# ${project.name} · 完整交付包`,
    "",
    `> ${project.summary}`,
    "",
    "## 交接状态",
    ...handoffStatusItems(deliverables, review, agent).map((item) => `- ${item}`),
    "",
    "## 项目评审",
    `- 状态：${projectReviewStatusLabel(review)}`,
    `- 更新时间：${review?.updatedAt || "未记录"}`,
    ...projectReviewItems(review).map((item) => `- ${item}`),
    "",
    "## 修改记录",
    ...(changeHistory.length ? changeHistory.map((item) => `- ${item}`) : ["- 暂无"]),
    "",
    "## 项目范围",
    ...project.scope.map((item) => `- ${item}`),
    "",
    "## 待确认项",
    ...(project.missing.length ? project.missing.map((item) => `- ${item}`) : ["- 暂无"]),
    "",
    sections,
    ...(execution ? ["", execution] : []),
    ""
  ].join("\n");
}

export function documentMarkdownLines(lines: string[]): string[] {
  const sections = documentSections(lines);
  return sections ? sections.flatMap((section) => [`### ${section.title}`, ...section.items.flatMap((item) => [item.includes("\n") ? item : `- ${item}`, ""]), ""]) : lines.map((line, index) => `${index + 1}. ${line}`);
}

export function createHandoffHtml(title: string, markdown: string) {
  const body = renderProposalHtml(markdown);
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)} · 完整交付包</title><style>body{margin:0;background:#f7f2ed;color:#443831;font:15px/1.75 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}main{max-width:920px;margin:40px auto;padding:36px 42px;border:1px solid #eadfd7;border-radius:16px;background:#fffdfb;box-shadow:0 18px 50px rgba(92,60,38,.08)}table{display:block;overflow-x:auto;border-collapse:collapse}td,th{padding:6px 12px;text-align:left;border:1px solid #eadfd7}blockquote{margin-inline:0;padding-inline-start:1em;border-inline-start:3px solid #eadfd7}pre{margin:0;white-space:pre-wrap;word-break:break-word;font:inherit} @media(max-width:700px){main{margin:0;padding:24px;border:0;border-radius:0}}</style></head><body><main>${body}</main></body></html>`;
}

export function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[character]!);
}

export function normalizeAcceptanceCriteria(title: string, acceptanceCriteria?: string[], validationCriterion = "项目配置的测试和构建命令通过") {
  const criteria = acceptanceCriteria?.map((item) => item.trim()).filter(Boolean) || [];
  return criteria.length > 0 ? criteria : [title, validationCriterion, "所有文件变更完成逐文件审阅"];
}

export function projectValidationCriterion(project: Project, requirements: TaskVerificationRequirement[] = []) {
  const kinds = new Set<AcceptanceEvidenceKind>(["test"]);
  if (projectHasUi(project) || project.runtimeConfig?.buildCommand?.trim()) kinds.add("build");
  if (project.runtimeConfig?.lintCommand?.trim()) kinds.add("lint");
  if (project.runtimeConfig?.typecheckCommand?.trim()) kinds.add("typecheck");
  for (const requirement of requirements) for (const kind of requirement.evidenceKinds) if (["test", "lint", "typecheck", "build"].includes(kind)) kinds.add(kind);
  const labels = [...kinds].map((kind) => ({ test: "测试", lint: "Lint", typecheck: "类型检查", build: "构建" })[kind as "test" | "lint" | "typecheck" | "build"]);
  return `项目配置的${labels.join(labels.length === 2 ? "和" : "、")}命令通过`;
}

export function sameProjectRuntime(left: ProjectRuntimeConfig, right: ProjectRuntimeConfig) {
  return left.providerId === right.providerId
    && left.workspacePath === right.workspacePath
    && (left.startCommand || "") === (right.startCommand || "")
    && left.port === right.port
    && (left.pageCheckPath || "") === (right.pageCheckPath || "")
    && (left.apiHealthCheckPath || "") === (right.apiHealthCheckPath || "")
    && (left.databaseCheckCommand || "") === (right.databaseCheckCommand || "")
    && left.testCommand === right.testCommand
    && left.buildCommand === right.buildCommand
    && left.lintCommand === right.lintCommand
    && left.typecheckCommand === right.typecheckCommand;
}

export function implementationTargetLabel(target: ImplementationTarget) {
  return target === "html" ? "HTML / CSS / JavaScript" : target === "react" ? "React" : target === "next" ? "Next.js" : target === "vue" ? "Vue" : "按技术方案与现有工作区判断";
}

export function implementationTargetAcceptance(target: ImplementationTarget) {
  return target === "auto" ? "保持已批准技术方案和现有工作区的技术栈，不自行替换框架" : `最终前端使用 ${implementationTargetLabel(target)} 实现`;
}

export function prototypeResourceFromOfficial(item: OfficialMaterial, kind: PrototypeGenerationResource["kind"]): PrototypeGenerationResource {
  return { id: item.id, source: "official", kind, label: item.label, description: item.description, version: item.release, files: structuredClone(item.files) };
}

export function prototypeResourceFromDesignSystem(item: DesignSystem): PrototypeGenerationResource {
  return { id: item.id, source: "design-system", kind: "design-system", label: item.name, description: item.description, version: item.updatedAt, files: structuredClone(item.files) };
}

export function prototypeResourceFromStarter(item: PrototypeStarter): PrototypeGenerationResource {
  return {
    id: item.id,
    source: "starter",
    kind: "starter",
    label: item.name,
    description: item.description,
    version: item.updatedAt,
    files: item.artifact.files.map((file) => ({ ...file, label: file.path, role: file.path === item.artifact.entryPath ? "template" : "asset", size: Buffer.byteLength(file.content, file.encoding || "utf8") }))
  };
}

export function prototypeResourceFromCompanyTemplate(item: CompanyTemplate): PrototypeGenerationResource {
  return {
    id: item.id,
    source: "company-template",
    kind: "starter",
    label: item.name,
    description: `${item.capability === "code" ? "原始源码（运行状态待检查）" : "视觉参考"} · ${item.manifest.framework} · 沿用：${item.manifest.preserve.join("、")} · 可替换：${item.manifest.replace.join("、")}`,
    version: item.version,
    files: structuredClone(item.files)
  };
}

export function prototypeGenerationRequestLabel(context: PrototypeGenerationContext) {
  const selected = [context.starter?.label, context.designSystem?.label, ...context.assetPacks.map((item) => item.label)].filter(Boolean).join("、");
  const modes: Record<NonNullable<PrototypeGenerationContext["visualMode"]>, string> = { auto: "自动视觉方向", editorial: "编辑式视觉方向", product: "产品工作台视觉方向", expressive: "表达式视觉方向" };
  return `${context.starter ? "基于原型样板重新生成" : "重新生成原型"}${selected ? `：${selected}` : ""}${context.visualMode ? `；${modes[context.visualMode]}` : ""}${context.request ? `；${context.request}` : ""}`;
}

export function uniqueStrings(values: string[]) {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

export function currentDeliverableTasks(tasks: AgentTask[], deliverables: Deliverable[]) {
  const currentVersions = new Map(deliverables.map((deliverable) => [deliverable.id, deliverable.version || 1]));
  const linkedTaskIds = new Map(deliverables
    .filter((deliverable) => deliverable.linkedTaskIds?.length)
    .map((deliverable) => [deliverable.id, new Set(deliverable.linkedTaskIds!)]));
  const candidates = tasks.filter((task) => {
    if (task.stale) return false;
    if (!task.sourceDeliverableId) return true;
    const linked = linkedTaskIds.get(task.sourceDeliverableId);
    if (linked && !linked.has(task.id)) return false;
    const currentVersion = currentVersions.get(task.sourceDeliverableId);
    return currentVersion === undefined || (task.sourceDeliverableVersion || 1) === currentVersion;
  });
  // Once tasks carry an explicit deliverable version, source-less legacy and
  // maintenance records remain history instead of overriding the current run.
  return candidates.some((task) => task.sourceDeliverableId)
    ? candidates.filter((task) => task.sourceDeliverableId)
    : candidates;
}

export function designSystemFiles(input: DesignSystemContent): OfficialMaterialFile[] {
  return [
    designSystemFile("preview.html", "界面预览", "text/html", "preview", input.previewHtml),
    designSystemFile("tokens.css", "设计变量", "text/css", "tokens", input.tokensCss),
    designSystemFile("DESIGN.md", "使用规范", "text/markdown", "spec", input.designMarkdown)
  ];
}

export function designSystemFile(path: string, label: string, mimeType: string, role: OfficialMaterialFile["role"], content: string): OfficialMaterialFile {
  return { path, label, mimeType, role, content, size: Buffer.byteLength(content) };
}

export function normalizeProjectTemplateContent(input: ProjectTemplateContent): ProjectTemplateContent {
  const order: Deliverable["id"][] = ["prd", "prototype", "technical", "plan", "task"];
  return {
    name: input.name.trim(), description: input.description.trim(), tags: uniqueStrings(input.tags).slice(0, 8), projectType: input.projectType,
    starterPrompt: input.starterPrompt.trim(), scope: uniqueStrings(input.scope).slice(0, 30),
    deliverables: order.map((id) => { const source = input.deliverables.find((item) => item.id === id)!; return { id, title: source.title.trim(), lines: uniqueStrings(source.lines) }; })
  };
}

export function createAgentState(projectId: string): AgentState {
  return {
    projectId,
    tasks: [],
    timeline: [],
    logs: [],
    logOffset: 0,
    tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 },
    validations: [],
    changes: [],
    rollback: { version: "—", checkedAt: "—", canRollback: false }
  };
}
