import { isDeepStrictEqual } from "node:util";
import { frozenAcceptancePlanIssues } from "../domain/project/acceptance-plan";
import { parseTaskVerificationRequirements } from "../domain/project/acceptanceCriteria";
import { deliveryProfileSchema, headlessEvidenceMatrix, projectDeliveryProfile, projectHasUi, projectWantsProposal, type ProposalHandoff } from "../domain/project/delivery-profile";
import { buildPrototypeValidationCoverage } from "../domain/project/prototypeCoverage";
import { prototypeApprovalReadiness } from "../domain/project/prototypeReviewPolicy";
import { PROJECT_REVIEW_ITEMS, type Deliverable, type DeliverableComment, type DeliverableVersionComparison, type ProjectImpactObject, type ProjectReview, type ProjectRevision, type ProjectRevisionCascadeAdvisory, type ProjectRevisionImpact, type ProjectRevisionScope, type ProjectRevisionTarget, type PrototypeInteractionResult, type StaleMarker } from "../domain/project/types";
import { prototypeInteractionIds } from "../server/prototypeRuntime";
import { type PersistedState } from "../server/stateStore";
import { isMarkdownDocumentId } from "../domain/project/proposal-markdown";
import { proposalFileMetadata } from "../server/proposal-markdown-store";
import { generateProjectDeliverables, reviseProjectDocumentOnly, revisePrototypeDeliverableOnly } from "./generationProvider";
import type { ProjectImprovementService } from './project-improvement-service';
import type { ProjectRuntimeService } from './project-runtime-service';
import type { ProjectOperations } from './project-service-ports';
import type { ProjectResourceService } from './project-resource-service';
import { createHandoffHtml, createHandoffMarkdown, createTextDiff, formatDeliverable, ProjectServiceError, safeExportFileName } from "./projectServiceHelpers";
import { normalizeGeneratedAcceptanceEvidenceMatrix } from './provider-protocol';

function joinChineseItems(items: string[]) {
  if (items.length <= 1) return items[0] || "";
  if (items.length === 2) return `${items[0]}和${items[1]}`;
  return `${items.slice(0, -1).join("、")}和${items[items.length - 1]}`;
}

export function analyzeRevisionCascadeAdvisory(
  request: string,
  targetDeliverableId: Deliverable["id"],
  deliverables: Deliverable[],
  proposalOnly: boolean
): ProjectRevisionCascadeAdvisory | undefined {
  const existingIds = new Set(deliverables.map((item) => item.id));
  const candidateIds = new Set<Deliverable["id"]>();
  const text = request.trim();
  const touchesRulesOrWorkflow = /必须|规则|条件|限制|权限|角色|登录|注册|认证|付款|支付|下单|结算|退款|审批|审核|流程|状态流转|通知|导出|导入|校验|计费|收费|套餐|配额|表单提交|\b(rule|policy|payment|checkout|auth|role|permission|workflow|approval)\b/i.test(text);
  const touchesApiOrData = /接口|字段|数据表|数据库|存储|持久化|同步|第三方|回调|\b(api|schema|database|endpoint|storage|persist|webhook)\b/i.test(text);
  const touchesPlanOrScope = /阶段|里程碑|排期|新增页面|新模块|重构|\b(milestone|phase|schedule|scope)\b/i.test(text);

  if (touchesRulesOrWorkflow) {
    candidateIds.add("prd");
    candidateIds.add("task");
  }
  if (touchesApiOrData) {
    candidateIds.add("technical");
    candidateIds.add("task");
  }
  if (touchesPlanOrScope) {
    candidateIds.add("plan");
    candidateIds.add("task");
  }

  if (targetDeliverableId === "prd" && (touchesRulesOrWorkflow || touchesPlanOrScope || /延期|推迟|二期|下期/.test(text))) candidateIds.add("prototype");
  candidateIds.delete(targetDeliverableId);
  const order: Deliverable["id"][] = ["prd", "technical", "plan", "task", "prototype"];
  const affectedDeliverables = order.filter((id) => candidateIds.has(id) && existingIds.has(id));
  if (!affectedDeliverables.length) return undefined;

  const labelFor = (id: Deliverable["id"]) => id === "prd"
    ? (proposalOnly ? "项目方案" : "需求说明")
    : id === "technical"
      ? "技术方案"
      : id === "plan"
        ? "开发计划"
        : id === "task"
          ? "开发任务"
          : "原型";
  const labels = affectedDeliverables.map(labelFor);
  return {
    summary: `这项修改也涉及${joinChineseItems(labels)}`,
    affectedDeliverables,
    reason: `当前仅基于选定版本更新了${labelFor(targetDeliverableId)}，${joinChineseItems(labels)}仍保留原版本；如需联动更新，请点击「同步更新」。`
  };
}
export type ProjectDeliverableServiceState = Pick<PersistedState, "deliverables" | "deliverableHistory" | "improvementRuns" | "deliverableComments" | "agents" | "reviews" | "revisions">;
export type ProjectDeliverableServicePorts = Pick<ProjectOperations, "get" | "persist" | "getDeliverables"> & Pick<ProjectImprovementService, "refreshPrototypeImprovement" | "updateImprovementRun"> & Pick<ProjectRuntimeService, "settingsForProject"> & Pick<ProjectResourceService, "resolvePrototypeGenerationContext">;

