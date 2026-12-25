import type { MemoryMessage, ProjectDecision } from "../../../src/domain/project/project-memory";
import type { MessageIntent } from "../../../src/domain/project/message-intent";
import type { DeliveryProfile } from "../../../src/domain/project/delivery-profile";
import type { PlanningRun } from "../../../src/domain/project/planning-progress";
import type { ProviderModelCatalog, AgentCallRecord, AgentLogPage, AgentLogSearchResponse, AgentProfile, AgentState, AgentTask, AgentTaskPage, AgentTaskQueryFilter, AppSettings, CompanyTemplate, CompanyTemplateInput, Deliverable, DeliverableComment, DeliverableVersionComparison, DesignSystem, FileChange, ImplementationTarget, Material, MaterialPurpose, MaterialSourceKind, MaterialStorageStats, MaterialVersionComparison, OfficialMaterial, Project, ProjectAcceptanceAudit, ProjectEvaluation, ProjectImplementationMode, ProjectInput, ProjectReleaseReadiness, ProjectRevision, ProjectRevisionScope, ProjectRevisionTarget, ProjectReview, ProjectRuntimeConfig, ProjectRuntimeProcess, ProjectTemplate, ProjectTraceability, ProjectTruth, PrototypeGenerationContext, PrototypeGenerationInput, PrototypeGenerationResource, PrototypeInteractionResult, PrototypeStarter, ProviderTestResult, RuntimeReadiness, StorageHealth, TaskPackageRebuildResult, ValidationResult, WorkflowSkillDetail, WorkflowSkillSummary, McpServerConfig } from "../../../src/domain/project/types";

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

async function request<T>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { message?: string; code?: string } | null;
    throw new ApiError(payload?.message || `请求失败：${response.status}`, response.status, payload?.code);
  }
  return response.json() as Promise<T>;
}

export function createDraftProject(input: ProjectInput & { agentWorkspace?: boolean; nativeWorkspace?: boolean; starterId?: string; resources?: import("../../../src/domain/project/types").ResourceReference[] }) {
  return request<Project>("/api/projects", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
}

export function runWorkbenchTurn(id: string, message: string, viewed?: MemoryMessage["viewed"], signal?: AbortSignal, starterId?: string) {
  return request<{ project: Project; deliverables: Deliverable[]; revision: ProjectRevision; maintenance?: { title: string; acceptanceCriteria: string[] }; job?: PrototypeGenerationJob; targetId?: Deliverable["id"] }>(
    `/api/projects/${encodeURIComponent(id)}/turns`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message, viewed, starterId, clientRequestId: crypto.randomUUID() }), signal });
}

export function analyzeProject(input: ProjectInput) {
  return request<Project>("/api/projects/analyze", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
}

export function generateDeliverables(projectId: string, runId?: string) {
  return request<{ project: Project; deliverables: Deliverable[] }>(`/api/projects/${projectId}/deliverables`, { method: "POST",
    ...(runId ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ runId }) } : {}) });
}
export function getPlanningProgress(projectId: string, signal?: AbortSignal) {
  return request<{ run: PlanningRun | null }>(`/api/projects/${encodeURIComponent(projectId)}/deliverables/progress`, { method: "GET", cache: "no-store", signal });
}

export function getPrototypeResources(projectId?: string) {
  return request<{ starters: PrototypeGenerationResource[]; designSystems: Array<{ source: "official"; item: OfficialMaterial } | { source: "design-system"; item: DesignSystem }>; assetPacks: OfficialMaterial[] }>(`/api/prototype-resources${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`, { method: "GET" });
}

export function getCompanyTemplates() { return request<{ templates: CompanyTemplate[] }>("/api/company-templates", { method: "GET" }); }
export function saveCompanyTemplate(input: CompanyTemplateInput) { return request<CompanyTemplate>("/api/company-templates", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }); }
export function deleteCompanyTemplate(templateId: string) { return request<{ templateId: string }>(`/api/company-templates/${encodeURIComponent(templateId)}`, { method: "DELETE" }); }

