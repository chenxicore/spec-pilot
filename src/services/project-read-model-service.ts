import { isDeepStrictEqual } from "node:util";
import { acceptanceSourceTraceId, deliveryRequirementSources, frozenAcceptancePlanIssues, taskPlanSourceIds } from "../domain/project/acceptance-plan";
import { acceptanceCriterionId, requiredTaskEvidenceKinds, validationEvidenceKinds } from "../domain/project/acceptanceCriteria";
import { taskBrowserEvidenceCriterionIds } from "../domain/project/task-browser-evidence";
import { projectDeliveryProfile, projectHasUi } from "../domain/project/delivery-profile";
import { prototypeApprovalReadiness, visualReviewHasOnlyAssetFindings } from "../domain/project/prototypeReviewPolicy";
import { analyzeVerificationImpact, type VerificationImpactReport } from "../domain/project/verificationImpact";
import { type Project, type ProjectAcceptanceAudit, type ProjectEvaluation, type ProjectEvaluationStatus, type ProjectReleaseReadiness, type ProjectReleaseReadinessItem, type ProjectTraceability, type ProjectTraceabilityTask, type ProjectTruth, type ProjectTruthSource } from "../domain/project/types";
import { browserAutomationReadiness } from "../server/browserAutomationReadiness";
import { type PersistedState } from "../server/stateStore";
import type { ProjectPrototypeService } from './project-prototype-service';
import type { ProjectRuntimeService } from './project-runtime-service';
import type { ProjectOperations } from './project-service-ports';
import { agentTaskProviderLabel, agentTaskStatusLabel, currentDeliverableTasks, deliverableStatusLabel, evaluationEvidenceStatus, evaluationItem, latestProjectTruthTimestamp, materialPurposeLabel, materialSourceKindLabel, projectRequirementIds, projectTruthState, runtimeCheckEvaluation, runtimeStatusLabel, supplementalProjectRequirementIds, taskAcceptanceCriteriaCoverage, traceabilityTaskVerified, uniqueStrings, validationEvaluation } from "./projectServiceHelpers";

export type ProjectReadModelServiceState = Pick<PersistedState, "agents" | "projects" | "deliverables" | "revisions">;
export type ProjectReadModelServicePorts = Pick<ProjectOperations, "get" | "getDeliverables"> & Pick<ProjectPrototypeService, "prototypeQuality"> & Pick<ProjectRuntimeService, "projectReadiness">;

export class ProjectReadModelService {
  constructor(private readonly state: ProjectReadModelServiceState, private readonly ports: ProjectReadModelServicePorts) {}

  projectTruth(projectId: string) {
    const project = this.ports.get(projectId);
    if (!project) return undefined;
    const truth = this.buildProjectTruth(project);
    project.truth = truth;
    return structuredClone(truth);
  }

