import { freezeProjectDecisions } from "./project-memory-context";
import { acceptancePlanEvidenceMatrix, acceptanceSourceTraceId, plannedTaskId, taskPlanSourceIds } from "../domain/project/acceptance-plan";
import { acceptanceCriterionId, freezeTaskAcceptanceEvidenceMatrix, parseTaskVerificationRequirements } from "../domain/project/acceptanceCriteria";
import { agentRetryStage } from "../domain/project/agent-task-readiness";
import { headlessEvidenceMatrix, implementationScopeIssue, projectDeliveryProfile, projectHasUi } from "../domain/project/delivery-profile";
import { prototypeApprovalReadiness } from "../domain/project/prototypeReviewPolicy";
import type { AgentTask } from "../domain/project/types";
import { type AgentState, type AgentTaskQueryFilter, type Deliverable, type ImplementationTarget, type ProjectImplementationMode, type ProjectRuntimeCheckResult, type PrototypeInteractionAcceptanceMapping } from "../domain/project/types";
import { publishAgentState } from "../server/agentEventBus";
import { AGENT_CHECKPOINT_LOG_ENTRIES, agentLogPage, agentStateWindow, agentTaskChange, agentTaskChanges, agentTaskPage, agentTaskValidations, agentTaskView, searchAgentLogs, trimAgentLogs } from "../server/agentLogs";
import { cancelDurableProcess, ownsDurableProcess, readDurableRecord } from "../server/process/durable-process";
import { type PersistedState } from "../server/stateStore";
import { createWorkspaceCheckpoint } from "../server/workspaceCheckpoint";
import type { ProjectDeliverableService } from './project-deliverable-service';
import type { ProjectRuntimeService } from './project-runtime-service';
import type { ProjectOperations, ProjectProgressWriter } from './project-service-ports';
import { ProjectServiceError, agentResumeStageLabel, buildPrototypeAcceptanceMappings, createAgentState, currentDeliverableTasks, implementationTargetAcceptance, implementationTargetLabel, normalizeAcceptanceCriteria, nowTime, projectRequirementIds, projectValidationCriterion } from "./projectServiceHelpers";
import { createInitialAgentRunState } from './provider-agent-state';
import { getWorkflowStageContext, projectSkillContext } from "./workflowRegistry";

export type ProjectTaskServiceState = Pick<PersistedState, "agents" | "settings" | "deliverables" | "agentCheckpoints">;
export type ProjectTaskServicePorts = Pick<ProjectOperations, "get" | "persist" | "getDeliverables" | "isCurrentRuntime"> & Pick<ProjectRuntimeService, "projectRuntime"> & Pick<ProjectDeliverableService, "review" | "assertTaskAcceptancePlan"> & ProjectProgressWriter;

export class ProjectTaskService {
  constructor(private readonly state: ProjectTaskServiceState, private readonly ports: ProjectTaskServicePorts) {}

  agentStatus(projectId: string): AgentState | undefined {
    if (!this.ports.get(projectId)) return undefined;
    const existing = this.state.agents[projectId];
    if (existing) {
      existing.validations ||= [];
      existing.changes ||= [];
      return existing;
    }
    const state = createAgentState(projectId);
    this.state.agents[projectId] = state;
    this.ports.persist(projectId);
    return state;
  }

  /** Internal live-state view used by the Bridge Agent process recovery monitor. */
  agentStates() { return Object.values(this.state.agents); }

  currentAgentTasks(projectId: string) {
    const state = this.agentStatus(projectId);
    return state ? structuredClone(currentDeliverableTasks(state.tasks, this.ports.getDeliverables(projectId) || [])) : [];
  }

  agentStatusView(projectId: string, includeTaskId?: string) {
    const state = this.agentStatus(projectId);
    return state ? agentStateWindow(state, undefined, undefined, includeTaskId) : undefined;
  }

  agentTasks(projectId: string, after?: string, limit?: number, filter?: AgentTaskQueryFilter, query?: string) {
    const state = this.agentStatus(projectId);
    return state ? agentTaskPage(state, after, limit, filter, query) : undefined;
  }

  agentTaskView(projectId: string, taskId: string) {
    const state = this.agentStatus(projectId);
    return state ? agentTaskView(state, taskId) : undefined;
  }

  agentTaskChange(projectId: string, taskId: string, filePath: string) {
    const state = this.agentStatus(projectId);
    return state ? agentTaskChange(state, taskId, filePath) : undefined;
  }