export function generatePrototype(projectId: string, input: PrototypeGenerationInput) {
  return request<{ project: Project; deliverables: Deliverable[]; generationContext: PrototypeGenerationContext }>(`/api/projects/${projectId}/prototype/generate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
}
export type PrototypeGenerationJob = { id: string; projectId: string; status: "queued" | "running" | "completed" | "failed" | "cancelled" | "interrupted"; phase: "queued" | "planning" | "prototype" | "review" | "completed" | "failed" | "cancelled" | "interrupted"; startedAt: string; updatedAt: string; finishedAt?: string; workspace?: string; input?: PrototypeGenerationInput; retryOf?: string; provider?: { defaultId?: string; thinking?: string; execution?: string; review?: string; models?: { thinking?: string; execution?: string; review?: string } }; error?: { code: string; message: string }; result?: { project: Project; deliverables: Deliverable[]; generationContext: PrototypeGenerationContext } };
export function startPrototypeGeneration(projectId: string, input: PrototypeGenerationInput) { return request<{ job: PrototypeGenerationJob }>(`/api/projects/${projectId}/prototype/generate/async`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }); }
export function getPrototypeGenerationJob(projectId: string, jobId: string) { return request<{ job: PrototypeGenerationJob }>(`/api/projects/${projectId}/prototype/generate/jobs/${encodeURIComponent(jobId)}`, { method: "GET" }); }
export function getActivePrototypeGeneration(projectId: string) { return request<{ job: PrototypeGenerationJob | null }>(`/api/projects/${encodeURIComponent(projectId)}/prototype/generate/active`, { method: "GET" }); }
export function cancelPrototypeGeneration(projectId: string, jobId: string) { return request<{ job: PrototypeGenerationJob }>(`/api/projects/${projectId}/prototype/generate/jobs/${encodeURIComponent(jobId)}/cancel`, { method: "POST" }); }
export function retryPrototypeGeneration(projectId: string, jobId: string) { return request<{ job: PrototypeGenerationJob }>(`/api/projects/${projectId}/prototype/generate/jobs/${encodeURIComponent(jobId)}/retry`, { method: "POST" }); }
export function recoverPrototypeGeneration(projectId: string, jobId: string, workspace?: string) { return request<Deliverable>(`/api/projects/${projectId}/prototype/generate/jobs/${encodeURIComponent(jobId)}/recover`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(workspace ? { workspace } : {}) }); }

export function listProjects(signal?: AbortSignal) {
  return request<{ projects: Project[] }>("/api/projects", { method: "GET", ...(signal ? { signal } : {}) });
}

export function getStorageHealth() { return request<StorageHealth>("/api/storage/health", { method: "GET" }); }
export function workspaceResourceBackupUrl() { return "/api/workspace/backup"; }
export function importWorkspaceResources(file: File) { const body = new FormData(); body.append("backup", file); return request<{ materials: number; materialVersions: number; designSystems: number; projectTemplates: number }>("/api/workspace/import", { method: "POST", body }); }

export function renameProject(projectId: string, name: string) {
  return request<Project>(`/api/projects/${projectId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
}

export function deleteProject(projectId: string) {
  return request<{ projectId: string }>(`/api/projects/${projectId}`, { method: "DELETE" });
}

export function projectBackupUrl(projectId: string) { return `/api/projects/${encodeURIComponent(projectId)}/backup`; }
export function importProjectBackup(file: File) { const body = new FormData(); body.append("backup", file); return request<Project>("/api/projects/import", { method: "POST", body }); }

export function getProjectDeliverables(projectId: string) {
  return request<{ deliverables: Deliverable[] }>(`/api/projects/${projectId}/deliverables`, { method: "GET" });
}
export function deliverableMarkdownFileUrl(projectId: string, id: "prd" | "technical" | "plan", version: number) {
  return `/api/projects/${encodeURIComponent(projectId)}/deliverables/${id}/markdown?version=${version}`;
}
export function getProjectTruth(projectId: string) { return request<ProjectTruth>(`/api/projects/${encodeURIComponent(projectId)}/truth`, { method: "GET" }); }
export function getProjectTraceability(projectId: string) { return request<ProjectTraceability>(`/api/projects/${encodeURIComponent(projectId)}/traceability`, { method: "GET" }); }
export function getProjectEvaluation(projectId: string) { return request<ProjectEvaluation>(`/api/projects/${encodeURIComponent(projectId)}/evaluation`, { method: "GET" }); }
export function getProjectAcceptanceAudit(projectId: string) { return request<ProjectAcceptanceAudit>(`/api/projects/${encodeURIComponent(projectId)}/acceptance-audit`, { method: "GET" }); }
export function getProjectReleaseReadiness(projectId: string) { return request<ProjectReleaseReadiness>(`/api/projects/${encodeURIComponent(projectId)}/release-readiness`, { method: "GET" }); }
export function prototypeArtifactFileUrl(projectId: string, path: string, mode: "inline" | "runtime" | "download" = "inline", version?: number) {
  const query = mode === "runtime" ? "?runtime=1" : mode === "download" ? "?download=1" : "";
  const base = version !== undefined
    ? `/api/projects/${encodeURIComponent(projectId)}/deliverables/prototype/versions/${version}/artifact/files`
    : `/api/projects/${encodeURIComponent(projectId)}/deliverables/prototype/artifact/files`;
  return `${base}/${path.split("/").map(encodeURIComponent).join("/")}${query}`;
}
export function agentTaskPrototypeFileUrl(projectId: string, taskId: string, path: string) { return `/api/projects/${encodeURIComponent(projectId)}/agent/tasks/${encodeURIComponent(taskId)}/prototype/files/${path.split("/").map(encodeURIComponent).join("/")}`; }
export function getOfficialMaterials() { return request<{ materials: OfficialMaterial[] }>("/api/official-materials", { method: "GET" }); }
export function linkOfficialMaterial(projectId: string, materialId: string, purpose?: MaterialPurpose, filePaths?: string[]) { return request<Project>(`/api/projects/${projectId}/official-materials/${encodeURIComponent(materialId)}/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ purpose, filePaths }) }); }
export function getDesignSystems() { return request<{ designSystems: DesignSystem[] }>("/api/design-systems", { method: "GET" }); }
export function generateDesignSystem(projectId: string) { return request<DesignSystem>(`/api/projects/${encodeURIComponent(projectId)}/design-systems/generate`, { method: "POST" }); }
export function updateDesignSystem(designSystemId: string, input: { name: string; description: string; tags: string[]; previewHtml: string; tokensCss: string; designMarkdown: string }) { return request<DesignSystem>(`/api/design-systems/${encodeURIComponent(designSystemId)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }); }
export function publishDesignSystem(designSystemId: string) { return request<DesignSystem>(`/api/design-systems/${encodeURIComponent(designSystemId)}/publish`, { method: "POST" }); }
export function deleteDesignSystem(designSystemId: string) { return request<{ designSystemId: string }>(`/api/design-systems/${encodeURIComponent(designSystemId)}`, { method: "DELETE" }); }
export function linkDesignSystem(projectId: string, designSystemId: string) { return request<Project>(`/api/projects/${encodeURIComponent(projectId)}/design-systems/${encodeURIComponent(designSystemId)}/link`, { method: "POST" }); }
export function getProjectTemplates() { return request<{ templates: ProjectTemplate[] }>("/api/project-templates", { method: "GET" }); }
export function getProjectTemplateReadiness(projectId: string) { return request<{ status: "ready" | "not-ready"; reason?: string }>(`/api/projects/${encodeURIComponent(projectId)}/project-template-readiness`, { method: "GET" }); }
export function generateProjectTemplate(projectId: string) { return request<ProjectTemplate>(`/api/projects/${encodeURIComponent(projectId)}/project-templates/generate`, { method: "POST" }); }
export function updateProjectTemplate(templateId: string, input: Pick<ProjectTemplate, "name" | "description" | "tags" | "projectType" | "starterPrompt" | "scope" | "deliverables">) { return request<ProjectTemplate>(`/api/project-templates/${encodeURIComponent(templateId)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }); }
export function publishProjectTemplate(templateId: string) { return request<ProjectTemplate>(`/api/project-templates/${encodeURIComponent(templateId)}/publish`, { method: "POST" }); }
export function deleteProjectTemplate(templateId: string) { return request<{ templateId: string }>(`/api/project-templates/${encodeURIComponent(templateId)}`, { method: "DELETE" }); }
export function getPrototypeStarters() { return request<{ starters: PrototypeStarter[] }>("/api/prototype-starters", { method: "GET" }); }
export function getPrototypeStarterReadiness(projectId: string) { return request<{ status: "ready" | "not-ready"; reason?: string }>(`/api/projects/${encodeURIComponent(projectId)}/prototype-starter-readiness`, { method: "GET" }); }
export function createPrototypeStarter(projectId: string) { return request<PrototypeStarter>(`/api/projects/${encodeURIComponent(projectId)}/prototype-starters`, { method: "POST" }); }
export function updatePrototypeStarter(starterId: string, input: Pick<PrototypeStarter, "name" | "description" | "tags">) { return request<PrototypeStarter>(`/api/prototype-starters/${encodeURIComponent(starterId)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }); }
export function publishPrototypeStarter(starterId: string) { return request<PrototypeStarter>(`/api/prototype-starters/${encodeURIComponent(starterId)}/publish`, { method: "POST" }); }
export function deletePrototypeStarter(starterId: string) { return request<{ starterId: string }>(`/api/prototype-starters/${encodeURIComponent(starterId)}`, { method: "DELETE" }); }
export function getWorkspaceMaterials() { return request<{ materials: Material[] }>("/api/materials", { method: "GET" }); }
export function addWorkspaceMaterial(material: { type: Material["type"]; purpose?: MaterialPurpose; sourceKind?: MaterialSourceKind; sourceUrl?: string; label: string; content?: string; name?: string; size?: number; mimeType?: string }) { return request<Material>("/api/materials", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(material) }); }
export function uploadWorkspaceMaterial(file: File, type: "document" | "prototype" | "code" | "asset", purpose: MaterialPurpose = "constraint", sourceKind?: MaterialSourceKind) { const body = new FormData(); body.append("file", file); body.append("type", type); body.append("purpose", purpose); if (sourceKind) body.append("sourceKind", sourceKind); return request<Material>("/api/materials/upload", { method: "POST", body }); }
export function getWorkspaceMaterialStorageStats() { return request<MaterialStorageStats>("/api/materials/storage", { method: "GET" }); }
export function getWorkspaceMaterialReferences(materialId: string) { return request<{ references: Array<{ id: string; name: string }> }>(`/api/materials/${encodeURIComponent(materialId)}/references`, { method: "GET" }); }
export function getWorkspaceMaterialVersions(materialId: string) { return request<{ versions: Material[] }>(`/api/materials/${encodeURIComponent(materialId)}/versions`, { method: "GET" }); }
export function compareWorkspaceMaterialVersions(materialId: string, fromVersion: number, toVersion: number) { return request<MaterialVersionComparison>(`/api/materials/${encodeURIComponent(materialId)}/compare?from=${fromVersion}&to=${toVersion}`, { method: "GET" }); }
export function restoreWorkspaceMaterialVersion(materialId: string, version: number) { return request<{ material: Material; versions: Material[] }>(`/api/materials/${encodeURIComponent(materialId)}/versions/${version}/restore`, { method: "POST" }); }
export function removeWorkspaceMaterialVersion(materialId: string, version: number) { return request<{ versions: Material[] }>(`/api/materials/${encodeURIComponent(materialId)}/versions/${version}`, { method: "DELETE" }); }
export function removeWorkspaceMaterial(materialId: string) { return request<{ materials: Material[] }>(`/api/materials/${encodeURIComponent(materialId)}`, { method: "DELETE" }); }
export function linkWorkspaceMaterial(projectId: string, materialId: string, purpose?: MaterialPurpose) { return request<Project>(`/api/projects/${projectId}/materials/${encodeURIComponent(materialId)}/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ purpose }) }); }
export function addProjectMaterial(projectId: string, material: { type: Material["type"]; purpose?: MaterialPurpose; sourceKind?: MaterialSourceKind; sourceUrl?: string; label: string; content?: string; contentBase64?: string; name?: string; size?: number; mimeType?: string }) { return request<Project>(`/api/projects/${projectId}/materials`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(material) }); }
export function uploadProjectMaterial(projectId: string, file: File, type: "document" | "prototype" | "code" | "asset", purpose: MaterialPurpose = "constraint", sourceKind?: MaterialSourceKind) { const body = new FormData(); body.append("file", file); body.append("type", type); body.append("purpose", purpose); if (sourceKind) body.append("sourceKind", sourceKind); return request<Project>(`/api/projects/${projectId}/materials/upload`, { method: "POST", body }); }
export function updateProjectImageMapping(projectId: string, materialId: string, mapping: Material["imageMapping"] | null) {
  return request<Project>(`/api/projects/${encodeURIComponent(projectId)}/materials/${encodeURIComponent(materialId)}/image-mapping`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mapping }) });
}
export function getProjectMaterialReferences(projectId: string, materialId: string) { return request<{ references: Array<{ id: string; title: string; status: string }> }>(`/api/projects/${projectId}/materials/${encodeURIComponent(materialId)}/references`, { method: "GET" }); }
export function getProjectMaterialStorageStats(projectId: string) { return request<MaterialStorageStats>(`/api/projects/${projectId}/materials/storage`, { method: "GET" }); }
export function getProjectMaterialVersions(projectId: string, materialId: string) { return request<{ versions: Material[] }>(`/api/projects/${projectId}/materials/${encodeURIComponent(materialId)}/versions`, { method: "GET" }); }
export function compareProjectMaterialVersions(projectId: string, materialId: string, fromVersion: number, toVersion: number) { return request<MaterialVersionComparison>(`/api/projects/${projectId}/materials/${encodeURIComponent(materialId)}/compare?from=${fromVersion}&to=${toVersion}`, { method: "GET" }); }
export function restoreProjectMaterialVersion(projectId: string, materialId: string, version: number) { return request<{ project: Project; versions: Material[] }>(`/api/projects/${projectId}/materials/${encodeURIComponent(materialId)}/versions/${version}/restore`, { method: "POST" }); }
export function removeProjectMaterialVersion(projectId: string, materialId: string, version: number) { return request<{ project: Project; versions: Material[] }>(`/api/projects/${projectId}/materials/${encodeURIComponent(materialId)}/versions/${version}`, { method: "DELETE" }); }
export function removeProjectMaterial(projectId: string, materialId: string, force = false) { return request<Project>(`/api/projects/${projectId}/materials/${encodeURIComponent(materialId)}${force ? "?force=1" : ""}`, { method: "DELETE" }); }
export function saveDeliverable(projectId: string, deliverableId: Deliverable["id"], input: { title: string; lines: string[] }) { return request<Deliverable>(`/api/projects/${projectId}/deliverables/${deliverableId}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }); }
export function approveDeliverable(projectId: string, deliverableId: Deliverable["id"], version?: number) { return request<Deliverable>(`/api/projects/${projectId}/deliverables/${deliverableId}/approve`, { method: "POST", ...(version !== undefined ? { body: JSON.stringify({ version }) } : {}) }); }
export function validatePrototypeInteractions(projectId: string, version: number, results: PrototypeInteractionResult[], checks?: { viewports: Array<{ viewport: "desktop" | "mobile" | "tablet"; width: number; height: number; overflow: boolean; brokenImages: number; interactionIds?: string[] }> }, evidence?: PrototypeInteractionResult[]) { return request<Deliverable>(`/api/projects/${projectId}/deliverables/prototype/validate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version, results, ...(checks ? { checks } : {}), ...(evidence?.length ? { evidence } : {}) }) }); }
export function selectPrototypeVariant(projectId: string, variantId: string) { return request<Deliverable>(`/api/projects/${projectId}/deliverables/prototype/variant`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ variantId }) }); }
export function getDeliverableVersions(projectId: string, deliverableId: Deliverable["id"]) { return request<{ versions: Deliverable[] }>(`/api/projects/${projectId}/deliverables/${deliverableId}/versions`, { method: "GET" }); }
export function repairPrototype(projectId: string, input: import("../../../src/domain/project/types").PrototypeRepairInput) { return request<Deliverable>(`/api/projects/${projectId}/prototype/repair`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }); }
export function startPrototypeRepair(projectId: string, input: import("../../../src/domain/project/types").PrototypeRepairInput) { return request<{ job: import("../../../src/domain/project/types").PrototypeRepairJob }>(`/api/projects/${projectId}/prototype/repair/async`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }); }
export function getPrototypeRepairJobs(projectId: string) { return request<{ jobs: import("../../../src/domain/project/types").PrototypeRepairJob[] }>(`/api/projects/${projectId}/prototype/repair/jobs`, { method: "GET" }); }
export function getImprovementRuns(projectId: string) { return request<{ runs: import("../../../src/domain/project/types").ImprovementRun[] }>(`/api/projects/${projectId}/improvement-runs`, { method: "GET" }); }
export function getImprovementRun(projectId: string, runId: string) { return request<{ run: import("../../../src/domain/project/types").ImprovementRun }>(`/api/projects/${projectId}/improvement-runs/${runId}`, { method: "GET" }); }
export function startPrototypeVisualReview(projectId: string, version: number) { return request<{ job: import("../../../src/domain/project/types").PrototypeRepairJob }>(`/api/projects/${projectId}/prototype/review/async`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version }) }); }
export function compareDeliverableVersions(projectId: string, deliverableId: Deliverable["id"], fromVersion: number, toVersion: number) { return request<DeliverableVersionComparison>(`/api/projects/${projectId}/deliverables/${deliverableId}/compare?from=${fromVersion}&to=${toVersion}`, { method: "GET" }); }
export function restoreDeliverableVersion(projectId: string, deliverableId: Deliverable["id"], version: number, expectedCurrentVersion?: number) {
  return request<{ deliverable: Deliverable; versions: Deliverable[] }>(`/api/projects/${projectId}/deliverables/${deliverableId}/versions/${version}/restore`, {
    method: "POST", body: JSON.stringify({ expectedCurrentVersion })
  });
}
export function getDeliverableComments(projectId: string, deliverableId: Deliverable["id"]) { return request<{ comments: DeliverableComment[] }>(`/api/projects/${projectId}/deliverables/${deliverableId}/comments`, { method: "GET" }); }
export function addDeliverableComment(projectId: string, deliverableId: Deliverable["id"], body: string) { return request<DeliverableComment>(`/api/projects/${projectId}/deliverables/${deliverableId}/comments`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ body }) }); }
export function requestDeliverableChanges(projectId: string, deliverableId: Deliverable["id"], reason: string) { return request<Deliverable>(`/api/projects/${projectId}/deliverables/${deliverableId}/request-changes`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason }) }); }
export function createAgentTasksFromDeliverable(projectId: string, deliverableId: Deliverable["id"], implementationTarget: ImplementationTarget, materialIds?: string[]) { return request<{ state: AgentState; deliverable: Deliverable; createdTaskIds: string[] }>(`/api/projects/${projectId}/deliverables/${deliverableId}/agent-tasks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ materialIds, implementationTarget }) }); }
export function rebuildTaskPackage(projectId: string, prototypeVersion?: number) { return request<TaskPackageRebuildResult>(`/api/projects/${encodeURIComponent(projectId)}/deliverables/task/rebuild`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(prototypeVersion === undefined ? {} : { prototypeVersion }) }); }
export function startProjectImplementation(projectId: string, implementationTarget: ImplementationTarget, implementationMode: ProjectImplementationMode = "explore") { return request<{ state: AgentState; deliverable: Deliverable; createdTaskIds: string[] }>(`/api/projects/${projectId}/implementation/start`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ implementationTarget, ...(implementationMode === "delivery" ? { implementationMode } : {}) }) }); }