// Legacy documents without a stored version are displayed and downloaded as v1.
function nextDocumentVersion(previous?: Deliverable) {
  return previous ? (previous.version ?? 1) + 1 : 1;
}

export class ProjectDeliverableService {
  private readonly revisingProjects = new Set<string>();
  constructor(private readonly state: ProjectDeliverableServiceState, private readonly ports: ProjectDeliverableServicePorts) {}

  updateDeliverable(projectId: string, deliverableId: Deliverable["id"], input: { title: string; lines: string[] }) {
    const project = this.ports.get(projectId);
    const current = this.state.deliverables[projectId]?.find((item) => item.id === deliverableId);
    if (!project || !current) return undefined;
    const history = this.state.deliverableHistory[projectId] ||= {};
    history[deliverableId] = [structuredClone(current), ...(history[deliverableId] || [])].slice(0, 20);
    const normalizedLines = isMarkdownDocumentId(deliverableId)
      ? [...input.lines]
      : input.lines.map((line) => line.trim()).filter(Boolean);
    const taskReset = deliverableId === "task" ? (() => {
      const acceptanceEvidenceMatrix = projectHasUi(project) ? normalizeGeneratedAcceptanceEvidenceMatrix(normalizedLines, current.acceptanceEvidenceMatrix) : headlessEvidenceMatrix(project, normalizedLines, current.acceptanceEvidenceMatrix);
      return { linkedTaskIds: [], executionStatus: "idle" as const, implementationTarget: undefined, acceptanceEvidenceMatrix, verificationRequirements: parseTaskVerificationRequirements(normalizedLines, acceptanceEvidenceMatrix, projectDeliveryProfile(project).capabilities) };
    })() : {};
    const prototypeReset = deliverableId === "prototype" ? { prototypeValidation: undefined } : {};
    const updated = { ...current, ...taskReset, ...prototypeReset, restoredFromVersion: undefined, title: input.title.trim(), lines: normalizedLines, version: (current.version || 1) + 1, status: "review" as const, reviewReason: undefined, updatedAt: new Date().toISOString() };
    this.state.deliverables[projectId] = this.state.deliverables[projectId].map((item) => item.id === deliverableId ? updated : item);
    project.updatedAt = updated.updatedAt;
    this.ports.persist(projectId);
    return updated;
  }

  assertTaskAcceptancePlan(projectId: string, deliverable: Deliverable) {
    const project = this.ports.get(projectId);
    if (!project) return;
    const brief = this.state.deliverables[projectId]?.find(item => item.id === "prototype")?.artifact?.brief;
    const plan = deliverable.acceptancePlan;
    if (!plan) {
      if (brief?.acceptancePlan) throw new ProjectServiceError("ACCEPTANCE_PLAN_INVALID", "当前任务包缺少冻结原型的验收归属，请重建任务包");
      return; // Historical task packages retain their original semantics.
    }
    const issues = frozenAcceptancePlanIssues(project, plan, deliverable.lines);
    if (brief?.version === 2) {
      if (!isDeepStrictEqual(brief.interactionRequirements, plan.prototypeRequirements) || !isDeepStrictEqual(brief.journeyRequirementIds || [], plan.journeyRequirementIds)) issues.push("任务包与冻结原型的交互要求或主流程不一致");
      if (brief.acceptancePlan) {
        if (!isDeepStrictEqual(brief.acceptancePlan.sources, plan.sources)) issues.push("任务包源需求与冻结原型不同，请重新规划原型");
        if (brief.acceptancePlan.journeyExclusionReason !== plan.journeyExclusionReason) issues.push("任务包改变了冻结原型的主流程适用边界");
        const ownership = (value: typeof plan) => value.assignments.map(item => ({ sourceId: item.sourceId, ids: item.prototypeRequirementIds, reason: item.prototypeExclusionReason })).sort((a, b) => a.sourceId.localeCompare(b.sourceId));
        if (!isDeepStrictEqual(ownership(brief.acceptancePlan), ownership(plan))) issues.push("任务包改变了冻结原型的需求归属");
      }
    }
    if (issues.length) throw new ProjectServiceError("ACCEPTANCE_PLAN_INVALID", issues.slice(0, 5).join("；"));
  }

