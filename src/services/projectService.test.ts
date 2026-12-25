// @vitest-environment node

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as prototypeQuality from "./prototypeQuality";
import { getOfficialMaterial } from "../domain/material/officialCatalog";
import { deliveryRequirementSources, freezeAcceptancePlan } from "../domain/project/acceptance-plan";
import { planHandoffPrototype } from "./provider-proposal-handoff";
import { buildPrototypeBriefSnapshot } from "../domain/project/prototypeBrief";
import { validationAcceptanceContext } from "../domain/project/task-browser-evidence";
import { PROJECT_REVIEW_ITEMS, type Project, type PrototypeArtifact, type PrototypeConsistencyCheck, type PrototypeGenerationContext, type PrototypeVisualFinding, type PrototypeVisualReview } from "../domain/project/types";
import { ProjectService, ProjectServiceError, projectWorkspaceRoot } from "./projectService";
import { StateStore, emptyState } from "../server/stateStore";
import { ProviderRuntimeError } from "./providerRuntime";
import * as generationProvider from "./generationProvider";
import { createAgentState, prototypeRunRoot } from "./projectServiceHelpers";

const directories: string[] = [];

afterEach(() => directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true })));

describe("project workspace isolation", () => {
  it("reconciles and saves one lazy project without decoding another project's damaged history", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-lazy-startup-"));
    directories.push(directory);
    const path = join(directory, "state.json");
    const state = emptyState();
    state.projects = [fixtureProject(), { ...fixtureProject(), id: "unrelated" }];
    state.agents.project_test = createAgentState("project_test");
    state.agents.project_test.tasks = [];
    state.agents.project_test.runtime = { status: "running", logs: [] };
    state.agents.unrelated = createAgentState("unrelated");
    const store = new StateStore(path);
    store.write(state);
    const before = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(join(`${path}.objects/records`, `${before.collections.agents.unrelated}.json`), "damaged");
    const service = new ProjectService(new StateStore(path));
    expect(service.get("project_test")?.id).toBe("project_test");
    expect(service.agentStatus("project_test")?.runtime?.status).toBe("stopped");
    expect(service.get("project_test")?.id).toBe("project_test");
    const after = JSON.parse(readFileSync(path, "utf8"));
    expect(after.collections.agents.unrelated).toBe(before.collections.agents.unrelated);
    expect(after.collections.agents.project_test).not.toBe(before.collections.agents.project_test);
    expect(() => service.get("unrelated")).toThrow(/哈希不匹配/);
    // A failed initialization is retriable after the underlying record recovers.
    const fresh = new StateStore(join(directory, "fresh.json"));
    fresh.write(state);
    const digest = before.collections.agents.unrelated;
    writeFileSync(join(`${path}.objects/records`, `${digest}.json`), readFileSync(join(`${directory}/fresh.json.objects/records`, `${digest}.json`)));
    expect(service.get("unrelated")?.id).toBe("unrelated");
  });

  it("keeps prototype candidates outside the source tree and supports an explicit persistent run root", () => {
    const variables = ["SPECPILOT_PROTOTYPE_RUN_DIR", "SPECPILOT_PROJECT_WORKSPACE_DIR", "SPECPILOT_DATA_DIR"];
    const previous = variables.map((name) => process.env[name]);
    variables.forEach((name) => delete process.env[name]);
    try {
      expect(relative(process.cwd(), prototypeRunRoot("project_test")).startsWith("..")).toBe(true);
      process.env.SPECPILOT_DATA_DIR = join(tmpdir(), "specpilot-isolated-data");
      expect(prototypeRunRoot("project_test")).toBe(join(tmpdir(), "specpilot-isolated-data/workspaces/.prototype-runs/project_test"));
      process.env.SPECPILOT_PROTOTYPE_RUN_DIR = join(tmpdir(), "specpilot-candidates");
      expect(prototypeRunRoot("../project_test")).toBe(join(tmpdir(), "specpilot-candidates/.._project_test"));
      expect(prototypeRunRoot("..")).toBe(join(tmpdir(), "specpilot-candidates/project"));
    } finally {
      variables.forEach((name, index) => { if (previous[index] === undefined) delete process.env[name]; else process.env[name] = previous[index]; });
    }
  });
  it("keeps default project workspaces outside the SpecPilot source tree", () => {
    const previousWorkspaceDir = process.env.SPECPILOT_PROJECT_WORKSPACE_DIR;
    const previousDataDir = process.env.SPECPILOT_DATA_DIR;
    const previousXdgDataHome = process.env.XDG_DATA_HOME;
    delete process.env.SPECPILOT_PROJECT_WORKSPACE_DIR;
    delete process.env.SPECPILOT_DATA_DIR;
    delete process.env.XDG_DATA_HOME;
    try {
      const root = projectWorkspaceRoot();
      const fromCwd = relative(resolve(process.cwd()), root);
      expect(fromCwd.startsWith("..") || fromCwd.startsWith("/" )).toBe(true);
    } finally {
      if (previousWorkspaceDir === undefined) delete process.env.SPECPILOT_PROJECT_WORKSPACE_DIR;
      else process.env.SPECPILOT_PROJECT_WORKSPACE_DIR = previousWorkspaceDir;
      if (previousDataDir === undefined) delete process.env.SPECPILOT_DATA_DIR;
      else process.env.SPECPILOT_DATA_DIR = previousDataDir;
      if (previousXdgDataHome === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = previousXdgDataHome;
    }
  });

  it("does not copy SpecPilot-wide test commands into a project runtime", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-project-runtime-defaults-"));
    directories.push(directory);
    const state = emptyState();
    state.projects = [{ ...fixtureProject(), runtimeConfig: undefined }];
    state.settings.testCommand = "pnpm test -- --run";
    state.settings.buildCommand = "pnpm run build";
    const store = new StateStore(join(directory, "state.json"));
    store.write(state);
    const service = new ProjectService(store);
    const runtime = service.projectRuntime("project_test")!;
    expect(runtime.testCommand).toBe("");
    expect(runtime.buildCommand).toBe("");
  });
});

function fixtureProject(): Project {
  return {
    id: "project_test",
    name: "测试项目",
    type: "游戏",
    summary: "测试项目",
    scope: ["首页"],
    missing: [],
    materials: [],
    analysis: { projectKind: "game", projectType: "游戏", summary: "测试项目", coreLoop: ["开始"], users: ["玩家"], scope: ["首页"], missing: [], questions: [], confidence: 1, source: { providerId: "test", providerName: "Test", createdAt: new Date().toISOString() } },
    createdAt: new Date().toISOString(),
    runtimeConfig: { providerId: "", workspacePath: "/tmp", testCommand: "", lintCommand: "", typecheckCommand: "", buildCommand: "" }
  };
}

function fixtureVisualReview(overall: PrototypeVisualReview["overall"] = "passed", findings: PrototypeVisualFinding[] = []): PrototypeVisualReview {
  const checkStatus = overall === "failed" ? "failed" : overall === "attention" ? "attention" : "passed";
  const check: PrototypeConsistencyCheck = { status: checkStatus, evidence: ["已检查桌面和手机视口"], issues: overall === "passed" ? [] : ["存在待处理问题"] };
  return {
    overall,
    checks: { hierarchy: { ...check }, productFit: { ...check }, completeness: { ...check }, responsive: { ...check } },
    evidence: ["桌面和手机截图已检查"],
    issues: overall === "passed" ? [] : ["存在待处理问题"],
    recommendations: overall === "passed" ? [] : ["按评审问题修复"],
    findings,
    screenshots: [],
    checkedAt: "2026-09-08T00:00:00.000Z",
    providerId: "embedded",
    providerName: "内置 Agent"
  };
}

describe("ProjectService Agent routing summary", () => {
  it("reports role-specific model overrides instead of the unrelated global default", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-provider-summary-")); directories.push(directory);
    const state = emptyState();
    const project = fixtureProject(); project.runtimeConfig!.providerId = "codex";
    state.projects = [project];
    state.settings.defaultProviderId = "codex";
    state.settings.modelName = "gpt-4.1-mini";
    state.settings.agentRouting = {
      thinking: { providerId: "codex", model: "gpt-5.6-sol" },
      execution: { providerId: "codex", model: "gpt-5.6-luna" },
      review: { providerId: "", model: "ignored-review-model" }
    };
    const store = new StateStore(join(directory, "state.json"));
    store.write(state);

    expect(new ProjectService(store).getRuntimeProviderSummary("project_test")).toEqual({
      defaultId: "codex",
      thinking: "Codex",
      execution: "Codex",
      review: "Codex",
      models: { thinking: "gpt-5.6-sol", execution: "gpt-5.6-luna", review: "gpt-5.6-sol" }
    });
  });
});

