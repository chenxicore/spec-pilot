import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import * as providerRuntime from "../services/providerRuntime";
import { secureCodingInstructions } from "../services/secure-coding-policy";
import type { AgentTaskAcceptanceEvidenceMatrixItem, Project } from "../domain/project/types";
import { emptyState, StateStore } from "./stateStore";
import { coveredAcceptanceCriterionIds, coveredAcceptanceEvidence, recoverAgentTaskChanges, requestAgentCancellation, reviewAgentTaskFile, rollbackAgentWorkspace, runAgentTaskValidation, runNextAgentTask, validationShellArguments, verificationStatus } from "./agentRunner";
import { ProjectService } from "../services/projectService";
import {
  appendRepairLedgerEntry,
  evolutionBenchmarkRunsPath,
  evolutionProposalsPath,
  evolutionSamplesPath,
  implementationPrompt,
  readEvolutionBenchmarkRuns,
  readEvolutionProposals,
  readEvolutionSamples,
  readRepairLedger,
  recordEvolutionSample,
  taskRepairLedgerPath
} from "../services/providerRuntime";
import { createWorkspaceCheckpoint, inspectWorkspaceChanges } from "./workspaceCheckpoint";
import { shouldReviewPrototype } from "../domain/project/prototypeReviewPolicy";
import { acceptanceCriterionFingerprint } from "../domain/project/acceptanceCriteria";
import { taskBrowserEvidenceCriterionIds, validationAcceptanceContext } from "../domain/project/task-browser-evidence";

class CountingStateStore extends StateStore {
  writes = 0;
  progressWrites = 0;
  override writeAgentProgress(...args: Parameters<StateStore["writeAgentProgress"]>) { this.progressWrites += 1; super.writeAgentProgress(...args); }
  override write(state: Parameters<StateStore["write"]>[0]) { this.writes += 1; super.write(state); }
}

function fixtureProject(workspacePath: string): Project {
  const now = new Date().toISOString();
  return {
    id: "project_cancel",
    name: "取消测试项目",
    type: "益智小游戏",
    summary: "取消测试项目",
    scope: ["核心玩法"],
    missing: [],
    materials: [],
    analysis: { projectKind: "game", projectType: "益智小游戏", summary: "取消测试项目", coreLoop: ["开始"], users: ["玩家"], scope: ["核心玩法"], missing: [], questions: [], confidence: 1, source: { providerId: "test", providerName: "Test", createdAt: now } },
    createdAt: now,
    runtimeConfig: { providerId: "grok", workspacePath, testCommand: "", lintCommand: "", typecheckCommand: "", buildCommand: "" }
  };
}