  agentTaskChanges(projectId: string, taskId: string) {
    const state = this.agentStatus(projectId);
    return state ? agentTaskChanges(state, taskId) : undefined;
  }

  agentTaskValidations(projectId: string, taskId: string) {
    const state = this.agentStatus(projectId);
    return state ? agentTaskValidations(state, taskId) : undefined;
  }

  agentLogs(projectId: string, before?: number, limit?: number) {
    const state = this.agentStatus(projectId);
    return state ? agentLogPage(state, before, limit) : undefined;
  }

  searchAgentLogs(projectId: string, query: string, limit?: number) {
    const state = this.agentStatus(projectId);
    return state ? searchAgentLogs(state, query, limit) : undefined;
  }

  startAgentTask(projectId: string, title: string, materialIds?: string[], acceptanceCriteria?: string[], allowedPaths?: string[], frozen?: Pick<AgentTask, "workspaceSource" | "decisionSnapshot">) {
    const state = this.agentStatus(projectId);
    const project = this.ports.get(projectId);
    if (!state || project?.role === "acceptance-fixture") return state;
    const runtime = this.ports.projectRuntime(projectId);
    const validMaterialIds = materialIds?.filter((id) => this.ports.get(projectId)?.materials.some((material) => material.id === id));
    const normalizedAcceptanceCriteria = normalizeAcceptanceCriteria(title, acceptanceCriteria, project ? projectValidationCriterion(project) : undefined);
    const normalizedAllowedPaths = allowedPaths?.map((item) => item.trim()).filter(Boolean);
    const requirementIds = project ? projectRequirementIds(project.scope, title, normalizedAcceptanceCriteria.join(" ")) : [];
    const acceptanceEvidenceMatrix = project && !frozen?.workspaceSource && !projectHasUi(project)
      ? freezeTaskAcceptanceEvidenceMatrix(normalizedAcceptanceCriteria.filter((criterion) => !/^项目配置的|所有文件变更完成|验证通过后自动/.test(criterion)), headlessEvidenceMatrix(project, normalizedAcceptanceCriteria.filter((criterion) => !/^项目配置的|所有文件变更完成|验证通过后自动/.test(criterion))))
      : freezeTaskAcceptanceEvidenceMatrix(normalizedAcceptanceCriteria);
    const runState = createInitialAgentRunState({
      objective: title,
      acceptanceCriteria: normalizedAcceptanceCriteria,
      allowedPaths: normalizedAllowedPaths
    });
    state.tasks.unshift({ id: `task_${Date.now()}`, title, agent: runtime?.providerId || "auto", status: "queued", progress: 0, detail: frozen ? "已从所选工作区成果创建任务，等待启动" : "已加入已有项目维护队列", ...frozen, mode: "maintenance", reviewMode: "manual", verificationStatus: "pending", workflow: getWorkflowStageContext("implementation", project ? projectSkillContext(project, "implementation") : undefined, this.state.settings).snapshot, acceptanceCriteria: normalizedAcceptanceCriteria, acceptanceEvidenceMatrix, runState, ...(normalizedAllowedPaths?.length ? { allowedPaths: normalizedAllowedPaths } : {}), ...(requirementIds.length ? { requirementIds } : {}), ...(materialIds !== undefined ? { materialIds: validMaterialIds || [] } : {}) });
    state.logs.push(`[${nowTime()}] INFO 已有项目维护任务已加入：${title}`);
    this.ports.persist(projectId);
    publishAgentState(projectId, state);
    return state;
  }

