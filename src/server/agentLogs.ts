import type { AgentLogPage, AgentLogSearchResponse, AgentState, AgentTask, AgentTaskPage, AgentTaskQueryFilter, AgentTaskStats, FileChange, MaterialSnapshot, PrototypeArtifact, ValidationResult, WorkflowSkillSnapshot } from "../domain/project/types";
import { compactProviderFailureMessage, isProviderUnavailableMessage } from "../domain/project/agentFailure";

export const AGENT_LOG_PAGE_SIZE = 80;
export const AGENT_LOG_MAX_ENTRIES = 5000;
export const AGENT_LOG_MAX_LINE_LENGTH = 4000;
export const AGENT_CHECKPOINT_LOG_ENTRIES = 200;
export const AGENT_TIMELINE_MAX_ENTRIES = 500;
export const AGENT_TASK_PAGE_SIZE = 20;

function materialSnapshotMetadata(material: MaterialSnapshot): MaterialSnapshot {
  return { ...material, content: undefined, officialFiles: material.officialFiles?.map((file) => ({ ...file, content: "" })) };
}

function prototypeArtifactMetadata(artifact?: PrototypeArtifact): PrototypeArtifact | undefined {
  if (!artifact) return undefined;
  return {
    kind: artifact.kind,
    contractVersion: artifact.contractVersion,
    entryPath: artifact.entryPath,
    files: artifact.files.map(({ path, mimeType, encoding }) => ({ path, mimeType, encoding, content: "" })),
    interactions: structuredClone(artifact.interactions || []),
    generatedAt: artifact.generatedAt
  };
}

function workflowMetadata(workflow?: WorkflowSkillSnapshot): WorkflowSkillSnapshot | undefined {
  return workflow ? { ...workflow, instructions: "", references: [] } : undefined;
}

function changeMetadata(change: FileChange): FileChange { return { ...change, diff: "" }; }
function validationMetadata(validation: ValidationResult): ValidationResult { return { ...validation, output: [] }; }

function taskStats(tasks: AgentTask[]): AgentTaskStats {
  const status: AgentTaskStats["status"] = { running: 0, queued: 0, "awaiting-review": 0, done: 0, failed: 0, cancelled: 0, interrupted: 0 };
  tasks.forEach((task) => { status[task.status] += 1; });
  const currentTasks = tasks.filter((task) => !task.stale);
  const validations = (["test", "lint", "typecheck", "build"] as ValidationResult["kind"][]).flatMap((kind) => {
    const evidence = currentTasks.flatMap((task) => (task.validations || []).filter((item) => !item.stale && item.kind === kind).map((validation) => ({ task, validation })));
    if (!evidence.length) return [];
    const preferred = evidence.find(({ validation }) => validation.status === "failed") || evidence.find(({ validation }) => validation.status === "skipped") || evidence[0];
    return [{ kind, passed: evidence.filter(({ validation }) => validation.status === "passed").length, failed: evidence.filter(({ validation }) => validation.status === "failed").length, skipped: evidence.filter(({ validation }) => validation.status === "skipped").length, evidenceTaskId: preferred.task.id, evidence: validationMetadata(preferred.validation) }];
  });
  return { total: tasks.length, progressTotal: tasks.reduce((sum, task) => sum + task.progress, 0), changeTotal: tasks.reduce((sum, task) => sum + (task.changes?.length || 0), 0), status, validations };
}

function taskMetadata(task: AgentTask, detail: boolean): AgentTask {
  const snapshot = structuredClone({ ...task,
    materialSnapshots: task.materialSnapshots?.map(materialSnapshotMetadata),
    prototypeArtifact: prototypeArtifactMetadata(task.prototypeArtifact),
    workflow: workflowMetadata(task.workflow), implementationContext: undefined,
    changes: task.changes?.map(changeMetadata),
    validations: detail ? task.validations : task.validations?.map(validationMetadata)
  });
  if (snapshot.failure) {
    if (snapshot.failure.code === "AGENT_EXECUTION_FAILED" && isProviderUnavailableMessage(snapshot.failure.message)) snapshot.failure.code = "AGENT_PROVIDER_UNAVAILABLE";
    snapshot.failure.message = compactProviderFailureMessage(snapshot.failure.message);
  }
  if (snapshot.detail) snapshot.detail = compactProviderFailureMessage(snapshot.detail, snapshot.detail);
  return snapshot;
}

export function trimAgentLogs(state: AgentState, maxEntries = AGENT_LOG_MAX_ENTRIES) {
  state.logOffset ||= 0;
  state.timeline = (state.timeline || []).slice(0, AGENT_TIMELINE_MAX_ENTRIES);
  state.logs = (state.logs || []).map((entry) => entry.length > AGENT_LOG_MAX_LINE_LENGTH ? `${entry.slice(0, AGENT_LOG_MAX_LINE_LENGTH)}…（日志已截断）` : entry);
  if (state.logs.length <= maxEntries) return state;
  const removed = state.logs.length - maxEntries;
  state.logs = state.logs.slice(removed);
  state.logOffset += removed;
  return state;
}

