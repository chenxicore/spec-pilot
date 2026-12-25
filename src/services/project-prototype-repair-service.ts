import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { compactProviderFailureMessage, isProviderUnavailableMessage } from "../domain/project/agentFailure";
import { buildPrototypeValidationCoverage } from "../domain/project/prototypeCoverage";
import { buildPrototypeRepairValidationImpact } from "../domain/project/prototypeImpact";
import { buildPrototypeRepairScope } from "../domain/project/prototypeRepairScope";
import type { PrototypeRepairInput, PrototypeRepairJob, PrototypeRepairProgress } from "../domain/project/types";
import { type Deliverable, type ProjectRevision } from "../domain/project/types";
import { RunLifecycle } from '../server/run-lifecycle';
import { type PersistedState } from "../server/stateStore";
import type { ProjectDeliverableService } from './project-deliverable-service';
import type { ProjectImprovementService } from './project-improvement-service';
import { PROTOTYPE_INTERACTION_CONTRACT_PATH, allowedFilesForRepair, assertAllowedPrototypeFiles, assertFunctionalRepairScope, assertRequestedRepairInteractions, changedPrototypeFiles, existingProjectWiringComparison, improvementAcceptanceChecks } from './project-prototype-policy';
import type { ProjectRuntimeService } from './project-runtime-service';
import type { ProjectOperations } from './project-service-ports';
import { ProjectServiceError } from "./projectServiceHelpers";
import { prototypeWiringSnapshot } from "./prototypeQuality";
import { repairPrototypeWithProvider } from './provider-prototype-generation';
import { ProviderRuntimeError } from './provider-runtime-error';
import { reviewPrototypeArtifactWithProvider } from './provider-visual-review';

export type ProjectPrototypeRepairServiceState = Pick<PersistedState, "improvementRuns" | "prototypeRepairJobs" | "deliverables" | "reviews" | "deliverableHistory" | "revisions">;
export type ProjectPrototypeRepairServicePorts = Pick<ProjectOperations, "get" | "getDeliverables" | "persist" | "isCurrentRuntime"> & { acquirePrototypeOperation(projectId: string, operationId: string): void; releasePrototypeOperation(projectId: string, operationId: string): void } & Pick<ProjectImprovementService, "createImprovementRun" | "updateImprovementRun" | "refreshPrototypeImprovement"> & Pick<ProjectRuntimeService, "settingsForProject"> & Pick<ProjectDeliverableService, "markRevisionImpact">;

export class ProjectPrototypeRepairService {
  private readonly prototypeRepairs = new Set<string>();
  /** Active provider-backed runs, indexed by project for lifecycle cleanup. */
  private readonly activeRuns = new Map<string, RunLifecycle>();
  constructor(private readonly state: ProjectPrototypeRepairServiceState, private readonly ports: ProjectPrototypeRepairServicePorts) {}

  cancelProject(projectId: string) {
    const run = this.activeRuns.get(projectId);
    if (!run) return false;
    return run.cancel(new ProjectServiceError("IMPROVEMENT_CANCELLED", "项目已删除，本轮改进已停止"));
  }

