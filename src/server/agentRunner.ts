import { assertWorkspaceSourceRevision, readWorkspaceTaskSource } from "./workspace-task-source";
import { providerCallSecrets } from "../services/provider-call-records";
import { implementationDecisionContext } from "../services/project-memory-context";
import { resolve } from "node:path";
import { RunLifecycle } from './run-lifecycle';
import { validationAcceptanceContext } from "../domain/project/task-browser-evidence";
import { createAgentMcpExecutor } from './agent-mcp-tools';
import type { AgentExecutionStage, AgentResumeStage, AgentState, AgentTask, CodeSecurityReview, ProjectRuntimeCheckResult, ValidationResult } from "../domain/project/types";
import { reviewWorkspaceSecurity } from "./code-security-review";
import { tryRepairSecurityCandidate } from "./security-candidate-repair";
import { durableIsLive, ownsDurableProcess, readDurableOutput, readDurableRecord, reapDurableTaskContext } from "./process/durable-process";
import { compactProviderFailureMessage } from "../domain/project/agentFailure";
import type { ProjectService } from "../services/projectService";
import {
  appendEvolutionBenchmarkRun,
  appendRepairLedgerEntry,
  distillRuleProposals,
  evolutionBenchmarkRunsPath,
  evolutionProposalsPath,
  evolutionSamplesPath,
  executeWithProvider,
  IMPLEMENTATION_CLI_TIMEOUT_MS,
  ProviderRuntimeError,
  readEvolutionSamples,
  readRepairLedger,
  recordEvolutionSample,
  resolveImplementationEvolutionRules,
  reviewPrototypeWithProvider,
  runProcess,
  saveEvolutionProposals,
  taskRepairLedgerPath
} from "../services/providerRuntime";
import { buildTaskBenchmarkRun, freezeTaskControlBaseline } from "../services/evolutionBenchmark";
import { createWorkspaceCheckpoint, inspectWorkspaceChanges, inspectWorkspaceHealth, restoreWorkspaceCheckpoint, restoreWorkspaceFile, workspaceManifest } from "./workspaceCheckpoint";
import { materializeWorkflowSkill } from "../services/workflowRegistry";
import { shouldReviewPrototype } from "../domain/project/prototypeReviewPolicy";
import { nextRunnableAgentTask } from "../domain/project/agent-task-readiness";
import { acceptanceCriterionCategory, acceptanceCriterionFingerprint, acceptanceCriterionId, acceptanceCriterionRef, requiredTaskEvidenceKinds, requiredValidationKinds, validationEvidenceKinds } from "../domain/project/acceptanceCriteria";
import { planIncrementalValidations, validationCommandsForTask } from "./validationCommands";
import { isolatedProjectEnvironment } from "./process/execution-environment";
import { executionSandboxModeFromEnvironment } from "./process/execution-sandbox";
import { finishAgentRunState } from "../services/provider-agent-state";

const activeRuns = new Map<string, { taskId: string; controller: AbortController; lifecycle: RunLifecycle }>();
export const AGENT_LIVE_LOG_FLUSH_MS = 500;
export const AGENT_HEARTBEAT_INTERVAL_MS = 10_000;
export const AGENT_VALIDATION_TIMEOUT_MS = 180_000;
export const AGENT_PROTOTYPE_REVIEW_BUDGET_MS = 10 * 60 * 1000;

/** Review the candidate on disk immediately before a completion decision. */
export function reviewTaskSecurity(state: AgentState, task: AgentTask, workspace?: string, repair?: { signal: AbortSignal; assertOwner(): void }) {
  task.securityBaselineCheckpointId ??= task.checkpointId;
  let review: CodeSecurityReview;
  try {
    if (!workspace) throw new Error("missing workspace");
    review = reviewWorkspaceSecurity(state.projectId, task.securityBaselineCheckpointId || "", workspace);
    if (repair && review.status === "failed") {
      repair.assertOwner();
      if (tryRepairSecurityCandidate(state.projectId, task.securityBaselineCheckpointId || "", workspace, review, task.allowedPaths, repair.signal, [task.title, ...(task.acceptanceCriteria || [])])) {
        state.logs.push(log("INFO", "已自动修复一处文本输出，正在复核最终代码"));
        review = reviewWorkspaceSecurity(state.projectId, task.securityBaselineCheckpointId || "", workspace);
      }
    }
  } catch {
    repair?.assertOwner();
    review = { status: "unverified", summary: "安全检查未完成。请检查工作区和原始检查点后重新验证。", fingerprint: "", findings: [] };
  }
  task.securityReview = review;
  if (review.status === "passed") return true;
  const sensitivePaths = new Set(review.findings.filter(item => item.rule === "private-key" || item.rule === "provider-secret").map(item => item.path));
  for (const change of [...(task.changes || []), ...(state.changes || [])]) {
    if (sensitivePaths.has(change.path)) change.diff = "差异包含凭据标记，正文已隐藏";
  }
  task.verificationStatus = review.status === "failed" ? "failed" : "gaps";
  task.status = "failed";
  task.resumeFrom = review.status === "failed" ? "implementation" : "test";
  task.detail = review.summary;
  const code = review.status === "failed" ? "CODE_SECURITY_FAILED" : "CODE_SECURITY_UNVERIFIED";
  task.failure = taskExecutionFailure(new ProviderRuntimeError(code, task.detail), task.resumeFrom);
  state.timeline.unshift(event("red", "代码安全检查阻止交付", task.detail));
  state.logs.push(log("WARN", task.detail));
  if (workspace && review.findings.length) {
    try {
      appendRepairLedgerEntry(taskRepairLedgerPath(workspace), {
        stage: "task-review", taskId: task.id, code,
        summary: review.findings.slice(0, 8).map(item => `${item.rule} ${item.path}${item.line ? `:${item.line}` : ""} ${item.message}`).join("；"),
        modifiedFiles: review.findings.map(item => item.path)
      });
    } catch {
      // A missing or read-only workspace must still persist the blocked task.
      state.logs.push(log("WARN", "安全修复记录未写入工作区，问题已保存在任务记录中"));
    }
  }
  return false;
}

