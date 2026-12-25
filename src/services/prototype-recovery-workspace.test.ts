// @vitest-environment node
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "../server/index";
import { emptyState, StateStore } from "../server/stateStore";
import type { Project, PrototypeBrief } from "../domain/project/types";
import { buildPrototypeBriefSnapshot } from "../domain/project/prototypeBrief";
import { freezeAcceptancePlan } from "../domain/project/acceptance-plan";
import { ProjectService } from "./projectService";

const directories: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
  vi.unstubAllEnvs();
  directories.splice(0).forEach(path => rmSync(path, { recursive: true, force: true }));
});

function setup() {
  const directory = mkdtempSync(join(tmpdir(), "specpilot-recovery-boundary-"));
  directories.push(directory);
  const runs = join(directory, "runs");
  vi.stubEnv("SPECPILOT_PROTOTYPE_RUN_DIR", runs);
  const id = `recovery_target_${directory.split("-").at(-1)}`;
  const project: Project = {
    id, name: "Current project", type: "tool", summary: "Current project", scope: ["Start task"], missing: [], materials: [], createdAt: "2026-11-02T00:00:00.000Z",
    analysis: { projectKind: "web-app", projectType: "tool", summary: "Current project", coreLoop: ["Start task"], users: ["User"], scope: ["Start task"], missing: [], questions: [], confidence: 1, source: { providerId: "test", providerName: "Test", createdAt: "2026-11-02T00:00:00.000Z" } }
  };
  const state = emptyState(); state.projects = [project];
  const store = new StateStore(join(directory, "state.json")); store.write(state);
  const service = new ProjectService(store);
  return { directory, runs, id, root: join(runs, id), service, store };
}

function candidate(workspace: string, label = "Current content") {
  mkdirSync(join(workspace, "artifact"), { recursive: true });
  writeFileSync(join(workspace, "artifact/index.html"), `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--ink:#123}body{margin:0;color:var(--ink)}main{padding:24px}button{padding:12px}@media(max-width:600px){main{padding:12px}}</style></head><body><main><h1>${label}</h1><button id="start">Start</button><p id="result">Waiting</p>${"<p>Start the task and inspect its result in this workspace.</p>".repeat(60)}</main><script>document.querySelector('#start').onclick=()=>{document.querySelector('#result').textContent='Started'}</script></body></html>`);
  writeFileSync(join(workspace, "artifact/specpilot-interactions.json"), JSON.stringify({ contractVersion: 1, entryPath: "index.html", interactions: [{ id: "start", label: "Start", description: "Start the task", steps: [{ action: "click", selector: "#start" }], expected: { selector: "#result", text: "Started" } }] }));
  return workspace;
}

function frozenBrief(fixture: ReturnType<typeof setup>) {
  const planned: PrototypeBrief = {
    version: 1, productType: "Task tool", audience: ["User"], goal: "Start task and inspect result",
    pageMap: [{ id: "main", title: "Task workspace", purpose: "Start task", route: "index.html" }],
    states: [{ id: "initial", label: "Ready", description: "Waiting for input", required: false }],
    visualDirection: { principles: ["Task first"], palette: ["Neutral"], typography: ["Readable"], layout: ["Workspace"], components: ["Button", "Result"] },
    acceptanceCriteria: ["Task result is visible"]
  };
  return buildPrototypeBriefSnapshot(fixture.service.get(fixture.id)!, planned, undefined, "2026-11-02T00:00:00.000Z");
}

function mappedCandidate(workspace: string) {
  candidate(workspace);
  const path = join(workspace, "artifact/specpilot-interactions.json");
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  Object.assign(manifest.interactions[0], { requirementIds: ["requirement-1"], moduleIds: ["module-main"], fileDependencies: ["index.html"] });
  writeFileSync(path, JSON.stringify(manifest));
  return workspace;
}