describe("ProjectService project assets", () => {
  it.each(["passed", "failed-review", "missing-mobile", "stale", "provider-error"])("keeps independent visual review scoped to the current version: %s", async (scenario) => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-independent-review-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [fixtureProject()];
    const artifact: PrototypeArtifact = {
      kind: "html", generatedAt: "before", contractVersion: 1, entryPath: "index.html",
      files: [{ path: "index.html", mimeType: "text/html", content: "<main>Current</main>" }],
      interactions: [{ id: "submit", label: "Submit", description: "Submit", steps: [{ action: "click", selector: "#submit" }], expected: { selector: "#status", text: "Saved" } }],
      visualReviewPending: { requestedAt: "before", reason: "Independent review required" }
    };
    const validation = { version: 3, passed: true, checkedAt: "before", results: [{ interactionId: "submit", status: "passed" as const, message: "Saved" }] };
    state.deliverables.project_test = [{ id: "prototype", title: "Prototype", lines: ["current"], version: 3, status: "review", artifact, prototypeValidation: validation }];
    store.write(state);
    const service = new ProjectService(store);
    const run = service.reviewPrototypeVisuals("project_test", 3, async (_project, _settings, snapshot) => {
      snapshot.files[0].content = "Changes to provider input must not leak";
      if (scenario === "provider-error") throw new Error("review unavailable");
      if (scenario === "stale") service.updateDeliverable("project_test", "prototype", { title: "New revision", lines: ["new"] });
      const review = fixtureVisualReview(scenario === "failed-review" ? "failed" : "passed");
      review.screenshots = [{ viewport: "desktop", width: 1440, height: 900, mimeType: "image/png", dataUrl: "data:image/png;base64,test" }];
      if (scenario !== "missing-mobile") review.screenshots.push({ viewport: "mobile", width: 390, height: 844, mimeType: "image/png", dataUrl: "data:image/png;base64,test" });
      return review;
    });
    if (["passed", "failed-review"].includes(scenario)) {
      const updated = await run;
      expect(updated).toMatchObject({ version: 3, status: "review", prototypeValidation: validation });
      expect(updated?.artifact?.files).toEqual(artifact.files);
      expect(updated?.artifact?.interactions).toEqual(artifact.interactions);
      expect(updated?.artifact?.visualReviewPending).toBeUndefined();
      expect(updated?.artifact?.visualReview?.overall).toBe(scenario === "passed" ? "passed" : "failed");
      expect(service.prototypeRepairJobs("project_test")[0]).toMatchObject({ kind: "visual-review", status: "completed", resultVersion: 3 });
      if (scenario === "failed-review") expect(() => service.approveDeliverable("project_test", "prototype", 3)).toThrow(expect.objectContaining({ code: "PROTOTYPE_VISUAL_REVIEW_FAILED" }));
    } else {
      if (scenario === "provider-error") await expect(run).rejects.toThrow("review unavailable");
      else await expect(run).rejects.toMatchObject({ code: scenario === "stale" ? "PROTOTYPE_REPAIR_STALE" : "PROTOTYPE_SCREENSHOTS_REQUIRED" });
      const current = service.getDeliverables("project_test")![0];
      expect(current.version).toBe(scenario === "stale" ? 4 : 3);
      expect(current.artifact).toEqual(artifact);
      expect(service.prototypeRepairJobs("project_test")[0].status).toBe("failed");
    }
    expect(new ProjectService(store).getDeliverables("project_test")![0].artifact?.files).toEqual(artifact.files);
  });

  it.each(["valid", "reordered", "file", "interaction", "new-outside-scope", "entry", "brief", "delete", "stale", "missing-file", "missing-interaction"])("bounds functional prototype repairs without a visual finding: %s", async (scenario) => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-functional-repair-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [fixtureProject()];
    const interaction = { id: "submit", label: "Submit", description: "Submit", steps: [{ action: "click" as const, selector: "#submit" }], expected: { selector: "#status", text: "Saved" } };
    const artifact: PrototypeArtifact = { kind: "html", contractVersion: 1, entryPath: "index.html", generatedAt: "before", files: [
      { path: "index.html", mimeType: "text/html", content: "<button id='submit'>Submit</button><p id='status'>Ready</p>" },
      { path: "app.js", mimeType: "application/javascript", content: "const result = 'wrong';" }
    ], interactions: [interaction, { ...interaction, id: "other" }] };
    state.deliverables.project_test = [
      { id: "prd", title: "Requirements", lines: ["preserve"], version: 2, status: "approved" },
      { id: "prototype", title: "Prototype", lines: ["form"], version: 2, status: "approved", artifact }
    ];
    store.write(state);
    const service = new ProjectService(store);
    const input = { version: scenario === "stale" ? 1 : 2, request: "Repair deterministic submit failure and retry without changing other flows.", filePaths: [scenario === "missing-file" ? "../secret" : "app.js"], interactionIds: [scenario === "missing-interaction" ? "missing" : "submit"] };
    let called = false;
    const run = service.repairPrototype("project_test", input, async (_project, _settings, deliverables, request) => {
      called = true;
      expect(request).toContain(input.request);
      expect(request).toContain('"app.js"');
      if (scenario === "missing-interaction") expect(request).toContain("不存在的场景必须创建");
      const prototype = deliverables.find(item => item.id === "prototype")!;
      const next = structuredClone(prototype.artifact!);
      next.files[1].content = "const result = 'fixed';";
      if (scenario === "reordered") {
        next.files[0] = { content: next.files[0].content, mimeType: next.files[0].mimeType, path: next.files[0].path };
        const other = next.interactions![1];
        next.interactions![1] = { expected: other.expected, steps: other.steps, description: other.description, label: other.label, id: other.id };
      }
      if (scenario === "file") next.files[0].content += "outside scope";
      if (scenario === "interaction") next.interactions![1].expected.text = "outside scope";
      if (scenario === "new-outside-scope") next.interactions!.push({ ...interaction, id: "unrequested" });
      if (scenario === "entry") next.entryPath = "other.html";
      if (scenario === "brief") next.brief = { version: 1, productType: "tool", audience: [], goal: "changed", pageMap: [], states: [], visualDirection: { principles: [], palette: [], typography: [], layout: [], components: [] }, acceptanceCriteria: [] };
      if (scenario === "delete") next.files.pop();
      next.visualReview = fixtureVisualReview();
      return { ...prototype, artifact: next };
    });
    if (["valid", "reordered"].includes(scenario)) {
      const updated = await run;
      expect(updated).toMatchObject({ version: 3, status: "review" });
      expect(updated?.artifact?.visualReview).toBeUndefined();
      expect(updated?.artifact?.visualReviewPending).toBeDefined();
      expect(updated?.prototypeValidation).toBeUndefined();
      expect(updated?.artifact?.repair?.changedFiles).toEqual(["app.js"]);
      expect(store.read().deliverableHistory.project_test.prototype[0].artifact).toEqual(artifact);
      expect(service.revisions("project_test")[0].affectedDeliverables).toEqual(["prototype"]);
      expect(store.read().prototypeRepairJobs.project_test[0]).toMatchObject({ status: "completed", functionalRepair: { request: input.request, filePaths: ["app.js"], interactionIds: ["submit"] } });
    } else {
      await expect(run).rejects.toMatchObject({ code: scenario === "stale" ? "PROTOTYPE_REPAIR_STALE" : scenario === "missing-file" ? "PROTOTYPE_REPAIR_INVALID" : scenario === "missing-interaction" ? "PROTOTYPE_REPAIR_CONTRACT_INCOMPLETE" : "PROTOTYPE_REPAIR_SCOPE_EXCEEDED" });
      expect(service.getDeliverables("project_test")![1].artifact).toEqual(artifact);
      expect(service.getDeliverables("project_test")![1].version).toBe(2);
      if (scenario === "stale" || scenario === "missing-file") expect(called).toBe(false);
      else {
        expect(called).toBe(true);
        expect(store.read().prototypeRepairJobs.project_test[0].status).toBe("failed");
      }
    }
    expect(service.getDeliverables("project_test")![0]).toMatchObject({ id: "prd", version: 2, status: "approved" });
  });

  it("repairs a host-checked behavior using only the selected code files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "specpilot-host-repair-")); directories.push(dir);
    const store = new StateStore(join(dir, "state.json"));
    const state = emptyState(); const project = fixtureProject(); state.projects = [project];
    const brief = await planHandoffPrototype(project, "", undefined, undefined, async () => ({
      goal: "提交", pages: [{ id: "home", title: "首页", purpose: "提交", route: "index.html" }], states: [{ id: "done", label: "完成", description: "完成提交", required: true }],
      checks: [{ label: "保存", stateId: "done", steps: [{ action: "click", selector: "#save" }], expected: { selector: "output", text: "已保存" } }], journey: []
    }));
    const artifact: PrototypeArtifact = { kind: "html", generatedAt: project.createdAt, contractVersion: 1, entryPath: "index.html", brief, interactions: brief.hostChecks,
      files: [{ path: "index.html", mimeType: "text/html", content: "<button id='save'>保存</button><output></output>" }] };
    state.deliverables[project.id] = [{ id: "prototype", title: "界面", lines: ["保存"], version: 1, artifact }];
    store.write(state);
    const service = new ProjectService(store);
    const input = { version: 1, request: "恢复保存后可见的业务状态", interactionIds: ["unknown"], filePaths: ["index.html"] };
    await expect(service.repairPrototype(project.id, input, vi.fn())).rejects.toMatchObject({ code: "PROTOTYPE_REPAIR_INVALID" });
    const updated = await service.repairPrototype(project.id, { ...input, interactionIds: ["check-1"] }, async (_project, _settings, docs, prompt) => {
      expect(prompt).not.toMatch(/specpilot-interactions|moduleIds|fileDependencies/);
      const candidate = docs[0]; candidate.artifact!.files[0].content += "<script>save.onclick=()=>document.querySelector('output').textContent='已保存'</script>";
      candidate.artifact!.visualReviewPending = { reason: "待复评", requestedAt: project.createdAt };
      return candidate;
    });
    expect(updated?.artifact?.interactions).toEqual(brief.hostChecks);
    expect(updated?.artifact?.repair?.changedFiles).toEqual(["index.html"]);
    expect(store.read().prototypeRepairJobs[project.id][0].allowedFiles).toEqual(["index.html"]);
  });

  it("promotes a contract-only functional repair that creates the requested acceptance scenario", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-contract-only-repair-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [fixtureProject()];
    const existingInteraction = { id: "submit", label: "Submit", description: "Submit", steps: [{ action: "click" as const, selector: "#submit" }], expected: { selector: "#status", text: "Saved" } };
    const artifact: PrototypeArtifact = { kind: "html", contractVersion: 1, entryPath: "index.html", generatedAt: "before", files: [
      { path: "index.html", mimeType: "text/html", content: "<button id='submit'>Submit</button><p id='status'>Saved</p>" },
      { path: "app.js", mimeType: "application/javascript", content: "const saved = true;" }
    ], interactions: [existingInteraction] };
    state.deliverables.project_test = [{ id: "prototype", title: "Prototype", lines: [], version: 2, status: "approved", artifact }];
    store.write(state);
    const service = new ProjectService(store);
    const createdInteraction = { id: "persist-after-refresh", label: "Persist after refresh", description: "Saved state survives reload", steps: [{ action: "click" as const, selector: "#submit" }], expected: { selector: "#status", text: "Saved" } };
    const updated = await service.repairPrototype("project_test", { version: 2, request: "Add browser evidence for persistence after a page refresh.", filePaths: ["app.js"], interactionIds: [createdInteraction.id] }, async (_project, _settings, deliverables, request) => {
      expect(request).toContain("系统已将 current-artifact/ 原子复制为 artifact/ 初始候选");
      expect(request).toContain("禁止重新复制、清空或用 current-artifact/ 覆盖已修改的 artifact/");
      expect(request).not.toContain("复制 current-artifact 到 artifact");
      const current = deliverables.find((item) => item.id === "prototype")!;
      return { ...current, artifact: { ...structuredClone(current.artifact!), interactions: [existingInteraction, createdInteraction], visualReview: fixtureVisualReview() } };
    });
    expect(updated).toMatchObject({ version: 3, status: "review", artifact: { repair: { changedFiles: ["specpilot-interactions.json"] } } });
    expect(updated?.artifact?.files).toEqual(artifact.files);
    expect(updated?.artifact?.interactions?.map((interaction) => interaction.id)).toEqual(["submit", "persist-after-refresh"]);
    expect(updated?.artifact?.repair?.validationImpact?.affectedInteractionIds).toContain("persist-after-refresh");
    expect(store.read().deliverableHistory.project_test.prototype[0].artifact).toEqual(artifact);
  });

  it("rejects an existing-project repair that drops unmodeled page wiring", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-existing-wiring-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const project = fixtureProject();
    project.type = "existing";
    project.analysis.projectKind = "existing-project";
    const finding: PrototypeVisualFinding = { id: "hero", severity: "medium", category: "hierarchy", resolution: "code", evidence: "层级需要调整", issue: "标题层级", recommendation: "调整标题层级" };
    const artifact: PrototypeArtifact = {
      kind: "html", contractVersion: 1, entryPath: "index.html", generatedAt: "before",
      files: [{ path: "index.html", mimeType: "text/html", content: '<main><h1>工作台</h1><a href="/history">历史</a><button id="save">保存</button></main>' }],
      interactions: [{ id: "save", label: "保存", description: "保存", steps: [{ action: "click" as const, selector: "#save" }], expected: { selector: "main", text: "工作台" } }],
      visualReview: fixtureVisualReview("attention", [finding])
    };
    const state = emptyState(); state.projects = [project];
    state.deliverables.project_test = [{ id: "prototype", title: "Prototype", lines: [], version: 2, status: "review", artifact }];
    store.write(state);
    const service = new ProjectService(store);
    let repairPrompt = "";
    await expect(service.repairPrototype("project_test", { version: 2, reviewCheckedAt: artifact.visualReview!.checkedAt, findingIds: [finding.id] }, async (_project, _settings, deliverables, request) => {
      repairPrompt = request;
      const current = deliverables.find(item => item.id === "prototype")!;
      return { ...current, artifact: { ...structuredClone(current.artifact!), files: [{ ...current.artifact!.files[0], content: '<main><h1>工作台</h1><button id="save">保存</button></main>' }], visualReview: fixtureVisualReview("attention", [finding]) } };
    })).rejects.toMatchObject({ code: "PROTOTYPE_REPAIR_WIRING_LOST" });
    expect(repairPrompt).toContain("existing-project wiring");
    expect(repairPrompt).toContain("links");
    expect(service.getDeliverables("project_test")?.find(item => item.id === "prototype")?.version).toBe(2);
  });

  it("rejects duplicate functional scenario IDs before starting the Provider", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-duplicate-repair-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [fixtureProject()];
    state.deliverables.project_test = [{ id: "prototype", title: "Prototype", lines: [], version: 1, status: "review", artifact: { kind: "html", generatedAt: "before", entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<main></main>" }], interactions: [] } }];
    store.write(state);
    const generate = vi.fn();
    await expect(new ProjectService(store).repairPrototype("project_test", { version: 1, request: "Create two deterministic browser acceptance scenarios.", filePaths: ["index.html"], interactionIds: ["new-flow", " new-flow "] }, generate)).rejects.toMatchObject({ code: "PROTOTYPE_REPAIR_INVALID" });
    expect(generate).not.toHaveBeenCalled();
  });

  it.each([false, true])("enforces persisted functional scope during recovery (outside scope: %s)", (outsideScope) => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-functional-recovery-")); directories.push(directory);
    const workspace = join(directory, "candidate");
    mkdirSync(join(workspace, "artifact"), { recursive: true });
    const interaction = { id: "submit", label: "Submit", description: "Submit", steps: [{ action: "click" as const, selector: "#submit" }], expected: { selector: "#status", text: "Saved" } };
    const files = [
      { path: "index.html", content: "<button id='submit'>Submit</button><p id='status'>Ready</p>", mimeType: "text/html" },
      { path: "app.js", content: "const result = 'before';", mimeType: "application/javascript" }
    ];
    const state = emptyState(); state.projects = [fixtureProject()];
    state.deliverables.project_test = [{ id: "prototype", title: "Prototype", lines: [], version: 2, status: "approved", artifact: { kind: "html", generatedAt: "before", contractVersion: 1, entryPath: "index.html", files, interactions: [interaction] } }];
    state.prototypeRepairJobs.project_test = [{ id: "job", projectId: "project_test", baseVersion: 2, findingIds: [], functionalRepair: { request: "Repair deterministic submission", filePaths: ["app.js"], interactionIds: ["submit"] }, workspace, status: "failed", phase: "editing", startedAt: "before", updatedAt: "before" }];
    files.forEach(file => writeFileSync(join(workspace, "artifact", file.path), file.path === "app.js" ? "const result = 'fixed';" : file.content + (outsideScope ? "extra" : "")));
    writeFileSync(join(workspace, "artifact", "specpilot-interactions.json"), JSON.stringify({ contractVersion: 1, entryPath: "index.html", interactions: [interaction] }));
    const store = new StateStore(join(directory, "state.json")); store.write(state);
    const service = new ProjectService(store);
    // Isolate promotion scope; structural quality has independent coverage.
    const quality = vi.spyOn(prototypeQuality, "prototypeQualityIssues").mockReturnValue([]);
    try {
      if (outsideScope) {
        expect(() => service.recoverPrototypeRepair("project_test", "job")).toThrow(expect.objectContaining({ code: "PROTOTYPE_REPAIR_SCOPE_EXCEEDED" }));
        expect(service.getDeliverables("project_test")![0].version).toBe(2);
        expect(store.read().prototypeRepairJobs.project_test[0].status).toBe("failed");
      } else {
        expect(service.recoverPrototypeRepair("project_test", "job")).toMatchObject({ version: 3, status: "review", artifact: { repair: { changedFiles: ["app.js"] } } });
        expect(store.read().deliverableHistory.project_test.prototype[0].version).toBe(2);
      }
    } finally { quality.mockRestore(); }
  });

  it("recovers a contract-only candidate that creates the persisted requested scenario", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-contract-recovery-")); directories.push(directory);
    const workspace = join(directory, "candidate");
    mkdirSync(join(workspace, "artifact"), { recursive: true });
    const existingInteraction = { id: "submit", label: "Submit", description: "Submit", steps: [{ action: "click" as const, selector: "#submit" }], expected: { selector: "#status", text: "Saved" } };
    const newInteraction = { id: "refresh-state", label: "Refresh state", description: "Refresh keeps state", steps: [{ action: "click" as const, selector: "#submit" }], expected: { selector: "#status", text: "Saved" } };
    const files = [{ path: "index.html", content: "<button id='submit'>Submit</button><p id='status'>Saved</p>", mimeType: "text/html" }];
    const state = emptyState(); state.projects = [fixtureProject()];
    state.deliverables.project_test = [{ id: "prototype", title: "Prototype", lines: [], version: 2, status: "approved", artifact: { kind: "html", generatedAt: "before", contractVersion: 1, entryPath: "index.html", files, interactions: [existingInteraction] } }];
    state.prototypeRepairJobs.project_test = [{ id: "job", projectId: "project_test", baseVersion: 2, findingIds: [], functionalRepair: { request: "Add refresh acceptance evidence", filePaths: ["index.html"], interactionIds: ["refresh-state"] }, workspace, status: "failed", phase: "editing", startedAt: "before", updatedAt: "before" }];
    writeFileSync(join(workspace, "artifact", "index.html"), files[0].content);
    writeFileSync(join(workspace, "artifact", "specpilot-interactions.json"), JSON.stringify({ contractVersion: 1, entryPath: "index.html", interactions: [existingInteraction, newInteraction] }));
    const store = new StateStore(join(directory, "state.json")); store.write(state);
    const quality = vi.spyOn(prototypeQuality, "prototypeQualityIssues").mockReturnValue([]);
    try {
      const recovered = new ProjectService(store).recoverPrototypeRepair("project_test", "job");
      expect(recovered).toMatchObject({ version: 3, artifact: { repair: { changedFiles: ["specpilot-interactions.json"] } } });
      expect(recovered?.artifact?.repair?.validationImpact?.affectedInteractionIds).toContain("refresh-state");
    } finally { quality.mockRestore(); }
  });

  it.each(["explicit", "persistent-root", "legacy-root"])("recovers the inspected generation candidate without resynchronizing starter chrome (%s)", (source) => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-generation-recovery-readonly-")); directories.push(directory);
    const runRoot = source === "legacy-root" ? join(process.cwd(), ".specpilot", "prototype-runs") : join(directory, "runs");
    const projectId = source === "explicit" ? "project_test" : `recovery_${source}_${Date.now()}`;
    const workspace = source === "explicit" ? join(directory, "runs", projectId, "candidate") : join(runRoot, projectId, "candidate");
    if (source === "legacy-root") directories.push(join(runRoot, projectId));
    const previousRoot = process.env.SPECPILOT_PROTOTYPE_RUN_DIR;
    process.env.SPECPILOT_PROTOTYPE_RUN_DIR = join(directory, "runs");
    mkdirSync(join(workspace, "artifact"), { recursive: true });
    mkdirSync(join(workspace, "design"), { recursive: true });
    const candidate = '<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body><aside><nav><a href="#customers">客户</a></nav></aside><main id="customers"><button id="start">开始</button><p id="status">已开始</p></main></body></html>';
    writeFileSync(join(workspace, "artifact", "index.html"), candidate);
    writeFileSync(join(workspace, "artifact", "specpilot-interactions.json"), JSON.stringify({ contractVersion: 1, entryPath: "index.html", interactions: [{ id: "start", label: "开始", description: "开始", steps: [{ action: "click", selector: "#start" }], expected: { selector: "#status", text: "已开始" } }] }));
    writeFileSync(join(workspace, "design", "index.html"), '<html><aside><nav><a href="#old">旧模板</a></nav></aside><main>旧页面</main></html>');
    writeFileSync(join(workspace, "design", "login.html"), '<html><main>无关登录页</main></html>');
    writeFileSync(join(workspace, "design", "shell.css"), ':root{--bg:#fff}');
    const selectedContext: PrototypeGenerationContext = { selectedAt: "2026-10-24T00:00:00.000Z", starter: { id: "starter-fixture", source: "starter", kind: "starter", label: "Fixture starter", description: "", version: 1, files: [] }, assetPacks: [] };
    writeFileSync(join(workspace, "generation-context.json"), JSON.stringify(selectedContext));
    const brief = buildPrototypeBriefSnapshot(fixtureProject(), { version: 1, productType: "tool", audience: ["用户"], goal: "开始", pageMap: [{ id: "main", title: "主界面", purpose: "开始", route: "index.html" }], states: [{ id: "initial", label: "初始", description: "等待开始", required: true }], visualDirection: { principles: ["主任务"], palette: ["中性"], typography: ["易读"], layout: ["工作区"], components: ["按钮"] }, acceptanceCriteria: ["可以开始"] }, selectedContext);
    writeFileSync(join(workspace, "artifact", "specpilot-brief.json"), JSON.stringify(brief));
    const state = emptyState(); state.projects = [{ ...fixtureProject(), id: projectId }];
    state.deliverables[projectId] = [{ id: "prototype", title: "原型", lines: ["原型"], version: 1, status: "review" }];
    const store = new StateStore(join(directory, "state.json")); store.write(state);
    const quality = vi.spyOn(prototypeQuality, "prototypeQualityIssues").mockReturnValue([]);
    try {
      const recovered = new ProjectService(store).recoverPrototypeGeneration(projectId, source === "explicit" ? workspace : undefined);
      expect(recovered).toMatchObject({ version: 2, status: "review" });
      expect(recovered?.artifact?.files.find((file) => file.path === "index.html")?.content).toBe(candidate);
      expect(recovered?.artifact?.generationContext).toEqual(selectedContext);
      expect(readFileSync(join(workspace, "artifact", "index.html"), "utf8")).toBe(candidate);
      expect(existsSync(join(workspace, "artifact", "login.html"))).toBe(false);
      writeFileSync(join(workspace, "generation-context.json"), JSON.stringify({ ...selectedContext, starter: { ...selectedContext.starter, id: "another-starter" } }));
      expect(() => new ProjectService(store).recoverPrototypeGeneration(projectId, workspace)).toThrow(expect.objectContaining({ code: "PROTOTYPE_RECOVERY_CONTEXT_INVALID" }));
      writeFileSync(join(workspace, "generation-context.json"), '{broken');
      expect(() => new ProjectService(store).recoverPrototypeGeneration(projectId, workspace)).toThrow(expect.objectContaining({ code: "PROTOTYPE_RECOVERY_CONTEXT_INVALID" }));
      expect(new ProjectService(store).getDeliverables(projectId)?.find(item => item.id === "prototype")?.version).toBe(2);
    } finally {
      quality.mockRestore();
      if (previousRoot === undefined) delete process.env.SPECPILOT_PROTOTYPE_RUN_DIR; else process.env.SPECPILOT_PROTOTYPE_RUN_DIR = previousRoot;
    }
  });

  it("versions image mappings and freezes them in task snapshots", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-image-mapping-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [fixtureProject()];
    state.projects[0].materials = [{ id: "photo", label: "photo.png", name: "photo.png", type: "asset", purpose: "asset", mimeType: "image/png", storageKey: "photo.png", version: 1 }];
    store.write(state);
    const service = new ProjectService(store);
    const mapping = { title: "人像", category: "人像", gallery: "山间", order: 1, alt: "窗边人像", source: "用户上传", kind: "photograph" };
    const updated = service.updateProjectImageMapping("project_test", "photo", mapping)!;
    expect(updated.materials[0]).toMatchObject({ version: 2, imageMapping: mapping });
    expect(service.projectMaterialVersions("project_test", "photo")?.find(item => item.version === 1)?.imageMapping).toBeUndefined();
    const task = service.startAgentTask("project_test", "实现作品集", ["photo"])!.tasks[0];
    service.captureAgentTaskMaterials("project_test", task.id);
    expect(task.materialSnapshots?.[0].imageMapping).toEqual(mapping);
    service.updateProjectImageMapping("project_test", "photo", { ...mapping, title: "新标题" });
    expect(task.materialSnapshots?.[0].imageMapping?.title).toBe("人像");
    expect(store.read().projects[0].materials[0].imageMapping?.title).toBe("新标题");
    service.updateProjectImageMapping("project_test", "photo", null);
    expect(updated.materials[0].imageMapping).toBeUndefined();
    expect(() => service.updateProjectImageMapping("project_test", "photo", { ...mapping, order: -1 })).toThrow("映射字段");
    updated.materials[0].purpose = "reference";
    expect(() => service.updateProjectImageMapping("project_test", "photo", mapping)).toThrow("最终直接使用");
  });

  it("retains current image bytes when deleting a metadata-only history version", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-image-history-")); directories.push(directory);
    const previousMaterialDir = process.env.SPECPILOT_MATERIAL_DIR;
    process.env.SPECPILOT_MATERIAL_DIR = join(directory, "materials");
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState(); state.projects = [fixtureProject()]; store.write(state);
      const service = new ProjectService(store);
      const bytes = Buffer.from([137, 80, 78, 71, 255, 0, 128]);
      const material = service.addProjectMaterial("project_test", { type: "asset", purpose: "asset", sourceKind: "asset", label: "photo.png", name: "photo.png", mimeType: "image/png", contentBase64: bytes.toString("base64") })!.materials[0];
      service.updateProjectImageMapping("project_test", material.id!, { title: "Portrait", category: "People", gallery: "Studio", order: 1, alt: "Portrait", source: "User upload", kind: "photograph" });
      expect(service.removeProjectMaterialVersion("project_test", material.id!, 1)).toMatchObject({ versions: [{ version: 2 }] });
      expect(existsSync(join(directory, "materials", material.storageKey!))).toBe(true);
      expect(new ProjectService(store).downloadProjectMaterial("project_test", material.id!)?.content).toEqual(bytes);
    } finally {
      if (previousMaterialDir === undefined) delete process.env.SPECPILOT_MATERIAL_DIR;
      else process.env.SPECPILOT_MATERIAL_DIR = previousMaterialDir;
    }
  });

  it("decodes binary prototype images without corrupting stored bytes and serves requested historical versions", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-image-download-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [fixtureProject()];
    const bytes = Buffer.from([137, 80, 78, 71, 255, 0, 128]);
    state.deliverables.project_test = [{ id: "prototype", title: "图片原型", lines: [], version: 2, artifact: { kind: "html", entryPath: "index.html", generatedAt: "2026-09-09T00:00:00Z", files: [{ path: "index.html", mimeType: "text/html", content: "<h1>v2</h1>" }, { path: "photo.png", mimeType: "image/png", encoding: "base64", content: bytes.toString("base64") }] } }];
    state.deliverableHistory.project_test = {
      prototype: [{ id: "prototype", title: "图片原型", lines: [], version: 1, artifact: { kind: "html", entryPath: "index.html", generatedAt: "2026-09-08T00:00:00Z", files: [{ path: "index.html", mimeType: "text/html", content: "<h1>v1</h1>" }] } }]
    };
    store.write(state);
    const service = new ProjectService(store);
    expect(service.downloadPrototypeArtifactFile("project_test", "photo.png")?.content).toEqual(bytes);
    expect(service.downloadPrototypeArtifactFile("project_test", "index.html")?.content.toString("utf8")).toBe("<h1>v2</h1>");
    expect(service.downloadPrototypeArtifactFile("project_test", "index.html", 1)?.content.toString("utf8")).toBe("<h1>v1</h1>");
  });

  it("creates a scoped visual repair revision without regenerating other deliverables", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-visual-repair-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [fixtureProject()];
    const review = fixtureVisualReview("attention", [{ id: "hero", severity: "high", category: "hierarchy", viewport: "both", target: "hero", requirementIds: ["requirement-start"], moduleIds: ["module-home"], evidence: "主操作不突出", issue: "首屏层级不足", recommendation: "提升主操作层级" }]);
    const brief = {
      version: 2 as const, snapshotId: "brief-repair", createdAt: "now", productType: "website", audience: ["访客"], goal: "开始体验",
      pageMap: [{ id: "home", title: "首页", purpose: "开始体验", route: "/" }, { id: "about", title: "关于", purpose: "了解背景", route: "/about" }], states: [],
      visualDirection: { principles: [], palette: [], typography: [], layout: [], components: [] }, acceptanceCriteria: [], facts: [], assumptions: [],
      modules: [{ id: "module-home", pageId: "home", title: "首屏", purpose: "开始体验" }, { id: "module-about", pageId: "about", title: "关于内容", purpose: "了解背景" }],
      designSystem: { source: "project-derived" as const, label: "项目生成", tokenFiles: [] }, assetBindings: [],
      interactionRequirements: [{ id: "requirement-start", label: "开始体验" }, { id: "requirement-about", label: "查看关于" }],
      viewports: [{ id: "desktop" as const, width: 1440, height: 900, acceptanceCriteria: [] }, { id: "mobile" as const, width: 390, height: 844, acceptanceCriteria: [] }]
    };
    state.deliverables.project_test = [
      { id: "prd", title: "需求", lines: ["保持不变"], version: 2, status: "approved" },
      { id: "prototype", title: "原型", lines: ["首页"], version: 2, status: "review", prototypeValidation: { version: 2, passed: true, checkedAt: "2026-09-08T00:00:00.000Z", results: [{ interactionId: "start", status: "passed", message: "通过" }] }, artifact: { kind: "html", contractVersion: 1, entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<button id='start'>开始</button>" }], brief, interactions: [{ id: "start", label: "开始", description: "开始", requirementIds: ["requirement-start"], steps: [{ action: "click", selector: "#start" }], expected: { selector: "#start", text: "开始" } }, { id: "about", label: "关于", description: "查看关于", requirementIds: ["requirement-about"], steps: [], expected: { selector: "#about" } }], visualReview: review, generatedAt: "2026-09-08T00:00:00.000Z" } }
    ];
    store.write(state);
    const service = new ProjectService(store);
    service.getDeliverables("project_test")![1].artifact!.visualReview!.findings![0].resolution = "asset";
    await expect(service.repairPrototype("project_test", { version: 2, reviewCheckedAt: review.checkedAt, findingIds: ["hero"] })).rejects.toMatchObject({ code: "PROTOTYPE_REPAIR_NOT_CODE" });
    service.getDeliverables("project_test")![1].artifact!.visualReview!.findings![0].resolution = "code";
    let repairRequest = "";
    const updated = await service.repairPrototype("project_test", { version: 2, reviewCheckedAt: review.checkedAt, findingIds: ["hero"] }, async (_project, _settings, deliverables, request, _progress, selectedFindings) => {
      repairRequest = request;
      expect(selectedFindings).toEqual([expect.objectContaining({ id: "hero", resolution: "code" })]);
      const prototype = deliverables.find(item => item.id === "prototype")!;
      return { ...prototype, artifact: { ...prototype.artifact!, files: [{ ...prototype.artifact!.files[0], content: "<button id='start'>开始体验</button>" }], visualReview: fixtureVisualReview("passed") } };
    });
    expect(updated?.version).toBe(3);
    expect(store.read().prototypeRepairJobs.project_test[0]).toMatchObject({ status: "completed", resultVersion: 3, phase: "saving" });
    expect(store.read().prototypeRepairJobs.project_test[0].allowedFiles).toEqual(["index.html"]);
    expect(store.read().improvementRuns.project_test[0]).toMatchObject({ status: "awaiting-validation", baseVersion: 2, candidateVersion: 3, trigger: "visual", findingIds: ["hero"], maxAttempts: 1, evidence: { after: expect.arrayContaining(["prototype:v3"]) } });
    expect(updated?.artifact?.repair).toMatchObject({ baseVersion: 2, changedFiles: ["index.html"], findings: [{ id: "hero" }] });
    expect(updated?.prototypeValidation).toBeUndefined();
    expect(repairRequest).toContain("系统已将 current-artifact/ 原子复制为 artifact/ 初始候选");
    expect(repairRequest).toContain("禁止重新复制、清空或用 current-artifact/ 覆盖已修改的 artifact/");
    expect(repairRequest).not.toContain("复制 current-artifact 到 artifact");
    expect(repairRequest).toContain("不得修改 specpilot-interactions.json、交互步骤、断言、视口元数据或新增交互");
    expect(repairRequest).toContain('"snapshotId": "brief-repair"');
    expect(repairRequest).toContain('"id": "requirement-start"');
    expect(repairRequest).toContain('"id": "module-home"');
    expect(repairRequest).not.toContain("requirement-about");
    expect(repairRequest).not.toContain("module-about");
    expect(service.getDeliverables("project_test")?.find(item => item.id === "prd")?.version).toBe(2);
    expect(service.revisions("project_test")[0].affectedDeliverables).toEqual(["prototype"]);
  });

  it("rejects multiple findings before creating an improvement run", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-improvement-run-boundary-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [fixtureProject()];
    const review = fixtureVisualReview("attention", [
      { id: "hero", severity: "high", category: "hierarchy", resolution: "code", evidence: "a", issue: "a", recommendation: "a" },
      { id: "table", severity: "medium", category: "responsive", resolution: "code", evidence: "b", issue: "b", recommendation: "b" }
    ]);
    state.deliverables.project_test = [{ id: "prototype", title: "原型", lines: [], version: 1, status: "review", artifact: { kind: "html", entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<main/>" }], interactions: [], visualReview: review, generatedAt: "before" } }];
    store.write(state);
    const generate = vi.fn();
    await expect(new ProjectService(store).repairPrototype("project_test", { version: 1, reviewCheckedAt: review.checkedAt, findingIds: ["hero", "table"] }, generate)).rejects.toMatchObject({ code: "PROTOTYPE_REPAIR_INVALID" });
    expect(generate).not.toHaveBeenCalled();
    expect(store.read().improvementRuns.project_test || []).toHaveLength(0);
  });

  it("inherits unaffected evidence and merges only the pending repair validation", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-repair-impact-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    const project = fixtureProject();
    project.analysis.coreLoop = ["查看工作项", "处理工作项"];
    const brief = buildPrototypeBriefSnapshot(project, {
      version: 1, productType: "saas", audience: ["运营"], goal: "处理工作项",
      pageMap: [{ id: "home", title: "工作台", purpose: "查看工作项", route: "index.html" }, { id: "detail", title: "详情", purpose: "处理工作项", route: "detail.html" }],
      states: [{ id: "ready", label: "就绪", description: "可以处理", required: true }],
      visualDirection: { principles: ["任务优先"], palette: ["中性"], typography: ["易读"], layout: ["清晰"], components: ["按钮"] }, acceptanceCriteria: ["流程可用"]
    }, undefined, "2026-09-10T00:00:00.000Z");
    const interactions = [
      { id: "home", label: "查看", description: "查看工作项", requirementIds: [brief.interactionRequirements[0].id], moduleIds: [brief.modules[0].id], fileDependencies: ["index.html", "home.css"], steps: [{ action: "click" as const, selector: "#home" }], expected: { selector: "#home" } },
      { id: "detail", label: "处理", description: "处理工作项", requirementIds: [brief.interactionRequirements[1].id], moduleIds: [brief.modules[1].id], fileDependencies: ["index.html", "detail.html", "detail.css"], steps: [{ action: "click" as const, selector: "#detail" }], expected: { selector: "#detail" } }
    ];
    const finding: PrototypeVisualFinding = { id: "detail", severity: "high", category: "hierarchy", resolution: "code", requirementIds: [brief.interactionRequirements[1].id], moduleIds: [brief.modules[1].id], evidence: "详情操作不突出", issue: "详情层级不足", recommendation: "提高层级" };
    const review = fixtureVisualReview("attention", [finding]);
    const evidence = interactions.flatMap((interaction) => (["desktop", "mobile"] as const).map((viewport) => ({ interactionId: interaction.id, viewport, status: "passed" as const, message: "通过" })));
    state.projects = [project];
    state.deliverables.project_test = [{
      id: "prototype", title: "工作台", lines: [], version: 2, status: "review",
      prototypeValidation: { version: 2, passed: true, checkedAt: "before", results: interactions.map((interaction) => ({ interactionId: interaction.id, status: "passed", message: "通过" })), evidence, checks: { viewports: [{ viewport: "desktop", width: 1440, height: 900, overflow: false, brokenImages: 0, interactionIds: ["home", "detail"] }, { viewport: "mobile", width: 390, height: 844, overflow: false, brokenImages: 0, interactionIds: ["home", "detail"] }] } },
      artifact: { kind: "html", contractVersion: 1, entryPath: "index.html", brief, interactions, visualReview: review, generatedAt: "before", files: [
        { path: "index.html", mimeType: "text/html", content: "<main></main>" },
        { path: "home.css", mimeType: "text/css", content: ".home{}" },
        { path: "detail.html", mimeType: "text/html", content: "<main id='detail'></main>" },
        { path: "detail.css", mimeType: "text/css", content: ".detail{}" }
      ] }
    }];
    store.write(state);
    const service = new ProjectService(store);
    const updated = await service.repairPrototype("project_test", { version: 2, reviewCheckedAt: review.checkedAt, findingIds: ["detail"] }, async (_project, _settings, deliverables) => {
      const current = deliverables[0];
      return { ...current, artifact: { ...current.artifact!, files: current.artifact!.files.map((file) => file.path === "detail.css" ? { ...file, content: ".detail{display:grid}" } : file), visualReview: fixtureVisualReview("passed") } };
    });
    expect(updated?.artifact?.repair?.validationImpact).toMatchObject({ fullRevalidation: false, affectedInteractionIds: ["detail"], preservedInteractionIds: ["home"] });
    expect(updated?.prototypeValidation).toMatchObject({ version: 3, passed: false, pendingInteractionIds: ["detail"], inheritedFromVersion: 2, results: [{ interactionId: "home" }] });
    expect(updated?.prototypeValidation?.evidence?.map((item) => item.interactionId)).toEqual(["home", "home"]);
    await expect(Promise.resolve().then(() => service.recordPrototypeValidation("project_test", 3, [{ interactionId: "home", status: "passed", message: "错误范围" }]))).rejects.toThrow("待验证范围不一致");
    const checks = { viewports: [{ viewport: "desktop" as const, width: 1440, height: 900, overflow: false, brokenImages: 0, interactionIds: ["detail"] }, { viewport: "mobile" as const, width: 390, height: 844, overflow: false, brokenImages: 0, interactionIds: ["detail"] }] };
    const detailEvidence = (["desktop", "mobile"] as const).map((viewport) => ({ interactionId: "detail", viewport, status: "passed" as const, message: "通过" }));
    const validated = service.recordPrototypeValidation("project_test", 3, [{ interactionId: "detail", status: "passed", message: "通过" }], checks, detailEvidence);
    expect(validated?.prototypeValidation).toMatchObject({ version: 3, passed: true, results: expect.arrayContaining([expect.objectContaining({ interactionId: "home" }), expect.objectContaining({ interactionId: "detail" })]), coverage: { passed: true } });
    expect(validated?.prototypeValidation?.pendingInteractionIds).toBeUndefined();
  });

  it("persists frequent Agent observations without rewriting the main snapshot and keeps lifecycle saves immediate", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-agent-progress-")); directories.push(directory);
    const file = join(directory, "state.json");
    const store = new StateStore(file);
    const state = emptyState(); state.projects = [fixtureProject()]; store.write(state);
    const service = new ProjectService(store);
    const task = service.startAgentTask("project_test", "Observe progress")!.tasks[0];
    const agent = service.agentStatus("project_test")!;
    task.status = "running"; task.startedAt = new Date().toISOString(); service.updateAgentState("project_test", agent);
    const before = readFileSync(file, "utf8");
    const writes = vi.spyOn(store, "write");
    for (let index = 0; index < 50; index += 1) {
      task.lastHeartbeatAt = new Date().toISOString(); agent.logs.push(`observed-${index}`);
      service.updateAgentProgress("project_test", agent);
    }
    expect(writes).not.toHaveBeenCalled();
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(new StateStore(file).read().agents.project_test.logs.at(-1)).toBe("observed-49");
    task.status = "cancelled"; service.updateAgentState("project_test", agent);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(new StateStore(file).read().agents.project_test.tasks[0].status).toBe("cancelled");
    service.removeProject("project_test");
    expect(readdirSync(`${file}.runtime`)).toEqual([]);
    expect(() => service.updateAgentProgress("project_test", agent)).toThrow("项目已移除");
  });

  it("persists failure phase, preserves the old version, and releases the lock", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-repair-failure-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [fixtureProject()];
    const review = fixtureVisualReview("attention", [{ id: "hero", severity: "high", category: "hierarchy", evidence: "test", issue: "test", recommendation: "test" }]);
    state.deliverables.project_test = [{ id: "prototype", title: "test", lines: [], version: 3, artifact: {
      kind: "html", entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<h1>test</h1>" }], generatedAt: "now", visualReview: review
    } }];
    store.write(state); const service = new ProjectService(store);
    const input = { version: 3, reviewCheckedAt: review.checkedAt, findingIds: ["hero"] };
    const persist = vi.spyOn(store, "write");
    let lateProgress: ((progress: import("../domain/project/types").PrototypeRepairProgress) => void) | undefined;
    await expect(service.repairPrototype("project_test", input, async (_project, _settings, _deliverables, _request, progress) => {
      lateProgress = progress;
      progress?.({ phase: "editing", workspace: "/tmp/evidence" });
      const writes = persist.mock.calls.length;
      for (let index = 0; index < 100; index += 1) progress?.({ phase: "editing", activity: { summary: `activity-${index}`, at: new Date().toISOString() } });
      expect(persist.mock.calls.length).toBe(writes);
      expect(service.prototypeRepairJobs("project_test")[0].activity?.summary).toBe("activity-99");
      progress?.({ phase: "reviewing", workspace: "/tmp/evidence" });
      throw new ProjectServiceError("TEST_REVIEW_FAILED", "invalid review");
    })).rejects.toMatchObject({ code: "TEST_REVIEW_FAILED" });
    const writesAfterFailure = persist.mock.calls.length;
    lateProgress?.({ phase: "editing", activity: { summary: "late event", at: new Date().toISOString() } });
    expect(persist.mock.calls.length).toBe(writesAfterFailure);
    expect(store.read().prototypeRepairJobs.project_test[0].activity?.summary).toBe("activity-99");
    expect(store.read().deliverables.project_test[0].version).toBe(3);
    expect(service.prototypeRepairJobs("project_test")[0]).toMatchObject({ status: "failed", phase: "reviewing", workspace: "/tmp/evidence", error: { code: "TEST_REVIEW_FAILED" } });
    await expect(service.repairPrototype("project_test", input, async () => { throw new Error("second"); })).rejects.toThrow("second");
    expect(service.prototypeRepairJobs("project_test")).toHaveLength(2);
    expect(new ProjectService(store).prototypeRepairJobs("project_test")[0].status).toBe("failed");
  });

  it("stores the terminal provider cause instead of a long startup warning prefix", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-repair-provider-failure-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [fixtureProject()];
    const review = fixtureVisualReview("attention", [{ id: "hero", severity: "high", category: "hierarchy", evidence: "test", issue: "test", recommendation: "test" }]);
    state.deliverables.project_test = [{ id: "prototype", title: "test", lines: [], version: 3, artifact: {
      kind: "html", entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<h1>test</h1>" }], generatedAt: "now", visualReview: review
    } }];
    store.write(state); const service = new ProjectService(store);
    const input = { version: 3, reviewCheckedAt: review.checkedAt, findingIds: ["hero"] };
    const raw = `Reading additional input from stdin...\n2026 WARN codex_core_plugins::remote::sync: ${"x".repeat(2_200)} api_key=sk-private failed\nFATAL: focused repair exited before producing a final response`;
    await expect(service.repairPrototype("project_test", input, async () => { throw new ProviderRuntimeError("AGENT_EXECUTION_FAILED", raw); })).rejects.toMatchObject({ code: "AGENT_EXECUTION_FAILED" });
    const error = service.prototypeRepairJobs("project_test")[0].error!;
    expect(error.message).toContain("FATAL: focused repair exited before producing a final response");
    expect(error.message).not.toContain("codex_core_plugins");
    expect(error.message).not.toContain("sk-private");
    expect(error.message.length).toBeLessThanOrEqual(800);
  });

  it("normalizes a legacy execution error caused by model capacity into provider unavailable", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-repair-provider-capacity-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [fixtureProject()];
    const review = fixtureVisualReview("attention", [{ id: "hero", severity: "high", category: "hierarchy", evidence: "test", issue: "test", recommendation: "test" }]);
    state.deliverables.project_test = [{ id: "prototype", title: "test", lines: [], version: 3, artifact: {
      kind: "html", entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<h1>test</h1>" }], generatedAt: "now", visualReview: review
    } }];
    store.write(state); const service = new ProjectService(store);
    const input = { version: 3, reviewCheckedAt: review.checkedAt, findingIds: ["hero"] };
    await expect(service.repairPrototype("project_test", input, async () => { throw new ProviderRuntimeError("AGENT_EXECUTION_FAILED", "ERROR: Selected model is at capacity. Please try a different model."); })).rejects.toMatchObject({ code: "AGENT_EXECUTION_FAILED" });
    expect(service.prototypeRepairJobs("project_test")[0].error).toEqual({ code: "AGENT_PROVIDER_UNAVAILABLE", message: "Provider 当前容量已满，自动重试后仍未恢复" });
  });

  it("marks persisted running jobs interrupted on restart without rerunning them", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-repair-restart-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [fixtureProject()];
    state.prototypeRepairJobs.project_test = [{ id: "job", projectId: "project_test", baseVersion: 3, findingIds: ["hero"], status: "running", phase: "editing", startedAt: "then", updatedAt: "then" }];
    store.write(state);
    expect(new ProjectService(store).prototypeRepairJobs("project_test")[0]).toMatchObject({ status: "interrupted", phase: "editing", error: { code: "PROTOTYPE_REPAIR_INTERRUPTED" } });
    expect(store.read().prototypeRepairJobs.project_test[0].finishedAt).toBeTruthy();
  });

  it("keeps both prototype candidates and invalidates validation when selecting a variant", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-prototype-variant-selection-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    const baseArtifact = { kind: "html" as const, contractVersion: 1 as const, entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<h1>主方案</h1>" }], interactions: [{ id: "start", label: "开始", description: "开始", steps: [], expected: { selector: "h1", text: "主方案" } }], generatedAt: "2026-09-01T00:00:00.000Z" };
    const alternative = { ...baseArtifact, id: "variant-editorial", label: "编辑式方案", visualMode: "editorial" as const, files: [{ path: "index.html", mimeType: "text/html", content: "<h1>编辑式方案</h1>" }] };
    state.deliverables.project_test = [{ id: "prototype", title: "可运行原型", lines: ["首页"], version: 2, status: "approved", artifact: { ...baseArtifact, variants: [alternative] }, prototypeValidation: { version: 2, passed: true, checkedAt: "2026-09-01T00:01:00.000Z", results: [{ interactionId: "start", status: "passed", message: "通过" }] } }];
    store.write(state);
    const service = new ProjectService(store);

    const selected = service.selectPrototypeVariant("project_test", "variant-editorial")!;
    expect(selected.version).toBe(3);
    expect(selected.status).toBe("review");
    expect(selected.prototypeValidation).toBeUndefined();
    expect(selected.artifact?.selectedVariantId).toBe("variant-editorial");
    expect(selected.artifact?.variants?.map((item) => item.id)).toEqual(["variant-editorial", "variant-primary"]);

    const selectedAgain = service.selectPrototypeVariant("project_test", "variant-primary")!;
    expect(selectedAgain.version).toBe(4);
    expect(selectedAgain.artifact?.selectedVariantId).toBe("variant-primary");
    expect(selectedAgain.artifact?.variants?.map((item) => item.id)).toEqual(["variant-editorial", "variant-primary"]);
  });

  it("builds and persists project truth from real project records", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-project-truth-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    state.projects[0].materials = [{ id: "material_rules", type: "document", purpose: "constraint", sourceKind: "document", label: "玩法规则.md", name: "玩法规则.md", content: "真实玩法规则", createdAt: "2026-09-04T00:00:00.000Z", updatedAt: "2026-09-04T00:00:00.000Z" }];
    state.deliverables.project_test = [{ id: "prd", title: "产品需求文档", lines: ["核心流程"], version: 1, status: "draft", updatedAt: "2026-09-04T00:01:00.000Z" }];
    store.write(state);
    const service = new ProjectService(store);

    const truth = service.projectTruth("project_test")!;
    expect(truth.goal).toBe("测试项目");
    expect(truth.confirmedRequirements).toEqual(["首页"]);
    expect(truth.constraints).toEqual(["约束资料：玩法规则.md"]);
    expect(truth.currentState).toEqual(expect.objectContaining({ phase: "context-ready", label: "实施上下文已准备" }));
    expect(truth.sources.map((source) => source.kind)).toEqual(expect.arrayContaining(["analysis", "material", "deliverable"]));
    expect(store.read().projects[0].truth).toEqual(truth);

    const taskState = service.startAgentTask("project_test", "实现首页", undefined, ["核心流程可用"])!;
    expect(service.projectTruth("project_test")?.currentState).toEqual(expect.objectContaining({ phase: "implementing", label: "持续实现中" }));
    expect(service.projectTruth("project_test")?.acceptanceCriteria).toContain("核心流程可用");
    expect(taskState.tasks[0].status).toBe("queued");
    taskState.tasks[0].changes = [{ path: "src/home.tsx", type: "added", binary: false, diff: "+ export const home = true;" }];
    taskState.tasks[0].validations = [{ kind: "test", command: "pnpm test", status: "passed", output: ["1 passed"] }];
    service.updateAgentState("project_test", taskState);
    const traceability = service.projectTraceability("project_test")!;
    expect(traceability.requirements[0].tasks[0]).toEqual(expect.objectContaining({ title: "实现首页", files: ["src/home.tsx"], validations: [{ kind: "test", command: "pnpm test", status: "passed" }] }));
    expect(traceability.summary).toEqual(expect.objectContaining({ linkedRequirementCount: 1, verifiedRequirementCount: 0, taskCount: 1, fileCount: 1, validationCount: 1 }));
  });

  it("keeps maintenance-task evidence applicable to a headless library project", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-headless-maintenance-evidence-"));
    directories.push(directory);
    const state = emptyState();
    state.projects = [{ ...fixtureProject(), analysis: { ...fixtureProject().analysis, projectKind: "other", deliveryProfile: { capabilities: ["library"], outOfScope: ["UI", "HTTP", "CLI", "database"] } } }];
    const store = new StateStore(join(directory, "state.json"));
    store.write(state);
    const service = new ProjectService(store);

    const task = service.startAgentTask("project_test", "实现纯 SDK 规则解析", undefined, ["公开 parseRules API 可用", "项目配置的测试和构建命令通过"])!.tasks[0];
    expect(task.acceptanceEvidenceMatrix).toEqual([
      { criterionId: "AC-01", requiredEvidenceKinds: ["test"] }
    ]);
  });

  it("freezes applicable verification for a single library task and retains it after task-package editing", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-headless-task-commands-")); directories.push(directory);
    const state = emptyState();
    state.projects = [{ ...fixtureProject(), analysis: { ...fixtureProject().analysis, projectKind: "other", deliveryProfile: { capabilities: ["library"], outOfScope: ["UI", "HTTP"] } } }];
    const line = "T01 库入口｜上下文：读取需求和src/index.js｜验收：调用返回正确且无构建任务｜验证：node --test及node --check src/index.js｜回滚：保留原入口文件";
    state.deliverables.project_test = [{ id: "task", title: "Library任务", lines: [line], status: "approved", version: 1, acceptanceEvidenceMatrix: [{ criterion: line, evidenceKinds: ["test"] }] }];
    const store = new StateStore(join(directory, "state.json")); store.write(state);
    const service = new ProjectService(store);
    const created = service.createAgentTasksFromDeliverable("project_test", "task")!;
    expect(created).not.toHaveProperty("code");
    if ("code" in created) throw new Error(created.code);
    const task = created.state.tasks[0];
    expect(task.verificationRequirements?.[0]).toMatchObject({ command: "node --test && node --check src/index.js", evidenceKinds: ["test", "typecheck"] });
    expect(task.acceptanceCriteria).toContain("项目配置的测试和类型检查命令通过");
    expect(task.acceptanceCriteria).not.toContain("项目配置的测试和构建命令通过");
    const edited = service.updateDeliverable("project_test", "task", { title: "更新任务", lines: [line] })!;
    expect(edited.verificationRequirements?.[0].evidenceKinds).toEqual(["test", "typecheck"]);
    expect(edited.acceptanceEvidenceMatrix).toEqual([{ criterion: line, evidenceKinds: ["test"] }]);
  });

  it("completes a headless library project from code evidence without page checks", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-headless-completion-"));
    directories.push(directory);
    const state = emptyState();
    state.projects = [{
      ...fixtureProject(),
      scope: ["公开 parseRules API 可用"],
      analysis: { ...fixtureProject().analysis, projectKind: "other", deliveryProfile: { capabilities: ["library"], outOfScope: ["网页、页面和用户界面"] } }
    }];
    state.deliverables.project_test = [
      { id: "prd", title: "需求", lines: ["公开 parseRules API 可用"], version: 1, status: "approved" },
      { id: "technical", title: "技术方案", lines: ["TypeScript 核心库"], version: 1, status: "approved" },
      { id: "plan", title: "开发计划", lines: ["实现并验证核心库"], version: 1, status: "approved" },
      { id: "task", title: "实施任务", lines: ["实现 parseRules 核心库"], version: 1, status: "approved" }
    ];
    const store = new StateStore(join(directory, "state.json"));
    store.write(state);
    const service = new ProjectService(store);
    const agent = service.startAgentTask("project_test", "实现 parseRules 核心库", undefined, ["公开 parseRules API 可用"])!;
    const task = agent.tasks[0];
    task.status = "done";
    task.progress = 100;
    task.finishedAt = new Date().toISOString();
    task.changes = [{ path: "src/parseRules.ts", type: "added", binary: false, diff: "+export function parseRules() {}" }];
    task.validations = [
      { kind: "test", command: "pnpm test", status: "passed", output: ["1 passed"], acceptanceCriterionIds: ["AC-01"] },
      { kind: "build", command: "pnpm build", status: "passed", output: ["built"] }
    ];
    service.updateAgentState("project_test", agent);

    const evaluation = service.projectEvaluation("project_test")!;
    expect(evaluation.status).toBe("passed");
    expect(evaluation.items.map((item) => item.id)).not.toContain("prototype-consistency");
    expect(evaluation.items.map((item) => item.id)).not.toContain("page-runtime");
    expect(evaluation.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "tests", status: "passed" }),
      expect.objectContaining({ id: "build", status: "passed" })
    ]));
    expect(service.projectTruth("project_test")?.currentState).toEqual(expect.objectContaining({
      phase: "completed",
      detail: "实施任务和测试、构建证据均已通过。"
    }));
  });

  it("summarizes current project evidence without counting stale history", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-project-evaluation-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    state.deliverables.project_test = [
      { id: "prototype", title: "可运行原型", lines: ["首页"], version: 2, artifact: { kind: "html", entryPath: "index.html", files: [], generatedAt: "2026-09-04T00:01:00.000Z", visualReview: { overall: "passed", checks: { hierarchy: { status: "passed", evidence: ["层级清晰"], issues: [] }, productFit: { status: "passed", evidence: ["符合项目目标"], issues: [] }, completeness: { status: "passed", evidence: ["流程完整"], issues: [] }, responsive: { status: "passed", evidence: ["适配移动端"], issues: [] } }, evidence: ["已检查桌面和手机视口"], issues: [], recommendations: [], screenshots: [], checkedAt: "2026-09-04T00:02:00.000Z", providerId: "embedded", providerName: "内置 Agent" } } }
    ];
    store.write(state);
    const service = new ProjectService(store);
    const agent = service.startAgentTask("project_test", "实现首页", undefined, ["完成首页"]);
    expect(agent).toBeDefined();
    const task = agent!.tasks[0];
    task.status = "done";
    task.progress = 100;
    task.finishedAt = "2026-09-04T00:03:00.000Z";
    task.changes = [{ path: "src/home.tsx", type: "added", binary: false, diff: "+首页" }];
    task.validations = [
      { kind: "test", command: "pnpm test", status: "passed", output: ["[AC-01] 通过"], acceptanceCriterionIds: ["AC-01"] },
      { kind: "build", command: "pnpm build", status: "passed", output: ["通过"] }
    ];
    agent!.runtime = { status: "running", logs: [], checks: { status: "passed", startedAt: "2026-09-04T00:04:00.000Z", finishedAt: "2026-09-04T00:05:00.000Z", results: [
      { kind: "page", label: "页面", status: "passed", target: "/", message: "页面通过", startedAt: "2026-09-04T00:04:00.000Z", finishedAt: "2026-09-04T00:04:01.000Z", durationMs: 1000, acceptanceCriterionRefs: [`${task.id}:AC-01`] },
      { kind: "api", label: "接口", status: "passed", target: "/health", message: "接口通过", startedAt: "2026-09-04T00:04:00.000Z", finishedAt: "2026-09-04T00:04:01.000Z", durationMs: 1000 },
      { kind: "database", label: "数据库", status: "passed", target: "db", message: "数据库通过", startedAt: "2026-09-04T00:04:00.000Z", finishedAt: "2026-09-04T00:04:01.000Z", durationMs: 1000 }
    ] } };
    service.updateAgentState("project_test", agent!);

    const evaluation = service.projectEvaluation("project_test")!;
    expect(evaluation.status).toBe("passed");
    expect(service.projectTraceability("project_test")?.summary.verifiedRequirementCount).toBe(1);
    expect(service.projectTruth("project_test")?.currentState).toEqual(expect.objectContaining({ phase: "completed", label: "已完成并通过验证" }));
    expect(evaluation.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "requirement-coverage", status: "passed" }),
      expect.objectContaining({ id: "prototype-consistency", status: "passed" }),
      expect.objectContaining({ id: "page-runtime", status: "passed" }),
      expect.objectContaining({ id: "api-health", status: "passed" }),
      expect.objectContaining({ id: "data-persistence", status: "passed" }),
      expect.objectContaining({ id: "tests", status: "passed" }),
      expect.objectContaining({ id: "build", status: "passed" })
    ]));

    agent!.tasks.push({ ...task, id: "task_cancelled_maintenance", title: "历史模型路由检查", status: "cancelled", progress: 100, detail: "已取消", mode: "maintenance", verificationStatus: "pending", changes: undefined, validations: undefined });
    service.updateAgentState("project_test", agent!);
    expect(service.projectEvaluation("project_test")?.items.find((item) => item.id === "functionality")).toEqual(expect.objectContaining({ status: "passed" }));

    task.validations.push({ kind: "lint", command: "", status: "skipped", output: [] }, { kind: "typecheck", command: "", status: "skipped", output: [] });
    service.updateAgentState("project_test", agent!);
    expect(service.projectEvaluation("project_test")?.items.find((item) => item.id === "build")).toEqual(expect.objectContaining({ status: "passed" }));
    expect(service.projectTruth("project_test")?.currentState).toEqual(expect.objectContaining({ phase: "completed", label: "已完成并通过验证" }));

    task.validations.push({ kind: "lint", command: "pnpm lint", status: "skipped", output: [] });
    service.updateAgentState("project_test", agent!);
    expect(service.projectEvaluation("project_test")?.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "tests", label: "测试", status: "passed" }),
      expect.objectContaining({ id: "build", label: "构建与静态检查", status: "attention" })
    ]));
    expect(service.projectTruth("project_test")?.currentState).toEqual(expect.objectContaining({ phase: "verifying", label: "实现完成，验证待补齐" }));

    task.validations[0].stale = { staleAt: "2026-09-04T00:06:00.000Z", reason: "旧版本", revisionId: "revision_old" };
    service.updateAgentState("project_test", agent!);
    expect(service.projectEvaluation("project_test")?.items.find((item) => item.id === "tests")).toEqual(expect.objectContaining({ status: "gap" }));
  });

  it("audits task interaction mappings and browser evidence without inferring history", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-acceptance-audit-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    state.deliverables.project_test = [{ id: "prototype", title: "原型", lines: [], version: 2, status: "approved", artifact: { kind: "html", contractVersion: 1, entryPath: "index.html", files: [], interactions: [{ id: "start", label: "开始", description: "开始流程", steps: [], expected: { selector: "#start" } }], generatedAt: "now" } }];
    state.agents.project_test = { projectId: "project_test", tasks: [{ id: "task_audit", title: "执行开始流程", agent: "Codex", status: "done", progress: 100, detail: "完成", sourcePrototypeVersion: 2, prototypeArtifact: state.deliverables.project_test[0].artifact, acceptanceCriteria: ["用户可以开始流程"], acceptanceEvidenceMatrix: [{ criterionId: "AC-01", requiredEvidenceKinds: ["browser"] }], prototypeAcceptanceMappings: [{ interactionId: "start", acceptanceCriterionIds: ["AC-01"] }], validations: [{ kind: "test", command: "specpilot browser-check task_audit", status: "passed", output: ["[browser] passed"], acceptanceCriterionIds: ["AC-01"] }] }], timeline: [], logs: [], tests: { passed: 1, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: "", checkedAt: "", canRollback: false } };
    store.write(state);
    const service = new ProjectService(store);
    const audit = service.projectAcceptanceAudit("project_test")!;
    expect(audit.status).toBe("passed");
    expect(audit.summary).toEqual(expect.objectContaining({ contractTaskCount: 1, matrixTaskCount: 1, browserCriterionCount: 1, mappedCriterionCount: 1, evidencedCriterionCount: 1 }));

    const task = service.agentStatus("project_test")!.tasks[0];
    task.prototypeAcceptanceMappings = [];
    service.updateAgentState("project_test", service.agentStatus("project_test")!);
    const gapAudit = service.projectAcceptanceAudit("project_test")!;
    expect(gapAudit.status).toBe("gap");
    expect(gapAudit.gaps).toEqual(expect.arrayContaining([expect.stringContaining("交互尚未映射")]));

    task.acceptanceCriteria = ["用户可以开始流程", "用户可以看到完成反馈"];
    task.acceptanceEvidenceMatrix = [
      { criterionId: "AC-01", requiredEvidenceKinds: ["browser"] },
      { criterionId: "AC-02", requiredEvidenceKinds: ["browser"] }
    ];
    task.prototypeAcceptanceMappings = [{ interactionId: "start", acceptanceCriterionIds: ["AC-01"] }];
    service.updateAgentState("project_test", service.agentStatus("project_test")!);
    const partialAudit = service.projectAcceptanceAudit("project_test")!;
    expect(partialAudit.status).toBe("gap");
    expect(partialAudit.tasks[0]).toEqual(expect.objectContaining({ mappedCriterionIds: ["AC-01"], gaps: expect.arrayContaining(["交互映射缺少 AC-02", "浏览器证据缺少 AC-02"]) }));

    task.prototypeAcceptanceMappings = [];
    task.validations = [{ evidenceScope: "implementation", kind: "test", command: "node --test settings.test.mjs", status: "passed", output: [], acceptanceCriterionIds: ["AC-01", "AC-02"], acceptanceEvidence: [{ criterionId: "AC-01", evidenceKinds: ["browser"] }, { criterionId: "AC-02", evidenceKinds: ["browser"] }], acceptanceContext: validationAcceptanceContext("project_test", task) }];
    const dedicatedAudit = service.projectAcceptanceAudit("project_test")!;
    expect(dedicatedAudit.status).toBe("passed");
    expect(dedicatedAudit.tasks[0]).toMatchObject({ mappedCriterionIds: [], taskTestCriterionIds: ["AC-01", "AC-02"], gaps: [] });
    expect(dedicatedAudit.summary).toMatchObject({ mappedCriterionCount: 0, taskTestCriterionCount: 2, evidencedCriterionCount: 2 });
    task.validations[0].acceptanceContext!.taskId = "task_other";
    expect(service.projectAcceptanceAudit("project_test")!.status).toBe("gap");
  });

  it("surfaces prototype version drift without counting old evidence as current", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-acceptance-version-drift-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    const artifact = {
      kind: "html" as const,
      contractVersion: 1 as const,
      entryPath: "index.html",
      files: [],
      interactions: [{ id: "start", label: "开始", description: "开始流程", steps: [], expected: { selector: "#start" } }],
      generatedAt: "2026-09-20T00:00:00.000Z"
    };
    state.deliverables.project_test = [
      { id: "prototype", title: "原型", lines: [], version: 3, status: "approved", artifact },
      { id: "task", title: "实施任务包", lines: [], version: 2, status: "approved" }
    ];
    state.agents.project_test = {
      projectId: "project_test",
      tasks: [{ id: "old-task", title: "旧版本实施", agent: "Codex", status: "done", progress: 100, detail: "旧版本已完成", sourceDeliverableId: "task", sourceDeliverableVersion: 1, sourcePrototypeVersion: 1, prototypeArtifact: artifact, acceptanceCriteria: ["开始流程"], acceptanceEvidenceMatrix: [{ criterionId: "AC-01", requiredEvidenceKinds: ["browser"] }], prototypeAcceptanceMappings: [{ interactionId: "start", acceptanceCriterionIds: ["AC-01"] }], validations: [{ kind: "test", command: "browser", status: "passed", output: ["passed"], acceptanceCriterionIds: ["AC-01"] }], stale: { staleAt: "2026-09-21T00:00:00.000Z", reason: "原型更新使旧任务过期", revisionId: "revision-1" } }],
      timeline: [], logs: [], tests: { passed: 1, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: "", checkedAt: "", canRollback: false }
    };
    store.write(state);
    const service = new ProjectService(store);
    const audit = service.projectAcceptanceAudit("project_test")!;
    expect(audit.status).toBe("gap");
    expect(audit.versionDrift).toEqual(expect.objectContaining({ currentPrototypeVersion: 3, currentTaskPackageVersion: 2, rebuildHint: expect.stringContaining("旧实施任务基于原型 v1，当前原型为 v3") }));
    expect(audit.versionDrift?.tasks[0]).toEqual(expect.objectContaining({ id: "old-task", sourcePrototypeVersion: 1, sourceDeliverableVersion: 1 }));
    expect(audit.summary.currentTaskCount).toBe(0);
    expect(audit.summary.evidencedCriterionCount).toBe(0);
    expect(audit.gaps[0]).toContain("旧浏览器与运行证据仅保留为历史记录");

    const currentTask = { ...state.agents.project_test.tasks[0], id: "current-task", title: "当前版本实施", status: "done" as const, sourceDeliverableVersion: 2, sourcePrototypeVersion: 3, stale: undefined, detail: "当前版本已完成" };
    state.agents.project_test.tasks.push(currentTask);
    service.updateAgentState("project_test", state.agents.project_test);
    const currentAudit = service.projectAcceptanceAudit("project_test")!;
    expect(currentAudit.versionDrift).toBeUndefined();
    expect(currentAudit.tasks.map((task) => task.id)).toEqual(["current-task"]);
  });

  it("treats a rebuilt review task package as a user review gate instead of asking to rebuild again", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-acceptance-review-package-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    const artifact = {
      kind: "html" as const,
      contractVersion: 1 as const,
      entryPath: "index.html",
      files: [],
      interactions: [{ id: "start", label: "开始", description: "开始流程", steps: [], expected: { selector: "#start" } }],
      generatedAt: "2026-09-20T00:00:00.000Z"
    };
    state.deliverables.project_test = [
      { id: "prototype", title: "原型", lines: [], version: 13, status: "approved", artifact },
      { id: "task", title: "当前任务包", lines: ["T01 当前原型"], version: 4, status: "review", linkedTaskIds: [], executionStatus: "idle" }
    ];
    state.agents.project_test = {
      projectId: "project_test",
      tasks: [{ id: "old-task", title: "旧版本实施", agent: "Codex", status: "done", progress: 100, detail: "旧版本已完成", sourceDeliverableId: "task", sourceDeliverableVersion: 3, sourcePrototypeVersion: 3, prototypeArtifact: artifact, acceptanceCriteria: ["开始流程"], acceptanceEvidenceMatrix: [{ criterionId: "AC-01", requiredEvidenceKinds: ["browser"] }], prototypeAcceptanceMappings: [{ interactionId: "start", acceptanceCriterionIds: ["AC-01"] }], validations: [{ kind: "test", command: "browser", status: "passed", output: ["passed"], acceptanceCriterionIds: ["AC-01"] }], stale: { staleAt: "2026-09-21T00:00:00.000Z", reason: "原型更新使旧任务过期", revisionId: "revision-1" } }],
      timeline: [], logs: [], tests: { passed: 1, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: "", checkedAt: "", canRollback: false }
    };
    store.write(state);
    const service = new ProjectService(store);
    const audit = service.projectAcceptanceAudit("project_test")!;
    expect(audit.status).toBe("gap");
    expect(audit.versionDrift).toEqual(expect.objectContaining({
      currentPrototypeVersion: 13,
      currentTaskPackageVersion: 4,
      currentTaskPackageStatus: "review",
      taskPackageAction: "review",
      nextActionHint: "审阅并批准任务包 v4 后，才会创建当前原型 v13 的实施任务。"
    }));
    expect(audit.versionDrift?.rebuildHint).toContain("任务包 v4 已生成");
    expect(audit.gaps[0]).toContain("任务包 v4 已生成");
  });

  it("rebuilds only the task package against the current prototype and preserves history", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-task-package-rebuild-"));
    directories.push(directory);
    const state = emptyState();
    state.projects = [fixtureProject()];
    state.deliverables.project_test = [
      { id: "prototype", title: "原型", lines: ["首页"], version: 4, status: "approved", artifact: { kind: "html", entryPath: "index.html", files: [], interactions: [{ id: "start", label: "开始", description: "开始流程", steps: [], expected: { selector: "#start" } }], generatedAt: "now" } },
      { id: "task", title: "旧任务包", lines: ["旧任务"], version: 2, status: "approved", linkedTaskIds: ["old-task"], executionStatus: "completed" }
    ];
    state.agents.project_test = { projectId: "project_test", tasks: [], timeline: [], logs: [], tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: "", checkedAt: "", canRollback: false } };
    const store = new StateStore(join(directory, "state.json"));
    store.write(state);
    const generatedTask = { id: "task", title: "当前原型实施任务包", lines: ["T01 当前原型｜上下文：读取 v4 交互契约｜验收：主流程可完成｜验证：运行测试和浏览器验收｜回滚：恢复本任务变更"] };
    const generate = vi.spyOn(generationProvider, "generateProjectDeliverables").mockResolvedValue([generatedTask] as any);
    try {
      const service = new ProjectService(store);
      const result = await service.rebuildTaskPackage("project_test", 4);
      expect(result).toEqual(expect.objectContaining({ previousVersion: 2, prototypeVersion: 4 }));
      expect(result?.deliverable).toEqual(expect.objectContaining({ id: "task", version: 3, status: "review", linkedTaskIds: [], executionStatus: "idle" }));
      expect(service.deliverableVersions("project_test", "task")?.map((item) => item.version)).toEqual([3, 2]);
      expect(service.revisions("project_test")[0]).toEqual(expect.objectContaining({ affectedDeliverables: ["task"], request: "基于当前原型 v4 重建实施任务包" }));
      expect(generate).toHaveBeenCalledWith(expect.objectContaining({ id: "project_test" }), expect.anything(), expect.stringContaining("只重建实施任务包"), undefined, expect.arrayContaining([expect.objectContaining({ id: "prototype" })]), expect.anything(), { taskOnly: true });
    } finally {
      generate.mockRestore();
    }
  });

  it.each(["prototype", "prd", "task", "project", "delete", "writer"])("rejects late task-package rebuild results after %s changes", async (change) => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-task-rebuild-stale-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [fixtureProject()];
    state.deliverables.project_test = [
      { id: "prototype", title: "原型", lines: ["当前页面"], version: 4, status: "approved", artifact: { kind: "html", entryPath: "index.html", files: [], generatedAt: "now" } },
      { id: "prd", title: "需求", lines: ["原需求"], version: 2, status: "approved" },
      { id: "task", title: "任务", lines: ["原任务"], version: 2, status: "review" }
    ];
    store.write(state);
    let finish!: (value: any) => void;
    const generate = vi.spyOn(generationProvider, "generateProjectDeliverables").mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    try {
      const service = new ProjectService(store);
      const pending = service.rebuildTaskPackage("project_test", 4);
      expect(generate).toHaveBeenCalledOnce();
      // The Provider receives detached input, not references to live state.
      generate.mock.calls[0][4]![0].title = "Provider-local edit";
      expect(service.getDeliverables("project_test")![0].title).toBe("原型");
      if (["prototype", "prd", "task"].includes(change)) service.updateDeliverable("project_test", change as "prototype" | "prd" | "task", { title: "用户最新修改", lines: ["保留此修改"] });
      if (change === "project") service.renameProject("project_test", "新项目名");
      if (change === "delete") service.removeProject("project_test");
      if (change === "writer") new ProjectService(new StateStore(join(directory, "state.json")));
      const before = structuredClone(store.read());
      const liveBefore = structuredClone(service.getDeliverables("project_test"));
      finish([{ id: "task", title: "迟到任务包", lines: ["不得覆盖"] }]);
      await expect(pending).rejects.toMatchObject({ code: change === "writer" ? "AGENT_OWNER_CHANGED" : "TASK_PACKAGE_REBUILD_STALE" });
      expect(store.read()).toEqual(before);
      expect(service.getDeliverables("project_test")).toEqual(liveBefore);
      if (change !== "delete" && change !== "writer") {
        generate.mockResolvedValue([{ id: "task", title: "重新生成任务包", lines: ["基于最新内容"] }] as any);
        expect(await service.rebuildTaskPackage("project_test")).toMatchObject({ deliverable: { title: "重新生成任务包", status: "review" } });
      }
    } finally { generate.mockRestore(); }
  });

  it("aggregates release readiness without treating missing evidence as passed", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-release-readiness-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [fixtureProject()]; store.write(state);
    const service = new ProjectService(store);
    const readinessProbe = vi.spyOn(service, "projectReadiness").mockResolvedValue({ status: "no-provider", providers: [], workspace: { path: "", status: "missing", fileCount: 0, message: "未配置工作区" } });
    try {
      const readiness = await service.projectReleaseReadiness("project_test");
      expect(readiness?.version).toBe(1);
      expect(readiness?.status).toBe("blocked");
      expect(readiness?.items.map((item) => item.id)).toEqual(expect.arrayContaining(["prototype-quality", "implementation-coverage", "agent-runtime", "browser-automation", "workspace", "verification"]));
      expect(readiness?.items.find((item) => item.id === "prototype-quality")?.status).toBe("blocked");
    } finally { readinessProbe.mockRestore(); }
  });

  it("excludes historical task-package versions from current readiness", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-release-current-task-package-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    const artifact = {
      kind: "html" as const,
      contractVersion: 1 as const,
      entryPath: "index.html",
      files: [{ path: "index.html", mimeType: "text/html", content: "<button id='start'>开始</button>" }],
      interactions: [{ id: "start", label: "开始", description: "开始流程", steps: [{ action: "click" as const, selector: "#start" }], expected: { selector: "#start", text: "开始" } }],
      visualReview: fixtureVisualReview(),
      generatedAt: "2026-09-20T00:00:00.000Z"
    };
    state.deliverables.project_test = [
      { id: "prototype", title: "可运行原型", lines: ["首页"], version: 17, status: "approved", artifact, prototypeValidation: { version: 17, passed: true, checkedAt: "2026-09-20T00:01:00.000Z", results: [{ interactionId: "start", status: "passed", message: "通过" }] } },
      { id: "task", title: "实施任务包", lines: ["实现当前流程"], version: 3, status: "approved" }
    ];
    state.agents.project_test = {
      projectId: "project_test",
      tasks: [
        { id: "task_v2_failed", title: "旧任务包失败任务", agent: "Codex", status: "failed", progress: 100, detail: "旧任务失败", verificationStatus: "failed", sourceDeliverableId: "task", sourceDeliverableVersion: 2, sourcePrototypeVersion: 17, prototypeArtifact: artifact, requirementIds: ["requirement_1"], acceptanceCriteria: ["开始流程"], acceptanceEvidenceMatrix: [{ criterionId: "AC-01", requiredEvidenceKinds: ["browser"] }], validations: [{ kind: "test", command: "pnpm test", status: "failed", output: ["failed"] }] },
        { id: "task_v3_current", title: "当前任务包待执行任务", agent: "Codex", status: "queued", progress: 0, detail: "等待执行", sourceDeliverableId: "task", sourceDeliverableVersion: 3, sourcePrototypeVersion: 17, prototypeArtifact: artifact, requirementIds: ["requirement_1"], acceptanceCriteria: ["开始流程"], acceptanceEvidenceMatrix: [{ criterionId: "AC-01", requiredEvidenceKinds: ["browser"] }] },
        { id: "task_legacy_maintenance", title: "旧维护检查", agent: "Codex", status: "failed", progress: 100, detail: "Provider 断连", mode: "maintenance", verificationStatus: "failed", acceptanceCriteria: ["只读检查"] },
        { id: "task_legacy_feature", title: "旧无来源功能任务", agent: "Codex", status: "cancelled", progress: 100, detail: "已由任务包替代", acceptanceCriteria: ["旧功能"] }
      ],
      timeline: [], logs: [], tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: "", checkedAt: "", canRollback: false }
    };
    store.write(state);
    const service = new ProjectService(store);

    const readinessProbe = vi.spyOn(service, "projectReadiness").mockResolvedValue({ status: "no-provider", providers: [], workspace: { path: "", status: "missing", fileCount: 0, message: "未配置工作区" } });
    try {
      expect(service.projectTraceability("project_test")?.summary.taskCount).toBe(1);
      expect(service.projectAcceptanceAudit("project_test")?.tasks.map((task) => task.id)).toEqual(["task_v3_current"]);
      expect(service.projectEvaluation("project_test")?.items.find((item) => item.id === "functionality")).toEqual(expect.objectContaining({ status: "attention", detail: "仍有任务在执行或等待审阅。" }));
      expect(service.projectTruth("project_test")?.currentState).toEqual(expect.objectContaining({ phase: "implementing", detail: "1 个 Agent 任务正在处理真实工作区。" }));
      const verification = (await service.projectReleaseReadiness("project_test"))?.items.find((item) => item.id === "verification");
      expect(verification?.status).toBe("attention");
      expect(verification?.detail).not.toContain("旧任务包失败任务");
    } finally { readinessProbe.mockRestore(); }
  });

  it("uses task acceptance evidence to complete requirement traceability", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-traceability-evidence-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [{ ...fixtureProject(), scope: ["前端核心交互测试", "构建脚本、启动命令和 README", "页面路径 /", "最终页面、接口、数据库和核心交互验收"] }];
    store.write(state);
    const service = new ProjectService(store);
    service.startAgentTask("project_test", "执行前端回归", undefined, ["前端核心交互测试已通过"]);
    service.startAgentTask("project_test", "配置工程脚本", undefined, ["构建脚本、启动命令和 README 已完成"]);
    service.startAgentTask("project_test", "检查首页", undefined, ["页面路径 / 已验证"]);
    service.startAgentTask("project_test", "完成最终验收", undefined, ["最终页面、接口、数据库和核心交互验收已通过"]);

    const traceability = service.projectTraceability("project_test")!;
    expect(traceability.summary.linkedRequirementCount).toBe(4);
    expect(traceability.summary.verifiedRequirementCount).toBe(0);
    expect(traceability.unlinkedTasks).toHaveLength(0);
    expect(service.projectEvaluation("project_test")?.items.find((item) => item.id === "requirement-coverage")).toEqual(expect.objectContaining({ status: "attention", detail: expect.stringContaining("0/4 项已有当前完成任务和通过验证") }));
  });

  it("keeps delivery requirement links scoped to task content and counts tasks once", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-traceability-precise-links-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [{ ...fixtureProject(), scope: ["原生 HTML、CSS、JavaScript 前端", "构建脚本、启动命令和 README", "默认端口 48741", "最终页面、接口、数据库和核心交互验收"] }];
    state.deliverables.project_test = [{ id: "task", title: "实施任务包", lines: ["配置构建脚本、启动命令和 README，并设置默认端口 48741"], version: 1, status: "approved" }];
    store.write(state);
    const service = new ProjectService(store);

    const result = service.startProjectImplementation("project_test", "html");
    if (!result || "code" in result) throw new Error("实施任务创建失败");
    const task = service.agentStatus("project_test")!.tasks[0];
    expect(task.requirementIds).toEqual(["requirement_2", "requirement_3"]);

    task.requirementIds = ["requirement_1", "requirement_2", "requirement_3", "requirement_4"];
    service.updateAgentState("project_test", service.agentStatus("project_test")!);
    const traceability = service.projectTraceability("project_test")!;
    expect(traceability.requirements[0].tasks).toEqual([]);
    expect(traceability.requirements[1].tasks.map((item) => item.id)).toEqual([task.id]);
    expect(traceability.requirements[2].tasks.map((item) => item.id)).toEqual([task.id]);
    expect(traceability.requirements[3].tasks).toEqual([]);
    expect(traceability.summary.taskCount).toBe(1);
  });

  it("retains exact current single-headless-task ownership without widening partial or drifted links", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-headless-scope-trace-")); directories.push(directory);
    const state = emptyState();
    state.projects = [{ ...fixtureProject(), scope: ["in: 返回类别累计", "in: 保留源行号", "in: 连续调用互不影响", "out: 界面"], analysis: { ...fixtureProject().analysis, projectKind: "other", deliveryProfile: { capabilities: ["library"], outOfScope: ["ui"] } } }];
    const line = "T01 核心库｜上下文：读取需求｜验收：完整实现约定范围｜验证：node --test｜回滚：恢复原文件";
    state.deliverables.project_test = [{ id: "task", title: "任务", lines: [line], status: "approved", version: 1 }];
    const store = new StateStore(join(directory, "state.json")); store.write(state);
    const service = new ProjectService(store);
    const created = service.createAgentTasksFromDeliverable("project_test", "task")!;
    if ("code" in created) throw new Error(created.code);
    const task = created.state.tasks[0];
    expect(task.requirementIds).toEqual(["requirement_1", "requirement_2", "requirement_3"]);
    expect(service.projectTraceability("project_test")?.summary).toMatchObject({ requirementCount: 3, linkedRequirementCount: 3, verifiedRequirementCount: 0 });
    // Partial legacy links, a changed scope, or multiple tasks must keep their
    // conservative content-based mapping rather than inheriting every source.
    task.requirementIds = ["requirement_1"];
    expect(service.projectTraceability("project_test")?.summary.linkedRequirementCount).toBeLessThan(3);
    task.requirementIds = ["requirement_1", "requirement_2", "requirement_3"];
    service.get("project_test")!.scope.push("in: 新增错误恢复策略");
    expect(service.projectTraceability("project_test")?.requirements.at(-1)?.tasks).toEqual([]);
    service.get("project_test")!.scope.pop();
    service.getDeliverables("project_test")![0].lines.push("T02 其他工作");
    expect(service.projectTraceability("project_test")?.summary.linkedRequirementCount).toBeLessThan(3);
  });

  it("maps generated task criteria to prototype requirements across id separators", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-task-prototype-mapping-"));
    directories.push(directory);
    const state = emptyState();
    state.projects = [{ ...fixtureProject(), scope: ["开始流程"] }];
    state.deliverables.project_test = [
      {
        id: "prototype",
        title: "交互原型",
        lines: ["开始页"],
        version: 2,
        status: "approved",
        artifact: {
          kind: "html",
          entryPath: "index.html",
          files: [{ path: "index.html", mimeType: "text/html", content: "<button id='start'>开始</button>" }],
          interactions: [{ id: "start", label: "开始", description: "开始流程", requirementIds: ["requirement-1"], steps: [], expected: { selector: "#start" } }],
          generatedAt: "2026-09-20T00:00:00.000Z"
        }
      },
      { id: "task", title: "实施任务包", lines: ["实现开始流程"], version: 1, status: "approved" }
    ];
    const store = new StateStore(join(directory, "state.json"));
    store.write(state);
    const service = new ProjectService(store);

    const result = service.startProjectImplementation("project_test", "react");
    if (!result || "code" in result) throw new Error("实施任务创建失败");
    const task = service.agentStatus("project_test")!.tasks[0];
    expect(task.requirementIds).toEqual(["requirement_1"]);
    expect(task.prototypeAcceptanceMappings).toEqual([{ interactionId: "start", acceptanceCriterionIds: ["AC-01"] }]);
  });

  it("requires current requirement evidence while reporting process evidence separately", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-traceability-current-evidence-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [{ ...fixtureProject(), scope: ["核心玩法"] }];
    store.write(state);
    const service = new ProjectService(store);
    const agent = service.startAgentTask("project_test", "实现核心玩法", undefined, ["核心玩法页面交互可完成", "项目配置的测试和构建命令通过"])!;
    const task = agent.tasks[0];
    task.status = "done";
    task.progress = 100;
    task.changes = [{ path: "src/game.ts", type: "modified", binary: false, diff: "+game", review: "accepted" }];
    task.validations = [
      { kind: "test", command: "pnpm exec playwright test", status: "passed", output: ["[AC-01] passed in chromium"], acceptanceCriterionIds: ["AC-01"] },
      { kind: "build", command: "pnpm build", status: "passed", output: ["built"] }
    ];
    service.updateAgentState("project_test", agent);

    let traceability = service.projectTraceability("project_test")!;
    expect(traceability.summary.verifiedRequirementCount).toBe(0);
    expect(traceability.requirements[0].tasks[0].acceptanceCriteria).toEqual([
      expect.objectContaining({ id: "AC-01", category: "requirement", status: "gap", requiredEvidenceKinds: ["test", "page", "browser"], evidenceKinds: ["test", "browser"], validationKinds: ["test"] }),
      expect.objectContaining({ id: "AC-02", category: "process", status: "passed", validationKinds: ["test", "build"] })
    ]);

    agent.runtime = { status: "running", logs: [], checks: { status: "passed", startedAt: "2026-09-11T00:00:00.000Z", results: [
      { kind: "page", label: "页面", status: "passed", target: "/", message: "页面通过", startedAt: "2026-09-11T00:00:00.000Z", finishedAt: "2026-09-11T00:00:01.000Z", durationMs: 1000 }
    ] } };
    service.updateAgentState("project_test", agent);
    expect(service.projectTraceability("project_test")!.summary.verifiedRequirementCount).toBe(0);
    agent.runtime.checks!.results[0].acceptanceCriterionRefs = [`${task.id}:AC-01`];
    service.updateAgentState("project_test", agent);
    traceability = service.projectTraceability("project_test")!;
    expect(traceability.summary.verifiedRequirementCount).toBe(1);
    expect(traceability.requirements[0].tasks[0].acceptanceCriteria[0]).toEqual(expect.objectContaining({ status: "passed", evidenceKinds: ["test", "browser", "page"] }));

    agent.runtime.staleChecks = { staleAt: "2026-09-11T00:01:00.000Z", reason: "需求已变化", revisionId: "revision_runtime_old" };
    service.updateAgentState("project_test", agent);
    expect(service.projectTraceability("project_test")!.summary.verifiedRequirementCount).toBe(0);
    agent.runtime.staleChecks = undefined;

    task.validations[0].acceptanceCriterionIds = [];
    service.updateAgentState("project_test", agent);
    traceability = service.projectTraceability("project_test")!;
    expect(traceability.summary.verifiedRequirementCount).toBe(0);
    expect(traceability.requirements[0].tasks[0].acceptanceCriteria[0].status).toBe("gap");

    task.validations[0].acceptanceCriterionIds = ["AC-01"];
    task.validations[0].stale = { staleAt: "2026-09-11T00:00:00.000Z", reason: "旧版本", revisionId: "revision_old" };
    service.updateAgentState("project_test", agent);
    expect(service.projectTraceability("project_test")!.summary.verifiedRequirementCount).toBe(0);

    task.validations[0].stale = undefined;
    task.validations[1].status = "skipped";
    service.updateAgentState("project_test", agent);
    traceability = service.projectTraceability("project_test")!;
    expect(traceability.summary.verifiedRequirementCount).toBe(1);
    expect(traceability.requirements[0].tasks[0].acceptanceCriteria[1]).toEqual(expect.objectContaining({ category: "process", status: "gap" }));

    task.validations[1].status = "failed";
    service.updateAgentState("project_test", agent);
    expect(service.projectTraceability("project_test")!.summary.verifiedRequirementCount).toBe(0);
  });

  it("links a root page requirement only to explicit entry-page evidence", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-traceability-entry-path-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [{ ...fixtureProject(), scope: ["页面路径 /", "构建服务"] }];
    store.write(state);
    const service = new ProjectService(store);

    service.startAgentTask("project_test", "实现健康检查", undefined, ["GET /api/health 返回 200"]);
    let traceability = service.projectTraceability("project_test")!;
    expect(traceability.summary.linkedRequirementCount).toBe(0);
    expect(traceability.unlinkedTasks).toHaveLength(1);

    const agent = service.startAgentTask("project_test", "执行构建并启动服务", undefined, ["确认 dist/index.html 可访问"])!;
    agent.tasks[0].requirementIds = [];
    service.updateAgentState("project_test", agent);
    traceability = service.projectTraceability("project_test")!;
    expect(traceability.summary.linkedRequirementCount).toBe(1);
    expect(traceability.requirements[0].tasks.map((task) => task.title)).toEqual(["执行构建并启动服务"]);
    expect(traceability.requirements[1].tasks).toEqual([]);
    expect(traceability.unlinkedTasks.map((task) => task.title)).toContain("实现健康检查");
  });

  it("freezes the implementation workflow on every generated task", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-workflow-task-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    state.deliverables.project_test = [{ id: "task", title: "实施任务图", lines: ["创建真实项目", "完成运行验收"], version: 1, status: "draft" }];
    store.write(state);
    const service = new ProjectService(store);

    const result = service.startProjectImplementation("project_test", "react");
    if (!result || "code" in result) throw new Error("实施任务创建失败");
    const tasks = service.agentStatus("project_test")!.tasks;
    expect(tasks).toHaveLength(2);
    expect(tasks[0].workflow).toEqual(expect.objectContaining({ workflowId: "full-project", stageId: "implementation", skillName: "fullstack-implementation", skillVersion: 4 }));
    expect(tasks[0].workflow?.instructions).toContain("真实数据流");
    expect(tasks[0].workflow).not.toBe(tasks[1].workflow);
    expect(tasks[0].workflow?.checksum).toBe(tasks[1].workflow?.checksum);
    expect(tasks[0].dependsOnTaskIds).toEqual([]);
    expect(tasks[1].dependsOnTaskIds).toEqual([tasks[0].id]);
  });

  it.each([
    ["T02 建立组织、用户、角色、权限和审计表，验收迁移与回滚可执行。", "automatic"],
    ["T01 原型契约与工程基线", "automatic"],
    ["T01 原型契约与工程基线", "manual"]
  ] as const)("preserves past review and file decisions when review applicability changes (%s, %s)", (title, reviewMode) => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-prototype-policy-migration-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    state.deliverables.project_test = [{ id: "task", title: "实施任务图", lines: ["建立数据库表并执行迁移"], version: 1, status: "draft", linkedTaskIds: ["task_database"], executionStatus: "awaiting-review" }];
    state.agents.project_test = {
      projectId: "project_test",
      tasks: [{
        id: "task_database", title, agent: "Test", status: "awaiting-review", progress: 95, detail: "等待文件审阅", mode: "delivery", reviewMode, verificationStatus: "failed",
        prototypeArtifact: { kind: "html", entryPath: "index.html", files: [], generatedAt: "2026-09-05T00:00:00.000Z" },
        prototypeReview: { overall: "failed", checks: { structure: { status: "failed", evidence: ["未找到页面"], issues: [] }, interactions: { status: "failed", evidence: ["未找到交互"], issues: [] }, states: { status: "failed", evidence: ["未找到状态"], issues: [] } }, evidence: ["无前端实现"], issues: ["缺少页面"], recommendations: [], checkedAt: "2026-09-05T00:01:00.000Z", providerId: "embedded", providerName: "Test" },
        changes: [{ path: "migrations/002.sql", type: "added", binary: false, diff: "+create table", review: "pending" }],
        validations: [{ kind: "test", command: "pnpm test", status: "passed", output: ["passed"] }, { kind: "build", command: "pnpm build", status: "skipped", output: [] }]
      }],
      timeline: [], logs: [], tests: { passed: 1, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: "—", checkedAt: "—", canRollback: false }
    };
    store.write(state);

    const service = new ProjectService(store);
    const task = service.agentStatus("project_test")!.tasks[0];

    expect(task.prototypeReview).toEqual(state.agents.project_test.tasks[0].prototypeReview);
    expect(task).toEqual(expect.objectContaining({ status: "awaiting-review", progress: 95, verificationStatus: "failed", detail: "等待文件审阅" }));
    expect(task.changes?.[0].review).toBe("pending");
    expect(service.getDeliverables("project_test")?.[0].executionStatus).toBe("awaiting-review");
    expect(service.agentStatus("project_test")?.timeline.some((item) => item.title === "原型一致性检查不适用")).toBe(false);
    const reloaded = new ProjectService(new StateStore(join(directory, "state.json")));
    expect(reloaded.agentStatus("project_test")!.tasks[0]).toMatchObject({ status: "awaiting-review", verificationStatus: "failed", prototypeReview: { overall: "failed" }, changes: [{ review: "pending" }] });
  });

  it("preserves timed-out implementation changes for validation resume after restart", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-timeout-resume-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [{ ...fixtureProject(), runtimeConfig: { ...fixtureProject().runtimeConfig!, testCommand: "pnpm test", buildCommand: "pnpm build" } }];
    state.deliverables.project_test = [{ id: "task", title: "实施任务图", lines: ["实现认证 API"], version: 1, status: "draft", linkedTaskIds: ["task_timeout"], executionStatus: "awaiting-review" }];
    state.agents.project_test = {
      projectId: "project_test",
      tasks: [{ id: "task_timeout", title: "T03 实现认证、会话、角色权限和审计 API。", agent: "Codex", status: "failed", progress: 30, detail: "codex 执行超时", mode: "delivery", reviewMode: "automatic", verificationStatus: "failed", resumeFrom: "implementation", checkpointId: "checkpoint_timeout", workspacePath: "/tmp/specpilot-timeout-workspace", prototypeArtifact: { kind: "html", entryPath: "index.html", files: [], generatedAt: "2026-09-05T00:00:00.000Z" } }],
      timeline: [], logs: [], tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [{ path: "apps/api/src/auth.ts", type: "added", binary: false, diff: "+auth", review: "pending" }], rollback: { version: "checkpoint_timeout", checkpointId: "checkpoint_timeout", workspacePath: "/tmp/specpilot-timeout-workspace", checkedAt: "now", canRollback: true }
    };
    store.write(state);

    const service = new ProjectService(store);
    const task = service.agentStatus("project_test")!.tasks[0];

    expect(task).toEqual(expect.objectContaining({ status: "failed", progress: 75, resumeFrom: "test", verificationStatus: "pending" }));
    expect(task.detail).toContain("可从测试继续");
    expect(task.changes).toEqual([expect.objectContaining({ path: "apps/api/src/auth.ts", review: "pending" })]);
    expect(service.getDeliverables("project_test")?.[0].executionStatus).toBe("blocked");
  });

  it("invalidates old runtime checks when the project runtime configuration changes", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-runtime-config-invalidation-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    state.agents.project_test = { projectId: "project_test", tasks: [], timeline: [], logs: [], tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: "—", checkedAt: "—", canRollback: false }, runtime: { status: "stopped", logs: [], checks: { status: "passed", startedAt: new Date().toISOString(), results: [] }, repair: { status: "passed", attempt: 1, maxAttempts: 3, message: "检查通过" } } };
    store.write(state);
    const service = new ProjectService(store);
    const runtime = service.projectRuntime("project_test")!;

    service.updateProjectRuntime("project_test", { ...runtime, pageCheckPath: "/ready" });

    expect(service.agentStatus("project_test")?.runtime).toEqual(expect.objectContaining({ checks: undefined, repair: undefined, logs: expect.arrayContaining([expect.stringContaining("旧运行检查结果已失效")]) }));
    expect(service.agentStatus("project_test")?.timeline[0]).toEqual(expect.objectContaining({ title: "运行检查结果已失效" }));
  });

  it("exports and atomically imports workspace resources with real files", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-workspace-resources-"));
    directories.push(directory);
    const previousMaterialDir = process.env.SPECPILOT_MATERIAL_DIR;
    process.env.SPECPILOT_MATERIAL_DIR = join(directory, "materials");
    try {
      const now = new Date().toISOString();
      const sourceStore = new StateStore(join(directory, "source.json"));
      const sourceState = emptyState();
      sourceState.designSystems = [{ id: "design_system_export", name: "共享视觉体系", description: "可迁移体系", tags: ["共享"], status: "published", sourceProjectId: "source", sourceProjectName: "来源项目", files: [{ path: "preview.html", label: "界面预览", mimeType: "text/html", role: "preview", size: 30, content: "<!doctype html><main>Preview</main>" }, { path: "tokens.css", label: "设计变量", mimeType: "text/css", role: "tokens", size: 20, content: ":root{--accent:red}" }, { path: "DESIGN.md", label: "规范", mimeType: "text/markdown", role: "spec", size: 20, content: "# Shared Design" }], createdAt: now, updatedAt: now, publishedAt: now, source: { providerId: "test", providerName: "Test" } }];
      sourceState.projectTemplates = [{ id: "project_template_export", name: "共享项目模板", description: "可迁移模板", tags: ["共享"], status: "published", sourceProjectId: "source", sourceProjectName: "来源项目", projectType: "game", starterPrompt: "请填写真实玩法、用户、平台、素材和验收标准。", scope: ["核心玩法"], deliverables: (["prd", "prototype", "technical", "plan", "task"] as const).map((id) => ({ id, title: id, lines: [`${id} 通用结构`] })), createdAt: now, updatedAt: now, publishedAt: now, source: { providerId: "test", providerName: "Test" } }];
      sourceStore.write(sourceState);
      const source = new ProjectService(sourceStore);
      source.saveCompanyTemplate({ name: "共享前端基座", files: [{ path: "src/App.tsx", mimeType: "text/plain", content: "export default function App(){}" }] });
      source.addWorkspaceMaterial({ type: "asset", purpose: "asset", sourceKind: "asset", label: "shared.svg", name: "shared.svg", mimeType: "image/svg+xml", content: "<svg>v1</svg>", contentBase64: Buffer.from("<svg>v1</svg>").toString("base64") });
      source.addWorkspaceMaterial({ type: "asset", purpose: "asset", sourceKind: "asset", label: "shared.svg", name: "shared.svg", mimeType: "image/svg+xml", content: "<svg>v2</svg>", contentBase64: Buffer.from("<svg>v2</svg>").toString("base64") });
      const bundle = source.backupWorkspaceResources();
      expect(bundle.format).toBe("specpilot-workspace-resources");
      expect(bundle.workspaceMaterials).toHaveLength(1);
      expect(Object.values(bundle.workspaceMaterialHistory).flat()).toHaveLength(1);
      expect(Object.keys(bundle.files)).toHaveLength(2);

      const targetStore = new StateStore(join(directory, "target.json"));
      const target = new ProjectService(targetStore);
      const result = target.importWorkspaceResources(bundle);
      expect(result).toEqual({ materials: 1, materialVersions: 1, designSystems: 1, projectTemplates: 1, companyTemplates: 1 });
      expect(target.companyTemplates()[0].name).toBe("共享前端基座");
      const importedMaterial = target.workspaceMaterials()[0];
      expect(importedMaterial.id).not.toBe(bundle.workspaceMaterials[0].id);
      expect(target.downloadWorkspaceMaterial(importedMaterial.id!)?.content.toString()).toBe("<svg>v2</svg>");
      expect(target.workspaceMaterialVersions(importedMaterial.id!)?.map((item) => item.version)).toEqual([2, 1]);
      expect(target.designSystems()[0].name).toBe("共享视觉体系");
      expect(target.projectTemplates()[0].name).toBe("共享项目模板");
      target.importWorkspaceResources(bundle);
      expect(target.designSystems().map((item) => item.name)).toContain("共享视觉体系（导入）");
      expect(target.projectTemplates().map((item) => item.name)).toContain("共享项目模板（导入）");

      const broken = structuredClone(bundle); delete broken.files[Object.keys(broken.files)[0]];
      const before = target.workspaceMaterials().length;
      expect(() => target.importWorkspaceResources(broken)).toThrow(/缺少素材文件/);
      expect(target.workspaceMaterials()).toHaveLength(before);
    } finally {
      if (previousMaterialDir === undefined) delete process.env.SPECPILOT_MATERIAL_DIR;
      else process.env.SPECPILOT_MATERIAL_DIR = previousMaterialDir;
    }
  });

  it("exports and imports a self-contained project copy without changing workspace materials", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-project-backup-"));
    directories.push(directory);
    const previousMaterialDir = process.env.SPECPILOT_MATERIAL_DIR;
    const previousWorkspaceDir = process.env.SPECPILOT_PROJECT_WORKSPACE_DIR;
    process.env.SPECPILOT_MATERIAL_DIR = join(directory, "materials");
    process.env.SPECPILOT_PROJECT_WORKSPACE_DIR = join(directory, "workspaces");
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState();
      state.projects = [fixtureProject()];
      state.deliverables.project_test = [{ id: "prd", title: "需求文档", lines: ["完整备份"] }];
      state.projects[0].sourceIdea = '保留原始输入\n输出 {"items":{"x":7},"total":7}';
      state.revisions.project_test = [{ id: "revision_backup", projectId: "project_test", request: "保留修改记录", affectedDeliverables: ["prd"], createdAt: new Date().toISOString() }];
      state.reviews.project_test = { projectId: "project_test", checks: { 目标: true }, status: "pending", updatedAt: new Date().toISOString() };
      store.write(state);
      const service = new ProjectService(store);
      service.get("project_test")!.companyTemplate = service.saveCompanyTemplate({ name: "公司前端基座", files: [{ path: "src/App.tsx", mimeType: "text/plain", content: "export default function App() {}" }] });
      const workspaceMaterial = service.addWorkspaceMaterial({ type: "document", purpose: "reference", sourceKind: "document", label: "共享资料", name: "shared.txt", mimeType: "text/plain", content: "shared", contentBase64: Buffer.from("shared bytes").toString("base64") });
      service.linkWorkspaceMaterial("project_test", workspaceMaterial.id!, "reference");
      service.addProjectMaterial("project_test", { type: "document", purpose: "constraint", sourceKind: "document", label: "项目资料", name: "project.txt", mimeType: "text/plain", content: "project", contentBase64: Buffer.from("project bytes").toString("base64") });
      const agent = service.startAgentTask("project_test", "执行中的任务", service.get("project_test")!.materials.flatMap((material) => material.id ? [material.id] : []))!;
      agent.tasks[0].status = "running";
      agent.tasks[0].checkpointId = "checkpoint_external";
      service.captureAgentTaskMaterials("project_test", agent.tasks[0].id);
      agent.rollback = { version: "checkpoint_external", checkedAt: "12:00:00", canRollback: true, checkpointId: "checkpoint_external", workspacePath: "/tmp/workspace" };
      service.updateAgentState("project_test", agent);
      service.checkpointAgentState("project_test");

      const backup = service.backupProject("project_test")!;
      expect(backup.format).toBe("specpilot-project-backup");
      expect(backup.deliverables).toHaveLength(1);
      expect(backup.revisions).toHaveLength(1);
      expect(Object.values(backup.files).map((file) => Buffer.from(file.contentBase64, "base64").toString()).sort()).toEqual(["project bytes", "shared bytes"]);

      const imported = service.importProjectBackup(backup);
      expect(imported.id).not.toBe("project_test");
      expect(imported.name).toBe("测试项目（导入）");
      expect(imported.sourceIdea).toBe(state.projects[0].sourceIdea);
      expect(new StateStore(join(directory, "state.json")).read().projects.find((project) => project.id === imported.id)?.sourceIdea).toBe(state.projects[0].sourceIdea);
      expect(imported.workspacePath).toBe(join(directory, "workspaces", imported.id));
      expect(imported.workspacePath).not.toBe(backup.project.workspacePath);
      expect(imported.runtimeConfig?.workspacePath).toBe(imported.workspacePath);
      expect(imported.runtimeConfig).toMatchObject({ startCommand: "", databaseCheckCommand: "", testCommand: "", lintCommand: "", typecheckCommand: "", buildCommand: "" });
      expect(existsSync(imported.workspacePath!)).toBe(true);
      expect(readFileSync(join(imported.workspacePath!, "src/App.tsx"), "utf8")).toBe("export default function App() {}");
      expect(imported.materials.every((material) => !material.workspaceMaterialId)).toBe(true);
      expect(imported.materials.filter((material) => material.storageKey).every((material) => material.storageKey!.startsWith(`${imported.id}/`))).toBe(true);
      expect(imported.materials.map((material) => service.downloadProjectMaterial(imported.id, material.id!)?.content.toString()).sort()).toEqual(["project bytes", "shared bytes"]);
      expect(service.workspaceMaterials()).toHaveLength(1);
      expect(service.downloadWorkspaceMaterial(workspaceMaterial.id!)?.content.toString()).toBe("shared bytes");
      expect(service.getDeliverables(imported.id)).toEqual(backup.deliverables);
      expect(service.revisions(imported.id)[0].projectId).toBe(imported.id);
      expect(service.review(imported.id)?.projectId).toBe(imported.id);
      expect(service.agentStatus(imported.id)?.tasks[0]).toEqual(expect.objectContaining({ status: "interrupted", checkpointId: undefined, workspacePath: imported.workspacePath }));
      expect(service.agentStatus(imported.id)?.rollback).toEqual({ version: "—", checkedAt: "—", canRollback: false });
      expect(readFileSync(join(directory, "state.json"), "utf8")).toContain(imported.id);
      const importedWorkspace = imported.workspacePath!;
      expect(service.removeProject(imported.id)).toEqual({ projectId: imported.id });
      expect(existsSync(importedWorkspace)).toBe(false);

      const broken = structuredClone(backup);
      delete broken.files[Object.keys(broken.files)[0]];
      const projectCount = service.list().length;
      expect(() => service.importProjectBackup(broken)).toThrow(/备份缺少素材文件/);
      expect(service.list()).toHaveLength(projectCount);
    } finally {
      if (previousMaterialDir === undefined) delete process.env.SPECPILOT_MATERIAL_DIR;
      else process.env.SPECPILOT_MATERIAL_DIR = previousMaterialDir;
      if (previousWorkspaceDir === undefined) delete process.env.SPECPILOT_PROJECT_WORKSPACE_DIR;
      else process.env.SPECPILOT_PROJECT_WORKSPACE_DIR = previousWorkspaceDir;
    }
  });

  it("deletes a project with all owned state and local files while preserving shared data", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-project-delete-"));
    directories.push(directory);
    const previousMaterialDir = process.env.SPECPILOT_MATERIAL_DIR;
    process.env.SPECPILOT_MATERIAL_DIR = join(directory, "materials");
    try {
      const store = new StateStore(join(directory, "state.json"));
      const otherProject = { ...fixtureProject(), id: "project_other", name: "保留项目" };
      const state = emptyState();
      state.projects = [fixtureProject(), otherProject];
      state.deliverables.project_test = [{ id: "prd", title: "删除项目交付物", lines: ["内容"] }];
      state.deliverables.project_other = [{ id: "prd", title: "保留项目交付物", lines: ["内容"] }];
      state.revisions.project_test = [{ id: "revision_delete", projectId: "project_test", request: "修改", affectedDeliverables: ["prd"], createdAt: new Date().toISOString() }];
      state.deliverableHistory.project_test = { prd: [{ id: "prd", title: "历史交付物", lines: ["内容"] }] };
      state.deliverableComments.project_test = { prd: [{ id: "comment_delete", deliverableId: "prd", version: 1, body: "评论", createdAt: new Date().toISOString() }] };
      state.reviews.project_test = { projectId: "project_test", checks: { 目标: true }, status: "approved", updatedAt: new Date().toISOString() };
      store.write(state);
      const service = new ProjectService(store);
      const cleanup = vi.fn();
      service.registerProjectRemovalCleanup(cleanup);
      const workspaceMaterial = service.addWorkspaceMaterial({ type: "document", purpose: "reference", sourceKind: "document", label: "共享资料", name: "shared.txt", mimeType: "text/plain", content: "shared", contentBase64: Buffer.from("shared").toString("base64") });
      service.linkWorkspaceMaterial("project_test", workspaceMaterial.id!, "reference");
      service.addProjectMaterial("project_test", { type: "document", purpose: "constraint", sourceKind: "document", label: "项目资料", name: "project.txt", mimeType: "text/plain", content: "v1", contentBase64: Buffer.from("v1").toString("base64") });
      service.addProjectMaterial("project_test", { type: "document", purpose: "constraint", sourceKind: "document", label: "项目资料", name: "project.txt", mimeType: "text/plain", content: "v2", contentBase64: Buffer.from("v2").toString("base64") });
      const localMaterial = service.get("project_test")!.materials.find((material) => material.name === "project.txt")!;
      const task = service.startAgentTask("project_test", "执行删除测试", [localMaterial.id!])!.tasks[0];
      service.captureAgentTaskMaterials("project_test", task.id);
      service.checkpointAgentState("project_test");
      expect(existsSync(join(directory, "materials", "project_test"))).toBe(true);
      expect(existsSync(join(directory, "materials", workspaceMaterial.storageKey!))).toBe(true);

      expect(service.removeProject("project_test")).toEqual({ projectId: "project_test" });
      expect(cleanup).toHaveBeenCalledExactlyOnceWith("project_test");
      expect(service.removeProject("project_test")).toBeUndefined();
      expect(service.get("project_test")).toBeUndefined();
      expect(service.get("project_other")).toEqual(expect.objectContaining({ name: "保留项目" }));
      expect(existsSync(join(directory, "materials", "project_test"))).toBe(false);
      expect(existsSync(join(directory, "materials", workspaceMaterial.storageKey!))).toBe(true);
      expect(service.workspaceMaterials()).toEqual([expect.objectContaining({ id: workspaceMaterial.id })]);

      const persisted = store.read();
      expect(persisted.projects.map((project) => project.id)).toEqual(["project_other"]);
      for (const record of [persisted.deliverables, persisted.agents, persisted.agentCheckpoints, persisted.revisions, persisted.deliverableHistory, persisted.deliverableComments, persisted.reviews, persisted.materialHistory]) expect(record).not.toHaveProperty("project_test");
      expect(persisted.deliverables.project_other).toEqual(state.deliverables.project_other);
      expect(persisted.workspaceMaterials).toHaveLength(1);
      expect(persisted.settings).toEqual(state.settings);
    } finally {
      if (previousMaterialDir === undefined) delete process.env.SPECPILOT_MATERIAL_DIR;
      else process.env.SPECPILOT_MATERIAL_DIR = previousMaterialDir;
    }
  });

  it("completes deliverable versioning, review and export lifecycle", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-service-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    state.deliverables.project_test = [{ id: "prd", title: "旧标题", lines: ["旧内容"], version: 1, status: "draft" }];
    state.agents.project_test = { projectId: "project_test", tasks: [{ id: "task_export", title: "实现益智关卡", agent: "Codex", providerId: "codex", providerName: "Codex", model: "codex-cli", status: "done", progress: 100, detail: "关卡已完成", startedAt: "2026-09-01T00:00:00.000Z", finishedAt: "2026-09-01T00:00:02.250Z", durationMs: 2250, acceptanceCriteria: ["关卡可以重玩"], changes: [{ path: "src/game.ts", type: "modified", binary: false, diff: "+ export const game = true;", review: "accepted" }], validations: [{ kind: "test", command: "pnpm test", status: "passed", output: ["1 passed"] }] }], timeline: [], logs: ["[12:00:00] INFO Agent 已完成关卡"], tests: { passed: 1, failed: 0, skipped: 0, coverage: 80 }, validations: [], changes: [], rollback: { version: "v1", checkedAt: "12:00:00", canRollback: false } };
    state.revisions.project_test = [{ id: "revision_export", projectId: "project_test", request: "补充玩法节奏和失败状态", affectedDeliverables: ["prd"], createdAt: "2026-09-01T00:30:00.000Z" }];
    state.reviews.project_test = { projectId: "project_test", checks: Object.fromEntries(PROJECT_REVIEW_ITEMS.map((item) => [item, true])), status: "approved", updatedAt: "2026-09-01T01:00:00.000Z" };
    store.write(state);
    const service = new ProjectService(store);

    const updated = service.updateDeliverable("project_test", "prd", { title: "新标题", lines: ["新内容"] });
    expect(updated?.version).toBe(2);
    expect(service.deliverableVersions("project_test", "prd")).toHaveLength(2);
    expect(service.compareDeliverableVersions("project_test", "prd", 1, 2)).toEqual(expect.objectContaining({ summary: "新增 2 行，删除 2 行", diff: expect.stringContaining("+ # 新标题") }));
    expect(service.addDeliverableComment("project_test", "prd", "补充验收边界")).toEqual(expect.objectContaining({ version: 2, body: "补充验收边界" }));
    expect(service.deliverableComments("project_test", "prd")).toHaveLength(1);
    expect(service.requestDeliverableChanges("project_test", "prd", "缺少失败状态")?.status).toBe("changes-requested");
    expect(service.requestDeliverableChanges("project_test", "prd", "缺少失败状态")?.reviewReason).toBe("缺少失败状态");
    expect(() => service.restoreDeliverableVersion("project_test", "prd", 1, 1)).toThrow("当前版本已变化");
    const restored = service.restoreDeliverableVersion("project_test", "prd", 1, 2);
    expect(restored?.deliverable).toEqual(expect.objectContaining({ version: 3, restoredFromVersion: 1, title: "旧标题", status: "review", reviewReason: undefined }));
    expect(restored?.versions.map((item) => item.version)).toEqual([3, 2, 1]);
    expect(service.approveDeliverable("project_test", "prd")?.status).toBe("approved");
    const markdownExport = service.exportProject("project_test", "markdown");
    expect(markdownExport).toEqual(expect.objectContaining({ fileName: "测试项目-handoff.md", content: expect.stringContaining("# 测试项目 · 完整交付包") }));
    expect(markdownExport?.content).toContain("## Agent 执行记录");
    expect(markdownExport?.content).toContain("### 实现益智关卡");
    expect(markdownExport?.content).toContain("测试：通过 · pnpm test");
    expect(markdownExport?.content).toContain("Agent 已完成关卡");
    expect(markdownExport?.content).toContain("Provider：Codex (codex) · codex-cli");
    expect(markdownExport?.content).toContain("开始时间：2026-09-01T00:00:00.000Z");
    expect(markdownExport?.content).toContain("执行耗时：2.3 秒");
    expect(markdownExport?.content).toContain("## 交接状态");
    expect(markdownExport?.content).toContain("最终交接：已就绪");
    expect(markdownExport?.content).toContain("## 项目评审");
    expect(markdownExport?.content).toContain("已确认 · 项目目标和用户范围");
    expect(markdownExport?.content).toContain("## 修改记录");
    expect(markdownExport?.content).toContain("补充玩法节奏和失败状态");
    expect(service.exportProject("project_test", "html")?.content).toContain("最终交接：已就绪");
    const jsonExport = JSON.parse(service.exportProject("project_test", "json")!.content);
    expect(jsonExport.deliverables[0].version).toBe(3);
    expect(jsonExport.agent.tasks[0]).toEqual(expect.objectContaining({ title: "实现益智关卡", status: "done" }));
    expect(jsonExport.review.status).toBe("approved");
    expect(jsonExport.revisions).toEqual([expect.objectContaining({ request: "补充玩法节奏和失败状态" })]);
    service.updateDeliverable("project_test", "prd", { title: "结构化需求", lines: ["【目标与边界】明确游戏目标、首期玩法与不包含的联机功能。", "【验收标准】玩家完成关卡后可看到结果并再次开始。"] });
    const sectionedExport = service.exportProject("project_test", "markdown")?.content;
    expect(sectionedExport).toContain("### 目标与边界\n\n明确游戏目标、首期玩法与不包含的联机功能。");
    expect(sectionedExport).toContain("### 验收标准\n\n玩家完成关卡后可看到结果并再次开始。");
    expect(service.updateReview("project_test", { "项目目标和用户范围": true })?.status).toBe("pending");
    expect(service.updateReview("project_test", { "项目目标和用户范围": true, "页面范围与核心路径": true, "交付物之间的上下文一致": true, "Agent 任务边界与验收标准": true })?.status).toBe("approved");
  });

  it("exports readable proposal headings, tables and nested steps to Markdown and offline HTML", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-proposal-export-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    const project = fixtureProject();
    project.analysis.deliveryProfile = { capabilities: [], outOfScope: [], outcome: "plan", planningDepth: "proposal" };
    state.projects = [project];
    const body = "### 谁做决定\n\n| 角色 | 权限 |\n| --- | --- |\n| 审阅人 | 确认 |\n\n- 预览\n  - 核对差异";
    state.deliverables[project.id] = [{ id: "prd", title: "项目方案", version: 1, status: "review", lines: [...body.split("\n"), "", "<script>bad()</script>", "", "![示例](https://example.com/track.png)", "", "[非法](javascript:alert%281%29) [本机](file:///tmp/test) [资料](https://example.com/reference)"] }];
    store.write(state);

    const service = new ProjectService(store);
    const markdown = service.exportProject(project.id, "markdown")?.content;
    expect(markdown).toContain(`- 状态：待审阅\n\n${body}`);
    const html = service.exportProject(project.id, "html")?.content;
    expect(html).toContain("<h3>谁做决定</h3>");
    expect(html).toContain("<table>");
    expect(html).toContain("<li>核对差异</li>");
    expect(html).toContain('href="https://example.com/reference"');
    expect(html).not.toMatch(/<script|<img|href="(?:javascript:|file:)/i);
  });

  it("requires the current interactive prototype contract to pass before approval", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-prototype-validation-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    state.deliverables.project_test = [{ id: "prototype", title: "交互原型", lines: ["开始流程"], version: 2, status: "review", artifact: { kind: "html", contractVersion: 1, entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<!doctype html><html><body><button id='start'>开始</button><p id='status'>等待</p></body></html>" }], interactions: [{ id: "start", label: "开始", description: "点击开始按钮。", steps: [{ action: "click", selector: "#start" }], expected: { selector: "#status", text: "进行中" } }], generatedAt: new Date().toISOString() } }];
    store.write(state);
    const service = new ProjectService(store);

    expect(() => service.approveDeliverable("project_test", "prototype")).toThrow("请先通过当前原型版本的核心交互验收");
    expect(() => service.approveDeliverable("project_test", "prototype", 1)).toThrow("交付物版本已变化");
    expect(service.getDeliverables("project_test")![0].status).toBe("review");
    expect(() => service.recordPrototypeValidation("project_test", 2, [])).toThrow("交互验收结果与当前原型契约不一致");
    const cleanChecks = { viewports: [{ viewport: "desktop" as const, width: 1440, height: 900, overflow: false, brokenImages: 0 }] };
    const badChecks = { viewports: [{ ...cleanChecks.viewports[0], overflow: true }] };
    const skipped = { interactionId: "start", status: "skipped" as const, message: "当前视口不适用", viewport: "desktop" as const, phase: "applicability" as const, resetState: "not-run" as const };
    expect(service.recordPrototypeValidation("project_test", 2, [skipped], cleanChecks)?.prototypeValidation).toMatchObject({ passed: false, results: [skipped] });
    expect(service.recordPrototypeValidation("project_test", 2, [{ interactionId: "start", status: "passed", message: "通过" }], badChecks)?.prototypeValidation).toEqual(expect.objectContaining({ passed: false, checks: badChecks }));
    expect(service.recordPrototypeValidation("project_test", 2, [{ interactionId: "start", status: "failed", message: "结果文字不匹配" }])?.prototypeValidation).toEqual(expect.objectContaining({ passed: false, version: 2 }));
    expect(() => service.approveDeliverable("project_test", "prototype")).toThrow("请先通过当前原型版本的核心交互验收");
    expect(service.recordPrototypeValidation("project_test", 2, [{ interactionId: "start", status: "passed", message: "交互和结果断言通过" }], cleanChecks)?.prototypeValidation).toEqual(expect.objectContaining({ passed: true, version: 2, checks: cleanChecks }));
    expect(() => service.approveDeliverable("project_test", "prototype")).toThrow("当前版本缺少视觉质量评审");

    const current = service.getDeliverables("project_test")![0];
    current.artifact!.visualReview = fixtureVisualReview("failed");
    expect(() => service.approveDeliverable("project_test", "prototype")).toThrow("视觉质量评审未通过");

    current.artifact!.visualReview = fixtureVisualReview("attention", [{ id: "hero", severity: "high", category: "hierarchy", viewport: "both", target: "main", evidence: "主任务入口被次要内容压过", issue: "首屏主任务不突出", recommendation: "提升主操作层级" }]);
    expect(() => service.approveDeliverable("project_test", "prototype")).toThrow("视觉评审还有 1 个高优先级问题：首屏主任务不突出");

    current.artifact!.visualReview = fixtureVisualReview("passed");
    expect(service.approveDeliverable("project_test", "prototype")?.status).toBe("approved");
  });

  it("requires visual quality evidence before publishing an approved prototype starter", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-prototype-starter-readiness-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    state.deliverables.project_test = [{
      id: "prototype", title: "交互原型", lines: ["开始流程"], version: 1, status: "approved",
      prototypeValidation: { version: 1, passed: true, checkedAt: "2026-09-08T00:00:00.000Z", results: [{ interactionId: "start", status: "passed", message: "通过" }] },
      artifact: { kind: "html", contractVersion: 1, entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<!doctype html><button>开始</button>" }], interactions: [{ id: "start", label: "开始", description: "开始", steps: [], expected: { selector: "button", text: "开始" } }], generatedAt: "2026-09-08T00:00:00.000Z" }
    }];
    store.write(state);
    const service = new ProjectService(store);
    const current = service.getDeliverables("project_test")![0];

    expect(service.prototypeStarterReadiness("project_test")).toEqual(expect.objectContaining({ status: "not-ready", reason: expect.stringContaining("缺少视觉质量评审") }));
    current.artifact!.visualReview = fixtureVisualReview("failed");
    expect(service.prototypeStarterReadiness("project_test")).toEqual(expect.objectContaining({ status: "not-ready", reason: expect.stringContaining("视觉质量评审未通过") }));
    current.artifact!.visualReview = fixtureVisualReview("attention", [{ id: "board", severity: "high", category: "responsive", viewport: "mobile", evidence: "棋盘超出屏幕", issue: "手机端棋盘溢出", recommendation: "限制棋盘宽度" }]);
    expect(service.prototypeStarterReadiness("project_test")).toEqual(expect.objectContaining({ status: "not-ready", reason: expect.stringContaining("手机端棋盘溢出") }));
    current.artifact!.visualReview = fixtureVisualReview("passed");
    expect(service.prototypeStarterReadiness("project_test")).toEqual({ status: "ready" });
    const bytes = Buffer.from([137, 80, 78, 71, 255, 0, 128]);
    current.artifact!.files.push({ path: "photo.png", mimeType: "image/png", encoding: "base64", content: bytes.toString("base64") });
    const starter = service.createPrototypeStarter("project_test")!;
    expect(starter.isSanitized).toBe(true);
    expect(starter.sanitizationSummary?.generatedStarterDoc).toBe(true);
    expect(starter.artifact.files.some(f => f.path === "STARTER.md")).toBe(true);
    service.publishPrototypeStarter(starter.id);
    const resource = service.prototypeGenerationOptions().starters.find(item => item.id === starter.id)!;
    const image = resource.files.find(file => file.path === "photo.png")!;
    expect(image).toMatchObject({ encoding: "base64", size: bytes.length });
    expect(Buffer.from(image.content, image.encoding)).toEqual(bytes);
    expect(service.downloadPrototypeStarterFile(starter.id, "photo.png")?.content).toEqual(bytes);
  });

  it("computes Brief v2 coverage from browser evidence before approval", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-prototype-coverage-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    const source = fixtureProject();
    const brief = buildPrototypeBriefSnapshot(source, { version: 1, productType: "game", audience: ["玩家"], goal: "开始挑战", pageMap: [{ id: "main", title: "主界面", purpose: "开始挑战", route: "index.html" }], states: [{ id: "initial", label: "初始", description: "等待开始", required: true }], visualDirection: { principles: ["玩法优先"], palette: ["中性"], typography: ["易读"], layout: ["主任务"], components: ["开始按钮"] }, acceptanceCriteria: ["可以开始"] }, undefined, "2026-09-10T00:00:00.000Z");
    const interaction = { id: "start", label: "开始", description: "开始游戏", requirementIds: [brief.interactionRequirements[0].id], steps: [{ action: "click" as const, selector: "#start" }], expected: { selector: "#status", text: "进行中" } };
    state.projects = [source];
    state.deliverables.project_test = [{ id: "prototype", title: "交互原型", lines: ["开始"], version: 2, status: "review", artifact: { kind: "html", contractVersion: 1, entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<button id='start'>开始</button><p id='status'>等待</p>" }], interactions: [interaction], brief, visualReview: fixtureVisualReview("passed"), generatedAt: "2026-09-10T00:00:00.000Z" } }];
    store.write(state);
    const service = new ProjectService(store);
    const results = [{ interactionId: "start", status: "passed" as const, message: "适用视口通过" }];
    const checks = { viewports: [{ viewport: "desktop" as const, width: 1440, height: 900, overflow: false, brokenImages: 0 }, { viewport: "mobile" as const, width: 390, height: 844, overflow: false, brokenImages: 0 }] };
    const desktop = [{ ...results[0], viewport: "desktop" as const }];
    expect(service.recordPrototypeValidation("project_test", 2, results, checks, desktop)?.prototypeValidation).toMatchObject({ passed: false, coverage: { passed: false, viewports: [{ passed: true }, { passed: false }] } });
    const allEvidence = [...desktop, { ...results[0], viewport: "mobile" as const }];
    expect(service.recordPrototypeValidation("project_test", 2, results, checks, allEvidence)?.prototypeValidation).toMatchObject({ passed: true, coverage: { snapshotId: brief.snapshotId, passed: true } });
    expect(service.approveDeliverable("project_test", "prototype")?.status).toBe("approved");
  });

  it("can cancel a queued task and put it back into the queue for retry", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-service-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [fixtureProject()]; store.write(state);
    const service = new ProjectService(store);
    service.startAgentTask("project_test", "执行任务");
    const task = service.agentStatus("project_test")?.tasks[0];
    expect(task).toBeDefined();
    service.cancelAgentTask("project_test", task!.id);
    expect(service.agentStatus("project_test")?.tasks[0].status).toBe("cancelled");
    service.retryAgentTask("project_test", task!.id);
    expect(service.agentStatus("project_test")?.tasks[0].status).toBe("queued");
  });

  it("keeps acceptance fixtures read-only for new implementation work", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-acceptance-fixture-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [{ ...fixtureProject(), role: "acceptance-fixture" }];
    state.deliverables.project_test = [{ id: "task", title: "验收任务", lines: ["验证执行链"], version: 1, status: "draft" }];
    store.write(state);
    const service = new ProjectService(store);

    expect(service.startProjectImplementation("project_test")).toEqual({ code: "ACCEPTANCE_FIXTURE_PAUSED" });
    const before = service.agentStatus("project_test")!.tasks.length;
    expect(service.startAgentTask("project_test", "不应创建")).toBeDefined();
    expect(service.agentStatus("project_test")!.tasks).toHaveLength(before);
    expect(new ProjectService(store).get("project_test")?.role).toBe("acceptance-fixture");
  });

  it("retries a malformed prototype review without executing implementation again", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-review-retry-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    state.agents.project_test = { projectId: "project_test", tasks: [{ id: "task_review", title: "检查原型", agent: "Codex", status: "failed", progress: 75, detail: "原型一致性协议错误", resumeFrom: "implementation", checkpointId: "checkpoint_review", workspacePath: "/tmp/specpilot-review", prototypeArtifact: { kind: "html", entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<!doctype html><html><body>prototype</body></html>" }], generatedAt: new Date().toISOString() }, changes: [{ path: "index.html", type: "added", binary: false, diff: "+prototype", review: "pending" }], validations: [{ kind: "test", command: "node --check app.js", status: "passed", output: [] }, { kind: "build", command: "test -f index.html", status: "passed", output: [] }] }], timeline: [], logs: [], tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: "checkpoint_review", checkpointId: "checkpoint_review", workspacePath: "/tmp/specpilot-review", checkedAt: "now", canRollback: true } };
    store.write(state);

    const task = new ProjectService(store).retryAgentTask("project_test", "task_review")?.tasks[0];
    expect(task).toEqual(expect.objectContaining({ status: "queued", resumeFrom: "build", progress: 75, changes: expect.any(Array), validations: expect.any(Array) }));
  });

  it("caps stored Agent logs and serves older entries by cursor", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-agent-logs-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [fixtureProject()]; store.write(state);
    const service = new ProjectService(store);
    const agent = service.agentStatus("project_test")!;
    agent.logs = Array.from({ length: 5205 }, (_, index) => index === 5204 ? `log ${index + 1} ${"x".repeat(5000)}` : `log ${index + 1}`);
    service.updateAgentState("project_test", agent);

    const stored = service.agentStatus("project_test")!;
    expect(stored.logs).toHaveLength(5000);
    expect(stored.logOffset).toBe(205);
    expect(stored.logs[0]).toBe("log 206");
    expect(stored.logs.at(-1)?.length).toBeLessThan(4100);
    expect(stored.logs.at(-1)).toContain("日志已截断");
    expect(service.agentStatusView("project_test")).toEqual(expect.objectContaining({ logStart: 5125, logTotal: 5205, hasEarlierLogs: true, logs: expect.arrayContaining(["log 5126"]) }));
    expect(service.agentLogs("project_test", 5125, 80)).toEqual(expect.objectContaining({ start: 5045, end: 5125, total: 5205, retainedFrom: 205, hasMore: true }));
    expect(service.searchAgentLogs("project_test", "log 5126", 10)).toEqual(expect.objectContaining({ query: "log 5126", total: 5205, retainedFrom: 205, results: [{ position: 5125, log: "log 5126" }] }));
    expect(service.searchAgentLogs("project_test", "not-found")?.results).toEqual([]);
    service.checkpointAgentState("project_test");
    expect((store.read().agentCheckpoints.project_test[0].logs)).toHaveLength(200);
  });

  it("migrates legacy placeholder Agent names to the project's configured Provider", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-agent-name-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    const project = fixtureProject(); project.runtimeConfig = { ...project.runtimeConfig!, providerId: "codex" };
    state.projects = [project];
    state.agents.project_test = { projectId: "project_test", tasks: [{ id: "legacy_task", title: "旧任务", agent: "selected-agent", status: "done", progress: 100, detail: "已完成" }], timeline: [], logs: [], tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: "—", checkedAt: "—", canRollback: false } };
    store.write(state);

    const service = new ProjectService(store);

    expect(service.agentStatus("project_test")?.tasks[0].agent).toBe("Codex");
    expect(new ProjectService(store).agentStatus("project_test")?.tasks[0].agent).toBe("Codex");
  });

  it("relabels completed legacy tasks when structured execution records were never persisted", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-agent-legacy-records-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    state.agents.project_test = { projectId: "project_test", tasks: [{ id: "legacy_done", title: "旧版完成任务", agent: "Codex", status: "done", progress: 100, detail: "Agent 已完成任务，等待查看变更" }], timeline: [], logs: ["[12:00:00] INFO 旧版原始运行日志"], tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: "—", checkedAt: "—", canRollback: false } };
    store.write(state);

    const first = new ProjectService(store).agentStatus("project_test")!;
    expect(first.tasks[0]).toEqual(expect.objectContaining({ status: "done", progress: 100, detail: "任务已完成；历史执行未保留结构化文件变更和验证结果记录" }));
    expect(first.tasks[0].changes).toBeUndefined();
    expect(first.tasks[0].validations).toBeUndefined();

    const second = new ProjectService(store).agentStatus("project_test")!;
    expect(second.tasks[0].detail).toBe(first.tasks[0].detail);
    expect(second.logs).toEqual(first.logs);
  });

  it("moves legacy completed tasks with rejected files back to implementation", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-agent-rejected-review-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    state.deliverables.project_test = [{ id: "task", title: "任务包", lines: ["实现键盘操作"], status: "approved", linkedTaskIds: ["task_rejected"], executionStatus: "completed" }];
    state.agents.project_test = { projectId: "project_test", tasks: [{ id: "task_rejected", title: "实现键盘操作", agent: "Codex", status: "done", progress: 100, detail: "文件变更已全部审阅，任务完成", changes: [{ path: "script.js", type: "modified", binary: false, diff: "+change", review: "rejected" }] }], timeline: [], logs: [], tests: { passed: 1, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: "—", checkedAt: "—", canRollback: false } };
    store.write(state);

    const service = new ProjectService(store);

    expect(service.agentStatus("project_test")?.tasks[0]).toEqual(expect.objectContaining({ status: "failed", resumeFrom: "implementation", detail: "历史审阅包含被拒绝文件，需要重新执行任务" }));
    expect(service.getDeliverables("project_test")?.[0].executionStatus).toBe("blocked");
    expect(new ProjectService(store).agentStatus("project_test")?.logs.filter((line) => line.includes("修正历史审阅状态"))).toHaveLength(1);
  });

  it("recovers a running task as interrupted after restart and blocks its linked task package", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-agent-restart-implementation-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    state.deliverables.project_test = [{ id: "task", title: "Agent 任务包", lines: ["实现开始页"], status: "approved", linkedTaskIds: ["task_running"], executionStatus: "running" }];
    state.agents.project_test = { projectId: "project_test", tasks: [{ id: "task_running", title: "实现开始页", agent: "Codex", status: "running", progress: 35, detail: "Agent 正在修改文件", sourceDeliverableId: "task", sourceDeliverableVersion: 1 }], timeline: [], logs: [], tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: "—", checkedAt: "—", canRollback: false } };
    store.write(state);

    const service = new ProjectService(store);
    const task = service.agentStatus("project_test")?.tasks[0];

    expect(task).toEqual(expect.objectContaining({ status: "interrupted", resumeFrom: "implementation", progress: 35, detail: "服务已重启，可从Agent 实现阶段继续", failure: expect.objectContaining({ code: "AGENT_PROCESS_INTERRUPTED", stage: "implementation" }) }));
    expect(service.agentStatus("project_test")?.logs).toEqual([expect.stringContaining("WARN 服务重启中断任务：实现开始页")]);
    expect(service.agentStatus("project_test")?.timeline[0]).toEqual(expect.objectContaining({ color: "orange", title: "任务因服务重启中断", detail: "服务已重启，可从Agent 实现阶段继续" }));
    expect(service.getDeliverables("project_test")?.find((item) => item.id === "task")?.executionStatus).toBe("blocked");
    expect(store.read().agents.project_test.tasks[0].status).toBe("interrupted");
  });

  it("does not adopt a bare PID without supervisor identity after Bridge restart", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-agent-adopt-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    state.agents.project_test = { projectId: "project_test", tasks: [{ id: "task_live", title: "继续执行", agent: "Codex", status: "running", progress: 35, detail: "Agent 正在修改文件", executionStage: "implementation", process: { pid: process.pid, runToken: "old-bridge", command: "codex exec", cwd: directory, startedAt: new Date().toISOString(), status: "running" } }], timeline: [], logs: [], tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: "—", checkedAt: "—", canRollback: false } };
    store.write(state);

    const recovered = new ProjectService(store).agentStatus("project_test")!.tasks[0];
    expect(recovered.status).toBe("interrupted");
    expect(recovered.process?.adoptedAt).toBeUndefined();
    expect(recovered.failure?.code).toBe("AGENT_PROCESS_INTERRUPTED");
  });

  it("invalidates a persisted runtime process and its checks after Bridge restart", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-runtime-restart-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    state.agents.project_test = { projectId: "project_test", tasks: [], timeline: [], logs: [], tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: "", checkedAt: "", canRollback: false }, runtime: { status: "running", pid: 4242, logs: [], checks: { status: "passed", startedAt: "2026-09-14T00:00:00.000Z", results: [{ kind: "page", label: "页面", status: "passed", target: "/", message: "通过", startedAt: "2026-09-14T00:00:00.000Z", finishedAt: "2026-09-14T00:00:01.000Z", durationMs: 1000 }] } } };
    store.write(state);

    const recovered = new ProjectService(store).agentStatus("project_test")!;
    expect(recovered.runtime).toEqual(expect.objectContaining({ status: "stopped", error: "服务重启，旧运行进程已失效，请重新启动", staleChecks: expect.objectContaining({ reason: "服务重启后运行进程已失效", revisionId: "runtime-restart" }) }));
    expect(recovered.runtime?.pid).toBeUndefined();
    expect(store.read().agents.project_test.runtime?.status).toBe("stopped");
  });

  it("resumes restart recovery from the first unfinished validation without duplicating recovery records", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-agent-restart-validation-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    state.agents.project_test = { projectId: "project_test", tasks: [{ id: "task_validation", title: "验证益智关卡", agent: "Codex", status: "running", progress: 82, detail: "正在执行验证", checkpointId: "checkpoint_validation", workspacePath: "/tmp/specpilot-workspace", changes: [{ path: "src/game.ts", type: "modified", binary: false, diff: "+export const game = true;" }], validations: [{ kind: "test", command: "pnpm test", status: "passed", output: ["1 passed"] }] }], timeline: [], logs: [], tests: { passed: 1, failed: 0, skipped: 0, coverage: 80 }, validations: [], changes: [], rollback: { version: "checkpoint_validation", checkedAt: "12:00:00", canRollback: true } };
    store.write(state);

    const first = new ProjectService(store);
    const recovered = first.agentStatus("project_test")!;
    expect(recovered.tasks[0]).toEqual(expect.objectContaining({ status: "interrupted", resumeFrom: "lint", progress: 82, checkpointId: "checkpoint_validation", workspacePath: "/tmp/specpilot-workspace", changes: expect.any(Array), validations: [expect.objectContaining({ kind: "test", status: "passed" })] }));
    expect(recovered.tasks[0].detail).toBe("服务已重启，可从Lint继续");
    expect(recovered.logs).toHaveLength(1);
    expect(recovered.timeline).toHaveLength(1);

    const second = new ProjectService(store).agentStatus("project_test")!;
    expect(second.tasks[0]).toEqual(expect.objectContaining({ status: "interrupted", resumeFrom: "lint" }));
    expect(second.logs).toHaveLength(1);
    expect(second.timeline).toHaveLength(1);
  });

  it("creates linked Agent tasks only from an approved task package and syncs execution status", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-task-package-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    state.deliverables.project_test = [{ id: "task", title: "执行任务包", lines: ["实现开始页", "实现谜题页"], version: 2, status: "draft", acceptanceEvidenceMatrix: [{ criterion: "实现开始页", evidenceKinds: ["test", "page", "browser"] }] }];
    store.write(state);
    const service = new ProjectService(store);

    expect(service.createAgentTasksFromDeliverable("project_test", "task")).toEqual({ code: "DELIVERABLE_NOT_APPROVED" });
    service.approveDeliverable("project_test", "task");
    const created = service.createAgentTasksFromDeliverable("project_test", "task");
    expect(created && "createdTaskIds" in created ? created.createdTaskIds : []).toHaveLength(2);
    expect(service.agentStatus("project_test")?.tasks[0]).toEqual(expect.objectContaining({ title: "实现开始页", sourceDeliverableId: "task", sourceDeliverableVersion: 2, acceptanceCriteria: expect.arrayContaining(["实现开始页"]), acceptanceEvidenceMatrix: expect.arrayContaining([{ criterionId: "AC-01", requiredEvidenceKinds: ["test", "page", "browser"] }]), verificationRequirements: [{ taskIndex: 0, instruction: "", evidenceKinds: ["test", "page", "browser"], status: "missing" }] }));
    expect(service.getDeliverables("project_test")?.find((item) => item.id === "task")).toEqual(expect.objectContaining({ executionStatus: "queued", linkedTaskIds: expect.any(Array) }));
    const duplicate = service.createAgentTasksFromDeliverable("project_test", "task");
    expect(duplicate && "createdTaskIds" in duplicate ? duplicate.createdTaskIds : ["unexpected"]).toEqual([]);

    const agentState = service.agentStatus("project_test")!;
    agentState.tasks.forEach((task) => { task.status = "done"; task.progress = 100; });
    service.updateAgentState("project_test", agentState);
    expect(service.getDeliverables("project_test")?.find((item) => item.id === "task")?.executionStatus).toBe("completed");
    service.updateDeliverable("project_test", "task", { title: "新任务包", lines: ["新任务"] });
    expect(service.getDeliverables("project_test")?.find((item) => item.id === "task")).toEqual(expect.objectContaining({ executionStatus: "idle", linkedTaskIds: [] }));
  });

  it("rebuilds the task evidence matrix when a task package is edited", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-task-matrix-edit-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    state.deliverables.project_test = [{ id: "task", title: "任务包", lines: ["T01 页面｜验证：待定位"], version: 1, status: "review", acceptanceEvidenceMatrix: [{ criterion: "T01 页面｜验证：待定位", evidenceKinds: ["test", "browser"] }] }];
    store.write(state);
    const service = new ProjectService(store);
    const updated = service.updateDeliverable("project_test", "task", { title: "任务包", lines: ["T01 页面｜验证：pnpm test"] });
    expect(updated?.acceptanceEvidenceMatrix).toEqual([{ criterion: "T01 页面｜验证：pnpm test", evidenceKinds: ["test", "page"] }]);
    expect(updated?.verificationRequirements).toEqual([{ taskIndex: 0, instruction: "pnpm test", command: "pnpm test", evidenceKinds: ["test", "page"], status: "specified" }]);
    expect(updated?.status).toBe("review");
  });

  it("freezes the approved prototype version into newly created Agent tasks", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-task-prototype-snapshot-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    const prototypeContent = "<!doctype html><html><body><main>approved prototype</main></body></html>";
    state.projects = [fixtureProject()];
    state.deliverables.project_test = [
      { id: "prototype", title: "可运行原型", lines: ["真实 HTML 原型"], version: 3, status: "approved", artifact: { kind: "html", entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: prototypeContent }], generatedAt: new Date().toISOString() } },
      { id: "task", title: "Agent 任务包", lines: ["按原型实现首页"], version: 2, status: "approved" }
    ];
    store.write(state);
    const service = new ProjectService(store);

    const created = service.createAgentTasksFromDeliverable("project_test", "task", undefined, "react");
    expect(created && "createdTaskIds" in created ? created.createdTaskIds : []).toHaveLength(1);
    const task = service.agentStatus("project_test")!.tasks[0];
    expect(task).toEqual(expect.objectContaining({ sourceDeliverableId: "task", sourceDeliverableVersion: 2, sourcePrototypeVersion: 3, implementationTarget: "react", acceptanceCriteria: expect.arrayContaining(["最终前端使用 React 实现"]), prototypeArtifact: expect.objectContaining({ entryPath: "index.html", files: [expect.objectContaining({ content: prototypeContent })] }) }));
    expect(service.getDeliverables("project_test")!.find((item) => item.id === "task")).toEqual(expect.objectContaining({ implementationTarget: "react" }));

    service.getDeliverables("project_test")!.find((item) => item.id === "prototype")!.artifact!.files[0].content = "changed after task creation";
    expect(task.prototypeArtifact?.files[0].content).toBe(prototypeContent);
  });

  it("starts complete project implementation from generated context without approval gates", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-complete-implementation-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    state.deliverables.project_test = [
      { id: "prototype", title: "可运行原型", lines: ["真实 HTML 原型"], version: 1, status: "draft", artifact: { kind: "html", entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<!doctype html><main>prototype</main>" }], generatedAt: new Date().toISOString() } },
      { id: "task", title: "实施任务图", lines: ["实现前端", "实现后端并完成联调"], version: 1, status: "draft" }
    ];
    store.write(state);
    const service = new ProjectService(store);

    const result = service.startProjectImplementation("project_test", "react");

    expect(result && "createdTaskIds" in result ? result.createdTaskIds : []).toHaveLength(2);
    expect(service.agentStatus("project_test")?.tasks).toEqual(expect.arrayContaining([
      expect.objectContaining({ mode: "delivery", reviewMode: "automatic", verificationStatus: "pending", implementationTarget: "react", implementationContext: expect.arrayContaining([expect.objectContaining({ id: "prototype" }), expect.objectContaining({ id: "task" })]), prototypeArtifact: expect.objectContaining({ entryPath: "index.html" }) })
    ]));
    expect(service.getDeliverables("project_test")?.find((item) => item.id === "task")).toEqual(expect.objectContaining({ status: "draft", executionStatus: "queued", implementationTarget: "react" }));
  });

  it("keeps exploration tasks manual and blocks formal delivery until project review is approved", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-implementation-modes-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    state.deliverables.project_test = [
      { id: "prototype", title: "可运行原型", lines: ["首页"], version: 1, status: "approved", artifact: { kind: "html", entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<!doctype html><main>prototype</main>" }], generatedAt: new Date().toISOString() } },
      { id: "task", title: "实施任务图", lines: ["实现首页"], version: 1, status: "draft" }
    ];
    store.write(state);
    const service = new ProjectService(store);

    const explored = service.startProjectImplementation("project_test", "react", "explore");
    expect(explored && "createdTaskIds" in explored ? explored.createdTaskIds : []).toHaveLength(1);
    expect(service.agentStatus("project_test")?.tasks[0]).toEqual(expect.objectContaining({ implementationMode: "explore", reviewMode: "manual", status: "queued" }));
    expect(service.startProjectImplementation("project_test", "react", "delivery")).toEqual({ code: "PROJECT_REVIEW_NOT_APPROVED" });

    const checks = Object.fromEntries(PROJECT_REVIEW_ITEMS.map((item) => [item, true]));
    service.updateReview("project_test", checks);
    service.approveDeliverable("project_test", "task");
    expect(service.startProjectImplementation("project_test", "react", "delivery")).toEqual({ code: "PROTOTYPE_INTERACTION_VALIDATION_REQUIRED" });
    const prototype = service.getDeliverables("project_test")!.find((item) => item.id === "prototype")!;
    prototype.prototypeValidation = { version: 1, passed: true, checkedAt: new Date().toISOString(), results: [] };
    prototype.artifact!.visualReview = fixtureVisualReview();
    const delivered = service.startProjectImplementation("project_test", "react", "delivery");
    expect(delivered && "createdTaskIds" in delivered ? delivered.createdTaskIds : []).toHaveLength(1);
    expect(service.agentStatus("project_test")?.tasks[0]).toEqual(expect.objectContaining({ implementationMode: "delivery", reviewMode: "automatic" }));
  });

  it("does not create implementation tasks from an unapproved prototype", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-task-prototype-gate-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    state.deliverables.project_test = [
      { id: "prototype", title: "待评审原型", lines: ["原型结构"], version: 1, status: "draft" },
      { id: "task", title: "Agent 任务包", lines: ["执行实现"], version: 1, status: "approved" }
    ];
    store.write(state);
    const service = new ProjectService(store);

    expect(service.createAgentTasksFromDeliverable("project_test", "task")).toEqual({ code: "PROTOTYPE_NOT_APPROVED" });
    expect(service.agentStatus("project_test")!.tasks).toHaveLength(0);
  });

  it("persists project materials and removes them by id", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-materials-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [fixtureProject()]; store.write(state);
    const service = new ProjectService(store);
    const project = service.addProjectMaterial("project_test", { type: "document", label: "需求文档.md", name: "需求文档.md", size: 42, mimeType: "text/markdown", content: "项目需求" });
    const materialId = project?.materials.at(-1)?.id;
    expect(project?.materials.at(-1)?.content).toBe("项目需求");
    expect(materialId).toBeTruthy();
    expect(service.removeProjectMaterial("project_test", materialId!)?.materials.some((material) => material.id === materialId)).toBe(false);
  });

  it("renames a project and updates its modification time", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-project-rename-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [fixtureProject()]; store.write(state);
    const service = new ProjectService(store);
    const before = service.get("project_test")!.updatedAt;
    const renamed = service.renameProject("project_test", "益智闯关工作台");
    expect(renamed?.name).toBe("益智闯关工作台");
    expect(renamed?.updatedAt).toBeTruthy();
    expect(new StateStore(join(directory, "state.json")).read().projects[0].name).toBe("益智闯关工作台");
    expect(renamed?.updatedAt).not.toBe(before);
  });

  it("stores binary material bytes and removes the stored file", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-material-files-"));
    directories.push(directory);
    const previousMaterialDir = process.env.SPECPILOT_MATERIAL_DIR;
    process.env.SPECPILOT_MATERIAL_DIR = join(directory, "materials");
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState(); state.projects = [fixtureProject()]; store.write(state);
      const service = new ProjectService(store);
      const project = service.addProjectMaterial("project_test", { type: "prototype", label: "screen.png", name: "screen.png", size: 3, mimeType: "image/png", contentBase64: Buffer.from("png").toString("base64") });
      const material = project?.materials.at(-1);
      expect(material?.storageKey).toBeTruthy();
      expect(existsSync(join(directory, "materials", material!.storageKey!))).toBe(true);
      expect(service.downloadProjectMaterial("project_test", material!.id!)?.content.toString()).toBe("png");
      service.removeProjectMaterial("project_test", material!.id!);
      expect(existsSync(join(directory, "materials", material!.storageKey!))).toBe(false);
    } finally {
      if (previousMaterialDir === undefined) delete process.env.SPECPILOT_MATERIAL_DIR;
      else process.env.SPECPILOT_MATERIAL_DIR = previousMaterialDir;
    }
  });

  it("keeps only valid material ids when creating a scoped Agent task", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-task-materials-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [fixtureProject()]; store.write(state);
    const service = new ProjectService(store);
    const project = service.addProjectMaterial("project_test", { type: "document", label: "scope.md", name: "scope.md", content: "scope" });
    const materialId = project?.materials.at(-1)?.id;
    const next = service.startAgentTask("project_test", "只读取指定素材", [materialId!, "missing-material"]);
    expect(next?.tasks[0].materialIds).toEqual([materialId]);
    const taskId = next!.tasks[0].id;
    expect(service.materialTaskReferences("project_test", materialId!)).toEqual([expect.objectContaining({ id: taskId })]);
    service.updateAgentTaskMaterials("project_test", taskId, []);
    expect(service.agentStatus("project_test")?.tasks[0].materialIds).toEqual([]);
    expect(service.materialTaskReferences("project_test", materialId!)).toEqual([]);
  });

  it.each(["running", "awaiting-review", "done", "failed", "cancelled", "interrupted"] as const)("rejects material scope updates for %s tasks without changing frozen inputs or disk", (status) => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-frozen-material-scope-"));
    directories.push(directory);
    const file = join(directory, "state.json");
    const store = new StateStore(file);
    const state = emptyState(); state.projects = [fixtureProject()]; store.write(state);
    const service = new ProjectService(store);
    const material = service.addProjectMaterial("project_test", { type: "document", label: "scope.md", content: "frozen input" })!.materials.at(-1)!;
    const task = service.startAgentTask("project_test", "冻结素材", [material.id!])!.tasks[0];
    service.captureAgentTaskMaterials("project_test", task.id);
    task.status = status;
    const before = structuredClone(service.agentStatus("project_test"));
    const disk = readFileSync(file, "utf8");
    expect(() => service.updateAgentTaskMaterials("project_test", task.id, [])).toThrow(expect.objectContaining({ code: "AGENT_TASK_MATERIALS_FROZEN" }));
    expect(service.agentStatus("project_test")).toEqual(before);
    expect(readFileSync(file, "utf8")).toBe(disk);
  });

  it("returns no state for missing material-scope targets and persists queued selections before capture", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-queued-material-scope-"));
    directories.push(directory);
    const file = join(directory, "state.json");
    const store = new StateStore(file);
    const state = emptyState(); state.projects = [fixtureProject()]; store.write(state);
    const service = new ProjectService(store);
    const material = service.addProjectMaterial("project_test", { type: "document", label: "scope.md", content: "selected input" })!.materials.at(-1)!;
    const task = service.startAgentTask("project_test", "调整素材", [])!.tasks[0];
    const disk = readFileSync(file, "utf8");
    expect(service.updateAgentTaskMaterials("project_test", "missing-task", [])).toBeUndefined();
    expect(service.updateAgentTaskMaterials("missing-project", task.id, [])).toBeUndefined();
    expect(readFileSync(file, "utf8")).toBe(disk);
    service.updateAgentTaskMaterials("project_test", task.id, [material.id!, "missing-material"]);
    const restored = new ProjectService(new StateStore(file));
    expect(restored.agentStatus("project_test")!.tasks[0].materialIds).toEqual([material.id]);
    expect(restored.captureAgentTaskMaterials("project_test", task.id)).toEqual([expect.objectContaining({ materialId: material.id, content: "selected input" })]);
  });

  it("versions materials and freezes the selected version in an Agent task snapshot", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-material-versions-"));
    directories.push(directory);
    const previousMaterialDir = process.env.SPECPILOT_MATERIAL_DIR;
    process.env.SPECPILOT_MATERIAL_DIR = join(directory, "materials");
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState(); state.projects = [fixtureProject()]; store.write(state);
      const service = new ProjectService(store);
      const first = service.addProjectMaterial("project_test", { type: "asset", purpose: "asset", sourceKind: "asset", label: "scope.txt", name: "scope.txt", mimeType: "text/plain", content: "version one", contentBase64: Buffer.from("version one").toString("base64") })!.materials[0];
      const task = service.startAgentTask("project_test", "使用第一版素材", [first.id!])!.tasks[0];
      const snapshot = service.captureAgentTaskMaterials("project_test", task.id)![0];
      const second = service.addProjectMaterial("project_test", { type: "asset", purpose: "asset", sourceKind: "asset", label: "scope.txt", name: "scope.txt", mimeType: "text/plain", content: "version two", contentBase64: Buffer.from("version two").toString("base64") })!.materials[0];

      expect(first.version).toBe(1);
      expect(second.version).toBe(2);
      expect(service.projectMaterialVersions("project_test", first.id!)?.map((item) => item.version)).toEqual([2, 1]);
      expect(service.downloadProjectMaterialVersion("project_test", first.id!, 1)?.content.toString()).toBe("version one");
      expect(service.agentStatus("project_test")?.tasks[0].materialSnapshots?.[0]).toEqual(expect.objectContaining({ materialId: first.id, version: 1, purpose: "asset", sourceKind: "asset", content: "version one" }));
      expect(snapshot.storageKey).not.toBe(second.storageKey);
      expect(service.projectMaterialStorageStats("project_test")).toEqual(expect.objectContaining({ materialCount: 1, historyVersions: 1, taskSnapshots: 1, storedFiles: 2, totalBytes: 22 }));
      expect(service.compareProjectMaterialVersions("project_test", first.id!, 1, 2)).toEqual(expect.objectContaining({ binary: false, summary: "新增 1 行，删除 1 行", diff: "- version one\n+ version two" }));

      const restored = service.restoreProjectMaterialVersion("project_test", first.id!, 1);
      expect(restored?.project.materials[0]).toEqual(expect.objectContaining({ version: 3, content: "version one" }));
      expect(service.downloadProjectMaterial("project_test", first.id!)?.content.toString()).toBe("version one");
      expect(service.removeProjectMaterialVersion("project_test", first.id!, 3)).toEqual({ code: "CURRENT_VERSION" });
      expect(service.removeProjectMaterialVersion("project_test", first.id!, 1)).toEqual(expect.objectContaining({ versions: [expect.objectContaining({ version: 3 }), expect.objectContaining({ version: 2 })] }));
      expect(existsSync(join(directory, "materials", first.storageKey!))).toBe(true);
      expect(service.downloadAgentTaskMaterial("project_test", task.id, first.id!)?.content.toString()).toBe("version one");
    } finally {
      if (previousMaterialDir === undefined) delete process.env.SPECPILOT_MATERIAL_DIR;
      else process.env.SPECPILOT_MATERIAL_DIR = previousMaterialDir;
    }
  });

  it("shares workspace materials by reference and keeps Agent task snapshots immutable", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-workspace-materials-"));
    directories.push(directory);
    const previousMaterialDir = process.env.SPECPILOT_MATERIAL_DIR;
    process.env.SPECPILOT_MATERIAL_DIR = join(directory, "materials");
    try {
      const store = new StateStore(join(directory, "state.json"));
      const secondProject = { ...fixtureProject(), id: "project_second", name: "第二个项目", materials: [] };
      const state = emptyState(); state.projects = [fixtureProject(), secondProject]; store.write(state);
      const service = new ProjectService(store);
      const first = service.addWorkspaceMaterial({ type: "asset", purpose: "reference", sourceKind: "asset", label: "puzzle-theme.txt", name: "puzzle-theme.txt", mimeType: "text/plain", content: "theme v1", contentBase64: Buffer.from("theme v1").toString("base64") });

      const firstProject = service.linkWorkspaceMaterial("project_test", first.id!, "constraint")!;
      const linkedFirst = firstProject.materials[0];
      const linkedSecond = service.linkWorkspaceMaterial("project_second", first.id!, "asset")!.materials[0];
      expect(linkedFirst.storageKey).toBe(first.storageKey);
      expect(linkedSecond.storageKey).toBe(first.storageKey);
      expect(service.workspaceMaterialReferences(first.id!)).toEqual(expect.arrayContaining([expect.objectContaining({ id: "project_test" }), expect.objectContaining({ id: "project_second" })]));

      const task = service.startAgentTask("project_test", "使用共享素材", [first.id!])!.tasks[0];
      service.captureAgentTaskMaterials("project_test", task.id);
      const second = service.addWorkspaceMaterial({ type: "asset", purpose: "reference", sourceKind: "asset", label: "puzzle-theme.txt", name: "puzzle-theme.txt", mimeType: "text/plain", content: "theme v2", contentBase64: Buffer.from("theme v2").toString("base64") });

      expect(second).toEqual(expect.objectContaining({ id: first.id, version: 2 }));
      expect(service.get("project_test")?.materials[0]).toEqual(expect.objectContaining({ workspaceMaterialId: first.id, version: 2, purpose: "constraint", storageKey: second.storageKey }));
      expect(service.get("project_second")?.materials[0]).toEqual(expect.objectContaining({ workspaceMaterialId: first.id, version: 2, purpose: "asset", storageKey: second.storageKey }));
      expect(service.projectMaterialVersions("project_test", first.id!)?.map((material) => material.version)).toEqual([2, 1]);
      expect(service.downloadAgentTaskMaterial("project_test", task.id, first.id!)?.content.toString()).toBe("theme v1");
      const reloaded = new StateStore(join(directory, "state.json")).read();
      expect(reloaded.projects.every(project => project.materials[0].version === 2)).toBe(true);
      expect(reloaded.materialHistory.project_second[first.id!][0].version).toBe(1);
      service.restoreWorkspaceMaterialVersion(first.id!, 1);
      const restored = new StateStore(join(directory, "state.json")).read();
      expect(restored.projects.every(project => project.materials[0].version === 3 && project.materials[0].content === "theme v1")).toBe(true);

      service.removeProjectMaterial("project_test", first.id!);
      expect(service.workspaceMaterialReferences(first.id!)).toEqual([expect.objectContaining({ id: "project_second" })]);
      expect(existsSync(join(directory, "materials", second.storageKey!))).toBe(true);
      expect(service.removeWorkspaceMaterial(first.id!)).toEqual(expect.objectContaining({ code: "WORKSPACE_MATERIAL_IN_USE" }));
      service.removeProjectMaterial("project_second", first.id!);
      expect(service.removeWorkspaceMaterial(first.id!)).toEqual({ materials: [] });
      expect(service.workspaceMaterials()).toEqual([]);
      expect(existsSync(join(directory, "materials", second.storageKey!))).toBe(false);
      expect(service.downloadAgentTaskMaterial("project_test", task.id, first.id!)?.content.toString()).toBe("theme v1");
    } finally {
      if (previousMaterialDir === undefined) delete process.env.SPECPILOT_MATERIAL_DIR;
      else process.env.SPECPILOT_MATERIAL_DIR = previousMaterialDir;
    }
  });

  it("provides built-in official materials and links them to a project without copying files", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-official-materials-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [fixtureProject()]; store.write(state);
    const service = new ProjectService(store);
    const official = service.officialMaterials();

    expect(official).toHaveLength(48);
    expect(official.filter((material) => material.category === "page-kit")).toHaveLength(18);
    expect(official.some((material) => material.id === "official_template_okr_operations")).toBe(false);
    expect(official.some((material) => material.id === "official_template_auth_portal")).toBe(false);
    expect(official.some((material) => material.id === "official_template_saas_dashboard")).toBe(true);
    expect(official.some((material) => material.id === "official_template_od_ai_chat_agent")).toBe(true);
    expect(official.some((material) => material.id === "official_template_od_ecommerce_flow")).toBe(true);
    expect(official.some((material) => material.id === "official_template_od_team_settings")).toBe(true);
    expect(new Set(official.map((material) => material.category))).toEqual(new Set(["image", "illustration", "ui-kit", "icon", "page-kit", "theme-kit"]));
    expect(official.find((material) => material.id === "official_design_agentic")?.files.map((file) => file.path)).toEqual(["components.html", "tokens.css", "DESIGN.md"]);
    expect(official.filter((material) => material.category === "image")).toHaveLength(4);
    expect(official.filter((material) => material.category === "illustration")).toHaveLength(4);
    expect(official.filter((material) => material.category === "icon")).toHaveLength(12);
    expect(official.filter((material) => material.category === "ui-kit")).toHaveLength(4);
    expect(official.filter((material) => material.category === "asset-kit")).toHaveLength(0);
    expect(official.find((material) => material.id === "official_icon_home")?.dimensions).toBe("24 × 24");
    expect(official.some((material) => material.id === "official_component_controls")).toBe(false);
    expect(official.some((material) => material.id === "official_asset_pack_puzzle")).toBe(false);
    expect(official.some((material) => material.id === "official_asset_night_orbit")).toBe(true);
    expect(official.some((material) => material.id === "official_asset_candy_grid")).toBe(false);
    expect(official.some((material) => material.id === "official_icon_puzzle-restart")).toBe(false);
    expect(official.some((material) => material.id === "official_component_primary_button")).toBe(true);
    expect(official.some((material) => material.id === "official_component_choice_button")).toBe(true);
    expect(service.downloadOfficialMaterial("official_component_controls")?.content.toString()).toContain("操作控件组件包");
    expect(service.downloadOfficialMaterial("official_component_primary_button")?.content.toString()).toContain("--component-primary");
    expect(service.downloadOfficialMaterial("official_asset_pack_puzzle", "illustrations/puzzle-board/illustration.svg")?.content.toString()).toContain("<svg");
    expect(service.downloadOfficialMaterial("official_icon_home", "icon.svg")?.content.toString()).toContain("<svg");
    expect(service.downloadOfficialMaterial("official_design_agentic", "tokens.css")?.content.toString()).toContain(":root");
    const puzzlePack = getOfficialMaterial("official_asset_pack_puzzle")!;
    const selectedPaths = ["backgrounds/night-orbit/background.svg", "icons/refresh/icon.svg"];
    const linked = service.linkOfficialMaterial("project_test", puzzlePack.id, "asset", selectedPaths)!;
    expect(linked.materials[0]).toEqual(expect.objectContaining({ id: puzzlePack.id, officialMaterialId: puzzlePack.id, purpose: "asset" }));
    expect(linked.materials[0].officialFiles?.map((file) => file.path)).toEqual(selectedPaths);
    expect(linked.materials[0]).not.toHaveProperty("storageKey");
    expect(service.linkOfficialMaterial("project_test", puzzlePack.id, "reference", [selectedPaths[0]])?.materials).toHaveLength(1);
    expect(service.get("project_test")?.materials[0].purpose).toBe("reference");
    expect(service.get("project_test")?.materials[0].officialFiles?.map((file) => file.path)).toEqual([selectedPaths[0]]);
    expect(service.linkOfficialMaterial("project_test", puzzlePack.id, "asset", ["missing.svg"])).toBeUndefined();
    const controlsId = "official_component_controls";
    service.linkOfficialMaterial("project_test", controlsId, "asset");

    const task = service.startAgentTask("project_test", "使用表单与操作控件", [controlsId])!.tasks[0];
    service.captureAgentTaskMaterials("project_test", task.id);
    expect(service.agentStatus("project_test")?.tasks[0].materialSnapshots?.[0].officialFiles).toHaveLength(4);
    expect(service.downloadAgentTaskMaterialFile("project_test", task.id, controlsId, "components/button/component.html")?.content.toString()).toContain("--component-primary");
    service.removeProjectMaterial("project_test", puzzlePack.id);
    service.removeProjectMaterial("project_test", controlsId);
    expect(service.get("project_test")?.materials).toEqual([]);
    expect(service.downloadOfficialMaterial(puzzlePack.id)?.content.toString()).toContain("<svg");
  });

  it("creates, reviews, publishes and reuses a project design system", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-design-system-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [fixtureProject(), { ...fixtureProject(), id: "project_target", name: "目标项目" }]; store.write(state);
    const service = new ProjectService(store);
    const draft = service.createDesignSystemDraft(service.get("project_test")!, {
      name: "Puzzle Focus", description: "面向短局益智游戏的清晰反馈体系。", tags: ["益智", "清晰", "益智"],
      previewHtml: "<!doctype html><html><body><main><button>开始挑战</button><section>关卡反馈</section></main></body></html>",
      tokensCss: ":root{--color-primary:#6c5ce7;--surface:#ffffff;--radius:12px;--space:8px}",
      designMarkdown: "# Puzzle Focus\n\n## 视觉方向\n清晰、专注。\n\n## 颜色\n主色用于操作。\n\n## 组件\n按钮和关卡卡片。",
      source: { providerId: "test", providerName: "测试 Agent" }
    });

    expect(draft.status).toBe("draft");
    expect(draft.tags).toEqual(["益智", "清晰"]);
    expect(service.linkDesignSystem("project_target", draft.id)).toBeUndefined();
    const updated = service.updateDesignSystem(draft.id, {
      name: "Puzzle Focus 2", description: "更新后的益智游戏设计体系。", tags: ["益智", "游戏"],
      previewHtml: "<!doctype html><html><body><main><button>继续挑战</button><section>更新反馈面板</section></main></body></html>",
      tokensCss: ":root{--color-primary:#ff6b35;--surface:#fffaf5;--radius:14px;--space:8px}",
      designMarkdown: "# Puzzle Focus 2\n\n## 视觉方向\n温暖、专注。\n\n## 颜色\n橙色用于操作。\n\n## 组件\n按钮、卡片与反馈。"
    })!;
    expect(updated.name).toBe("Puzzle Focus 2");
    expect(service.downloadDesignSystemFile(draft.id, "tokens.css")?.content.toString()).toContain("#ff6b35");
    const published = service.publishDesignSystem(draft.id)!;
    expect(published.status).toBe("published");
    expect(service.updateDesignSystem(draft.id, { name: "x", description: "x", tags: ["x"], previewHtml: "x", tokensCss: "x", designMarkdown: "x" })).toBeUndefined();
    expect(service.removeDesignSystem(draft.id)).toBeUndefined();

    const linked = service.linkDesignSystem("project_target", draft.id)!;
    expect(linked.materials[0]).toEqual(expect.objectContaining({ designSystemId: draft.id, label: "Puzzle Focus 2", purpose: "reference" }));
    expect(linked.materials[0].officialFiles?.map((file) => file.path)).toEqual(["preview.html", "tokens.css", "DESIGN.md"]);
    const task = service.startAgentTask("project_target", "应用设计体系", [linked.materials[0].id!])!.tasks[0];
    service.captureAgentTaskMaterials("project_target", task.id);
    expect(service.agentStatus("project_target")?.tasks[0].materialSnapshots?.[0].officialFiles).toHaveLength(3);
    expect(service.downloadAgentTaskMaterialFile("project_target", task.id, linked.materials[0].id!, "DESIGN.md")?.content.toString()).toContain("温暖、专注");
    service.removeProject("project_test");
    expect(service.designSystems()[0]).toEqual(expect.objectContaining({ id: draft.id, sourceProjectName: "测试项目" }));
    expect(new ProjectService(store).designSystems()[0]).toEqual(expect.objectContaining({ id: draft.id, status: "published" }));
  });

  it("requires approved project delivery before publishing a reusable project template", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-project-template-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [fixtureProject()]; store.write(state);
    const service = new ProjectService(store);
    expect(service.projectTemplateReadiness("project_test")).toEqual({ status: "not-ready", reason: "项目评审尚未通过" });

    const persisted = store.read();
    persisted.reviews.project_test = { projectId: "project_test", checks: Object.fromEntries(PROJECT_REVIEW_ITEMS.map((item) => [item, true])), status: "approved", updatedAt: new Date().toISOString() };
    persisted.deliverables.project_test = (["prd", "prototype", "technical", "plan", "task"] as const).map((id) => ({ id, title: id, lines: [`${id} 通用结构`], status: "approved", version: 1 }));
    store.write(persisted);
    const readyService = new ProjectService(store);
    expect(readyService.projectTemplateReadiness("project_test")).toEqual({ status: "ready" });

    const now = new Date().toISOString();
    const template = { id: "project_template_test", name: "益智小游戏起步模板", description: "保留关卡、反馈和重玩结构。", tags: ["益智", "游戏"], status: "draft" as const, sourceProjectId: "project_test", sourceProjectName: "测试项目", projectType: "game" as const, starterPrompt: "请填写具体玩法、关卡数量、目标平台、视觉方向和验收标准。", scope: ["开始页", "关卡流程", "通关反馈"], deliverables: persisted.deliverables.project_test.map(({ id, title, lines }) => ({ id, title, lines })), createdAt: now, updatedAt: now, source: { providerId: "test", providerName: "测试 Agent" } };
    const stateWithTemplate = store.read(); stateWithTemplate.projectTemplates = [template]; store.write(stateWithTemplate);
    const templateService = new ProjectService(store);
    const updated = templateService.updateProjectTemplate(template.id, { name: "益智游戏通用模板", description: template.description, tags: template.tags, projectType: template.projectType, starterPrompt: template.starterPrompt, scope: template.scope, deliverables: template.deliverables })!;
    expect(updated.name).toBe("益智游戏通用模板");
    expect(templateService.publishProjectTemplate(template.id)?.status).toBe("published");
    expect(templateService.removeProjectTemplate(template.id)).toBeUndefined();
    expect(new ProjectService(store).projectTemplates()[0]).toEqual(expect.objectContaining({ name: "益智游戏通用模板", status: "published" }));
  });

  it("binds only user-selected visual resources and keeps an empty choice empty", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-default-design-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const project = { ...fixtureProject(), id: "project_saas", analysis: { ...fixtureProject().analysis, projectKind: "saas" as const } };
    const state = emptyState();
    state.projects = [project];
    store.write(state);
    const service = new ProjectService(store);
    let capturedContext: PrototypeGenerationContext | undefined;
    vi.spyOn(generationProvider, "generateProjectDeliverables").mockImplementation(async (_project, _settings, _request, context) => {
      capturedContext = context;
      return [{ id: "prototype", title: "原型", lines: ["页面"], artifact: { kind: "html", entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<html></html>" }], generatedAt: new Date().toISOString() } }] as any;
    });

    const result = await service.generatePrototype("project_saas", {});
    expect(result).toBeDefined();
    expect(capturedContext?.designSystem).toBeUndefined();
    expect(capturedContext?.starter).toBeUndefined();
    expect(result?.project.materials).toEqual([]);

    await service.generatePrototype("project_saas", { starterId: "official_template_emerald_slate_workbench" });
    expect(capturedContext?.starter?.id).toBe("official_template_emerald_slate_workbench");
    expect(capturedContext?.starter?.source).toBe("official");
    expect(capturedContext?.starter?.files.map((file) => file.path)).toContain("index.html");
    expect(capturedContext?.designSystem).toBeUndefined();
    await service.generatePrototype("project_saas", { designSystem: { source: "official", id: "official_design_clean" } });
    expect(capturedContext?.designSystem?.id).toBe("official_design_clean");
    expect(capturedContext?.starter).toBeUndefined();
  });

  it("adopts a matching starter as a versioned visual base without regenerating the artifact", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-visual-base-") ); directories.push(directory);
    const source = fixtureProject();
    const brief = buildPrototypeBriefSnapshot(source, { version: 1, productType: "saas", audience: ["团队"], goal: "跟进客户", pageMap: [{ id: "main", title: "工作台", purpose: "跟进客户", route: "index.html" }], states: [{ id: "initial", label: "初始", description: "等待", required: true }], visualDirection: { principles: ["任务优先"], palette: ["深色"], typography: ["清晰"], layout: ["工作台"], components: ["列表"] }, acceptanceCriteria: ["可查看列表"] }, undefined);
    const state = emptyState(); state.projects = [source]; state.deliverables[source.id] = [{ id: "prototype", title: "原型", lines: ["工作台"], version: 2, status: "review", artifact: { kind: "html", entryPath: "index.html", generatedAt: "before", files: [{ path: "index.html", mimeType: "text/html", content: "<main>现有页面</main>" }], interactions: [{ id: "open", label: "打开", description: "打开", steps: [], expected: { selector: "main" } }], brief } }];
    const store = new StateStore(join(directory, "state.json")); store.write(state);
    const service = new ProjectService(store); const quality = vi.spyOn(prototypeQuality, "prototypeQualityIssues").mockReturnValue([]);
    try {
      const updated = service.adoptPrototypeVisualBase(source.id, 2, "starter", "official_template_emerald_slate_workbench");
      expect(updated).toMatchObject({ version: 3, status: "review" });
      expect(updated?.artifact?.brief && updated.artifact.brief.version === 2 ? updated.artifact.brief.designSystem : undefined).toMatchObject({ source: "starter", resourceId: "official_template_emerald_slate_workbench" });
      expect(updated?.artifact?.generationContext?.starter?.id).toBe("official_template_emerald_slate_workbench");
      expect(updated?.artifact?.files[0].content).toBe("<main>现有页面</main>");
      expect(updated?.artifact?.visualReviewPending).toBeDefined();
      expect(service.deliverableVersions(source.id, "prototype")?.map(item => item.version)).toContain(2);
    } finally { quality.mockRestore(); }
  });

  it("drives a single-finding ImprovementRun through awaiting-validation, validated, and promoted", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-improvement-lifecycle-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    const interaction = {
      id: "start",
      label: "开始",
      description: "点击开始按钮",
      steps: [{ action: "click" as const, selector: "#start" }],
      expected: { selector: "#status", text: "已启动" }
    };
    const findings: PrototypeVisualFinding[] = [
      { id: "hero-contrast", severity: "high", category: "hierarchy", resolution: "code", issue: "主操作按钮对比度不足", evidence: "按钮与背景接近", recommendation: "增强按钮对比度" },
      { id: "mobile-gap", severity: "medium", category: "responsive", resolution: "code", issue: "手机端间距偏紧", evidence: "卡片紧贴边缘", recommendation: "增加内边距" }
    ];
    const artifact: PrototypeArtifact = {
      kind: "html",
      contractVersion: 1,
      entryPath: "index.html",
      generatedAt: "2026-10-28T00:00:00.000Z",
      files: [{ path: "index.html", mimeType: "text/html", content: "<main><button id='start'>开始</button><p id='status'>待命</p></main>" }],
      interactions: [interaction],
      visualReview: fixtureVisualReview("attention", findings)
    };
    state.deliverables.project_test = [{ id: "prototype", title: "原型", lines: ["首页"], version: 1, status: "review", artifact }];
    store.write(state);
    const service = new ProjectService(store);
    const originalQualityReport = prototypeQuality.prototypeQualityReport;
    const qualityReport = vi.spyOn(prototypeQuality, "prototypeQualityReport").mockImplementation((artifact, generationContext, projectKind) => {
      const report = originalQualityReport(artifact, generationContext, projectKind);
      return { ...report, passed: false, summary: { ...report.summary, floorFails: Math.max(1, report.summary.floorFails) } };
    });

    // Multi-finding repair in a single round must be rejected
    await expect(
      service.repairPrototype("project_test", {
        version: 1,
        reviewCheckedAt: artifact.visualReview!.checkedAt,
        findingIds: ["hero-contrast", "mobile-gap"]
      })
    ).rejects.toMatchObject({ code: "PROTOTYPE_REPAIR_INVALID" });

    // Single-finding repair creates candidate v2 in awaiting-validation
    const candidate = await service.repairPrototype(
      "project_test",
      {
        version: 1,
        reviewCheckedAt: artifact.visualReview!.checkedAt,
        findingIds: ["hero-contrast"]
      },
      async (_project, _settings, deliverables) => {
        const current = deliverables.find((item) => item.id === "prototype")!;
        const nextArtifact = structuredClone(current.artifact!);
        nextArtifact.files[0].content = "<main><button id='start' class='primary-cta'>开始</button><p id='status'>已启动</p></main>";
        const resolvedReview = fixtureVisualReview("passed", []);
        resolvedReview.screenshots = [
          { viewport: "desktop", width: 1440, height: 900, mimeType: "image/png", dataUrl: "data:image/png;base64,desktop" },
          { viewport: "mobile", width: 390, height: 844, mimeType: "image/png", dataUrl: "data:image/png;base64,mobile" }
        ];
        resolvedReview.findingAssessments = [{ findingId: "hero-contrast", status: "resolved", evidence: "主按钮对比度已提升" }];
        nextArtifact.visualReview = resolvedReview;
        return { ...current, artifact: nextArtifact };
      }
    );

    expect(candidate?.version).toBe(2);
    const runsAfterRepair = service.improvementRuns("project_test");
    expect(runsAfterRepair).toHaveLength(1);
    expect(runsAfterRepair[0]).toMatchObject({
      baseVersion: 1,
      candidateVersion: 2,
      trigger: "visual",
      findingIds: ["hero-contrast"],
      status: "awaiting-validation"
    });
    expect(runsAfterRepair[0].evidence.after).toContain("index.html");
    qualityReport.mockImplementation((candidateArtifact, generationContext, projectKind) => {
      const report = originalQualityReport(candidateArtifact, generationContext, projectKind);
      return { ...report, passed: true, summary: { ...report.summary, floorFails: 0 } };
    });

    // If browser validation lacks mobile viewport evidence, ImprovementRun stays awaiting-validation and approval is blocked by IMPROVEMENT_NOT_VALIDATED
    service.recordPrototypeValidation(
      "project_test",
      2,
      [{ interactionId: "start", status: "passed", message: "已启动" }],
      { viewports: [{ viewport: "desktop", width: 1440, height: 900, overflow: false, brokenImages: 0, interactionIds: ["start"] }] },
      [{ interactionId: "start", status: "passed", message: "已启动", viewport: "desktop" }]
    );
    expect(() => service.approveDeliverable("project_test", "prototype", 2)).toThrow(
      expect.objectContaining({ code: "IMPROVEMENT_NOT_VALIDATED" })
    );

    // Recording full desktop & mobile browser validation transitions ImprovementRun to validated
    service.recordPrototypeValidation(
      "project_test",
      2,
      [{ interactionId: "start", status: "passed", message: "已启动" }],
      {
        viewports: [
          { viewport: "desktop", width: 1440, height: 900, overflow: false, brokenImages: 0, interactionIds: ["start"] },
          { viewport: "mobile", width: 390, height: 844, overflow: false, brokenImages: 0, interactionIds: ["start"] }
        ]
      },
      [
        { interactionId: "start", status: "passed", message: "已启动", viewport: "desktop" },
        { interactionId: "start", status: "passed", message: "已启动", viewport: "mobile" }
      ]
    );

    const runsAfterValidation = service.improvementRuns("project_test");
    expect(runsAfterValidation[0]).toMatchObject({
      candidateVersion: 2,
      status: "validated"
    });

    // User approval promotes the candidate and updates ImprovementRun to promoted
    const approved = service.approveDeliverable("project_test", "prototype", 2);
    expect(approved?.status).toBe("approved");
    const runsAfterPromotion = service.improvementRuns("project_test");
    expect(runsAfterPromotion[0]).toMatchObject({
      candidateVersion: 2,
      status: "promoted"
    });
    expect(runsAfterPromotion[0].finishedAt).toBeDefined();
    expect(runsAfterPromotion[0].evidence.after).toContain("prototype:v2");
    qualityReport.mockRestore();
  });

  it("reuses the candidate ImprovementRun during independent visual review without leaving an orphan running run", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-improvement-visual-reuse-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    const interaction = {
      id: "submit",
      label: "提交",
      description: "提交表单",
      steps: [{ action: "click" as const, selector: "#submit" }],
      expected: { selector: "#status", text: "已保存" }
    };
    const artifact: PrototypeArtifact = {
      kind: "html",
      contractVersion: 1,
      entryPath: "index.html",
      generatedAt: "2026-10-28T00:00:00.000Z",
      files: [
        { path: "index.html", mimeType: "text/html", content: "<button id='submit'>提交</button><p id='status'>待提交</p>" },
        { path: "app.js", mimeType: "application/javascript", content: "console.log('v1');" }
      ],
      interactions: [interaction],
      visualReview: fixtureVisualReview("passed", [])
    };
    state.deliverables.project_test = [{ id: "prototype", title: "原型", lines: ["表单"], version: 1, status: "review", artifact }];
    store.write(state);
    const service = new ProjectService(store);
    const originalQualityReport = prototypeQuality.prototypeQualityReport;
    const qualityReport = vi.spyOn(prototypeQuality, "prototypeQualityReport").mockImplementation((candidateArtifact, generationContext, projectKind) => {
      const report = originalQualityReport(candidateArtifact, generationContext, projectKind);
      return { ...report, passed: true, summary: { ...report.summary, floorFails: 0 } };
    });

    await service.repairPrototype(
      "project_test",
      {
        version: 1,
        request: "修复提交按钮点击后状态未更新为已保存的问题。",
        filePaths: ["app.js"],
        interactionIds: ["submit"]
      },
      async (_project, _settings, deliverables) => {
        const current = deliverables.find((item) => item.id === "prototype")!;
        const nextArtifact = structuredClone(current.artifact!);
        nextArtifact.files[1].content = "console.log('v2 fixed');";
        return { ...current, artifact: nextArtifact };
      }
    );

    expect(service.improvementRuns("project_test")).toHaveLength(1);
    expect(service.improvementRuns("project_test")[0]).toMatchObject({
      baseVersion: 1,
      candidateVersion: 2,
      status: "awaiting-validation"
    });

    // Browser validation passes across desktop & mobile, still awaiting visual review
    service.recordPrototypeValidation(
      "project_test",
      2,
      [{ interactionId: "submit", status: "passed", message: "已保存" }],
      {
        viewports: [
          { viewport: "desktop", width: 1440, height: 900, overflow: false, brokenImages: 0, interactionIds: ["submit"] },
          { viewport: "mobile", width: 390, height: 844, overflow: false, brokenImages: 0, interactionIds: ["submit"] }
        ]
      },
      [
        { interactionId: "submit", status: "passed", message: "已保存", viewport: "desktop" },
        { interactionId: "submit", status: "passed", message: "已保存", viewport: "mobile" }
      ]
    );
    expect(service.improvementRuns("project_test")[0].status).toBe("awaiting-validation");

    // Independent visual review reuses the same ImprovementRun and marks it validated
    await service.reviewPrototypeVisuals("project_test", 2, async () => {
      const review = fixtureVisualReview("passed", []);
      review.screenshots = [
        { viewport: "desktop", width: 1440, height: 900, mimeType: "image/png", dataUrl: "data:image/png;base64,desktop" },
        { viewport: "mobile", width: 390, height: 844, mimeType: "image/png", dataUrl: "data:image/png;base64,mobile" }
      ];
      return review;
    });

    const runs = service.improvementRuns("project_test");
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      baseVersion: 1,
      candidateVersion: 2,
      status: "validated"
    });
    qualityReport.mockRestore();
  });

  it("enforces allowedFiles, timeout cancellation, and rollback on ImprovementRun", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-improvement-guards-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [fixtureProject()];
    const interaction = {
      id: "start",
      label: "开始",
      description: "开始",
      requirementIds: ["req-start"],
      fileDependencies: ["styles.css"],
      steps: [{ action: "click" as const, selector: "#start" }],
      expected: { selector: "#start", text: "开始" }
    };
    const finding: PrototypeVisualFinding = {
      id: "style-only",
      severity: "high",
      category: "hierarchy",
      resolution: "code",
      requirementIds: ["req-start"],
      issue: "按钮样式层级不足",
      evidence: "缺少主色",
      recommendation: "仅修改 styles.css"
    };
    const artifact: PrototypeArtifact = {
      kind: "html",
      contractVersion: 1,
      entryPath: "index.html",
      generatedAt: "2026-10-28T00:00:00.000Z",
      files: [
        { path: "index.html", mimeType: "text/html", content: "<button id='start'>开始</button>" },
        { path: "styles.css", mimeType: "text/css", content: "button { color: #333; }" }
      ],
      interactions: [interaction],
      visualReview: fixtureVisualReview("attention", [finding])
    };
    state.deliverables.project_test = [{ id: "prototype", title: "原型", lines: ["首页"], version: 1, status: "review", artifact }];
    store.write(state);
    const service = new ProjectService(store);

    // 1. Out-of-scope file modification is rejected and recorded as failed ImprovementRun
    await expect(
      service.repairPrototype(
        "project_test",
        { version: 1, reviewCheckedAt: artifact.visualReview!.checkedAt, findingIds: ["style-only"] },
        async (_project, _settings, deliverables) => {
          const current = deliverables.find((item) => item.id === "prototype")!;
          const nextArtifact = structuredClone(current.artifact!);
          nextArtifact.files[0].content = "<button id='start'>越界修改 HTML</button>";
          nextArtifact.visualReview = fixtureVisualReview("passed", []);
          return { ...current, artifact: nextArtifact };
        }
      )
    ).rejects.toMatchObject({ code: "PROTOTYPE_REPAIR_SCOPE_EXCEEDED" });

    expect(service.getDeliverables("project_test")![0].version).toBe(1);
    expect(service.improvementRuns("project_test")[0]).toMatchObject({
      baseVersion: 1,
      status: "failed",
      error: { code: "PROTOTYPE_REPAIR_SCOPE_EXCEEDED" }
    });

    // 2. Timeout cancels the run and ignores late result
    await expect(
      service.repairPrototype(
        "project_test",
        { version: 1, reviewCheckedAt: artifact.visualReview!.checkedAt, findingIds: ["style-only"] },
        async (_project, _settings, deliverables) => {
          await new Promise((resolve) => setTimeout(resolve, 80));
          const current = deliverables.find((item) => item.id === "prototype")!;
          const nextArtifact = structuredClone(current.artifact!);
          nextArtifact.files[1].content = "button { color: #000; }";
          nextArtifact.visualReview = fixtureVisualReview("passed", []);
          return { ...current, artifact: nextArtifact };
        },
        { timeoutMs: 15 }
      )
    ).rejects.toMatchObject({ code: "IMPROVEMENT_TIMEOUT" });

    expect(service.getDeliverables("project_test")![0].version).toBe(1);
    expect(service.improvementRuns("project_test")[0]).toMatchObject({
      baseVersion: 1,
      status: "failed",
      error: { code: "IMPROVEMENT_TIMEOUT" }
    });

    // 3. Valid candidate followed by restoreDeliverableVersion marks candidate run failed with IMPROVEMENT_ROLLED_BACK
    await service.repairPrototype(
      "project_test",
      { version: 1, reviewCheckedAt: artifact.visualReview!.checkedAt, findingIds: ["style-only"] },
      async (_project, _settings, deliverables) => {
        const current = deliverables.find((item) => item.id === "prototype")!;
        const nextArtifact = structuredClone(current.artifact!);
        nextArtifact.files[1].content = "button { color: #111; font-weight: 700; }";
        nextArtifact.visualReview = fixtureVisualReview("passed", []);
        return { ...current, artifact: nextArtifact };
      }
    );
    expect(service.getDeliverables("project_test")![0].version).toBe(2);
    expect(service.improvementRuns("project_test")[0]).toMatchObject({
      candidateVersion: 2,
      status: "awaiting-validation"
    });

    const restored = service.restoreDeliverableVersion("project_test", "prototype", 1);
    expect(restored?.deliverable.version).toBe(3);
    expect(service.improvementRuns("project_test")[0]).toMatchObject({
      candidateVersion: 2,
      status: "failed",
      error: { code: "IMPROVEMENT_ROLLED_BACK" }
    });
  });
});



