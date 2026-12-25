// @vitest-environment node

import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppSettings, Deliverable, Project } from "../domain/project/types";
import { deliveryRequirementSources, freezeAcceptancePlan } from "../domain/project/acceptance-plan";
import { buildPrototypeBriefSnapshot } from "../domain/project/prototypeBrief";
import { planHandoffPrototype, planHandoffTasks, reviseHostChecks } from "./provider-proposal-handoff";
import { emptyState } from "../server/stateStore";
import * as generationProvider from "./generationProvider";
import * as discussionProvider from "./provider-project-discussion";
import * as planningProvider from "./provider-planning";
import * as readiness from "./provider-readiness";
import * as modelClient from "./provider-model-client";
import * as prototypeProvider from "./provider-prototype-generation";
import * as prototypeCheck from "../server/prototypeGenerationCheck";
import * as prototypeVisual from "./provider-visual-review";
import * as cli from "./provider-cli";
import { ProjectDeliverableService } from "./project-deliverable-service";
import { ProjectPlanningService } from "./project-planning-service";

function fixtureProject(): Project {
  const now = "2026-11-08T00:00:00.000Z";
  return {
    id: "project_test",
    name: "测试项目",
    type: "工具",
    summary: "测试项目",
    scope: ["主流程"],
    missing: [],
    materials: [],
    analysis: {
      projectKind: "other",
      projectType: "工具",
      summary: "测试项目",
      coreLoop: ["运行"],
      users: ["用户"],
      scope: ["主流程"],
      missing: [],
      questions: [],
      confidence: 1,
      source: { providerId: "test", providerName: "测试", createdAt: now }
    },
    createdAt: now,
    updatedAt: now,
    runtimeConfig: { providerId: "", workspacePath: "", testCommand: "", buildCommand: "", lintCommand: "", typecheckCommand: "" }
  } as Project;
}

describe("ProjectPlanningService generation ownership fencing", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(["project-update", "project-delete", "deliverables-created", "writer-replaced"] as const)("rejects a late generation result after %s", async (change) => {
    const state = emptyState();
    const project = fixtureProject();
    state.projects = [project];
    let resolveGeneration!: (value: Deliverable[]) => void;
    vi.spyOn(generationProvider, "generateProjectDeliverables").mockImplementation(() => new Promise<Deliverable[]>((resolve) => { resolveGeneration = resolve; }));
    let currentRuntime = true;
    const persist = vi.fn();
    const ports = {
      addProjectMaterial: vi.fn(),
      persist,
      get: (id: string) => state.projects.find((item) => item.id === id),
      getDeliverables: (id: string) => state.deliverables[id],
      isCurrentRuntime: () => currentRuntime,
      settingsForProject: () => state.settings as AppSettings
    };
    const service = new ProjectPlanningService(state, ports);
    const pending = service.generateAsync(project.id);
    if (change === "project-update") project.updatedAt = "2026-11-08T00:01:00.000Z";
    if (change === "project-delete") state.projects = [];
    if (change === "deliverables-created") state.deliverables[project.id] = [{ id: "prd", title: "用户最新交付物", lines: ["保留"] }];
    if (change === "writer-replaced") currentRuntime = false;
    resolveGeneration([{ id: "prd", title: "迟到结果", lines: ["不得覆盖"] }]);

    await expect(pending).rejects.toMatchObject({ code: change === "writer-replaced" ? "AGENT_OWNER_CHANGED" : "GENERATION_STALE" });
    expect(persist).not.toHaveBeenCalled();
    expect(state.deliverables[project.id]).not.toEqual(expect.arrayContaining([expect.objectContaining({ title: "迟到结果" })]));
  });

  it("prevents a second generation while the first request is pending", async () => {
    const state = emptyState();
    const project = fixtureProject();
    state.projects = [project];
    let resolveGeneration!: (value: Deliverable[]) => void;
    vi.spyOn(generationProvider, "generateProjectDeliverables").mockImplementation(() => new Promise<Deliverable[]>((resolve) => { resolveGeneration = resolve; }));
    const ports = {
      addProjectMaterial: vi.fn(),
      persist: vi.fn(),
      get: (id: string) => state.projects.find((item) => item.id === id),
      getDeliverables: (id: string) => state.deliverables[id],
      isCurrentRuntime: () => true,
      settingsForProject: () => state.settings as AppSettings
    };
    const service = new ProjectPlanningService(state, ports);
    const first = service.generateAsync(project.id);
    await expect(service.generateAsync(project.id)).rejects.toMatchObject({ code: "GENERATION_RUNNING" });
    resolveGeneration([{ id: "prd", title: "完成", lines: ["可发布"] }]);
    await expect(first).resolves.toEqual(expect.objectContaining({ deliverables: [expect.objectContaining({ title: "完成" })] }));
  });
});