  projectTraceability(projectId: string): ProjectTraceability | undefined {
    const project = this.ports.get(projectId);
    if (!project) return undefined;
    const deliverables = this.ports.getDeliverables(projectId) || [];
    const tasks = currentDeliverableTasks(this.state.agents[projectId]?.tasks || [], deliverables);
    // `out:` entries are explicit boundaries, not work to implement or verify.
    // Keep them in the project truth/scope, but exclude them from delivery
    // coverage so a headless project is not blocked for correctly omitting UI,
    // HTTP, or other declared non-goals.
    const explicitPlan = deliverables.find(item => item.id === "task")?.acceptancePlan;
    const requirements = explicitPlan
      ? deliveryRequirementSources(project).filter(source => source.required).map(source => ({ id: acceptanceSourceTraceId(source.id), label: source.label, source: source.origin === "scope" ? "project-scope" as const : "core-loop" as const, tasks: [] as ProjectTraceabilityTask[] }))
      : uniqueStrings(project.scope).map((label, index) => ({ id: `requirement_${index + 1}`, label, source: "project-scope" as const, tasks: [] as ProjectTraceabilityTask[] })).filter((requirement) => !/^\s*out\s*:/i.test(requirement.label));
    const requirementById = new Map(requirements.map((requirement) => [requirement.id, requirement]));
    const unlinkedTasks: ProjectTraceabilityTask[] = [];
    const runtimeEvidence = this.state.agents[projectId]?.runtime?.staleChecks ? [] : (this.state.agents[projectId]?.runtime?.checks?.results || []).filter((result) => result.status === "passed");
    tasks.forEach((task) => {
      const traceTask: ProjectTraceabilityTask = {
        id: task.id,
        title: task.title,
        status: task.status,
        files: uniqueStrings((task.changes || []).map((change) => change.path)),
        validations: (task.validations || []).filter((validation) => !validation.stale).map((validation) => ({ kind: validation.kind, status: validation.status, command: validation.command })),
        acceptanceCriteria: taskAcceptanceCriteriaCoverage(task, runtimeEvidence),
        ...(task.stale ? { stale: structuredClone(task.stale) } : {})
      };
      const taskEvidence = [task.title, ...(task.acceptanceCriteria || []), ...(task.changes || []).map((change) => change.path), ...(task.validations || []).map((validation) => validation.command)].join(" ");
      const inferredRequirementIds = projectRequirementIds(project.scope, task.title, taskEvidence);
      const headlessDeliveryTask = project.analysis.deliveryProfile?.capabilities.includes("library") || project.analysis.deliveryProfile?.capabilities.includes("worker");
      const taskPackage = deliverables.find(item => item.id === "task");
      const fullHeadlessScopeIds = project.scope.flatMap((label, index) => /^\s*in\s*:/i.test(label) ? [`requirement_${index + 1}`] : []);
      const frozenSingleHeadlessScope = headlessDeliveryTask && !task.stale && taskPackage?.lines.length === 1
        && task.sourceDeliverableId === "task" && task.sourceDeliverableVersion === (taskPackage.version || 1)
        && task.title === taskPackage.lines[0] && fullHeadlessScopeIds.length > 0
        && isDeepStrictEqual([...(task.requirementIds || [])].sort(), [...fullHeadlessScopeIds].sort());
      const recordedRequirementIds = explicitPlan
        ? task.acceptancePlan && task.plannedTaskId && task.title === task.acceptancePlan.taskBindings.find(binding => binding.taskId === task.plannedTaskId)?.criterion && frozenAcceptancePlanIssues(project, task.acceptancePlan, taskPackage?.lines).length === 0
          ? taskPlanSourceIds(task.acceptancePlan, task.plannedTaskId).map(acceptanceSourceTraceId) : []
        : frozenSingleHeadlessScope ? fullHeadlessScopeIds
        : task.sourceDeliverableId
        ? uniqueStrings(headlessDeliveryTask
          ? [...inferredRequirementIds, ...supplementalProjectRequirementIds(project.scope, task.title, taskEvidence)]
          : [...projectRequirementIds(project.scope, task.title), ...supplementalProjectRequirementIds(project.scope, task.title)])
        : task.requirementIds === undefined
          ? inferredRequirementIds
          : uniqueStrings([...task.requirementIds, ...supplementalProjectRequirementIds(project.scope, task.title, taskEvidence)]);
      const linkedRequirements = recordedRequirementIds.map((id) => requirementById.get(id)).filter((requirement): requirement is typeof requirements[number] => Boolean(requirement));
      if (linkedRequirements.length === 0) unlinkedTasks.push(traceTask);
      else linkedRequirements.forEach((requirement) => requirement.tasks.push(traceTask));
    });
    const linkedRequirements = requirements.filter((requirement) => requirement.tasks.length > 0).length;
    const verifiedRequirements = requirements.filter((requirement) => requirement.tasks.length > 0 && requirement.tasks.every(traceabilityTaskVerified)).length;
    const allTasks = [...new Map(requirements.flatMap((requirement) => requirement.tasks).concat(unlinkedTasks).map((task) => [task.id, task])).values()];
    const staleObjectCount = tasks.filter((task) => task.stale).length + tasks.reduce((total, task) => total + (task.validations || []).filter((validation) => validation.stale).length, 0) + (this.state.agents[projectId]?.runtime?.staleChecks ? 1 : 0);
    return {
      version: 1,
      updatedAt: latestProjectTruthTimestamp([project.updatedAt, project.createdAt, ...tasks.flatMap((task) => [task.startedAt, task.finishedAt])]),
      requirements,
      unlinkedTasks,
      summary: {
        requirementCount: requirements.length,
        linkedRequirementCount: linkedRequirements,
        verifiedRequirementCount: verifiedRequirements,
        taskCount: allTasks.length,
        fileCount: new Set(allTasks.flatMap((task) => task.files)).size,
        validationCount: allTasks.reduce((total, task) => total + task.validations.length, 0),
        staleObjectCount
      }
    };
  }

