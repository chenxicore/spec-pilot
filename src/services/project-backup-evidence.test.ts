// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentState, AgentTaskStatus, ImprovementRun, Project } from "../domain/project/types";
import { emptyState, StateStore } from "../server/stateStore";
import { ProjectService } from "./projectService";
import { parseProjectBackup, parseWorkspaceResourceBundle, remapBackupAgent } from "./projectServiceHelpers";

const time = "2026-11-01T00:00:00.000Z";
const temporaryDirectories: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  temporaryDirectories.splice(0).forEach(directory => rmSync(directory, { recursive: true, force: true }));
});

function historicalAgent(status: AgentTaskStatus = "done"): AgentState {
  const validation = { kind: "test" as const, status: "passed" as const, command: "node --test", output: ["[AC-01] passed"], acceptanceCriterionIds: ["AC-01"] };
  const change = { path: "engine.js", type: "added" as const, binary: false, diff: "+export function run() {}", review: "accepted" as const };
  return {
    projectId: "original", timeline: [], logs: ["historical log"], tests: { passed: 1, failed: 0, skipped: 0, coverage: 100 },
    validations: [validation], changes: [change], rollback: { version: "old", checkedAt: time, canRollback: true },
    tasks: [{ id: "task-one", title: "引擎计算", agent: "Test", status, progress: 100, detail: "historical execution", requirementIds: ["requirement_1"],
      acceptanceCriteria: ["引擎计算"], verificationStatus: "passed", validations: [validation], changes: [change],
      workspacePath: "/old/workspace", checkpointId: "old-checkpoint", resumeFrom: "test", deadlineAt: time,
      allowedPaths: ["/old/workspace"], process: { pid: 123, runToken: "old-run", command: "node old.js", cwd: "/old/workspace", startedAt: time, status: "running", recordPath: "/old/record" }
    }],
    runtime: { status: "running", workspacePath: "/old/workspace", pid: 456, port: 12345, url: "http://127.0.0.1:12345", logs: ["historical runtime"],
      checks: { status: "passed", startedAt: time, finishedAt: time, results: [] },
      repair: { status: "running", attempt: 1, maxAttempts: 3, message: "repairing" }
    }
  };
}

function importedAgent(status?: AgentTaskStatus) { return remapBackupAgent(historicalAgent(status), "imported", new Map(), "/new/workspace"); }

