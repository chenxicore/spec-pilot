import { describe, expect, it } from "vitest";
import type { AgentTask, AgentTaskStats } from "./types";
import { agentQueueGate, nextRunnableAgentTask } from "./agent-task-readiness";

function task(id: string, fields: Partial<AgentTask> = {}): AgentTask {
  return { id, title: id, agent: "Test", status: "queued", progress: 0, detail: "", ...fields };
}

describe("implementation dependency readiness", () => {
  it("requires every dependency to have current passed verification", () => {
    const first = task("first", { status: "done", verificationStatus: "passed" });
    const second = task("second", { status: "done", verificationStatus: "gaps" });
    const dependent = task("dependent", { dependsOnTaskIds: [first.id, second.id] });
    expect(nextRunnableAgentTask([first, second, dependent])).toBeUndefined();
    second.verificationStatus = "passed";
    expect(nextRunnableAgentTask([first, second, dependent])).toBe(dependent);
    first.stale = { staleAt: "now", revisionId: "new", reason: "scope changed" };
    expect(nextRunnableAgentTask([first, second, dependent])).toBeUndefined();
  });

  it("keeps unknown dependencies blocked and lets unrelated work remain selectable", () => {
    const dependent = task("dependent", { dependsOnTaskIds: ["missing"] });
    const independent = task("independent");
    expect(nextRunnableAgentTask([dependent])).toBeUndefined();
    expect(nextRunnableAgentTask([dependent, independent])).toBe(independent);
  });

  it.each(["running", "awaiting-review"] as const)("waits while a task is %s even through the direct runner", (status) => {
    expect(nextRunnableAgentTask([task("prior", { status }), task("next")])).toBeUndefined();
  });

  it("does not run a stale queued task", () => {
    expect(nextRunnableAgentTask([task("old", { stale: { staleAt: "now", revisionId: "new", reason: "requirements changed" } })])).toBeUndefined();
  });

  it("never substitutes another runnable task for a requested id", () => {
    const tasks = [task("B"), task("A", { status: "failed" })];
    expect(agentQueueGate(tasks, { targetTaskId: "A" })).toMatchObject({ kind: "ready", taskId: "A" });
    expect(nextRunnableAgentTask(tasks, "A")).toBeUndefined();
    tasks[1].status = "queued";
    expect(nextRunnableAgentTask(tasks, "A")?.id).toBe("A");
    expect(nextRunnableAgentTask(tasks, "missing")).toBeUndefined();
    tasks[1].dependsOnTaskIds = ["B"];
    expect(agentQueueGate(tasks, { targetTaskId: "A" })).toMatchObject({ kind: "dependency", taskId: "B" });
    expect(nextRunnableAgentTask(tasks, "A")).toBeUndefined();
  });

  it("distinguishes a partial task window from proof that a dependency failed", () => {
    const tasks = [task("A", { dependsOnTaskIds: ["older"] })];
    const stats: AgentTaskStats = { total: 3, progressTotal: 100, changeTotal: 0, validations: [],
      status: { running: 0, "awaiting-review": 0, failed: 0, cancelled: 0, interrupted: 0, done: 2, queued: 1 } };
    expect(agentQueueGate(tasks, { stats }).kind).toBe("unknown");
    expect(agentQueueGate(tasks).kind).toBe("dependency");
    stats.status["awaiting-review"] = 1;
    expect(agentQueueGate(tasks, { stats }).kind).toBe("review");
    stats.status.running = 1;
    expect(agentQueueGate(tasks, { stats }).kind).toBe("running");
  });
});