  projectVerificationImpact(projectId: string, changedFiles?: string[]): VerificationImpactReport | undefined {
    const project = this.ports.get(projectId);
    const traceability = this.projectTraceability(projectId);
    if (!project || !traceability) return undefined;
    const tasks = this.state.agents[projectId]?.tasks || [];
    const defaultFiles = changedFiles ?? [...new Set(
      tasks
        .filter((task) => !task.stale && (task.status !== "done" || task.verificationStatus !== "passed"))
        .flatMap((task) => (task.changes || []).map((change) => change.path))
    )];
    return analyzeVerificationImpact({
      changedFiles: defaultFiles,
      traceability,
      tasks,
      capabilities: projectDeliveryProfile(project).capabilities
    });
  }

  projectEvaluation(projectId: string): ProjectEvaluation | undefined {
    const project = this.ports.get(projectId);
    if (!project) return undefined;
    const deliverables = this.ports.getDeliverables(projectId) || [];
    const agent = this.state.agents[projectId];
    const tasks = currentDeliverableTasks(agent?.tasks || [], deliverables);
    const traceability = this.projectTraceability(projectId)!;
    const activeRequirements = traceability.requirements.map((requirement) => ({ ...requirement, tasks: requirement.tasks.filter((task) => !task.stale) }));
    const linkedRequirementCount = activeRequirements.filter((requirement) => requirement.tasks.length > 0).length;
    const verifiedRequirementCount = activeRequirements.filter((requirement) => requirement.tasks.length > 0 && requirement.tasks.every(traceabilityTaskVerified)).length;
    const currentValidations = tasks.flatMap((task) => (task.validations || []).filter((validation) => !validation.stale));
    const runtime = agent?.runtime;
    const runtimeResults = runtime?.staleChecks ? [] : runtime?.checks?.results || [];
    const prototype = deliverables.find((deliverable) => deliverable.id === "prototype");
    const prototypeReview = tasks
      .filter((task) => task.prototypeReview)
      .sort((left, right) => (right.finishedAt || right.startedAt || "").localeCompare(left.finishedAt || left.startedAt || ""))[0]?.prototypeReview || prototype?.artifact?.visualReview;

    const requirementStatus: ProjectEvaluationStatus = traceability.summary.requirementCount === 0 || linkedRequirementCount < traceability.summary.requirementCount
      ? "gap"
      : verifiedRequirementCount < traceability.summary.requirementCount ? "attention" : "passed";
    const requirementDetail = traceability.summary.requirementCount === 0
      ? "项目范围尚未形成可追溯需求。"
      : `${linkedRequirementCount}/${traceability.summary.requirementCount} 项需求已关联任务，${verifiedRequirementCount}/${traceability.summary.requirementCount} 项已有当前完成任务和通过验证。`;
    const requirementItem = evaluationItem("requirement-coverage", "需求覆盖", evaluationEvidenceStatus(
      requirementStatus,
      requirementDetail,
      verifiedRequirementCount > 0 ? uniqueStrings(activeRequirements.filter((requirement) => requirement.tasks.every(traceabilityTaskVerified)).flatMap((requirement) => requirement.tasks.slice(0, 1).map((task) => `已验证任务：${task.title}`))).slice(0, 4) : []
    ));
    const prototypeItem = evaluationItem("prototype-consistency", "原型一致性", prototypeReview ? {
      status: prototypeReview.overall,
      detail: prototypeReview.overall === "passed" ? "最新原型已有视觉质量评审通过证据。" : prototypeReview.overall === "failed" ? "最新原型评审发现需要处理的问题。" : "最新原型评审存在需要关注的项目。",
      evidence: [`评审：${prototypeReview.providerName}${prototypeReview.model ? ` · ${prototypeReview.model}` : ""}`, ...prototypeReview.evidence.slice(0, 3)],
      updatedAt: prototypeReview.checkedAt
    } : { status: "gap", detail: "当前原型还没有真实的质量评审证据。", evidence: [], updatedAt: prototype?.artifact?.generatedAt });
    const currentTasks = tasks.filter((task) => !(task.mode === "maintenance" && ["cancelled", "interrupted"].includes(task.status)));
    const failedTask = currentTasks.find((task) => task.status === "failed" || task.verificationStatus === "failed" || (task.validations || []).some((validation) => !validation.stale && validation.status === "failed"));
    const interruptedTask = currentTasks.find((task) => ["interrupted", "cancelled"].includes(task.status));
    const activeTask = currentTasks.find((task) => ["queued", "running", "awaiting-review"].includes(task.status));
    const completedWithEvidence = currentTasks.length > 0 && currentTasks.every((task) => {
      const validations = (task.validations || []).filter((validation) => !validation.stale && validation.status !== "skipped");
      return task.status === "done" && (task.verificationStatus === "passed" || Boolean(validations.length && validations.every((validation) => validation.status === "passed")));
    });
    const functionalityItem = evaluationItem("functionality", "功能实现", {
      status: failedTask ? "failed" : !currentTasks.length ? "gap" : activeTask ? "attention" : interruptedTask ? "attention" : completedWithEvidence ? "passed" : "attention",
      detail: failedTask ? `任务「${failedTask.title}」存在失败或验证失败。` : !currentTasks.length ? "还没有当前实施任务。" : activeTask ? "仍有任务在执行或等待审阅。" : interruptedTask ? `任务「${interruptedTask.title}」曾中断或取消，等待重新执行。` : completedWithEvidence ? "当前实施任务已完成，并留下了验证证据。" : "当前任务状态还不足以确认功能闭环。",
      evidence: currentTasks.slice(0, 4).map((task) => `任务：${task.title} · ${agentTaskStatusLabel(task.status)}`),
      updatedAt: latestProjectTruthTimestamp(currentTasks.flatMap((task) => [task.startedAt, task.finishedAt]))
    });
    const runtimeItems = ([
      ["page-runtime", "页面运行", "page"],
      ["api-health", "接口健康", "api"],
      ["data-persistence", "数据持久化", "database"]
    ] as const).map(([id, label, kind]) => {
      const results = runtimeResults.filter((result) => result.kind === kind);
      return evaluationItem(id, label, runtimeCheckEvaluation(results, runtime?.checks?.status, runtime?.finishedAt || runtime?.startedAt));
    });
    const testsItem = evaluationItem("tests", "测试", validationEvaluation(currentValidations.filter((validation) => validation.kind === "test"), "测试"));
    const buildItem = evaluationItem("build", "构建与静态检查", validationEvaluation(currentValidations.filter((validation) => ["build", "lint", "typecheck"].includes(validation.kind)), "构建、Lint 和类型检查"));
    const capabilities = projectDeliveryProfile(project).capabilities;
    const applicableRuntimeItems = projectHasUi(project) ? runtimeItems : runtimeItems.filter((item) =>
      item.id === "api-health" ? capabilities.includes("http-api") : item.id === "data-persistence" && Boolean(project.runtimeConfig?.databaseCheckCommand || tasks.some((task) => task.acceptanceEvidenceMatrix?.some((row) => row.requiredEvidenceKinds.includes("database")))));
    const items = [requirementItem, ...(projectHasUi(project) ? [prototypeItem] : []), functionalityItem, ...applicableRuntimeItems, testsItem, buildItem];
    const gaps = items.filter((item) => item.status === "gap").map((item) => `${item.label}：${item.detail}`);
    const status = items.some((item) => item.status === "failed") ? "failed" : items.some((item) => item.status === "attention") ? "attention" : gaps.length > 0 ? "gap" : "passed";
    return { version: 1, status, items, gaps, updatedAt: latestProjectTruthTimestamp([project.updatedAt, project.createdAt, ...items.map((item) => item.updatedAt)]) };
  }