export function getAgentStatus(projectId: string, taskId?: string) {
  return request<AgentState>(`/api/projects/${projectId}/agent${taskId ? `?taskId=${encodeURIComponent(taskId)}` : ""}`, { method: "GET" });
}
export function getAgentTasks(projectId: string, after?: string, limit = 20, filter: AgentTaskQueryFilter = "all", query = "") {
  const parameters = new URLSearchParams({ limit: String(limit) });
  if (after) parameters.set("after", after);
  if (filter !== "all") parameters.set("status", filter);
  if (query.trim()) parameters.set("q", query.trim());
  return request<AgentTaskPage>(`/api/projects/${encodeURIComponent(projectId)}/agent/tasks?${parameters}`, { method: "GET" });
}
export function getAgentTask(projectId: string, taskId: string) { return request<{ task: AgentTask }>(`/api/projects/${encodeURIComponent(projectId)}/agent/tasks/${encodeURIComponent(taskId)}`, { method: "GET" }); }
export function getAgentTaskChanges(projectId: string, taskId: string) { return request<{ changes: FileChange[] }>(`/api/projects/${encodeURIComponent(projectId)}/agent/tasks/${encodeURIComponent(taskId)}/changes`, { method: "GET" }); }
export function recoverAgentTaskChanges(projectId: string, taskId: string) { return request<AgentState>(`/api/projects/${encodeURIComponent(projectId)}/agent/tasks/${encodeURIComponent(taskId)}/recover-changes`, { method: "POST" }); }
export function validateAgentTask(projectId: string, taskId: string) { return request<AgentState>(`/api/projects/${encodeURIComponent(projectId)}/agent/tasks/${encodeURIComponent(taskId)}/validate`, { method: "POST" }); }
export function getAgentTaskValidations(projectId: string, taskId: string) { return request<{ validations: ValidationResult[] }>(`/api/projects/${encodeURIComponent(projectId)}/agent/tasks/${encodeURIComponent(taskId)}/validations`, { method: "GET" }); }
export function runAgentTaskBrowserCheck(projectId: string, taskId: string, input: { mappings?: Array<{ interactionId: string; acceptanceCriterionIds: string[] }>; viewports?: Array<"desktop" | "mobile" | "tablet"> } = {}) { return request<{ suite: { passed: boolean; results: PrototypeInteractionResult[]; evidence: PrototypeInteractionResult[] }; validation: ValidationResult }>(`/api/projects/${encodeURIComponent(projectId)}/agent/tasks/${encodeURIComponent(taskId)}/browser-check`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }); }
export function updateAgentTaskBrowserMappings(projectId: string, taskId: string, mappings: Array<{ interactionId: string; acceptanceCriterionIds: string[] }>) { return request<{ state: AgentState }>(`/api/projects/${encodeURIComponent(projectId)}/agent/tasks/${encodeURIComponent(taskId)}/browser-mappings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mappings }) }); }
export function getAgentTaskChange(projectId: string, taskId: string, path: string) { return request<{ change: FileChange }>(`/api/projects/${encodeURIComponent(projectId)}/agent/tasks/${encodeURIComponent(taskId)}/changes/${path.split("/").map(encodeURIComponent).join("/")}`, { method: "GET" }); }
export function getAgentLogs(projectId: string, before: number, limit = 80) { return request<AgentLogPage>(`/api/projects/${projectId}/agent/logs?before=${before}&limit=${limit}`, { method: "GET" }); }
export function searchAgentLogs(projectId: string, query: string, limit = 50) { return request<AgentLogSearchResponse>(`/api/projects/${encodeURIComponent(projectId)}/agent/logs/search?q=${encodeURIComponent(query)}&limit=${limit}`, { method: "GET" }); }

export function createAgentTask(projectId: string, input: { title: string; materialIds?: string[]; acceptanceCriteria?: string[]; allowedPaths?: string[] }) {
  return request<AgentState>(`/api/projects/${encodeURIComponent(projectId)}/agent/tasks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
}
export function runAgentTask(projectId: string) { return request<AgentState>(`/api/projects/${projectId}/agent/run`, { method: "POST" }); }
export function rollbackAgent(projectId: string) { return request<AgentState>(`/api/projects/${projectId}/agent/rollback`, { method: "POST" }); }
export function retryAgentTask(projectId: string, taskId: string) {
  return request<AgentState>(`/api/projects/${encodeURIComponent(projectId)}/agent/tasks/${encodeURIComponent(taskId)}/retry-and-run`, { method: "POST" });
}
export function updateAgentTaskMaterials(projectId: string, taskId: string, materialIds: string[]) { return request<AgentState>(`/api/projects/${projectId}/agent/tasks/${taskId}/materials`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ materialIds }) }); }
export function reviewAgentTaskFile(projectId: string, taskId: string, path: string, decision: "accepted" | "rejected") { return request<AgentState>(`/api/projects/${projectId}/agent/tasks/${taskId}/changes/review`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, decision }) }); }
export function cancelAgentTask(projectId: string, taskId: string) { return request<AgentState>(`/api/projects/${projectId}/agent/tasks/${taskId}/cancel`, { method: "POST" }); }
export function getProjectRuntime(projectId: string) { return request<ProjectRuntimeConfig>(`/api/projects/${projectId}/runtime`, { method: "GET" }); }
export function getProjectRuntimeProcess(projectId: string) { return request<ProjectRuntimeProcess>(`/api/projects/${projectId}/runtime/process`, { method: "GET" }); }
export function startProjectRuntime(projectId: string) { return request<ProjectRuntimeProcess>(`/api/projects/${projectId}/runtime/start`, { method: "POST" }); }
export function stopProjectRuntime(projectId: string) { return request<ProjectRuntimeProcess>(`/api/projects/${projectId}/runtime/stop`, { method: "POST" }); }
export function checkProjectRuntime(projectId: string) { return request<ProjectRuntimeProcess>(`/api/projects/${projectId}/runtime/check`, { method: "POST" }); }
export function repairProjectRuntime(projectId: string) { return request<ProjectRuntimeProcess>(`/api/projects/${projectId}/runtime/repair`, { method: "POST" }); }
export function getProjectRuntimeReadiness(projectId: string) { return request<RuntimeReadiness>(`/api/projects/${projectId}/runtime/readiness`, { method: "GET" }); }
export function getProjectWorkspacePreview(projectId: string) { return request<{ available: boolean; entryPath?: string; reason: string }>(`/api/projects/${projectId}/workspace-preview`, { method: "GET" }); }
export function projectWorkspacePreviewFileUrl(projectId: string, path: string) { return `/api/projects/${encodeURIComponent(projectId)}/workspace-preview/files/${path.split("/").map(encodeURIComponent).join("/")}`; }
export function getProjectWorkspaceFiles(projectId: string) { return request<{ files: Array<{ path: string; size: number; updatedAt: string }>; truncated: boolean; omittedSensitive: number }>(`/api/projects/${projectId}/workspace-files`, { method: "GET" }); }
export function projectWorkspaceArchiveUrl(projectId: string) { return `/api/projects/${encodeURIComponent(projectId)}/workspace-archive`; }
export function projectWorkspaceFileUrl(projectId: string, path: string) { return `/api/projects/${encodeURIComponent(projectId)}/workspace-files/${path.split("/").map(encodeURIComponent).join("/")}`; }
export function saveProjectRuntime(projectId: string, runtime: ProjectRuntimeConfig) { return request<ProjectRuntimeConfig>(`/api/projects/${projectId}/runtime`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(runtime) }); }
export function getProjectReview(projectId: string) { return request<ProjectReview>(`/api/projects/${projectId}/review`, { method: "GET" }); }
export function saveProjectReview(projectId: string, checks: Record<string, boolean>) { return request<ProjectReview>(`/api/projects/${projectId}/review`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ checks }) }); }
export function getProjectRevisions(projectId: string) { return request<{ revisions: ProjectRevision[] }>(`/api/projects/${projectId}/revisions`, { method: "GET" }); }
export function sendProjectMessage(projectId: string, message: string, mode: "discussion" | "understanding") {
  return request<{ revision: ProjectRevision; project?: Project }>(`/api/projects/${encodeURIComponent(projectId)}/conversation`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message, mode }) });
}

