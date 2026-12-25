import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CURRENT_STATE_SCHEMA_VERSION, emptyState, StateStore } from "./stateStore";

const directories: string[] = [];

afterEach(() => directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true })));

describe("StateStore provider migration", () => {
  it("keeps state, backup and parent directory private on POSIX hosts", () => {
    if (process.platform === "win32") return;
    const directory = mkdtempSync(join(tmpdir(), "specpilot-permissions-")); directories.push(directory);
    const file = join(directory, "nested", "state.json");
    const store = new StateStore(file, { format: "snapshot" }); store.write(emptyState());
    expect(statSync(join(directory, "nested")).mode & 0o777).toBe(0o700);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(`${file}.bak`).mode & 0o777).toBe(0o600);
  });
  it("revokes a previous runtime writer without changing stored project data", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-writer-")); directories.push(directory);
    const first = new StateStore(join(directory, "state.json"), { format: "snapshot" });
    first.write(emptyState());
    const before = readFileSync(join(directory, "state.json"), "utf8");
    const oldToken = first.claimWriter();
    expect(first.isCurrentWriter(oldToken)).toBe(true);
    const second = new StateStore(join(directory, "state.json"), { format: "snapshot" });
    const currentToken = second.claimWriter();
    expect(first.isCurrentWriter(oldToken)).toBe(false);
    expect(second.isCurrentWriter(currentToken)).toBe(true);
    expect(readFileSync(join(directory, "state.json"), "utf8")).toBe(before);
  });

  it("migrates a legacy state once and preserves its pre-migration snapshot", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-schema-migration-"));
    directories.push(directory);
    const file = join(directory, "state.json");
    const legacy = emptyState() as unknown as Record<string, unknown>;
    delete legacy.schemaVersion;
    writeFileSync(file, `${JSON.stringify(legacy, null, 2)}\n`, "utf8");

    const store = new StateStore(file, { format: "snapshot" });
    const migrated = store.read();
    const migrationBackup = `${file}.pre-v${CURRENT_STATE_SCHEMA_VERSION}.bak`;
    const snapshotBeforeSecondRead = readFileSync(migrationBackup, "utf8");

    expect(migrated.schemaVersion).toBe(CURRENT_STATE_SCHEMA_VERSION);
    expect(JSON.parse(readFileSync(file, "utf8")).schemaVersion).toBe(CURRENT_STATE_SCHEMA_VERSION);
    expect(JSON.parse(snapshotBeforeSecondRead).schemaVersion).toBeUndefined();
    expect(store.health()).toEqual(expect.objectContaining({ status: "ok", schemaVersion: CURRENT_STATE_SCHEMA_VERSION, migratedFromVersion: 0 }));

    new StateStore(file, { format: "snapshot" }).read();
    expect(readFileSync(migrationBackup, "utf8")).toBe(snapshotBeforeSecondRead);
  });

  it("rejects a newer state schema without replacing the primary file from backup", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-future-schema-"));
    directories.push(directory);
    const file = join(directory, "state.json");
    const future = { ...emptyState(), schemaVersion: 99 };
    const original = `${JSON.stringify(future, null, 2)}\n`;
    writeFileSync(file, original, "utf8");
    writeFileSync(`${file}.bak`, `${JSON.stringify(emptyState(), null, 2)}\n`, "utf8");

    expect(() => new StateStore(file, { format: "snapshot" }).read()).toThrow(`状态文件格式 v99 高于当前支持的 v${CURRENT_STATE_SCHEMA_VERSION}`);
    expect(readFileSync(file, "utf8")).toBe(original);
    expect(readdirSync(directory).some((name) => name.startsWith("state.json.corrupt-"))).toBe(false);
  });

  it("drops removed external providers from settings and project runtime", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-provider-migration-"));
    directories.push(directory);
    const file = join(directory, "state.json");
    const state = emptyState() as Record<string, unknown>;
    state.settings = { ...state.settings as object, defaultProviderId: "omp", lintCommand: "eslint .", typecheckCommand: "tsc --noEmit", agentProfiles: [{ id: "omp", name: "oh-my-pi", kind: "cli", enabled: true, command: "omp", capabilities: ["implementation"] }] };
    delete (state.settings as Record<string, unknown>).agentRouting;
    state.projects = [{ id: "project_old_provider", workspacePath: "/tmp", runtimeConfig: { providerId: "omp", workspacePath: "/tmp", testCommand: "", buildCommand: "" } }];
    writeFileSync(file, `${JSON.stringify(state)}\n`, "utf8");

    const migrated = new StateStore(file, { format: "snapshot" }).read();

    expect(migrated.settings.defaultProviderId).toBe("");
    expect(migrated.settings.agentProfiles.map((profile) => profile.id)).toEqual(["embedded", "codex", "claude", "opencode", "grok", "copilot", "gemini", "hermes", "kimi", "pi", "antigravity"]);
    expect(migrated.projects[0].runtimeConfig?.providerId).toBe("");
    expect(migrated.settings.lintCommand).toBe("eslint .");
    expect(migrated.settings.typecheckCommand).toBe("tsc --noEmit");
    expect(migrated.settings.agentRouting).toEqual({ thinking: { providerId: "" }, execution: { providerId: "" }, review: { providerId: "" } });
    expect(migrated.projects[0].runtimeConfig?.lintCommand).toBe("eslint .");
    expect(migrated.projects[0].runtimeConfig?.typecheckCommand).toBe("tsc --noEmit");
  });

  it("adds material purpose and source semantics to old project state", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-material-migration-"));
    directories.push(directory);
    const file = join(directory, "state.json");
    const state = emptyState();
    state.projects = [{ id: "project_old_material", name: "旧项目", type: "网站", summary: "旧项目", scope: [], missing: [], materials: [{ id: "material_old", type: "prototype", label: "screen.png", name: "screen.png" }], analysis: { projectKind: "website", projectType: "网站", summary: "旧项目", coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, source: { providerId: "test", providerName: "Test", createdAt: new Date().toISOString() } }, createdAt: new Date().toISOString() }];
    writeFileSync(file, `${JSON.stringify(state)}\n`, "utf8");

    const migrated = new StateStore(file, { format: "snapshot" }).read();

    expect(migrated.projects[0].materials[0]).toEqual(expect.objectContaining({ purpose: "constraint", sourceKind: "prototype", version: 1 }));
  });

  it("compacts legacy prompt-based project names without changing Agent-provided names", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-project-name-migration-"));
    directories.push(directory);
    const file = join(directory, "state.json");
    const state = emptyState();
    const createdAt = new Date().toISOString();
    state.projects = [{ id: "project_legacy_name", name: "做一个益智小游戏：玩家通过观察、思考和操作解开关卡，首版包含开始页、关卡选择、通关反馈和重玩入口。", type: "桌面益智小游戏", summary: "益智小游戏", scope: [], missing: [], materials: [], analysis: { projectKind: "game", projectType: "桌面益智小游戏", summary: "益智小游戏", coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, source: { providerId: "test", providerName: "Test", createdAt } }, createdAt }, { id: "project_agent_name", name: "Agent 命名项目", type: "网站", summary: "网站", scope: [], missing: [], materials: [], analysis: { projectKind: "website", projectName: "Agent 命名项目", projectType: "网站", summary: "网站", coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, source: { providerId: "test", providerName: "Test", createdAt } }, createdAt }];
    writeFileSync(file, `${JSON.stringify(state)}\n`, "utf8");

    const migrated = new StateStore(file, { format: "snapshot" }).read();

    expect(migrated.projects[0].name).toBe("益智小游戏");
    expect(migrated.projects[1].name).toBe("Agent 命名项目");
  });

  it("adds empty workspace material and design system collections to old state", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-workspace-material-migration-"));
    directories.push(directory);
    const file = join(directory, "state.json");
    const state = emptyState() as unknown as Record<string, unknown>;
    delete state.workspaceMaterials;
    delete state.workspaceMaterialHistory;
    delete state.designSystems;
    delete state.projectTemplates;
    writeFileSync(file, `${JSON.stringify(state)}\n`, "utf8");

    const migrated = new StateStore(file, { format: "snapshot" }).read();

    expect(migrated.workspaceMaterials).toEqual([]);
    expect(migrated.workspaceMaterialHistory).toEqual({});
    expect(migrated.designSystems).toEqual([]);
    expect(migrated.projectTemplates).toEqual([]);
  });

  it("marks an in-progress runtime repair as failed after the service restarts", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-runtime-repair-migration-"));
    directories.push(directory);
    const file = join(directory, "state.json");
    const state = emptyState();
    state.agents.project_repair = { projectId: "project_repair", tasks: [], timeline: [], logs: [], tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: "—", checkedAt: "—", canRollback: false }, runtime: { status: "running", logs: [], repair: { status: "running", attempt: 2, maxAttempts: 3, message: "正在重启项目" } } };
    writeFileSync(file, `${JSON.stringify(state)}\n`, "utf8");

    const migrated = new StateStore(file, { format: "snapshot" }).read();

    expect(migrated.agents.project_repair.runtime).toEqual(expect.objectContaining({ status: "stopped", repair: expect.objectContaining({ status: "failed", attempt: 2, maxAttempts: 3, message: "服务重启中断了自动修复" }) }));
  });

  it("writes atomically and restores the previous valid state when the primary file is corrupted", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-state-recovery-"));
    directories.push(directory);
    const file = join(directory, "state.json");
    const store = new StateStore(file, { format: "snapshot" });
    const first = emptyState(); first.settings.modelName = "first-model";
    store.write(first);
    expect(existsSync(`${file}.bak`)).toBe(true);
    const second = emptyState(); second.settings.modelName = "second-model";
    store.write(second);
    expect(JSON.parse(readFileSync(`${file}.bak`, "utf8")).settings.modelName).toBe("first-model");
    writeFileSync(file, "{broken", "utf8");

    const recoveredStore = new StateStore(file, { format: "snapshot" });
    const recovered = recoveredStore.read();

    expect(recovered.settings.modelName).toBe("first-model");
    expect(recoveredStore.health()).toEqual(expect.objectContaining({ status: "recovered", backupAvailable: true }));
    expect(JSON.parse(readFileSync(file, "utf8")).settings.modelName).toBe("first-model");
    expect(readdirSync(directory).some((name) => name.startsWith("state.json.corrupt-"))).toBe(true);
    expect(readdirSync(directory).some((name) => name.endsWith(".tmp"))).toBe(false);
  });

  it("preserves an unreadable state file when no valid backup exists", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-state-corrupt-"));
    directories.push(directory);
    const file = join(directory, "state.json");
    writeFileSync(file, "{broken", "utf8");

    expect(() => new StateStore(file, { format: "snapshot" }).read()).toThrow("状态文件已损坏且没有有效备份");
    expect(readFileSync(file, "utf8")).toBe("{broken");
  });

  it("persists and reloads Agent run state without dropping the ledger or pause reason", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-runstate-persistence-"));
    directories.push(directory);
    const file = join(directory, "state.json");
    const state = emptyState();
    state.agents.project_runstate = {
      projectId: "project_runstate",
      tasks: [{
        id: "task_runstate",
        title: "受控任务",
        agent: "embedded",
        status: "interrupted",
        progress: 30,
        detail: "已暂停",
        runState: {
          objective: "保持目标",
          nonGoals: ["不越界"],
          plan: [{ id: "S1", title: "读取上下文", status: "blocked", evidence: ["read_file(src/index.ts)"] }],
          currentStep: "S1",
          allowedPaths: ["src/**"],
          turnCount: 7,
          maxTurns: 16,
          toolCallCount: 3,
          maxToolCalls: 48,
          workspaceRevision: 1,
          repeatedCalls: { "read_file::{}::S1::v1": 3 },
          toolLedger: [{ fingerprint: "fp", toolName: "read_file", canonicalArgs: "{}", stepId: "S1", workspaceRevision: 1, count: 3, lastOutput: "ok", firstTurn: 1, lastTurn: 7 }],
          lastCheckpointId: "checkpoint-1",
          status: "paused",
          pauseReason: "范围外访问",
          updatedAt: new Date().toISOString()
        }
      }],
      timeline: [], logs: [], tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: "", checkedAt: "", canRollback: false }
    };
    new StateStore(file, { format: "snapshot" }).write(state);
    const reloaded = new StateStore(file, { format: "snapshot" }).read();
    const runState = reloaded.agents.project_runstate.tasks[0].runState!;
    expect(runState).toMatchObject({ status: "paused", currentStep: "S1", turnCount: 7, pauseReason: "范围外访问" });
    expect(runState.toolLedger[0]).toMatchObject({ fingerprint: "fp", count: 3, lastOutput: "ok" });
  });
});