describe("explicit acceptance ownership through implementation", () => {
  function setup() {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-owned-delivery-")); directories.push(directory);
    const project = fixtureProject();
    project.scope = ["计算公共模块", "真实存储与恢复", "out: 页面与网络服务"];
    project.analysis.coreLoop = ["输入计算", "保存并重启读取"];
    project.analysis.deliveryProfile = { capabilities: ["library"], outOfScope: ["页面", "网络服务"], outcome: "delivery" };
    const lines = [
      "T01 计算模块｜上下文：读取项目输入与公共类型｜验收：输入得到正确结果且错误输入明确失败｜验证：pnpm test｜回滚：恢复原计算模块并保留既有测试",
      "T02 存储模块｜上下文：读取存储接口与测试｜验收：实际数据重启后仍可读取且备份可恢复｜验证：pnpm test；数据库恢复检查｜回滚：保留恢复前数据库副本"
    ];
    const sources = deliveryRequirementSources(project);
    const plan = freezeAcceptancePlan(project, { prototypeRequirements: [], journeyRequirementIds: [], assignments: sources.filter(item => item.required).map(item => ({ sourceId: item.id, prototypeRequirementIds: [], prototypeExclusionReason: "纯库项目以模块调用和真实存储测试验收，无页面原型", implementation: [{ taskId: ["scope-1", "core-1-1"].includes(item.id) ? "T01" : "T02", evidenceKinds: ["scope-1", "core-1-1"].includes(item.id) ? ["test"] : ["test", "database"] }] })) }, lines);
    const state = emptyState(); state.projects = [project];
    state.deliverables[project.id] = [{ id: "task", title: "真实实现", lines, acceptancePlan: plan, acceptanceEvidenceMatrix: lines.map(criterion => ({ criterion, evidenceKinds: ["test"] })), version: 1, status: "approved" }];
    const store = new StateStore(join(directory, "state.json")); store.write(state);
    return { service: new ProjectService(store), store, project, plan, lines };
  }

  it("freezes exact source mappings, supplies all requirements to the Agent, and keeps evidence obligations", () => {
    const { service, project, plan } = setup();
    const result = service.startProjectImplementation(project.id);
    if (!result || "code" in result) throw new Error("task creation failed");
    const tasks = service.agentStatus(project.id)!.tasks;
    const compute = tasks.find(task => task.plannedTaskId === "T01")!;
    const storage = tasks.find(task => task.plannedTaskId === "T02")!;
    expect(compute.requirementIds).toEqual(["requirement_1", "core-1-1"]);
    expect(storage.requirementIds).toEqual(["requirement_2", "core-2-1"]);
    expect(storage.acceptancePlan).toEqual(plan);
    expect(storage.acceptanceEvidenceMatrix?.[0].requiredEvidenceKinds).toEqual(["test", "database"]);
    expect(storage.verificationRequirements?.[0].evidenceKinds).toContain("database");
    expect(storage.prototypeArtifact).toBeUndefined();
    const trace = service.projectTraceability(project.id)!;
    expect(trace.summary).toMatchObject({ requirementCount: 4, linkedRequirementCount: 4, verifiedRequirementCount: 0, taskCount: 2 });
    expect(trace.requirements.find(item => item.id === "core-2-1")?.tasks.map(task => task.id)).toEqual([storage.id]);
  });

  it("does not turn an ownership claim, completed flag or prototype-scoped screenshot into storage evidence", () => {
    const { service, project } = setup(); service.startProjectImplementation(project.id);
    const agent = service.agentStatus(project.id)!;
    const task = agent.tasks.find(item => item.plannedTaskId === "T02")!;
    task.status = "done"; task.verificationStatus = "passed";
    task.acceptanceCriteria = [task.title]; task.acceptanceEvidenceMatrix = [{ criterionId: "AC-01", requiredEvidenceKinds: ["test", "database"] }];
    task.validations = [{ kind: "test", command: "pnpm test", status: "passed", output: ["real assertions passed"], acceptanceCriterionIds: ["AC-01"] }, { kind: "test", command: "prototype screenshot", status: "passed", output: ["mock"], evidenceScope: "prototype", acceptanceCriterionIds: ["AC-01"], acceptanceEvidence: [{ criterionId: "AC-01", evidenceKinds: ["database"] }] }];
    service.updateAgentState(project.id, agent);
    const row = service.projectTraceability(project.id)!.requirements.find(item => item.id === "requirement_2")!.tasks[0].acceptanceCriteria[0];
    expect(row.requiredEvidenceKinds).toEqual(["test", "database"]);
    expect(row.evidenceKinds).not.toContain("database");
    expect(row.status).toBe("gap");
    expect(service.projectTraceability(project.id)!.summary.verifiedRequirementCount).toBe(0);
    task.validations.push({ kind: "test", command: "pnpm test restore", status: "passed", output: ["restore assertions passed"], acceptanceCriterionIds: ["AC-01"], acceptanceEvidence: [{ criterionId: "AC-01", evidenceKinds: ["database"] }] });
    service.updateAgentState(project.id, agent);
    expect(service.projectTraceability(project.id)!.summary.verifiedRequirementCount).toBe(2);
  });

  it("blocks edited task text at approval and execution instead of preserving stale mapping by T01", () => {
    const { service, project, lines } = setup();
    service.updateDeliverable(project.id, "task", { title: "已编辑", lines: [lines[0].replace("计算模块", "删除记录"), lines[1]] });
    expect(() => service.approveDeliverable(project.id, "task")).toThrow(/任务正文已变化/);
    expect(() => service.startProjectImplementation(project.id)).toThrow(/任务正文已变化/);
    expect(service.agentStatus(project.id)!.tasks).toHaveLength(0);
  });

  it("blocks added or reordered source requirements and does not guess links from old task titles", () => {
    const { service, project } = setup(); service.startProjectImplementation(project.id);
    service.get(project.id)!.scope.push("新增加密存储要求");
    expect(() => service.startProjectImplementation(project.id)).toThrow(/源需求/);
    const trace = service.projectTraceability(project.id)!;
    expect(trace.summary).toMatchObject({ requirementCount: 5, linkedRequirementCount: 0, verifiedRequirementCount: 0 });
  });
});