export type ProjectConversationStreamEvent =
  | { type: "run"; runId: string; interruptedMessages?: string[]; phase?: "starting" | "switching" | "replying" | "stopping" }
  | { type: "status"; status: "sent" | "replying" | "canceling" }
  | { type: "delta"; text: string; replace?: boolean }
  | import("../../../src/domain/project/conversation-run").ConversationActivity
  | { type: "complete"; result: { revision: ProjectRevision; project?: Project } }
  | { type: "error"; code?: string; message: string }
  | { type: "done" };

export type ProjectConversationRunView = { runId: string; projectId: string; clientRequestId: string; message: string; status: "queued" | "running" | "canceling" | "completed" | "failed" | "canceled"; createdAt: string; finishedAt?: string; error?: { code: string; message: string }; interruptedMessages?: string[]; replacesRunId?: string; blockedByRunId?: string; retryOfRunId?: string };
export function getConversationRecoveryHistory(projectId: string, before?: string) { return request<{ items: import("../../../src/domain/project/conversation-run").ConversationRecovery[]; nextCursor?: string }>(`/api/projects/${encodeURIComponent(projectId)}/conversation/runs/history${before ? `?before=${encodeURIComponent(before)}` : ""}`, { method: "GET" }); }
export function getActiveConversationRun(projectId: string) { return request<{ run: ProjectConversationRunView | null }>(`/api/projects/${encodeURIComponent(projectId)}/conversation/runs/active`, { method: "GET" }); }
export function cancelConversationRun(runId: string) { return request<ProjectConversationRunView>(`/api/conversation/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST" }); }
export function steerConversationRun(runId: string, message: string, clientRequestId = crypto.randomUUID()) { return request<ProjectConversationRunView>(`/api/conversation/runs/${encodeURIComponent(runId)}/steer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message, mode: "discussion", clientRequestId }) }); }
const pendingConversationStarts = new Map<string, { message: string; clientRequestId: string; runId?: string; steerRunId?: string; retryOfRunId?: string }>();