  createRuntimeRepairTask(projectId: string, failedChecks: ProjectRuntimeCheckResult[], attempt: number, maxAttempts: number) {
    const state = this.agentStatus(projectId);
    const project = this.ports.get(projectId);
    if (!state || !project) return undefined;
    const runtime = this.ports.projectRuntime(projectId);
    const failures = failedChecks.map((check) => `${check.label}（${check.target}）：${check.message}`);
    const title = `修复项目运行检查失败（第 ${attempt}/${maxAttempts} 次）`;
    const workflow = getWorkflowStageContext("repair", projectSkillContext(project, "repair"), this.state.settings).snapshot;
    const acceptanceCriteria = [
      ...failures,
      "只修改当前项目工作区中与运行失败直接相关的文件",
      "项目配置的测试、Lint、类型检查和构建命令通过",
      `修复后项目可以重新启动并通过${failedChecks.map((check) => check.label).join("、")}运行检查`
    ];
    const task = {
      id: `task_${Date.now()}_runtime_repair_${attempt}`,
      title,
      agent: runtime?.providerId || "auto",
      status: "queued" as const,
      progress: 0,
      detail: `自动修复 ${failures.length} 项运行检查失败`,
      mode: "maintenance" as const,
      reviewMode: "automatic" as const,
      runtimeRepair: true,
      workflow: structuredClone(workflow),
      verificationStatus: "pending" as const,
      acceptanceCriteria,
      acceptanceEvidenceMatrix: freezeTaskAcceptanceEvidenceMatrix(acceptanceCriteria)
    };
    state.tasks.unshift(task);
    state.logs.push(`[${nowTime()}] INFO 已创建自动运行修复任务：${title}`);
    this.ports.persist(projectId);
    publishAgentState(projectId, state);
    return { state, taskId: task.id };
  }

  createAgentTasksFromDeliverable(projectId: string, deliverableId: Deliverable["id"], materialIds?: string[], implementationTarget: ImplementationTarget = "auto") {
    return this.createTasksFromDeliverable(projectId, deliverableId, materialIds, implementationTarget, true, "manual");
  }

  startProjectImplementation(projectId: string, implementationTarget: ImplementationTarget = "auto", implementationMode?: ProjectImplementationMode) {
    const project = this.ports.get(projectId);
    if (!project) return undefined;
    const issue = implementationScopeIssue(project);
    if (issue) return issue;
    const mode = implementationMode || "delivery";
    if (implementationMode === "delivery" && this.ports.review(projectId)?.status !== "approved") return { code: "PROJECT_REVIEW_NOT_APPROVED" as const };
    if (implementationMode === "delivery") {
      const prototype = this.state.deliverables[projectId]?.find((item) => item.id === "prototype");
      if (prototype) {
        const readiness = prototypeApprovalReadiness(prototype);
        if (readiness.status !== "ready") return { code: readiness.code };
      }
    }
    const reviewMode = implementationMode === "explore" ? "manual" as const : "automatic" as const;
    return this.createTasksFromDeliverable(projectId, "task", undefined, implementationTarget, implementationMode === "delivery", reviewMode, mode);
  }

