import { createHash, randomUUID } from "node:crypto";
import { basename } from "node:path";
import { getOfficialMaterial } from "../domain/material/officialCatalog";
import { projectDeliveryProfile, isPrototypeFirst, prototypeScopeIssue } from "../domain/project/delivery-profile";
import { type Deliverable, type Material, type Project, type ProjectRevision, type PrototypeArtifactVariant, type PrototypeGenerationContext, type PrototypeGenerationInput, type PrototypeInteraction } from "../domain/project/types";
import { type PersistedState } from "../server/stateStore";
import { generateProjectDeliverables } from "./generationProvider";
import type { ProjectDeliverableService } from './project-deliverable-service';
import type { ProjectResourceService } from './project-resource-service';
import type { ProjectRuntimeService } from './project-runtime-service';
import type { ProjectOperations } from './project-service-ports';
import { ProjectServiceError, prototypeGenerationRequestLabel, prototypeResourceFromOfficial } from "./projectServiceHelpers";
import { prototypeQualityIssues, prototypeQualityReport, sanitizePrototypeRouteToPath } from "./prototypeQuality";

export type ProjectPrototypeServiceState = Pick<PersistedState, "deliverables" | "deliverableHistory" | "revisions" | "reviews" | "agents">;
export type ProjectPrototypeServicePorts = Pick<ProjectOperations, "get" | "persist" | "getDeliverables"> & { acquirePrototypeOperation(projectId: string, operationId: string): void; releasePrototypeOperation(projectId: string, operationId: string): void } & Pick<ProjectResourceService, "resolvePrototypeGenerationContext" | "linkOfficialMaterial" | "linkDesignSystem"> & Pick<ProjectRuntimeService, "settingsForProject"> & Pick<ProjectDeliverableService, "markRevisionImpact">;

export class ProjectPrototypeService {
  constructor(private readonly state: ProjectPrototypeServiceState, private readonly ports: ProjectPrototypeServicePorts) {}