  projectAcceptanceAudit(projectId: string): ProjectAcceptanceAudit | undefined {
    const project = this.ports.get(projectId);
    const state = this.state.agents[projectId];
    if (!project || !state) return undefined;
    const deliverables = this.ports.getDeliverables(projectId) || [];
    const prototype = deliverables.find((item) => item.id === "prototype");
    const currentPrototypeVersion = prototype?.version || (prototype ? 1 : undefined);
    const taskPackage = deliverables.find((item) => item.id === "task");
    const currentTaskPackageVersion = taskPackage?.version || (taskPackage ? 1 : undefined);
    const prototypeInteractions = prototype?.artifact?.interactions || [];
    const tasks = currentDeliverableTasks(state.tasks, deliverables);
    const driftTasks = state.tasks
      .filter((task) => {
        const prototypeDrift = currentPrototypeVersion !== undefined && task.sourcePrototypeVersion !== undefined && task.sourcePrototypeVersion !== currentPrototypeVersion;
        const taskPackageDrift = currentTaskPackageVersion !== undefined && task.sourceDeliverableId === "task" && task.sourceDeliverableVersion !== undefined && task.sourceDeliverableVersion !== currentTaskPackageVersion;
        return Boolean(task.stale || prototypeDrift || taskPackageDrift);
      })
      .map((task) => ({
        id: task.id,
        title: task.title,
        ...(task.sourcePrototypeVersion !== undefined ? { sourcePrototypeVersion: task.sourcePrototypeVersion } : {}),
        ...(task.sourceDeliverableVersion !== undefined ? { sourceDeliverableVersion: task.sourceDeliverableVersion } : {}),
        reason: task.stale ? "任务已被需求或原型更新标记为过期" : "任务来源版本与当前原型或任务包不一致"
      }));
    const oldPrototypeVersions = [...new Set(driftTasks.map((task) => task.sourcePrototypeVersion).filter((version): version is number => version !== undefined))].sort((left, right) => left - right);
    const oldTaskPackageVersions = [...new Set(driftTasks.map((task) => task.sourceDeliverableVersion).filter((version): version is number => version !== undefined))].sort((left, right) => left - right);
    // Once a current-version implementation task exists, historical drift is
    // still retained on the task records but must stop blocking the current audit.
    const hasCurrentPrototypeTask = currentPrototypeVersion !== undefined && tasks.some((task) => task.sourcePrototypeVersion === currentPrototypeVersion);
    const taskPackageNeedsReview = Boolean(taskPackage && ["draft", "review", "changes-requested"].includes(taskPackage.status || "draft"));
    const taskPackageAction: "review" | "rebuild" = taskPackageNeedsReview ? "review" : "rebuild";
    const versionDrift = driftTasks.length && !hasCurrentPrototypeTask ? {
      ...(currentPrototypeVersion !== undefined ? { currentPrototypeVersion } : {}),
      ...(currentTaskPackageVersion !== undefined ? { currentTaskPackageVersion } : {}),
      ...(taskPackage?.status ? { currentTaskPackageStatus: taskPackage.status } : {}),
      taskPackageAction,
      tasks: driftTasks,
      rebuildHint: taskPackageAction === "review" && currentPrototypeVersion !== undefined && currentTaskPackageVersion !== undefined
        ? `当前原型 v${currentPrototypeVersion} 的任务包 v${currentTaskPackageVersion} 已生成（${deliverableStatusLabel(taskPackage?.status)}），待批准后创建实施任务；旧浏览器与运行证据仅保留为历史记录。`
        : currentPrototypeVersion !== undefined
          ? `检测到版本漂移：旧实施任务基于原型 v${oldPrototypeVersions.length ? oldPrototypeVersions.join("、v") : "历史版本"}，当前原型为 v${currentPrototypeVersion}${oldTaskPackageVersions.length ? `、任务包旧版本为 v${oldTaskPackageVersions.join("、v")}` : ""}。请从当前原型重新生成并冻结实施任务；旧浏览器与运行证据仅保留为历史记录。`
          : "检测到实施上下文版本漂移。请从当前交付物版本重新生成并冻结实施任务；旧浏览器与运行证据仅保留为历史记录。",
      nextActionHint: taskPackageAction === "review" && currentPrototypeVersion !== undefined && currentTaskPackageVersion !== undefined
        ? `审阅并批准任务包 v${currentTaskPackageVersion} 后，才会创建当前原型 v${currentPrototypeVersion} 的实施任务。`
        : undefined
    } : undefined;
    const auditTasks = tasks.map((task) => {
      const fallbackArtifact = !task.prototypeArtifact && task.sourcePrototypeVersion
        ? this.ports.getDeliverables(projectId)?.find((item) => item.id === "prototype" && (item.version || 1) === task.sourcePrototypeVersion)?.artifact
        : undefined;
      const interactions = task.prototypeArtifact?.interactions || fallbackArtifact?.interactions || [];
      const criteria = task.acceptanceCriteria || [];
      const matrix = task.acceptanceEvidenceMatrix;
      const matrixStatus: "present" | "missing" | "not-required" = criteria.length === 0 ? "not-required" : matrix?.length ? "present" : "missing";
      const browserCriterionIds = criteria.map((label, index) => acceptanceCriterionId(index)).filter((id, index) => requiredTaskEvidenceKinds(criteria[index], id, matrix).includes("browser"));
      const interactionIds = new Set(interactions.map((interaction) => interaction.id));
      const mappedCriterionIds = [...new Set((task.prototypeAcceptanceMappings || []).filter((mapping) => interactionIds.has(mapping.interactionId)).flatMap((mapping) => mapping.acceptanceCriterionIds).filter((id) => browserCriterionIds.includes(id)))].sort();
      const taskTestCriterionIds = taskBrowserEvidenceCriterionIds(projectId, task).filter(id => browserCriterionIds.includes(id));
      const evidencedCriterionIds = [...new Set((task.validations || []).flatMap((validation) => browserCriterionIds.filter((id) => validationEvidenceKinds(validation, id).includes("browser"))))].sort();
      const gaps: string[] = [];
      if (matrixStatus === "missing") gaps.push("任务缺少冻结验收证据矩阵");
      const missingMappings = browserCriterionIds.filter((id) => !mappedCriterionIds.includes(id) && !taskTestCriterionIds.includes(id));
      if (interactions.length > 0 && missingMappings.length === browserCriterionIds.length && browserCriterionIds.length > 0) gaps.push("交互尚未映射到浏览器验收标准");
      else if (missingMappings.length > 0) gaps.push(`交互映射缺少 ${missingMappings.join("、")}`);
      const missingEvidence = browserCriterionIds.filter((id) => !evidencedCriterionIds.includes(id));
      if (missingEvidence.length) gaps.push(`浏览器证据缺少 ${missingEvidence.join("、")}`);
      if (task.sourcePrototypeVersion && currentPrototypeVersion && task.sourcePrototypeVersion !== currentPrototypeVersion) gaps.push(`冻结原型 v${task.sourcePrototypeVersion} 与当前原型 v${currentPrototypeVersion} 不同`);
      return { id: task.id, title: task.title, status: task.status, ...(task.sourcePrototypeVersion ? { sourcePrototypeVersion: task.sourcePrototypeVersion } : {}), ...(currentPrototypeVersion ? { currentPrototypeVersion } : {}), interactionCount: interactions.length, matrixStatus, browserCriterionIds, mappedCriterionIds, taskTestCriterionIds, evidencedCriterionIds, gaps };
    });
    const contractTasks = auditTasks.filter((task) => task.interactionCount > 0);
    const gaps = contractTasks.flatMap((task) => task.gaps.map((gap) => `${task.title}：${gap}`));
    if (prototypeInteractions.length > 0 && tasks.length === 0) gaps.unshift(versionDrift ? versionDrift.rebuildHint : "当前交互原型没有实施任务");
    else if (prototypeInteractions.length > 0 && contractTasks.length === 0) gaps.unshift("当前实施任务没有冻结原型交互契约");
    else if (currentPrototypeVersion && prototypeInteractions.length > 0 && !contractTasks.some((task) => task.sourcePrototypeVersion === currentPrototypeVersion)) gaps.unshift(`当前原型 v${currentPrototypeVersion} 没有同版本实施任务`);
    const browserCriterionCount = contractTasks.reduce((total, task) => total + task.browserCriterionIds.length, 0);
    const mappedCriterionCount = contractTasks.reduce((total, task) => total + task.mappedCriterionIds.length, 0);
    const evidencedCriterionCount = contractTasks.reduce((total, task) => total + task.evidencedCriterionIds.length, 0);
    return {
      version: 1,
      status: gaps.length ? "gap" : "passed",
      ...(currentPrototypeVersion ? { prototypeVersion: currentPrototypeVersion } : {}),
      ...(versionDrift ? { versionDrift } : {}),
      prototypeInteractionCount: prototypeInteractions.length,
      summary: { currentTaskCount: tasks.length, contractTaskCount: contractTasks.length, matrixTaskCount: contractTasks.filter((task) => task.matrixStatus === "present").length, browserCriterionCount, mappedCriterionCount, taskTestCriterionCount: contractTasks.reduce((total, task) => total + task.taskTestCriterionIds.length, 0), evidencedCriterionCount },
      tasks: auditTasks,
      gaps,
      checkedAt: new Date().toISOString()
    };
  }