describe("generated proposal Markdown files", () => {
  function fixture() {
    const dir = mkdtempSync(join(tmpdir(), "specpilot-project-md-")); directories.push(dir);
    const path = join(dir, "state.json");
    const project = fixtureProject();
    project.analysis.deliveryProfile = { outcome: "plan", planningDepth: "proposal", capabilities: [], outOfScope: [] };
    const state = emptyState();
    state.projects = [project];
    const store = new StateStore(path);
    store.write(state);
    return { service: new ProjectService(store), path, id: project.id };
  }

  it("publishes a real Markdown file before generation completes and reads each committed version across restart", async () => {
    const { service, path, id } = fixture();
    const original = "# 设计方案\n\n| 角色 | 结果 |\n| --- | --- |\n| 审阅 | 修改单 |\n";
    const revised = "    保留 Markdown 缩进\n\n## 试跑\n\n- [ ] 验证交接\n";
    const generated = vi.spyOn(generationProvider, "generateProjectDeliverables")
      .mockResolvedValueOnce([{ id: "prd", title: "方案", lines: [original], version: 1 }])
      .mockResolvedValueOnce([{ id: "prd", title: "方案", lines: ["## 加入角色交接"], version: 1 }]);
    try {
      const first = (await service.generateAsync(id))!.deliverables[0];
      expect(first.markdownFile).toMatchObject({ kind: "proposal", fileName: "项目方案-v1.md" });
      const originalFile = join(path + ".objects/markdown", first.markdownFile!.sha256 + ".md");
      expect(readFileSync(originalFile, "utf8")).toBe(original);
      const second = service.updateDeliverable(id, "prd", { title: "方案", lines: [revised] })!;
      expect(readFileSync(join(path + ".objects/markdown", second.markdownFile!.sha256 + ".md"), "utf8")).toBe(revised);
      await service.revise(id, "加入角色交接", false, { deliverableId: "prd", version: 2 }, "target-only");
      const restored = service.restoreDeliverableVersion(id, "prd", 1)!.deliverable;
      expect(restored.markdownFile).toMatchObject({ sha256: first.markdownFile!.sha256, fileName: "项目方案-v4.md" });
      const fresh = new ProjectService(new StateStore(path));
      expect(fresh.documentMarkdownFile(id, "prd", 1)?.content).toBe(original);
      expect(fresh.documentMarkdownFile(id, "prd", 2)?.content).toBe(revised);
      expect(fresh.documentMarkdownFile(id, "prd", 3)?.content).toBe("## 加入角色交接");
      expect(fresh.documentMarkdownFile(id, "prd")?.fileName).toBe("项目方案-v4.md");
      expect(fresh.documentMarkdownFile(id, "prd", 5)).toBeUndefined();
      writeFileSync(originalFile, "modified");
      expect(() => fresh.documentMarkdownFile(id, "prd", 1)).toThrow(/校验失败/);
    } finally { generated.mockRestore(); }
  });

  it("keeps the first generation retryable if the Markdown file cannot be staged", async () => {
    const { service, path, id } = fixture();
    const folder = path + ".objects/markdown";
    writeFileSync(folder, "simulated filesystem error");
    const mocked = vi.spyOn(generationProvider, "generateProjectDeliverables")
      .mockResolvedValue([{ id: "prd", title: "试跑", version: 1, lines: ["# 方案"] }]);
    try {
      await expect(service.generateAsync(id)).rejects.toThrow();
      expect(service.planningProgress(id)?.status).toBe("failed");
      expect(service.getDeliverables(id)).toBeUndefined();
      expect(new StateStore(path).read().deliverables[id]).toBeUndefined();
      rmSync(folder);
      await service.generateAsync(id);
      expect(mocked).toHaveBeenCalledTimes(2);
      expect(service.documentMarkdownFile(id, "prd")).toMatchObject({ content: "# 方案", fileName: "项目方案-v1.md" });
    } finally { mocked.mockRestore(); }
  });

  it("keeps an older proposal downloadable after it is expanded into a detailed PRD", async () => {
    const { service, path, id } = fixture();
    const source = "【建议方案】先用两个样本验证方案";
    const generation = vi.spyOn(generationProvider, "generateProjectDeliverables")
      .mockResolvedValueOnce([{ id: "prd", title: "项目方案", lines: [source] }])
      .mockResolvedValueOnce([
        { id: "prd", title: "需求说明", lines: ["【目标与边界】详细说明"] },
        { id: "technical", title: "技术方案", lines: ["# 流程\n\n| 动作 | 产物 |\n| --- | --- |\n| 读取 | 草稿 |"] },
        { id: "plan", title: "开发计划", lines: ["# 试跑", "", "1. 读取文件", "   - 保留缩进"] }
      ]);
    try {
      await service.generateAsync(id);
      delete service.getDeliverables(id)![0].markdownFile; // simulate a pre-file version
      await service.revise(id, "展开设计", true);
      const fresh = new ProjectService(new StateStore(path));
      expect(fresh.documentMarkdownFile(id, "prd")).toMatchObject({ kind: "prd", fileName: "需求说明-v2.md" });
      expect(fresh.proposalMarkdownFile(id)).toBeUndefined();
      expect(fresh.proposalMarkdownFile(id, 1)?.fileName).toBe("项目方案-v1.md");
      expect(fresh.documentMarkdownFile(id, "prd", 1)?.content).toBe("### 建议方案\n\n先用两个样本验证方案");
      for (const item of fresh.getDeliverables(id)!) {
        const file = fresh.documentMarkdownFile(id, item.id)!;
        expect(item.markdownFile).toMatchObject({ kind: item.id, fileName: item.title + "-v" + item.version + ".md" });
        expect(readFileSync(join(path + ".objects/markdown", file.sha256 + ".md"), "utf8")).toBe(file.content);
        expect(fresh.exportProject(id, "markdown")!.content).toContain(file.content);
      }
      const html = fresh.exportProject(id, "html")!.content;
      expect(html).toContain("<table>");
      expect(html).toContain("<ol>");
      const edited = fresh.updateDeliverable(id, "plan", { title: "实施安排", lines: ["# 试跑", "", "    保留空行和缩进", ""] })!;
      expect(edited.markdownFile?.fileName).toBe("开发计划-v2.md");
      expect(fresh.documentMarkdownFile(id, "plan", 2)?.content).toBe("# 试跑\n\n    保留空行和缩进\n");
      expect(fresh.documentMarkdownFile(id, "plan", 1)?.content).toContain("   - 保留缩进");
      const restored = fresh.restoreDeliverableVersion(id, "prd", 1)!.deliverable;
      expect(restored.markdownFile).toMatchObject({ kind: "proposal", fileName: "项目方案-v3.md" });
      expect(fresh.documentMarkdownFile(id, "prd", 3)?.content).toBe(fresh.documentMarkdownFile(id, "prd", 1)?.content);
      expect(fresh.documentMarkdownFile(id, "prd", 2)?.fileName).toBe("需求说明-v2.md");
    } finally { generation.mockRestore(); }
  });

  it("keeps the committed version and history when an edit or revision fails to save its file", async () => {
    const { service, path, id } = fixture();
    const body = "# 候选修订";
    const generation = vi.spyOn(generationProvider, "generateProjectDeliverables")
      .mockResolvedValueOnce([{ id: "prd", title: "方案", lines: ["# 已保存"] }])
      .mockResolvedValueOnce([{ id: "prd", title: "方案", lines: [body] }]);
    try {
      await service.generateAsync(id);
      const invalid = join(path + ".objects/markdown", createHash("sha256").update(body).digest("hex") + ".md");
      writeFileSync(invalid, "damaged");
      expect(() => service.updateDeliverable(id, "prd", { title: "方案", lines: [body] })).toThrow();
      await expect(service.revise(id, "修订", false, { deliverableId: "prd", version: 1 })).rejects.toThrow();
      expect(service.deliverableVersions(id, "prd")).toHaveLength(1);
      expect(service.revisions(id)).toEqual([]);
      expect(service.documentMarkdownFile(id, "prd")).toMatchObject({ content: "# 已保存", version: 1 });
      rmSync(invalid);
      expect(service.updateDeliverable(id, "prd", { title: "方案", lines: [body] })?.version).toBe(2);
    } finally { generation.mockRestore(); }
  });

  it("summarizes deliverable progress in listSummaries without mutating list()", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-list-summaries-"));
    directories.push(directory);
    const state = emptyState();
    const base = fixtureProject();
    const emptyProj = { ...base, id: "project_empty", name: "空项目" };
    const proposalProj = {
      ...base,
      id: "project_proposal",
      name: "方案项目",
      analysis: { ...base.analysis, deliveryProfile: { capabilities: ["ui" as const], outOfScope: [], outcome: "plan" as const, planningDepth: "proposal" as const } },
    };
    state.projects = [emptyProj, proposalProj];
    state.deliverables.project_proposal = [
      { id: "prd", title: "项目方案", version: 3, status: "review", lines: ["### 目标", "验证方案"] }
    ];
    const store = new StateStore(join(directory, "state.json"));
    store.write(state);
    const service = new ProjectService(store);
    expect(service.list().every((item) => item.progressSummary === undefined)).toBe(true);
    const summaries = service.listSummaries();
    expect(summaries.find((item) => item.id === "project_empty")?.progressSummary).toBeUndefined();
    expect(summaries.find((item) => item.id === "project_proposal")?.progressSummary).toBe("项目方案 v3 · 待审阅");
  });
});