describe("prototype generation recovery workspace ownership", () => {
  function taskRecovery(fixture: ReturnType<typeof setup>) {
    const workspace = mappedCandidate(join(fixture.root, "run"));
    const brief = frozenBrief(fixture);
    const line = "T01 实现任务启动与结果展示，并用自动测试验证结果";
    const plan = freezeAcceptancePlan(fixture.service.get(fixture.id)!, {
      prototypeRequirements: brief.interactionRequirements,
      journeyRequirementIds: [],
      assignments: ["scope-1", "core-1-1"].map(sourceId => ({ sourceId, prototypeRequirementIds: ["requirement-1"], implementation: [{ taskId: "T01", evidenceKinds: ["test", "browser", "build"] }] }))
    }, [line]);
    writeFileSync(join(workspace, "prototype-brief.json"), JSON.stringify({ ...brief, acceptancePlan: plan }));
    writeFileSync(join(workspace, "PROJECT.md"), `## Implementation context\n### Agent 任务包\n- ${line}\n`);
    return { workspace, plan, line };
  }

  it("preserves frozen task ownership and evidence on recovery through task approval", () => {
    const fixture = setup(); const { workspace, plan, line } = taskRecovery(fixture);
    fixture.service.recoverPrototypeGeneration(fixture.id, workspace);
    const task = fixture.service.getDeliverables(fixture.id)!.find(item => item.id === "task")!;
    expect(task).toMatchObject({ status: "draft", lines: [line], acceptancePlan: plan, acceptanceEvidenceMatrix: [{ criterion: line, evidenceKinds: expect.arrayContaining(["test", "browser", "build"]) }] });
    expect(fixture.service.approveDeliverable(fixture.id, "task", task.version)?.status).toBe("approved");
    const prototype = fixture.service.getDeliverables(fixture.id)!.find(item => item.id === "prototype")!;
    expect(prototype.status).toBe("review");
    expect(prototype.prototypeValidation).toBeUndefined();
    expect(prototype.artifact?.visualReviewPending).toBeDefined();
  });

  it.each(["task-body", "source-requirement"])("rejects changed %s before recovery writes documents or history", kind => {
    const fixture = setup(); const { workspace } = taskRecovery(fixture);
    if (kind === "task-body") writeFileSync(join(workspace, "PROJECT.md"), "## Implementation context\n### Agent 任务包\n- T01 Changed task with different obligations\n");
    else {
      const state = fixture.store.read(); state.projects[0].scope[0] = "Changed requirement"; fixture.store.write(state);
    }
    const service = new ProjectService(fixture.store);
    const before = fixture.store.read();
    expect(() => service.recoverPrototypeGeneration(fixture.id, workspace)).toThrow(expect.objectContaining({ code: "PROTOTYPE_RECOVERY_ACCEPTANCE_INVALID" }));
    expect(fixture.store.read()).toEqual(before);
    expect(service.getDeliverables(fixture.id)).toBeUndefined();
  });

  it("keeps legacy recovered tasks without inventing frozen ownership", () => {
    const fixture = setup(); const workspace = candidate(join(fixture.root, "run"));
    writeFileSync(join(workspace, "PROJECT.md"), "## Implementation context\n### Agent 任务包\n- T01 Start task and verify result\n");
    fixture.service.recoverPrototypeGeneration(fixture.id, workspace);
    expect(fixture.service.getDeliverables(fixture.id)!.find(item => item.id === "task")?.acceptancePlan).toBeUndefined();
  });

  it("restores the frozen root Brief when the editable artifact copy is missing", () => {
    const fixture = setup(); const workspace = mappedCandidate(join(fixture.root, "run"));
    const brief = frozenBrief(fixture);
    const text = JSON.stringify(brief); writeFileSync(join(workspace, "prototype-brief.json"), text);
    const recovered = fixture.service.recoverPrototypeGeneration(fixture.id, workspace);
    expect(recovered?.artifact?.brief).toEqual(brief);
    expect(recovered).toMatchObject({ status: "review", artifact: { visualReviewPending: expect.anything() } });
    expect(recovered?.prototypeValidation).toBeUndefined();
    expect(readFileSync(join(workspace, "prototype-brief.json"), "utf8")).toBe(text);
  });

  it.each(["reduced-v2", "downgraded-v1"])("rejects missing frozen requirements despite an editable %s Brief", source => {
    const fixture = setup(); const workspace = mappedCandidate(join(fixture.root, "run"));
    const editable = frozenBrief(fixture);
    const frozen = { ...editable, interactionRequirements: [...editable.interactionRequirements, { id: "required-result", label: "Inspect the saved result" }] };
    writeFileSync(join(workspace, "prototype-brief.json"), JSON.stringify(frozen));
    const editableText = JSON.stringify(source === "downgraded-v1" ? { ...editable, version: 1 } : editable); writeFileSync(join(workspace, "artifact/specpilot-brief.json"), editableText);
    const before = fixture.store.read();
    expect(() => fixture.service.recoverPrototypeGeneration(fixture.id, workspace)).toThrow(expect.objectContaining({ code: "PROTOTYPE_RECOVERY_QUALITY_FAILED", message: expect.stringContaining("required-result") }));
    expect(fixture.store.read()).toEqual(before);
    expect(readFileSync(join(workspace, "artifact/specpilot-brief.json"), "utf8")).toBe(editableText);
  });

  it("uses the current frozen Brief ahead of editable legacy recovery metadata", () => {
    const fixture = setup(); const workspace = mappedCandidate(join(fixture.root, "run"));
    fixture.service.recoverPrototypeGeneration(fixture.id, workspace);
    const editable = frozenBrief(fixture);
    const state = fixture.store.read();
    state.deliverables[fixture.id][0].artifact!.brief = { ...editable, interactionRequirements: [...editable.interactionRequirements, { id: "required-result", label: "Inspect the saved result" }] };
    fixture.store.write(state);
    writeFileSync(join(workspace, "artifact/specpilot-brief.json"), JSON.stringify(editable));
    const service = new ProjectService(fixture.store);
    expect(() => service.recoverPrototypeGeneration(fixture.id, workspace)).toThrow(expect.objectContaining({ code: "PROTOTYPE_RECOVERY_QUALITY_FAILED", message: expect.stringContaining("required-result") }));
    expect(fixture.store.read()).toEqual(state);
  });

  it.each(["{broken", JSON.stringify({ version: 2, snapshotId: "damaged-brief" })])("rejects a corrupt frozen Brief without falling back to the editable copy (%s)", text => {
    const fixture = setup(); const workspace = mappedCandidate(join(fixture.root, "run"));
    writeFileSync(join(workspace, "artifact/specpilot-brief.json"), JSON.stringify(frozenBrief(fixture)));
    writeFileSync(join(workspace, "prototype-brief.json"), text);
    const before = fixture.store.read();
    expect(() => fixture.service.recoverPrototypeGeneration(fixture.id, workspace)).toThrow(expect.objectContaining({ code: "PROTOTYPE_RECOVERY_BRIEF_INVALID" }));
    expect(fixture.store.read()).toEqual(before);
    expect(readFileSync(join(workspace, "prototype-brief.json"), "utf8")).toBe(text);
  });

  it("still recovers a legacy candidate with only its original artifact Brief", () => {
    const fixture = setup(); const workspace = mappedCandidate(join(fixture.root, "run"));
    const brief = frozenBrief(fixture); writeFileSync(join(workspace, "artifact/specpilot-brief.json"), JSON.stringify(brief));
    expect(fixture.service.recoverPrototypeGeneration(fixture.id, workspace)?.artifact?.brief).toEqual(brief);
  });

  it("uses the selected run's frozen Brief ahead of the previous version", () => {
    const fixture = setup(); const workspace = mappedCandidate(join(fixture.root, "run"));
    fixture.service.recoverPrototypeGeneration(fixture.id, workspace);
    const brief = frozenBrief(fixture);
    const state = fixture.store.read();
    const previousBrief = { ...brief, goal: "Previous version", snapshotId: "previous-snapshot" };
    state.deliverables[fixture.id][0].artifact!.brief = previousBrief; fixture.store.write(state);
    writeFileSync(join(workspace, "prototype-brief.json"), JSON.stringify(brief));
    const service = new ProjectService(fixture.store);
    expect(service.recoverPrototypeGeneration(fixture.id, workspace)).toMatchObject({ version: 2, status: "review", artifact: { brief, visualReviewPending: expect.anything() } });
    expect(fixture.store.read().deliverableHistory[fixture.id].prototype?.[0].artifact?.brief).toEqual(previousBrief);
  });

  it("returns an actionable HTTP conflict for a damaged frozen Brief", async () => {
    const fixture = setup(); const workspace = mappedCandidate(join(fixture.root, "run"));
    writeFileSync(join(workspace, "prototype-brief.json"), "{broken");
    writeFileSync(join(workspace, "artifact/specpilot-brief.json"), JSON.stringify(frozenBrief(fixture)));
    const before = fixture.store.read();
    const server = createServer(fixture.service).listen(0, "127.0.0.1"); servers.push(server);
    await new Promise<void>(resolve => server.once("listening", resolve));
    const port = (server.address() as { port: number }).port;
    const response = await fetch(`http://127.0.0.1:${port}/api/projects/${fixture.id}/prototype/generate/jobs/expired-job/recover`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ workspace }) });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "PROTOTYPE_RECOVERY_BRIEF_INVALID", message: expect.stringContaining("prototype-brief.json") });
    expect(fixture.store.read()).toEqual(before);
  });

  it.each(["explicit", "automatic", "legacy"])("recovers a real candidate owned by the project (%s)", source => {
    const fixture = setup();
    const root = source === "legacy" ? join(process.cwd(), ".specpilot/prototype-runs", fixture.id) : fixture.root;
    if (source === "legacy") directories.push(root);
    const workspace = candidate(join(root, "run"));
    const before = readFileSync(join(workspace, "artifact/index.html"), "utf8");
    const recovered = fixture.service.recoverPrototypeGeneration(fixture.id, source === "explicit" ? workspace : undefined);
    expect(recovered).toMatchObject({ status: "review", artifact: { visualReviewPending: expect.anything() } });
    expect(readFileSync(join(workspace, "artifact/index.html"), "utf8")).toBe(before);
  });

  it.each(["other-project", "prefix-collision", "parent-traversal"])("rejects another project's candidate before changing state (%s)", source => {
    const fixture = setup();
    const other = source === "prefix-collision" ? fixture.id + "-other" : "other_project";
    const workspace = candidate(join(fixture.runs, other, "run"), "Foreign content");
    const requested = source === "parent-traversal" ? join(fixture.root, "..", other, "run") : workspace;
    const before = fixture.store.read();
    expect(() => fixture.service.recoverPrototypeGeneration(fixture.id, requested)).toThrow(expect.objectContaining({ code: "PROTOTYPE_RECOVERY_WORKSPACE_INVALID" }));
    expect(fixture.store.read()).toEqual(before);
    expect(fixture.service.getDeliverables(fixture.id)).toBeUndefined();
  });

  it("returns an actionable HTTP conflict for a foreign directory, including after a job handle is gone", async () => {
    const fixture = setup();
    const workspace = candidate(join(fixture.runs, "other_project", "run"));
    const server = createServer(fixture.service).listen(0, "127.0.0.1"); servers.push(server);
    await new Promise<void>(resolve => server.once("listening", resolve));
    const port = (server.address() as { port: number }).port;
    const response = await fetch(`http://127.0.0.1:${port}/api/projects/${fixture.id}/prototype/generate/jobs/expired-job/recover`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ workspace }) });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "PROTOTYPE_RECOVERY_WORKSPACE_INVALID" });
    expect(fixture.service.getDeliverables(fixture.id)).toBeUndefined();
  });

  it("rejects a run directory linked to another project", () => {
    const fixture = setup();
    const foreign = candidate(join(fixture.runs, "other_project", "run"));
    mkdirSync(fixture.root, { recursive: true });
    const alias = join(fixture.root, "alias"); symlinkSync(foreign, alias, "dir");
    expect(() => fixture.service.recoverPrototypeGeneration(fixture.id, alias)).toThrow(expect.objectContaining({ code: "PROTOTYPE_RECOVERY_WORKSPACE_INVALID" }));
  });

  it("rejects a project root linked to another project", () => {
    const fixture = setup();
    candidate(join(fixture.runs, "other_project", "run"));
    symlinkSync(join(fixture.runs, "other_project"), fixture.root, "dir");
    expect(() => fixture.service.recoverPrototypeGeneration(fixture.id, join(fixture.root, "run"))).toThrow(expect.objectContaining({ code: "PROTOTYPE_RECOVERY_WORKSPACE_INVALID" }));
    expect(() => fixture.service.recoverPrototypeGeneration(fixture.id)).toThrow(expect.objectContaining({ code: "PROTOTYPE_RECOVERY_NOT_READY" }));
  });

  it.each(["PROJECT.md", "generation-context.json", "prototype-brief.json"])("rejects external recovery metadata through %s", name => {
    const fixture = setup(); const workspace = candidate(join(fixture.root, "run"));
    const external = join(fixture.directory, "external");
    writeFileSync(external, name === "PROJECT.md" ? "## Implementation context\n### 需求文档\n- Foreign content" : JSON.stringify({ selectedAt: "2026-11-02T00:00:00.000Z", assetPacks: [] }));
    symlinkSync(external, join(workspace, name), "file");
    expect(() => fixture.service.recoverPrototypeGeneration(fixture.id, workspace)).toThrow(expect.objectContaining({ code: "PROTOTYPE_RECOVERY_WORKSPACE_INVALID" }));
    expect(fixture.service.getDeliverables(fixture.id)).toBeUndefined();
  });

  it("ignores a newer linked foreign run during automatic recovery", () => {
    const fixture = setup(); const own = candidate(join(fixture.root, "older"));
    const foreign = candidate(join(fixture.runs, "other_project", "newer"), "Foreign content");
    utimesSync(own, new Date(0), new Date(0));
    symlinkSync(foreign, join(fixture.root, "newer-link"), "dir");
    const recovered = fixture.service.recoverPrototypeGeneration(fixture.id);
    expect(recovered?.artifact?.files.find(file => file.path === "index.html")?.content).toContain("Current content");
  });

  it("supports a configured parent directory alias while preserving the project boundary", () => {
    const fixture = setup();
    mkdirSync(fixture.runs, { recursive: true });
    const alias = join(fixture.directory, "configured-runs"); symlinkSync(fixture.runs, alias, "dir");
    vi.stubEnv("SPECPILOT_PROTOTYPE_RUN_DIR", alias);
    const workspace = candidate(join(alias, fixture.id, "run"));
    expect(fixture.service.recoverPrototypeGeneration(fixture.id, workspace)?.status).toBe("review");
  });

  it("keeps the quality gate on a valid project-owned directory", () => {
    const fixture = setup(); const workspace = candidate(join(fixture.root, "run"));
    writeFileSync(join(workspace, "artifact/index.html"), '<html><body><button id="start">Start</button><p id="result">Waiting</p></body></html>');
    expect(() => fixture.service.recoverPrototypeGeneration(fixture.id, workspace)).toThrow(expect.objectContaining({ code: "PROTOTYPE_RECOVERY_QUALITY_FAILED" }));
    expect(fixture.service.getDeliverables(fixture.id)).toBeUndefined();
  });
});