  approveDeliverable(projectId: string, deliverableId: Deliverable["id"], expectedVersion?: number) {
    const current = this.state.deliverables[projectId]?.find((item) => item.id === deliverableId);
    if (!current) return undefined;
    if (expectedVersion !== undefined && expectedVersion !== (current.version || 1)) throw new ProjectServiceError("DELIVERABLE_VERSION_CHANGED", "交付物版本已变化，请查看当前版本后重新批准");
    if (deliverableId === "task") this.assertTaskAcceptancePlan(projectId, current);
    if (deliverableId === "prototype") {
      const readiness = prototypeApprovalReadiness(current);
      if (readiness.status !== "ready") throw new ProjectServiceError(readiness.code, readiness.reason);
      const run = this.ports.refreshPrototypeImprovement(projectId, current);
      if (run && run.status !== "validated" && run.status !== "promoted") throw new ProjectServiceError("IMPROVEMENT_NOT_VALIDATED", "候选版本仍有未完成的验证或修复问题，请完成本轮检查后批准");
      if (run?.status === "validated") {
        const promotedAt = new Date().toISOString();
        this.ports.updateImprovementRun(projectId, run.id, {
          status: "promoted",
          finishedAt: promotedAt,
          evidence: {
            ...run.evidence,
            after: [...(run.evidence.after || []), `promoted:v${current.version || 1}:${promotedAt}`]
          }
        });
      }
    }
    current.status = "approved";
    current.reviewReason = undefined;
    current.updatedAt = new Date().toISOString();
    this.ports.persist(projectId);
    return current;
  }

  recordPrototypeValidation(projectId: string, version: number, results: PrototypeInteractionResult[], checks?: import("../domain/project/types").PrototypeValidationChecks, evidence: PrototypeInteractionResult[] = []) {
    const current = this.state.deliverables[projectId]?.find((item) => item.id === "prototype");
    const interactions = current?.artifact?.interactions;
    if (!current || current.artifact?.contractVersion !== 1 || !interactions) return undefined;
    if ((current.version || 1) !== version) throw new ProjectServiceError("PROTOTYPE_VERSION_CHANGED", "原型版本已变化，请重新运行交互验收");
    const expectedIds = prototypeInteractionIds(interactions);
    const resultIds = [...new Set(results.map((result) => result.interactionId))].sort();
    if (resultIds.length !== results.length) throw new ProjectServiceError("PROTOTYPE_VALIDATION_INCOMPLETE", "交互验收结果包含重复 interaction ID");
    const pendingIds = current.prototypeValidation?.version === version ? [...new Set(current.prototypeValidation.pendingInteractionIds || [])].sort() : [];
    const submittedAll = JSON.stringify(expectedIds) === JSON.stringify(resultIds);
    if (!submittedAll && (!pendingIds.length || JSON.stringify(pendingIds) !== JSON.stringify(resultIds))) throw new ProjectServiceError("PROTOTYPE_VALIDATION_INCOMPLETE", pendingIds.length ? "交互验收结果与当前原型待验证范围不一致" : "交互验收结果与当前原型契约不一致");
    const submitted = new Set(resultIds);
    const previousResults = submittedAll ? [] : (current.prototypeValidation?.results || []).filter((result) => !submitted.has(result.interactionId));
    const previousEvidence = submittedAll ? [] : (current.prototypeValidation?.evidence || []).filter((result) => !submitted.has(result.interactionId));
    const mergedResults = [...previousResults, ...results];
    const mergedEvidence = [...previousEvidence, ...evidence];
    const previousChecks = submittedAll ? [] : current.prototypeValidation?.checks?.viewports || [];
    const mergedChecks = checks ? { viewports: [...previousChecks, ...checks.viewports] } : previousChecks.length ? { viewports: previousChecks } : undefined;
    const layoutPassed = !mergedChecks?.viewports.some((viewport) => viewport.overflow || viewport.brokenImages > 0 || viewport.aboveFold && !viewport.aboveFold.passed);
    const coverage = buildPrototypeValidationCoverage(current.artifact, mergedEvidence, mergedChecks);
    const passed = mergedResults.length === interactions.length && mergedResults.every((result) => result.status === "passed") && layoutPassed && (coverage?.passed ?? true);
    current.prototypeValidation = { evidenceScope: "prototype", version, passed, checkedAt: new Date().toISOString(), results: structuredClone(mergedResults), ...(mergedEvidence.length ? { evidence: structuredClone(mergedEvidence) } : {}), ...(mergedChecks ? { checks: structuredClone(mergedChecks) } : {}), ...(coverage ? { coverage } : {}) };
    if (!passed && current.status === "approved") current.status = "review";
    current.updatedAt = new Date().toISOString();
    this.ports.refreshPrototypeImprovement(projectId, current);
    this.ports.persist(projectId);
    return current;
  }

