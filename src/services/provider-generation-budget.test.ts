// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { PrototypeGenerationJobs, PROTOTYPE_GENERATION_JOB_TIMEOUT_MS } from "../server/prototype-generation-jobs";
import type { ProjectService } from "./projectService";
import { emptyState } from "../server/stateStore";
import type { AgentProfile } from "../domain/project/types";
import { generationBudget, PROTOTYPE_POST_EDIT_RESERVE_MS } from "./provider-generation-budget";
import { isTransientProviderFailure, runPrototypeStudio, waitForProviderRetry } from "./provider-cli";
import { runProcess } from "./provider-process";
import { runEmbeddedModelAgent } from "./provider-agent-loop";
import { ProviderRuntimeError } from "./provider-runtime-error";
vi.mock("./provider-process", () => ({ runProcess: vi.fn() }));
vi.mock("./provider-agent-loop", () => ({ runEmbeddedModelAgent: vi.fn() }));
const profile: AgentProfile = { id: "pi", name: "Fixture", kind: "cli", enabled: true, command: "fixture", capabilities: [] };
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });

describe("generation deadlines and retry ownership", () => {
  it("keeps the original task text for the embedded editor's separate system policy", async () => {
    await runPrototypeStudio({ ...profile, kind: "model" }, emptyState().settings, "/tmp", "修改候选原型");
    const prompt = vi.mocked(runEmbeddedModelAgent).mock.calls[0][3];
    expect(prompt).toBe("修改候选原型");
  });
  it("passes the Job deadline and cancellation signal through its service port", async () => {
    vi.useFakeTimers(); vi.setSystemTime(1000);
    const generate = vi.fn(async () => undefined);
    const service = { prototypeGenerationJobs: () => ({}), isCurrentRuntime: () => true, get: () => ({ id: "fixture" }), savePrototypeGenerationJobs: vi.fn(), getRuntimeProviderSummary: () => ({}), generatePrototype: generate } as unknown as ProjectService;
    const jobs = new PrototypeGenerationJobs(service);
    const job = jobs.start("fixture", {} as Parameters<ProjectService["generatePrototype"]>[1]);
    await vi.advanceTimersByTimeAsync(0);
    expect(generate).toHaveBeenCalledWith("fixture", {}, expect.any(AbortSignal), expect.any(Function), 1000 + PROTOTYPE_GENERATION_JOB_TIMEOUT_MS);
    expect(job.status).toBe("completed"); expect(vi.getTimerCount()).toBe(0);
  });
  it("reserves recovery and verification inside the unchanged 18 minute deadline", () => {
    vi.useFakeTimers(); vi.setSystemTime(1000);
    const budget = generationBudget();
    try {
      expect(budget.initialEditTimeout()).toBe(10 * 60_000);
      vi.setSystemTime(1000 + budget.initialEditTimeout());
      expect(budget.recoveryTimeout()).toBe(3 * 60_000);
      vi.setSystemTime(1000 + 13 * 60_000);
      expect(budget.remaining()).toBe(PROTOTYPE_POST_EDIT_RESERVE_MS);
      expect(() => budget.initialEditTimeout()).toThrow(/预留/);
    } finally { budget.dispose(); }
  });
  it("inherits an absolute parent deadline rather than extending after planning", () => {
    vi.useFakeTimers(); vi.setSystemTime(100_000);
    const budget = generationBudget(undefined, 100_000 + 12 * 60_000);
    try { expect(budget.initialEditTimeout()).toBe(4 * 60_000); }
    finally { budget.dispose(); }
  });
  it("expires and disposes its deadline timer", async () => {
    vi.useFakeTimers(); const budget = generationBudget(undefined, Date.now() + 30);
    await vi.advanceTimersByTimeAsync(30);
    expect(budget.signal.reason).toMatchObject({ code: "PROTOTYPE_GENERATION_TIMEOUT" });
    expect(() => budget.remaining()).toThrow(/总预算/);
    budget.dispose(); expect(vi.getTimerCount()).toBe(0);
  });
  it("propagates caller cancellation and never opens a recovery budget", () => {
    const parent = new AbortController(); const budget = generationBudget(parent.signal);
    const reason = new ProviderRuntimeError("AGENT_CANCELLED", "cancelled"); parent.abort(reason);
    try { expect(() => budget.recoveryTimeout()).toThrow(reason); }
    finally { budget.dispose(); }
  });
  it("does not retry local execution timeout even when its message resembles remote failures", async () => {
    const error = new ProviderRuntimeError("AGENT_TIMEOUT", "upstream timeout 503");
    vi.mocked(runProcess).mockRejectedValue(error);
    await expect(runPrototypeStudio(profile, emptyState().settings, "/tmp", "edit", 100_000)).rejects.toBe(error);
    expect(runProcess).toHaveBeenCalledOnce(); expect(isTransientProviderFailure(error)).toBe(false);
  });
  it("deducts elapsed attempts and backoff from a single Studio budget", async () => {
    vi.useFakeTimers(); vi.setSystemTime(1000);
    vi.mocked(runProcess).mockImplementationOnce(async () => { vi.setSystemTime(31_000); throw new Error("HTTP 503"); })
      .mockResolvedValueOnce({ code: 0, stdout: "done", stderr: "" });
    const promise = runPrototypeStudio(profile, emptyState().settings, "/tmp", "edit", 100_000);
    await vi.advanceTimersByTimeAsync(15_000); await promise;
    expect(runProcess).toHaveBeenCalledTimes(2);
    expect(vi.mocked(runProcess).mock.calls.map(call => call[3])).toEqual([100_000, 55_000]);
  });
  it("does not back off or start another attempt when it cannot fit the remaining budget", async () => {
    vi.useFakeTimers(); const error = new Error("HTTP 503"); vi.mocked(runProcess).mockRejectedValue(error);
    await expect(runPrototypeStudio(profile, emptyState().settings, "/tmp", "edit", 1000)).rejects.toBe(error);
    expect(runProcess).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
  });
  it("honors an already cancelled backoff without creating a timer", async () => {
    vi.useFakeTimers(); const signal = AbortSignal.abort(new ProviderRuntimeError("AGENT_CANCELLED", "cancelled"));
    await expect(waitForProviderRetry(signal, 1)).rejects.toMatchObject({ code: "AGENT_CANCELLED" });
    expect(vi.getTimerCount()).toBe(0);
  });
});