  async generatePrototype(
    projectId: string,
    input: PrototypeGenerationInput,
    signal?: AbortSignal,
    onProgress?: (progress: { phase: "planning" | "prototype" | "review"; workspace?: string }) => void,
    deadlineAt?: number
  ): Promise<{ project: Project; deliverables: Deliverable[]; generationContext: PrototypeGenerationContext } | undefined> {
    signal?.throwIfAborted();
    const project = this.ports.get(projectId);
    if (!project) return undefined;
    const issue = prototypeScopeIssue(project);
    if (issue) throw new ProjectServiceError(issue.code, issue.message);
    const operationId = `generation_${randomUUID()}`;
    this.ports.acquirePrototypeOperation(projectId, operationId);
    const initialMaterialIds = new Set(project.materials.map(material => material.id).filter(Boolean));
    const initialMaterialsSnapshot = structuredClone(project.materials);
    const initialUpdatedAt = project.updatedAt;
    const ownedMaterials = new Map<string, Material>();
    let committed = false;
    let rolledBack = false;
    const rollbackOnAbort = () => {
      if (committed || rolledBack) return;
      if (!this.ports.get(projectId)) { rolledBack = true; return; }
      const beforeMaterials = JSON.stringify(project.materials);
      project.materials = project.materials.filter(material => {
        if (!material.id || initialMaterialIds.has(material.id)) return true;
        const owned = ownedMaterials.get(material.id);
        return !owned || JSON.stringify(material) !== JSON.stringify(owned);
      });
      // Linking a selected official resource may touch updatedAt. Restore that
      // timestamp only when the original material set was otherwise untouched;
      // a concurrent user edit keeps its newer timestamp and content.
      if (JSON.stringify(project.materials) === JSON.stringify(initialMaterialsSnapshot)) project.updatedAt = initialUpdatedAt;
      if (beforeMaterials !== JSON.stringify(project.materials) || project.updatedAt !== initialUpdatedAt) this.ports.persist(projectId);
      rolledBack = true;
      // Cancellation fences the provider result immediately. Do not keep a
      // project lease hostage while a provider promise drains in the
      // background; the signal/commit checks below still reject its late data.
      this.ports.releasePrototypeOperation(projectId, operationId);
    };
    if (signal) {
      if (signal.aborted) rollbackOnAbort();
      else signal.addEventListener("abort", rollbackOnAbort, { once: true });
    }
    try {
      const profileSnapshot = JSON.stringify(projectDeliveryProfile(project));
      const generationContext = this.ports.resolvePrototypeGenerationContext(input, project);
      if (!generationContext) throw new ProjectServiceError("PROTOTYPE_RESOURCE_NOT_FOUND", "选择的原型样板、设计体系或资源包不存在");
      if (generationContext.starter?.source === "official") this.ports.linkOfficialMaterial(projectId, generationContext.starter.id, "reference");
      if (generationContext.designSystem?.source === "official") this.ports.linkOfficialMaterial(projectId, generationContext.designSystem.id, "reference");
      if (generationContext.designSystem?.source === "design-system") this.ports.linkDesignSystem(projectId, generationContext.designSystem.id);
      generationContext.assetPacks.forEach((resource) => this.ports.linkOfficialMaterial(projectId, resource.id, "asset", resource.files.map((file) => file.path)));
      for (const material of project.materials) if (material.id && !initialMaterialIds.has(material.id)) ownedMaterials.set(material.id, structuredClone(material));
      const existing = this.state.deliverables[projectId];
      const scoped = project.agentWorkspace || isPrototypeFirst(project) || Boolean(projectDeliveryProfile(project).handoffProposalVersion && existing?.some(item => item.id === "prd"));
      const snapshot = scoped ? JSON.stringify(existing) : undefined;
      const generated = await generateProjectDeliverables(project, this.ports.settingsForProject(project), input.request?.trim() || undefined, generationContext, existing, signal, { onProgress, deadlineAt, ...(scoped ? { handoffTarget: "prototype" } : {}) });
      if (scoped && JSON.stringify(this.state.deliverables[projectId]) !== snapshot) throw new ProjectServiceError("REVISION_STALE", "方案已变化，请按新版本生成原型");
      if (scoped && (generated.length !== 1 || generated[0].id !== "prototype" || !generated[0].artifact?.entryPath)) throw new ProjectServiceError("PROTOTYPE_ARTIFACT_REQUIRED", "缺少可运行原型");
      if (!this.ports.get(projectId)) throw new ProjectServiceError("PROJECT_NOT_FOUND", "项目已被删除，生成结果未写入");
      if (JSON.stringify(projectDeliveryProfile(project)) !== profileSnapshot) throw new ProjectServiceError("DELIVERY_PROFILE_CHANGED", "项目能力范围已变化，本次结果未写入");
      // A provider may finish after cancellation. Never commit its stale result.
      signal?.throwIfAborted();
      if (generationContext.variantCount === 2 && !(generated.find((item) => item.id === "prototype")?.artifact?.variants?.length)) {
        throw new ProjectServiceError("PROTOTYPE_VARIANTS_INCOMPLETE", "双方案原型生成未返回两套候选方案，项目记录保持原状");
      }
      const now = new Date().toISOString();
      if (existing?.length) {
        const history = this.state.deliverableHistory[projectId] ||= {};
        existing.filter(item => !scoped || item.id === "prototype").forEach((item) => { history[item.id] = [structuredClone(item), ...(history[item.id] || [])].slice(0, 20); });
        this.state.deliverables[projectId] = generated.map((item) => ({ ...item, version: (existing.find((old) => old.id === item.id)?.version ?? (scoped ? 0 : 1)) + 1, status: "review" as const, reviewReason: undefined, updatedAt: now }));
        if (scoped) this.state.deliverables[projectId] = [...existing.filter(item => item.id !== "prototype"), ...this.state.deliverables[projectId]];
        const revision: ProjectRevision = { id: `revision_${Date.now()}`, projectId, request: prototypeGenerationRequestLabel(generationContext), affectedDeliverables: generated.map((item) => item.id), createdAt: now };
        this.state.revisions[projectId] = [revision, ...(this.state.revisions[projectId] || [])];
        if (this.state.reviews[projectId]) this.state.reviews[projectId] = { ...this.state.reviews[projectId], checks: {}, status: "pending", updatedAt: now };
      } else this.state.deliverables[projectId] = generated;
      project.updatedAt = now;
      this.ports.persist(projectId);
      committed = true;
      return { project, deliverables: this.state.deliverables[projectId], generationContext: structuredClone(generationContext) };
    } catch (error) {
      // Resource linking happens before the provider runs so the prompt can
      // resolve selected assets. Cancellation only removes links created by
      // this run; concurrent user edits and unrelated materials remain intact.
      if (signal?.aborted) rollbackOnAbort();
      throw error;
    } finally { signal?.removeEventListener("abort", rollbackOnAbort); this.ports.releasePrototypeOperation(projectId, operationId); }
  }