/** Only recovered implementation runs are observed here; normal runs own their validation stages. */
export function recoverAgentProcesses(service: ProjectService, autoResume = false) {
  if (!service.isCurrentRuntime()) return;
  for (const state of service.agentStates()) {
    // Lazy startup must adopt persisted handles before the recovery monitor
    // tests ownership, even when nobody has opened this project in the UI.
    if (!service.get(state.projectId)) continue;
    for (const task of state.tasks) {
      const handle = task.process;
      if (handle?.exitReason === "interrupted") reapDurableTaskContext(handle);
      if (task.status !== "running" || task.executionStage !== "implementation" || !handle?.adoptedAt || !handle.recordPath || !ownsDurableProcess(handle)) continue;
      const record = readDurableRecord(handle);
      const now = new Date().toISOString();
      const output = record ? readDurableOutput(handle) : { lines: [], cursor: handle.logOffset || 0, caughtUp: true };
      handle.logOffset = output.cursor;
      for (const entry of output.lines) {
        state.logs.push(`[${entry.at}] ${entry.stream === "stderr" ? "WARN" : "INFO"} ${entry.line}`);
        task.lastActivityAt = entry.at;
      }
      const previousHeartbeat = handle.lastProbedAt;
      if (record) task.lastHeartbeatAt = handle.lastProbedAt = record.heartbeatAt;
      if (record && (durableIsLive(record) || record.result && !output.caughtUp)) {
        if (output.lines.length || previousHeartbeat !== handle.lastProbedAt) {
          service.updateAgentProgress(state.projectId, state);
        }
        continue;
      }
      reapDurableTaskContext(handle, record);
      // Exit code is implementation evidence, not proof that tests/build passed.
      const rawResult = record?.result;
      const result = rawResult?.protocolError ? { ...rawResult, code: rawResult.code || 1 } : rawResult;
      handle.status = "exited";
      handle.exitedAt = record?.finishedAt || now;
      handle.exitCode = result?.code;
      handle.exitReason = result?.reason || "interrupted";
      let recoveryError: string | undefined = result?.protocolError;
      try {
        if (task.checkpointId && task.workspacePath) {
          task.changes = inspectWorkspaceChanges(state.projectId, task.checkpointId, task.workspacePath).map(change => ({ ...change, review: "pending" as const }));
          state.changes = structuredClone(task.changes);
        }
      } catch (error) { recoveryError = error instanceof Error ? error.message : "检查点读取失败"; }
      const canResumeValidation = !recoveryError && Boolean(task.checkpointId && task.workspacePath && result?.reason === "exit" && result.code === 0 && validationCommandsForTask(service.settingsForProject(service.get(state.projectId)!), task.workspacePath, task.verificationRequirements).some((command) => command.command.trim()));
      task.resumeFrom = canResumeValidation || task.changes?.length ? "test" : "implementation";
      task.status = result?.reason === "cancelled" ? "cancelled" : canResumeValidation && autoResume ? "queued" : result?.reason === "exit" && result.code === 0 ? "interrupted" : "failed";
      task.verificationStatus = "pending";
      task.detail = recoveryError ? `进程已结束，需处理：${recoveryError}` : task.status === "queued" ? "Bridge 已接管原进程，修改和日志已保留；正在继续验证，不重复调用 Agent" : task.resumeFrom === "test" ? "进程已结束，修改和日志已保留；可从测试继续，不重复调用 Agent" : "进程已结束，日志已保留；请检查结果后重新执行";
      const code = result?.protocolError ? "AGENT_PROTOCOL_INVALID" : result?.reason === "timeout" ? "AGENT_TIMEOUT" : result?.reason === "cancelled" ? "AGENT_CANCELLED" : result?.reason === "exit" && result.code === 0 ? "AGENT_VERIFICATION_PENDING" : "AGENT_PROCESS_INTERRUPTED";
      task.failure = { code, stage: "implementation", message: task.detail, occurredAt: now };
      task.finishedAt = handle.exitedAt;
      task.durationMs = Math.max(0, Date.parse(task.finishedAt) - Date.parse(task.startedAt || handle.startedAt));
      task.deadlineAt = undefined;
      if (task.runState) {
        finishAgentRunState(task.runState, result?.reason === "cancelled" ? "paused" : !recoveryError && result?.reason === "exit" && result.code === 0 ? "completed" : "failed");
      }
      state.logs.push(log("INFO", `${task.detail}（exit=${result?.code ?? "unknown"}）`));
      state.timeline.unshift(event("orange", "重启后的执行结果已恢复", task.detail));
      service.updateAgentState(state.projectId, state);
      if (task.status === "queued" && autoResume) {
        void runNextAgentTask(service, state.projectId, { taskId: task.id }).catch((error) => {
          process.stderr.write(`Agent recovery resume: ${error instanceof Error ? error.message : String(error)}\n`);
        });
      }
    }
  }
}

const recoveryMonitors = new WeakMap<ProjectService, () => void>();
export function startAgentProcessRecoveryMonitor(service: ProjectService, intervalMs = 1000) {
  recoveryMonitors.get(service)?.();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tick = () => {
    if (stopped) return;
    try { recoverAgentProcesses(service, true); }
    catch (error) { process.stderr.write(`Agent recovery: ${error instanceof Error ? error.message : String(error)}\n`); }
    if (!stopped) { timer = setTimeout(tick, intervalMs); timer.unref(); }
  };
  const stop = () => { stopped = true; if (timer) clearTimeout(timer); if (recoveryMonitors.get(service) === stop) recoveryMonitors.delete(service); };
  recoveryMonitors.set(service, stop);
  tick();
  return stop;
}

export function requestAgentCancellation(projectId: string, taskId: string) {
  const active = activeRuns.get(projectId);
  if (!active || active.taskId !== taskId) return false;
  active.lifecycle.cancel();
  return true;
}

export function requestProjectCancellation(projectId: string) {
  const active = activeRuns.get(projectId);
  if (!active) return false;
  active.lifecycle.cancel();
  return true;
}

/** Run a queued verification task using only the project's deterministic commands.
 * This path deliberately skips Provider execution and prototype review so validation
 * steps can be rerun cheaply, including for read-only acceptance fixtures.
 */
export async function runAgentTaskValidation(service: ProjectService, projectId: string, taskId: string) {
  const state = service.agentStatus(projectId);
  const project = service.get(projectId);
  const task = state?.tasks.find((item) => item.id === taskId);
  const runtime = service.projectRuntime(projectId);
  if (!state || !project || !task) return undefined;
  if (!["queued", "awaiting-review", "done", "failed", "interrupted", "cancelled"].includes(task.status)) return state;
  const workspace = task.workspacePath || runtime?.workspacePath || project.workspacePath;
  if (!workspace) {
    reviewTaskSecurity(state, task);
    return service.updateAgentState(projectId, state);
  }
  const settings = service.settingsForProject(project);
  if (!reviewTaskSecurity(state, task, workspace)) return service.updateAgentState(projectId, state);
  const commands = validationCommandsForTask(settings, workspace, task.verificationRequirements);
  const impact = task.changes?.length && task.validations?.length && typeof service.projectVerificationImpact === "function"
    ? service.projectVerificationImpact(projectId, task.changes.map((change) => change.path))
    : undefined;
  const incrementalPlan = impact
    ? planIncrementalValidations(commands, impact, task.validations, {
        verificationRequirements: task.verificationRequirements,
        workspace
      })
    : { runCommands: commands, reusedValidations: [] };
  const commandsToRun = incrementalPlan.runCommands.some((command) => command.command.trim()) ? incrementalPlan.runCommands : commands;
  const reusedValidations = commandsToRun === incrementalPlan.runCommands ? incrementalPlan.reusedValidations : [];
  const acceptanceContext = validationAcceptanceContext(projectId, task);
  if (!commands.some((command) => command.command.trim())) {
    task.status = "failed";
    task.verificationStatus = "gaps";
    task.resumeFrom = "test";
    task.detail = "代码安全检查已通过，尚需配置并执行项目验证命令";
    task.failure = taskExecutionFailure(new ProviderRuntimeError("VALIDATION_COMMANDS_MISSING", task.detail), "test");
    return service.updateAgentState(projectId, state);
  }

  const startedAt = new Date();
  task.status = "running";
  task.progress = Math.max(task.progress, 75);
  task.detail = "正在执行确定性验证，不调用 Provider";
  task.workspacePath = workspace;
  task.startedAt = startedAt.toISOString();
  task.finishedAt = undefined;
  task.durationMs = undefined;
  task.failure = undefined;
  task.resumeFrom = undefined;
  state.logs.push(log("INFO", reusedValidations.length ? `开始增量验证：${task.title}（复用 ${reusedValidations.map((item) => item.kind).join("、")}）` : `开始确定性验证：${task.title}`));
  setTaskExecutionStage(task, "test", AGENT_VALIDATION_TIMEOUT_MS);
  service.updateAgentState(projectId, state);

  try {
    const results: Awaited<ReturnType<typeof runValidation>>[] = [];
    for (const config of commandsToRun) {
      setTaskExecutionStage(task, config.kind, AGENT_VALIDATION_TIMEOUT_MS);
      task.detail = config.command.trim() ? `正在运行${validationLabel(config.kind)}验证` : `${validationLabel(config.kind)}未配置，记录为跳过`;
      service.updateAgentState(projectId, state);
      const result = await runValidation(config.kind, config.command, workspace, new AbortController().signal, undefined, task.acceptanceCriteria, task.id, acceptanceContext);
      results.push(result);
    }
    // Replace the entire validation slot for every kind rerun. A task created
    // before command parsing may contain a skipped entry with an empty command;
    // retaining it alongside the new command would keep verification in `gaps`
    // even though the required check has now passed.
    const previous = (task.validations || []).filter((validation) => !commands.some((command) => command.kind === validation.kind));
    const validations = [...previous, ...reusedValidations, ...results.map((result) => result.validation)];
    task.validations = validations;
    state.validations = validations;
    const testResult = results.find((result) => result.validation.kind === "test");
    if (testResult) task.tests = testResult.tests;
    const failed = results.find((result) => !result.ok);
    task.verificationStatus = verificationStatus(validations, task.prototypeReview?.overall, task.acceptanceCriteria, task.acceptanceEvidenceMatrix, runtimeVerificationContext(task.id, state.runtime));
    const securityPassed = reviewTaskSecurity(state, task, workspace);
    if (securityPassed && failed) {
      task.status = "failed";
      task.resumeFrom = failed.validation.kind;
      task.detail = `确定性验证失败：${validationLabel(failed.validation.kind)}`;
      task.failure = taskExecutionFailure(new Error(task.detail), failed.validation.kind);
    } else if (securityPassed) {
      const pendingChanges = (task.changes || []).filter((change) => change.review === "pending");
      if (pendingChanges.length > 0) {
        task.status = "awaiting-review";
        task.progress = 95;
        task.detail = `确定性验证已通过，等待逐文件审阅 ${pendingChanges.length} 项变更`;
      } else {
        task.status = "done";
        task.progress = 100;
        task.detail = task.verificationStatus === "gaps" ? "确定性验证完成，仍有证据缺口" : "确定性验证与验收已完成";
      }
    }
    state.timeline.unshift(event(task.status === "failed" ? "red" : task.status === "done" ? "green" : "orange", "确定性验证完成", task.detail));
    state.logs.push(log(task.status === "failed" ? "WARN" : "INFO", task.detail));
    return service.updateAgentState(projectId, state);
  } finally {
    const finishedAt = new Date();
    task.finishedAt = finishedAt.toISOString();
    task.durationMs = Math.max(0, finishedAt.getTime() - startedAt.getTime());
    task.deadlineAt = undefined;
    if (task.runState) finishAgentRunState(task.runState, task.status === "failed" || task.status === "running" ? "failed" : "completed");
    task.executionStage = undefined;
    task.stageStartedAt = undefined;
    task.lastActivityAt = finishedAt.toISOString();
    task.lastHeartbeatAt = finishedAt.toISOString();
    service.updateAgentState(projectId, state);
  }
}