describe("Agent runner cancellation", () => {
  it.each(["plain text", "credential", "late edit", "multiple findings"] as const)("checks code before automatic acceptance (%s)", async (scenario) => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-code-security-"));
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
    vi.stubEnv("SPECPILOT_CHECKPOINT_DIR", join(root, "checkpoints"));
    const store = new StateStore(join(root, "state.json"));
    const data = emptyState();
    const project = fixtureProject(workspace);
    const keyMarker = "ghp_" + "A".repeat(36);
    project.runtimeConfig!.testCommand = scenario === "late edit"
      ? "printf 'preview.innerHTML = input.value;\\n' > candidate.js"
      : "printf ok";
    data.projects = [project]; store.write(data);
    const service = new ProjectService(store);
    const state = service.startAgentTask(project.id, "按纯文本显示输入值", undefined, [])!;
    const task = state.tasks[0];
    task.mode = "maintenance"; task.reviewMode = "automatic";
    const code = scenario === "credential" ? `const token = "${keyMarker}";` : scenario === "late edit" ? "preview.textContent = input.value;"
      : "preview.innerHTML = input.value;" + (scenario === "multiple findings" ? "\nother.innerHTML = input.value;" : "");
    const provider = vi.spyOn(providerRuntime, "executeWithProvider").mockImplementation(async () => {
      writeFileSync(join(workspace, "candidate.js"), code);
      return { summary: "完成", logs: [], changedFiles: ["candidate.js"], providerId: "embedded", providerName: "fixture", role: "execution", routeReason: "test" };
    });
    try {
      await runNextAgentTask(service, project.id);
      expect(provider).toHaveBeenCalledTimes(1);
      if (scenario === "plain text") {
        expect(task.status).toBe("done");
        expect(task.securityReview?.status).toBe("passed");
        expect(readFileSync(join(workspace, "candidate.js"), "utf8")).toContain("preview.textContent = input.value;");
        expect(state.logs.filter(line => line.includes("已自动修复"))).toHaveLength(1);
        expect(task.changes![0].review).toBe("accepted");
      } else {
        expect(task.securityReview?.status).toBe("failed");
        expect(task.failure?.code).toBe("CODE_SECURITY_FAILED");
        expect(task.changes!.every(change => change.review === "pending")).toBe(true);
        expect(task.status).toBe("failed");
        expect(state.logs.some(line => line.includes("已自动修复"))).toBe(false);
        if (scenario === "credential") expect(JSON.stringify(state)).not.toContain(keyMarker);
      }
    } finally { provider.mockRestore(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); }
  });

  it("rescans final file acceptance, rejection, and legacy independent validation without invoking a provider", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-code-acceptance-"));
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
    vi.stubEnv("SPECPILOT_CHECKPOINT_DIR", join(root, "checkpoints"));
    try {
      const store = new StateStore(join(root, "state.json"));
      const data = emptyState();
      const project = fixtureProject(workspace);
      project.runtimeConfig!.testCommand = "printf ok";
      data.projects = [project]; store.write(data);
      const service = new ProjectService(store);
      const state = service.startAgentTask(project.id, "验证已有修改", undefined, [])!;
      const task = state.tasks[0];
      const checkpoint = createWorkspaceCheckpoint(project.id, workspace);
      Object.assign(task, { workspacePath: workspace, checkpointId: checkpoint.id, status: "awaiting-review" });
      writeFileSync(join(workspace, "app.js"), "preview.textContent = input.value;");
      writeFileSync(join(workspace, "note.txt"), "notes");
      task.changes = inspectWorkspaceChanges(project.id, checkpoint.id, workspace).map(change => ({ ...change, review: "pending" }));
      await reviewAgentTaskFile(service, project.id, task.id, "app.js", "accepted");
      expect(task.securityReview?.status).toBe("passed");
      writeFileSync(join(workspace, "app.js"), "preview.innerHTML = input.value;");
      await reviewAgentTaskFile(service, project.id, task.id, "note.txt", "rejected");
      expect(task.securityReview?.status).toBe("failed");
      const originalBaseline = task.securityBaselineCheckpointId;
      task.status = "awaiting-review"; task.changes[0].review = "pending";
      await reviewAgentTaskFile(service, project.id, task.id, "app.js", "accepted");
      expect(task.changes[0].review).toBe("pending");
      expect(task.status).toBe("failed");
      task.changes[0].review = "accepted";
      service.retryAgentTask(project.id, task.id);
      expect(task.securityBaselineCheckpointId).toBe(originalBaseline);
      await runAgentTaskValidation(service, project.id, task.id);
      expect(task.securityReview?.status).toBe("failed");
      delete task.checkpointId; delete task.securityBaselineCheckpointId; delete task.securityReview;
      await runAgentTaskValidation(service, project.id, task.id);
      expect(task.securityReview).toMatchObject({ status: "failed" });
      writeFileSync(join(workspace, "app.js"), "preview.textContent = input.value;");
      await runAgentTaskValidation(service, project.id, task.id);
      expect(task.securityReview).toMatchObject({ status: "passed" });
      task.securityBaselineCheckpointId = "missing";
      await runAgentTaskValidation(service, project.id, task.id);
      expect(task.status).toBe("failed");
      expect(task.securityReview).toMatchObject({ status: "unverified" });
    } finally { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); }
  });
  it.each(["gaps", "failed", "pending", undefined])("keeps dependents queued for a done task with %s verification", async (verificationStatus) => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-dependency-gate-"));
    try {
      const store = new StateStore(join(root, "state.json"));
      const state = emptyState();
      state.projects = [fixtureProject(join(root, "missing-workspace"))];
      store.write(state);
      const service = new ProjectService(store);
      const first = service.startAgentTask("project_cancel", "工程基线")!.tasks[0];
      const second = service.startAgentTask("project_cancel", "后续实现")!.tasks[0];
      const current = service.agentStatus("project_cancel")!;
      Object.assign(current.tasks.find((task) => task.id === first.id)!, { status: "done", verificationStatus });
      current.tasks.find((task) => task.id === second.id)!.dependsOnTaskIds = [first.id];
      service.updateAgentState("project_cancel", current);
      const before = readFileSync(join(root, "state.json"), "utf8");
      await runNextAgentTask(service, "project_cancel");
      expect(service.agentStatus("project_cancel")!.tasks.find((task) => task.id === second.id)?.status).toBe("queued");
      expect(readFileSync(join(root, "state.json"), "utf8")).toBe(before);
      current.tasks.find((task) => task.id === first.id)!.verificationStatus = "passed";
      service.updateAgentState("project_cancel", current);
      await expect(runNextAgentTask(service, "project_cancel")).rejects.toThrow("工作区路径不存在");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("runs validation commands without a login shell resetting the server toolchain path", () => {
    expect(validationShellArguments("node --version")).toEqual(["-c", "node --version"]);
  });

  it("runs validation-only tasks without invoking a Provider and records acceptance evidence", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-validation-task-"));
    const workspace = join(root, "workspace");
    mkdirSync(workspace, { recursive: true });
    try {
      const store = new StateStore(join(root, "state.json"));
      const state = emptyState();
      const project = fixtureProject(workspace);
      project.runtimeConfig = { ...project.runtimeConfig!, testCommand: "printf 'Tests: 2\\n'", buildCommand: "printf 'build ok\\n'" };
      state.projects = [project];
      store.write(state);
      const service = new ProjectService(store);
      const queued = service.startAgentTask("project_cancel", "执行测试和构建验证", undefined, ["项目配置的测试和构建命令通过"]);
      expect(queued?.tasks[0].status).toBe("queued");
      const result = await runAgentTaskValidation(service, "project_cancel", queued!.tasks[0].id);
      const task = result!.tasks[0];
      expect(task).toEqual(expect.objectContaining({ status: "done", verificationStatus: "passed", progress: 100 }));
      expect(task.validations).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "test", status: "passed", acceptanceCriterionIds: ["AC-01"] }),
        expect.objectContaining({ kind: "build", status: "passed", acceptanceCriterionIds: ["AC-01"] })
      ]));
      expect(task.detail).toBe("确定性验证与验收已完成");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("stamps actual validation output with the host's frozen task context", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-validation-provenance-"));
    const workspace = join(root, "workspace");
    mkdirSync(workspace, { recursive: true });
    try {
      const criterion = "用户在浏览器看到保存结果";
      const fingerprint = acceptanceCriterionFingerprint(criterion);
      const store = new StateStore(join(root, "state.json"));
      const state = emptyState();
      const project = fixtureProject(workspace);
      project.runtimeConfig!.testCommand = `printf '[specpilot:AC-01:browser:${fingerprint}] actual test marker\\n'`;
      state.projects = [project];
      store.write(state);
      const service = new ProjectService(store);
      const task = service.startAgentTask(project.id, "专项浏览器验收", undefined, [criterion])!.tasks[0];
      Object.assign(task, { sourcePrototypeVersion: 3, sourceDeliverableVersion: 7, sourceDeliverableId: "task" });
      service.updateAgentState(project.id, service.agentStatus(project.id)!);
      await runAgentTaskValidation(service, project.id, task.id);
      expect(task.validations?.find(v => v.kind === "test")).toMatchObject({ evidenceScope: "implementation", status: "passed", acceptanceContext: validationAcceptanceContext(project.id, task) });
      expect(taskBrowserEvidenceCriterionIds(project.id, task)).toEqual(["AC-01"]);
      const persisted = store.read().agents[project.id].tasks.find(t => t.id === task.id)!;
      expect(taskBrowserEvidenceCriterionIds(project.id, persisted)).toEqual(["AC-01"]);
      persisted.acceptanceCriteria![0] = "不同的验收标准";
      expect(taskBrowserEvidenceCriterionIds(project.id, persisted)).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("does not borrow pending file changes from another task during deterministic validation", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-validation-task-isolation-"));
    const workspace = join(root, "workspace");
    mkdirSync(workspace, { recursive: true });
    try {
      const store = new StateStore(join(root, "state.json"));
      const state = emptyState();
      const project = fixtureProject(workspace);
      project.runtimeConfig = { ...project.runtimeConfig!, testCommand: "printf 'Tests: 1 [AC-01]\\n'", buildCommand: "" };
      state.projects = [project];
      store.write(state);
      const service = new ProjectService(store);
      const target = service.startAgentTask("project_cancel", "验证当前任务", undefined, ["当前任务测试通过"])!.tasks[0];
      const current = service.agentStatus("project_cancel")!;
      current.changes = [{ path: "test/other.test.js", type: "modified", binary: false, diff: "+other", review: "pending" }];
      service.updateAgentState("project_cancel", current);

      const result = await runAgentTaskValidation(service, "project_cancel", target.id);

      expect(result!.tasks.find((task) => task.id === target.id)).toEqual(expect.objectContaining({ status: "done", progress: 100, detail: "确定性验证与验收已完成" }));
      expect(result!.changes).toEqual([expect.objectContaining({ path: "test/other.test.js", review: "pending" })]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it.each(["none", "other-task", "expected-only", "current-task", "stale"])("uses only existing current-task runtime evidence (%s)", async (scope) => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-validation-runtime-"));
    const workspace = join(root, "workspace");
    mkdirSync(workspace, { recursive: true });
    try {
      const store = new StateStore(join(root, "state.json"));
      const state = emptyState();
      const project = fixtureProject(workspace);
      project.runtimeConfig = { ...project.runtimeConfig!, testCommand: "printf 'Tests: 1 [AC-01]\\n'", buildCommand: "printf 'build ok\\n'" };
      state.projects = [project];
      store.write(state);
      const service = new ProjectService(store);
      const queued = service.startAgentTask("project_cancel", "运行 API 和数据库验收", undefined, ["接口和数据库持久化通过"]);
      const task = queued!.tasks[0];
      const current = service.agentStatus("project_cancel")!;
      const refs = scope === "current-task" || scope === "stale" ? [`${task.id}:AC-01`] : scope === "other-task" ? ["task_other:AC-01"] : undefined;
      current.runtime = { status: "running", url: "http://127.0.0.1:1", logs: [], checks: { status: "passed", startedAt: "now", finishedAt: "now", results: [
        { kind: "api", label: "接口", status: "passed", target: "api", message: "ok", startedAt: "now", finishedAt: "now", durationMs: 1, acceptanceCriterionRefs: refs, expectedAcceptanceCriterionRefs: [`${task.id}:AC-01`] },
        { kind: "database", label: "数据库", status: "passed", target: "db", message: "ok", startedAt: "now", finishedAt: "now", durationMs: 1, acceptanceCriterionRefs: refs }
      ] } };
      if (scope === "stale") current.runtime.staleChecks = { staleAt: "now", reason: "restarted", revisionId: "runtime-restart" };
      const checksBefore = structuredClone(current.runtime.checks);
      service.updateAgentState("project_cancel", current);
      const result = await runAgentTaskValidation(service, "project_cancel", task.id);
      expect(result!.tasks[0].verificationStatus).toBe(scope === "current-task" ? "passed" : "gaps");
      expect(result!.runtime?.checks).toEqual(checksBefore);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it.each(["Tests: 1", "[AC-01] previous test passed [task_previous:AC-01]"])("does not grant business coverage from unrelated successful output: %s", async (output) => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-validation-coverage-"));
    const workspace = join(root, "workspace");
    mkdirSync(workspace, { recursive: true });
    try {
      const store = new StateStore(join(root, "state.json"));
      const state = emptyState();
      const project = fixtureProject(workspace);
      project.runtimeConfig = { ...project.runtimeConfig!, testCommand: `printf '${output}\\n'`, buildCommand: "printf 'build ok\\n'" };
      state.projects = [project];
      store.write(state);
      const service = new ProjectService(store);
      const queued = service.startAgentTask("project_cancel", "验证提交失败重试", undefined, ["提交失败后保留输入", "项目配置的测试和构建命令通过"]);
      const result = await runAgentTaskValidation(service, "project_cancel", queued!.tasks[0].id);
      const task = result!.tasks[0];
      expect(task.verificationStatus).toBe("gaps");
      expect(task.validations).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "test", status: "passed", acceptanceCriterionIds: ["AC-02"] }),
        expect.objectContaining({ kind: "build", status: "passed", acceptanceCriterionIds: ["AC-02"] })
      ]));
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("re-runs browser test commands during incremental CSS-only validation instead of skipping them as test kind", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-incremental-browser-"));
    const workspace = join(root, "workspace");
    mkdirSync(join(workspace, "src"), { recursive: true });
    mkdirSync(join(workspace, "tests"), { recursive: true });
    writeFileSync(join(workspace, "src", "styles.css"), "body { color: #111; }\n");
    writeFileSync(
      join(workspace, "tests", "browser.test.mjs"),
      `import { appendFileSync } from "node:fs";\nimport { test } from "node:test";\ntest("browser ok", () => { appendFileSync("runs.log", "browser\\n"); console.log("[AC-01] browser ok"); });\n`
    );
    try {
      const store = new StateStore(join(root, "state.json"));
      const state = emptyState();
      const project = fixtureProject(workspace);
      project.runtimeConfig = {
        ...project.runtimeConfig!,
        testCommand: "node --test tests/browser.test.mjs",
        lintCommand: "printf 'lint\\n' >> runs.log",
        typecheckCommand: "printf 'typecheck\\n' >> runs.log",
        buildCommand: "printf 'build\\n' >> runs.log"
      };
      state.projects = [project];
      store.write(state);
      const service = new ProjectService(store);
      const styleTask = service.startAgentTask("project_cancel", "样式变更增量浏览器验证", undefined, ["浏览器样式测试通过"]);
      const coreTask = service.startAgentTask("project_cancel", "核心逻辑", undefined, ["核心单元测试通过"]);
      const taskId = styleTask!.tasks[0].id;
      const coreTaskId = coreTask!.tasks[1].id;
      const agentState = structuredClone(service.agentStatus("project_cancel")!);
      agentState.tasks[0].changes = [{ path: "src/styles.css", type: "modified", binary: false, diff: "+color", review: "accepted" }];
      agentState.tasks[0].validations = [
        { kind: "test", command: "node --test tests/browser.test.mjs", status: "passed", output: ["pass 1"] },
        { kind: "lint", command: "printf 'lint\\n' >> runs.log", status: "passed", output: [] },
        { kind: "typecheck", command: "printf 'typecheck\\n' >> runs.log", status: "passed", output: [] },
        { kind: "build", command: "printf 'build\\n' >> runs.log", status: "passed", output: [] }
      ];
      const untouched = agentState.tasks.find((item) => item.id === coreTaskId)!;
      untouched.status = "done";
      untouched.verificationStatus = "passed";
      untouched.changes = [{ path: "src/core.ts", type: "modified", binary: false, diff: "+core", review: "accepted" }];
      untouched.validations = [{ kind: "test", command: "pnpm test", status: "passed", output: [] }];
      service.updateAgentState("project_cancel", agentState);
      expect(service.projectVerificationImpact("project_cancel", ["src/styles.css"])).toMatchObject({
        fullRevalidation: false,
        requiredChecks: ["browser", "build", "page"]
      });

      const result = await runAgentTaskValidation(service, "project_cancel", taskId);
      expect(result!.tasks[0].verificationStatus).toBe("passed");
      const executed = readFileSync(join(workspace, "runs.log"), "utf8").trim().split("\n");
      expect(executed).toContain("browser");
      expect(executed).toContain("build");
      expect(executed).not.toContain("lint");
      expect(executed).not.toContain("typecheck");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("publishes provider stdout and stderr while the task is still running", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-live-logs-"));
    const workspace = join(root, "workspace");
    const command = join(root, "fixture-agent.sh");
    const longLog = "long-provider-output-" + "x".repeat(1200);
    let running: ReturnType<typeof runNextAgentTask> | undefined;
    mkdirSync(workspace, { recursive: true });
    writeFileSync(command, `#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo fixture-agent; exit 0; fi\nif [ \"$1\" = \"auth\" ]; then echo fixture-credentials; exit 0; fi\nprintf 'live stdout\\n'\nprintf 'live stderr\\n' >&2\nprintf '%s\\n' '${longLog}'\nfor i in $(seq 1 120); do echo \"batched-log-$i\"; done\nsleep 0.8\necho done\n`, "utf8");
    chmodSync(command, 0o755);
    try {
      const store = new CountingStateStore(join(root, "state.json"));
      const state = emptyState();
      state.projects = [fixtureProject(workspace)];
      state.settings.defaultProviderId = "grok";
      state.settings.agentProfiles = state.settings.agentProfiles.map((profile) => profile.id === "grok" ? { ...profile, enabled: true, command } : { ...profile, enabled: false });
      store.write(state);
      const service = new ProjectService(store);
      service.startAgentTask("project_cancel", "实时日志测试");
      store.writes = 0;
      const executionStartedAt = Date.now();
      running = runNextAgentTask(service, "project_cancel", { heartbeatIntervalMs: 100 });
      for (let attempt = 0; attempt < 500; attempt += 1) {
        const logs = service.agentStatus("project_cancel")?.logs || [];
        if (logs.some((entry) => entry.includes("live stdout")) && logs.some((entry) => entry.includes("live stderr")) && logs.some((entry) => entry.includes(longLog))) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
      const duringExecution = service.agentStatus("project_cancel")!;
      expect(duringExecution.tasks[0].status).toBe("running");
      expect(duringExecution.tasks[0]).toEqual(expect.objectContaining({ executionStage: "implementation", stageStartedAt: expect.any(String), lastActivityAt: expect.any(String), lastHeartbeatAt: expect.any(String), deadlineAt: expect.any(String) }));
      expect(new Date(duringExecution.tasks[0].deadlineAt!).getTime()).toBeGreaterThan(new Date(duringExecution.tasks[0].stageStartedAt!).getTime());
      expect(new Date(duringExecution.tasks[0].lastHeartbeatAt!).getTime()).toBeGreaterThan(new Date(duringExecution.tasks[0].stageStartedAt!).getTime());
      expect(duringExecution.logs.filter((entry) => entry.includes("live stdout"))).toHaveLength(1);
      expect(duringExecution.logs.filter((entry) => entry.includes("live stderr"))).toHaveLength(1);
      expect(duringExecution.logs.some((entry) => entry.includes(longLog))).toBe(true);
      await running;
      expect(service.agentStatus("project_cancel")?.logs.filter((entry) => entry.includes("batched-log-"))).toHaveLength(120);
      expect(service.agentStatus("project_cancel")?.tasks[0].deadlineAt).toBeUndefined();
      expect(store.progressWrites).toBeGreaterThan(0);
      expect(store.writes).toBeLessThan(20);
    } finally {
      await running?.catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps a queued task untouched when its workspace path is missing", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-missing-workspace-"));
    try {
      const store = new StateStore(join(root, "state.json"));
      const state = emptyState();
      state.projects = [fixtureProject(join(root, "missing"))];
      store.write(state);
      const service = new ProjectService(store);
      service.startAgentTask("project_cancel", "创建项目文件");

      await expect(runNextAgentTask(service, "project_cancel")).rejects.toThrow(`工作区路径不存在：${join(root, "missing")}`);
      expect(service.agentStatus("project_cancel")?.tasks[0]).toEqual(expect.objectContaining({ status: "queued", progress: 0 }));
      expect(service.agentStatus("project_cancel")?.tasks[0].startedAt).toBeUndefined();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("keeps provider failure state compact while retaining full diagnostic logs", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-provider-failure-"));
    const workspace = join(root, "workspace");
    const command = join(root, "fixture-agent.sh");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(command, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo fixture-agent; exit 0; fi\nif [ "$1" = "auth" ]; then echo fixture-credentials; exit 0; fi\nprintf 'startup context %s\\n' '${"x".repeat(2000)}' >&2\nprintf 'ERROR: stream disconnected before completion: Upstream request failed\\n' >&2\nexit 1\n`, "utf8");
    chmodSync(command, 0o755);
    try {
      const store = new StateStore(join(root, "state.json"));
      const state = emptyState();
      state.projects = [fixtureProject(workspace)];
      state.settings.defaultProviderId = "grok";
      state.settings.agentProfiles = state.settings.agentProfiles.map((profile) => profile.id === "grok" ? { ...profile, enabled: true, command } : { ...profile, enabled: false });
      store.write(state);
      const service = new ProjectService(store);
      service.startAgentTask("project_cancel", "上游失败摘要测试");

      const failed = await runNextAgentTask(service, "project_cancel");
      const task = failed!.tasks[0];
      expect(task.failure).toEqual(expect.objectContaining({ code: "AGENT_PROVIDER_UNAVAILABLE", stage: "implementation" }));
      expect(task.failure!.message).toBe("Provider 上游服务连接中断，自动重试后仍未恢复");
      expect(task.failure!.message.length).toBeLessThanOrEqual(801);
      expect(task.detail).toBe(task.failure!.message);
      expect(failed!.logs.some((entry) => entry.includes("startup context"))).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("continuously usable project tasks can automatically retain verified changes", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-auto-implementation-"));
    const workspace = join(root, "workspace");
    const command = join(root, "fixture-agent.sh");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(command, `#!/bin/sh
if [ "$1" = "--version" ]; then echo fixture-agent; exit 0; fi
if [ "$1" = "auth" ]; then echo fixture-credentials; exit 0; fi
case "$(cat "$2")" in
  *"检查当前工作区的前端实现"*) echo '{"overall":"passed","checks":{"structure":{"status":"passed","evidence":["结构已实现"],"issues":[]},"interactions":{"status":"passed","evidence":["交互已实现"],"issues":[]},"states":{"status":"passed","evidence":["状态已实现"],"issues":[]}},"evidence":["工作区与原型一致"],"issues":[],"recommendations":[]}' ;;
  *) printf 'complete project\n' > "${join(workspace, "index.html")}"; echo done ;;
esac
`, "utf8");
    chmodSync(command, 0o755);
    try {
      const store = new StateStore(join(root, "state.json"));
      const state = emptyState();
      const project = fixtureProject(workspace);
      project.runtimeConfig = { ...project.runtimeConfig!, testCommand: "test -f index.html", lintCommand: "", typecheckCommand: "", buildCommand: "" };
      state.projects = [project];
      state.deliverables.project_cancel = [
        { id: "prototype", title: "原型", lines: ["入口"], version: 1, status: "draft", artifact: { kind: "html", entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<!doctype html><main>prototype</main>" }], generatedAt: new Date().toISOString() } },
        { id: "task", title: "实施任务图", lines: ["实现完整项目"], version: 1, status: "draft" }
      ];
      state.settings.defaultProviderId = "grok";
      state.settings.agentRouting = { ...state.settings.agentRouting, execution: { providerId: "grok", model: "coding-cli" } };
      state.settings.agentProfiles = state.settings.agentProfiles.map((profile) => profile.id === "grok" ? { ...profile, enabled: true, command } : { ...profile, enabled: false });
      store.write(state);
      const service = new ProjectService(store);
      const created = service.startProjectImplementation("project_cancel", "html");
      if (!created || "code" in created) throw new Error("完整项目任务创建失败");

      const result = await runNextAgentTask(service, "project_cancel");

      expect(result?.tasks[0]).toEqual(expect.objectContaining({ status: "done", reviewMode: "automatic", verificationStatus: "gaps" }));
      expect(result?.tasks[0].changes).toEqual([expect.objectContaining({ path: "index.html", review: "accepted" })]);
      expect(result?.logs.some((entry) => entry.includes("自动保留 1 个文件变更"))).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("retains workspace changes when the provider disconnects during implementation", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-provider-disconnect-resume-"));
    const workspace = join(root, "workspace");
    const command = join(root, "fixture-agent.sh");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(command, `#!/bin/sh
if [ "$1" = "--version" ]; then echo fixture-agent; exit 0; fi
if [ "$1" = "auth" ]; then echo fixture-credentials; exit 0; fi
printf 'partial\n' > "${join(workspace, "index.html")}"
printf 'stream disconnected before completion: Upstream request failed\n' >&2
exit 1
`, "utf8");
    chmodSync(command, 0o755);
    try {
      const store = new StateStore(join(root, "state.json"));
      const state = emptyState();
      const project = fixtureProject(workspace);
      project.runtimeConfig = { ...project.runtimeConfig!, testCommand: `test -f "${join(workspace, "index.html")}"`, lintCommand: "", typecheckCommand: "", buildCommand: "" };
      state.projects = [project];
      state.settings.defaultProviderId = "grok";
      state.settings.agentProfiles = state.settings.agentProfiles.map((profile) => profile.id === "grok" ? { ...profile, enabled: true, command } : { ...profile, enabled: false });
      store.write(state);
      const service = new ProjectService(store);
      service.startAgentTask("project_cancel", "断流后保留变更");
      const failed = await runNextAgentTask(service, "project_cancel");
      expect(failed?.tasks[0]).toEqual(expect.objectContaining({ status: "failed", resumeFrom: "test", verificationStatus: "pending", failure: expect.objectContaining({ code: "AGENT_PROVIDER_UNAVAILABLE" }), runState: expect.objectContaining({ status: "failed", pauseReason: expect.stringContaining("Provider") }) }));
      expect(failed?.tasks[0].changes).toEqual([expect.objectContaining({ path: "index.html", review: "pending" })]);
      expect(failed?.tasks[0].detail).toContain("可从测试继续");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("reconstructs a persisted failed task diff and resumes at validation without invoking the provider", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-recover-persisted-changes-"));
    const workspace = join(root, "workspace");
    const checkpointDir = join(root, "checkpoints");
    mkdirSync(workspace, { recursive: true });
    const previousCheckpointDir = process.env.SPECPILOT_CHECKPOINT_DIR;
    process.env.SPECPILOT_CHECKPOINT_DIR = checkpointDir;
    try {
      const store = new StateStore(join(root, "state.json"));
      const state = emptyState();
      const project = fixtureProject(workspace);
      project.runtimeConfig = { ...project.runtimeConfig!, testCommand: "printf 'Tests: 1\\n[AC-01] passed\\n'", lintCommand: "", typecheckCommand: "", buildCommand: "" };
      state.projects = [project];
      store.write(state);
      const service = new ProjectService(store);
      const created = service.startAgentTask("project_cancel", "恢复既有候选", undefined, ["候选页面可运行"] )!;
      const task = created.tasks[0];
      const checkpoint = createWorkspaceCheckpoint("project_cancel", workspace);
      writeFileSync(join(workspace, "index.html"), "<!doctype html><main>recovered</main>\n", "utf8");
      task.status = "failed";
      task.progress = 30;
      task.resumeFrom = "implementation";
      task.checkpointId = checkpoint.id;
      task.workspacePath = workspace;
      task.failure = { code: "AGENT_PROVIDER_UNAVAILABLE", stage: "implementation", message: "provider disconnected", occurredAt: new Date().toISOString() };
      task.changes = undefined;
      service.updateAgentState("project_cancel", created);

      const recovered = recoverAgentTaskChanges(service, "project_cancel", task.id)!;
      expect(recovered.tasks[0]).toEqual(expect.objectContaining({ status: "failed", resumeFrom: "test", progress: 75, verificationStatus: "pending" }));
      expect(recovered.tasks[0].changes).toEqual([expect.objectContaining({ path: "index.html", type: "added", review: "pending" })]);

      const queued = service.retryAgentTask("project_cancel", task.id)!;
      expect(queued.tasks[0]).toEqual(expect.objectContaining({ status: "queued", resumeFrom: "test", progress: 75 }));
      const validated = await runNextAgentTask(service, "project_cancel");
      expect(validated?.tasks[0]).toEqual(expect.objectContaining({ status: "awaiting-review", resumeFrom: undefined }));
      expect(validated?.tasks[0].validations?.[0]).toEqual(expect.objectContaining({ kind: "test", status: "passed" }));
      validated!.tasks[0].status = "failed";
      const recoveredAfterValidation = recoverAgentTaskChanges(service, "project_cancel", task.id)!;
      expect(recoveredAfterValidation.tasks[0]).toEqual(expect.objectContaining({ status: "awaiting-review", verificationStatus: "gaps" }));
      expect(recoveredAfterValidation.tasks[0].resumeFrom).toBeUndefined();
      expect(recoveredAfterValidation.tasks[0].failure).toBeUndefined();
      writeFileSync(join(workspace, "notes.txt"), "temporary runtime artifact\n", "utf8");
      const refreshedReview = recoverAgentTaskChanges(service, "project_cancel", task.id)!;
      expect(refreshedReview.tasks[0].changes).toEqual([
        expect.objectContaining({ path: "index.html", review: "pending" }),
        expect.objectContaining({ path: "notes.txt", review: "pending" })
      ]);
      rmSync(join(workspace, "notes.txt"));
      expect(recoverAgentTaskChanges(service, "project_cancel", task.id)?.tasks[0].changes).toEqual([
        expect.objectContaining({ path: "index.html", review: "pending" })
      ]);
      expect((await reviewAgentTaskFile(service, "project_cancel", task.id, "index.html", "accepted"))?.tasks[0].status).toBe("done");
      writeFileSync(join(workspace, "index.html"), "<!doctype html><main>updated after review</main>\n", "utf8");
      expect(recoverAgentTaskChanges(service, "project_cancel", task.id)?.tasks[0]).toEqual(expect.objectContaining({ status: "awaiting-review", progress: 95 }));
    } finally {
      if (previousCheckpointDir === undefined) delete process.env.SPECPILOT_CHECKPOINT_DIR;
      else process.env.SPECPILOT_CHECKPOINT_DIR = previousCheckpointDir;
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("does not gate a database migration task on prototype consistency", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-database-task-"));
    const workspace = join(root, "workspace");
    const command = join(root, "fixture-agent.sh");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(command, `#!/bin/sh
if [ "$1" = "--version" ]; then echo fixture-agent; exit 0; fi
if [ "$1" = "auth" ]; then echo fixture-credentials; exit 0; fi
case "$(cat "$2")" in
  *"检查当前工作区的前端实现"*) echo "prototype review should not run" >&2; exit 9 ;;
  *) printf 'migration\n' > "${join(workspace, "002_core_schema.sql")}"; echo done ;;
esac
`, "utf8");
    chmodSync(command, 0o755);
    try {
      expect(shouldReviewPrototype({ title: "T02 建立组织、用户、角色、权限和审计表，验收迁移与回滚可执行。" })).toBe(false);
      expect(shouldReviewPrototype({ title: "配置 npm scripts build、start、db:check、test，并补充 README。" })).toBe(false);
      expect(shouldReviewPrototype({ title: "T08 实现前端路由、导航、登录和响应式布局。" })).toBe(true);
      const store = new StateStore(join(root, "state.json"));
      const state = emptyState();
      const project = fixtureProject(workspace);
      project.runtimeConfig = { ...project.runtimeConfig!, testCommand: "test -f 002_core_schema.sql", lintCommand: "", typecheckCommand: "", buildCommand: "" };
      state.projects = [project];
      state.deliverables.project_cancel = [
        { id: "prototype", title: "批准原型", lines: ["登录和工作台"], version: 1, status: "approved", artifact: { kind: "html", entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<!doctype html><main>prototype</main>" }], generatedAt: new Date().toISOString() } },
        { id: "task", title: "任务包", lines: ["T02 建立组织、用户、角色、权限和审计表，验收迁移与回滚可执行。"], version: 1, status: "approved" }
      ];
      state.settings.defaultProviderId = "grok";
      state.settings.agentProfiles = state.settings.agentProfiles.map((profile) => profile.id === "grok" ? { ...profile, enabled: true, command } : { ...profile, enabled: false });
      store.write(state);
      const service = new ProjectService(store);
      const created = service.startProjectImplementation("project_cancel", "html");
      if (!created || "code" in created) throw new Error("完整项目任务创建失败");

      const result = await runNextAgentTask(service, "project_cancel");

      expect(result?.tasks[0]).toEqual(expect.objectContaining({ status: "done", verificationStatus: "gaps" }));
      expect(result?.tasks[0].prototypeReview).toBeUndefined();
      expect(result?.tasks[0].changes).toEqual([expect.objectContaining({ path: "002_core_schema.sql", review: "accepted" })]);
      expect(result?.logs.some((entry) => entry.includes("prototype review should not run"))).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("continues from the failed validation without executing the Agent twice", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-resume-validation-"));
    const workspace = join(root, "workspace");
    const command = join(root, "fixture-agent.sh");
    const evidence = join(workspace, ".specpilot", "test-evidence");
    const countFile = join(evidence, "agent-count.txt");
    // The real CLI must stay inside the existing OS write boundary, even for test evidence.
    mkdirSync(evidence, { recursive: true });
    writeFileSync(join(workspace, "index.txt"), "before\n", "utf8");
    writeFileSync(command, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo fixture-agent; exit 0; fi\nif [ "$1" = "auth" ]; then echo fixture-credentials; exit 0; fi\ncount=0\n[ -f "${countFile}" ] && count=$(cat "${countFile}")\ncount=$((count + 1))\nprintf '%s' "$count" > "${countFile}"\nprintf 'after\\n' > "${join(workspace, "index.txt")}"\necho done\n`, "utf8");
    chmodSync(command, 0o755);
    try {
      const store = new StateStore(join(root, "state.json"));
      const state = emptyState();
      const project = fixtureProject(workspace);
      project.runtimeConfig = { ...project.runtimeConfig!, testCommand: `test -f "${join(workspace, "pass.flag")}"`, lintCommand: "printf 'lint ok\\n'", typecheckCommand: "", buildCommand: "" };
      state.projects = [project];
      state.settings.defaultProviderId = "grok";
      state.settings.agentProfiles = state.settings.agentProfiles.map((profile) => profile.id === "grok" ? { ...profile, enabled: true, command } : { ...profile, enabled: false });
      store.write(state);
      const service = new ProjectService(store);
      const task = service.startAgentTask("project_cancel", "修改并验证")!.tasks[0];

      const failed = await runNextAgentTask(service, "project_cancel");
      expect(failed?.tasks[0]).toEqual(expect.objectContaining({ status: "failed", resumeFrom: "test", agent: "Grok Build", providerId: "grok", providerName: "Grok Build", startedAt: expect.any(String), finishedAt: expect.any(String), durationMs: expect.any(Number), executionStage: "test", failure: expect.objectContaining({ code: "AGENT_EXECUTION_FAILED", stage: "test", message: expect.any(String), occurredAt: expect.any(String) }) }));
      expect(new Date(failed!.tasks[0].finishedAt!).getTime()).toBeGreaterThanOrEqual(new Date(failed!.tasks[0].startedAt!).getTime());
      expect(readFileSync(countFile, "utf8")).toBe("1");
      expect(failed?.tasks[0].changes).toHaveLength(1);

      writeFileSync(join(workspace, "pass.flag"), "pass\n", "utf8");
      service.retryAgentTask("project_cancel", task.id);
      expect(service.agentStatus("project_cancel")?.tasks[0]).toEqual(expect.objectContaining({ status: "queued", failure: undefined, executionStage: undefined, deadlineAt: undefined }));
      const resumed = await runNextAgentTask(service, "project_cancel");
      expect(readFileSync(countFile, "utf8")).toBe("1");
      expect(resumed?.tasks[0]).toEqual(expect.objectContaining({ status: "awaiting-review", resumeFrom: undefined }));
      expect(resumed?.tasks[0]).toEqual(expect.objectContaining({ providerId: "grok", providerName: "Grok Build", startedAt: expect.any(String), finishedAt: expect.any(String), durationMs: expect.any(Number) }));
      expect(resumed?.tasks[0].validations?.map((validation) => [validation.kind, validation.status])).toEqual([["test", "passed"], ["lint", "passed"], ["typecheck", "skipped"], ["build", "skipped"]]);
      expect(resumed?.logs.some((entry) => entry.includes("保留 Agent 已完成的文件修改"))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("passes material purpose, source and frozen download URLs to the Agent", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-material-prompt-"));
    const workspace = join(root, "workspace");
    const command = join(root, "fixture-agent.sh");
    const evidence = join(workspace, ".specpilot", "test-evidence");
    const promptFile = join(evidence, "prompt.txt");
    const argumentsFile = join(evidence, "arguments.txt");
    const environmentFile = join(evidence, "environment.txt");
    // The real CLI must stay inside the existing OS write boundary, even for test evidence.
    mkdirSync(evidence, { recursive: true });
    writeFileSync(join(workspace, "index.js"), "console.log('fixture');\n", "utf8");
    writeFileSync(command, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo fixture-agent; exit 0; fi\nif [ "$1" = "auth" ]; then echo fixture-credentials; exit 0; fi\ncat "$2" >> "${promptFile}"\nprintf '%s\\n' "$@" >> "${argumentsFile}"\nprintf '%s\\n%s\\n' "\${CODEX_THREAD_ID-}" "\${CODEX_INTERNAL_ORIGINATOR_OVERRIDE-}" > "${environmentFile}"\ncase "$(cat "$2")" in\n  *"检查当前工作区的前端实现"*) printf '%s\\n' '{"overall":"passed","checks":{"structure":{"status":"passed","evidence":["页面结构匹配"],"issues":[]},"interactions":{"status":"passed","evidence":["核心操作存在"],"issues":[]},"states":{"status":"passed","evidence":["关键状态存在"],"issues":[]}},"evidence":["实现与原型一致"],"issues":[],"recommendations":[]}' ;;\n  *) echo done ;;\nesac\n`, "utf8");
    chmodSync(command, 0o755);
    const previousThreadId = process.env.CODEX_THREAD_ID;
    const previousOriginator = process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE;
    process.env.CODEX_THREAD_ID = "desktop-thread";
    process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE = "Codex Desktop";
    try {
      const store = new StateStore(join(root, "state.json"));
      const state = emptyState();
      state.projects = [fixtureProject(workspace)];
      state.deliverables.project_cancel = [
        { id: "prototype", title: "已批准原型", lines: ["真实原型"], version: 4, status: "approved", artifact: { kind: "html", entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<!doctype html><html><body><main>approved prototype</main></body></html>" }], generatedAt: new Date().toISOString() } },
        { id: "task", title: "已批准任务包", lines: ["读取素材语义"], version: 2, status: "approved" }
      ];
      state.settings.defaultProviderId = "grok";
      state.settings.agentRouting = { ...state.settings.agentRouting, execution: { providerId: "grok", model: "coding-cli" } };
      state.settings.agentProfiles = state.settings.agentProfiles.map((profile) => profile.id === "grok" ? { ...profile, enabled: true, command } : { ...profile, enabled: false });
      store.write(state);
      const service = new ProjectService(store);
      const project = service.addProjectMaterial("project_cancel", { type: "document", purpose: "reference", sourceKind: "link", sourceUrl: "https://example.com/inspiration", label: "风格参考", name: "风格参考", content: "只参考布局" })!;
      const materialId = project.materials[0].id!;
      const created = service.createAgentTasksFromDeliverable("project_cancel", "task", [materialId], "react");
      if (!created || "code" in created) throw new Error("任务创建失败");

      await runNextAgentTask(service, "project_cancel");

      const prompt = readFileSync(promptFile, "utf8");
      expect(prompt.startsWith(secureCodingInstructions())).toBe(true);
      expect(prompt.split(secureCodingInstructions())).toHaveLength(2);
      expect(prompt).toContain('"purpose":"reference"');
      expect(prompt).toContain('"sourceKind":"link"');
      expect(prompt).toContain(`/agent/tasks/${service.agentStatus("project_cancel")!.tasks[0].id}/materials/${materialId}/download`);
      expect(prompt).toContain("reference 只能提取风格、布局或交互方向");
      expect(prompt).toContain('"prototype":{"version":4');
      expect(prompt).toContain("prototype/files/index.html");
      expect(prompt).not.toContain("approved prototype");
      expect(prompt).toContain("冻结资料目录（只读）");
      expect(prompt).toContain("目标前端技术栈：React");
      expect(prompt).toContain('"implementationTarget":"react"');
      expect(readFileSync(argumentsFile, "utf8")).toContain("--model");
      expect(readFileSync(argumentsFile, "utf8")).toContain("coding-cli");
      expect(prompt).toContain("Stage: implementation");
      expect(prompt).toContain("# Full-stack implementation");
      expect(existsSync(join(workspace, ".specpilot", "skills", "fullstack-implementation", "SKILL.md"))).toBe(true);
      expect(readFileSync(environmentFile, "utf8")).toBe("\n\n");
    } finally {
      if (previousThreadId === undefined) delete process.env.CODEX_THREAD_ID;
      else process.env.CODEX_THREAD_ID = previousThreadId;
      if (previousOriginator === undefined) delete process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE;
      else process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE = previousOriginator;
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("stops a running provider process and records a cancelled task", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-cancel-"));
    const workspace = join(root, "workspace");
    const command = join(root, "fixture-agent.sh");
    const checkpointDir = join(root, "checkpoints");
    writeFileSync(command, "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo fixture-agent; exit 0; fi\nif [ \"$1\" = \"auth\" ]; then echo fixture-credentials; exit 0; fi\nsleep 10\n", "utf8");
    chmodSync(command, 0o755);
    writeFileSync(join(root, "workspace-file.txt"), "workspace", "utf8");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "index.js"), "console.log('fixture');\n", "utf8");
    const previousCheckpointDir = process.env.SPECPILOT_CHECKPOINT_DIR;
    process.env.SPECPILOT_CHECKPOINT_DIR = checkpointDir;
    try {
      const store = new StateStore(join(root, "state.json"));
      const state = emptyState();
      state.projects = [fixtureProject(workspace)];
      state.settings.defaultProviderId = "grok";
      state.settings.agentProfiles = state.settings.agentProfiles.map((profile) => profile.id === "grok" ? { ...profile, enabled: true, command } : { ...profile, enabled: false });
      store.write(state);
      const service = new ProjectService(store);
      service.startAgentTask("project_cancel", "执行一个会被停止的任务");
      const taskId = service.agentStatus("project_cancel")!.tasks[0].id;
      const running = runNextAgentTask(service, "project_cancel");
      for (let attempt = 0; attempt < 500; attempt += 1) {
        if (service.agentStatus("project_cancel")!.tasks[0].process?.pid) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(service.agentStatus("project_cancel")!.tasks[0].status).toBe("running");
      expect(service.agentStatus("project_cancel")!.tasks[0].process?.pid).toBeGreaterThan(1);
      service.cancelAgentTask("project_cancel", taskId);
      expect(requestAgentCancellation("project_cancel", taskId)).toBe(true);
      await running;
      expect(service.agentStatus("project_cancel")!.tasks[0].status).toBe("cancelled");
      expect(service.agentStatus("project_cancel")!.tasks[0].detail).toBe("用户已取消执行");
      expect(service.agentStatus("project_cancel")!.tasks[0]).toEqual(expect.objectContaining({ providerId: "grok", providerName: "Grok Build", startedAt: expect.any(String), finishedAt: expect.any(String), durationMs: expect.any(Number) }));
    } finally {
      if (previousCheckpointDir === undefined) delete process.env.SPECPILOT_CHECKPOINT_DIR;
      else process.env.SPECPILOT_CHECKPOINT_DIR = previousCheckpointDir;
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    { previous: "failed", validationFails: false, cancel: false, expectedReviews: 1 },
    { previous: "passed", validationFails: false, cancel: false, expectedReviews: 0 },
    { previous: "failed", validationFails: true, cancel: false, expectedReviews: 0 },
    { previous: "failed", validationFails: false, cancel: true, expectedReviews: 0 }
  ] as const)("resumes retained changes with $previous review, validation failure=$validationFails, cancellation=$cancel", async ({ previous, validationFails, cancel, expectedReviews }) => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-failed-review-resume-"));
    const workspace = join(root, "workspace");
    const command = join(root, "review-only.sh");
    mkdirSync(workspace, { recursive: true });
    const check = { status: "passed" as const, evidence: ["current candidate checked"], issues: [] as string[] };
    const freshReview = { overall: "passed" as const, checks: { structure: check, interactions: check, states: check }, evidence: ["repaired candidate"], issues: [] as string[], recommendations: [] as string[] };
    writeFileSync(command, `#!/bin/sh
if [ "$1" = "--version" ]; then echo fixture-agent; exit 0; fi
if [ "$1" = "auth" ]; then echo fixture-credentials; exit 0; fi
case "$(cat "$2")" in
  *"检查当前工作区的前端实现"*) printf '%s\\n' '${JSON.stringify(freshReview)}' ;;
  *) echo unexpected-implementation >&2; exit 9 ;;
esac
`);
    chmodSync(command, 0o755);
    // Instrument the host, since the real review CLI runs inside a read-only boundary.
    const reviewSpy = vi.spyOn(providerRuntime, "reviewPrototypeWithProvider");
    try {
      const store = new StateStore(join(root, "state.json"));
      const state = emptyState();
      const project = fixtureProject(workspace);
      project.runtimeConfig = { ...project.runtimeConfig!, testCommand: validationFails ? "exit 1" : "test -f index.html", buildCommand: "" };
      state.projects = [project];
      state.settings.defaultProviderId = "grok";
      state.settings.agentProfiles = state.settings.agentProfiles.map(profile => ({ ...profile, enabled: profile.id === "grok", ...(profile.id === "grok" ? { command } : {}) }));
      store.write(state);
      const service = new ProjectService(store);
      const task = service.startAgentTask(project.id, "前端原型修复")!.tasks[0];
      const checkpoint = createWorkspaceCheckpoint(project.id, workspace);
      writeFileSync(join(workspace, "index.html"), "retained repaired candidate");
      const oldReview = { ...freshReview, overall: previous, checkedAt: "2026-01-01T00:00:00.000Z", providerId: "grok", providerName: "Grok Build", evidence: ["historical candidate".repeat(500)], issues: previous === "failed" ? ["old failure"] : [] } as const;
      Object.assign(task, { status: "failed", resumeFrom: "test", checkpointId: checkpoint.id, workspacePath: workspace, prototypeArtifact: { kind: "html", entryPath: "index.html", files: [], generatedAt: oldReview.checkedAt }, prototypeReview: oldReview, changes: inspectWorkspaceChanges(project.id, checkpoint.id, workspace).map(change => ({ ...change, review: "pending" })) });
      service.updateAgentState(project.id, service.agentStatus(project.id)!);
      service.retryAgentTask(project.id, task.id);
      let releaseReview: (() => void) | undefined;
      let reviewStarted: Promise<void> | undefined;
      if (cancel) {
        let markStarted!: () => void;
        reviewStarted = new Promise(resolve => { markStarted = resolve; });
        const gate = new Promise<void>(resolve => { releaseReview = resolve; });
        reviewSpy.mockImplementation(async () => {
          markStarted();
          await gate; // Simulate a Provider returning success after cancellation.
          return { ...oldReview, overall: "passed", evidence: ["late result"] };
        });
      }
      const running = runNextAgentTask(service, project.id);
      if (cancel) {
        await reviewStarted;
        service.cancelAgentTask(project.id, task.id);
        expect(requestAgentCancellation(project.id, task.id)).toBe(true);
        releaseReview!();
      }
      const result = await running;
      const current = result!.tasks.find(item => item.id === task.id)!;
      expect(reviewSpy).toHaveBeenCalledTimes(cancel ? 1 : expectedReviews);
      expect(readFileSync(join(workspace, "index.html"), "utf8")).toBe("retained repaired candidate");
      expect(current.checkpointId).toBe(checkpoint.id);
      expect(current.status).toBe(cancel ? "cancelled" : validationFails ? "failed" : "awaiting-review");
      if (expectedReviews) {
        expect(current.prototypeReview).toMatchObject({ overall: "passed", evidence: ["repaired candidate"] });
        const archived = result!.logs.filter(entry => entry.includes(`历史原型一致性评审 ${task.id} (`));
        expect(archived.length).toBeGreaterThan(1);
        expect(JSON.parse(archived.map(entry => entry.slice(entry.indexOf("): ") + 3)).join(""))).toEqual(oldReview);
      } else expect(current.prototypeReview).toEqual(oldReview);
    } finally { reviewSpy?.mockRestore(); rmSync(root, { recursive: true, force: true }); }
  });

  it("checks the implemented frontend against the frozen prototype before completing file review", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-prototype-review-"));
    const workspace = join(root, "workspace");
    const command = join(root, "fixture-agent.sh");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "index.html"), "before\n", "utf8");
    writeFileSync(command, `#!/bin/sh
if [ "$1" = "--version" ]; then echo fixture-agent; exit 0; fi
if [ "$1" = "auth" ]; then echo fixture-credentials; exit 0; fi
case "$(cat "$2")" in
  *"检查当前工作区的前端实现"*) printf '%s\n' '{"overall":{"status":"failed","evidence":["总体不一致"],"issues":["核心交互与批准原型不一致"]},"checks":{"structure":{"status":"passed","evidence":["主页面已存在"]},"interactions":{"status":"failed","evidence":["没有找到重新挑战操作"],"issues":["缺少重新挑战按钮"]},"states":{"status":"attention","evidence":["存在默认状态"]}},"recommendations":["补齐重新挑战和通关反馈"]}' ;;
  *) printf 'after implementation\n' > "${join(workspace, "index.html")}"; echo done ;;
esac
`, "utf8");
    chmodSync(command, 0o755);
    try {
      const store = new StateStore(join(root, "state.json"));
      const state = emptyState();
      state.projects = [fixtureProject(workspace)];
      state.deliverables.project_cancel = [
        { id: "prototype", title: "批准原型", lines: ["重新挑战和通关反馈"], version: 2, status: "approved", artifact: { kind: "html", entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<!doctype html><html><body><button>重新挑战</button><p>通关</p></body></html>" }], generatedAt: new Date().toISOString() } },
        { id: "task", title: "任务包", lines: ["实现批准原型"], version: 1, status: "approved" }
      ];
      state.settings.defaultProviderId = "grok";
      state.settings.agentProfiles = state.settings.agentProfiles.map((profile) => profile.id === "grok" ? { ...profile, enabled: true, command } : { ...profile, enabled: false });
      store.write(state);
      const service = new ProjectService(store);
      const created = service.createAgentTasksFromDeliverable("project_cancel", "task");
      if (!created || "code" in created) throw new Error("任务创建失败");

      const executed = await runNextAgentTask(service, "project_cancel");
      const task = executed!.tasks[0];
      expect(task).toEqual(expect.objectContaining({ status: "awaiting-review", sourcePrototypeVersion: 2, prototypeReview: expect.objectContaining({ overall: "failed", providerName: "Grok Build" }) }));
      expect(task.prototypeReview?.checks.structure.issues).toEqual([]);
      expect(task.prototypeReview?.evidence).toEqual(expect.arrayContaining(["主页面已存在"]));
      expect(task.prototypeReview?.issues).toEqual(["核心交互与批准原型不一致"]);
      expect(task.prototypeReview?.checks.interactions).toEqual(expect.objectContaining({ status: "failed", issues: ["缺少重新挑战按钮"] }));
      expect(executed?.logs.some((entry) => entry.includes("原型一致性检查：失败"))).toBe(true);

      const reviewed = await reviewAgentTaskFile(service, "project_cancel", task.id, "index.html", "accepted");
      expect(reviewed?.tasks[0]).toEqual(expect.objectContaining({ status: "failed", resumeFrom: "implementation", detail: "文件已审阅，但原型一致性检查失败，需要重新执行任务" }));
      const retried = service.retryAgentTask("project_cancel", task.id);
      expect(retried?.tasks[0]).toEqual(expect.objectContaining({ status: "queued", prototypeReview: undefined }));
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("accepts one changed file, rejects another and leaves the task ready to rerun", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-review-"));
    const workspace = join(root, "workspace");
    const checkpointDir = join(root, "checkpoints");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "accepted.txt"), "before accepted\n", "utf8");
    writeFileSync(join(workspace, "rejected.txt"), "before rejected\n", "utf8");
    const previousCheckpointDir = process.env.SPECPILOT_CHECKPOINT_DIR;
    process.env.SPECPILOT_CHECKPOINT_DIR = checkpointDir;
    try {
      const store = new StateStore(join(root, "state.json"));
      const state = emptyState();
      const project = fixtureProject(workspace);
      project.runtimeConfig = { ...project.runtimeConfig!, testCommand: "printf 'Tests: 2\\n'", lintCommand: "printf 'lint ok\\n'", typecheckCommand: "printf 'typecheck ok\\n'", buildCommand: "printf 'build ok\\n'" };
      state.projects = [project];
      state.deliverables.project_cancel = [{ id: "task", title: "任务包", lines: ["修改两个文件"], version: 1, status: "approved" }];
      store.write(state);
      const service = new ProjectService(store);
      const created = service.createAgentTasksFromDeliverable("project_cancel", "task");
      if (!created || "code" in created) throw new Error("任务创建失败");
      const task = created.state.tasks[0];
      const checkpoint = createWorkspaceCheckpoint("project_cancel", workspace);
      writeFileSync(join(workspace, "accepted.txt"), "after accepted\n", "utf8");
      writeFileSync(join(workspace, "rejected.txt"), "after rejected\n", "utf8");
      task.status = "awaiting-review";
      task.progress = 95;
      task.checkpointId = checkpoint.id;
      task.workspacePath = workspace;
      task.changes = inspectWorkspaceChanges("project_cancel", checkpoint.id, workspace).map((change) => ({ ...change, review: "pending" }));
      created.state.rollback = { version: checkpoint.id, checkpointId: checkpoint.id, workspacePath: workspace, checkedAt: "now", canRollback: true };
      created.state.changes = structuredClone(task.changes);
      service.updateAgentState("project_cancel", created.state);

      expect((await reviewAgentTaskFile(service, "project_cancel", task.id, "accepted.txt", "accepted"))?.tasks[0].status).toBe("awaiting-review");
      const reviewed = await reviewAgentTaskFile(service, "project_cancel", task.id, "rejected.txt", "rejected");
      expect(reviewed?.tasks[0]).toEqual(expect.objectContaining({ status: "failed", progress: 100, resumeFrom: "implementation", detail: "部分文件已拒绝，需要重新执行任务" }));
      expect(reviewed?.tasks[0].validations?.map((validation) => [validation.kind, validation.status])).toEqual([["test", "passed"], ["lint", "passed"], ["typecheck", "passed"], ["build", "passed"]]);
      expect(reviewed?.tasks[0].tests?.passed).toBe(2);
      expect(readFileSync(join(workspace, "accepted.txt"), "utf8")).toBe("after accepted\n");
      expect(readFileSync(join(workspace, "rejected.txt"), "utf8")).toBe("before rejected\n");
      expect(service.getDeliverables("project_cancel")?.[0].executionStatus).toBe("blocked");
      const retried = service.retryAgentTask("project_cancel", task.id);
      expect(retried?.tasks[0]).toEqual(expect.objectContaining({ status: "queued", resumeFrom: "implementation", progress: 0 }));
      expect(retried?.tasks[0].checkpointId).not.toBe(checkpoint.id);
      expect(readFileSync(join(workspace, "accepted.txt"), "utf8")).toBe("after accepted\n");
      expect(readFileSync(join(workspace, "rejected.txt"), "utf8")).toBe("before rejected\n");
    } finally {
      if (previousCheckpointDir === undefined) delete process.env.SPECPILOT_CHECKPOINT_DIR;
      else process.env.SPECPILOT_CHECKPOINT_DIR = previousCheckpointDir;
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rolls back a completed task and synchronizes the task package to a blocked state", () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-completed-rollback-"));
    const workspace = join(root, "workspace");
    const checkpointDir = join(root, "checkpoints");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "result.txt"), "before\n", "utf8");
    const previousCheckpointDir = process.env.SPECPILOT_CHECKPOINT_DIR;
    process.env.SPECPILOT_CHECKPOINT_DIR = checkpointDir;
    try {
      const store = new StateStore(join(root, "state.json"));
      const state = emptyState();
      state.projects = [fixtureProject(workspace)];
      state.deliverables.project_cancel = [{ id: "task", title: "任务包", lines: ["实现结果"], version: 1, status: "approved", linkedTaskIds: ["task_done"], executionStatus: "completed" }];
      const checkpoint = createWorkspaceCheckpoint("project_cancel", workspace);
      writeFileSync(join(workspace, "result.txt"), "after\n", "utf8");
      state.agents.project_cancel = {
        projectId: "project_cancel",
        tasks: [{ id: "task_done", title: "实现结果", agent: "Grok Build", status: "done", progress: 100, detail: "文件变更已全部审阅，任务完成", checkpointId: checkpoint.id, workspacePath: workspace, changes: [{ path: "result.txt", type: "modified", binary: false, diff: "+after", review: "accepted" }], validations: [{ kind: "test", command: "test result", status: "passed", output: ["passed"] }], tests: { passed: 1, failed: 0, skipped: 0, coverage: 0 } }],
        timeline: [], logs: [], tests: { passed: 1, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: checkpoint.id, checkpointId: checkpoint.id, workspacePath: workspace, checkedAt: "now", canRollback: true }
      };
      store.write(state);
      const service = new ProjectService(store);

      const rolledBack = rollbackAgentWorkspace(service, "project_cancel")!;
      expect(readFileSync(join(workspace, "result.txt"), "utf8")).toBe("before\n");
      expect(rolledBack.tasks[0]).toEqual(expect.objectContaining({ status: "cancelled", resumeFrom: "implementation", progress: 100, detail: "工作区已恢复到执行前状态，可重新执行任务" }));
      expect(rolledBack.tasks[0].changes?.[0].review).toBe("rejected");
      expect(rolledBack.tasks[0].validations).toBeUndefined();
      expect(rolledBack.tasks[0].tests).toBeUndefined();
      expect(rolledBack.validations).toEqual([]);
      expect(rolledBack.tests).toEqual({ passed: 0, failed: 0, skipped: 0, coverage: 0 });
      expect(rolledBack.rollback.canRollback).toBe(false);
      expect(service.getDeliverables("project_cancel")?.[0].executionStatus).toBe("blocked");
      expect(service.retryAgentTask("project_cancel", "task_done")?.tasks[0]).toEqual(expect.objectContaining({ status: "queued", progress: 0 }));
    } finally {
      if (previousCheckpointDir === undefined) delete process.env.SPECPILOT_CHECKPOINT_DIR;
      else process.env.SPECPILOT_CHECKPOINT_DIR = previousCheckpointDir;
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("acceptance criterion validation", () => {
  const criteria = ["搜索交互测试已通过", "项目配置的测试和构建命令通过"];

  it("uses explicit markers for requirements and automatic mapping only for process checks", () => {
    expect(coveredAcceptanceCriterionIds("[AC-01] search works", "test", criteria)).toEqual(["AC-01", "AC-02"]);
    expect(coveredAcceptanceCriterionIds("search tests passed", "test", criteria)).toEqual(["AC-02"]);
    expect(coveredAcceptanceCriterionIds("build passed", "build", criteria)).toEqual(["AC-02"]);
  });

  it("honors task-qualified evidence instead of borrowing identical AC numbers from another task", () => {
    const requirements = ["保存失败保留输入", "有效输入完成提交"];
    expect(coveredAcceptanceCriterionIds("[task_current:AC-01] passed", "test", requirements, "task_current")).toEqual(["AC-01"]);
    expect(coveredAcceptanceCriterionIds("[task_other:AC-01] passed", "test", requirements, "task_current")).toEqual([]);
    expect(coveredAcceptanceCriterionIds("[AC-01] passed [task_other:AC-01] evidence", "test", requirements, "task_current")).toEqual([]);
    expect(coveredAcceptanceCriterionIds("[task_other:AC-01] [task_current:ac-02] [AC-99]", "test", requirements, "task_current")).toEqual(["AC-02"]);
    expect(coveredAcceptanceCriterionIds("[task_current:AC-01] [AC-02]", "test", requirements, "task_current")).toEqual(["AC-01", "AC-02"]);
    expect(coveredAcceptanceCriterionIds("[task_other:AC-01]", "test", requirements)).toEqual([]);
  });

  it("attributes typed evidence only from current task-qualified markers", () => {
    const requirements = ["API 可用", "SQLite 持久化"];
    expect(coveredAcceptanceEvidence("[task_current:AC-01:api] [task_current:AC-02:database] [task_other:AC-01:api] [task_current:AC-99:page]", requirements, "task_current")).toEqual([
      { criterionId: "AC-01", evidenceKinds: ["api"] },
      { criterionId: "AC-02", evidenceKinds: ["database"] }
    ]);
    expect(coveredAcceptanceEvidence("API and database tests passed [AC-01]", requirements, "task_current")).toEqual([]);
  });

  it("attributes task-local typed evidence to the current validation task", () => {
    const requirements = ["页面可访问", "API 可用", "SQLite 持久化"];
    const output = requirements.map((requirement, index) => `[specpilot:AC-0${index + 1}:${["page", "api", "database"][index]}:${acceptanceCriterionFingerprint(requirement)}]`).join(" ");

    expect(coveredAcceptanceCriterionIds(output, "test", requirements, "task_current")).toEqual(["AC-01", "AC-02", "AC-03"]);
    expect(coveredAcceptanceEvidence(output, requirements, "task_current")).toEqual([
      { criterionId: "AC-01", evidenceKinds: ["page"] },
      { criterionId: "AC-02", evidenceKinds: ["api"] },
      { criterionId: "AC-03", evidenceKinds: ["database"] }
    ]);
    expect(coveredAcceptanceCriterionIds(output, "test", requirements)).toEqual([]);
    expect(coveredAcceptanceEvidence(output, requirements)).toEqual([]);
  });

  it("counts task-local test markers as criterion validation without treating them as runtime evidence", () => {
    const requirements = ["保持已批准技术栈", "页面可访问"];
    const output = `[specpilot:AC-01:test:${acceptanceCriterionFingerprint(requirements[0])}] [specpilot:AC-02:browser:${acceptanceCriterionFingerprint(requirements[1])}]`;

    expect(coveredAcceptanceCriterionIds(output, "test", requirements, "task_current")).toEqual(["AC-01", "AC-02"]);
    expect(coveredAcceptanceEvidence(output, requirements, "task_current")).toEqual([{ criterionId: "AC-02", evidenceKinds: ["browser"] }]);
  });

  it("rejects invalid task-local markers and deduplicates local and qualified evidence", () => {
    const requirements = ["API 可用"];
    const fingerprint = acceptanceCriterionFingerprint(requirements[0]);
    const output = `[specpilot:AC-01:api:${fingerprint}] [task_current:AC-01:api] [specpilot:AC-01:cache:${fingerprint}] [specpilot:AC-01:page:deadbeef] [specpilot:AC-99:page:${fingerprint}] [task_other:AC-01:database]`;

    expect(coveredAcceptanceCriterionIds(output, "test", requirements, "task_current")).toEqual(["AC-01"]);
    expect(coveredAcceptanceEvidence(output, requirements, "task_current")).toEqual([
      { criterionId: "AC-01", evidenceKinds: ["api"] }
    ]);
    expect(coveredAcceptanceCriterionIds(`[specpilot:AC-01:cache:${fingerprint}]`, "test", requirements, "task_current")).toEqual([]);
    expect(coveredAcceptanceEvidence(`[specpilot:AC-01:cache:${fingerprint}]`, requirements, "task_current")).toEqual([]);
    expect(coveredAcceptanceCriterionIds(`[specpilot:AC-01:api:${acceptanceCriterionFingerprint("不同任务的 API 标准")}]`, "test", requirements, "task_current")).toEqual([]);
  });

  it("uses typed test evidence to satisfy the frozen acceptance matrix", () => {
    const validation = {
      kind: "test" as const,
      command: "npm test",
      status: "passed" as const,
      output: ["[task_current:AC-01:api] [task_current:AC-01:database]"],
      acceptanceCriterionIds: ["AC-01"],
      acceptanceEvidence: [{ criterionId: "AC-01", evidenceKinds: ["api" as const, "database" as const] }]
    };
    expect(verificationStatus([validation], undefined, ["API 写入 SQLite"], [{ criterionId: "AC-01", requiredEvidenceKinds: ["test", "api", "database"] }])).toBe("passed");
  });

  it("does not count a passed runtime check's declared criterion reference without explicit evidence", () => {
    const validation = { kind: "test" as const, command: "specpilot browser-check task_current", status: "passed" as const, output: ["browser passed"], acceptanceCriterionIds: ["AC-01"] };
    const runtime = { taskId: "task_current", results: [{ kind: "page" as const, label: "页面", status: "passed" as const, target: "/", message: "HTTP 200", startedAt: "now", finishedAt: "now", durationMs: 1, expectedAcceptanceCriterionRefs: ["task_current:AC-01"] }] };
    expect(verificationStatus([validation], undefined, ["页面入口可访问"], [{ criterionId: "AC-01", requiredEvidenceKinds: ["test", "page", "browser"] }], runtime)).toBe("gaps");
    expect(verificationStatus([validation], undefined, ["页面入口可访问"], [{ criterionId: "AC-01", requiredEvidenceKinds: ["test", "page", "browser"] }], {
      taskId: "task_current",
      results: [{ ...runtime.results[0], acceptanceCriterionRefs: ["task_current:AC-01"] }]
    })).toBe("passed");
  });

  it("keeps missing, skipped and failed evidence out of the passed state", () => {
    expect(verificationStatus([{ kind: "test", command: "playwright test", status: "passed", output: ["chromium passed"], acceptanceCriterionIds: ["AC-01", "AC-02"] }], undefined, criteria)).toBe("passed");
    expect(verificationStatus([{ kind: "test", command: "test", status: "passed", output: [], acceptanceCriterionIds: ["AC-02"] }], undefined, criteria)).toBe("gaps");
    expect(verificationStatus([{ kind: "test", command: "", status: "skipped", output: [] }], undefined, criteria)).toBe("gaps");
    expect(verificationStatus([{ kind: "test", command: "test", status: "failed", output: [] }], undefined, criteria)).toBe("failed");
    expect(verificationStatus([{ kind: "test", command: "playwright test", status: "passed", output: ["chromium passed"], acceptanceCriterionIds: ["AC-01"] }], undefined, ["首页页面可运行"])).toBe("gaps");
  });

  it("keeps non-blocking prototype review attention separate from acceptance evidence", () => {
    const validations = [{ kind: "test" as const, command: "playwright test", status: "passed" as const, output: ["chromium passed"], acceptanceCriterionIds: ["AC-01"] }];
    const matrix: AgentTaskAcceptanceEvidenceMatrixItem[] = [{ criterionId: "AC-01", requiredEvidenceKinds: ["test"] }];

    expect(verificationStatus(validations, "attention", ["实现并验证页面交互"], matrix)).toBe("passed");
    expect(verificationStatus(validations, "failed", ["实现并验证页面交互"], matrix)).toBe("failed");
    expect(verificationStatus([], "attention", ["实现并验证页面交互"], matrix)).toBe("gaps");
  });

  it("uses the frozen task evidence matrix instead of re-deriving requirement scope from text", () => {
    const validations = [{ kind: "test" as const, command: "node test", status: "passed" as const, output: ["[AC-01] passed"], acceptanceCriterionIds: ["AC-01"] }];
    expect(verificationStatus(validations, undefined, ["实现首页页面和交互"], [{ criterionId: "AC-01", requiredEvidenceKinds: ["test"] }])).toBe("passed");
    expect(verificationStatus(validations, undefined, ["实现首页页面和交互"], [{ criterionId: "AC-01", requiredEvidenceKinds: ["test", "browser"] }])).toBe("gaps");
  });

  it("does not report optional unconfigured checks as gaps", () => {
    const validations = [
      { kind: "test" as const, command: "npm test", status: "passed" as const, output: ["[AC-01] passed"], acceptanceCriterionIds: ["AC-01"] },
      { kind: "lint" as const, command: "", status: "skipped" as const, output: [] },
      { kind: "typecheck" as const, command: "", status: "skipped" as const, output: [] }
    ];
    expect(verificationStatus(validations, undefined, ["实现首页页面和交互"], [{ criterionId: "AC-01", requiredEvidenceKinds: ["test"] }])).toBe("passed");
  });

  it("uses scoped runtime checks as API evidence without inferring from test log text", () => {
    const validations = [
      { kind: "test" as const, command: "npm test", status: "passed" as const, output: [], acceptanceCriterionIds: ["AC-01"] },
      { kind: "test" as const, command: "specpilot browser-check task_runtime", status: "passed" as const, output: ["[browser] passed"], acceptanceCriterionIds: ["AC-01"] }
    ];
    const criteria = ["实现页面与 API 交互"];
    const matrix: AgentTaskAcceptanceEvidenceMatrixItem[] = [{ criterionId: "AC-01", requiredEvidenceKinds: ["test", "browser", "api"] }];
    expect(verificationStatus(validations, undefined, criteria, matrix)).toBe("gaps");
    expect(verificationStatus(validations, undefined, criteria, matrix, {
      taskId: "task_runtime",
      results: [{ kind: "api", label: "接口检查", status: "passed", target: "/api/health", message: "HTTP 200", startedAt: "2026-09-15T00:00:00.000Z", finishedAt: "2026-09-15T00:00:01.000Z", durationMs: 1000, acceptanceCriterionRefs: ["task_runtime:AC-01"] }]
    })).toBe("passed");
  });

  it("records failed task validation into .specpilot/repair-ledger.json without polluting workspace changes and injects it into retry prompts", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-task-repair-ledger-"));
    const workspace = join(root, "workspace");
    const command = join(root, "fixture-agent.sh");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "app.js"), "export const ok = false;\n", "utf8");
    writeFileSync(
      command,
      "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo fixture-agent; exit 0; fi\nif [ \"$1\" = \"auth\" ]; then echo fixture-credentials; exit 0; fi\nprintf 'export const ok = 1;\\n' > app.js\necho done\n",
      "utf8"
    );
    chmodSync(command, 0o755);
    try {
      const store = new StateStore(join(root, "state.json"));
      const state = emptyState();
      const project = fixtureProject(workspace);
      project.runtimeConfig = {
        ...project.runtimeConfig!,
        testCommand: "printf 'AssertionError: expected ok to be true\\n' >&2; exit 1"
      };
      state.projects = [project];
      state.settings.defaultProviderId = "grok";
      state.settings.agentProfiles = state.settings.agentProfiles.map((profile) =>
        profile.id === "grok" ? { ...profile, enabled: true, command } : { ...profile, enabled: false }
      );
      store.write(state);
      const service = new ProjectService(store);
      service.startAgentTask("project_cancel", "修复状态导出");
      const afterFail = await runNextAgentTask(service, "project_cancel");
      const failedTask = afterFail!.tasks[0];
      expect(failedTask.status).toBe("failed");
      expect(failedTask.changes?.map((change) => change.path)).toEqual(["app.js"]);

      const ledger = readRepairLedger(taskRepairLedgerPath(workspace));
      expect(ledger.entries).toHaveLength(1);
      expect(ledger.entries[0]).toMatchObject({
        attempt: 1,
        stage: "task-validation",
        taskId: failedTask.id,
        modifiedFiles: ["app.js"]
      });
      expect(ledger.entries[0].summary).toContain("AssertionError: expected ok to be true");

      const retryPrompt = implementationPrompt(project, failedTask, workspace);
      expect(retryPrompt).toContain("历史失败记忆（repair-ledger.json");
      expect(retryPrompt).toContain("app.js");
      expect(retryPrompt).toContain("AssertionError: expected ok to be true");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("records evolution sample and distills rule proposals when task completes after multi-attempt repair", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-evolution-task-"));
    const previousCwd = process.cwd();
    const workspace = join(root, "workspace");
    const command = join(root, "fixture-agent.sh");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "index.mjs"), "export const createRateLimiter = () => ({});\n", "utf8");
    writeFileSync(
      command,
      `#!/bin/sh
if [ "$1" = "--version" ]; then echo fixture-agent; exit 0; fi
if [ "$1" = "auth" ]; then echo fixture-credentials; exit 0; fi
printf 'export const createRateLimiter = () => ({});\\n' > "${join(workspace, "index.mjs")}"
echo done
`,
      "utf8"
    );
    chmodSync(command, 0o755);

    // Distillation defaults to .specpilot/evolution. Isolate this integration
    // test from other workers and from the developer's real experience store.
    process.chdir(root);
    try {
      const store = new StateStore(join(root, "state.json"));
      const state = emptyState();
      const project = fixtureProject(workspace);
      project.runtimeConfig = {
        ...project.runtimeConfig!,
        testCommand: "node --test index.test.mjs",
        buildCommand: "node --check index.mjs"
      };
      state.projects = [project];
      state.settings.defaultProviderId = "grok";
      state.settings.agentProfiles = state.settings.agentProfiles.map((profile) =>
        profile.id === "grok" ? { ...profile, enabled: true, command } : { ...profile, enabled: false }
      );
      store.write(state);
      const service = new ProjectService(store);
      service.startAgentTask("project_cancel", "测试高代价修复样本采集");
      const task = service.agentStatus("project_cancel")!.tasks[0];
      writeFileSync(join(workspace, "index.test.mjs"), 'import{test}from"node:test";import assert from"node:assert/strict";import{createRateLimiter}from"./index.mjs";test("[AC-01] exported module callable",()=>{assert.equal(typeof createRateLimiter,"function");assert.deepEqual(createRateLimiter(),{})});');

      // Simulate 2 previous failed repair attempts in taskRepairLedgerPath
      appendRepairLedgerEntry(taskRepairLedgerPath(workspace), {
        stage: "task-validation",
        taskId: task.id,
        code: "TEST_FAILED",
        summary: "SyntaxError: Cannot find module or ESM exports missing createRateLimiter",
        modifiedFiles: ["index.mjs"]
      });
      appendRepairLedgerEntry(taskRepairLedgerPath(workspace), {
        stage: "task-validation",
        taskId: task.id,
        code: "TEST_FAILED",
        summary: "SyntaxError: ESM exports missing createRateLimiter",
        modifiedFiles: ["index.mjs"]
      });
      appendRepairLedgerEntry(taskRepairLedgerPath(workspace), { stage: "task-validation", taskId: "unrelated-task", code: "TEST_FAILED", summary: "Different task must not contaminate this sample", modifiedFiles: ["other.mjs"] });
      // Rule distillation requires recurrence across independent projects.
      recordEvolutionSample(evolutionSamplesPath(), {
        projectId: "independent-evolution-project",
        projectName: "独立样本",
        targetKind: "task",
        targetIdentifier: "independent-task",
        source: "multi-attempt-repair",
        repairAttempts: 2,
        initialErrors: ["SyntaxError: ESM exports missing createRateLimiter"],
        resolvedDiffSummary: ["index.mjs"],
        context: { skillName: "fullstack-implementation" }
      });

      const afterRun = await runNextAgentTask(service, "project_cancel");
      const doneTask = afterRun!.tasks[0];
      expect(doneTask.status).toBe("done");
      expect(doneTask.verificationStatus).toBe("passed");
      expect(doneTask.appliedEvolutionRules).toEqual([]);
      expect(readEvolutionBenchmarkRuns(evolutionBenchmarkRunsPath()).some((run) => run.taskId === doneTask.id)).toBe(true);

      // Verify evolution sample was recorded
      const samples = readEvolutionSamples(evolutionSamplesPath());
      const matching = samples.find((s) => s.targetIdentifier === task.id);
      expect(matching).toBeDefined();
      expect(matching?.repairAttempts).toBe(2);
      expect(matching?.source).toBe("multi-attempt-repair");

      // Verify rule proposals were distilled
      const proposals = readEvolutionProposals(evolutionProposalsPath());
      const esmProp = proposals.find(
        (p) => p.target.identifier === "fullstack-implementation" && p.category === "validation-prerequisite"
      );
      expect(esmProp).toBeDefined();
      expect(esmProp?.suggestedRule).toContain("exports/main");
    } finally {
      process.chdir(previousCwd);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    { mode: "file", code: "AGENT_OUT_OF_SCOPE_PATH" },
    { mode: "command", code: "AGENT_OUT_OF_SCOPE_PATH" },
    { mode: "turn-limit", code: "AGENT_TURN_LIMIT" },
    { mode: "repeated-read", code: "AGENT_REPEATED_TOOL_CALL" }
  ])("pauses as interrupted, preserves checkpoint and resets retry evidence ($mode)", async ({ mode, code }) => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-runner-scope-pause-"));
    const workspace = join(root, "workspace");
    mkdirSync(join(workspace, "src", "allowed"), { recursive: true });
    mkdirSync(join(workspace, "src", "forbidden"), { recursive: true });
    writeFileSync(join(workspace, "src", "allowed", "index.ts"), "export const v = 1;\n", "utf8");
    writeFileSync(join(workspace, "src", "forbidden", "secret.ts"), "export const s = 2;\n", "utf8");
    try {
      const store = new StateStore(join(root, "state.json"));
      const state = emptyState();
      const project = fixtureProject(workspace);
      project.runtimeConfig = { ...project.runtimeConfig!, providerId: "embedded", workspacePath: workspace };
      state.projects = [project];
      state.settings.defaultProviderId = "embedded";
      state.settings.modelEndpoint = "http://127.0.0.1:19998/v1";
      state.settings.modelName = "test-model";
      state.settings.agentProfiles = state.settings.agentProfiles.map((profile) =>
        profile.id === "embedded"
          ? { ...profile, enabled: true, endpoint: "http://127.0.0.1:19998/v1", model: "test-model" }
          : { ...profile, enabled: false }
      );
      state.settings.agentRouting = {
        thinking: { providerId: "embedded" },
        execution: { providerId: "embedded" },
        review: { providerId: "embedded" }
      };
      store.write(state);
      const service = new ProjectService(store);
      service.startAgentTask("project_cancel", "受控范围实施任务", undefined, undefined, ["src/allowed/**"]);
      if (mode === "turn-limit") {
        const queued = service.agentStatus("project_cancel")!;
        queued.tasks[0].runState!.maxTurns = 11;
        queued.tasks[0].runState!.turnCount = 10;
        service.updateAgentState("project_cancel", queued);
      }

      const originalFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  tool_calls: mode === "command" ? [
                    { id: "read", function: { name: "read_file", arguments: JSON.stringify({ path: "src/allowed/index.ts" }) } },
                    { id: "step", function: { name: "complete_step", arguments: JSON.stringify({ stepId: "S1", evidence: "read_file(src/allowed/index.ts)" }) } },
                    { id: "shell", function: { name: "run_command", arguments: JSON.stringify({ command: "printf changed > src/allowed/index.ts; printf changed > src/forbidden/secret.ts" }) } }
                  ] : mode === "repeated-read" ? [
                    { id: "read-repeat", function: { name: "read_file", arguments: JSON.stringify({ path: "src/allowed/index.ts" }) } }
                  ] : mode === "turn-limit" ? [
                    { id: "pwd", function: { name: "run_command", arguments: JSON.stringify({ command: "pwd" }) } }
                  ] : [
                    {
                      id: "call_forbidden",
                      function: {
                        name: "write_file",
                        arguments: JSON.stringify({ path: "src/forbidden/secret.ts", content: "hacked\n" })
                      }
                    }
                  ]
                }
              }
            ]
          }),
          { status: 200 }
        )) as typeof fetch;

      try {
        const afterRun = await runNextAgentTask(service, "project_cancel");
        const pausedTask = afterRun!.tasks[0];
        expect(pausedTask.status).toBe("interrupted");
        expect(pausedTask.failure?.code).toBe(code);
        expect(pausedTask.runState?.status).toBe("paused");
        expect(pausedTask.runState?.plan.some(step => step.status === "running")).toBe(false);
        const pauseReason = pausedTask.runState!.pauseReason!;
        const revision = pausedTask.runState!.workspaceRevision;
        expect(pauseReason).toBeTruthy();
        if (code === "AGENT_OUT_OF_SCOPE_PATH") expect(pauseReason).toContain("src/forbidden/secret.ts");
        if (mode === "turn-limit") expect(pausedTask.runState?.turnCount).toBe(11);
        if (mode === "command") expect(pausedTask.runState?.plan[0].status).toBe("done");
        expect(pausedTask.runState?.lastCheckpointId).toBe(pausedTask.checkpointId);
        expect(pausedTask.checkpointId).toBeTruthy();
        expect(pausedTask.changes).toEqual([]);
        expect(readFileSync(join(workspace, "src", "allowed", "index.ts"), "utf8")).toBe("export const v = 1;\n");
        expect(readFileSync(join(workspace, "src", "forbidden", "secret.ts"), "utf8")).toBe("export const s = 2;\n");

        const retried = service.retryAgentTask("project_cancel", pausedTask.id)!;
        expect(retried.tasks[0].status).toBe("queued");
        const runState = retried.tasks[0].runState!;
        expect(runState.nonGoals.some((item) => item.includes(pauseReason))).toBe(true);
        expect(runState).toMatchObject({ currentStep: "S1", turnCount: 0, toolCallCount: 0, workspaceRevision: revision + 1, repeatedCalls: {}, toolLedger: [] });
        expect(runState.plan.map(step => step.status)).toEqual(["running", ...runState.plan.slice(1).map(() => "pending")]);
        expect(runState.plan.every(step => step.evidence.length === 0)).toBe(true);
        expect(new ProjectService(store).agentStatus("project_cancel")?.tasks[0].runState).toEqual(runState);
      } finally {
        globalThis.fetch = originalFetch;
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    { dirtyGit: true, outOfScope: false, exitCode: 0, cancel: false },
    { dirtyGit: false, outOfScope: true, exitCode: 0, cancel: false },
    { dirtyGit: false, outOfScope: true, exitCode: 1, cancel: false },
    { dirtyGit: false, outOfScope: true, exitCode: 0, cancel: true }
  ])("checks CLI writes against the task baseline and rolls back scope failures ($dirtyGit, $outOfScope, $exitCode, $cancel)", async ({ dirtyGit, outOfScope, exitCode, cancel }) => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-cli-scope-"));
    const workspace = join(root, "workspace");
    const command = join(root, "fixture-agent.sh");
    mkdirSync(workspace);
    writeFileSync(join(workspace, "allowed.txt"), "before");
    writeFileSync(join(workspace, "unrelated.txt"), "original");
    if (dirtyGit) {
      execFileSync("git", ["init", "--quiet"], { cwd: workspace });
      execFileSync("git", ["add", "."], { cwd: workspace });
    }
    writeFileSync(join(workspace, "unrelated.txt"), "user edits");
    writeFileSync(command, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo fixture-agent; exit 0; fi\nif [ "$1" = "auth" ]; then echo fixture-credentials; exit 0; fi\nprintf changed > allowed.txt\n${outOfScope ? "printf unexpected > unrelated.txt\n" : ""}echo scope-ready\n${cancel ? "sleep 10\n" : ""}exit ${exitCode}\n`);
    chmodSync(command, 0o755);
    let running: ReturnType<typeof runNextAgentTask> | undefined;
    let service: ProjectService | undefined;
    try {
      const store = new StateStore(join(root, "state.json"));
      const state = emptyState();
      state.projects = [fixtureProject(workspace)];
      state.settings.defaultProviderId = "grok";
      state.settings.agentProfiles = state.settings.agentProfiles.map(profile => profile.id === "grok" ? { ...profile, enabled: true, command } : { ...profile, enabled: false });
      store.write(state);
      service = new ProjectService(store);
      service.startAgentTask("project_cancel", "CLI bounded write", undefined, undefined, ["allowed.txt"]);
      running = runNextAgentTask(service, "project_cancel");
      if (cancel) {
        for (let attempt = 0; attempt < 500; attempt += 1) {
          if (service.agentStatus("project_cancel")!.logs.some(entry => entry.includes("scope-ready"))) break;
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        expect(service.agentStatus("project_cancel")!.logs.some(entry => entry.includes("scope-ready"))).toBe(true);
        const taskId = service.agentStatus("project_cancel")!.tasks[0].id;
        service.cancelAgentTask("project_cancel", taskId);
        expect(requestAgentCancellation("project_cancel", taskId)).toBe(true);
      }
      const result = await running;
      const task = result!.tasks[0];
      expect(readFileSync(join(workspace, "unrelated.txt"), "utf8")).toBe("user edits");
      if (outOfScope) {
        expect(task).toMatchObject({ status: cancel ? "cancelled" : "interrupted", runState: { status: "paused" }, changes: [] });
        if (!cancel) expect(task.failure?.code).toBe("AGENT_OUT_OF_SCOPE_PATH");
        expect(readFileSync(join(workspace, "allowed.txt"), "utf8")).toBe("before");
      } else {
        expect(task.status).toBe("awaiting-review");
        expect(task.changes?.map(change => change.path)).toEqual(["allowed.txt"]);
        expect(task.runState?.plan.some(step => step.status === "done")).toBe(false);
      }
    } finally {
      const taskId = service?.agentStatus("project_cancel")?.tasks[0]?.id;
      if (taskId) requestAgentCancellation("project_cancel", taskId);
      await running;
      rmSync(root, { recursive: true, force: true });
    }
  });
});