  createTasksFromDeliverable(projectId: string, deliverableId: Deliverable["id"], materialIds: string[] | undefined, implementationTarget: ImplementationTarget, requireApproval: boolean, reviewMode: "manual" | "automatic", implementationMode: ProjectImplementationMode = reviewMode === "automatic" ? "delivery" : "explore") {
    const project = this.ports.get(projectId);
    if (!project) return undefined;
    if (project.role === "acceptance-fixture") return { code: "ACCEPTANCE_FIXTURE_PAUSED" as const };
    const issue = implementationScopeIssue(project);
    if (issue) return issue;
    const deliverable = this.state.deliverables[projectId]?.find((item) => item.id === deliverableId);
    if (!deliverable) return undefined;
    if (requireApproval && deliverable.status !== "approved") return { code: "DELIVERABLE_NOT_APPROVED" as const };
    const prototype = this.state.deliverables[projectId]?.find((item) => item.id === "prototype");
    if (!prototype && projectDeliveryProfile(project).handoffProposalVersion && projectHasUi(project)) return { code: "PROTOTYPE_ARTIFACT_REQUIRED" as const };
    if (requireApproval && prototype && prototype.status !== "approved") return { code: "PROTOTYPE_NOT_APPROVED" as const };
    if (prototype && !prototype.artifact) return { code: "PROTOTYPE_ARTIFACT_REQUIRED" as const };
    if (!projectHasUi(project) && implementationTarget !== "auto") return { code: "UI_CAPABILITY_REQUIRED" as const };
    this.ports.assertTaskAcceptancePlan(projectId, deliverable);
    const state = this.agentStatus(projectId);
    if (!state) return undefined;
    const sourceVersion = deliverable.version || 1;
    const existing = state.tasks.filter((task) => task.sourceDeliverableId === deliverableId && task.sourceDeliverableVersion === sourceVersion && (task.implementationMode || (task.reviewMode === "automatic" ? "delivery" : "explore")) === implementationMode);
    if (existing.length > 0) {
      deliverable.linkedTaskIds = existing.map((task) => task.id);
      deliverable.implementationTarget = existing.find((task) => task.implementationTarget)?.implementationTarget;
      this.syncTaskDeliverableExecution(projectId);
      this.ports.persist(projectId);
      return { state, deliverable, createdTaskIds: [] };
    }
    const runtime = this.ports.projectRuntime(projectId);
    const validMaterialIds = materialIds?.filter((id) => project.materials.some((material) => material.id === id));
    const createdAt = Date.now();
    const workflow = getWorkflowStageContext("implementation", projectSkillContext(project, "implementation"), this.state.settings).snapshot;
    const taskIds = deliverable.lines.map((_, index) => `task_${createdAt}_${index + 1}`);
    const plan = deliverable.acceptancePlan;
    const taskMatrix = plan ? acceptancePlanEvidenceMatrix(plan, deliverable.lines, deliverable.acceptanceEvidenceMatrix) : deliverable.acceptanceEvidenceMatrix;
    const verificationRequirements = parseTaskVerificationRequirements(deliverable.lines, taskMatrix, projectDeliveryProfile(project).capabilities);
    const tasks = deliverable.lines.map((line, index) => {
      const acceptanceCriteria = normalizeAcceptanceCriteria(line, [line, implementationTargetAcceptance(implementationTarget), projectValidationCriterion(project, verificationRequirements.filter((requirement) => requirement.taskIndex === index)), reviewMode === "automatic" ? "验证通过后自动纳入工作区并保留回滚检查点" : "所有文件变更完成逐文件审阅"]);
      const headlessSingleTask = projectDeliveryProfile(project).capabilities.some((capability) => ["library", "worker"].includes(capability)) && deliverable.lines.length === 1;
      // A user-requested single bounded headless task is the delivery unit for
      // the whole declared in-scope contract. Link all `in:` facts so release
      // readiness does not report false uncovered requirements merely because
      // the readable task title avoids repeating every CSV/API field.
      const taskPlanId = plannedTaskId(line);
      const sourceIds = plan && taskPlanId ? taskPlanSourceIds(plan, taskPlanId) : undefined;
      const requirementIds = sourceIds ? sourceIds.map(acceptanceSourceTraceId) : headlessSingleTask
        ? project.scope.map((label, scopeIndex) => /^\s*in\s*:/i.test(label) ? `requirement_${scopeIndex + 1}` : undefined).filter((id): id is string => Boolean(id))
        : projectRequirementIds(project.scope, line);
      const prototypeArtifact = prototype?.artifact ? structuredClone(prototype.artifact) : undefined;
      const prototypeRequirementIds = plan?.assignments.filter(item => sourceIds?.includes(item.sourceId)).flatMap(item => item.prototypeRequirementIds);
      const prototypeAcceptanceMappings = prototypeArtifact
        ? prototypeRequirementIds ? (prototypeArtifact.interactions || []).filter(interaction => interaction.requirementIds?.some(id => prototypeRequirementIds.includes(id))).map(interaction => ({ interactionId: interaction.id, acceptanceCriterionIds: ["AC-01"] }))
          : buildPrototypeAcceptanceMappings(prototypeArtifact.interactions || [], requirementIds, `${line} ${acceptanceCriteria.join(" ")}`)
        : [];
      return {
        id: taskIds[index],
        title: line,
        agent: runtime?.providerId || "auto",
        status: "queued" as const,
        progress: 0,
        detail: implementationMode === "explore" ? "由草稿实施上下文创建，执行后需人工审阅" : reviewMode === "automatic" ? "由已批准的完整项目实施计划创建" : "由已批准的 Agent 任务包创建",
        mode: "delivery" as const,
        reviewMode,
        verificationStatus: "pending" as const,
        sourceDeliverableId: deliverableId,
        sourceDeliverableVersion: sourceVersion,
        ...(plan ? { acceptancePlan: structuredClone(plan), plannedTaskId: taskPlanId } : {}),
        workflow: structuredClone(workflow),
        dependsOnTaskIds: index > 0 ? [taskIds[index - 1]] : [],
        implementationTarget,
        implementationMode,
        decisionSnapshot: freezeProjectDecisions(project, [{ deliverableId, version: sourceVersion }, ...(prototypeArtifact ? [{ deliverableId: "prototype" as const, version: prototype?.version || 1 }] : [])]),
        implementationContext: (this.state.deliverables[projectId] || []).map((item) => ({ id: item.id, title: item.title, lines: structuredClone(item.lines), version: item.version || 1 })),
        ...(prototypeArtifact ? { sourcePrototypeVersion: prototype?.version || 1, prototypeArtifact, ...(prototypeAcceptanceMappings.length ? { prototypeAcceptanceMappings } : {}) } : {}),
        ...(requirementIds.length ? { requirementIds } : {}),
        acceptanceCriteria,
        acceptanceEvidenceMatrix: freezeTaskAcceptanceEvidenceMatrix(acceptanceCriteria, plan || projectHasUi(project) ? taskMatrix : headlessEvidenceMatrix(project, acceptanceCriteria.filter((criterion) => !/^项目配置的|所有文件变更完成|验证通过后自动/.test(criterion)), taskMatrix)),
        verificationRequirements: verificationRequirements.filter((requirement) => requirement.taskIndex === index).map((requirement) => ({ ...requirement, taskIndex: 0 })),
        ...(materialIds !== undefined ? { materialIds: validMaterialIds || [] } : {})
      };
    });
    state.tasks = [...tasks, ...state.tasks];
    deliverable.linkedTaskIds = tasks.map((task) => task.id);
    deliverable.executionStatus = tasks.length > 0 ? "queued" : "completed";
    deliverable.implementationTarget = implementationTarget;
    deliverable.implementationMode = implementationMode;
    deliverable.updatedAt = new Date().toISOString();
    state.logs.push(`[${nowTime()}] INFO ${implementationMode === "explore" ? "已创建探索执行队列" : reviewMode === "automatic" ? "已启动正式项目交付" : `已从任务包 v${sourceVersion} 创建任务`}：${tasks.length} 个 Agent 任务 · ${implementationTargetLabel(implementationTarget)}`);
    this.ports.persist(projectId);
    publishAgentState(projectId, state);
    return { state, deliverable, createdTaskIds: tasks.map((task) => task.id) };
  }