/** Rebuild a failed task's persisted diff from its existing checkpoint without invoking a provider. */
export function recoverAgentTaskChanges(service: ProjectService, projectId: string, taskId: string) {
  const state = service.agentStatus(projectId);
  const task = state?.tasks.find((item) => item.id === taskId);
  if (!state || !task || !["failed", "interrupted", "cancelled", "awaiting-review", "done"].includes(task.status) || !task.checkpointId || !task.workspacePath) return undefined;
  const recovered = inspectWorkspaceChanges(projectId, task.checkpointId, task.workspacePath).map((change) => ({ ...change, review: "pending" as const }));
  if (recovered.length === 0) return undefined;
  task.changes = structuredClone(recovered);
  state.changes = structuredClone(recovered);
  const project = service.get(projectId);
  if (!project) return undefined;
  if (!reviewTaskSecurity(state, task, task.workspacePath)) return service.updateAgentState(projectId, state);
  const nextValidation = validationCommandsForTask(service.settingsForProject(project), task.workspacePath, task.verificationRequirements).find((command) => command.command.trim())?.kind;
  const validationsReady = Boolean(task.validations?.length && task.validations.every((validation) => validation.status !== "failed") && task.validations.some((validation) => validation.status === "passed"));
  task.resumeFrom = validationsReady ? undefined : nextValidation || "implementation";
  if (validationsReady) task.failure = undefined;
  task.verificationStatus = validationsReady ? verificationStatus(task.validations || [], task.prototypeReview?.overall, task.acceptanceCriteria, task.acceptanceEvidenceMatrix, runtimeVerificationContext(task.id, state.runtime)) : "pending";
  task.progress = validationsReady ? 95 : nextValidation ? 75 : Math.max(task.progress, 30);
  task.status = validationsReady ? "awaiting-review" : task.status;
  task.detail = validationsReady ? `已恢复 ${recovered.length} 个文件变更，验证已通过，等待逐文件审阅` : nextValidation ? `已从检查点恢复 ${recovered.length} 个文件变更，可从${resumeStageLabel(nextValidation)}继续` : `已从检查点恢复 ${recovered.length} 个文件变更，等待重新执行`;
  state.logs.push(log("INFO", `已从检查点恢复 ${recovered.length} 个文件变更：${task.title}`));
  state.timeline.unshift(event("orange", "失败任务变更已恢复", task.detail));
  return service.updateAgentState(projectId, state);
}