  async projectReleaseReadiness(projectId: string): Promise<ProjectReleaseReadiness | undefined> {
    const project = this.ports.get(projectId);
    if (!project) return undefined;
    const prototype = this.ports.getDeliverables(projectId)?.find((item) => item.id === "prototype");
    const quality = this.ports.prototypeQuality(projectId);
    const visualReview = prototype?.artifact?.visualReview;
    const approval = prototypeApprovalReadiness(prototype);
    const audit = this.projectAcceptanceAudit(projectId);
    const runtimeReadiness = await this.ports.projectReadiness(projectId);
    const browserReadiness = browserAutomationReadiness();
    const evaluation = this.projectEvaluation(projectId);
    const workspace = runtimeReadiness?.workspace;
    const implementationItems = evaluation?.items.filter((item) => ["requirement-coverage", "functionality", "page-runtime", "api-health", "data-persistence", "tests", "build"].includes(item.id)) || [];
    const verificationFailure = implementationItems.find((item) => item.status === "failed");
    const verificationGap = implementationItems.find((item) => item.status !== "passed");
    const auditTask = audit?.tasks.find((task) => task.gaps.length > 0);
    const assetOnlyVisualGap = visualReviewHasOnlyAssetFindings(visualReview);

    const items: ProjectReleaseReadinessItem[] = [
      !prototype?.artifact || !quality
        ? { id: "prototype-quality", label: "原型质量", status: "blocked", detail: "当前项目缺少可运行原型制品。", action: "prototype" }
        : !quality.passed
          ? { id: "prototype-quality", label: "原型质量", status: "blocked", detail: quality.issues[0] || "静态质量检查未通过。", action: "prototype" }
          : prototype.artifact.visualReviewPending || !visualReview
            ? { id: "prototype-quality", label: "原型质量", status: "attention", detail: "静态质量已通过，仍需完成当前版本视觉评审。", action: "prototype" }
            : visualReview.overall === "failed" || ((visualReview.findings || []).some((finding) => ["blocker", "high"].includes(finding.severity)) && !assetOnlyVisualGap)
              ? { id: "prototype-quality", label: "原型质量", status: "blocked", detail: visualReview.issues[0] || "视觉评审仍有高优先级问题。", action: "prototype" }
              : { id: "prototype-quality", label: "原型质量", status: visualReview.overall === "attention" ? "attention" : "passed", detail: assetOnlyVisualGap ? "视觉评审发现素材输入缺口，已单独记录，不计为可执行原型缺陷。" : visualReview.overall === "attention" ? "视觉评审仍有关注项，需要交付前确认。" : "静态质量与视觉评审均已通过。", action: "prototype" },
      approval.status === "ready"
        ? { id: "prototype-runtime", label: "原型交互", status: "passed", detail: "当前版本交互、视口与 Brief 覆盖证据完整。", action: "prototype" }
        : assetOnlyVisualGap && approval.code === "PROTOTYPE_VISUAL_FINDINGS_BLOCK_APPROVAL"
          ? { id: "prototype-runtime", label: "原型交互", status: "attention", detail: "交互与视口证据完整；当前视觉差距来自缺少产品素材输入。", action: "prototype" }
          : { id: "prototype-runtime", label: "原型交互", status: "blocked", detail: approval.reason, action: "prototype" },
      audit?.status === "passed"
        ? { id: "implementation-coverage", label: "原型到代码", status: "passed", detail: `${audit.summary.evidencedCriterionCount}/${audit.summary.browserCriterionCount} 项浏览器标准已有映射与证据。`, action: "tasks" }
        : { id: "implementation-coverage", label: "原型到代码", status: "blocked", detail: audit?.versionDrift?.rebuildHint || audit?.gaps[0] || "当前项目还没有可审计的实施任务。", action: "tasks", ...(auditTask ? { taskId: auditTask.id } : {}) },
      runtimeReadiness?.status === "ready"
        ? { id: "agent-runtime", label: "Agent 运行", status: "passed", detail: `${runtimeReadiness.activeProviderName || "Agent"} 已就绪，可继续处理失败项。`, action: "settings" }
        : { id: "agent-runtime", label: "Agent 运行", status: "attention", detail: runtimeReadiness ? runtimeReadiness.providers.find((provider) => provider.enabled && !provider.available)?.reason || "当前没有可用 Agent。" : "Agent 运行状态尚未建立。", action: "settings" },
      browserReadiness.status === "ready"
        ? { id: "browser-automation", label: "浏览器验收环境", status: "passed", detail: browserReadiness.detail, action: "runtime" }
        : { id: "browser-automation", label: "浏览器验收环境", status: "blocked", detail: `${browserReadiness.detail}${browserReadiness.installCommand ? ` 执行：${browserReadiness.installCommand}` : ""}`, action: "runtime" },
      workspace?.status === "populated"
        ? { id: "workspace", label: "工作区", status: "passed", detail: `已检测到 ${workspace.fileCount} 个项目文件。`, action: "files" }
        : { id: "workspace", label: "工作区", status: workspace && ["missing", "not-directory"].includes(workspace.status) ? "blocked" : "attention", detail: workspace?.message || "项目工作区尚未配置。", action: workspace && ["missing", "not-directory"].includes(workspace.status) ? "runtime" : "files" },
      implementationItems.length > 0 && !verificationGap
        ? { id: "verification", label: "实现验收", status: "passed", detail: "需求、功能、运行、测试和构建证据均已通过。", action: "runtime" }
        : { id: "verification", label: "实现验收", status: verificationFailure ? "blocked" : "attention", detail: (verificationFailure || verificationGap)?.detail || "当前还没有完整实现验收证据。", action: verificationGap?.id === "requirement-coverage" || verificationGap?.id === "functionality" ? "tasks" : "runtime" }
    ];
    if (!projectHasUi(project)) {
      for (let index = items.length - 1; index >= 0; index--) if (["prototype-quality", "prototype-runtime", "browser-automation", "implementation-coverage"].includes(items[index].id)) items.splice(index, 1);
    }
    const passed = items.filter((item) => item.status === "passed").length;
    return { version: 1, status: passed === items.length ? "ready" : "blocked", summary: { passed, total: items.length }, items, checkedAt: new Date().toISOString() };
  }