describe("project backup implementation evidence boundary", () => {
  it.each(["project", "workspace"] as const)("rejects malformed %s file encoding before any import mutation", kind => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-corrupt-backup-")); temporaryDirectories.push(directory);
    vi.stubEnv("SPECPILOT_PROJECT_WORKSPACE_DIR", join(directory, "workspaces"));
    vi.stubEnv("SPECPILOT_MATERIAL_DIR", join(directory, "materials"));
    const store = new StateStore(join(directory, "state.json")); store.write(emptyState());
    const service = new ProjectService(store);
    const persist = vi.spyOn(store, "write");
    const base = kind === "project"
      ? { format: "specpilot-project-backup", project: { id: "source", name: "来源项目", materials: [] }, deliverables: [], agentCheckpoints: [], revisions: [], deliverableHistory: {}, deliverableComments: {}, materialHistory: {} }
      : { format: "specpilot-workspace-resources", workspaceMaterials: [], workspaceMaterialHistory: {}, designSystems: [], projectTemplates: [] };
    for (const contentBase64 of ["***", "YQ=", "YQ==junk", "YQ", "YR==", "YQ==\n"]) {
      const input = { ...base, version: 1, files: { "source/data.bin": { name: "data.bin", mimeType: "application/octet-stream", contentBase64 } } };
      expect(() => kind === "project" ? service.importProjectBackup(input) : service.importWorkspaceResources(input)).toThrow("编码损坏：data.bin");
    }
    expect(persist).not.toHaveBeenCalled();
    expect(service.list()).toEqual([]);
    expect(service.workspaceMaterials()).toEqual([]);
    expect(existsSync(join(directory, "materials"))).toBe(false);
    expect(existsSync(join(directory, "workspaces"))).toBe(false);
  });

  it.each(["project", "workspace"] as const)("rejects oversized %s imports before decoding or writing", kind => {
    const base64 = "A".repeat(Math.ceil((64 * 1024 * 1024 * 4) / 3) + 8);
    const base = kind === "project"
      ? { format: "specpilot-project-backup", project: { id: "source", name: "来源项目", materials: [] }, deliverables: [], agentCheckpoints: [], revisions: [], deliverableHistory: {}, deliverableComments: {}, materialHistory: {} }
      : { format: "specpilot-workspace-resources", workspaceMaterials: [], workspaceMaterialHistory: {}, designSystems: [], projectTemplates: [] };
    expect(() => kind === "project"
      ? parseProjectBackup({ ...base, version: 1, files: { "source/large.bin": { name: "large.bin", mimeType: "application/octet-stream", contentBase64: base64 } } })
      : parseWorkspaceResourceBundle({ ...base, version: 1, files: { "source/large.bin": { name: "large.bin", mimeType: "application/octet-stream", contentBase64: base64 } } }))
      .toThrow("64MB");
  });

  it("preserves canonical binary and empty-file encodings in both backup formats", () => {
    const files = { binary: { name: "data.bin", mimeType: "application/octet-stream", contentBase64: Buffer.from([0, 255, 128, 13, 10]).toString("base64") }, empty: { name: "empty", mimeType: "text/plain", contentBase64: "" } };
    const common = { version: 1, files };
    const project = parseProjectBackup({ ...common, format: "specpilot-project-backup", project: { id: "source", name: "来源项目", materials: [] }, deliverables: [], agentCheckpoints: [], revisions: [], deliverableHistory: {}, deliverableComments: {}, materialHistory: {} });
    const workspace = parseWorkspaceResourceBundle({ ...common, format: "specpilot-workspace-resources", workspaceMaterials: [], workspaceMaterialHistory: {}, designSystems: [], projectTemplates: [] });
    expect(project.files).toEqual(files);
    expect(workspace.files).toEqual(files);
  });

  it("retains historical completed output without certifying the new workspace", () => {
    const source = historicalAgent(); const before = structuredClone(source);
    const result = remapBackupAgent(source, "imported", new Map(), "/new/workspace");
    expect(source).toEqual(before);
    expect(result.tasks[0].status).toBe("done");
    expect(result.tasks[0].verificationStatus).toBe("gaps");
    expect(result.tasks[0].stale?.reason).toContain("备份");
    expect(result.tasks[0].validations?.[0]).toMatchObject({ status: "passed", output: ["[AC-01] passed"], stale: expect.any(Object) });
    expect(result.tasks[0].changes?.[0].stale).toBeDefined();
    expect(result.validations[0].stale).toBeDefined();
    expect(result.changes[0].stale).toBeDefined();
    expect(result.tests.passed).toBe(0);
  });

  it.each(["queued", "running", "awaiting-review"] as const)("detaches %s work rather than scheduling or approving imported work", status => {
    const result = importedAgent(status); const task = result.tasks[0];
    expect(task.status).toBe("interrupted");
    expect(task.stale).toBeDefined();
    for (const field of ["checkpointId", "process", "resumeFrom", "deadlineAt", "allowedPaths"] as const) expect(task[field]).toBeUndefined();
    expect(result.rollback.canRollback).toBe(false);
  });

  it("detaches the runtime address and invalidates its checks and running repair", () => {
    const runtime = importedAgent().runtime!;
    expect(runtime).toMatchObject({ status: "stopped", workspacePath: "/new/workspace", staleChecks: expect.any(Object), logs: ["historical runtime"] });
    expect(runtime.pid).toBeUndefined(); expect(runtime.url).toBeUndefined(); expect(runtime.port).toBeUndefined();
    expect(runtime.checks?.status).toBe("passed");
    expect(runtime.repair?.status).toBe("stopped");
  });

  it("round-trips documents and checkpoints while withholding empty-workspace verification", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-import-evidence-")); temporaryDirectories.push(directory);
    vi.stubEnv("SPECPILOT_PROJECT_WORKSPACE_DIR", join(directory, "workspaces"));
    vi.stubEnv("SPECPILOT_MATERIAL_DIR", join(directory, "materials"));
    const state = emptyState();
    const project: Project = { id: "original", name: "引擎", type: "Library", summary: "引擎计算", scope: ["引擎计算"], missing: [], materials: [], createdAt: time,
      analysis: { projectKind: "other", projectType: "Library", summary: "引擎计算", coreLoop: ["引擎计算"], users: ["调用者"], scope: ["引擎计算"], missing: [], questions: [], confidence: 1,
        deliveryProfile: { capabilities: ["library"], outOfScope: ["ui"], outcome: "delivery" }, source: { providerId: "test", providerName: "Test", createdAt: time } }
    };
    state.projects = [project]; state.agents.original = historicalAgent(); state.agentCheckpoints.original = [historicalAgent()];
    state.deliverables.original = [{ id: "prd", title: "需求", lines: ["保留全部需求"], version: 1 },
      { id: "task", title: "任务包", lines: ["引擎计算"], version: 1, status: "approved", linkedTaskIds: ["task-one"], executionStatus: "completed" }];
    const run: ImprovementRun = { id: "run-one", projectId: "original", baseVersion: 1, trigger: "quality", findingIds: [], allowedFiles: ["index.html"], acceptanceChecks: [], maxAttempts: 1, timeoutMs: 1000, status: "running", evidence: { before: ["original evidence"] }, startedAt: time, updatedAt: time, jobId: "old-job" };
    state.improvementRuns.original = [run];
    const store = new StateStore(join(directory, "state.json")); store.write(state); const service = new ProjectService(store);
    expect(service.projectTraceability("original")?.summary.verifiedRequirementCount).toBe(1);
    const backup = service.backupProject("original")!;
    // A bundle can be exported while its source Bridge is still working.
    backup.improvementRuns = [structuredClone(run)];
    const originalBackup = structuredClone(backup);
    const imported = service.importProjectBackup(backup);
    expect(service.workspaceArchiveFiles(imported.id)?.files).toEqual([]);
    expect(service.getDeliverables(imported.id)?.[0]).toEqual(backup.deliverables[0]);
    expect(service.getDeliverables(imported.id)?.[1]).toMatchObject({ status: "approved", lines: ["引擎计算"], executionStatus: "idle", linkedTaskIds: [] });
    expect(imported.truth?.currentState.phase).toBe("stale");
    expect(service.agentStatus(imported.id)?.tasks[0].stale).toBeDefined();
    expect(service.projectTraceability(imported.id)?.summary.verifiedRequirementCount).toBe(0);
    const saved = new StateStore(join(directory, "state.json")).read();
    expect(saved.agentCheckpoints[imported.id][0].tasks[0].stale).toBeDefined();
    expect(saved.improvementRuns[imported.id][0]).toMatchObject({ status: "interrupted", error: { code: "BACKUP_IMPORTED" } });
    expect(saved.improvementRuns[imported.id][0].jobId).toBeUndefined();
    service.rollbackAgentState(imported.id);
    expect(service.agentStatus(imported.id)?.tasks[0].stale).toBeDefined();
    expect(service.projectTraceability(imported.id)?.summary.verifiedRequirementCount).toBe(0);
    expect(backup).toEqual(originalBackup);
    expect(service.agentStatus("original")?.tasks[0].stale).toBeUndefined();
  });

  it("rolls back imported resource files when state persistence fails", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-resource-import-rollback-")); temporaryDirectories.push(directory);
    vi.stubEnv("SPECPILOT_MATERIAL_DIR", join(directory, "materials"));
    const store = new StateStore(join(directory, "state.json")); store.write(emptyState());
    const service = new ProjectService(store);
    const bundle = {
      format: "specpilot-workspace-resources" as const,
      version: 1 as const,
      exportedAt: time,
      workspaceMaterials: [{ id: "workspace_source", type: "asset" as const, purpose: "asset" as const, sourceKind: "asset" as const, label: "logo.svg", name: "logo.svg", mimeType: "image/svg+xml", storageKey: "_workspace/logo.svg", version: 1, createdAt: time }],
      workspaceMaterialHistory: {},
      designSystems: [],
      projectTemplates: [],
      prototypeStarters: [],
      companyTemplates: [],
      files: { "_workspace/logo.svg": { name: "logo.svg", mimeType: "image/svg+xml", contentBase64: Buffer.from("<svg />").toString("base64") } }
    };
    vi.spyOn(store, "write").mockImplementationOnce(() => { throw new Error("磁盘空间不足"); });

    expect(() => service.importWorkspaceResources(bundle)).toThrow("磁盘空间不足");
    expect(service.workspaceMaterials()).toEqual([]);
    expect(!existsSync(join(directory, "materials")) || readdirSync(join(directory, "materials"), { recursive: true }).every((entry) => !String(entry).endsWith("logo.svg"))).toBe(true);
  });

  it("rolls back imported project files and workspace when state persistence fails", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-project-import-rollback-")); temporaryDirectories.push(directory);
    vi.stubEnv("SPECPILOT_MATERIAL_DIR", join(directory, "materials"));
    vi.stubEnv("SPECPILOT_PROJECT_WORKSPACE_DIR", join(directory, "workspaces"));
    const project: Project = { id: "source_project", name: "来源项目", type: "Library", summary: "可恢复项目", scope: ["核心能力"], missing: [], materials: [{ id: "project_material", type: "document", purpose: "constraint", sourceKind: "document", label: "spec.md", name: "spec.md", mimeType: "text/markdown", storageKey: "source_project/spec.md", version: 1, createdAt: time }], createdAt: time,
      analysis: { projectKind: "other", projectType: "Library", summary: "可恢复项目", coreLoop: ["核心能力"], users: ["调用者"], scope: ["核心能力"], missing: [], questions: [], confidence: 1, deliveryProfile: { capabilities: ["library"], outOfScope: ["ui"], outcome: "delivery" }, source: { providerId: "test", providerName: "Test", createdAt: time } } };
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [project]; store.write(state);
    const sourceFile = join(directory, "materials", "source_project", "spec.md");
    mkdirSync(join(directory, "materials", "source_project"), { recursive: true });
    writeFileSync(sourceFile, "# source\n", "utf8");
    const service = new ProjectService(store);
    const backup = service.backupProject(project.id)!;
    const materialsBefore = existsSync(join(directory, "materials")) ? readdirSync(join(directory, "materials"), { recursive: true }).map(String).sort() : [];
    const workspacesBefore = existsSync(join(directory, "workspaces")) ? readdirSync(join(directory, "workspaces"), { recursive: true }).map(String).sort() : [];
    vi.spyOn(store, "write").mockImplementationOnce(() => { throw new Error("状态文件不可写"); });

    expect(() => service.importProjectBackup(backup)).toThrow("状态文件不可写");
    expect(service.list().map((item) => item.id)).toEqual([project.id]);
    const materialsAfter = existsSync(join(directory, "materials")) ? readdirSync(join(directory, "materials"), { recursive: true }).map(String).sort() : [];
    const workspacesAfter = existsSync(join(directory, "workspaces")) ? readdirSync(join(directory, "workspaces"), { recursive: true }).map(String).sort() : [];
    expect(materialsAfter).toEqual(materialsBefore);
    expect(workspacesAfter).toEqual(workspacesBefore);
  });

  it("exports project and workspace backups cleanly after a cold lazy-state reload without cloning errors", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-lazy-backup-")); temporaryDirectories.push(directory);
    vi.stubEnv("SPECPILOT_MATERIAL_DIR", join(directory, "materials"));
    const stateFile = join(directory, "state.json");
    const store1 = new StateStore(stateFile);
    const seed = emptyState();
    const project: Project = {
      id: "lazy_proj",
      name: "懒加载备份项目",
      type: "saas",
      summary: "冷启动后备份导出",
      scope: ["核心功能"],
      missing: [],
      materials: [{ id: "mat_1", type: "asset", purpose: "asset", sourceKind: "asset", label: "a.bin", name: "a.bin", mimeType: "application/octet-stream", storageKey: "lazy_proj/a-v2.bin", version: 2, createdAt: time }],
      analysis: { projectKind: "saas", projectType: "SaaS", summary: "冷启动后备份导出", coreLoop: ["导出"], users: ["管理员"], scope: ["核心功能"], missing: [], questions: [], confidence: 1, source: { providerId: "test", providerName: "Test", createdAt: time } },
      createdAt: time
    };
    seed.projects = [project];
    seed.deliverables = { lazy_proj: [{ id: "prd", title: "PRD", lines: ["内容"], version: 2, status: "approved" }] };
    seed.deliverableHistory = { lazy_proj: { prd: [{ id: "prd", title: "PRD", lines: ["旧内容"], version: 1, status: "draft" }] } };
    seed.revisions = { lazy_proj: [{ id: "rev_1", projectId: "lazy_proj", request: "修改", affectedDeliverables: ["prd"], createdAt: time }] };
    seed.materialHistory = { lazy_proj: { mat_1: [{ id: "mat_1", type: "asset", purpose: "asset", sourceKind: "asset", label: "a.bin", name: "a.bin", mimeType: "application/octet-stream", storageKey: "lazy_proj/a-v1.bin", version: 1, createdAt: time }] } };
    store1.write(seed);
    mkdirSync(join(directory, "materials", "lazy_proj"), { recursive: true });
    writeFileSync(join(directory, "materials", "lazy_proj", "a-v1.bin"), Buffer.from([1, 2, 3]));
    writeFileSync(join(directory, "materials", "lazy_proj", "a-v2.bin"), Buffer.from([4, 5, 6, 7]));

    const lazyStore = new StateStore(stateFile);
    const lazyService = new ProjectService(lazyStore);
    const exported = lazyService.backupProject("lazy_proj");
    expect(exported).toBeDefined();
    expect(exported?.deliverables).toHaveLength(1);
    expect(exported?.deliverableHistory.prd).toHaveLength(1);
    expect(exported?.revisions).toHaveLength(1);
    expect(Buffer.from(exported!.files["lazy_proj/a-v2.bin"].contentBase64, "base64").equals(Buffer.from([4, 5, 6, 7]))).toBe(true);
    expect(Buffer.from(exported!.files["lazy_proj/a-v1.bin"].contentBase64, "base64").equals(Buffer.from([1, 2, 3]))).toBe(true);

    const wsExported = lazyService.backupWorkspaceResources();
    expect(wsExported.format).toBe("specpilot-workspace-resources");
  });
});