export async function runNextAgentTask(service: ProjectService, projectId: string, options: { heartbeatIntervalMs?: number; taskId?: string } = {}): Promise<AgentState | undefined> {
  const state = service.agentStatus(projectId);
  const project = service.get(projectId);
  if (!state || !project) return undefined;
  if (project.role === "acceptance-fixture" || state.tasks.some(item => item.status === "running")) return state;
  const task = nextRunnableAgentTask(state.tasks, options.taskId);
  if (!task) return state;
  assertWorkspaceSourceRevision(task, service.revisions(projectId));
  if (task.workspaceSource) readWorkspaceTaskSource(project, task, service.agentProcessRoot(), providerCallSecrets(service.settingsForProject(project)), !task.checkpointId);
  const decisionContext = implementationDecisionContext(project, task);
  if (decisionContext.decisions.length) {
    const used = new Set(decisionContext.decisions.map(decision => decision.id));
    const refs = project.memory?.decisions.filter(decision => used.has(decision.id)).map(decision => ({ id: decision.id, sourceId: decision.source.id }));
    state.logs.push(log("INFO", "本次实施的项目决定 " + JSON.stringify({ version: task.decisionSnapshot?.version, decisions: refs })));
  }
  if (decisionContext.changed) {
    const detail = decisionContext.removed ? "本任务的部分冻结决定已撤销、替代或删除，执行时使用其余冻结依据。" : "项目决定已更新，本任务仍使用创建时冻结的决定。";
    state.logs.push(log("INFO", detail));
    state.timeline.unshift(event("blue", "实施依据有更新", detail));
  }
  const settings = service.settingsForProject(project);
  const requestedResumeStage = task.resumeFrom || "implementation";
  const resumesValidation = requestedResumeStage !== "implementation" && Boolean(task.checkpointId && task.workspacePath);
  const resumeStage: AgentResumeStage = resumesValidation ? requestedResumeStage : "implementation";
  const workspace = resumesValidation ? task.workspacePath! : settings.workspacePath;
  const workspaceHealth = inspectWorkspaceHealth(workspace);
  if (["missing", "not-directory"].includes(workspaceHealth.status)) throw new ProviderRuntimeError("WORKSPACE_UNAVAILABLE", `${workspaceHealth.message}：${workspaceHealth.path || "未配置"}`);
  const ownsRun = () => service.isCurrentRuntime() && (!task.process?.recordPath || ownsDurableProcess(task.process));
  const run = new RunLifecycle({ id: task.id, projectId, kind: "implementation" }, {
    isOwner: ownsRun,
    ownerError: () => new ProviderRuntimeError("AGENT_OWNER_CHANGED", "执行订阅已被新 Bridge 接替"),
    cancelledError: () => new ProviderRuntimeError("AGENT_CANCELLED", "用户已取消 Agent 执行")
  });
  const controller = run.controller;
  activeRuns.set(projectId, { taskId: task.id, controller, lifecycle: run });
  if (!resumesValidation) task.process = undefined;
  const assertOwner = () => run.assertCurrent();

  let currentStage: AgentResumeStage = resumeStage;
  const executionStartedAt = new Date();
  service.checkpointAgentState(projectId);
  const selectedMaterials = resumesValidation ? task.materialSnapshots || [] : service.captureAgentTaskMaterials(projectId, task.id) || [];
  task.status = "running";
  task.startedAt = executionStartedAt.toISOString();
  task.finishedAt = undefined;
  task.durationMs = undefined;
  task.failure = undefined;
  task.progress = resumesValidation ? 75 : 15;
  task.verificationStatus = "pending";
  task.securityReview = undefined;
  task.detail = resumesValidation ? `正在从${resumeStageLabel(resumeStage)}继续` : "正在创建执行快照并读取项目上下文";
  state.logs.push(log("INFO", `${resumesValidation ? `从${resumeStageLabel(resumeStage)}继续` : "开始执行"}：${task.title}`));
  if (!resumesValidation) state.logs.push(log("INFO", `已固化 ${selectedMaterials.length} 项素材版本快照`));
  state.timeline.unshift(event("blue", resumesValidation ? "任务断点续跑" : "任务开始执行", task.detail));
  setTaskExecutionStage(task, resumeStage, resumeStage === "implementation" ? IMPLEMENTATION_CLI_TIMEOUT_MS : AGENT_VALIDATION_TIMEOUT_MS);
  service.updateAgentState(projectId, state);
  const heartbeat = setInterval(() => {
    if (!run.observe(() => {})) return;
    task.lastHeartbeatAt = new Date().toISOString();
    service.updateAgentProgress(projectId, state);
  }, options.heartbeatIntervalMs || AGENT_HEARTBEAT_INTERVAL_MS);
  heartbeat.unref();
  let liveLogTimer: ReturnType<typeof setTimeout> | undefined;
  let liveLogsPending = false;
  const flushLiveLogs = () => {
    if (liveLogTimer) clearTimeout(liveLogTimer);
    liveLogTimer = undefined;
    if (!liveLogsPending || !run.acceptsUpdates()) return;
    liveLogsPending = false;
    service.updateAgentProgress(projectId, state);
  };
  const appendLiveLog = (entry: string) => {
    if (!entry.trim() || !run.observe(() => {})) return;
    const now = new Date().toISOString();
    task.lastActivityAt = now;
    task.lastHeartbeatAt = now;
    state.logs.push(entry);
    liveLogsPending = true;
    liveLogTimer ||= setTimeout(flushLiveLogs, AGENT_LIVE_LOG_FLUSH_MS);
  };

  try {
    throwIfCancelled(controller.signal);
    let executionSummary = "Agent 修改已保留，验证已通过";
    if (!resumesValidation) {
      if (task.checkpointId && task.workspacePath) {
        const restoredFiles = restoreWorkspaceCheckpoint(projectId, task.checkpointId, task.workspacePath);
        state.logs.push(log("INFO", `重试前已恢复上次执行检查点：${restoredFiles} 个文件`));
      }
      const workflowFiles = materializeWorkflowSkill(task.workflow, workspace);
      if (workflowFiles.length > 0) state.logs.push(log("INFO", `已暂存工作流 Skill：${task.workflow?.skillName} v${task.workflow?.skillVersion}`));
      const checkpoint = createWorkspaceCheckpoint(projectId, workspace);
      state.rollback = { version: checkpoint.id, checkpointId: checkpoint.id, workspacePath: checkpoint.workspacePath, checkedAt: time(), canRollback: true };
      task.checkpointId = checkpoint.id;
      task.securityBaselineCheckpointId ??= checkpoint.id;
      task.workspacePath = checkpoint.workspacePath;
      task.controlBaseline = freezeTaskControlBaseline(project, task, workspaceManifest(workspace), checkpoint.id, {
        effectiveCommands: validationCommandsForTask(settings, workspace, task.verificationRequirements)
      });
      state.logs.push(log("INFO", `已创建工作区检查点：${checkpoint.id} · ${checkpoint.fileCount} 个文件`));
      task.progress = 30; task.detail = "Agent 正在读取项目并执行任务";
      setTaskExecutionStage(task, "implementation", IMPLEMENTATION_CLI_TIMEOUT_MS);
      task.appliedEvolutionRules = resolveImplementationEvolutionRules(project, task);
      if (task.appliedEvolutionRules.length > 0) {
        state.logs.push(log("INFO", `已注入经验规则：${task.appliedEvolutionRules.map((item) => `${item.id}@${item.ruleVersion}`).join("、")}`));
      }
      service.updateAgentState(projectId, state);
      currentStage = "implementation";
      const result = await executeWithProvider(project, task, settings, controller.signal, (provider) => {
        assertOwner();
        task.agent = provider.providerName;
        task.providerId = provider.providerId;
        task.providerName = provider.providerName;
        task.model = provider.model;
        task.routingRole = provider.role;
        task.routingReason = provider.routeReason;
        state.logs.push(log("INFO", `模型路由：${provider.providerName}${provider.model ? ` · ${provider.model}` : ""} · ${provider.routeReason}`));
        service.updateAgentState(projectId, state);
      }, appendLiveLog, {
        root: service.agentProcessRoot(),
        isCurrent: ownsRun,
        onStart: handle => { task.process = handle; service.updateAgentState(projectId, state); },
        onProgress: (handle, lines) => {
          assertOwner();
          task.process = { ...handle };
          for (const entry of lines) appendLiveLog(`[${entry.at}] ${entry.stream === "stderr" ? "WARN" : "INFO"} ${entry.line}`);
        }
      }, (nextRunState) => {
        if (!ownsRun()) return;
        task.runState = nextRunState;
        service.updateAgentState(projectId, state);
      }, {
        execute: createAgentMcpExecutor(service, { projectId, taskId: task.id, isCurrent: ownsRun, log: message => appendLiveLog(log("INFO", message)) })
      }, { readProject: () => service.get(projectId) });
      assertOwner();
      if (result.runState) task.runState = result.runState;
      if (task.process) {
        const record = readDurableRecord(task.process);
        task.process = { ...task.process, status: "exited", exitedAt: record?.finishedAt, exitCode: record?.result?.code, exitReason: record?.result?.reason };
      }
      task.agent = result.providerName;
      task.providerId = result.providerId;
      task.providerName = result.providerName;
      task.model = result.model;
      task.routingRole = result.role;
      task.routingReason = result.routeReason;
      executionSummary = result.summary;
      if (result.logs.length > 0) state.logs.push(...result.logs);
      const securityPassed = reviewTaskSecurity(state, task, workspace, { signal: controller.signal, assertOwner });
      state.changes = inspectWorkspaceChanges(projectId, checkpoint.id, workspace).map((change) => ({ ...change, review: "pending" as const }));
      task.changes = structuredClone(state.changes);
      if (!securityPassed) return state;
      if (state.changes.length > 0) state.logs.push(log("INFO", `检测到 ${state.changes.length} 个文件变更`));
      task.progress = 75; task.detail = "Agent 已完成修改，正在运行验证命令";
      service.updateAgentState(projectId, state);
    } else {
      state.changes = structuredClone(task.changes || []);
      if (!reviewTaskSecurity(state, task, workspace)) return state;
      state.logs.push(log("INFO", "保留 Agent 已完成的文件修改，仅重新运行失败步骤及后续验证"));
    }
    const commands = validationCommandsForTask(settings, workspace, task.verificationRequirements);
    const startIndex = Math.max(0, commands.findIndex((command) => command.kind === (resumesValidation ? resumeStage : "test")));
    const previousValidations = resumesValidation ? (task.validations || []).filter((validation) => commands.findIndex((command) => command.kind === validation.kind) < startIndex) : [];
    const validationResults = previousValidations.map((validation) => ({ ok: validation.status !== "failed", logs: [] as string[], tests: validation.kind === "test" ? task.tests || emptyTests() : emptyTests(), validation })) as Awaited<ReturnType<typeof runValidation>>[];
    for (const validationConfig of commands.slice(startIndex)) {
      currentStage = validationConfig.kind;
      task.detail = validationConfig.command.trim() ? `正在运行${validationLabel(validationConfig.kind)}验证` : `${validationLabel(validationConfig.kind)}未配置，正在记录验证缺口`;
      setTaskExecutionStage(task, validationConfig.kind, AGENT_VALIDATION_TIMEOUT_MS);
      service.updateAgentState(projectId, state);
      const validationResult = await runValidation(validationConfig.kind, validationConfig.command, workspace, controller.signal, appendLiveLog, task.acceptanceCriteria, task.id, validationAcceptanceContext(projectId, task));
      assertOwner();
      validationResults.push(validationResult);
      state.logs.push(...validationResult.logs);
      state.validations = validationResults.map((item) => item.validation);
      task.validations = state.validations;
      if (validationConfig.kind === "test") {
        state.tests = validationResult.tests;
        task.tests = validationResult.tests;
      }
      service.updateAgentState(projectId, state);
    }
    const failedValidations = validationResults.filter((item) => !item.ok);
    if (failedValidations.length > 0) {
      if (!reviewTaskSecurity(state, task, workspace)) return state;
      task.verificationStatus = "failed";
      task.resumeFrom = failedValidations[0].validation.kind;
      currentStage = failedValidations[0].validation.kind;
      task.executionStage = currentStage;
      throw new Error(`Agent 已完成修改，但${failedValidations.map((item) => validationLabel(item.validation.kind)).join("、")}验证失败`);
    }
    if (task.prototypeArtifact && shouldReviewPrototype(task) && (!resumesValidation || !task.prototypeReview || task.prototypeReview.overall === "failed")) {
      currentStage = "build";
      task.detail = "验证已通过，Agent 正在检查原型一致性";
      if (task.prototypeReview) {
        // Persist the entire review within the per-entry log size limit.
        const chunks = JSON.stringify(task.prototypeReview).match(/[\s\S]{1,3000}/g) || [];
        chunks.forEach((chunk, index) => state.logs.push(log("INFO", `历史原型一致性评审 ${task.id} (${index + 1}/${chunks.length}): ${chunk}`)));
      }
      setTaskExecutionStage(task, "prototype-review", AGENT_PROTOTYPE_REVIEW_BUDGET_MS);
      service.updateAgentState(projectId, state);
      const prototypeReview = await reviewPrototypeWithProvider(project, task, settings, controller.signal);
      assertOwner();
      throwIfCancelled(controller.signal);
      task.prototypeReview = prototypeReview;
      state.logs.push(log("INFO", `模型路由：${task.prototypeReview.providerName}${task.prototypeReview.model ? ` · ${task.prototypeReview.model}` : ""} · ${task.prototypeReview.routeReason || "按审查阶段配置"}`));
      state.logs.push(log(task.prototypeReview.overall === "failed" ? "WARN" : "INFO", `原型一致性检查：${prototypeReviewLabel(task.prototypeReview.overall)}`));
      state.timeline.unshift(event(task.prototypeReview.overall === "failed" ? "red" : task.prototypeReview.overall === "attention" ? "orange" : "green", "原型一致性检查完成", prototypeReviewLabel(task.prototypeReview.overall)));
      service.updateAgentState(projectId, state);
    }
    if (!reviewTaskSecurity(state, task, workspace)) return state;
    task.verificationStatus = verificationStatus(validationResults.map((item) => item.validation), task.prototypeReview?.overall, task.acceptanceCriteria, task.acceptanceEvidenceMatrix, runtimeVerificationContext(task.id, state.runtime));
    task.resumeFrom = undefined;
    task.progress = 90; task.detail = executionSummary;
    if (task.reviewMode === "automatic" && task.prototypeReview?.overall !== "failed") {
      (task.changes || state.changes).forEach((change) => { change.review = "accepted"; });
      state.changes = structuredClone(task.changes || state.changes);
      if (state.changes.length > 0) state.logs.push(log("INFO", `完整项目实施已自动保留 ${state.changes.length} 个文件变更，回滚检查点继续可用`));
    }
    const pendingChanges = (task.changes || state.changes).filter((change) => change.review === "pending");
    const missingImplementationEvidence = task.mode === "delivery" && state.changes.length === 0 && task.verificationStatus !== "passed";
    if (pendingChanges.length > 0) {
      task.status = "awaiting-review"; task.progress = 95; task.detail = `Agent 已完成修改，等待逐文件审阅 ${state.changes.length} 项变更`;
      state.timeline.unshift(event("orange", "任务等待文件审阅", task.title));
      state.logs.push(log("INFO", `执行完成，等待审阅 ${state.changes.length} 个文件：${task.title}`));
    } else if (missingImplementationEvidence) {
      const noChanges = new ProviderRuntimeError("IMPLEMENTATION_NO_CHANGES", "完整项目实施没有产生文件变更，也没有绑定当前任务的通过证据");
      task.failure = taskExecutionFailure(noChanges, "implementation");
      task.verificationStatus = "gaps";
      task.status = "failed"; task.resumeFrom = "implementation"; task.progress = 95; task.detail = noChanges.message;
      state.timeline.unshift(event("red", "实施任务缺少交付证据", task.detail));
      state.logs.push(log("WARN", task.detail));
    } else if (task.prototypeReview?.overall === "failed") {
      task.verificationStatus = "failed";
      task.status = "failed"; task.resumeFrom = "implementation"; task.progress = 95; task.detail = "原型一致性检查失败，需要重新执行任务";
      if (workspace) {
        appendRepairLedgerEntry(taskRepairLedgerPath(workspace), {
          stage: "task-review",
          taskId: task.id,
          code: "PROTOTYPE_REVIEW_FAILED",
          summary: (task.prototypeReview.issues || []).slice(0, 4).join("；") || task.detail,
          modifiedFiles: (task.changes || state.changes || []).map((change) => change.path)
        });
      }
      state.timeline.unshift(event("red", "原型一致性检查失败", task.title));
      state.logs.push(log("WARN", `原型一致性检查失败，需要重新执行：${task.title}`));
    } else {
      task.status = "done"; task.progress = 100; task.detail = task.verificationStatus === "gaps" ? "Agent 已完成任务，仍有未配置的验证项" : state.changes.length > 0 ? "实现与验证已完成" : "Agent 已完成任务，未产生文件变更";
      state.timeline.unshift(event("green", "任务执行完成", task.title));
      state.logs.push(log("INFO", `执行完成：${task.title}`));
      tryCaptureTaskEvolutionSample(projectId, project, task, workspace);
    }
  } catch (error) {
    if (!ownsRun() || error instanceof ProviderRuntimeError && error.code === "AGENT_OWNER_CHANGED") return undefined;
    if (state.rollback.checkpointId && workspace) state.changes = inspectWorkspaceChanges(projectId, state.rollback.checkpointId, workspace).map((change) => ({ ...change, review: "pending" as const }));
    task.changes = structuredClone(state.changes);
    if (error instanceof ProviderRuntimeError && error.code === "AGENT_OUT_OF_SCOPE_PATH" && state.rollback.checkpointId && workspace && state.changes.length > 0) {
      restoreWorkspaceCheckpoint(projectId, state.rollback.checkpointId, workspace);
      state.changes = [];
      task.changes = [];
    }
    if (controller.signal.aborted || error instanceof ProviderRuntimeError && error.code === "AGENT_CANCELLED") {
      task.resumeFrom = currentStage;
      task.status = "cancelled"; task.detail = "用户已取消执行";
      if (task.runState) {
        task.runState.status = "paused";
        task.runState.pauseReason ||= task.detail;
        task.runState.lastCheckpointId = task.checkpointId;
        task.runState.updatedAt = new Date().toISOString();
      }
      state.timeline.unshift(event("orange", "任务已取消", task.title));
      state.logs.push(log("INFO", `用户已取消执行：${task.title}`));
    } else if (error instanceof ProviderRuntimeError && ["AGENT_OUT_OF_SCOPE_PATH", "AGENT_REPEATED_TOOL_CALL", "AGENT_TOOL_BUDGET_EXCEEDED", "AGENT_TURN_LIMIT", "AGENT_PLAN_INCOMPLETE"].includes(error.code)) {
      task.failure = taskExecutionFailure(error, task.executionStage || currentStage);
      task.resumeFrom = currentStage;
      task.verificationStatus = "pending";
      task.status = "interrupted";
      task.detail = compactProviderFailureMessage(error.message, "任务已暂停，等待重新规划或确认");
      if (task.runState) {
        task.runState.status = "paused";
        task.runState.pauseReason ||= task.detail;
        task.runState.lastCheckpointId = task.checkpointId;
      }
      state.timeline.unshift(event("orange", "任务已暂停（边界保护）", task.detail));
      state.logs.push(log("WARN", task.detail));
    } else if (currentStage === "implementation" && error instanceof ProviderRuntimeError && ["AGENT_TIMEOUT", "AGENT_PROVIDER_UNAVAILABLE"].includes(error.code) && state.changes.length > 0 && validationCommandsForTask(settings, workspace, task.verificationRequirements).some((command) => command.command.trim())) {
      task.failure = taskExecutionFailure(error, task.executionStage || currentStage);
      task.changes = structuredClone(state.changes);
      task.resumeFrom = "test";
      task.verificationStatus = "pending";
      task.status = "failed";
      task.progress = 75;
      task.detail = `${error.message}；已保留 ${state.changes.length} 个文件变更，可从测试继续`;
      if (task.runState) {
        task.runState.status = "failed";
        task.runState.pauseReason ||= error.message;
        task.runState.updatedAt = new Date().toISOString();
      }
      state.timeline.unshift(event("orange", "Provider 中断，变更已保留", task.title));
      state.logs.push(log("WARN", task.detail));
    } else {
      task.failure = taskExecutionFailure(error, task.executionStage || currentStage);
      task.resumeFrom ||= currentStage;
      task.verificationStatus = "failed";
      task.status = "failed"; task.detail = compactProviderFailureMessage(error instanceof Error ? error.message : "执行失败", "执行失败");
      if (task.runState) {
        task.runState.status = "failed";
        task.runState.pauseReason ||= task.detail;
        task.runState.updatedAt = new Date().toISOString();
      }
      if (workspace) {
        const failedValidationSummary = (task.validations || [])
          .filter((item) => item.status === "failed")
          .map((item) => `${validationLabel(item.kind)}: ${item.output.slice(-4).join(" | ")}`)
          .join("；");
        appendRepairLedgerEntry(taskRepairLedgerPath(workspace), {
          stage: "task-validation",
          taskId: task.id,
          code: task.failure.code,
          summary: failedValidationSummary ? `${task.detail}（${failedValidationSummary}）` : task.detail,
          modifiedFiles: (task.changes || state.changes || []).map((change) => change.path)
        });
      }
      state.timeline.unshift(event("red", "任务执行失败", task.detail));
      state.logs.push(log("WARN", task.detail));
    }
  } finally {
    clearInterval(heartbeat);
    if (liveLogTimer) clearTimeout(liveLogTimer);
    if (!ownsRun()) { run.dispose(); if (activeRuns.get(projectId)?.controller === controller) activeRuns.delete(projectId); return undefined; }
    const executionFinishedAt = new Date();
    task.finishedAt = executionFinishedAt.toISOString();
    task.durationMs = Math.max(0, executionFinishedAt.getTime() - executionStartedAt.getTime());
    task.lastHeartbeatAt = executionFinishedAt.toISOString();
    if (task.process) {
      const record = readDurableRecord(task.process);
      task.process = { ...task.process, status: "exited", exitedAt: record?.finishedAt || task.process.exitedAt || executionFinishedAt.toISOString(), exitCode: record?.result?.code, exitReason: record?.result?.reason || "interrupted" };
    }
    task.deadlineAt = undefined;
    run.finish(task.status === "cancelled" ? "cancelled" : task.status === "failed" ? "failed" : "completed");
    if (task.runState) finishAgentRunState(task.runState, task.status === "cancelled" || task.status === "interrupted" ? "paused" : task.status === "failed" ? "failed" : "completed");
    run.dispose();
    if (activeRuns.get(projectId)?.controller === controller) activeRuns.delete(projectId);
    tryRecordTaskBenchmarkRun(project, task);
    service.updateAgentState(projectId, state);
  }
  return state;
}

