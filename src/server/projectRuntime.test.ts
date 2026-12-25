// @vitest-environment node

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Project } from "../domain/project/types";
import { ProjectService } from "../services/projectService";
import { emptyState, StateStore } from "./stateStore";
import { projectRuntimeProcess, runtimeConfigFingerprint, startProjectRuntime, startProjectRuntimeRepair, stopProjectRuntime } from "./projectRuntime";

const activeServices: Array<{ service: ProjectService; root: string }> = [];

afterEach(async () => {
  for (const { service, root } of activeServices.splice(0)) {
    try { const process = projectRuntimeProcess(service, "runtime_project"); if (["starting", "running"].includes(process.status)) stopProjectRuntime(service, "runtime_project"); } catch { /* test cleanup */ }
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (!["starting", "running"].includes(projectRuntimeProcess(service, "runtime_project").status)) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    rmSync(root, { recursive: true, force: true });
  }
});

function createRuntimeFixture(options: { server?: boolean; databaseFails?: boolean; currentTaskPackageVersion?: number; capabilities?: Project["analysis"]["deliveryProfile"] } = {}) {
  const root = mkdtempSync(join(tmpdir(), "specpilot-project-runtime-"));
  const workspace = join(root, "workspace");
  const command = join(root, "start.sh");
  mkdirSync(workspace, { recursive: true });
  if (options.server) {
    writeFileSync(join(workspace, "server.mjs"), "import http from 'node:http'; http.createServer((req, res) => { if (req.url === '/health') { res.setHeader('content-type', 'application/json'); res.setHeader('x-specpilot-acceptance', 'task_runtime:AC-02'); res.end('{\"ok\":true}'); return; } res.setHeader('content-type', 'text/html'); res.end('<!doctype html><html><body>runtime<!-- task_runtime:AC-01 --></body></html>'); }).listen(Number(process.env.PORT), '127.0.0.1');\n", "utf8");
    writeFileSync(join(workspace, "db-check.mjs"), options.databaseFails ? "process.exit(1);\n" : "console.log('db-ready [task_runtime:AC-03]');\n", "utf8");
    writeFileSync(command, "#!/bin/sh\nnode server.mjs\n", "utf8");
  } else writeFileSync(command, "#!/bin/sh\necho runtime-ready\nsleep 2\n", "utf8");
  chmodSync(command, 0o755);
  const now = new Date().toISOString();
  const project: Project = { id: "runtime_project", name: "运行测试项目", type: "other", summary: "运行测试项目", scope: ["运行"], missing: [], materials: [], analysis: { projectKind: "other", projectType: "工具", summary: "运行测试项目", coreLoop: ["启动"], users: ["用户"], scope: ["运行"], missing: [], questions: [], confidence: 1, ...(options.capabilities ? { deliveryProfile: options.capabilities } : {}), source: { providerId: "test", providerName: "Test", createdAt: now } }, createdAt: now, runtimeConfig: { providerId: "", workspacePath: workspace, startCommand: command, port: options.server ? 47823 : 47821, pageCheckPath: options.server ? "/" : "", apiHealthCheckPath: options.server ? "/health" : "", databaseCheckCommand: options.server ? "node db-check.mjs" : "", testCommand: "", lintCommand: "", typecheckCommand: "", buildCommand: "" } };
  const store = new StateStore(join(root, "state.json"));
  const state = emptyState(); state.projects = [project];
  if (options.currentTaskPackageVersion) state.deliverables[project.id] = [{ id: "task", title: "实施任务包", lines: ["当前运行证据"], version: options.currentTaskPackageVersion, status: "approved" }];
  store.write(state);
  const service = new ProjectService(store); activeServices.push({ service, root });
  return { service, project };
}

async function waitForRepair(service: ProjectService) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const repair = projectRuntimeProcess(service, "runtime_project").repair;
    if (repair && repair.status !== "running") return repair;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("等待自动修复完成超时");
}

function completeRepairTask(service: ProjectService, projectId: string) {
  const state = service.agentStatus(projectId)!;
  const task = state.tasks.find((item) => item.status === "queued" && item.runtimeRepair)!;
  task.status = "done";
  task.progress = 100;
  task.verificationStatus = "passed";
  task.detail = "自动修复任务已完成";
  return service.updateAgentState(projectId, state);
}