export function agentStateWindow(state: AgentState, limit = AGENT_LOG_PAGE_SIZE, taskLimit = AGENT_TASK_PAGE_SIZE, includeTaskId?: string): AgentState {
  const snapshot = { ...state, tasks: [],
    timeline: structuredClone(state.timeline), logs: [...state.logs],
    tests: structuredClone(state.tests), rollback: structuredClone(state.rollback),
    changes: state.changes.map(changeMetadata), validations: state.validations.map(validationMetadata)
  } as AgentState;
  const stats = taskStats(state.tasks);
  const recentTasks = state.tasks.slice(0, taskLimit);
  const pinnedTaskIds = new Set([includeTaskId, ...state.tasks.filter((task) => ["running", "awaiting-review"].includes(task.status)).map((task) => task.id), ...stats.validations.flatMap((validation) => validation.evidenceTaskId ? [validation.evidenceTaskId] : []), state.tasks.find((task) => task.prototypeArtifact)?.id].filter((id): id is string => Boolean(id)));
  const includedTaskIds = new Set([...recentTasks.map((task) => task.id), ...pinnedTaskIds]);
  snapshot.tasks = state.tasks.filter((task) => includedTaskIds.has(task.id)).map((task) => taskMetadata(task, false));
  snapshot.taskStats = stats;
  snapshot.taskNextCursor = recentTasks.at(-1)?.id;
  snapshot.hasMoreTasks = recentTasks.length < state.tasks.length;
  snapshot.changes = snapshot.changes.map(changeMetadata);
  snapshot.validations = snapshot.validations.map(validationMetadata);
  snapshot.timeline.forEach((item) => { item.detail = compactProviderFailureMessage(item.detail, item.detail); });
  const retainedFrom = snapshot.logOffset || 0;
  const total = retainedFrom + snapshot.logs.length;
  const start = Math.max(retainedFrom, total - limit);
  snapshot.logs = snapshot.logs.slice(start - retainedFrom);
  snapshot.logStart = start;
  snapshot.logTotal = total;
  snapshot.hasEarlierLogs = start > retainedFrom;
  return structuredClone(snapshot);
}

function taskMatchesQuery(task: AgentTask, filter: AgentTaskQueryFilter, query: string) {
  const statusMatches = filter === "all" || filter === "running" && task.status === "running" || filter === "review" && task.status === "awaiting-review" || filter === "attention" && ["failed", "interrupted", "cancelled"].includes(task.status) || filter === "queued" && task.status === "queued" || filter === "done" && task.status === "done";
  return statusMatches && (!query || task.title.toLocaleLowerCase().includes(query));
}

export function agentTaskPage(state: AgentState, after?: string, limit = AGENT_TASK_PAGE_SIZE, filter: AgentTaskQueryFilter = "all", query = ""): AgentTaskPage | undefined {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const matchingTasks = state.tasks.filter((task) => taskMatchesQuery(task, filter, normalizedQuery));
  const start = after ? matchingTasks.findIndex((task) => task.id === after) + 1 : 0;
  if (after && start === 0) return undefined;
  const tasks = matchingTasks.slice(start, start + limit);
  const end = start + tasks.length;
  return { tasks: tasks.map((task) => taskMetadata(task, false)), total: matchingTasks.length, nextCursor: tasks.at(-1)?.id, hasMore: end < matchingTasks.length };
}

export function agentTaskView(state: AgentState, taskId: string): AgentTask | undefined {
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) return undefined;
  const snapshot = taskMetadata(task, true);
  // File metadata and diffs are fetched separately; task detail stays small.
  snapshot.changes = undefined;
  snapshot.validations = task.validations?.map(validationMetadata);
  return snapshot;
}

export function agentTaskChanges(state: AgentState, taskId: string): FileChange[] | undefined {
  const task = state.tasks.find((item) => item.id === taskId);
  return task ? (task.changes || []).map(changeMetadata) : undefined;
}

export function agentTaskValidations(state: AgentState, taskId: string): ValidationResult[] | undefined {
  const task = state.tasks.find((item) => item.id === taskId);
  return task ? structuredClone(task.validations || []) : undefined;
}

export function agentTaskChange(state: AgentState, taskId: string, filePath: string): FileChange | undefined {
  const task = state.tasks.find((item) => item.id === taskId);
  const change = task?.changes?.find((item) => item.path === filePath);
  return change ? structuredClone(change) : undefined;
}

export function agentLogPage(state: AgentState, before?: number, limit = AGENT_LOG_PAGE_SIZE): AgentLogPage {
  const retainedFrom = state.logOffset || 0;
  const total = retainedFrom + state.logs.length;
  const end = Math.min(Math.max(before ?? total, retainedFrom), total);
  const start = Math.max(retainedFrom, end - limit);
  return { logs: state.logs.slice(start - retainedFrom, end - retainedFrom), start, end, total, retainedFrom, hasMore: start > retainedFrom };
}

export function searchAgentLogs(state: AgentState, query: string, limit = 50): AgentLogSearchResponse {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const retainedFrom = state.logOffset || 0;
  const total = retainedFrom + state.logs.length;
  if (!normalizedQuery) return { query: query.trim(), results: [], total, retainedFrom };
  const results: AgentLogSearchResponse["results"] = [];
  state.logs.forEach((log, index) => {
    if (results.length >= limit || !log.toLocaleLowerCase().includes(normalizedQuery)) return;
    results.push({ position: retainedFrom + index, log });
  });
  return { query: query.trim(), results, total, retainedFrom };
}