export async function reviewAgentTaskFile(service: ProjectService, projectId: string, taskId: string, filePath: string, decision: "accepted" | "rejected") {
  const state = service.agentStatus(projectId);
  const task = state?.tasks.find((item) => item.id === taskId);
  const change = task?.changes?.find((item) => item.path === filePath);
  if (!state || !task || !change || task.status !== "awaiting-review" || change.review !== "pending") return undefined;
  const changes = task.changes!;
  if (decision === "rejected") {
    if (!task.checkpointId || !task.workspacePath) throw new Error("任务缺少可恢复的工作区检查点");
    restoreWorkspaceFile(projectId, task.checkpointId, task.workspacePath, filePath);
  }
  if (decision === "accepted" && !reviewTaskSecurity(state, task, task.workspacePath)) return service.updateAgentState(projectId, state);
  change.review = decision;
  if (state.rollback.checkpointId === task.checkpointId) {
    state.changes = changes.map((item) => ({ ...item }));
  }
  state.logs.push(log("INFO", `${decision === "accepted" ? "已接受" : "已拒绝并恢复"}文件：${filePath}`));
  const pending = changes.filter((item) => item.review === "pending");
  if (pending.length > 0) {
    if (decision === "rejected" && !reviewTaskSecurity(state, task, task.workspacePath)) return service.updateAgentState(projectId, state);
    task.detail = `文件审阅中：剩余 ${pending.length} 项`;
    return service.updateAgentState(projectId, state);
  }
  if (changes.some((item) => item.review === "rejected") && task.workspacePath) {
    const project = service.get(projectId);
    if (!project) return undefined;
    if (!reviewTaskSecurity(state, task, task.workspacePath)) return service.updateAgentState(projectId, state);
    const settings = service.settingsForProject(project);
    const signal = new AbortController().signal;
    const validationResults = [] as Awaited<ReturnType<typeof runValidation>>[];
    for (const validationConfig of validationCommandsForTask(settings, task.workspacePath, task.verificationRequirements)) validationResults.push(await runValidation(validationConfig.kind, validationConfig.command, task.workspacePath, signal, undefined, task.acceptanceCriteria, task.id, validationAcceptanceContext(projectId, task)));
    task.validations = validationResults.map((item) => item.validation);
    task.tests = validationResults.find((item) => item.validation.kind === "test")?.tests || { passed: 0, failed: 0, skipped: 0, coverage: 0 };
    state.validations = task.validations;
    state.tests = task.tests;
    state.logs.push(...validationResults.flatMap((item) => item.logs));
    if (!reviewTaskSecurity(state, task, task.workspacePath)) return service.updateAgentState(projectId, state);
    const rejectedFiles = changes.filter((item) => item.review === "rejected").map((item) => item.path);
    if (validationResults.some((item) => !item.ok)) {
      task.resumeFrom = "implementation";
      task.status = "failed"; task.progress = 100; task.detail = "部分文件已拒绝，恢复后验证失败，需要重新执行任务";
      appendRepairLedgerEntry(taskRepairLedgerPath(task.workspacePath), {
        stage: "task-review",
        taskId: task.id,
        code: "USER_FILE_REJECTED",
        summary: `用户拒绝了文件变更：${rejectedFiles.join("、")}；${task.detail}`,
        modifiedFiles: changes.map((item) => item.path)
      });
      state.timeline.unshift(event("red", "审阅后验证失败", task.title));
      return service.updateAgentState(projectId, state);
    }
    task.resumeFrom = "implementation";
    task.status = "failed"; task.progress = 100; task.detail = "部分文件已拒绝，需要重新执行任务";
    appendRepairLedgerEntry(taskRepairLedgerPath(task.workspacePath), {
      stage: "task-review",
      taskId: task.id,
      code: "USER_FILE_REJECTED",
      summary: `用户拒绝了文件变更：${rejectedFiles.join("、")}；${task.detail}`,
      modifiedFiles: changes.map((item) => item.path)
    });
    state.timeline.unshift(event("orange", "文件被拒绝", task.title));
    return service.updateAgentState(projectId, state);
  }
  if (task.prototypeReview?.overall === "failed") {
    task.resumeFrom = "implementation";
    task.status = "failed";
    task.progress = 100;
    task.detail = "文件已审阅，但原型一致性检查失败，需要重新执行任务";
    if (task.workspacePath) {
      appendRepairLedgerEntry(taskRepairLedgerPath(task.workspacePath), {
        stage: "task-review",
        taskId: task.id,
        code: "PROTOTYPE_REVIEW_FAILED",
        summary: (task.prototypeReview.issues || []).slice(0, 4).join("；") || task.detail,
        modifiedFiles: changes.map((item) => item.path)
      });
    }
    state.timeline.unshift(event("red", "原型一致性检查阻止完成", task.title));
    return service.updateAgentState(projectId, state);
  }
  task.resumeFrom = undefined; task.status = "done"; task.progress = 100; task.detail = changes.length > 0 ? "文件变更已全部审阅，任务完成" : "任务未产生文件变更，验证通过";
  state.timeline.unshift(event("green", "文件审阅完成", task.title));
  const project = service.get(projectId);
  if (project) {
    tryCaptureTaskEvolutionSample(projectId, project, task, task.workspacePath);
    tryRecordTaskBenchmarkRun(project, task);
  }
  return service.updateAgentState(projectId, state);
}