  updatePrototypeInteractionContract(projectId: string, version: number, interactions: PrototypeInteraction[]) {
    const project = this.ports.get(projectId);
    const current = this.state.deliverables[projectId]?.find(item => item.id === "prototype");
    if (!project || !current?.artifact) return undefined;
    if ((current.version || 1) !== version) throw new ProjectServiceError("PROTOTYPE_VERSION_CHANGED", "原型版本已变化，请刷新后再更新交互契约");
    const artifact = { ...current.artifact, interactions: structuredClone(interactions) };
    const issues = prototypeQualityIssues(artifact, artifact.generationContext, project.analysis.projectKind);
    if (issues.length) throw new ProjectServiceError("PROTOTYPE_CONTRACT_INVALID", `交互契约未通过质量门禁：${issues.slice(0, 6).join("；")}`);
    const now = new Date().toISOString();
    const history = this.state.deliverableHistory[projectId] ||= {};
    history.prototype = [structuredClone(current), ...(history.prototype || [])].slice(0, 20);
    const updated: Deliverable = { ...current, version: version + 1, status: "review", prototypeValidation: undefined, reviewReason: undefined, updatedAt: now, artifact: { ...artifact, generatedAt: now } };
    this.state.deliverables[projectId] = this.state.deliverables[projectId].map(item => item.id === "prototype" ? updated : item);
    project.updatedAt = now;
    this.ports.persist(projectId);
    return structuredClone(updated);
  }

  adoptPrototypeVisualBase(projectId: string, version: number, source: "starter" | "design-system", resourceId: string) {
    const project = this.ports.get(projectId);
    const current = this.state.deliverables[projectId]?.find(item => item.id === "prototype");
    if (!project || !current?.artifact) return undefined;
    if ((current.version || 1) !== version) throw new ProjectServiceError("PROTOTYPE_VERSION_CHANGED", "原型版本已变化，请刷新后再更新视觉基座");
    if (current.artifact.brief?.version !== 2) throw new ProjectServiceError("PROTOTYPE_BRIEF_REQUIRED", "当前原型没有可更新的冻结 Brief");
    const official = getOfficialMaterial(resourceId);
    if (!official || official.category !== (source === "starter" ? "page-kit" : "theme-kit")) throw new ProjectServiceError("PROTOTYPE_RESOURCE_NOT_FOUND", "指定视觉基座不存在或类型不匹配");
    const resource = prototypeResourceFromOfficial(official, source === "starter" ? "starter" : "design-system");
    const designSystem = source === "starter"
      ? { source: "starter" as const, resourceId: resource.id, label: resource.label, version: resource.version, tokenFiles: resource.files.filter(file => file.role === "tokens").map(file => file.path) }
      : { source: "selected" as const, resourceId: resource.id, label: resource.label, version: resource.version, tokenFiles: resource.files.filter(file => file.role === "tokens").map(file => file.path) };
    const now = new Date().toISOString();
    const brief = { ...current.artifact.brief, designSystem, snapshotId: `brief-${createHash("sha256").update(JSON.stringify({ ...current.artifact.brief, designSystem })).digest("hex").slice(0, 16)}`, createdAt: now };
    const generationContext: PrototypeGenerationContext = {
      ...(current.artifact.generationContext || { selectedAt: now, assetPacks: [] }),
      selectedAt: current.artifact.generationContext?.selectedAt || now,
      ...(source === "starter" ? { starter: resource, designSystem: undefined } : { designSystem: resource })
    };
    const artifact = { ...current.artifact, brief, generationContext, visualReview: undefined, visualReviewPending: { requestedAt: now, reason: "视觉基座已重新确认，待双视口验收与独立视觉复评" } };
    const issues = prototypeQualityIssues(artifact, generationContext, project.analysis.projectKind);
    if (issues.length) throw new ProjectServiceError("PROTOTYPE_CONTRACT_INVALID", `视觉基座更新后未通过质量门禁：${issues.slice(0, 6).join("；")}`);
    const history = this.state.deliverableHistory[projectId] ||= {};
    history.prototype = [structuredClone(current), ...(history.prototype || [])].slice(0, 20);
    const updated: Deliverable = { ...current, version: version + 1, status: "review", prototypeValidation: undefined, reviewReason: undefined, updatedAt: now, artifact: { ...artifact, generatedAt: now } };
    this.state.deliverables[projectId] = this.state.deliverables[projectId].map(item => item.id === "prototype" ? updated : item);
    const revision: ProjectRevision = { id: `revision_${Date.now()}_visual-base`, projectId, request: `确认视觉基座：${resource.label}`, affectedDeliverables: ["prototype"], createdAt: now };
    revision.impact = this.ports.markRevisionImpact(projectId, revision, [current], [updated]);
    this.state.revisions[projectId] = [revision, ...(this.state.revisions[projectId] || [])];
    project.updatedAt = now;
    this.ports.persist(projectId);
    return structuredClone(updated);
  }