  retryAgentTask(projectId: string, taskId: string) {
    const state = this.agentStatus(projectId);
    const task = state?.tasks.find((item) => item.id === taskId);
    if (this.ports.get(projectId)?.role === "acceptance-fixture") return state;
    if (!state || !task || !["failed", "interrupted", "cancelled"].includes(task.status)) return state;
    if (task.stale) return state;
    const resumeFrom = agentRetryStage(task);
    // Taking a checkpoint can fail. Keep the terminal task intact until it succeeds.
    const checkpoint = resumeFrom === "implementation" && task.workspacePath && task.changes?.some(change => change.review === "accepted")
      ? createWorkspaceCheckpoint(projectId, task.workspacePath) : undefined;
    task.securityBaselineCheckpointId ??= task.checkpointId;
    task.resumeFrom = resumeFrom;
    task.status = "queued";
    task.securityReview = undefined;
    task.verificationStatus = "pending";
    task.failure = undefined;
    task.executionStage = undefined;
    task.stageStartedAt = undefined;
    task.lastActivityAt = undefined;
    task.lastHeartbeatAt = undefined;
    task.deadlineAt = undefined;
    if (resumeFrom === "implementation") {
      if (checkpoint) {
        task.checkpointId = checkpoint.id;
        task.workspacePath = checkpoint.workspacePath;
        state.rollback = { version: checkpoint.id, checkpointId: checkpoint.id, workspacePath: checkpoint.workspacePath, checkedAt: new Date().toISOString(), canRollback: true };
        state.logs.push(`[${nowTime()}] INFO 已为保留文件变更创建重试检查点：${checkpoint.id}`);
      }
      if (task.runState) {
        if (task.runState.pauseReason) {
          const lesson = `避免再次触发上次暂停原因：${task.runState.pauseReason}`;
          if (!task.runState.nonGoals.includes(lesson)) task.runState.nonGoals.push(lesson);
        }
        for (const step of task.runState.plan) {
          step.status = "pending";
          step.evidence = [];
        }
        const firstStep = task.runState.plan[0];
        if (firstStep) { firstStep.status = "running"; task.runState.currentStep = firstStep.id; }
        task.runState.workspaceRevision += 1;
        task.runState.turnCount = 0;
        task.runState.toolCallCount = 0;
        task.runState.repeatedCalls = {};
        task.runState.toolLedger = [];
        task.runState.status = "running";
        task.runState.pauseReason = undefined;
        task.runState.updatedAt = new Date().toISOString();
      }
      task.progress = 0; task.detail = "已重新加入 Agent 执行队列"; task.changes = undefined; task.validations = undefined; task.tests = undefined; task.prototypeReview = undefined;
    } else {
      task.progress = 75; task.detail = `将从${agentResumeStageLabel(resumeFrom)}继续验证`;
    }
    state.logs.push(`[${nowTime()}] INFO 任务已重新加入队列，将从${agentResumeStageLabel(resumeFrom)}继续：${task.title}`);
    this.syncTaskDeliverableExecution(projectId);
    this.ports.persist(projectId);
    publishAgentState(projectId, state);
    return state;
  }