function tryRecordTaskBenchmarkRun(project: Parameters<typeof buildTaskBenchmarkRun>[0], task: AgentState["tasks"][number]) {
  if (task.status !== "done" && task.status !== "failed") return;
  try {
    const runsPath = evolutionBenchmarkRunsPath();
    // Never write Vitest telemetry into the workspace repo's real .specpilot directory.
    if (process.env.VITEST && resolve(runsPath).startsWith(resolve(import.meta.dirname, "../../.specpilot"))) {
      return;
    }
    const samples = readEvolutionSamples(evolutionSamplesPath());
    const run = buildTaskBenchmarkRun(project, task, samples);
    appendEvolutionBenchmarkRun(runsPath, run);
  } catch { /* benchmark telemetry is non-blocking */ }
}

function tryCaptureTaskEvolutionSample(projectId: string, project: { name: string; analysis?: { projectKind?: string; deliveryProfile?: { capabilities?: string[] } } }, task: AgentState["tasks"][number], workspacePath?: string) {
  if (!workspacePath || task.verificationStatus !== "passed") return;
  try {
    const ledger = readRepairLedger(taskRepairLedgerPath(workspacePath));
    const taskLedger = { ...ledger, entries: ledger.entries.filter((entry) => entry.taskId === task.id) };
    if (taskLedger.entries.length >= 2 || taskLedger.entries.some((e) => e.code === "USER_FILE_REJECTED")) {
      recordEvolutionSample(evolutionSamplesPath(), {
        projectId,
        projectName: project.name,
        targetKind: "task",
        targetIdentifier: task.id,
        source: taskLedger.entries.some((e) => e.code === "USER_FILE_REJECTED") ? "review-file-rejection" : "multi-attempt-repair",
        repairAttempts: Math.max(1, taskLedger.entries.length),
        initialErrors: taskLedger.entries.map((e) => `${e.stage}: ${e.summary}`),
        resolvedDiffSummary: (task.changes || []).map((c) => c.path),
        context: {
          skillName: "fullstack-implementation",
          projectKind: project.analysis?.projectKind,
          capabilities: project.analysis?.deliveryProfile?.capabilities
        }
      });
      const samples = readEvolutionSamples(evolutionSamplesPath());
      const proposals = distillRuleProposals(samples);
      saveEvolutionProposals(evolutionProposalsPath(), proposals);
    }
  } catch { /* evolution capture is non-blocking */ }
}