  async reviewPrototypeVisuals(projectId: string, version: number, review = reviewPrototypeArtifactWithProvider) {
    const project = this.ports.get(projectId);
    if (!project) return undefined;
    if (this.prototypeRepairs.has(projectId)) throw new ProjectServiceError("PROTOTYPE_REPAIR_RUNNING", "当前原型已有修复或评审任务");
    const current = this.ports.getDeliverables(projectId)?.find(item => item.id === "prototype");
    if (!current?.artifact?.files.length) throw new ProjectServiceError("PROTOTYPE_ARTIFACT_INVALID", "当前原型缺少文件");
    const reviewArtifact = current.artifact;
    if ((current.version || 1) !== version) throw new ProjectServiceError("PROTOTYPE_REPAIR_STALE", "版本已更新，请刷新后复评");
    const operationId = `review_${randomUUID()}`;
    const snapshot = JSON.stringify({ project, current });
    const now = new Date().toISOString();
    const job: PrototypeRepairJob = { id: randomUUID(), kind: "visual-review", projectId, baseVersion: version, findingIds: [], status: "running", phase: "preparing", startedAt: now, updatedAt: now };
    const existingCandidateRun = this.state.improvementRuns[projectId]?.find(
      item => item.candidateVersion === version && (item.status === "awaiting-validation" || item.status === "validated")
    );
    const improvementRun = existingCandidateRun || this.ports.createImprovementRun({
      projectId,
      baseVersion: version,
      candidateVersion: version,
      trigger: "visual",
      findingIds: [],
      allowedFiles: [],
      acceptanceChecks: improvementAcceptanceChecks("visual", false),
      jobId: job.id
    });
    if (existingCandidateRun) {
      this.ports.updateImprovementRun(projectId, existingCandidateRun.id, {
        status: "running",
        jobId: job.id,
        error: undefined,
        finishedAt: undefined
      });
    }
    job.improvementRunId = improvementRun.id;
    job.allowedFiles = improvementRun.allowedFiles;
    job.acceptanceChecks = improvementRun.acceptanceChecks;
    this.ports.acquirePrototypeOperation(projectId, operationId);
    const run = new RunLifecycle({ id: job.id, projectId, kind: "repair" }, {
      isOwner: () => this.ports.isCurrentRuntime() && this.state.prototypeRepairJobs[projectId]?.includes(job) === true,
      ownerError: () => new ProjectServiceError("AGENT_OWNER_CHANGED", "执行状态已由新 Bridge 接替"),
      cancelledError: () => new ProjectServiceError("IMPROVEMENT_CANCELLED", "本轮改进已停止")
    });
    let registered = false;
    try {
      this.state.prototypeRepairJobs[projectId] = [job, ...(this.state.prototypeRepairJobs[projectId] || [])].slice(0, 20);
      this.prototypeRepairs.add(projectId);
      registered = true;
      this.activeRuns.set(projectId, run);
      this.ports.persist(projectId);
      const result = await run.execute((signal) => review(structuredClone(project), this.ports.settingsForProject(project), structuredClone(reviewArtifact), progress => {
        if (!run.observe(() => {})) return;
        Object.assign(job, progress, { updatedAt: new Date().toISOString() });
        this.ports.persist(projectId);
      }, signal));
      const latest = this.ports.getDeliverables(projectId)?.find(item => item.id === "prototype");
      if (JSON.stringify({ project: this.ports.get(projectId), current: latest }) !== snapshot) throw new ProjectServiceError("PROTOTYPE_REPAIR_STALE", "评审期间版本或项目已变化，结果未覆盖当前版本");
      if (!result.screenshots.some(shot => shot.viewport === "desktop") || !result.screenshots.some(shot => shot.viewport === "mobile")) throw new ProjectServiceError("PROTOTYPE_SCREENSHOTS_REQUIRED", "评审缺少桌面或手机截图");
      job.phase = "saving";
      const updated: Deliverable = { ...current, status: "review", artifact: { ...current.artifact, visualReview: result, visualReviewPending: undefined }, updatedAt: new Date().toISOString() };
      // Only metadata changes: keep the file version and interaction validation.
      this.state.deliverables[projectId] = this.state.deliverables[projectId].map(item => item.id === "prototype" ? updated : item);
      if (this.state.reviews[projectId]) this.state.reviews[projectId] = { ...this.state.reviews[projectId], checks: {}, status: "pending", updatedAt: updated.updatedAt! };
      job.status = "completed"; job.resultVersion = version;
      job.updatedAt = job.finishedAt = new Date().toISOString();
      this.ports.refreshPrototypeImprovement(projectId, updated);
      this.ports.persist(projectId);
      return updated;
    } catch (error) {
      this.failPrototypeJob(job, error);
      throw error;
    } finally {
      run.finish(job.status === "completed" ? "completed" : "failed");
      run.dispose();
      this.activeRuns.delete(projectId);
      if (registered) this.prototypeRepairs.delete(projectId);
      this.ports.releasePrototypeOperation(projectId, operationId);
    }
  }