export async function sendProjectMessageStream(projectId: string, message: string, onEvent: (event: ProjectConversationStreamEvent) => void, signal?: AbortSignal, knownRunId?: string, steerRunId?: string, viewed?: MemoryMessage["viewed"], clientRequestId?: string, input?: import("../../../src/domain/project/conversation-input").ConversationInput) {
  const previous = pendingConversationStarts.get(projectId);
  const pending = previous?.message === message && (!clientRequestId || previous.clientRequestId === clientRequestId) && (!steerRunId || previous.steerRunId === steerRunId) && (!knownRunId || previous.runId === knownRunId || previous.retryOfRunId === knownRunId) ? previous : { message, clientRequestId: clientRequestId || crypto.randomUUID(), runId: knownRunId, steerRunId, retryOfRunId: undefined as string | undefined };
  // Preserve ambiguous starts and acknowledged Runs until the result is known.
  pendingConversationStarts.set(projectId, pending);
  let run: ProjectConversationRunView | undefined;
  if (pending.runId) {
    run = await request<ProjectConversationRunView>(`/api/conversation/runs/${encodeURIComponent(pending.runId)}`, { method: "GET", signal });
    if (run.projectId !== projectId || run.message !== message) throw new ApiError("运行与当前消息不匹配", 409, "DISCUSSION_REQUEST_CONFLICT");
    if (!clientRequestId && (run.status === "failed" || run.status === "canceled")) {
      // Only an explicit user retry of a known unsuccessful Run starts inference again.
      pending.clientRequestId = crypto.randomUUID(); pending.retryOfRunId = run.runId; pending.runId = undefined; pending.steerRunId = undefined; run = undefined;
    }
  }
  if (!run) {
    try {
      run = await request<ProjectConversationRunView>(pending.steerRunId ? `/api/conversation/runs/${encodeURIComponent(pending.steerRunId)}/steer` : `/api/projects/${encodeURIComponent(projectId)}/conversation/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message, mode: "discussion", clientRequestId: pending.clientRequestId, ...(input ? { input } : {}), ...(viewed ? { viewed } : {}), ...(pending.retryOfRunId ? { retryOfRunId: pending.retryOfRunId } : {}) }), signal });
    } catch (error) {
      // Server/network errors can occur after creation; retain the same identity.
      if (error instanceof ApiError && [400, 404, 409].includes(error.status)) pendingConversationStarts.delete(projectId);
      throw error;
    }
  }
  if (!run?.runId) throw new ApiError("对话未返回运行标识", 502, "DISCUSSION_RUN_MISSING");
  pending.runId = run.runId;
  onEvent({ type: "run", runId: run.runId, ...(run.status === "queued" ? { phase: run.blockedByRunId ? "switching" as const : "starting" as const } : run.status === "canceling" ? { phase: "stopping" as const } : {}), ...(run.interruptedMessages?.length ? { interruptedMessages: run.interruptedMessages } : {}) });
  const result = await resumeProjectMessageStream(run.runId, onEvent, signal);
  if (pendingConversationStarts.get(projectId) === pending) pendingConversationStarts.delete(projectId);
  return result;
}

export function enableNativeWorkspace(projectId: string, resetThread = false, enabled = true) {
  return request<{ project: Project }>(`/api/projects/${encodeURIComponent(projectId)}/conversation/workspace`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ resetThread, enabled })
  });
}

export function steerNativeProjectTurn(id: string, message: string, clientRequestId: string = crypto.randomUUID()) {
  return request<{ ok: true }>(`/api/conversation/runs/${encodeURIComponent(id)}/steer-workspace`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message, clientRequestId })
  });
}

export function steerProjectMessageStream(projectId: string, runId: string, message: string, onEvent: (event: ProjectConversationStreamEvent) => void, signal?: AbortSignal, clientRequestId?: string) {
  return sendProjectMessageStream(projectId, message, onEvent, signal, undefined, runId, undefined, clientRequestId);
}

/** A dropped subscription only reconnects to the same Run; it never submits a new message. */
export async function resumeProjectMessageStream(runId: string, onEvent: (event: ProjectConversationStreamEvent) => void, signal?: AbortSignal) {
  const result = await readConversationRunEvents(runId, onEvent, signal);
  // Direct reconnects also settle creation bookkeeping. A late completion must
  // leave newer or still-unacknowledged starts intact.
  for (const [projectId, pending] of pendingConversationStarts) {
    if (pending.runId === runId) pendingConversationStarts.delete(projectId);
  }
  return result;
}

async function readConversationRunEvents(runId: string, onEvent: (event: ProjectConversationStreamEvent) => void, signal?: AbortSignal) {
  let cursor = 0;
  for (let attempt = 0; attempt < 4; attempt++) {
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const response = await fetch(`/api/conversation/runs/${encodeURIComponent(runId)}/events?after=${cursor}`, { method: "GET", headers: { Accept: "text/event-stream" }, signal });
      if (!response.ok) {
        const payload = await response.json().catch(() => null) as { message?: string; code?: string } | null;
        throw new ApiError(payload?.message || `请求失败：${response.status}`, response.status, payload?.code);
      }
      if (!response.body || !(response.headers?.get?.("content-type") || "").includes("text/event-stream")) throw new ApiError("运行事件流不可用", 502, "DISCUSSION_STREAM_INVALID");
      reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = "";
      let completed: { revision: ProjectRevision; project?: Project } | undefined;
      const consume = (line: string) => {
        if (!line.startsWith("data:")) return;
        const { sequence, ...event } = JSON.parse(line.slice(5).trim()) as ProjectConversationStreamEvent & { sequence: number };
        if (!Number.isSafeInteger(sequence) || sequence <= cursor) return;
        onEvent(event as ProjectConversationStreamEvent);
        cursor = sequence;
        if (event.type === "complete") completed = event.result;
        if (event.type === "error") throw new ApiError(event.message, 502, event.code);
      };
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        pending += decoder.decode(next.value, { stream: true });
        if (pending.length > 512_000) throw new ApiError("对话事件超过大小限制", 502, "DISCUSSION_STREAM_LIMIT");
        const lines = pending.split(/\r?\n/);
        pending = lines.pop() || "";
        for (const line of lines) if (line.trim()) consume(line);
        if (completed) return completed;
      }
      pending += decoder.decode();
      if (pending.trim()) consume(pending);
      if (completed) return completed;
      throw new ApiError("对话没有返回完成结果", 502, "DISCUSSION_STREAM_INCOMPLETE");
    } catch (error) {
      if (signal?.aborted || attempt === 3 || error instanceof ApiError && error.code !== "DISCUSSION_STREAM_INCOMPLETE") throw error;
    } finally {
      await reader?.cancel().catch(() => undefined);
      reader?.releaseLock();
    }
    await new Promise(resolve => setTimeout(resolve, 300 * (attempt + 1)));
  }
  throw new ApiError("对话连接已断开，请刷新查看运行结果", 502, "DISCUSSION_STREAM_INCOMPLETE");
}

export function resolveMessageIntent(projectId: string, input: { message: string; viewed?: ProjectRevisionTarget; clarification?: { original: string; question: string } }) {
  return request<MessageIntent>(`/api/projects/${encodeURIComponent(projectId)}/conversation/intent`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input), signal: AbortSignal.timeout(35000)
  });
}

export function continueFromProposal(projectId: string, input: { nextOutcome: "prototype" | "delivery"; capabilities: DeliveryProfile["capabilities"]; proposalVersion: number; prototypeVersion?: number; starterId?: string }) {
  const requestText = input.nextOutcome === "prototype" ? "基于当前方案生成可运行的界面原型。" : "基于当前方案准备开发任务包，保留已确认的需求。";
  return request<{ project: Project; revision: ProjectRevision; deliverables: Deliverable[] }>(`/api/projects/${projectId}/revisions`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ request: requestText, expandPlan: true, ...input })
  });
}

export function submitProjectRevision(projectId: string, revision: string, expandPlan?: boolean, target?: ProjectRevisionTarget, scope?: ProjectRevisionScope, cascadeFromRevisionId?: string, userMessage?: string) {
  return request<{ revision: ProjectRevision; deliverables: Deliverable[] }>(`/api/projects/${projectId}/revisions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      request: revision,
      ...(userMessage && userMessage !== revision ? { userMessage } : {}),
      ...(expandPlan ? { expandPlan: true } : {}),
      ...(target ? { target } : {}),
      ...(scope ? { scope } : {}),
      ...(cascadeFromRevisionId ? { cascadeFromRevisionId } : {})
    })
  });
}