export function rollbackAgentWorkspace(service: ProjectService, projectId: string): AgentState | undefined {
  const state = service.agentStatus(projectId);
  if (!state?.rollback.canRollback || !state.rollback.checkpointId || !state.rollback.workspacePath) return state;
  const restoredFiles = restoreWorkspaceCheckpoint(projectId, state.rollback.checkpointId, state.rollback.workspacePath);
  const task = state.tasks.find((item) => item.checkpointId === state.rollback.checkpointId);
  if (task) {
    task.changes?.forEach((change) => { change.review = "rejected"; });
    task.validations = undefined;
    task.tests = undefined;
    task.prototypeReview = undefined;
    task.securityReview = undefined;
    task.verificationStatus = "pending";
    task.resumeFrom = "implementation";
    task.status = "cancelled";
    task.progress = 100;
    task.detail = "工作区已恢复到执行前状态，可重新执行任务";
  }
  state.changes = [];
  state.validations = [];
  state.tests = emptyTests();
  state.rollback = { ...state.rollback, canRollback: false, checkedAt: time() };
  state.timeline.unshift({ id: `event_${Date.now()}`, color: "orange", title: "工作区已回滚", detail: `已恢复 ${restoredFiles} 个检查点文件`, time: time() });
  state.logs.push(log("INFO", `工作区已恢复到 ${state.rollback.version}${task ? `，任务已转为可重新执行：${task.title}` : ""}`));
  return service.updateAgentState(projectId, state);
}

function throwIfCancelled(signal: AbortSignal) {
  if (signal.aborted) throw new ProviderRuntimeError("AGENT_CANCELLED", "用户已取消 Agent 执行");
}

function setTaskExecutionStage(task: AgentState["tasks"][number], stage: AgentExecutionStage, timeoutMs: number) {
  const now = new Date();
  task.executionStage = stage;
  task.stageStartedAt = now.toISOString();
  task.lastActivityAt = now.toISOString();
  task.lastHeartbeatAt = now.toISOString();
  task.deadlineAt = new Date(now.getTime() + timeoutMs).toISOString();
}

function taskExecutionFailure(error: unknown, stage: AgentExecutionStage) {
  return {
    code: error instanceof ProviderRuntimeError ? error.code : "AGENT_EXECUTION_FAILED",
    stage,
    message: compactProviderFailureMessage(error instanceof Error ? error.message : "执行失败", "执行失败"),
    occurredAt: new Date().toISOString()
  };
}

function time() { return new Date().toLocaleTimeString("zh-CN", { hour12: false }).slice(0, 8); }
function log(level: "INFO" | "WARN", message: string) { return `[${time()}] ${level} ${message}`; }
function event(color: "green" | "blue" | "orange" | "red", title: string, detail: string) { return { id: `event_${Date.now()}_${Math.random()}`, color, title, detail, time: time() } as const; }

function validationLabel(kind: ValidationResult["kind"]) {
  return kind === "test" ? "测试" : kind === "lint" ? "Lint" : kind === "typecheck" ? "类型检查" : "构建";
}

function resumeStageLabel(stage: AgentResumeStage) { return stage === "implementation" ? "Agent 实现阶段" : validationLabel(stage); }
function emptyTests() { return { passed: 0, failed: 0, skipped: 0, coverage: 0 }; }
function prototypeReviewLabel(status: NonNullable<AgentState["tasks"][number]["prototypeReview"]>["overall"]) { return status === "passed" ? "通过" : status === "attention" ? "需关注" : "失败"; }
export function verificationStatus(validations: ValidationResult[], prototypeStatus?: "passed" | "attention" | "failed", acceptanceCriteria: string[] = [], acceptanceEvidenceMatrix?: AgentState["tasks"][number]["acceptanceEvidenceMatrix"], runtimeContext?: { taskId: string; results: ProjectRuntimeCheckResult[] }) {
  validations = validations.filter((validation) => validation.evidenceScope !== "prototype");
  if (validations.some((validation) => validation.status === "failed") || prototypeStatus === "failed") return "failed" as const;
  const requirementEvidenceComplete = acceptanceCriteria.every((criterion, index) => {
    if (acceptanceCriterionCategory(criterion) !== "requirement") return true;
    const id = acceptanceCriterionId(index);
    const runtimeKinds = runtimeContext?.results
      .filter((result) => {
        if (result.status !== "passed") return false;
        // `expectedAcceptanceCriterionRefs` is only the plan for what a check
        // was supposed to prove. It is not evidence: a generic HTTP 200 or a
        // zero exit code must not certify a business requirement. Only an
        // explicit marker emitted by the target/check adapter can complete
        // the requirement.
        return result.acceptanceCriterionRefs?.includes(acceptanceCriterionRef(runtimeContext.taskId, id));
      })
      .map((result) => result.kind) || [];
    const evidenceKinds = [...new Set([...validations.flatMap((validation) => validationEvidenceKinds(validation, id)), ...runtimeKinds])];
    return requiredTaskEvidenceKinds(criterion, id, acceptanceEvidenceMatrix).every((kind) => evidenceKinds.includes(kind));
  });
  const skippedRequiredValidation = validations.some((validation) => validation.status === "skipped" && acceptanceCriteria.some((criterion, index) => requiredTaskEvidenceKinds(criterion, acceptanceCriterionId(index), acceptanceEvidenceMatrix).includes(validation.kind)));
  if (skippedRequiredValidation || !requirementEvidenceComplete) return "gaps" as const;
  return "passed" as const;
}

function runtimeVerificationContext(taskId: string, runtime?: AgentState["runtime"]) {
  return { taskId, results: runtime?.staleChecks ? [] : runtime?.checks?.results || [] };
}