  updateAgentTaskMaterials(projectId: string, taskId: string, materialIds: string[]) {
    const state = this.agentStatus(projectId);
    const task = state?.tasks.find((item) => item.id === taskId);
    const project = this.ports.get(projectId);
    if (!state || !task || !project) return undefined;
    if (task.status !== "queued") {
      throw new ProjectServiceError("AGENT_TASK_MATERIALS_FROZEN", "任务已经开始执行，素材范围已冻结；请重新创建或重新排队任务后调整");
    }
    task.materialIds = materialIds.filter((id) => project.materials.some((material) => material.id === id));
    task.detail = `已更新素材范围：${task.materialIds.length} 项`;
    state.logs.push(`[${nowTime()}] INFO 已更新任务素材范围：${task.title} · ${task.materialIds.length} 项`);
    this.ports.persist(projectId);
    publishAgentState(projectId, state);
    return state;
  }

  assertAgentTaskPrototypeCurrent(projectId: string, task: AgentTask) {
    if (task.stale) throw new ProjectServiceError("AGENT_TASK_STALE", "任务上下文已过期，请从最新任务包重新开始");
    if (task.sourcePrototypeVersion === undefined) return;
    const prototype = this.ports.getDeliverables(projectId)?.find(item => item.id === "prototype");
    if (!prototype || task.sourcePrototypeVersion !== (prototype.version || 1)) {
      throw new ProjectServiceError("AGENT_TASK_STALE", `任务冻结原型 v${task.sourcePrototypeVersion} 与当前原型${prototype ? ` v${prototype.version || 1}` : "缺失状态"} 不一致，请从当前版本重新创建任务`);
    }
  }

  updateAgentTaskPrototypeMappings(projectId: string, taskId: string, mappings: PrototypeInteractionAcceptanceMapping[]) {
    const state = this.agentStatus(projectId);
    const task = state?.tasks.find((item) => item.id === taskId);
    const project = this.ports.get(projectId);
    if (!state || !task || !project) return undefined;
    this.assertAgentTaskPrototypeCurrent(projectId, task);
    const artifact = task.prototypeArtifact || (task.sourcePrototypeVersion ? this.ports.getDeliverables(projectId)?.find((item) => item.id === "prototype" && (item.version || 1) === task.sourcePrototypeVersion)?.artifact : undefined);
    const interactionIds = new Set((artifact?.interactions || []).map((interaction) => interaction.id));
    const criterionIds = new Set((task.acceptanceCriteria || []).map((_, index) => acceptanceCriterionId(index)));
    const normalized = mappings
      .filter((mapping) => interactionIds.has(mapping.interactionId))
      .map((mapping) => ({ interactionId: mapping.interactionId, acceptanceCriterionIds: [...new Set(mapping.acceptanceCriterionIds.filter((id) => criterionIds.has(id)))].sort() }))
      .filter((mapping) => mapping.acceptanceCriterionIds.length > 0);
    task.prototypeAcceptanceMappings = normalized;
    state.logs.push(`[${nowTime()}] INFO 已更新浏览器交互验收映射：${task.title} · ${normalized.length} 条`);
    this.ports.persist(projectId);
    publishAgentState(projectId, state);
    return state;
  }

  materialTaskReferences(projectId: string, materialId: string) {
    const project = this.ports.get(projectId);
    const state = this.agentStatus(projectId);
    if (!project || !state || !project.materials.some((material) => material.id === materialId)) return undefined;
    return state.tasks.filter((task) => task.materialIds === undefined || task.materialIds.includes(materialId)).map((task) => ({ id: task.id, title: task.title, status: task.status }));
  }

