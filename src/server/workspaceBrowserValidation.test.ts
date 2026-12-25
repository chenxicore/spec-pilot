import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectService } from "../services/projectService";
import { ProjectTaskService } from "../services/project-task-service";
import { emptyState } from "./stateStore";
import type { AgentTask, Deliverable, PrototypeInteraction } from "../domain/project/types";
import { browserAutomationReadiness } from "./browserAutomationReadiness";
import { executeWorkspaceBrowserSuite, runWorkspaceBrowserValidation, type BrowserAutomation } from "./workspaceBrowserValidation";

// Compose the real task invariant through its lookup port. The browser suite
// supplies only its own project/task operations, not a fabricated facade this.
const workspaces: string[] = [];
afterEach(() => { for (const path of workspaces.splice(0)) rmSync(path, { recursive: true, force: true }); });
function withPrototypeGuard<T extends { getDeliverables(projectId: string): unknown; get(): { id: string }; agentStatus(): object }>(fixture: T) {
  const workspacePath = mkdtempSync(join(tmpdir(), "specpilot-browser-security-"));
  workspaces.push(workspacePath);
  Object.assign(fixture.agentStatus(), { projectId: fixture.get().id, logs: [], timeline: [] });
  const tasks = new ProjectTaskService(
    { agents: {}, settings: emptyState().settings, deliverables: {}, agentCheckpoints: {} },
    {
      getDeliverables: id => fixture.getDeliverables(id) as Deliverable[] | undefined,
      get: vi.fn(), persist: vi.fn(), isCurrentRuntime: () => true,
      projectRuntime: vi.fn(), review: vi.fn(), assertTaskAcceptancePlan: vi.fn(), writeProgress: vi.fn()
    }
  );
  return { ...fixture, get: () => ({ ...fixture.get(), workspacePath }), assertAgentTaskPrototypeCurrent: tasks.assertAgentTaskPrototypeCurrent.bind(tasks) };
}

function fakeAutomation(): BrowserAutomation {
  const state = { result: "Ready" };
  const locator = (selector: string) => ({
    count: async () => 1,
    first() { return this; },
    isVisible: async () => true,
    click: async () => { if (selector === "#save") state.result = "Saved"; },
    fill: async (value: string) => { if (selector === "#name") state.result = value; },
    selectOption: async (value: string) => { state.result = value; },
    evaluate: async (_fn: unknown, expected: PrototypeInteraction["expected"]) => ({ visible: true, textMatches: expected.text === undefined || (selector === "#status" ? state.result : "").includes(expected.text) }),
    inputValue: async () => state.result,
    getAttribute: async () => null
  });
  const page = { goto: async () => undefined, locator };
  const context = { newPage: async () => page, close: async () => undefined };
  return { chromium: { launch: async () => ({ newContext: async () => context, close: async () => undefined }) } };
}