  failPrototypeJob(job: PrototypeRepairJob, error: unknown) {
    // Deleted projects and replaced Bridge instances no longer own this job.
    // In particular, recording a late failure must not recreate deleted records.
    if (!this.ports.isCurrentRuntime() || !this.ports.get(job.projectId) || !this.state.prototypeRepairJobs[job.projectId]?.includes(job)) return;
    job.status = "failed";
    job.finishedAt = job.updatedAt = new Date().toISOString();
    const rawMessage = error instanceof Error ? error.message : "任务失败";
    const message = error instanceof ProviderRuntimeError && error.code.startsWith("AGENT_")
      ? compactProviderFailureMessage(rawMessage)
      : rawMessage.replace(/(Bearer\s+|api[_-]?key\s*[=:]\s*)[^\s"',;]+/gi, "$1[redacted]").slice(0, 2000);
    const rawCode = error instanceof ProjectServiceError || error instanceof ProviderRuntimeError ? error.code : "PROTOTYPE_REPAIR_FAILED";
    job.error = {
      code: rawCode === "AGENT_EXECUTION_FAILED" && isProviderUnavailableMessage(rawMessage) ? "AGENT_PROVIDER_UNAVAILABLE" : rawCode,
      message
    };
    this.ports.updateImprovementRun(job.projectId, job.improvementRunId, {
      status: "failed",
      finishedAt: job.finishedAt,
      error: job.error,
      evidence: { before: this.state.improvementRuns[job.projectId]?.find(run => run.id === job.improvementRunId)?.evidence.before || [`prototype:v${job.baseVersion}`], regressions: [message] }
    });
    this.ports.persist(job.projectId);
  }

  async repairPrototype(projectId: string, input: PrototypeRepairInput, generate = repairPrototypeWithProvider, options?: { timeoutMs?: number }) {
    const project = this.ports.get(projectId);
    if (!project) return undefined;
    if (this.prototypeRepairs.has(projectId)) throw new ProjectServiceError("PROTOTYPE_REPAIR_RUNNING", "当前原型正在修复");
    const existing = this.ports.getDeliverables(projectId) || [];
    const current = existing.find(item => item.id === "prototype");
    const review = current?.artifact?.visualReview;
    const rawInteractionIds = "request" in input ? input.interactionIds.map((id) => id.trim()) : [];
    const functionalRepair = "request" in input ? { request: input.request.trim(), filePaths: [...new Set(input.filePaths)], interactionIds: [...new Set(rawInteractionIds)] } : undefined;
    if (!current?.artifact || (!functionalRepair && !review)) throw new ProjectServiceError("PROTOTYPE_REPAIR_NOT_READY", "当前原型缺少文件或视觉评审");
    if ((current.version || 1) !== input.version || ("reviewCheckedAt" in input && review?.checkedAt !== input.reviewCheckedAt)) throw new ProjectServiceError("PROTOTYPE_REPAIR_STALE", "原型或评审已更新，请刷新后重新选择问题");
    if (functionalRepair && (functionalRepair.request.length < 10 || functionalRepair.request.length > 4000 || !functionalRepair.filePaths.length || functionalRepair.filePaths.length > 8 || !functionalRepair.interactionIds.length || functionalRepair.interactionIds.length > 24 || functionalRepair.interactionIds.length !== rawInteractionIds.length || functionalRepair.interactionIds.some(id => !id || id.length > 80) || functionalRepair.filePaths.some(path => !current.artifact!.files.some(file => file.path === path)))) {
      throw new ProjectServiceError("PROTOTYPE_REPAIR_INVALID", "功能修复需指定 1 到 8 个真实文件、1 到 24 个唯一场景 ID，以及明确问题描述");
    }
    const hostChecks = current.artifact.brief?.version === 2 && current.artifact.brief.hostChecks;
    if (hostChecks && functionalRepair?.interactionIds.some(id => !hostChecks.some(check => check.id === id))) {
      throw new ProjectServiceError("PROTOTYPE_REPAIR_INVALID", "请选择当前原型已有的验收场景。修改产品行为请在对话中提出。");
    }
    const ids = "findingIds" in input ? [...new Set(input.findingIds)] : [];
    const findings = ids.map(id => review?.findings?.find(finding => finding.id === id));
    if (!functionalRepair && (!ids.length || ids.length > 1 || ("findingIds" in input && input.findingIds.length !== 1) || findings.some(item => !item))) throw new ProjectServiceError("PROTOTYPE_REPAIR_INVALID", "一次只能选择一个当前评审问题；多个问题请分别发起改进轮次");
    const selected = findings.filter((item): item is NonNullable<typeof item> => Boolean(item));
    if (selected.some((finding) => finding.resolution && finding.resolution !== "code")) throw new ProjectServiceError("PROTOTYPE_REPAIR_NOT_CODE", "所选问题需要补充素材或人工确认，不进入代码修复任务");
    const repairScope = buildPrototypeRepairScope(current, selected);
    const allowedFiles = allowedFilesForRepair(current, functionalRepair, repairScope);
    const requiredWiring = (project.analysis.projectKind === "existing-project" || project.type === "existing")
      ? prototypeWiringSnapshot(current.artifact)
      : undefined;
    const snapshot = JSON.stringify({ project, deliverables: existing });
    const request = (functionalRepair && hostChecks ? [
      `局部功能修复原型 v${input.version}。只编辑以下文件，恢复指定场景的业务行为。平台会用现有浏览器检查验证结果。`,
      JSON.stringify(functionalRepair)
    ].join("\n") : functionalRepair ? [
      `局部功能修复原型 v${input.version}，只处理下面明确描述的缺陷。`,
      "系统已将 current-artifact/ 原子复制为 artifact/ 初始候选，禁止重新复制、清空或用 current-artifact/ 覆盖已修改的 artifact/。保留所有文件、入口、Brief 和现有交互 ID；仅修改 filePaths 中的文件，以及 interactionIds 指定的交互内容。interactionIds 中已经存在的场景可以更新，不存在的场景必须创建；其他交互的步骤、断言及元数据必须原样保留。不要重写需求、技术方案、计划或任务包。",
      "每个新增场景都要提供完整的 label、description、steps、expected，并按当前 Prototype Brief 填写 requirementIds、moduleIds、fileDependencies 和适用 viewports。步骤选择器与 expected 断言必须对应真实可运行界面；如果目标行为已经存在，可以只更新 specpilot-interactions.json，不必制造代码文件变化。",
      "保留尚缺素材等真实输入缺口；完成后结束，由平台独立执行浏览器检查，视觉复评保持待处理。",
      JSON.stringify(functionalRepair, null, 2)
    ].join("\n\n") : [
      `局部修复原型 v${input.version}，只处理下面选中的视觉问题。`,
      "系统已将 current-artifact/ 原子复制为 artifact/ 初始候选，禁止重新复制、清空或用 current-artifact/ 覆盖已修改的 artifact/。保留未涉及的页面、图片和核心交互；不要重写需求、技术方案、计划或任务包。",
      "涉及共享样式时检查所有页面和桌面/手机布局。保留全部核心交互契约及其 ID。",
      "这是视觉修复，默认只允许修改实现文件；不得修改 specpilot-interactions.json、交互步骤、断言、视口元数据或新增交互。若发现问题实际属于契约缺陷，结束本轮并让平台拒绝候选，不要用改契约来绕过视觉范围。",
      "文件修改完成后结束，由系统独立截图复评。缺失的必需输入或素材保持为明确缺口，不编造事实；状态反馈必须符合 Prototype Brief 和当前产品能力。",
      `修复范围（此 JSON 是唯一允许主动修改的 Brief/交互范围；legacyUnscoped=true 仅用于兼容旧评审）：\n${JSON.stringify({ ...repairScope, allowedFiles }, null, 2)}`
    ].join("\n\n"));
    const wiringGuard = requiredWiring ? [
      "这是 existing-project wiring 改造，以下 wiring 是必须守恒的当前基线。不得删除、改名或静默替换这些链接、字段、事件处理器、脚本选择器和标题；如确需改变，必须由明确的修复目标声明。系统会在工作区自愈和候选保存前再次比较。",
      JSON.stringify(requiredWiring, null, 2)
    ].join("\n\n") : "";
    const boundedRequest = wiringGuard ? `${request}\n\n${wiringGuard}` : request;
    const operationId = `repair_${randomUUID()}`;
    const startedAt = new Date().toISOString();
    const job: PrototypeRepairJob = {
      id: randomUUID(), projectId, baseVersion: input.version, findingIds: ids,
      ...(functionalRepair ? { functionalRepair: structuredClone(functionalRepair) } : {}),
      allowedFiles,
      acceptanceChecks: improvementAcceptanceChecks(functionalRepair ? "quality" : "visual", Boolean(functionalRepair)),
      status: "running", phase: "preparing", startedAt, updatedAt: startedAt
    };
    const improvementRun = this.ports.createImprovementRun({
      projectId,
      baseVersion: input.version,
      trigger: functionalRepair ? "quality" : "visual",
      findingIds: ids,
      allowedFiles,
      acceptanceChecks: job.acceptanceChecks || [],
      jobId: job.id,
      timeoutMs: options?.timeoutMs
    });
    job.improvementRunId = improvementRun.id;
    this.ports.acquirePrototypeOperation(projectId, operationId);
    let registered = false;
    this.state.prototypeRepairJobs[projectId] = [job, ...(this.state.prototypeRepairJobs[projectId] || [])].slice(0, 20);
    this.prototypeRepairs.add(projectId);
    registered = true;
    const run = new RunLifecycle({ id: job.id, projectId, kind: "repair" }, {
      isOwner: () => this.ports.isCurrentRuntime() && this.state.prototypeRepairJobs[projectId]?.includes(job) === true,
      ownerError: () => new ProjectServiceError("AGENT_OWNER_CHANGED", "执行状态已由新 Bridge 接替"),
      cancelledError: () => new ProjectServiceError("IMPROVEMENT_CANCELLED", "本轮改进已停止"),
      timeoutMs: improvementRun.timeoutMs,
      timeoutError: () => new ProjectServiceError("IMPROVEMENT_TIMEOUT", "本轮改进超过时间预算，基线保留，迟到结果不再保存")
    });
    const controller = run.controller;
    this.activeRuns.set(projectId, run);
    try {
      this.ports.persist(projectId);
      let lastProgressPersistedAt = Date.now();
      const generated = await run.execute(() => generate(structuredClone(project), this.ports.settingsForProject(project), structuredClone(existing), boundedRequest, (progress: PrototypeRepairProgress) => {
        if (!run.observe(() => {}) || job.status !== "running") return;
        const phaseChanged = job.phase !== progress.phase;
        Object.assign(job, progress, { updatedAt: new Date().toISOString() });
        // Polling reads the latest in-memory activity; coalesce expensive state writes.
        if (!progress.activity || phaseChanged || Date.now() - lastProgressPersistedAt >= 10_000) {
          lastProgressPersistedAt = Date.now();
          this.ports.persist(projectId);
        }
      }, structuredClone(selected), controller.signal));
      run.assertCurrent();
      job.phase = "saving"; job.updatedAt = new Date().toISOString(); this.ports.persist(projectId);
      if (JSON.stringify({ project: this.ports.get(projectId), deliverables: this.ports.getDeliverables(projectId) }) !== snapshot) throw new ProjectServiceError("PROTOTYPE_REPAIR_STALE", "修复期间项目已更新，结果未覆盖当前版本，请重新发起");
      const artifact = generated.artifact;
      const pendingReview = artifact?.visualReviewPending && !artifact.visualReview;
      if (!artifact?.files.length || (!pendingReview && (!artifact.visualReview || artifact.visualReview.overall === "failed" || Object.values(artifact.visualReview.checks).some(check => check.status === "failed")))) throw new ProjectServiceError("PROTOTYPE_REPAIR_UNVERIFIED", "修复结果缺少有效文件或评审状态");
      const nextIds = new Set(artifact.interactions?.map(item => item.id));
      const missingInteractions = (current.artifact.interactions || []).filter(item => !nextIds.has(item.id));
      if (missingInteractions.length) throw new ProjectServiceError("PROTOTYPE_REPAIR_CONTRACT_LOST", `修复丢失原交互：${missingInteractions.map(item => item.id).join("、")}；原版本已保留`);
      assertFunctionalRepairScope(current.artifact, artifact, functionalRepair || { request, filePaths: allowedFiles, interactionIds: repairScope.interactions.map(item => item.id) });
      assertRequestedRepairInteractions(artifact, functionalRepair);
      if (functionalRepair) {
        artifact.visualReview = undefined;
        artifact.visualReviewPending = { requestedAt: new Date().toISOString(), reason: "功能修复后待独立视觉复评" };
      }
      const changedFiles = changedPrototypeFiles(current.artifact, artifact);
      const contractChanged = !isDeepStrictEqual(current.artifact.interactions, artifact.interactions);
      if (!changedFiles.length && !contractChanged) throw new ProjectServiceError("PROTOTYPE_REPAIR_UNCHANGED", "修复未产生文件或验收契约变化，原版本已保留");
      const recordedChangedFiles = contractChanged ? [...changedFiles, PROTOTYPE_INTERACTION_CONTRACT_PATH] : changedFiles;
      assertAllowedPrototypeFiles(recordedChangedFiles, allowedFiles);
      const wiring = existingProjectWiringComparison(project, current.artifact, artifact);
      if (wiring?.dropped.length) throw new ProjectServiceError("PROTOTYPE_REPAIR_WIRING_LOST", `已有项目改造丢失页面接线：${wiring.dropped.slice(0, 12).join("、")}；原版本已保留`);
      const now = new Date().toISOString();
      const validationImpact = buildPrototypeRepairValidationImpact(current.artifact, artifact, changedFiles, selected);
      const previousValidation = current.prototypeValidation;
      const preserved = new Set(validationImpact.preservedInteractionIds);
      const inheritedEvidence = (previousValidation?.evidence || []).filter((result) => preserved.has(result.interactionId));
      const inheritedChecks = (previousValidation?.checks?.viewports || []).map((viewport) => ({ ...viewport, interactionIds: viewport.interactionIds?.filter((id) => preserved.has(id)) })).filter((viewport) => viewport.interactionIds?.length);
      const canInherit = previousValidation?.version === input.version && previousValidation.passed && validationImpact.preservedInteractionIds.length > 0 && inheritedEvidence.length > 0 && Boolean(previousValidation.checks?.viewports.length) && previousValidation.checks!.viewports.every((viewport) => Boolean(viewport.interactionIds?.length));
      const inheritedValidation = canInherit ? {
        version: input.version + 1,
        passed: false,
        checkedAt: now,
        results: previousValidation.results.filter((result) => preserved.has(result.interactionId)),
        evidence: inheritedEvidence,
        checks: { viewports: inheritedChecks },
        coverage: buildPrototypeValidationCoverage(artifact, inheritedEvidence, { viewports: inheritedChecks }),
        pendingInteractionIds: validationImpact.affectedInteractionIds,
        inheritedFromVersion: input.version
      } : undefined;
      const updated: Deliverable = { ...current, artifact: { ...artifact, repair: { baseVersion: input.version, reviewCheckedAt: review?.checkedAt || startedAt, findings: structuredClone(selected), changedFiles: recordedChangedFiles, validationImpact, ...(wiring ? { wiring } : {}) } }, source: generated.source, version: input.version + 1, status: "review", prototypeValidation: inheritedValidation, reviewReason: undefined, updatedAt: now };
      const next = existing.map(item => item.id === "prototype" ? updated : item);
      const revision: ProjectRevision = { id: `revision_${Date.now()}_visual`, projectId, request: boundedRequest, affectedDeliverables: ["prototype"], createdAt: now };
      revision.impact = this.ports.markRevisionImpact(projectId, revision, existing, next);
      const history = this.state.deliverableHistory[projectId] ||= {};
      history.prototype = [structuredClone(current), ...(history.prototype || [])].slice(0, 20);
      this.state.deliverables[projectId] = next;
      this.state.revisions[projectId] = [revision, ...(this.state.revisions[projectId] || [])];
      if (this.state.reviews[projectId]) this.state.reviews[projectId] = { ...this.state.reviews[projectId], checks: {}, status: "pending", updatedAt: now };
      project.updatedAt = now;
      job.status = "completed"; job.resultVersion = updated.version;
      job.finishedAt = job.updatedAt = now;
      this.ports.updateImprovementRun(projectId, job.improvementRunId, { status: "awaiting-validation", candidateVersion: updated.version, evidence: { before: [`prototype:v${input.version}`], after: [`prototype:v${updated.version}`, ...recordedChangedFiles], regressions: [] } });
      this.ports.refreshPrototypeImprovement(projectId, updated);
      this.ports.persist(projectId);
      return updated;
    } catch (error) {
      this.failPrototypeJob(job, error);
      throw error;
    } finally { run.finish(job.status === "completed" ? "completed" : "failed"); run.dispose(); this.activeRuns.delete(projectId); if (registered) this.prototypeRepairs.delete(projectId); this.ports.releasePrototypeOperation(projectId, operationId); }
  }
}
