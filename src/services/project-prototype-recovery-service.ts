import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { getOfficialMaterial } from "../domain/material/officialCatalog";
import { acceptancePlanEvidenceMatrix, frozenAcceptancePlanIssues } from "../domain/project/acceptance-plan";
import { prototypeScopeIssue } from "../domain/project/delivery-profile";
import { buildPrototypeValidationCoverage } from "../domain/project/prototypeCoverage";
import { buildPrototypeRepairValidationImpact } from "../domain/project/prototypeImpact";
import type { PrototypeArtifact } from "../domain/project/types";
import { type Deliverable, type ProjectRevision, type PrototypeGenerationContext, type PrototypeGenerationResource } from "../domain/project/types";
import { type PersistedState } from "../server/stateStore";
import type { ProjectDeliverableService } from './project-deliverable-service';
import type { ProjectImprovementService } from './project-improvement-service';
import { PROTOTYPE_INTERACTION_CONTRACT_PATH, assertAllowedPrototypeFiles, assertFunctionalRepairScope, assertRequestedRepairInteractions, changedPrototypeFiles, existingProjectWiringComparison } from './project-prototype-policy';
import type { ProjectRuntimeService } from './project-runtime-service';
import type { ProjectOperations } from './project-service-ports';
import { ProjectServiceError, resolvePrototypeRecoveryWorkspace } from "./projectServiceHelpers";
import { prototypeQualityIssues } from "./prototypeQuality";
import { readGeneratedPrototype } from './prototypeWorkspaceIO.js';
import { normalizeGeneratedAcceptanceEvidenceMatrix, prototypeBriefSchema } from './provider-protocol';
function readRecoveryGenerationContext(workspace: string, brief?: PrototypeArtifact["brief"]): PrototypeGenerationContext | undefined {
  const path = join(workspace, "generation-context.json");
  if (!existsSync(path)) return undefined; // Legacy runs have no snapshot.
  let value: unknown;
  try { value = JSON.parse(readFileSync(path, "utf8")); } catch { throw new ProjectServiceError("PROTOTYPE_RECOVERY_CONTEXT_INVALID", "生成现场的资源选择快照已损坏"); }
  const context = value as Partial<PrototypeGenerationContext>;
  const resourceValid = (resource: unknown, kind: PrototypeGenerationResource["kind"]) => {
    if (!resource || typeof resource !== "object") return false;
    const item = resource as PrototypeGenerationResource;
    if (item.kind !== kind || typeof item.id !== "string" || !item.id || typeof item.label !== "string" || !["string", "number"].includes(typeof item.version) || !Array.isArray(item.files)) return false;
    if (!item.files.every(file => file && typeof file.path === "string" && typeof file.content === "string" && typeof file.mimeType === "string")) return false;
    if (item.source === "official") {
      const official = getOfficialMaterial(item.id);
      return Boolean(official && official.release === item.version && item.files.length > 0
        && item.files.every(file => official.files.some(original => isDeepStrictEqual(original, file))));
    }
    return (item.source === "design-system" && kind === "design-system")
      || (item.source === "starter" && kind === "starter")
      || (item.source === "company-template" && kind === "starter");
  };
  if (!context || typeof context !== "object" || typeof context.selectedAt !== "string" || !Array.isArray(context.assetPacks)
    || (context.starter !== undefined && !resourceValid(context.starter, "starter"))
    || (context.designSystem !== undefined && !resourceValid(context.designSystem, "design-system"))
    || !context.assetPacks.every(pack => resourceValid(pack, "asset-pack"))) {
    throw new ProjectServiceError("PROTOTYPE_RECOVERY_CONTEXT_INVALID", "生成现场的资源选择快照无效");
  }
  if (brief?.version === 2) {
    const visual = context.designSystem || context.starter;
    const expectedSource = context.designSystem ? "selected" : context.starter ? "starter" : "project-derived";
    const packIds = context.assetPacks.map(pack => pack.id).sort();
    const briefPackIds = brief.assetBindings.filter(binding => binding.source === "selected-pack").map(binding => binding.sourceId).sort();
    if (brief.designSystem.source !== expectedSource || brief.designSystem.resourceId !== visual?.id || !isDeepStrictEqual(packIds, briefPackIds)) {
      throw new ProjectServiceError("PROTOTYPE_RECOVERY_CONTEXT_INVALID", "生成现场资源选择与冻结 Brief 不一致");
    }
  }
  return context as PrototypeGenerationContext;
}

export type ProjectPrototypeRecoveryServiceState = Pick<PersistedState, "projects" | "deliverableHistory" | "deliverables" | "revisions" | "prototypeRepairJobs">;
export type ProjectPrototypeRecoveryServicePorts = Pick<ProjectOperations, "get" | "getDeliverables" | "persist"> & Pick<ProjectRuntimeService, "settingsForProject"> & Pick<ProjectDeliverableService, "markRevisionImpact"> & Pick<ProjectImprovementService, "updateImprovementRun" | "refreshPrototypeImprovement">;