async function runValidation(kind: ValidationResult["kind"], command: string, cwd: string, signal: AbortSignal, onLog?: (entry: string) => void, acceptanceCriteria: string[] = [], taskId?: string, acceptanceContext?: ValidationResult["acceptanceContext"]) {
  if (!command.trim()) return { ok: true, logs: [], tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 }, validation: { kind, command, status: "skipped" as const, output: [] } };
  try {
    throwIfCancelled(signal);
    const result = await runProcess("sh", validationShellArguments(command), cwd, AGENT_VALIDATION_TIMEOUT_MS, signal, isolatedProjectEnvironment(), (stream, line) => {
      if (line.trim()) onLog?.(formatProcessLog(stream, line));
    }, undefined, undefined, executionSandboxModeFromEnvironment());
    if (result.code !== 0) throw Object.assign(new Error(`验证命令退出码 ${result.code}`), { stdout: result.stdout, stderr: result.stderr });
    const output = `${result.stdout}\n${result.stderr}`;
    const lines = output.split("\n").filter(Boolean).slice(-30);
    const acceptanceEvidence = coveredAcceptanceEvidence(output, acceptanceCriteria, taskId);
    const acceptanceCriterionIds = [...new Set([
      ...coveredAcceptanceCriterionIds(output, kind, acceptanceCriteria, taskId),
      // A syntax/build command usually emits no AC marker. When the frozen
      // task line explicitly names that command, bind its deterministic result
      // to the criterion instead of leaving a false evidence gap.
      ...acceptanceCriteria.flatMap((criterion, index) => criterion.includes(command.trim()) ? [acceptanceCriterionId(index)] : [])
    ])];
    return { ok: true, logs: onLog ? [] : validationLogs(output), tests: parseTests(output, true), validation: { evidenceScope: "implementation" as const, kind, command, status: "passed" as const, output: lines, acceptanceCriterionIds, ...(acceptanceEvidence.length ? { acceptanceEvidence } : {}), ...(acceptanceContext ? { acceptanceContext } : {}) } };
  } catch (error) {
    if (signal.aborted || error instanceof ProviderRuntimeError && error.code === "AGENT_CANCELLED") throw error;
    const value = error as Error & { stdout?: string; stderr?: string };
    const output = `${value.stdout || ""}\n${value.stderr || value.message}`;
    const lines = output.split("\n").filter(Boolean).slice(-30);
    return { ok: false, logs: onLog ? [] : validationLogs(output, true), tests: parseTests(output, false), validation: { kind, command, status: "failed" as const, output: lines } };
  }
}

export function coveredAcceptanceCriterionIds(output: string, kind: ValidationResult["kind"], criteria: string[], taskId?: string) {
  const valid = new Set(criteria.map((_, index) => acceptanceCriterionId(index)));
  const qualifiedTypedMarkers = [...output.matchAll(/\b(task_[a-z0-9_-]+):(AC-\d{2}):([a-z][a-z0-9_-]*)\b/gi)];
  const localTypedMarkers = [...output.matchAll(/\bspecpilot:(AC-\d{2}):([a-z][a-z0-9_-]*):([a-f0-9]{8})\b/gi)];
  const markers = [...output.matchAll(/\b(?:(task_[a-z0-9_-]+):)?(AC-\d{2})\b(?!:[a-z0-9_-])/gi)];
  const scopedIds = new Set([
    ...markers.filter((match) => match[1]).map((match) => match[2].toUpperCase()),
    ...qualifiedTypedMarkers.map((match) => match[2].toUpperCase()),
    ...localTypedMarkers.map((match) => match[1].toUpperCase())
  ]);
  // A task-qualified marker takes precedence over legacy bare markers for the same AC.
  const explicit = [
    ...qualifiedTypedMarkers
      .filter((match) => match[1] === taskId && isAcceptanceEvidenceKind(match[3]))
      .map((match) => match[2].toUpperCase()),
    ...localTypedMarkers
      .filter((match) => taskId && isValidationMarkerKind(match[2]) && isCurrentCriterionFingerprint(match[1], match[3], criteria))
      .map((match) => match[1].toUpperCase()),
    ...markers
      .filter((match) => match[1] ? match[1] === taskId : !scopedIds.has(match[2].toUpperCase()))
      .map((match) => match[2].toUpperCase())
  ].filter((id) => valid.has(id));
  const system = criteria.flatMap((criterion, index) => requiredValidationKinds(criterion).includes(kind) ? [acceptanceCriterionId(index)] : []);
  return [...new Set([...explicit, ...system])].sort();
}

export function coveredAcceptanceEvidence(output: string, criteria: string[], taskId?: string): NonNullable<ValidationResult["acceptanceEvidence"]> {
  if (!taskId) return [];
  const valid = new Set(criteria.map((_, index) => acceptanceCriterionId(index)));
  const byCriterion = new Map<string, Set<"page" | "browser" | "api" | "database">>();
  const markers = [
    ...[...output.matchAll(/\b(task_[a-z0-9_-]+):(AC-\d{2}):([a-z][a-z0-9_-]*)\b/gi)]
      .filter((match) => match[1] === taskId)
      .map((match) => ({ criterionId: match[2].toUpperCase(), kind: match[3] })),
    ...[...output.matchAll(/\bspecpilot:(AC-\d{2}):([a-z][a-z0-9_-]*):([a-f0-9]{8})\b/gi)]
      .filter((match) => isCurrentCriterionFingerprint(match[1], match[3], criteria))
      .map((match) => ({ criterionId: match[1].toUpperCase(), kind: match[2] }))
  ];
  for (const marker of markers) {
    if (!valid.has(marker.criterionId) || !isAcceptanceEvidenceKind(marker.kind)) continue;
    const evidenceKinds = byCriterion.get(marker.criterionId) || new Set();
    evidenceKinds.add(marker.kind.toLowerCase() as "page" | "browser" | "api" | "database");
    byCriterion.set(marker.criterionId, evidenceKinds);
  }
  return [...byCriterion.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([criterionId, evidenceKinds]) => ({ criterionId, evidenceKinds: [...evidenceKinds].sort() }));
}

function isCurrentCriterionFingerprint(criterionId: string, fingerprint: string, criteria: string[]) {
  const index = Number(criterionId.slice(3)) - 1;
  return index >= 0 && index < criteria.length && acceptanceCriterionFingerprint(criteria[index]) === fingerprint.toLowerCase();
}

function isAcceptanceEvidenceKind(value: string): value is "page" | "browser" | "api" | "database" {
  return ["page", "browser", "api", "database"].includes(value.toLowerCase());
}

/**
 * A typed provider marker can describe either runtime evidence (page/browser/
 * api/database) or the validation that produced it (test/build/lint/typecheck).
 * The former is also persisted in acceptanceEvidence; the latter still needs
 * to count toward acceptanceCriterionIds or verificationStatus will report a
 * false gap when a test emits a fingerprinted `:test:` marker.
 */
function isValidationMarkerKind(value: string) {
  return ["test", "build", "lint", "typecheck", "page", "browser", "api", "database"].includes(value.toLowerCase());
}

export function validationShellArguments(command: string) { return ["-c", command]; }

function validationLogs(output: string, warn = false) { return output.split("\n").filter(Boolean).slice(-30).map((line) => log(warn ? "WARN" : "INFO", line)); }
function formatProcessLog(stream: "stdout" | "stderr", line: string) { return log(stream === "stderr" ? "WARN" : "INFO", line); }
function parseTests(output: string, ok: boolean) {
  const passed = Number(output.match(/(?:Tests?|passed)\s*[: ]\s*(\d+)/i)?.[1] || output.match(/(\d+)\s+passed/i)?.[1] || (ok ? 1 : 0));
  const failed = Number(output.match(/(?:failed|failures?)\s*[: ]\s*(\d+)/i)?.[1] || output.match(/(\d+)\s+failed/i)?.[1] || (ok ? 0 : 1));
  const skipped = Number(output.match(/(?:skipped|skip)\s*[: ]\s*(\d+)/i)?.[1] || 0);
  const coverage = Number(output.match(/(?:coverage|all files)[^\d]*(\d+(?:\.\d+)?)%/i)?.[1] || 0);
  return { passed, failed, skipped, coverage };
}