describe("project runtime process", () => {
  it("starts a real workspace process, captures status and output, then stops it", async () => {
    const { service, project } = createRuntimeFixture();
    const started = startProjectRuntime(service, project, service.projectRuntime(project.id)!);
    expect(started).toEqual(expect.objectContaining({ status: "starting", command: expect.stringContaining("start.sh"), url: "http://127.0.0.1:47821", runId: expect.any(String), configFingerprint: runtimeConfigFingerprint(service.projectRuntime(project.id)!) }));
    // macOS CI can delay delivery of the shell child's first stdout event;
    // keep the assertion focused on captured output rather than a 2s startup budget.
    for (let attempt = 0; attempt < 400; attempt += 1) {
      if (projectRuntimeProcess(service, project.id).logs.some((line) => line.includes("runtime-ready"))) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(projectRuntimeProcess(service, project.id)).toEqual(expect.objectContaining({ status: "running", pid: expect.any(Number), logs: expect.arrayContaining([expect.stringContaining("runtime-ready")]) }));
    stopProjectRuntime(service, project.id);
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (projectRuntimeProcess(service, project.id).status !== "running") break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(projectRuntimeProcess(service, project.id).status).toBe("stopped");
  });

  it("changes runtime identity when its executable configuration changes", () => {
    const { service, project } = createRuntimeFixture();
    const config = service.projectRuntime(project.id)!;
    expect(runtimeConfigFingerprint(config)).not.toBe(runtimeConfigFingerprint({ ...config, startCommand: `${config.startCommand} --changed` }));
  });

  it("requires an explicit start command", () => {
    const { service, project } = createRuntimeFixture();
    expect(() => startProjectRuntime(service, project, { ...service.projectRuntime(project.id)!, startCommand: "" })).toThrow("请先配置项目启动命令");
  });

  it("runs explicit page and API checks for a native workspace without a delivery profile capability", async () => {
    const { service, project } = createRuntimeFixture({ server: true, capabilities: { outcome: "plan", capabilities: [], outOfScope: [] } });
    const native = service.enableNativeWorkspace(project.id)!;
    const config = service.projectRuntime(project.id)!;
    service.updateProjectRuntime(project.id, { ...config, databaseCheckCommand: "" });
    startProjectRuntime(service, native, service.projectRuntime(project.id)!);
    await expect.poll(() => projectRuntimeProcess(service, project.id).checks?.results, { timeout: 7000 }).toMatchObject([
      { kind: "page", status: "passed" }, { kind: "api", status: "passed" }
    ]);
  }, 10000);

  it("automatically checks the page, API and database after startup", async () => {
    const { service, project } = createRuntimeFixture({ server: true });
    startProjectRuntime(service, project, service.projectRuntime(project.id)!);
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const checks = projectRuntimeProcess(service, project.id).checks;
      if (checks?.status === "passed" || checks?.status === "failed") break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const checks = projectRuntimeProcess(service, project.id).checks;
    expect(checks).toEqual(expect.objectContaining({ status: "passed", results: expect.arrayContaining([
      expect.objectContaining({ kind: "page", status: "passed" }),
      expect.objectContaining({ kind: "api", status: "passed" }),
      expect.objectContaining({ kind: "database", status: "passed" })
    ]) }));
    expect(checks?.results.find((result) => result.kind === "page")?.acceptanceCriterionRefs).toEqual(["task_runtime:AC-01"]);
    expect(checks?.results.find((result) => result.kind === "api")?.acceptanceCriterionRefs).toEqual(["task_runtime:AC-02"]);
    expect(checks?.results.find((result) => result.kind === "database")?.acceptanceCriterionRefs).toEqual(["task_runtime:AC-03"]);
    expect(service.agentStatus(project.id)?.timeline[0]).toEqual(expect.objectContaining({ title: "项目运行检查完成" }));
  });

  it("runs only the declared runtime checks for a headless API project", async () => {
    const { service, project } = createRuntimeFixture({ server: true, capabilities: { capabilities: ["http-api"], outOfScope: ["网页、页面和用户界面"] } });
    startProjectRuntime(service, project, service.projectRuntime(project.id)!);
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const checks = projectRuntimeProcess(service, project.id).checks;
      if (checks?.status === "passed" || checks?.status === "failed") break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const checks = projectRuntimeProcess(service, project.id).checks!;
    expect(checks.status).toBe("passed");
    expect(checks.results.map((result) => result.kind)).toEqual(["api", "database"]);
    expect(checks.results[0]).toEqual(expect.objectContaining({ label: "接口检查", status: "passed" }));
  });

  it("filters runtime acceptance references to the active task evidence matrix", async () => {
    const { service, project } = createRuntimeFixture({ server: true });
    const state = service.agentStatus(project.id)!;
    state.tasks.push({
      id: "task_runtime",
      title: "运行证据任务",
      agent: "test",
      status: "done",
      progress: 100,
      detail: "已完成",
      acceptanceCriteria: ["页面可读取", "接口可用"],
      acceptanceEvidenceMatrix: [
        { criterionId: "AC-01", requiredEvidenceKinds: ["test", "page"] },
        { criterionId: "AC-02", requiredEvidenceKinds: ["test", "api"] }
      ]
    });
    service.updateAgentState(project.id, state);
    startProjectRuntime(service, project, service.projectRuntime(project.id)!);
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const checks = projectRuntimeProcess(service, project.id).checks;
      if (checks?.status === "passed" || checks?.status === "failed") break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const checks = projectRuntimeProcess(service, project.id).checks!;
    expect(checks.results.find((result) => result.kind === "page")).toEqual(expect.objectContaining({ expectedAcceptanceCriterionRefs: ["task_runtime:AC-01"], acceptanceCriterionRefs: ["task_runtime:AC-01"] }));
    expect(checks.results.find((result) => result.kind === "api")).toEqual(expect.objectContaining({ expectedAcceptanceCriterionRefs: ["task_runtime:AC-02"], acceptanceCriterionRefs: ["task_runtime:AC-02"] }));
    expect(checks.results.find((result) => result.kind === "database")?.acceptanceCriterionRefs).toBeUndefined();
  });

  it("excludes historical and source-less tasks from the current runtime evidence plan", async () => {
    const { service, project } = createRuntimeFixture({ server: true, currentTaskPackageVersion: 2 });
    const state = service.agentStatus(project.id)!;
    state.tasks.push(
      {
        id: "task_runtime",
        title: "旧任务包运行证据",
        agent: "test",
        status: "done",
        progress: 100,
        detail: "历史记录",
        sourceDeliverableId: "task",
        sourceDeliverableVersion: 1,
        acceptanceCriteria: ["旧页面可读取", "旧接口可用", "旧数据库可用"]
      },
      {
        id: "task_runtime_current",
        title: "当前任务包运行证据",
        agent: "test",
        status: "done",
        progress: 100,
        detail: "已完成",
        sourceDeliverableId: "task",
        sourceDeliverableVersion: 2,
        acceptanceCriteria: ["页面可读取", "接口可用", "数据库可用"]
      },
      {
        id: "task_legacy",
        title: "无来源历史页面任务",
        agent: "test",
        status: "done",
        progress: 100,
        detail: "历史记录",
        acceptanceCriteria: ["历史页面可读取"]
      }
    );
    service.updateAgentState(project.id, state);

    startProjectRuntime(service, project, service.projectRuntime(project.id)!);
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const checks = projectRuntimeProcess(service, project.id).checks;
      if (checks?.status === "passed" || checks?.status === "failed") break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    const results = projectRuntimeProcess(service, project.id).checks!.results;
    expect(results.find((result) => result.kind === "page")).toEqual(expect.objectContaining({ expectedAcceptanceCriterionRefs: ["task_runtime_current:AC-01"] }));
    expect(results.find((result) => result.kind === "api")).toEqual(expect.objectContaining({ expectedAcceptanceCriterionRefs: ["task_runtime_current:AC-02"] }));
    expect(results.find((result) => result.kind === "database")).toEqual(expect.objectContaining({ expectedAcceptanceCriterionRefs: ["task_runtime_current:AC-03"] }));
    expect(results.flatMap((result) => result.expectedAcceptanceCriterionRefs || [])).not.toEqual(expect.arrayContaining(["task_runtime:AC-01", "task_legacy:AC-01"]));
    expect(results.flatMap((result) => result.acceptanceCriterionRefs || [])).toEqual([]);
  });

  it("creates an automatic Agent repair task, restarts the project and passes the checks", async () => {
    const { service, project } = createRuntimeFixture({ server: true, databaseFails: true });
    startProjectRuntime(service, project, service.projectRuntime(project.id)!);
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (projectRuntimeProcess(service, project.id).checks?.status === "failed") break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    startProjectRuntimeRepair(service, project, service.projectRuntime(project.id)!, {
      runAgentTask: async (runtimeService, projectId) => {
        writeFileSync(join(project.runtimeConfig!.workspacePath, "db-check.mjs"), "console.log('db-repaired');\n", "utf8");
        return completeRepairTask(runtimeService, projectId);
      }
    });
    const repair = await waitForRepair(service);
    expect(repair).toEqual(expect.objectContaining({ status: "passed", attempt: 1, maxAttempts: 3, taskId: expect.any(String) }));
    expect(projectRuntimeProcess(service, project.id).checks?.status).toBe("passed");
    expect(service.agentStatus(project.id)?.tasks[0]).toEqual(expect.objectContaining({ runtimeRepair: true, mode: "maintenance", reviewMode: "automatic", status: "done" }));
    expect(service.agentStatus(project.id)?.timeline[0]).toEqual(expect.objectContaining({ title: "自动修复完成" }));
  });

  it("stops automatic repair after the configured attempt limit when checks keep failing", async () => {
    const { service, project } = createRuntimeFixture({ server: true, databaseFails: true });
    startProjectRuntime(service, project, service.projectRuntime(project.id)!);
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (projectRuntimeProcess(service, project.id).checks?.status === "failed") break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    startProjectRuntimeRepair(service, project, service.projectRuntime(project.id)!, {
      maxAttempts: 2,
      runAgentTask: async (runtimeService, projectId) => completeRepairTask(runtimeService, projectId)
    });
    const repair = await waitForRepair(service);
    expect(repair).toEqual(expect.objectContaining({ status: "failed", attempt: 2, maxAttempts: 2, message: expect.stringContaining("达到 2 次上限") }));
    expect(projectRuntimeProcess(service, project.id).checks?.status).toBe("failed");
    expect(service.agentStatus(project.id)?.tasks.filter((task) => task.runtimeRepair)).toHaveLength(2);
    expect(service.agentStatus(project.id)?.timeline[0]).toEqual(expect.objectContaining({ title: "自动修复未通过" }));
  });
});