  cancelAgentTask(projectId: string, taskId: string) {
    const state = this.agentStatus(projectId);
    const task = state?.tasks.find((item) => item.id === taskId);
    if (!state || !task || !["queued", "running"].includes(task.status)) return state;
    if (task.status === "running" && task.process?.status === "running" && task.process.recordPath) {
      if (!cancelDurableProcess(task.process)) throw new ProjectServiceError("AGENT_OWNER_CHANGED", "当前执行已被其他 Bridge 接替，请刷新状态");
      task.detail = "停止请求已提交，等待监督进程确认退出";
      return this.updateAgentState(projectId, state);
    }
    const wasRunning = task.status === "running";
    task.status = "cancelled"; task.detail = wasRunning ? "正在停止 Agent 执行…" : "任务已在执行前取消";
    state.logs.push(`[${nowTime()}] INFO 任务已取消：${task.title}`);
    this.syncTaskDeliverableExecution(projectId);
    this.ports.persist(projectId);
    publishAgentState(projectId, state);
    return state;
  }

  /** Persist only log/heartbeat/cursor observations; lifecycle changes use updateAgentState. */
  updateAgentProgress(projectId: string, state: AgentState) {
    if (!this.ports.get(projectId)) throw new ProjectServiceError("PROJECT_NOT_FOUND", "项目已移除，运行进度不再保存");
    if (!this.ports.isCurrentRuntime() || state.tasks.some(task => task.process?.recordPath && readDurableRecord(task.process) && !ownsDurableProcess(task.process))) throw new ProjectServiceError("AGENT_OWNER_CHANGED", "执行状态已由新 Bridge 接替");
    this.state.agents[projectId] = trimAgentLogs(state);
    this.ports.writeProgress(projectId, state);
    publishAgentState(projectId, state);
    return state;
  }

  updateAgentState(projectId: string, state: AgentState) { if (state.tasks.some(task => task.process?.recordPath && readDurableRecord(task.process) && !ownsDurableProcess(task.process))) throw new ProjectServiceError("AGENT_OWNER_CHANGED", "执行状态已由新 Bridge 接替"); this.state.agents[projectId] = trimAgentLogs(state); this.syncTaskDeliverableExecution(projectId); this.ports.persist(projectId); publishAgentState(projectId, state); return state; }

  checkpointAgentState(projectId: string) { const state = this.agentStatus(projectId); if (!state) return; this.state.agentCheckpoints[projectId] = [trimAgentLogs(structuredClone(state), AGENT_CHECKPOINT_LOG_ENTRIES), ...(this.state.agentCheckpoints[projectId] || [])].slice(0, 10); this.ports.persist(projectId); }

  rollbackAgentState(projectId: string) { const checkpoint = this.state.agentCheckpoints[projectId]?.shift(); if (!checkpoint) return this.agentStatus(projectId); checkpoint.logs.push(`[${nowTime()}] INFO 已回滚到上一个执行快照`); checkpoint.timeline.unshift({ id: `event_${Date.now()}`, color: "orange", title: "执行状态已回滚", detail: "恢复到上一个任务执行前状态", time: nowTime() }); checkpoint.rollback = { ...checkpoint.rollback, checkedAt: nowTime(), canRollback: Boolean(this.state.agentCheckpoints[projectId]?.length) }; this.state.agents[projectId] = checkpoint; this.ports.persist(projectId); return checkpoint; }

  syncTaskDeliverableExecution(projectId: string) {
    const deliverable = this.state.deliverables[projectId]?.find((item) => item.id === "task");
    const state = this.state.agents[projectId];
    if (!deliverable || !state || !deliverable.linkedTaskIds?.length) return;
    const tasks = deliverable.linkedTaskIds.flatMap((taskId) => { const task = state.tasks.find((item) => item.id === taskId); return task ? [task] : []; });
    if (tasks.length === 0) return;
    const executionStatus: NonNullable<Deliverable["executionStatus"]> = tasks.every((task) => task.status === "done") ? "completed"
      : tasks.some((task) => task.status === "awaiting-review") ? "awaiting-review"
        : tasks.some((task) => task.status === "running") ? "running"
          : tasks.some((task) => task.status === "queued") ? "queued" : "blocked";
    if (deliverable.executionStatus !== executionStatus) {
      deliverable.executionStatus = executionStatus;
      deliverable.updatedAt = new Date().toISOString();
    }
  }
}
