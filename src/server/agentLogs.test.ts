import { describe, expect, it } from "vitest";
import { AGENT_TIMELINE_MAX_ENTRIES, agentStateWindow, agentTaskPage, agentTaskChanges, agentTaskValidations, agentTaskView, trimAgentLogs } from "./agentLogs";
import type { AgentState } from "../domain/project/types";

function stateWithTimeline(count: number): AgentState {
  return {
    projectId: "project_test",
    tasks: [],
    timeline: Array.from({ length: count }, (_, index) => ({ id: `event_${index}`, color: "blue" as const, title: `事件 ${index}`, detail: "测试", time: "12:00" })),
    logs: [],
    tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 },
    validations: [],
    changes: [],
    rollback: { version: "—", checkedAt: "—", canRollback: false }
  };
}

describe("Agent execution history", () => {
  it("keeps the newest timeline events within the persisted limit", () => {
    const state = trimAgentLogs(stateWithTimeline(AGENT_TIMELINE_MAX_ENTRIES + 25));

    expect(state.timeline).toHaveLength(AGENT_TIMELINE_MAX_ENTRIES);
    expect(state.timeline[0].id).toBe("event_0");
    expect(state.timeline.at(-1)?.id).toBe(`event_${AGENT_TIMELINE_MAX_ENTRIES - 1}`);
  });

  it("keeps task status payloads compact without mutating persisted diagnostics or material snapshots", () => {
    const state = stateWithTimeline(1);
    state.tasks = [{
      id: "task_1",
      title: "失败任务",
      agent: "Codex",
      status: "failed",
      progress: 30,
      detail: `context ${"x".repeat(2000)}\nERROR: upstream request failed`,
      mode: "maintenance",
      reviewMode: "manual",
      verificationStatus: "failed",
      failure: { code: "AGENT_EXECUTION_FAILED", stage: "implementation", message: `context ${"x".repeat(2000)}\nERROR: upstream request failed`, occurredAt: new Date().toISOString() },
      materialSnapshots: [{ materialId: "material_1", version: 1, type: "document", label: "参考资料", content: "large body", capturedAt: new Date().toISOString(), officialFiles: [{ path: "spec.md", label: "规范", mimeType: "text/markdown", role: "spec", size: 10, content: "large file body" }] }]
    }];

    const window = agentStateWindow(state);

    expect(window.tasks[0].failure?.message).toBe("Provider 上游服务连接中断，自动重试后仍未恢复");
    expect(window.tasks[0].failure?.code).toBe("AGENT_PROVIDER_UNAVAILABLE");
    expect(window.tasks[0].detail).toBe("Provider 上游服务连接中断，自动重试后仍未恢复");
    expect(window.tasks[0].materialSnapshots?.[0].content).toBeUndefined();
    expect(window.tasks[0].materialSnapshots?.[0].officialFiles?.[0].content).toBe("");
    expect(state.tasks[0].failure?.message.length).toBeGreaterThan(2000);
    expect(state.tasks[0].materialSnapshots?.[0].content).toBe("large body");
  });

  it("keeps task detail free of diffs while exposing metadata through a dedicated endpoint", () => {
    const state = stateWithTimeline(1);
    state.tasks = [{ id: "task_diff", title: "变更", agent: "Codex", status: "done", progress: 100, detail: "完成", changes: [{ path: "src/app.ts", type: "modified", binary: false, diff: "+new", review: "pending" }] }];
    expect(agentTaskView(state, "task_diff")?.changes).toBeUndefined();
    expect(agentTaskChanges(state, "task_diff")).toEqual([{ path: "src/app.ts", type: "modified", binary: false, diff: "", review: "pending" }]);
  });

  it("keeps frozen prototype interactions in task metadata while stripping file bodies", () => {
    const state = stateWithTimeline(1);
    state.tasks = [{ id: "task_contract", title: "交互", agent: "Codex", status: "done", progress: 100, detail: "完成", prototypeArtifact: { kind: "html", contractVersion: 1, entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "large prototype" }], interactions: [{ id: "save", label: "保存", description: "保存表单", steps: [{ action: "click", selector: "#save" }], expected: { selector: "#status" } }], generatedAt: "now" } }];
    const detail = agentTaskView(state, "task_contract");
    expect(detail?.prototypeArtifact?.interactions).toEqual([expect.objectContaining({ id: "save" })]);
    expect(detail?.prototypeArtifact?.files[0].content).toBe("");
  });

  it("keeps validation output out of task detail and serves it separately", () => {
    const state = stateWithTimeline(1);
    state.tasks = [{ id: "task_validation", title: "验证", agent: "Codex", status: "done", progress: 100, detail: "完成", validations: [{ kind: "test", command: "pnpm test", status: "failed", output: ["large output"] }] }];
    expect(agentTaskView(state, "task_validation")?.validations?.[0].output).toEqual([]);
    expect(agentTaskValidations(state, "task_validation")?.[0].output).toEqual(["large output"]);
  });

  it("bounds the realtime task window while retaining active and evidence tasks", () => {
    const state = stateWithTimeline(1);
    state.tasks = Array.from({ length: 30 }, (_, index) => ({ id: `task_${index + 1}`, title: `任务 ${index + 1}`, agent: "Codex", status: "done" as const, progress: 100, detail: "完成" }));
    state.tasks[24] = { ...state.tasks[24], status: "running", progress: 50 };
    state.tasks[26] = { ...state.tasks[26], prototypeArtifact: { kind: "html", entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "large prototype" }], generatedAt: new Date().toISOString() } };
    state.tasks[28] = { ...state.tasks[28], validations: [{ kind: "test", command: "pnpm test", status: "failed", output: ["full output"] }] };

    const window = agentStateWindow(state);

    expect(window.taskStats).toEqual(expect.objectContaining({ total: 30, progressTotal: 2950, changeTotal: 0 }));
    expect(window.taskStats?.status).toEqual(expect.objectContaining({ running: 1, done: 29 }));
    expect(window.tasks).toHaveLength(23);
    expect(window.tasks.map((task) => task.id)).toEqual(expect.arrayContaining(["task_25", "task_27", "task_29"]));
    expect(window.tasks.find((task) => task.id === "task_29")?.validations?.[0].output).toEqual([]);
    expect(window.tasks.find((task) => task.id === "task_27")?.prototypeArtifact?.files[0].content).toBe("");
    expect(window.taskNextCursor).toBe("task_20");
    expect(window.hasMoreTasks).toBe(true);

    const page = agentTaskPage(state, window.taskNextCursor, 5)!;
    expect(page.tasks.map((task) => task.id)).toEqual(["task_21", "task_22", "task_23", "task_24", "task_25"]);
    expect(page.nextCursor).toBe("task_25");
    expect(page.hasMore).toBe(true);
    expect(agentTaskPage(state, "missing", 5)).toBeUndefined();

    state.tasks[21] = { ...state.tasks[21], title: "修复历史数据库连接", status: "failed", progress: 40 };
    state.tasks[27] = { ...state.tasks[27], title: "修复历史数据库迁移", status: "cancelled", progress: 10 };
    const attentionPage = agentTaskPage(state, undefined, 1, "attention", "数据库")!;
    expect(attentionPage.tasks.map((task) => task.id)).toEqual(["task_22"]);
    expect(attentionPage).toEqual(expect.objectContaining({ total: 2, nextCursor: "task_22", hasMore: true }));
    const nextAttentionPage = agentTaskPage(state, attentionPage.nextCursor, 1, "attention", "数据库")!;
    expect(nextAttentionPage.tasks.map((task) => task.id)).toEqual(["task_28"]);
    expect(nextAttentionPage).toEqual(expect.objectContaining({ total: 2, hasMore: false }));
    expect(agentTaskPage(state, "task_1", 5, "attention", "数据库")).toBeUndefined();
  });
});