export class ProjectPrototypeRecoveryService {
  constructor(private readonly state: ProjectPrototypeRecoveryServiceState, private readonly ports: ProjectPrototypeRecoveryServicePorts) {}

  recoverPrototypeGeneration(projectId: string, workspace?: string) {
    // Validate the candidate before lazy startup reconciliation can persist
    // metadata. Rejected recovery requests must leave the repository intact.
    const project = this.state.projects.find(item => item.id === projectId);
    if (!project) return undefined;
    const issue = prototypeScopeIssue(project);
    if (issue) throw new ProjectServiceError(issue.code, issue.message);
    workspace = resolvePrototypeRecoveryWorkspace(projectId, workspace);
    if (!workspace || !existsSync(join(workspace, "artifact", "index.html"))) {
      throw new ProjectServiceError("PROTOTYPE_RECOVERY_NOT_READY", "该任务没有可恢复的生成现场");
    }
    const existing = this.state.deliverables[projectId] || [];
    const current = existing.find(item => item.id === "prototype");
    // Recovery consumes the inspected candidate as-is. Re-running starter
    // synchronization here can overwrite a targeted repair after its browser
    // evidence was captured, so recovery must not mutate the workspace.
    // The root snapshot belongs to this generation run. An editable artifact
    // copy must not replace it or remove requirements during recovery. Legacy
    // runs without a root snapshot retain the current version's frozen Brief.
    let workspaceBrief = current?.artifact?.brief;
    const frozenBriefPath = join(workspace, "prototype-brief.json");
    if (existsSync(frozenBriefPath)) {
      try { workspaceBrief = prototypeBriefSchema.parse(JSON.parse(readFileSync(frozenBriefPath, "utf8"))); }
      catch { throw new ProjectServiceError("PROTOTYPE_RECOVERY_BRIEF_INVALID", "生成现场的冻结需求快照已损坏，请检查 prototype-brief.json；当前版本已保留"); }
    }
    const artifact = readGeneratedPrototype(workspace, workspaceBrief);
    const generationContext = readRecoveryGenerationContext(workspace, artifact.brief) || current?.artifact?.generationContext;
    const issues = prototypeQualityIssues(artifact, generationContext, project.analysis.projectKind);
    if (issues.length) {
      throw new ProjectServiceError("PROTOTYPE_RECOVERY_QUALITY_FAILED", `生成现场仍未通过质量门禁：${issues.slice(0, 6).join("；")}`);
    }
    const now = new Date().toISOString();
    const settings = this.ports.settingsForProject(project);
    const baseVersion = current?.version || 0;
    const nextVersion = baseVersion + 1;
    let recoveredSections = new Map<Deliverable["id"], { title: string; lines: string[] }>();
    const projectMdPath = join(workspace, "PROJECT.md");
    if (existsSync(projectMdPath)) {
      try {
        const md = readFileSync(projectMdPath, "utf8");
        const ctxBlock = md.split("## Implementation context")[1]?.split("\n## ")[0] || "";
        for (const section of ctxBlock.split(/\n###\s+/).slice(1)) {
          const [rawHeading, ...rest] = section.split(/\r?\n/);
          const title = (rawHeading || "").trim();
          const lines = rest.map((l) => l.replace(/^\s*-\s*/, "").trim()).filter(Boolean);
          if (!lines.length) continue;
          const id: Deliverable["id"] | undefined =
            /需求|prd/i.test(title) ? "prd" :
            /原型|prototype/i.test(title) ? "prototype" :
            /技术|technical/i.test(title) ? "technical" :
            /计划|plan/i.test(title) ? "plan" :
            /任务|task/i.test(title) ? "task" : undefined;
          if (id) recoveredSections.set(id, { title, lines });
        }
      } catch {
        recoveredSections = new Map();
      }
    }
    const sourceMeta = {
      providerId: settings.agentRouting?.execution?.providerId || settings.defaultProviderId || "codex",
      providerName: "Codex",
      model: settings.agentRouting?.execution?.model || "gpt-6-luna",
      role: "execution" as const
    };
    // A recovered task package must keep the generation's frozen ownership.
    // Markdown supplies its text, not permission to infer a different plan.
    const recoveredTask = recoveredSections.get("task");
    const recoveredPlan = !existing.length && recoveredTask ? workspaceBrief?.acceptancePlan : undefined;
    if (recoveredPlan) {
      const acceptanceIssues = frozenAcceptancePlanIssues(project, recoveredPlan, recoveredTask!.lines);
      if (acceptanceIssues.length) throw new ProjectServiceError("PROTOTYPE_RECOVERY_ACCEPTANCE_INVALID", `生成现场的任务与冻结验收归属不一致：${acceptanceIssues.slice(0, 5).join("；")}；请重建任务包，当前版本已保留`);
    }
    const protoSection = recoveredSections.get("prototype");
    const updated: Deliverable = {
      id: "prototype",
      title: current?.title || protoSection?.title || "可运行原型",
      lines: current?.lines || protoSection?.lines || ["基于统一设计系统的高保真多页面原型与交互契约"],
      version: nextVersion,
      status: "review",
      updatedAt: now,
      source: sourceMeta,
      artifact: {
        kind: "html",
        ...artifact,
        generatedAt: now,
        generationContext,
        visualReviewPending: {
          requestedAt: now,
          reason: "从已通过质量门禁的现场恢复，待独立视觉复评"
        }
      }
    };
    this.ports.get(projectId);
    const history = this.state.deliverableHistory[projectId] ||= {};
    if (current) history.prototype = [structuredClone(current), ...(history.prototype || [])].slice(0, 20);
    if (existing.length > 0) {
      this.state.deliverables[projectId] = existing.some(item => item.id === "prototype")
        ? existing.map(item => item.id === "prototype" ? updated : item)
        : [...existing, updated];
    } else if (recoveredSections.size > 0) {
      const order: Deliverable["id"][] = ["prd", "prototype", "technical", "plan", "task"];
      this.state.deliverables[projectId] = order.flatMap((id): Deliverable[] => {
        if (id === "prototype") return [updated];
        const sec = recoveredSections.get(id);
        if (!sec) return [];
        return [{
          id,
          title: sec.title,
          lines: sec.lines,
          ...(id === "task" ? {
            ...(recoveredPlan ? { acceptancePlan: structuredClone(recoveredPlan) } : {}),
            acceptanceEvidenceMatrix: recoveredPlan
              ? acceptancePlanEvidenceMatrix(recoveredPlan, sec.lines, normalizeGeneratedAcceptanceEvidenceMatrix(sec.lines))
              : normalizeGeneratedAcceptanceEvidenceMatrix(sec.lines)
          } : {}),
          version: 1,
          status: "draft",
          updatedAt: now,
          source: { ...sourceMeta, role: "thinking" }
        }];
      });
    } else {
      this.state.deliverables[projectId] = [updated];
    }
    const revision: ProjectRevision = {
      id: `revision_${Date.now()}_recovery`,
      projectId,
      request: "恢复原型生成现场的已验证多页面制品",
      affectedDeliverables: ["prototype"],
      createdAt: now
    };
    revision.impact = this.ports.markRevisionImpact(projectId, revision, existing, this.state.deliverables[projectId]);
    this.state.revisions[projectId] = [revision, ...(this.state.revisions[projectId] || [])];
    project.updatedAt = now;
    this.ports.persist(projectId);
    return structuredClone(updated);
  }

  recoverPrototypeRepair(projectId: string, jobId: string) {
    const project = this.ports.get(projectId);
    const job = this.state.prototypeRepairJobs[projectId]?.find(item => item.id === jobId);
    const existing = this.ports.getDeliverables(projectId) || [];
    const current = existing.find(item => item.id === "prototype");
    if (!project || !job || !current?.artifact) return undefined;
    if (job.status !== "failed" || !job.workspace || !existsSync(join(job.workspace, "artifact", "index.html"))) throw new ProjectServiceError("PROTOTYPE_RECOVERY_NOT_READY", "该任务没有可恢复的失败现场");
    if ((current.version || 1) !== job.baseVersion) throw new ProjectServiceError("PROTOTYPE_REPAIR_STALE", "当前原型版本已变化，失败现场不再适用");
    const artifact = readGeneratedPrototype(job.workspace, current.artifact.brief);
    const issues = prototypeQualityIssues(artifact, current.artifact.generationContext, project.analysis.projectKind);
    if (issues.length) throw new ProjectServiceError("PROTOTYPE_RECOVERY_QUALITY_FAILED", `失败现场仍未通过质量门禁：${issues.slice(0, 6).join("；")}`);
    const nextIds = new Set(artifact.interactions?.map(item => item.id));
    const missing = (current.artifact.interactions || []).filter(item => !nextIds.has(item.id));
    if (missing.length) throw new ProjectServiceError("PROTOTYPE_REPAIR_CONTRACT_LOST", `恢复现场丢失原交互：${missing.map(item => item.id).join("、")}`);
    assertFunctionalRepairScope(current.artifact, artifact, job.functionalRepair);
    assertRequestedRepairInteractions(artifact, job.functionalRepair);
    const changedFiles = changedPrototypeFiles(current.artifact, artifact);
    const contractChanged = !isDeepStrictEqual(current.artifact.interactions, artifact.interactions);
    if (!changedFiles.length && !contractChanged) throw new ProjectServiceError("PROTOTYPE_REPAIR_UNCHANGED", "失败现场没有有效文件或验收契约变化");
    const recordedChangedFiles = contractChanged ? [...changedFiles, PROTOTYPE_INTERACTION_CONTRACT_PATH] : changedFiles;
    assertAllowedPrototypeFiles(recordedChangedFiles, job.allowedFiles || (job.functionalRepair ? [...job.functionalRepair.filePaths, PROTOTYPE_INTERACTION_CONTRACT_PATH] : current.artifact.files.map(file => file.path)));
    const wiring = existingProjectWiringComparison(project, current.artifact, artifact);
    if (wiring?.dropped.length) throw new ProjectServiceError("PROTOTYPE_REPAIR_WIRING_LOST", `已有项目改造丢失页面接线：${wiring.dropped.slice(0, 12).join("、")}；原版本已保留`);
    const review = current.artifact.visualReview;
    const findings = (review?.findings || []).filter(finding => job.findingIds.includes(finding.id));
    const now = new Date().toISOString();
    const settings = this.ports.settingsForProject(project);
    const validationImpact = buildPrototypeRepairValidationImpact(current.artifact, artifact, changedFiles, findings);
    const preserved = new Set(validationImpact.preservedInteractionIds);
    const previousValidation = current.prototypeValidation;
    const inheritedEvidence = (previousValidation?.evidence || []).filter((result) => preserved.has(result.interactionId));
    const inheritedChecks = (previousValidation?.checks?.viewports || []).map((viewport) => ({ ...viewport, interactionIds: viewport.interactionIds?.filter((id) => preserved.has(id)) })).filter((viewport) => viewport.interactionIds?.length);
    const canInherit = previousValidation?.version === job.baseVersion && previousValidation.passed && validationImpact.preservedInteractionIds.length > 0 && inheritedEvidence.length > 0 && Boolean(previousValidation.checks?.viewports.length) && previousValidation.checks?.viewports.every((viewport) => Boolean(viewport.interactionIds?.length)) === true;
    const inheritedValidation = canInherit ? {
      version: job.baseVersion + 1,
      passed: false,
      checkedAt: now,
      results: previousValidation!.results.filter((result) => preserved.has(result.interactionId)),
      evidence: inheritedEvidence,
      checks: { viewports: inheritedChecks },
      coverage: buildPrototypeValidationCoverage(artifact, inheritedEvidence, { viewports: inheritedChecks }),
      pendingInteractionIds: validationImpact.affectedInteractionIds,
      inheritedFromVersion: job.baseVersion
    } : undefined;
    const updated: Deliverable = {
      ...current,
      version: job.baseVersion + 1,
      status: "review",
      prototypeValidation: inheritedValidation,
      reviewReason: undefined,
      updatedAt: now,
      source: { ...current.source, providerId: settings.agentRouting?.execution?.providerId || settings.defaultProviderId || "codex", providerName: "Codex", model: settings.agentRouting?.execution?.model },
      artifact: { kind: "html", ...artifact, generatedAt: now, generationContext: current.artifact.generationContext, visualReviewPending: { requestedAt: now, reason: "从失败现场恢复，文件已通过质量门禁，待独立视觉复评" }, repair: { baseVersion: job.baseVersion, reviewCheckedAt: review?.checkedAt || job.startedAt, findings: structuredClone(findings), changedFiles: recordedChangedFiles, validationImpact, ...(wiring ? { wiring } : {}) } }
    };
    const history = this.state.deliverableHistory[projectId] ||= {};
    history.prototype = [structuredClone(current), ...(history.prototype || [])].slice(0, 20);
    this.state.deliverables[projectId] = existing.map(item => item.id === "prototype" ? updated : item);
    const revision: ProjectRevision = { id: `revision_${Date.now()}_recovery`, projectId, request: `恢复局部修复任务 ${job.id} 的已验证文件`, affectedDeliverables: ["prototype"], createdAt: now };
    revision.impact = this.ports.markRevisionImpact(projectId, revision, existing, this.state.deliverables[projectId]);
    this.state.revisions[projectId] = [revision, ...(this.state.revisions[projectId] || [])];
    job.status = "completed"; job.phase = "saving"; job.resultVersion = updated.version; job.error = undefined; job.finishedAt = job.updatedAt = now;
    this.ports.updateImprovementRun(projectId, job.improvementRunId, { status: "awaiting-validation", candidateVersion: updated.version, finishedAt: undefined, error: undefined, evidence: { before: [`prototype:v${job.baseVersion}`], after: [`prototype:v${updated.version}`, ...recordedChangedFiles], regressions: [] } });
    this.ports.refreshPrototypeImprovement(projectId, updated);
    project.updatedAt = now;
    this.ports.persist(projectId);
    return structuredClone(updated);
  }
}