  deliverableVersions(projectId: string, deliverableId: Deliverable["id"]) {
    const current = this.state.deliverables[projectId]?.find((item) => item.id === deliverableId);
    if (!current) return undefined;
    return [...(this.state.deliverableHistory[projectId]?.[deliverableId] || []), current].sort((left, right) => (right.version || 1) - (left.version || 1));
  }

  compareDeliverableVersions(projectId: string, deliverableId: Deliverable["id"], fromVersion: number, toVersion: number): DeliverableVersionComparison | undefined {
    const versions = this.deliverableVersions(projectId, deliverableId);
    const from = versions?.find((item) => (item.version || 1) === fromVersion);
    const to = versions?.find((item) => (item.version || 1) === toVersion);
    if (!from || !to) return undefined;
    const comparison = createTextDiff(formatDeliverable(from), formatDeliverable(to));
    return { fromVersion, toVersion, summary: comparison.summary, diff: comparison.diff };
  }

  restoreDeliverableVersion(projectId: string, deliverableId: Deliverable["id"], version: number, expectedCurrentVersion?: number) {
    const project = this.ports.get(projectId);
    const current = this.state.deliverables[projectId]?.find((item) => item.id === deliverableId);
    const source = this.deliverableVersions(projectId, deliverableId)?.find((item) => (item.version || 1) === version);
    if (!project || !current || !source || source === current) return undefined;
    if (expectedCurrentVersion !== undefined && expectedCurrentVersion !== (current.version || 1)) {
      throw new ProjectServiceError("DELIVERABLE_VERSION_CHANGED", "当前版本已变化，请刷新后重新选择要恢复的版本。");
    }
    const history = this.state.deliverableHistory[projectId] ||= {};
    history[deliverableId] = [structuredClone(current), ...(history[deliverableId] || [])].slice(0, 20);
    const taskReset = deliverableId === "task" ? { linkedTaskIds: [], executionStatus: "idle" as const, implementationTarget: undefined } : {};
    const prototypeReset = deliverableId === "prototype" ? { prototypeValidation: undefined } : {};
    const restored: Deliverable = { ...structuredClone(source), ...taskReset, ...prototypeReset,
      ...(["prd", "technical", "plan"].includes(deliverableId) ? { restoredFromVersion: version } : {}), version: (current.version || 1) + 1, status: "review", reviewReason: undefined, updatedAt: new Date().toISOString() };
    this.state.deliverables[projectId] = this.state.deliverables[projectId].map((item) => item.id === deliverableId ? restored : item);
    if (deliverableId === "prototype") {
      const candidateRun = this.state.improvementRuns[projectId]?.find(
        (item) => item.candidateVersion === (current.version || 1) && (item.status === "awaiting-validation" || item.status === "validated")
      );
      if (candidateRun) {
        this.ports.updateImprovementRun(projectId, candidateRun.id, {
          status: "failed",
          finishedAt: restored.updatedAt,
          error: { code: "IMPROVEMENT_ROLLED_BACK", message: `候选版本 v${current.version || 1} 已回滚至历史版本 v${version}（新版本 v${restored.version}）` },
          evidence: {
            ...candidateRun.evidence,
            regressions: [...(candidateRun.evidence.regressions || []), `rolled-back:v${current.version || 1}->v${version}`]
          }
        });
      }
    }
    project.updatedAt = restored.updatedAt;
    this.ports.persist(projectId);
    return { deliverable: restored, versions: this.deliverableVersions(projectId, deliverableId)! };
  }

  requestDeliverableChanges(projectId: string, deliverableId: Deliverable["id"], reason: string) {
    const current = this.state.deliverables[projectId]?.find((item) => item.id === deliverableId);
    if (!current) return undefined;
    current.status = "changes-requested";
    current.reviewReason = reason.trim();
    current.updatedAt = new Date().toISOString();
    this.ports.persist(projectId);
    return current;
  }