  selectPrototypeVariant(projectId: string, variantId: string) {
    const project = this.ports.get(projectId);
    const deliverables = this.state.deliverables[projectId];
    const prototype = deliverables?.find((item) => item.id === "prototype");
    const variant = prototype?.artifact?.variants?.find((item) => item.id === variantId);
    if (!project || !prototype?.artifact || !variant) return undefined;
    const now = new Date().toISOString();
    const history = this.state.deliverableHistory[projectId] ||= {};
    history.prototype = [structuredClone(prototype), ...(history.prototype || [])].slice(0, 20);
    const currentVariantId = prototype.artifact.selectedVariantId || "variant-primary";
    const previousCurrent: PrototypeArtifactVariant = {
      ...prototype.artifact,
      id: currentVariantId,
      label: prototype.artifact.selectedVariantId ? "上一采用方案" : "主方案",
      visualMode: prototype.artifact.generationContext?.visualMode === "auto" || !prototype.artifact.generationContext?.visualMode ? "product" : prototype.artifact.generationContext.visualMode,
      generatedAt: prototype.artifact.generatedAt
    };
    const alternatives = [
      ...(prototype.artifact.variants || []),
      ...(prototype.artifact.selectedVariantId === variantId ? [] : [previousCurrent])
    ].filter((item, index, items) => items.findIndex((candidate) => candidate.id === item.id) === index);
    const selectedArtifact = {
      ...variant,
      generationContext: { selectedAt: prototype.artifact.generationContext?.selectedAt || now, assetPacks: prototype.artifact.generationContext?.assetPacks || [], ...prototype.artifact.generationContext, visualMode: variant.visualMode },
      variants: alternatives,
      selectedVariantId: variant.id
    };
    const updated = { ...prototype, version: (prototype.version || 1) + 1, artifact: selectedArtifact, status: "review" as const, prototypeValidation: undefined, reviewReason: undefined, updatedAt: now };
    this.state.deliverables[projectId] = deliverables.map((item) => item.id === "prototype" ? updated : item);
    const revision: ProjectRevision = { id: `revision_${Date.now()}`, projectId, request: `采用原型候选方案：${variant.label}`, affectedDeliverables: ["prototype"], createdAt: now };
    this.state.revisions[projectId] = [revision, ...(this.state.revisions[projectId] || [])];
    project.updatedAt = now;
    this.ports.persist(projectId);
    return structuredClone(updated);
  }

  prototypeQuality(projectId: string) {
    const project = this.ports.get(projectId);
    const prototype = this.ports.getDeliverables(projectId)?.find((item) => item.id === "prototype");
    if (!project || !prototype?.artifact) return undefined;
    // Keep the legacy `issues` field limited to the original deterministic
    // contract while the structured report carries the newer reflex/finish
    // findings (for example focus-visible guidance).
    const legacyIssues = prototypeQualityIssues(prototype.artifact, prototype.artifact.generationContext, project.analysis.projectKind);
    const report = prototypeQualityReport(prototype.artifact, prototype.artifact.generationContext, project.analysis.projectKind);
    return { version: prototype.version || 1, passed: report.passed, issues: legacyIssues, report };
  }

  downloadPrototypeArtifactFile(projectId: string, filePath: string, version?: number) {
    const current = this.state.deliverables[projectId]?.find((item) => item.id === "prototype");
    const target = version === undefined
      ? current
      : current && (current.version || 1) === version
        ? current
        : (this.state.deliverableHistory[projectId]?.prototype || []).find((item) => (item.version || 1) === version);
    const artifact = target?.artifact;
    const sanitized = sanitizePrototypeRouteToPath(filePath);
    const file = artifact?.files.find((item) => item.path === filePath || item.path === sanitized || sanitizePrototypeRouteToPath(item.path) === sanitized);
    return file ? { content: Buffer.from(file.content, file.encoding || "utf8"), mimeType: file.mimeType, name: basename(file.path) } : undefined;
  }

  downloadAgentTaskPrototypeFile(projectId: string, taskId: string, filePath: string) {
    const artifact = this.state.agents[projectId]?.tasks.find((task) => task.id === taskId)?.prototypeArtifact;
    const sanitized = sanitizePrototypeRouteToPath(filePath);
    const file = artifact?.files.find((item) => item.path === filePath || item.path === sanitized || sanitizePrototypeRouteToPath(item.path) === sanitized);
    return file ? { content: Buffer.from(file.content, file.encoding || "utf8"), mimeType: file.mimeType, name: basename(file.path) } : undefined;
  }
}