describe("workspace browser validation", () => {
  function driftFixture() {
    const task = { id: "drift", sourcePrototypeVersion: 1, status: "done", prototypeArtifact: { interactions: [{ id: "save", label: "Save", description: "Save", steps: [{ action: "click", selector: "#save" }], expected: { selector: "#status", text: "Saved" } }] }, acceptanceCriteria: ["Saved"], validations: [], stale: undefined as AgentTask["stale"] };
    const prototype = { id: "prototype", version: 1 };
    const state = { tasks: [task], runtime: { status: "running", url: "http://127.0.0.1:4000", logs: [] as string[] }, validations: [] };
    const update = vi.fn();
    const service = withPrototypeGuard({ get: () => ({ id: "project" }), getDeliverables: () => [prototype], agentStatus: () => state, updateAgentState: update }) as unknown as ProjectService;
    return { task, prototype, state, update, service };
  }

  it.each(["failed", "unverified"] as const)("preserves a %s code security review when browser behavior passes", async status => {
    const { service, task } = driftFixture();
    Object.assign(task, { status: "failed", securityReview: { status, summary: "代码安全复核待处理", fingerprint: "", findings: [] } });
    const result = await runWorkspaceBrowserValidation(service, "project", task.id, [], ["desktop"], fakeAutomation());
    expect(result?.suite.passed).toBe(true);
    expect(result?.task).toMatchObject({ status: "failed", securityReview: { status }, verificationStatus: status === "failed" ? "failed" : "gaps" });
  });

  it("blocks a frozen v1 task against v4 before launching a browser, without relying on a stale flag", async () => {
    const f = driftFixture(); f.prototype.version = 4;
    const automation = fakeAutomation(); const launch = vi.spyOn(automation.chromium, "launch");
    await expect(runWorkspaceBrowserValidation(f.service, "project", "drift", [], [], automation)).rejects.toMatchObject({ code: "AGENT_TASK_STALE" });
    expect(launch).not.toHaveBeenCalled(); expect(f.update).not.toHaveBeenCalled();
  });

  it.each(["version", "stale", "criteria", "runtime", "removed"])("discards browser results when %s changes during execution", async change => {
    const f = driftFixture(); const automation = fakeAutomation(); const launch = automation.chromium.launch;
    automation.chromium.launch = async options => {
      if (change === "version") f.prototype.version = 4;
      if (change === "stale") f.task.stale = { staleAt: "now", reason: "Changed", revisionId: "revision" };
      if (change === "criteria") f.task.acceptanceCriteria = ["Different result"];
      if (change === "runtime") f.state.runtime.url = "http://127.0.0.1:4001";
      if (change === "removed") f.state.tasks = [];
      return launch(options);
    };
    await expect(runWorkspaceBrowserValidation(f.service, "project", "drift", [], ["desktop"], automation)).rejects.toMatchObject({ code: ["version", "stale"].includes(change) ? "AGENT_TASK_STALE" : "BROWSER_CONTEXT_CHANGED" });
    expect(f.update).not.toHaveBeenCalled(); expect(f.task.validations).toEqual([]);
  });

  it("allows runtime log updates without invalidating unchanged acceptance context", async () => {
    const f = driftFixture(); const automation = fakeAutomation(); const launch = automation.chromium.launch;
    automation.chromium.launch = async options => { f.state.runtime.logs.push("request served"); return launch(options); };
    expect((await runWorkspaceBrowserValidation(f.service, "project", "drift", [], ["desktop"], automation))?.suite.passed).toBe(true);
    expect(f.update).toHaveBeenCalledOnce();
  });

  it("runs only the interactions explicitly assigned to a task", async () => {
    const f = driftFixture();
    f.task.prototypeArtifact.interactions.push({ id: "other", label: "Other", description: "Other", steps: [], expected: { selector: "#other", text: "Other" } });
    const result = await runWorkspaceBrowserValidation(
      f.service,
      "project",
      "drift",
      [{ interactionId: "save", acceptanceCriterionIds: ["AC-01"] }],
      ["desktop"],
      fakeAutomation()
    );
    expect(result?.suite.evidence.map((item) => item.interactionId)).toEqual(["save"]);
  });

  it("uses the task's frozen mappings when no browser scope is supplied", async () => {
    const f = driftFixture();
    (f.task as unknown as AgentTask).prototypeAcceptanceMappings = [{ interactionId: "save", acceptanceCriterionIds: ["AC-01"] }];
    f.task.prototypeArtifact.interactions.push({ id: "other", label: "Other", description: "Other", steps: [], expected: { selector: "#other", text: "Other" } });
    const result = await runWorkspaceBrowserValidation(f.service, "project", "drift", [], ["desktop"], fakeAutomation());
    expect(result?.suite.evidence.map((item) => item.interactionId)).toEqual(["save"]);
    expect(result?.validation.acceptanceCriterionIds).toEqual(["AC-01"]);
    expect(result?.validation.acceptanceEvidence).toEqual([{ criterionId: "AC-01", evidenceKinds: ["browser"] }]);
  });

  it("blocks an unmapped task-package check before executing unrelated prototype interactions", async () => {
    const f = driftFixture();
    Object.assign(f.task, { sourceDeliverableId: "task", sourceDeliverableVersion: 7, prototypeAcceptanceMappings: [] });
    const automation = fakeAutomation();
    const launch = vi.spyOn(automation.chromium, "launch");
    const before = JSON.stringify(f.state);
    await expect(runWorkspaceBrowserValidation(f.service, "project", "drift", [], ["desktop"], automation)).rejects.toMatchObject({ code: "BROWSER_INTERACTIONS_REQUIRED" });
    expect(launch).not.toHaveBeenCalled();
    expect(f.update).not.toHaveBeenCalled();
    expect(JSON.stringify(f.state)).toBe(before);
  });

  it.each([
    [{ interactionId: "missing", acceptanceCriterionIds: ["AC-01"] }, { interactionId: "save", acceptanceCriterionIds: ["AC-01"] }],
    [{ interactionId: "save", acceptanceCriterionIds: ["AC-99"] }],
    [{ interactionId: "save", acceptanceCriterionIds: [] }],
    [{ interactionId: "save", acceptanceCriterionIds: ["AC-01"] }, { interactionId: "save", acceptanceCriterionIds: ["AC-01"] }]
  ])("rejects invalid or ambiguous mappings before browser launch: %j", async (...mappings) => {
    const f = driftFixture();
    const automation = fakeAutomation();
    const launch = vi.spyOn(automation.chromium, "launch");
    const before = JSON.stringify(f.state);
    await expect(runWorkspaceBrowserValidation(f.service, "project", "drift", mappings, ["desktop"], automation)).rejects.toMatchObject({ code: "BROWSER_INTERACTIONS_REQUIRED" });
    expect(launch).not.toHaveBeenCalled();
    expect(f.update).not.toHaveBeenCalled();
    expect(JSON.stringify(f.state)).toBe(before);
  });

  it("runs a task-package check when all explicit mappings are valid", async () => {
    const f = driftFixture();
    Object.assign(f.task, { sourceDeliverableId: "task", sourceDeliverableVersion: 7, prototypeAcceptanceMappings: [] });
    const result = await runWorkspaceBrowserValidation(f.service, "project", "drift", [{ interactionId: "save", acceptanceCriterionIds: ["AC-01"] }], ["desktop"], fakeAutomation());
    expect(result?.suite.passed).toBe(true);
    expect(result?.validation.acceptanceCriterionIds).toEqual(["AC-01"]);
  });

  it("converges a task from evidence gaps after a mapped browser check", async () => {
    const task = {
      id: "task_frozen_mapping",
      status: "failed" as const,
      progress: 95,
      changes: [{ path: "index.html", type: "modified" as const, binary: false, diff: "", review: "accepted" as const }],
      prototypeArtifact: { interactions: [{ id: "save", label: "保存", description: "保存", steps: [{ action: "click" as const, selector: "#save" }], expected: { selector: "#status", text: "Saved" } }] },
      acceptanceCriteria: ["保存后显示成功状态"],
      acceptanceEvidenceMatrix: [{ criterionId: "AC-01", requiredEvidenceKinds: ["browser" as const] }],
      prototypeAcceptanceMappings: [{ interactionId: "save", acceptanceCriterionIds: ["AC-01"] }],
      validations: [] as never[],
      tests: { passed: 0, failed: 1, skipped: 0, coverage: 0 },
      verificationStatus: "gaps" as const
    };
    const state = { tasks: [task], runtime: { status: "running", url: "http://127.0.0.1:4000" }, validations: [], tests: task.tests };
    const service = withPrototypeGuard({ getDeliverables: () => [], get: () => ({ id: "project_frozen_mapping" }), agentStatus: () => state, updateAgentState: () => undefined }) as never;
    const result = await runWorkspaceBrowserValidation(service, "project_frozen_mapping", "task_frozen_mapping", [], ["desktop"], fakeAutomation());
    expect(result?.validation.acceptanceEvidence).toEqual([{ criterionId: "AC-01", evidenceKinds: ["browser"] }]);
    expect(task.verificationStatus).toBe("passed");
    expect(task.status).toBe("done");
  });

  it("reports project-managed Playwright readiness with an install action", () => {
    const readiness = browserAutomationReadiness();
    expect(["ready", "browser-missing", "module-missing"]).toContain(readiness.status);
    if (readiness.status !== "ready") expect(readiness.installCommand).toBeTruthy();
  });
  it("runs each interaction in fresh desktop and mobile contexts", async () => {
    const interactions: PrototypeInteraction[] = [{ id: "save", label: "保存", description: "保存表单", steps: [{ action: "click", selector: "#save" }], expected: { selector: "#status", text: "Saved" } }];
    const result = await executeWorkspaceBrowserSuite("http://127.0.0.1:4000", interactions, ["desktop", "mobile"], fakeAutomation());
    expect(result.passed).toBe(true);
    expect(result.results).toEqual([expect.objectContaining({ interactionId: "save", status: "passed" })]);
    expect(result.evidence).toHaveLength(2);
    expect(result.checks.map((check) => check.viewport)).toEqual(["desktop", "mobile"]);
  });

  it("verifies disabled attributes on a hidden intermediate control", async () => {
    const automation = fakeAutomation();
    automation.chromium.launch = async () => ({ newContext: async () => ({ newPage: async () => ({ goto: async () => undefined, locator: () => ({ count: async () => 1, first() { return this; }, isVisible: async () => false, click: async () => undefined, fill: async () => undefined, selectOption: async () => undefined, evaluate: async () => ({ visible: false, textMatches: true }), inputValue: async () => "", getAttribute: async () => "" }) }), close: async () => undefined }), close: async () => undefined });
    const interactions: PrototypeInteraction[] = [{ id: "disabled", label: "禁用", description: "提交期间", stateId: "form-disabled", steps: [], expected: { selector: "#submit", hidden: true, attribute: { name: "disabled", value: "" } } }];
    expect((await executeWorkspaceBrowserSuite("http://127.0.0.1:4000", interactions, ["desktop"], automation)).passed).toBe(true);
  });

  it("does not report a viewport with only inapplicable interactions as layout-passed", async () => {
    const interactions: PrototypeInteraction[] = [{ id: "mobile-save", label: "移动端保存", description: "移动端保存表单", viewports: ["mobile"], steps: [{ action: "click", selector: "#save" }], expected: { selector: "#status", text: "Saved" } }];
    const result = await executeWorkspaceBrowserSuite("http://127.0.0.1:4000", interactions, ["desktop", "mobile"], fakeAutomation());
    expect(result.passed).toBe(true);
    expect(result.checks).toEqual([
      expect.objectContaining({ viewport: "desktop", passed: false, interactionIds: [] }),
      expect.objectContaining({ viewport: "mobile", passed: true, interactionIds: ["mobile-save"] })
    ]);
  });

  it("waits for bounded asynchronous UI updates before failing an assertion", async () => {
    const state = { result: "Ready" };
    const locator = (selector: string) => ({
      count: async () => 1, first() { return this; }, isVisible: async () => true,
      click: async () => { setTimeout(() => { state.result = "Saved"; }, 150); },
      fill: async () => undefined, selectOption: async () => undefined,
      evaluate: async (_fn: unknown, expected: PrototypeInteraction["expected"]) => ({ visible: true, textMatches: expected.text === undefined || (selector === "#status" ? state.result : "").includes(expected.text) }), inputValue: async () => "", getAttribute: async () => null
    });
    const automation = { chromium: { launch: async () => ({ newContext: async () => ({ newPage: async () => ({ goto: async () => undefined, locator }), close: async () => undefined }), close: async () => undefined }) } } as BrowserAutomation;
    const interactions: PrototypeInteraction[] = [{ id: "async-save", label: "保存", description: "异步保存", steps: [{ action: "click", selector: "#save" }], expected: { selector: "#status", text: "Saved" } }];
    expect((await executeWorkspaceBrowserSuite("http://127.0.0.1:4000", interactions, ["desktop"], automation)).passed).toBe(true);
  });

  it("waits for an asynchronous intermediate control before continuing a multi-step interaction", async () => {
    const state = { nextVisible: false, result: "Ready" };
    const locator = (selector: string) => ({
      count: async () => 1,
      first() { return this; },
      isVisible: async () => selector !== "#next" || state.nextVisible,
      click: async () => {
        if (selector === "#submit") setTimeout(() => { state.nextVisible = true; }, 150);
        if (selector === "#next") state.result = "Saved";
      },
      fill: async () => undefined,
      selectOption: async () => undefined,
      evaluate: async (_fn: unknown, expected: PrototypeInteraction["expected"]) => ({ visible: true, textMatches: expected.text === undefined || (selector === "#status" ? state.result : "").includes(expected.text) }),
      inputValue: async () => "",
      getAttribute: async () => null
    });
    const automation = { chromium: { launch: async () => ({ newContext: async () => ({ newPage: async () => ({ goto: async () => undefined, locator }), close: async () => undefined }), close: async () => undefined }) } } as BrowserAutomation;
    const interactions: PrototypeInteraction[] = [{ id: "async-next", label: "异步下一步", description: "等待异步状态后继续", steps: [{ action: "click", selector: "#submit" }, { action: "click", selector: "#next" }], expected: { selector: "#status", text: "Saved" } }];
    expect((await executeWorkspaceBrowserSuite("http://127.0.0.1:4000", interactions, ["desktop"], automation)).passed).toBe(true);
  });

  it("keeps a browser failure scoped to its interaction and viewport", async () => {
    const interactions: PrototypeInteraction[] = [{ id: "missing", label: "缺失", description: "缺失控件", steps: [{ action: "click", selector: "#missing" }], expected: { selector: "#status" } }];
    const automation = fakeAutomation();
    const original = automation.chromium.launch;
    automation.chromium.launch = async () => ({
      newContext: async () => ({ newPage: async () => ({ goto: async () => undefined, locator: () => ({ count: async () => 0, first() { return this; }, isVisible: async () => false, click: async () => undefined, fill: async () => undefined, selectOption: async () => undefined, evaluate: async () => ({ visible: false, textMatches: true }), inputValue: async () => "", getAttribute: async () => null }) }), close: async () => undefined }),
      close: async () => undefined
    });
    const result = await executeWorkspaceBrowserSuite("http://127.0.0.1:4000", interactions, ["mobile"], automation);
    expect(result.passed).toBe(false);
    expect(result.results[0]).toEqual(expect.objectContaining({ interactionId: "missing", status: "failed", viewport: "mobile" }));
    automation.chromium.launch = original;
  });

  it("marks a task failed when persisted browser evidence does not pass", async () => {
    const task = {
      id: "task_browser_failure",
      status: "done" as const,
      progress: 100,
      prototypeArtifact: { interactions: [{ id: "missing", label: "缺失", description: "缺失", steps: [{ action: "click" as const, selector: "#missing" }], expected: { selector: "#status" } }] },
      acceptanceCriteria: ["页面可用"], validations: [] as never[], tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 }
    };
    const state = { tasks: [task], runtime: { status: "running", url: "http://127.0.0.1:4000" }, validations: [], tests: task.tests };
    const service = withPrototypeGuard({ getDeliverables: () => [], get: () => ({ id: "project_browser_failure" }), agentStatus: () => state, updateAgentState: () => undefined }) as never;
    const result = await runWorkspaceBrowserValidation(service, "project_browser_failure", "task_browser_failure", [], ["desktop"], {
      chromium: { launch: async () => ({ newContext: async () => ({ newPage: async () => ({ goto: async () => undefined, locator: () => ({ count: async () => 0, first() { return this; }, isVisible: async () => false, click: async () => undefined, fill: async () => undefined, selectOption: async () => undefined, evaluate: async () => ({ visible: false, textMatches: true }), inputValue: async () => "", getAttribute: async () => null }) }), close: async () => undefined }), close: async () => undefined }) }
    });
    expect(result?.suite.passed).toBe(false);
    expect(task).toEqual(expect.objectContaining({ status: "failed", resumeFrom: "implementation", verificationStatus: "failed" }));
  });

  it("closes a previously failed task after a successful browser retry and completed file review", async () => {
    const task = {
      id: "task_browser_retry",
      status: "failed" as const,
      progress: 100,
      detail: "浏览器验收失败",
      resumeFrom: "implementation" as const,
      changes: [{ path: "index.html", type: "modified" as const, binary: false, diff: "", review: "accepted" as const }],
      prototypeArtifact: { interactions: [{ id: "save", label: "保存", description: "保存", steps: [{ action: "click" as const, selector: "#save" }], expected: { selector: "#status", text: "Saved" } }] },
      acceptanceCriteria: ["保存后显示成功状态"],
      acceptanceEvidenceMatrix: [{ criterionId: "AC-01", requiredEvidenceKinds: ["browser" as const] }],
      validations: [] as never[],
      tests: { passed: 0, failed: 1, skipped: 0, coverage: 0 }
    };
    const state = { tasks: [task], runtime: { status: "running", url: "http://127.0.0.1:4000" }, validations: [], tests: task.tests };
    const service = withPrototypeGuard({ getDeliverables: () => [], get: () => ({ id: "project_browser_retry" }), agentStatus: () => state, updateAgentState: () => undefined }) as never;
    const result = await runWorkspaceBrowserValidation(service, "project_browser_retry", "task_browser_retry", [{ interactionId: "save", acceptanceCriterionIds: ["AC-01"] }], ["desktop"], fakeAutomation());
    expect(result?.suite.passed).toBe(true);
    expect(task).toEqual(expect.objectContaining({ status: "done", progress: 100, resumeFrom: undefined, verificationStatus: "passed", detail: "浏览器验收与文件审阅均已通过" }));
  });

  it("writes only explicitly mapped acceptance criteria back to the task", async () => {
    const task = {
      id: "task_1",
      prototypeArtifact: { interactions: [{ id: "save", label: "保存", description: "保存表单", steps: [{ action: "click" as const, selector: "#save" }], expected: { selector: "#status", text: "Saved" } }] },
      acceptanceCriteria: ["保存后显示成功状态"],
      validations: [] as never[],
      tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 },
      verificationStatus: undefined as AgentTask["verificationStatus"]
    };
    const state = { tasks: [task], runtime: { status: "running", url: "http://127.0.0.1:4000" }, validations: [], tests: task.tests };
    const service = withPrototypeGuard({ getDeliverables: () => [], get: () => ({ id: "project_1" }), agentStatus: () => state, updateAgentState: () => undefined }) as never;
    const result = await runWorkspaceBrowserValidation(service, "project_1", "task_1", [{ interactionId: "save", acceptanceCriterionIds: ["AC-01"] }], ["desktop"], fakeAutomation());
    expect(result?.validation.acceptanceCriterionIds).toEqual(["AC-01"]);
    expect(task.validations).toEqual([expect.objectContaining({ command: "specpilot browser-check task_1", acceptanceCriterionIds: ["AC-01"] })]);
    expect(task.verificationStatus).toBe("passed");
  });

  it("falls back to the frozen prototype version for legacy tasks", async () => {
    const task = { id: "task_legacy", sourcePrototypeVersion: 2, acceptanceCriteria: ["页面可用"], validations: [] as never[], tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 } };
    const state = { tasks: [task], runtime: { status: "running", url: "http://127.0.0.1:4000" }, validations: [], tests: task.tests };
    const service = withPrototypeGuard({ get: () => ({ id: "project_legacy" }), getDeliverables: () => [{ id: "prototype", version: 2, artifact: { interactions: [{ id: "save", label: "保存", description: "保存", steps: [{ action: "click" as const, selector: "#save" }], expected: { selector: "#status", text: "Saved" } }] } }], agentStatus: () => state, updateAgentState: () => undefined }) as never;
    const result = await runWorkspaceBrowserValidation(service, "project_legacy", "task_legacy", [{ interactionId: "save", acceptanceCriterionIds: ["AC-01"] }], ["desktop"], fakeAutomation());
    expect(result?.suite.passed).toBe(true);
    expect(result?.validation.acceptanceCriterionIds).toEqual(["AC-01"]);
  });

  it("persists every viewport result instead of only the interaction summary", async () => {
    const task = { id: "task_viewports", prototypeArtifact: { interactions: [{ id: "save", label: "保存", description: "保存", steps: [{ action: "click" as const, selector: "#save" }], expected: { selector: "#status", text: "Saved" } }] }, acceptanceCriteria: ["保存交互"], validations: [] as never[], tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 } };
    const state = { tasks: [task], runtime: { status: "running", url: "http://127.0.0.1:4000" }, validations: [], tests: task.tests };
    const service = withPrototypeGuard({ getDeliverables: () => [], get: () => ({ id: "project_viewports" }), agentStatus: () => state, updateAgentState: () => undefined }) as never;
    const result = await runWorkspaceBrowserValidation(service, "project_viewports", "task_viewports", [{ interactionId: "save", acceptanceCriterionIds: ["AC-01"] }], ["desktop", "mobile"], fakeAutomation());
    expect(result?.validation.output).toEqual(expect.arrayContaining([expect.stringContaining("desktop save"), expect.stringContaining("mobile save")]));
  });
});