  deliverableComments(projectId: string, deliverableId: Deliverable["id"]): DeliverableComment[] | undefined {
    if (!this.state.deliverables[projectId]?.some((item) => item.id === deliverableId)) return undefined;
    return this.state.deliverableComments[projectId]?.[deliverableId] || [];
  }

  addDeliverableComment(projectId: string, deliverableId: Deliverable["id"], body: string) {
    const current = this.state.deliverables[projectId]?.find((item) => item.id === deliverableId);
    if (!current) return undefined;
    const comments = this.state.deliverableComments[projectId] ||= {};
    const comment: DeliverableComment = { id: `comment_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, deliverableId, version: current.version || 1, body: body.trim(), createdAt: new Date().toISOString() };
    comments[deliverableId] = [...(comments[deliverableId] || []), comment];
    this.ports.persist(projectId);
    return comment;
  }

  exportProject(projectId: string, format: "markdown" | "html" | "json") {
    const project = this.ports.get(projectId);
    const deliverables = this.ports.getDeliverables(projectId);
    if (!project || !deliverables) return undefined;
    const agent = this.state.agents[projectId];
    const revisions = this.revisions(projectId);
    const review = this.review(projectId);
    const data = { project, deliverables, revisions, review, agent };
    const baseName = safeExportFileName(project.name);
    if (format === "json") return { content: `${JSON.stringify(data, null, 2)}\n`, mimeType: "application/json; charset=utf-8", fileName: `${baseName}-handoff.json` };
    const markdown = createHandoffMarkdown(project, deliverables, revisions, review, agent);
    if (format === "markdown") return { content: markdown, mimeType: "text/markdown; charset=utf-8", fileName: `${baseName}-handoff.md` };
    return { content: createHandoffHtml(project.name, markdown), mimeType: "text/html; charset=utf-8", fileName: `${baseName}-handoff.html` };
  }

  review(projectId: string): ProjectReview | undefined {
    if (!this.ports.get(projectId)) return undefined;
    const saved = this.state.reviews[projectId];
    if (!saved) return { projectId, checks: {}, status: "pending", updatedAt: new Date().toISOString() };
    return { ...saved, status: PROJECT_REVIEW_ITEMS.every((item) => saved.checks[item]) ? "approved" : "pending" };
  }

  updateReview(projectId: string, checks: Record<string, boolean>) {
    if (!this.ports.get(projectId)) return undefined;
    const status = PROJECT_REVIEW_ITEMS.every((item) => checks[item]) ? "approved" as const : "pending" as const;
    const review = { projectId, checks, status, updatedAt: new Date().toISOString() };
    this.state.reviews[projectId] = review;
    this.ports.persist(projectId);
    return review;
  }

  async revise(
    projectId: string,
    request: string,
    expandPlan = false,
    target?: ProjectRevisionTarget,
    scope?: ProjectRevisionScope,
    cascadeFromRevisionId?: string,
    userMessage?: string,
    handoff?: ProposalHandoff, signal?: AbortSignal
  ) {
    const project = this.ports.get(projectId);
    const deliverables = this.ports.getDeliverables(projectId);
    if (!project || !deliverables) return undefined;
    const profile = projectDeliveryProfile(project);
    const followApprovedPrototype = Boolean(profile.handoffProposalVersion && profile.outcome === "prototype" && handoff?.nextOutcome === "delivery");
    if (followApprovedPrototype && handoff) {
      const prototype = deliverables.find(item => item.id === "prototype");
      if (!prototype || handoff.prototypeVersion !== (prototype.version ?? 1)) throw new ProjectServiceError("REVISION_STALE", "请从最新原型版本生成任务。");
      if (prototype.status !== "approved" || prototypeApprovalReadiness(prototype).status !== "ready") throw new ProjectServiceError("PROTOTYPE_APPROVAL_REQUIRED", "请先验收并批准当前原型。");
      if (!handoff.capabilities.includes("ui") || handoff.starterId) throw new ProjectServiceError("PLAN_EXPANSION_INVALID", "请沿用当前已批准的界面原型。");
    } else if (handoff?.prototypeVersion !== undefined) {
      throw new ProjectServiceError("PLAN_EXPANSION_INVALID", "当前项目阶段已变化，请刷新后重试。");
    }
    if (expandPlan && !followApprovedPrototype && !projectWantsProposal(project)) throw new ProjectServiceError("PLAN_EXPANSION_INVALID", "当前项目不处于主方案阶段");
    if (handoff) {
      if (!expandPlan || project.analysis.source.providerId !== "user-input" || target || scope === "target-only" || cascadeFromRevisionId) {
        throw new ProjectServiceError("PLAN_EXPANSION_INVALID", "请从当前首版方案选择下一步。");
      }
      const proposal = deliverables.find(item => item.id === "prd");
      if (!proposal || handoff.proposalVersion !== (proposal.version ?? 1)) throw new ProjectServiceError("REVISION_STALE", "方案版本已变化，请查看最新版本后重试。");
    }
    if (this.revisingProjects.has(projectId)) throw new ProjectServiceError("REVISION_RUNNING", "当前项目已有修改请求正在处理，请等待当前请求结束");
    let resolvedTarget: ProjectRevisionTarget | undefined;
    let targetTitle: string | undefined;
    let matchedTarget: Deliverable | undefined;
    let planningBaseDeliverables = structuredClone(deliverables);
    if (target) {
      const targetVersions = this.deliverableVersions(projectId, target.deliverableId);
      const currentTarget = deliverables.find((item) => item.id === target.deliverableId);
      if (!targetVersions || !currentTarget) throw new ProjectServiceError("DELIVERABLE_NOT_FOUND", "指定的修改交付物不存在");
      const requestedVersion = target.version ?? (currentTarget.version || 1);
      matchedTarget = targetVersions.find((item) => (item.version || 1) === requestedVersion);
      if (!matchedTarget) throw new ProjectServiceError("DELIVERABLE_VERSION_NOT_FOUND", `指定的交付物版本 v${requestedVersion} 不存在`);
      resolvedTarget = { deliverableId: target.deliverableId, version: requestedVersion };
      targetTitle = matchedTarget.title;
      planningBaseDeliverables = deliverables.map((item) => item.id === target.deliverableId ? structuredClone(matchedTarget!) : structuredClone(item));
    }
    const effectiveScope: ProjectRevisionScope = expandPlan ? "cascade" : scope ?? (resolvedTarget ? "target-only" : "cascade");
    const targetOnly = effectiveScope === "target-only" && Boolean(resolvedTarget);
    this.revisingProjects.add(projectId);
    const affected = targetOnly && resolvedTarget ? [resolvedTarget.deliverableId] : deliverables.map((item) => item.id);
    const revision: ProjectRevision = {
      id: `revision_${Date.now()}`,
      projectId,
      request,
      ...(userMessage && userMessage !== request ? { userMessage } : {}),
      ...(resolvedTarget ? { target: resolvedTarget } : {}),
      scope: effectiveScope,
      affectedDeliverables: affected,
      createdAt: new Date().toISOString()
    };
    let inheritedGenerationContext = planningBaseDeliverables.find((item) => item.id === "prototype")?.artifact?.generationContext;
    const baseProject = structuredClone(project);
    const baseDeliverables = structuredClone(deliverables);
    const baseSnapshot = JSON.stringify({ project: baseProject, deliverables: baseDeliverables });
    try {
      const generationProject = structuredClone(baseProject);
      if (expandPlan) {
        const profile = deliveryProfileSchema.safeParse({
          ...projectDeliveryProfile(generationProject), planningDepth: "detailed",
          ...(handoff ? { outcome: handoff.nextOutcome, capabilities: handoff.capabilities, handoffProposalVersion: handoff.proposalVersion } : {})
        });
        if (!profile.success) throw new ProjectServiceError("PLAN_EXPANSION_INVALID", "请选择与交付目标对应的技术形态，并核对项目排除范围。");
        generationProject.analysis.deliveryProfile = profile.data;
        if (!followApprovedPrototype && handoff?.capabilities.includes("ui")) {
          inheritedGenerationContext = this.ports.resolvePrototypeGenerationContext({ starterId: handoff.starterId }, generationProject);
          if (!inheritedGenerationContext) throw new ProjectServiceError("PROTOTYPE_RESOURCE_NOT_FOUND", "所选原型样板不存在或与项目模板不匹配。");
        } else if (handoff?.starterId) {
          throw new ProjectServiceError("PLAN_EXPANSION_INVALID", "原型样板需要用户界面交付形态。");
        }
      }
      const settings = this.ports.settingsForProject(project);
      let updated: Deliverable[];
      const history = this.state.deliverableHistory[projectId] ||= {};
      if (targetOnly && resolvedTarget && resolvedTarget.deliverableId === "prototype" && matchedTarget?.artifact) {
        const revisedPrototype = await revisePrototypeDeliverableOnly(generationProject, settings, planningBaseDeliverables, request, resolvedTarget.version, signal);
        signal?.throwIfAborted();
        const currentProject = this.ports.get(projectId);
        const currentDeliverables = this.ports.getDeliverables(projectId);
        if (!currentProject || !currentDeliverables || JSON.stringify({ project: currentProject, deliverables: currentDeliverables }) !== baseSnapshot) {
          throw new ProjectServiceError("REVISION_STALE", "修改期间项目或交付物已变化，结果未覆盖当前版本，请刷新后重新提交");
        }
        const currentPrototype = baseDeliverables.find((old) => old.id === "prototype");
        if (currentPrototype) history.prototype = [structuredClone(currentPrototype), ...(history.prototype || [])].slice(0, 20);
        const nextVersion = nextDocumentVersion(currentPrototype);
        updated = baseDeliverables.map((item) => item.id === "prototype"
          ? { ...revisedPrototype, version: nextVersion, status: "review" as const, reviewReason: undefined, updatedAt: revision.createdAt }
          : item);
        revision.resultVersion = nextVersion;
        revision.cascadeAdvisory = analyzeRevisionCascadeAdvisory(request, "prototype", baseDeliverables, projectWantsProposal(project));
      } else {
        const taskOnly = targetOnly && resolvedTarget?.deliverableId === "task";
        const singleDocument = targetOnly && resolvedTarget && isMarkdownDocumentId(resolvedTarget.deliverableId) && !projectWantsProposal(project)
          ? planningBaseDeliverables.find(item => item.id === resolvedTarget.deliverableId)
          : undefined;
        const generated = singleDocument
          ? [{
              ...baseDeliverables.find(item => item.id === singleDocument.id)!,
              title: singleDocument.title,
              markdownFile: singleDocument.markdownFile,
              restoredFromVersion: undefined,
              ...await reviseProjectDocumentOnly(generationProject, settings, { base: singleDocument, request, ...(signal ? { signal } : {}) })
            }]
          : await generateProjectDeliverables(generationProject, settings, request, structuredClone(inheritedGenerationContext), planningBaseDeliverables, signal,
              handoff ? { handoffTarget: handoff.nextOutcome === "prototype" ? "prototype" : "task" } : resolvedTarget ? { revisionTarget: { ...resolvedTarget, title: targetTitle }, ...(taskOnly ? { taskOnly: true } : {}) } : undefined);
        signal?.throwIfAborted();
        const currentProject = this.ports.get(projectId);
        const currentDeliverables = this.ports.getDeliverables(projectId);
        if (!currentProject || !currentDeliverables || JSON.stringify({ project: currentProject, deliverables: currentDeliverables }) !== baseSnapshot) {
          throw new ProjectServiceError("REVISION_STALE", "修改期间项目或交付物已变化，结果未覆盖当前版本，请刷新后重新提交");
        }
        if (targetOnly && resolvedTarget) {
          const targetId = resolvedTarget.deliverableId;
          const previousTarget = baseDeliverables.find((old) => old.id === targetId);
          const generatedTarget = generated.find((item) => item.id === targetId);
          if (!generatedTarget) throw new ProjectServiceError("DELIVERABLE_NOT_FOUND", "修改后未生成目标交付物");
          if (previousTarget) history[targetId] = [structuredClone(previousTarget), ...(history[targetId] || [])].slice(0, 20);
          const nextVersion = nextDocumentVersion(previousTarget);
          updated = baseDeliverables.map((item) => item.id === targetId
            ? { ...generatedTarget, version: nextVersion, status: "review" as const, reviewReason: undefined, updatedAt: revision.createdAt }
            : item);
          revision.resultVersion = nextVersion;
          revision.cascadeAdvisory = analyzeRevisionCascadeAdvisory(request, targetId, baseDeliverables, projectWantsProposal(project));
        } else if (handoff) {
          const id = handoff.nextOutcome === "prototype" ? "prototype" : "task";
          const item = generated.find(item => item.id === id);
          if (!item || !item.lines.length || (id === "prototype" && !item.artifact?.entryPath)) throw new ProjectServiceError("DELIVERABLE_NOT_FOUND", "推进未返回所选成果，已保留当前方案");
          const previous = baseDeliverables.find(old => old.id === id);
          if (previous) history[id] = [structuredClone(previous), ...(history[id] || [])].slice(0, 20);
          const result = { ...item, version: nextDocumentVersion(previous), status: "review" as const, updatedAt: revision.createdAt };
          updated = baseDeliverables.map(old => old.id === id ? result : old);
          if (!previous) updated.push(result);
          for (const prd of [...updated, ...(history.prd || [])]) if (prd.id === "prd") prd.markdownFile ??= proposalFileMetadata(prd);
          revision.affectedDeliverables = [id];
          revision.resultVersion = result.version;
        } else {
          baseDeliverables.forEach((item) => { history[item.id] = [structuredClone(item), ...(history[item.id] || [])].slice(0, 20); });
          // The profile is about to become detailed. Preserve the format of the
          // previous proposal versions, including ones saved by an older Bridge.
          if (expandPlan) for (const prior of history.prd || []) prior.markdownFile ??= proposalFileMetadata(prior);
          updated = generated.map((item) => ({ ...item, version: nextDocumentVersion(baseDeliverables.find(old => old.id === item.id)), status: "review" as const, reviewReason: undefined, updatedAt: revision.createdAt }));
          if (expandPlan) revision.affectedDeliverables = updated.map(item => item.id);
          if (resolvedTarget) revision.resultVersion = updated.find((item) => item.id === resolvedTarget!.deliverableId)?.version;
        }
      }
      revision.impact = this.markRevisionImpact(projectId, revision, baseDeliverables, updated);
      this.state.deliverables[projectId] = updated;
      if (cascadeFromRevisionId) {
        const sourceRevision = (this.state.revisions[projectId] || []).find((item) => item.id === cascadeFromRevisionId);
        if (sourceRevision?.cascadeAdvisory) sourceRevision.cascadeAdvisory.syncedRevisionId = revision.id;
      }
      this.state.revisions[projectId] = [revision, ...(this.state.revisions[projectId] || [])];
      if (this.state.reviews[projectId]) this.state.reviews[projectId] = { ...this.state.reviews[projectId], checks: {}, status: "pending", updatedAt: revision.createdAt };
      const latestProject = this.ports.get(projectId);
      if (latestProject) {
        latestProject.updatedAt = revision.createdAt;
        if (expandPlan) latestProject.analysis.deliveryProfile = generationProject.analysis.deliveryProfile;
      }
      this.ports.persist(projectId);
      return { revision, deliverables: updated, ...(handoff ? { project: latestProject } : {}) };
    } finally {
      this.revisingProjects.delete(projectId);
    }
  }

  revisions(projectId: string) { return this.state.revisions[projectId] || []; }

  markRevisionImpact(projectId: string, revision: ProjectRevision, previousDeliverables: Deliverable[], updatedDeliverables: Deliverable[]): ProjectRevisionImpact {
    const staleObjects: ProjectImpactObject[] = [];
    const reason = `需求变更「${revision.request}」使旧实施上下文过期`;
    const marker: StaleMarker = { staleAt: revision.createdAt, reason, revisionId: revision.id };
    const affectedSet = new Set(revision.affectedDeliverables);
    previousDeliverables.filter((deliverable) => affectedSet.has(deliverable.id)).forEach((deliverable) => staleObjects.push({ kind: "deliverable", id: `${deliverable.id}:v${deliverable.version || 1}`, label: `${deliverable.title} v${deliverable.version || 1}`, staleAt: revision.createdAt, reason }));
    const agent = this.state.agents[projectId];
    const currentVersions = new Map(updatedDeliverables.map((deliverable) => [deliverable.id, deliverable.version || 1]));
    const currentPrototypeVersion = currentVersions.get("prototype");
    agent?.tasks.forEach((task) => {
      const deliverableVersion = task.sourceDeliverableId ? currentVersions.get(task.sourceDeliverableId) : undefined;
      const contextIsOld = deliverableVersion !== undefined && (task.sourceDeliverableVersion || 1) < deliverableVersion;
      const prototypeIsOld = currentPrototypeVersion !== undefined && (task.sourcePrototypeVersion || currentPrototypeVersion) < currentPrototypeVersion;
      if (!contextIsOld && !prototypeIsOld) return;
      task.stale = marker;
      task.detail = `${task.detail}；${reason}`;
      staleObjects.push({ kind: "task", id: task.id, label: task.title, staleAt: revision.createdAt, reason });
      task.changes?.forEach((change) => { change.stale = marker; staleObjects.push({ kind: "file", id: `${task.id}:${change.path}`, label: change.path, staleAt: revision.createdAt, reason }); });
      task.validations?.forEach((validation) => { validation.stale = marker; staleObjects.push({ kind: "validation", id: `${task.id}:${validation.kind}`, label: validation.kind, staleAt: revision.createdAt, reason }); });
    });
    if (agent?.runtime?.checks) {
      agent.runtime.staleChecks = marker;
      staleObjects.push({ kind: "runtime", id: projectId, label: "项目运行检查", staleAt: revision.createdAt, reason });
    }
    const staleCount = staleObjects.length;
    return { summary: staleCount > 0 ? `${staleCount} 个旧对象需要重新实施或验证` : "旧实施上下文已归档，当前没有可标记的执行对象", staleObjects };
  }
}