export function getSettings(signal?: AbortSignal) { return request<AppSettings>("/api/settings", { method: "GET", signal }); }
export function saveSettings(settings: Partial<AppSettings>) { return request<AppSettings>("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(settings) }); }
export function getWorkflowSkills() { return request<{ skills: WorkflowSkillSummary[] }>("/api/skills", { method: "GET" }); }
export function getWorkflowSkill(id: string) { return request<WorkflowSkillDetail>(`/api/skills/${encodeURIComponent(id)}`, { method: "GET" }); }
export function createWorkflowSkill(input: { name: string; description?: string; body: string; applicability?: import("../../../src/domain/project/types").SkillApplicability }) { return request<WorkflowSkillDetail>("/api/skills", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }); }
export function updateWorkflowSkill(id: string, input: { name: string; description?: string; body: string; applicability?: import("../../../src/domain/project/types").SkillApplicability }) { return request<WorkflowSkillDetail>(`/api/skills/${encodeURIComponent(id)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }); }
export function cloneWorkflowSkill(id: string, name?: string) { return request<WorkflowSkillDetail>(`/api/skills/${encodeURIComponent(id)}/clone`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(name ? { name } : {}) }); }
export function deleteWorkflowSkill(id: string) { return request<{ id: string }>(`/api/skills/${encodeURIComponent(id)}`, { method: "DELETE" }); }
export function setWorkflowSkillEnabled(id: string, enabled: boolean) { return request<{ id: string; enabled: boolean }>(`/api/skills/${encodeURIComponent(id)}/enabled`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled }) }); }
export function getMcpServers() { return request<{ servers: McpServerConfig[] }>("/api/mcp/servers", { method: "GET" }); }
export function saveMcpServers(servers: McpServerConfig[]) { return request<{ servers: McpServerConfig[] }>("/api/mcp/servers", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ servers }) }); }
export function testMcpServer(id: string) { return request<{ server: McpServerConfig }>(`/api/mcp/servers/${encodeURIComponent(id)}/test`, { method: "POST" }); }
export function callMcpTool(id: string, toolName: string, args: Record<string, unknown>, projectId?: string, signal?: AbortSignal) { return request<{ result: Record<string, unknown>; evidence: { id: string; status: string; projectId?: string } }>(`/api/mcp/servers/${encodeURIComponent(id)}/call`, { method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ toolName, arguments: args, confirmed: true, ...(projectId ? { projectId } : {}) }) }); }
export function getProjectMcpPermissions(projectId: string) { return request<{ projectId: string; serverIds: string[] | null }>(`/api/projects/${encodeURIComponent(projectId)}/mcp-permissions`, { method: "GET" }); }
export type AgentMcpRequest = { id: string; projectId: string; taskId: string; serverId: string; toolName: string; arguments: Record<string, unknown>; requestedAt: string; expiresAt: string };
export function getAgentMcpRequests(projectId: string, signal?: AbortSignal) { return request<{ requests: AgentMcpRequest[] }>(`/api/projects/${encodeURIComponent(projectId)}/mcp-requests`, { signal }); }
export function decideAgentMcpRequest(projectId: string, requestId: string, approved: boolean, signal?: AbortSignal) { return request<{ accepted: boolean }>(`/api/projects/${encodeURIComponent(projectId)}/mcp-requests/${encodeURIComponent(requestId)}/decision`, { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ approved }) }); }
export function saveProjectMcpPermissions(projectId: string, serverIds: string[] | null) { return request<{ projectId: string; serverIds: string[] | null }>(`/api/projects/${encodeURIComponent(projectId)}/mcp-permissions`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverIds }) }); }
export function getMcpEvidence(projectId?: string) { return request<{ evidence: import("../../../src/domain/project/types").McpCallEvidence[] }>(`/api/mcp/evidence${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`, { method: "GET" }); }
export function getRuntimeReadiness() { return request<RuntimeReadiness>("/api/runtime/readiness", { method: "GET" }); }
export type StartupCheck = { version: 1; status: "ready" | "attention"; checks: Array<{ id: string; label: string; status: "passed" | "attention"; detail: string; action?: string }> };
export function getStartupCheck() { return request<StartupCheck>("/api/startup-check", { method: "GET" }); }
export function testProvider(providerId: AgentProfile["id"]) { return request<ProviderTestResult>(`/api/runtime/providers/${providerId}/test`, { method: "POST" }); }

export function updateDeliveryProfile(projectId: string, profile: DeliveryProfile) {
  return request<Project>(`/api/projects/${projectId}/delivery-profile`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(profile) });
}


export function getAgentTaskCalls(projectId: string, taskId: string, signal?: AbortSignal) { return request<{ record: AgentCallRecord | null }>(`/api/projects/${encodeURIComponent(projectId)}/agent/tasks/${encodeURIComponent(taskId)}/calls`, { method: "GET", signal }); }

export function getProviderModels(id: AgentProfile["id"], refresh = false, signal?: AbortSignal) { return request<ProviderModelCatalog>(`/api/runtime/providers/${encodeURIComponent(id)}/models${refresh ? "?refresh=1" : ""}`, { method: "GET", signal }); }

export type ProjectMemoryView = { version: number; decisions: ProjectDecision[]; pending: number; failed: number; failureCursor: number };

export function getProjectMemory(projectId: string, signal?: AbortSignal) {
  return request<ProjectMemoryView>(`/api/projects/${encodeURIComponent(projectId)}/memory`, { method: "GET", signal });
}

export function updateProjectMemory(projectId: string, decisionId: string, action: "revoke" | "delete", version: number) {
  return request<ProjectMemoryView>(`/api/projects/${encodeURIComponent(projectId)}/memory/${encodeURIComponent(decisionId)}`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, version })
  });
}

export function dismissProjectMemoryFailures(projectId: string, cursor: number) {
  return request<ProjectMemoryView>(`/api/projects/${encodeURIComponent(projectId)}/memory/dismiss-failures`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cursor })
  });
}

export function getConversationInbox(projectId: string, signal?: AbortSignal) {
  return request<import('../../../src/domain/project/conversation-input').ConversationInboxView>(`/api/projects/${encodeURIComponent(projectId)}/conversation/inbox`, { method: 'GET', signal });
}
export function postConversationInbox(projectId: string, message: string, input: import('../../../src/domain/project/conversation-input').ConversationInput, clientRequestId: string) {
  return request<{ item: import('../../../src/domain/project/conversation-input').ConversationInboxItem }>(`/api/projects/${encodeURIComponent(projectId)}/conversation/inbox`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message, input, clientRequestId }) });
}
export function changeConversationInbox(projectId: string, itemId: string, body: { action: 'remove' | 'send-now'; revision: number } | { action: 'edit'; revision: number; message: string }) {
  return request(`/api/projects/${encodeURIComponent(projectId)}/conversation/inbox/${encodeURIComponent(itemId)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}
export function controlConversationInbox(projectId: string, paused: boolean, stopActive = false) {
  return request(`/api/projects/${encodeURIComponent(projectId)}/conversation/inbox/control`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paused, ...(stopActive ? { stopActive: true } : {}) }) });
}

export function getConversationRun(runId: string) { return request<ProjectConversationRunView>(`/api/conversation/runs/${encodeURIComponent(runId)}`, { method: 'GET' }); }
