import type { AgentTask, AgentTaskStats } from "./types";

type QueueGateKind = "running" | "review" | "ready" | "stale" | "dependency" | "empty" | "unavailable" | "unknown";
export type AgentQueueGate = { kind: QueueGateKind; taskId?: string; message: string };

/** A task window may omit dependencies and earlier tasks. Only the full queue can confirm those cases. */
export function agentQueueGate(
  tasks: AgentTask[],
  { targetTaskId, stats }: { targetTaskId?: string; stats?: AgentTaskStats } = {}
): AgentQueueGate {
  const running = tasks.find(task => task.status === "running");
  if (running || stats?.status.running) return { kind: "running", taskId: running?.id, message: "请等待当前任务结束后再执行。" };
  const review = tasks.find(task => task.status === "awaiting-review");
  if (review || stats?.status["awaiting-review"]) return { kind: "review", taskId: review?.id, message: "请先审阅当前任务的文件变更，再继续执行。" };

  const partial = Boolean(stats && stats.total > tasks.length);
  const unknown: AgentQueueGate = { kind: "unknown", message: "需要核对完整队列与前置任务状态。" };
  const byId = new Map(tasks.map(task => [task.id, task]));
  const target = targetTaskId ? byId.get(targetTaskId) : undefined;
  if (targetTaskId && !target) return partial ? unknown : { kind: "unavailable", message: "指定任务不存在。" };
  if (target && !["failed", "cancelled", "interrupted", "queued"].includes(target.status)) {
    return { kind: "unavailable", taskId: target.id, message: "当前任务状态不支持重新执行。" };
  }
  const queued = tasks.filter(task => task.status === "queued");
  const candidates = target ? [target] : queued;
  let missingDependency = false;
  let blocked: AgentQueueGate | undefined;
  for (const task of candidates) {
    if (task.stale) {
      blocked ||= { kind: "stale", taskId: task.id, message: "当前任务的上下文已过期，请根据最新任务包重新创建。" };
      continue;
    }
    const dependencyId = (task.dependsOnTaskIds || []).find(id => {
      const dependency = byId.get(id);
      return !dependency || dependency.status !== "done" || dependency.verificationStatus !== "passed" || dependency.stale;
    });
    if (!dependencyId) return { kind: "ready", taskId: task.id, message: "任务已就绪，可以执行。" };
    const dependency = byId.get(dependencyId);
    missingDependency ||= !dependency;
    blocked ||= { kind: "dependency", taskId: dependency?.id || task.id,
      message: `前置任务「${dependency?.title || dependencyId}」尚未通过当前验收，请先补齐证据或重新验证。` };
  }
  if (partial && (missingDependency || (!target && stats!.status.queued > queued.length))) return unknown;
  return blocked || { kind: "empty", message: "当前没有待执行任务。" };
}

/** Execution only accepts queued work, even when an exact id is supplied. */
export function nextRunnableAgentTask(tasks: AgentTask[], targetTaskId?: string) {
  const gate = agentQueueGate(tasks, { targetTaskId });
  return gate.kind === "ready" ? tasks.find(task => task.id === gate.taskId && task.status === "queued") : undefined;
}

export function agentRetryStage(task: AgentTask) {
  if (task.securityReview?.status === "failed") return "implementation";
  const reviewsExistingChanges = task.resumeFrom === "implementation" && task.prototypeArtifact && !task.prototypeReview &&
    task.changes?.length && task.validations?.length && task.validations.every(validation => validation.status !== "failed");
  return reviewsExistingChanges ? "build" : task.resumeFrom || "implementation";
}