  syncProjectTruth(projectId?: string) {
    let changed = false;
    this.state.projects.filter((project) => !projectId || project.id === projectId).forEach((project) => {
      const truth = this.buildProjectTruth(project);
      if (JSON.stringify(project.truth) !== JSON.stringify(truth)) {
        project.truth = truth;
        changed = true;
      }
    });
    return changed;
  }

  buildProjectTruth(project: Project, state: Pick<PersistedState, "deliverables" | "revisions" | "agents"> = this.state): ProjectTruth {
    const deliverables = state.deliverables[project.id] || [];
    const revisions = (state.revisions[project.id] || []).filter(item => item.kind !== "discussion");
    const agent = state.agents[project.id];
    const runtime = agent?.runtime;
    const tasks = agent?.tasks || [];
    const currentState = projectTruthState(project, deliverables, tasks, runtime);
    const sources: ProjectTruthSource[] = [
      {
        id: "analysis",
        kind: "analysis",
        label: "Agent 项目分析",
        refId: project.analysis.source.workflow?.workflowId || "analysis",
        detail: `${project.analysis.source.providerName}${project.analysis.source.model ? ` · ${project.analysis.source.model}` : ""}`,
        updatedAt: project.analysis.source.createdAt
      },
      ...project.materials.filter((material) => material.id).map((material) => ({
        id: `material:${material.id}`,
        kind: "material" as const,
        label: material.name || material.label,
        refId: material.id,
        detail: `${materialSourceKindLabel(material.sourceKind)} · ${materialPurposeLabel(material.purpose)}`,
        updatedAt: material.updatedAt || material.createdAt || project.createdAt
      })),
      ...deliverables.map((deliverable) => ({
        id: `deliverable:${deliverable.id}`,
        kind: "deliverable" as const,
        label: deliverable.title,
        refId: deliverable.id,
        detail: `v${deliverable.version || 1} · ${deliverableStatusLabel(deliverable.status)}`,
        updatedAt: deliverable.updatedAt || project.updatedAt || project.createdAt
      })),
      ...revisions.map((revision) => ({
        id: `revision:${revision.id}`,
        kind: "revision" as const,
        label: "项目修改要求",
        refId: revision.id,
        detail: revision.request,
        updatedAt: revision.createdAt
      })),
      ...tasks.map((task) => ({
        id: `agent-task:${task.id}`,
        kind: "agent-task" as const,
        label: task.title,
        refId: task.id,
        detail: `${agentTaskStatusLabel(task.status)} · ${agentTaskProviderLabel(task)}`,
        updatedAt: task.finishedAt || task.startedAt || project.updatedAt || project.createdAt
      })),
      ...(runtime ? [{
        id: "runtime",
        kind: "runtime" as const,
        label: "项目运行与验证",
        refId: project.id,
        detail: `${runtimeStatusLabel(runtime.status)}${runtime.checks ? ` · 检查${runtimeStatusLabel(runtime.checks.status)}` : ""}`,
        updatedAt: runtime.finishedAt || runtime.startedAt || project.updatedAt || project.createdAt
      }] : [])
    ];
    const acceptanceCriteria = uniqueStrings(tasks.flatMap((task) => task.acceptanceCriteria || []));
    return {
      version: 1,
      goal: project.analysis.summary || project.summary,
      nonGoals: [],
      confirmedRequirements: uniqueStrings(project.scope),
      constraints: uniqueStrings(project.materials.filter((material) => material.purpose === "constraint").map((material) => `约束资料：${material.name || material.label}`)),
      assumptions: [],
      openQuestions: uniqueStrings(project.missing),
      acceptanceCriteria,
      currentState,
      sources: sources.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
      updatedAt: latestProjectTruthTimestamp([project.updatedAt, project.createdAt, ...sources.map((source) => source.updatedAt)])
    };
  }
}
