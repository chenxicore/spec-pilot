import { describe, expect, it } from "vitest";
import type { AgentState } from "../domain/project/types";
import { agentStateWindow } from "./agentLogs";
import { publishAgentState, subscribeAgentEvents } from "./agentEventBus";

const state: AgentState = {
  projectId: "project_events",
  tasks: [],
  timeline: [],
  logs: [],
  tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 },
  validations: [],
  changes: [],
  rollback: { version: "—", checkedAt: "—", canRollback: false }
};

describe("Agent event bus", () => {
  it("publishes an isolated state snapshot and unsubscribes cleanly", () => {
    const received: AgentState[] = [];
    const unsubscribe = subscribeAgentEvents(state.projectId, (next) => received.push(next));
    publishAgentState(state.projectId, state);
    state.logs.push("mutated after publish");
    unsubscribe();
    publishAgentState(state.projectId, state);

    expect(received).toHaveLength(1);
    expect(received[0].logs).toEqual([]);
  });

  it("leaves transport windowing to subscribers", () => {
    const longState = { ...state, logs: Array.from({ length: 125 }, (_, index) => `log ${index + 1}`) };
    const received: AgentState[] = [];
    const unsubscribe = subscribeAgentEvents(state.projectId, (next) => received.push(next));
    publishAgentState(state.projectId, longState);
    unsubscribe();

    expect(received[0].logs).toHaveLength(125);
    expect(received[0].logs[0]).toBe("log 1");
  });
  it("projects transport metadata before cloning large task artifacts", () => {
    const task = { id: "large", title: "large", status: "queued", agent: "test", detail: "", progress: 0 } as AgentState["tasks"][number];
    const file = { path: "index.html", mimeType: "text/html" };
    Object.defineProperty(file, "content", { enumerable: true, get() { throw new Error("large artifact cloned"); } });
    const artifact = { kind: "html", entryPath: "index.html", files: [file] };
    task.prototypeArtifact = artifact as NonNullable<typeof task.prototypeArtifact>;
    const source = { ...state, tasks: [task] };
    const received: AgentState[] = [];
    const unsubscribe = subscribeAgentEvents(state.projectId, next => received.push(next), value => agentStateWindow(value));
    publishAgentState(state.projectId, source); unsubscribe();
    expect(received[0].tasks[0].prototypeArtifact?.files[0].content).toBe("");
    received[0].tasks[0].title = "changed"; expect(task.title).toBe("large");
  });

});