describe("project conversations", () => {
  afterEach(() => vi.restoreAllMocks());
  function setup() {
    const state = emptyState(); const project = fixtureProject(); state.projects = [project];
    const ports = { addProjectMaterial: vi.fn(), persist: vi.fn(), get: (id: string) => state.projects.find(item => item.id === id), getDeliverables: (id: string) => state.deliverables[id], isCurrentRuntime: () => true, settingsForProject: () => state.settings };
    return { state, project, ports, service: new ProjectPlanningService(state, ports) };
  }
  it("persists a proposal without a technology choice while requiring a shape before preparing development", () => {
    const { service, project, ports } = setup();
    const pending = { outcome: "plan" as const, capabilities: [], outOfScope: [], planningDepth: "proposal" as const };
    expect(service.updateDeliveryProfile(project.id, pending)?.analysis.deliveryProfile).toEqual(pending);
    expect(() => service.updateDeliveryProfile(project.id, { ...pending, outcome: "delivery" })).toThrow();
    expect(project.analysis.deliveryProfile).toEqual(pending);
    expect(ports.persist).toHaveBeenCalledTimes(1);
  });
  it("supplies the persisted confirmation answer to generation and retains other pending questions", async () => {
    const { service, project, ports } = setup();
    const clarification = { question: "哪个环节需要确认？", answer: "发布前由负责人确认" };
    project.analysis.questions = [clarification.question, "输出格式？"];
    const profile = { outcome: "plan" as const, capabilities: [], outOfScope: [], clarification };
    expect(service.updateDeliveryProfile(project.id, profile)?.analysis.deliveryProfile).toEqual(profile);
    expect(ports.persist).toHaveBeenCalledWith(project.id);
    const generate = vi.spyOn(generationProvider, "generateProjectDeliverables").mockResolvedValue([]);
    await service.generateAsync(project.id);
    expect(generate.mock.calls[0][0].analysis.deliveryProfile?.clarification).toEqual(clarification);
    expect(generate.mock.calls[0][0].analysis.questions).toContain("输出格式？");
  });

  it("rebuilds a lightweight UI task package before the optional prototype is generated", async () => {
    const { state, project, service } = setup();
    project.analysis.deliveryProfile = { outcome: "delivery", capabilities: ["ui"], outOfScope: [], handoffProposalVersion: 1 };
    state.deliverables[project.id] = [{ id: "prd", title: "方案", lines: ["按方案开发"] }, { id: "task", title: "任务", version: 1, lines: ["原任务"] }];
    vi.spyOn(readiness, "resolveProvider").mockResolvedValue({ id: "embedded", name: "test", kind: "model", enabled: true, capabilities: ["planning"], routeRole: "thinking", routeReason: "test" });
    const sources = deliveryRequirementSources(project).filter(item => item.required).map(item => item.id);
    const model = vi.spyOn(modelClient, "callModelJson").mockResolvedValue({ operations: [{ label: "运行", sources }], journey: [], tasks: [{ title: "处理", context: "实现模块", acceptance: "显示结果", verify: "pnpm test", rollback: "恢复版本", evidence: ["test"], sources }] });
    await service.rebuildTaskPackage(project.id);
    expect(state.deliverables[project.id].map(item => item.id)).toEqual(["prd", "task"]);
    expect(state.deliverables[project.id][1]).toMatchObject({ version: 2, status: "review" });
    expect(model).toHaveBeenCalledTimes(1);
    expect(model.mock.calls[0][2]).toContain("原任务");
    expect(model.mock.calls[0][2]).not.toMatch(/masterPlan|evidence matrix/);
  });

  const reply = { reply: "建议先确认核心路径。", source: { providerId: "test", providerName: "测试 Agent", createdAt: "2026-11-16T00:00:00.000Z" } };

  it("persists discussion without changing project facts, deliverables or a concurrent generation", async () => {
    const { state, project, ports, service } = setup(); const before = structuredClone(project);
    let finish!: (value: Deliverable[]) => void;
    vi.spyOn(generationProvider, "generateProjectDeliverables").mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    vi.spyOn(discussionProvider, "discussProject").mockResolvedValue(reply);
    const pending = service.generateAsync(project.id);
    const result = await service.discuss(project.id, { message: "现在进度如何？", mode: "discussion" });
    expect(project).toEqual(before); expect(result?.revision).toMatchObject({ kind: "discussion", request: "现在进度如何？", reply: reply.reply, affectedDeliverables: [] });
    expect(state.revisions[project.id]).toHaveLength(1); expect(ports.persist).toHaveBeenCalledWith(project.id);
    finish([{ id: "prd", title: "成功", lines: ["保留"] }]);
    await expect(pending).resolves.toBeDefined();
  });

  it("updates understanding in the same project only on explicit request, retaining workspace and materials", async () => {
    const { project, state, service } = setup(); project.sourceIdea = "原始真实输入";
    const analyze = vi.spyOn(planningProvider, "analyzeWithProvider").mockResolvedValue({ ...project.analysis, summary: "补充后的目标", scope: ["导出"], questions: ["格式？"] });
    const result = await service.discuss(project.id, { message: "增加导出", mode: "understanding" });
    expect(result?.project?.id).toBe(project.id); expect(project.summary).toBe("补充后的目标");
    expect(state.projects).toHaveLength(1); expect(project.sourceIdea).toBe("原始真实输入"); expect(state.deliverables[project.id]).toBeUndefined();
    expect(analyze.mock.calls[0][3]).toEqual({ idea: "原始真实输入。增加导出", projectType: "auto", materials: [] });
    expect(analyze.mock.calls[0][0].idea).toContain("原始真实输入"); expect(result?.revision.kind).toBe("understanding");
  });

  it("blocks concurrent sends and rejects late writes after project deletion or ownership changes", async () => {
    const { state, project, ports, service } = setup();
    let finish!: (value: typeof reply) => void;
    vi.spyOn(discussionProvider, "discussProject").mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const pending = service.discuss(project.id, { message: "继续讨论", mode: "discussion" });
    await expect(service.discuss(project.id, { message: "重复请求", mode: "discussion" })).rejects.toMatchObject({ code: "DISCUSSION_RUNNING" });
    state.projects = []; finish(reply);
    await expect(pending).rejects.toMatchObject({ code: "DISCUSSION_STALE" }); expect(ports.persist).not.toHaveBeenCalled();
    state.projects = [project]; ports.isCurrentRuntime = () => false;
    const second = service.discuss(project.id, { message: "再发", mode: "discussion" }); finish(reply);
    await expect(second).rejects.toMatchObject({ code: "AGENT_OWNER_CHANGED" });
  });

  it("keeps failed sends out of history and permits a retry; locks refinement after generation starts", async () => {
    const { state, project, service } = setup();
    const provider = vi.spyOn(discussionProvider, "discussProject").mockRejectedValueOnce(new Error("EOF")).mockResolvedValue(reply);
    await expect(service.discuss(project.id, { message: "问题", mode: "discussion" })).rejects.toThrow("EOF");
    expect(state.revisions[project.id]).toBeUndefined();
    await expect(service.discuss(project.id, { message: "问题", mode: "discussion" })).resolves.toBeDefined();
    state.deliverables[project.id] = [{ id: "prd", title: "当前版本", lines: [] }];
    await expect(service.discuss(project.id, { message: "改理解", mode: "understanding" })).rejects.toMatchObject({ code: "DELIVERY_PROFILE_LOCKED" });
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it.each(["project-update", "generation-created", "writer-replaced"] as const)("rejects a late understanding update after %s", async change => {
    const { state, project, ports, service } = setup();
    let finish!: (value: Project["analysis"]) => void;
    vi.spyOn(planningProvider, "analyzeWithProvider").mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const pending = service.discuss(project.id, { message: "补充明确范围", mode: "understanding" });
    if (change === "project-update") project.updatedAt = "2026-11-16T00:00:00.000Z";
    if (change === "generation-created") state.deliverables[project.id] = [{ id: "prd", title: "其他请求的成果", lines: [] }];
    if (change === "writer-replaced") ports.isCurrentRuntime = () => false;
    finish({ ...project.analysis, summary: "迟到结果" });
    await expect(pending).rejects.toMatchObject({ code: change === "writer-replaced" ? "AGENT_OWNER_CHANGED" : "DISCUSSION_STALE" });
    expect(project.summary).toBe("测试项目"); expect(state.revisions[project.id]).toBeUndefined(); expect(ports.persist).not.toHaveBeenCalled();
  });

  it("does not persist a response delivered after the conversation deadline", async () => {
    vi.useFakeTimers();
    try {
      const { state, project, service } = setup();
      let finish!: (value: typeof reply) => void;
      vi.spyOn(discussionProvider, "discussProject").mockImplementation(() => new Promise(resolve => { finish = resolve; }));
      // AbortSignal.timeout uses the host's clock; inject an already-expired
      // deadline to exercise a late provider that ignored cancellation.
      const controller = new AbortController();
      vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
      const pending = service.discuss(project.id, { message: "有界讨论", mode: "discussion" });
      controller.abort(new Error("deadline")); finish(reply);
      await expect(pending).rejects.toThrow("deadline"); expect(state.revisions[project.id]).toBeUndefined();
    } finally { vi.useRealTimers(); }
  });
});


describe("proposal expansion preserves the current decision until successful", () => {
  afterEach(() => vi.restoreAllMocks());
  function setup() {
    const state = emptyState(); const project = fixtureProject();
    project.analysis.deliveryProfile = { capabilities: ["ui"], outOfScope: [], outcome: "plan", planningDepth: "proposal" };
    state.projects = [project];
    state.deliverables[project.id] = [{ id: "prd", title: "项目方案", lines: ["原方案"], version: 1, status: "draft" }];
    const ports = { get: () => project, getDeliverables: () => state.deliverables[project.id], persist: vi.fn(), settingsForProject: () => state.settings, refreshPrototypeImprovement: vi.fn(), updateImprovementRun: vi.fn(), resolvePrototypeGenerationContext: vi.fn().mockReturnValue({ selectedAt: project.createdAt, assetPacks: [] }) };
    return { state, project, ports, service: new ProjectDeliverableService(state, ports) };
  }
  it("expands through generation, retaining v1 and creating new document version 1", async () => {
    const f = setup(); const before = structuredClone(f.state.deliverables[f.project.id]);
    vi.spyOn(generationProvider, "generateProjectDeliverables").mockImplementation(async current => {
      expect(current.analysis.deliveryProfile?.planningDepth).toBe("detailed");
      expect(f.project.analysis.deliveryProfile?.planningDepth).toBe("proposal");
      return (["prd", "technical", "plan"] as const).map(id => ({ id, title: id, lines: ["详细方案"], version: 1 }));
    });
    const result = await f.service.revise(f.project.id, "展开详细设计", true);
    expect(f.project.analysis.deliveryProfile?.planningDepth).toBe("detailed");
    expect(result?.deliverables.map(x => [x.id, x.version])).toEqual([["prd", 2], ["technical", 1], ["plan", 1]]);
    expect(f.state.deliverableHistory[f.project.id].prd?.[0]).toEqual({
      ...before[0], markdownFile: { kind: "proposal", fileName: "项目方案-v1.md", sha256: expect.stringMatching(/^[a-f0-9]{64}$/) }
    });
    expect(f.ports.persist).toHaveBeenCalledTimes(1);
  });
  it.each(["failure", "concurrent-edit"])("leaves proposal mode unchanged on %s", async mode => {
    const f = setup(); const before = structuredClone(f.state.deliverables[f.project.id]);
    vi.spyOn(generationProvider, "generateProjectDeliverables").mockImplementation(async () => {
      if (mode === "failure") throw new Error("provider failed");
      f.project.summary = "用户刚修改的目标";
      return [{ id: "prd", title: "过期结果", lines: ["过期"] }];
    });
    await expect(f.service.revise(f.project.id, "展开", true)).rejects.toThrow();
    expect(f.project.analysis.deliveryProfile?.planningDepth).toBe("proposal");
    expect(f.state.deliverables[f.project.id]).toEqual(before);
    expect(f.ports.persist).not.toHaveBeenCalled();
  });

  it.each(["prototype", "delivery"] as const)("carries the current draft into the chosen %s stage after the user selects a shape", async outcome => {
    const f = setup();
    f.project.analysis.source.providerId = "user-input";
    const capabilities = outcome === "prototype" ? ["ui" as const] : ["cli" as const];
    const starterId = outcome === "prototype" ? "selected-starter" : undefined;
    const draft = structuredClone(f.state.deliverables[f.project.id][0]);
    const ui = outcome === "prototype";
    const target = ui ? "prototype" : "task";
    const route = vi.spyOn(readiness, "resolveProvider").mockResolvedValue({ id: "embedded", name: "test", kind: "model", enabled: true, capabilities: ["planning"], routeRole: "thinking", routeReason: "test" });
    const model = vi.spyOn(modelClient, "callModelJson").mockResolvedValue(ui
      ? { goal: "读取运行结果", pages: [{ id: "main", title: "运行", purpose: "启动", route: "index.html" }], states: [{ id: "done", label: "完成", required: true, description: "显示结果" }], checks: [{ label: "启动后显示结果", stateId: "done", steps: [{ action: "click", selector: "#run" }], expected: { selector: "output", text: "已完成" } }], journey: [] }
      : { tasks: [{ title: "离线运行", context: "命令行入口", acceptance: "调用后返回结果", verify: "pnpm test", rollback: "恢复上一版", sources: ["scope-1", "core-1-1"], evidence: ["test"] }] });
    const renderer = vi.spyOn(prototypeProvider, "generatePrototypeArtifactWithProvider").mockResolvedValue({
      contractVersion: 1, interactions: [], entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<main>结果</main>" }], visualReviewPending: { requestedAt: draft.updatedAt || f.project.createdAt, reason: "待复评" }
    } as Awaited<ReturnType<typeof prototypeProvider.generatePrototypeArtifactWithProvider>>);
    const changed = await f.service.revise(f.project.id, "基于当前方案继续", true, undefined, undefined, undefined, undefined,
      { nextOutcome: outcome, capabilities, proposalVersion: 1, starterId });
    expect(changed?.project?.analysis.deliveryProfile).toMatchObject({ outcome, capabilities });
    expect(changed?.deliverables.map(item => item.id)).toEqual(["prd", target]);
    expect(changed?.deliverables[0]).toMatchObject(draft);
    expect(changed?.deliverables[1]).toMatchObject({ version: 1, status: "review" });
    expect(changed?.revision.affectedDeliverables).toEqual([target]);
    expect(f.state.deliverableHistory[f.project.id].prd).toBeUndefined();
    expect(model).toHaveBeenCalledTimes(1);
    expect(model.mock.calls[0][2]).toContain("原方案");
    expect(model.mock.calls[0][2]).not.toMatch(/masterPlan|acceptancePlan/);
    expect(route.mock.calls.map(call => call[1])).toEqual(ui ? ["planning", "implementation"] : ["planning"]);
    expect(renderer).toHaveBeenCalledTimes(ui ? 1 : 0);
    if (ui) expect(renderer.mock.calls[0].at(-1)).toMatchObject({ deferVisualReview: true });
    expect(f.ports.resolvePrototypeGenerationContext).toHaveBeenCalledTimes(outcome === "prototype" ? 1 : 0);
    if (starterId) expect(f.ports.resolvePrototypeGenerationContext.mock.calls[0][0]).toEqual({ starterId });

  });

  const taskRow = { title: "处理内容", context: "处理模块", acceptance: "显示处理结果", verify: "pnpm test", rollback: "还原版本", sources: ["scope-1", "core-1-1"], evidence: ["test"] };
  const runStep = { action: "click", selector: "#run" };
  const resultCheck = { label: "执行", steps: [runStep], expected: { selector: "output", text: "已执行" } };
  const prototypeSpec = { goal: "处理与发布", pages: [{ id: "main", title: "处理", purpose: "运行", route: "index.html" }],
    states: [{ id: "initial", label: "待运行", description: "初始提示", required: true }],
    checks: [{ label: "初始状态", stateId: "initial", steps: [], expected: { selector: "output", text: "准备" } }, resultCheck], journey: [] };

  it.each([false, true])("aligns the handoff evidence prompt and the API gate, http=%s", async http => {
    const f = setup();
    f.project.analysis.deliveryProfile = { capabilities: http ? ["ui", "http-api"] : ["ui"], outOfScope: [], outcome: "delivery" };
    const request = async (prompt: string) => {
      const kinds = prompt.match(/evidence 按实际选 ([a-z/]+)。/)?.[1].split("/");
      expect(kinds).toContain("browser");
      expect(kinds?.includes("api")).toBe(http);
      return { tasks: [{ ...taskRow, evidence: ["api"] }], operations: [{ label: "执行", sources: ["scope-1"] }], journey: [] };
    };
    const task = planHandoffTasks(f.project, "", request);
    if (http) expect((await task).acceptanceEvidenceMatrix?.[0].evidenceKinds).toContain("api");
    else await expect(task).rejects.toThrow(/实施证据与项目能力冲突/);
  });

  it("uses task ownership and ordered operations even when checks are returned in a different order", async () => {
    const f = setup();
    f.project.analysis.deliveryProfile = { capabilities: ["ui"], outOfScope: [], outcome: "delivery", handoffProposalVersion: 1 };
    const task = await planHandoffTasks(f.project, "", async () => ({ tasks: [taskRow], operations: [{ label: "执行", sources: ["scope-1"] }, { label: "发布", sources: ["core-1-1"] }], journey: [1, 2] }));
    const checks = [prototypeSpec.checks[0], { label: "发布", operation: 2, steps: [runStep, { action: "click", selector: "#publish" }], expected: { selector: "output", text: "已发布" } }, { ...resultCheck, operation: 1 }];
    const brief = await planHandoffPrototype(f.project, "", undefined, task.acceptancePlan, async () => ({ ...prototypeSpec, checks, journey: [2, 3] }));
    expect(brief.hostChecks![0].requirementIds).toBeUndefined();
    expect(brief.hostChecks!.at(-1)).toMatchObject({ requirementIds: ["op-1", "op-2"], steps: [{ selector: "#run" }, { selector: "#publish" }] });
    const rebuilt = await planHandoffTasks(f.project, "", async () => ({ tasks: [taskRow] }), brief, task);
    expect(rebuilt.acceptancePlan).toEqual(task.acceptancePlan);
    await expect(planHandoffPrototype(f.project, "", undefined, task.acceptancePlan, async () => ({ ...prototypeSpec, checks: checks.slice(0, 2) }))).rejects.toMatchObject({ code: "DELIVERABLES_INVALID" });
  });

  it("advances only the approved displayed prototype to an approvable task package", async () => {
    const f = setup();
    f.project.analysis.source.providerId = "user-input";
    f.project.analysis.deliveryProfile = { capabilities: ["ui"], outOfScope: [], outcome: "prototype", planningDepth: "detailed", handoffProposalVersion: 1 };
    const brief = await planHandoffPrototype(f.project, "", undefined, undefined, async () => prototypeSpec);
    const passed = { status: "passed" as const, evidence: ["评审记录"], issues: [] };
    const prototype: Deliverable = { id: "prototype", title: "界面", lines: [brief.goal], version: 3, status: "review", artifact: {
      kind: "html", contractVersion: 1, entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<main><h1>运行</h1></main>" }], brief, interactions: brief.hostChecks,
      generatedAt: f.project.createdAt, visualReview: { overall: "passed", checks: { hierarchy: passed, productFit: passed, completeness: passed, responsive: passed }, issues: [], evidence: [], recommendations: [], screenshots: [], checkedAt: f.project.createdAt, providerId: "embedded", providerName: "评审" } },
      prototypeValidation: { version: 3, passed: true, checkedAt: f.project.createdAt, results: [], coverage: { snapshotId: brief.snapshotId, passed: true, requirements: [], viewports: [] } } };
    f.state.deliverables[f.project.id].push(prototype);
    const handoff = (prototypeVersion: number) => f.service.revise(f.project.id, "生成任务", true, undefined, undefined, undefined, undefined, { proposalVersion: 1, prototypeVersion, capabilities: ["ui"], nextOutcome: "delivery" });
    await expect(handoff(2)).rejects.toMatchObject({ code: "REVISION_STALE" });
    await expect(handoff(3)).rejects.toMatchObject({ code: "PROTOTYPE_APPROVAL_REQUIRED" });
    prototype.status = "approved";
    vi.spyOn(readiness, "resolveProvider").mockResolvedValue({ id: "embedded", name: "test", kind: "model", enabled: true, capabilities: ["planning"], routeRole: "thinking", routeReason: "test" });
    const model = vi.spyOn(modelClient, "callModelJson").mockResolvedValue({ tasks: [taskRow], ownership: [{ operationId: "op-2", sources: ["scope-1"] }] });
    const result = await handoff(3);
    expect(result?.revision.affectedDeliverables).toEqual(["task"]);
    expect(result?.deliverables.find(item => item.id === "prototype")).toEqual(prototype);
    const task = result!.deliverables.find(item => item.id === "task")!;
    f.service.assertTaskAcceptancePlan(f.project.id, task);
    model.mockResolvedValue({ tasks: [{ ...taskRow, title: "细化任务" }] });
    const revised = await f.service.revise(f.project.id, "细化任务", false, { deliverableId: "task", version: 1 }, "target-only");
    expect(revised?.revision.resultVersion).toBe(2);
    expect(model.mock.calls[1][2]).toContain(task.lines[0]);
    expect(model).toHaveBeenCalledTimes(2);
    expect(f.project.analysis.deliveryProfile.outcome).toBe("delivery");
  });

  it("updates only requested host assertions before editing and rejects an erased operation", async () => {
    const f = setup();
    const original = await planHandoffPrototype(f.project, "", undefined, undefined, async () => prototypeSpec);
    const changed = await reviseHostChecks(f.project, original, undefined, "将结果改为已登记", async () => ({ changes: [{ id: "check-2", expected: { selector: "output", text: "已登记" } }] }));
    expect(changed.snapshotId).not.toEqual(original.snapshotId);
    expect(changed.hostChecks![0]).toEqual(original.hostChecks![0]);
    expect(changed.hostChecks![1].expected.text).toBe("已登记");
    expect(original.hostChecks![1].expected.text).toBe("已执行");
    expect(await reviseHostChecks(f.project, original, undefined, "调整颜色", async () => ({ changes: [] }))).toBe(original);
    await expect(reviseHostChecks(f.project, original, undefined, "", async () => ({ changes: [{ id: "check-2", steps: [] }] }))).rejects.toMatchObject({ code: "DELIVERABLES_INVALID" });
  });

  it.each([true, false])("checks a page independently of its own manifest, working=%s", async works => {
    const f = setup();
    f.project.analysis.source.providerId = "user-input";
    const projectId = f.project.id;
    const runDir = mkdtempSync(join(tmpdir(), "proposal-handoff-test-"));
    vi.stubEnv("SPECPILOT_PROTOTYPE_RUN_DIR", runDir);
    const selector = "#result";
    const expected = { selector, text: "processed 42" };
    vi.spyOn(readiness, "resolveProvider").mockResolvedValue({ id: "embedded", name: "test", kind: "model", enabled: true, capabilities: ["planning"], routeRole: "thinking", routeReason: "test" });
    const planner = vi.spyOn(modelClient, "callModelJson").mockResolvedValue({
      goal: "查看处理结果", pages: [{ id: "main", title: "处理", purpose: "查看处理结果", route: "index.html" }],
      states: [{ id: "done", label: "完成", description: "显示本次结果", required: true }],
      checks: [{ label: "处理 42", stateId: "done", steps: [{ action: "click", selector: "#run" }], expected }], journey: [1]
    });
    let pageResult = works ? "processed 42" : "wrong result";
    const studio = vi.spyOn(cli, "runPrototypeStudio").mockImplementation(async (_provider, _settings, workspace) => {
      if (studio.mock.calls.length === 1) {
        for (const path of ["manifest-template.json", "artifact/specpilot-interactions.json", "design/manifest-template.json", ".specpilot/skills/interactive-prototype"]) expect(existsSync(join(workspace, path))).toBe(false);
      }
      const page = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>main{color:#132;padding:10px}</style></head><body><main><h1>计算结果</h1><button id="run">处理</button><output>等待</output></main><script>const result=document.querySelector('output');result.id=['re','sult'].join('');document.querySelector('button').onclick=()=>result.textContent='${pageResult}'</script></body></html>`;
      writeFileSync(join(workspace, "artifact/index.html"), page);
      // Simulate an editor trying to declare success for the initial state.
      writeFileSync(join(workspace, "artifact/specpilot-interactions.json"), '{"interactions":[]}');
    });
    const visual = vi.spyOn(prototypeVisual, "reviewGeneratedPrototypeVisuals");
    try {
      const operation = f.service.revise(projectId, "开始生成", true, undefined, undefined, undefined, undefined, { nextOutcome: "prototype", capabilities: ["ui"], proposalVersion: 1 });
      if (works) {
        const result = await operation;
        expect(result?.deliverables[1].artifact).toMatchObject({ interactions: [{ expected }], visualReviewPending: expect.anything() });
        expect(studio).toHaveBeenCalledTimes(1);
        pageResult = "处理完成 42";
        planner.mockResolvedValueOnce({ changes: [{ id: "check-1", expected: { selector, text: pageResult } }] });
        const revised = await f.service.revise(projectId, "将结果文案改成处理完成 42", false, { deliverableId: "prototype", version: 1 }, "target-only");
        const updated = revised!.deliverables[1];
        expect(updated.version).toBe(2);
        expect(updated.artifact?.interactions?.[0].expected.text).toBe(pageResult);
        expect(f.state.deliverableHistory[projectId].prototype![0].artifact?.interactions?.[0].expected.text).toBe("processed 42");
        expect(studio).toHaveBeenCalledTimes(2);
      } else {
        await expect(operation).rejects.toMatchObject({ code: "PROTOTYPE_RUNTIME_FAILED" });
        expect(f.project.analysis.deliveryProfile?.outcome).toBe("plan");
        expect(f.state.deliverables[projectId]).toHaveLength(1);
        expect(studio).toHaveBeenCalledTimes(2);
      }
      expect(visual).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); rmSync(runDir, { recursive: true, force: true }); }
  }, 45000);

  it("preserves the draft when a selected handoff is stale, inconsistent or fails during generation", async () => {
    const f = setup();
    f.project.analysis.source.providerId = "user-input";
    const original = structuredClone(f.project.analysis.deliveryProfile);
    const generate = vi.spyOn(generationProvider, "generateProjectDeliverables").mockRejectedValue(new Error("断线"));
    const handoff = { nextOutcome: "prototype" as const, capabilities: ["ui" as const], proposalVersion: 2 };
    await expect(f.service.revise(f.project.id, "继续", true, undefined, undefined, undefined, undefined, handoff)).rejects.toMatchObject({ code: "REVISION_STALE" });
    await expect(f.service.revise(f.project.id, "继续", true, undefined, undefined, undefined, undefined, { ...handoff, capabilities: ["cli"], proposalVersion: 1 })).rejects.toMatchObject({ code: "PLAN_EXPANSION_INVALID" });
    await expect(f.service.revise(f.project.id, "继续", true, undefined, undefined, undefined, undefined, { ...handoff, proposalVersion: 1 })).rejects.toThrow("断线");
    expect(f.project.analysis.deliveryProfile).toEqual(original);
    expect(f.state.revisions[f.project.id]).toBeUndefined();
    expect(f.ports.persist).toHaveBeenCalledTimes(0);
    expect(generate).toHaveBeenCalledTimes(1);
  });
});

describe("detailed target-only revisions", () => {
  afterEach(() => vi.restoreAllMocks());
  function setup() {
    const state = emptyState(), project = fixtureProject();
    project.analysis.deliveryProfile = { capabilities: ["ui"], outOfScope: [], outcome: "delivery", planningDepth: "detailed" };
    state.projects = [project];
    const acceptancePlan = { sources: [], assignments: [], prototypeRequirements: [], journeyRequirementIds: [], taskBindings: [] };
    state.deliverables[project.id] = (["prd", "technical", "plan", "task", "prototype"] as const).map(id => ({
      id, title: id, version: 2, status: "approved", lines: [`当前-${id}`], acceptancePlan
    }));
    state.deliverableHistory[project.id] = Object.fromEntries(state.deliverables[project.id].map(item => [
      item.id, [{ ...item, version: 1, lines: [`历史-${item.id}`], acceptancePlan: undefined }]
    ]));
    const persist = vi.fn();
    const service = new ProjectDeliverableService(state, { get: () => project, getDeliverables: () => state.deliverables[project.id], persist, settingsForProject: () => state.settings, refreshPrototypeImprovement: vi.fn(), updateImprovementRun: vi.fn(), resolvePrototypeGenerationContext: vi.fn() });
    const planning = vi.spyOn(generationProvider, "generateProjectDeliverables");
    const prototype = vi.spyOn(prototypeProvider, "generatePrototypeArtifactWithProvider");
    const browser = vi.spyOn(prototypeCheck, "checkGeneratedPrototype");
    const visual = vi.spyOn(prototypeVisual, "reviewGeneratedPrototypeVisuals");
    const route = vi.spyOn(readiness, "resolveProvider").mockResolvedValue({ id: "embedded", name: "test", kind: "model", enabled: true, capabilities: ["planning"], routeRole: "thinking", routeReason: "test" });
    const model = vi.spyOn(modelClient, "requestModel");
    return { state, project, service, persist, acceptancePlan, planning, prototype, browser, visual, route, model };
  }

  it.each(["prd", "technical", "plan"] as const)("only rewrites %s using the chosen historical Markdown", async id => {
    const f = setup(), key = f.project.id;
    const before = structuredClone(f.state.deliverables[key]), history = structuredClone(f.state.deliverableHistory[key]);
    const markdown = "# 修订\n\n- 更新接口字段说明";
    f.model.mockResolvedValue({ content: markdown, toolCalls: [] });
    const result = await f.service.revise(key, "修改接口字段", false, { deliverableId: id, version: 1 }, "target-only");
    expect(f.model).toHaveBeenCalledTimes(1);
    const request = f.model.mock.calls[0][2][0].content;
    expect(request).toContain(`历史-${id}`);
    expect(request).not.toContain(`当前-${id}`);
    expect(request).not.toContain("当前-prototype");
    expect(f.planning).not.toHaveBeenCalled();
    expect(f.prototype).not.toHaveBeenCalled();
    expect(f.browser).not.toHaveBeenCalled();
    expect(f.visual).not.toHaveBeenCalled();
    expect(f.route).toHaveBeenCalledTimes(1);
    expect(result?.revision).toMatchObject({ affectedDeliverables: [id], resultVersion: 3, cascadeAdvisory: { affectedDeliverables: expect.arrayContaining(["task"]) } });
    expect(result?.deliverables.find(item => item.id === id)).toMatchObject({ version: 3, status: "review", lines: [markdown], acceptancePlan: f.acceptancePlan });
    expect(result?.deliverables.filter(item => item.id !== id)).toEqual(before.filter(item => item.id !== id));
    expect(f.state.deliverableHistory[key][id]).toEqual([before.find(item => item.id === id), ...(history[id] || [])]);
    for (const other of before.filter(item => item.id !== id)) expect(f.state.deliverableHistory[key][other.id]).toEqual(history[other.id]);
    expect(f.persist).toHaveBeenCalledTimes(1);
  });

  it.each(["invalid-document", "stale-result"])("preserves versions when the targeted rewrite returns %s", async failure => {
    const f = setup(), key = f.project.id;
    const before = structuredClone(f.state.deliverables[key]), history = structuredClone(f.state.deliverableHistory[key]);
    f.model.mockImplementation(async () => {
      if (failure === "stale-result") f.project.updatedAt = "later";
      return { content: failure === "invalid-document" ? "# 空标题\n\n待确认" : "# 修订\n\n有效正文", toolCalls: [] };
    });
    await expect(f.service.revise(key, "改这份", false, { deliverableId: "technical" }, "target-only")).rejects.toMatchObject({
      code: failure === "invalid-document" ? "DOCUMENT_QUALITY_INCOMPLETE" : "REVISION_STALE"
    });
    expect(f.state.deliverables[key]).toEqual(before);
    expect(f.state.deliverableHistory[key]).toEqual(history);
    expect(f.persist).not.toHaveBeenCalled();
  });

  it("uses only the task-package pipeline and preserves the frozen prototype", async () => {
    const f = setup(), key = f.project.id;
    f.project.sourceIdea = "界面主流程";
    const taskLine = "T01 修改主流程｜上下文：读取冻结原型和当前测试位置｜验收：提交输入显示完整结果且非法输入有明确错误｜验证：执行 pnpm test 核对断言｜回滚：只恢复本任务修改文件";
    const prototypeRequirements = [{ id: "show-result", label: "显示主流程结果" }];
    const acceptancePlan = {
      assignments: deliveryRequirementSources(f.project).map(source => ({ sourceId: source.id, prototypeRequirementIds: ["show-result"], implementation: [{ taskId: "T01", evidenceKinds: ["test", "browser"] as const }] })),
      prototypeRequirements, journeyRequirementIds: [], journeyExclusionReason: "单次操作即可核对结果，不需要连续流程"
    };
    const plan = freezeAcceptancePlan(f.project, {
      ...acceptancePlan,
      assignments: acceptancePlan.assignments.map(item => ({ ...item, implementation: [{ taskId: "T02", evidenceKinds: ["test", "browser"] }] }))
    }, [taskLine.replace("T01", "T02")]);
    const brief = buildPrototypeBriefSnapshot(f.project, {
      version: 1, productType: "web-app", audience: ["用户"], goal: "显示主流程结果",
      pageMap: [{ id: "home", title: "主流程", purpose: "执行操作", route: "index.html" }],
      states: [], visualDirection: { principles: [], palette: [], typography: [], layout: [], components: [] },
      acceptanceCriteria: ["显示结果"], acceptancePlan: plan
    });
    f.state.deliverables[key].find(item => item.id === "prototype")!.artifact = {
      kind: "html", entryPath: "index.html", generatedAt: f.project.createdAt, brief,
      files: [{ path: "index.html", content: "<main>现有原型</main>", mimeType: "text/html" }]
    };
    const call = vi.spyOn(modelClient, "callModelJson").mockResolvedValue({
      deliverables: [{ id: "task", title: "任务包", lines: [taskLine] }],
      acceptancePlan
    });
    const before = structuredClone(f.state.deliverables[key]);
    const result = await f.service.revise(key, "缩小任务范围", false, { deliverableId: "task", version: 1 }, "target-only");
    expect(f.planning.mock.calls[0][6]).toMatchObject({ taskOnly: true, revisionTarget: { deliverableId: "task", version: 1 } });
    expect(call).toHaveBeenCalledTimes(1);
    expect(call.mock.calls[0][2]).toContain("历史-task");
    expect(f.prototype).not.toHaveBeenCalled();
    expect(f.browser).not.toHaveBeenCalled();
    expect(f.visual).not.toHaveBeenCalled();
    expect(result?.deliverables.filter(item => item.id !== "task")).toEqual(before.filter(item => item.id !== "task"));
    expect(result?.deliverables.find(item => item.id === "task")).toMatchObject({ version: 3, lines: [taskLine], acceptancePlan: { prototypeRequirements, taskBindings: [{ taskId: "T01", criterion: taskLine }] } });
  });

  it.each(["technical", "task"] as const)("keeps explicit cascade on the existing full pipeline when targeting %s", async id => {
    const f = setup(), key = f.project.id;
    f.planning.mockImplementation(async (_project, _settings, _revision, _context, base) => base!.map(item => ({ ...item, lines: ["重新规划"] })));
    const result = await f.service.revise(key, "同步修改", false, { deliverableId: id, version: 1 }, "cascade");
    expect(f.model).not.toHaveBeenCalled();
    expect(f.planning).toHaveBeenCalledOnce();
    expect(f.planning.mock.calls[0][6]?.taskOnly).toBeUndefined();
    expect(f.planning.mock.calls[0][4]?.find(item => item.id === id)?.lines).toEqual([`历史-${id}`]);
    expect(result?.deliverables.every(item => item.version === 3)).toBe(true);
  });

  it.each(["model", "cli"] as const)("preserves confirmed scope and inner code in a fenced %s revision", async kind => {
    const f = setup(), key = f.project.id;
    f.project.analysis.deliveryProfile!.outOfScope = ["本次不做登录"];
    f.project.analysis.deliveryProfile!.clarification = { question: "是否有审核？", answer: "仅导出需要人工确认" };
    const fence = "`".repeat(3);
    const markdown = ["# 技术方案", "", "接口示例", "", fence + "ts", "export const ready = true;", fence].join("\n");
    const wrapped = `\n${fence}markdown\n${markdown}\n${fence}\n`;
    const command = vi.spyOn(cli, "runCli");
    if (kind === "cli") {
      f.route.mockResolvedValue({ id: "codex", kind: "cli", name: "fixture", enabled: true, capabilities: ["planning"], routeRole: "thinking", routeReason: "test" });
      command.mockResolvedValue({ code: 0, stdout: wrapped, stderr: "" });
    } else f.model.mockResolvedValue({ content: wrapped, toolCalls: [] });
    const result = await f.service.revise(key, "更新接口示例", false, { deliverableId: "technical" }, "target-only");
    const prompt = kind === "cli" ? command.mock.calls[0][2] : f.model.mock.calls[0][2][0].content;
    expect(prompt).toContain('"outOfScope":["本次不做登录"]');
    expect(prompt).toContain('"answer":"仅导出需要人工确认"');
    if (kind === "cli") expect(command.mock.calls[0].slice(3, 5)).toEqual(["read-only", 240_000]);
    expect(result?.deliverables.find(item => item.id === "technical")?.lines).toEqual([markdown]);
  });
});

describe("agent-selected workbench turns", () => {
  afterEach(() => vi.restoreAllMocks());
  function fixture() {
    const state = emptyState();
    const project = fixtureProject();
    project.agentWorkspace = true;
    project.selectedStarter = { id: "sample-kit", label: "表格样板" };
    project.analysis.deliveryProfile = { outcome: "plan", capabilities: [], outOfScope: [] };
    const service = new ProjectPlanningService(state, {
      get: () => project, persist: vi.fn(), addProjectMaterial: vi.fn(),
      getDeliverables: id => state.deliverables[id], isCurrentRuntime: () => true, settingsForProject: () => state.settings
    });
    vi.spyOn(readiness, "resolveProvider").mockResolvedValue({ id: "embedded", name: "fixture", kind: "model", enabled: true, capabilities: ["planning"], routeRole: "thinking", routeReason: "fixture" });
    return { state, project, service, run: (message: string) => service.runWorkbenchTurn(project.id, message, undefined, new AbortController().signal) };
  }
  it("keeps a selected starter across reply, standalone technical document and prototype", async () => {
    const f = fixture();
    const model = vi.spyOn(modelClient, "callModelJson")
      .mockResolvedValueOnce({ action: "reply", text: "重点是可读性。" })
      .mockResolvedValueOnce({ action: "document", id: "technical", title: "技术设计", markdown: "# 技术设计" })
      .mockResolvedValueOnce({ action: "prototype", instruction: "展示表格布局" });
    expect(await f.run("评审一下")).toMatchObject({ kind: "reply", deliverables: [] });
    expect(await f.run("写技术设计")).toMatchObject({ kind: "document", targetId: "technical" });
    expect(await f.run("照这个样式给我看看效果")).toMatchObject({ kind: "prototype", prototypeInput: { starterId: "sample-kit" } });
    expect(f.state.deliverables[f.project.id].map(item => item.id)).toEqual(["technical"]);
    expect(model).toHaveBeenCalledTimes(3);
    expect(model.mock.calls[2][2]).toContain("表格样板");
  });
  it("on invalid output creates no default artifact", async () => {
    const f = fixture();
    vi.spyOn(modelClient, "callModelJson").mockResolvedValue({ action: "approve" });
    await expect(f.run("你怎么看")).rejects.toThrow();
    expect(f.state.deliverables[f.project.id]).toBeUndefined();
  });
});
