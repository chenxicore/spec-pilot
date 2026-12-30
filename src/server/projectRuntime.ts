import { join } from 'node:path';
import { signalTree, drainWindowsTree } from './process/process-tree.mjs';
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import { existsSync, statSync } from "node:fs";
import type { Project, ProjectRuntimeCheckResult, ProjectRuntimeConfig, ProjectRuntimeProcess } from "../domain/project/types";
import { projectDeliveryProfile } from "../domain/project/delivery-profile";
import { acceptanceCriterionCategory, acceptanceCriterionId, acceptanceCriterionRefs, requiredTaskEvidenceKinds } from "../domain/project/acceptanceCriteria";
import { type ProjectService } from "../services/projectService";
import { runNextAgentTask } from "./agentRunner";
import { isolatedProjectEnvironment } from "./process/execution-environment";
import { executionSandboxModeFromEnvironment, sandboxedInvocation } from "./process/execution-sandbox";
import { runProcess } from "../services/provider-process";

// These two settings are complete user-authored scripts, unlike Provider argv.
// Pass the script as one argument, never concatenate workspace paths or CLI input.
function runtimeScript(script: string, login = false): [string, string[]] {
  if (process.platform !== "win32") return ["sh", [login ? "-lc" : "-c", script]];
  const shell = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return [shell, ["-NoProfile", "-NonInteractive", "-Command", script]];
}

const activeProcesses = new Map<string, ChildProcessByStdio<null, Readable, Readable>>();
const activeChecks = new Set<string>();
const activeRepairs = new Set<string>();
const runtimeLogFlushTimers = new Map<string, ReturnType<typeof setTimeout>>();
const DEFAULT_REPAIR_ATTEMPTS = 3;
const RUNTIME_LOG_FLUSH_DEBOUNCE_MS = 250;
type RuntimeEvidenceKind = ProjectRuntimeCheckResult["kind"];
type RuntimeEvidencePlan = Record<RuntimeEvidenceKind, string[]> & { scoped: boolean };

export class ProjectRuntimeError extends Error {
  constructor(public readonly code: "START_COMMAND_REQUIRED" | "WORKSPACE_UNAVAILABLE" | "RUNTIME_ALREADY_RUNNING" | "RUNTIME_NOT_RUNNING" | "RUNTIME_CHECK_ALREADY_RUNNING" | "RUNTIME_REPAIR_ALREADY_RUNNING" | "RUNTIME_REPAIR_NOT_REQUIRED" | "RUNTIME_REPAIR_BLOCKED", message: string) {
    super(message);
    this.name = "ProjectRuntimeError";
  }
}

export function projectRuntimeProcess(service: ProjectService, projectId: string): ProjectRuntimeProcess {
  return service.savedAgentRuntime(projectId) || { status: "idle", logs: [] };
}

export function startProjectRuntime(service: ProjectService, project: Project, config: ProjectRuntimeConfig): ProjectRuntimeProcess {
  const existing = activeProcesses.get(project.id);
  if (existing) throw new ProjectRuntimeError("RUNTIME_ALREADY_RUNNING", "项目已经在运行中");
  const command = config.startCommand?.trim();
  if (!command) throw new ProjectRuntimeError("START_COMMAND_REQUIRED", "请先配置项目启动命令");
  if (!existsSync(config.workspacePath) || !statSync(config.workspacePath).isDirectory()) throw new ProjectRuntimeError("WORKSPACE_UNAVAILABLE", `项目工作区不可用：${config.workspacePath}`);

  const startedAt = new Date().toISOString();
  const runId = randomUUID();
  const configFingerprint = runtimeConfigFingerprint(config);
  // Resolve required mode before persisting a running state. A missing OS
  // sandbox must fail closed instead of leaving a phantom runtime behind.
  const invocation = sandboxedInvocation(...runtimeScript(command), config.workspacePath, undefined, { ...isolatedProjectEnvironment(), ...(config.port ? { PORT: String(config.port) } : {}) });
  const state = service.agentStatus(project.id);
  if (!state) { invocation.cleanup(); throw new ProjectRuntimeError("WORKSPACE_UNAVAILABLE", "项目状态不存在"); }
  const runtime: ProjectRuntimeProcess = { status: "starting", command, workspacePath: config.workspacePath, runId, configFingerprint, ...(config.port ? { port: config.port, url: `http://127.0.0.1:${config.port}` } : {}), startedAt, logs: [`[${clock()}] INFO 启动项目：${command}`], ...(state.runtime?.repair ? { repair: state.runtime.repair } : {}) };
  state.runtime = runtime;
  service.updateAgentState(project.id, state);

  const child = spawn(invocation.command, invocation.args, { windowsHide: true, cwd: config.workspacePath, env: invocation.env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  activeProcesses.set(project.id, child);
  const flushRuntimeLogs = () => {
    const timer = runtimeLogFlushTimers.get(project.id);
    if (timer) clearTimeout(timer);
    runtimeLogFlushTimers.delete(project.id);
    const latest = service.agentStatus(project.id);
    if (latest?.runtime) service.updateAgentState(project.id, latest);
  };
  const scheduleRuntimeLogFlush = () => {
    if (runtimeLogFlushTimers.has(project.id)) return;
    const timer = setTimeout(() => {
      runtimeLogFlushTimers.delete(project.id);
      const latest = service.agentStatus(project.id);
      if (latest?.runtime) service.updateAgentState(project.id, latest);
    }, RUNTIME_LOG_FLUSH_DEBOUNCE_MS);
    timer.unref();
    runtimeLogFlushTimers.set(project.id, timer);
  };
  const append = (stream: "stdout" | "stderr", chunk: Buffer) => {
    const latest = service.agentStatus(project.id);
    if (!latest?.runtime) return;
    const lines = chunk.toString("utf8").split(/\r?\n/).filter(Boolean);
    latest.runtime.logs = [...latest.runtime.logs, ...lines.map((line) => `[${clock()}] ${stream === "stderr" ? "WARN" : "INFO"} ${stream}: ${line}`)].slice(-200);
    // Runtime servers such as Python's static server write one stderr line per
    // browser request. Persisting the full app state synchronously for every
    // line can block the Bridge event loop and make the very health check that
    // produced the log time out. Keep the live in-memory log immediately, but
    // coalesce persistence into a short debounce window.
    scheduleRuntimeLogFlush();
  };
  child.stdout.on("data", (chunk: Buffer) => append("stdout", chunk));
  child.stderr.on("data", (chunk: Buffer) => append("stderr", chunk));
  child.once("spawn", () => {
    updateRuntime(service, project.id, (current) => ({ ...current, status: "running", pid: child.pid }));
    void runProjectRuntimeChecks(service, project, config, runId, configFingerprint).catch((error) => recordCheckFailure(service, project.id, error, runId));
  });
  child.once("close", invocation.cleanup);
  child.once("error", (error) => updateRuntime(service, project.id, (current) => ({ ...current, status: "failed", error: error.message, finishedAt: new Date().toISOString(), pid: undefined })));
  child.once("exit", async (code, signal) => {
    if (process.platform === 'win32' && child.pid) {
      try { await drainWindowsTree(child.pid); }
      catch { append("stderr", Buffer.from("Windows 进程树未确认退出")); return; }
    }
    flushRuntimeLogs();
    activeProcesses.delete(project.id);
    updateRuntime(service, project.id, (current) => ({ ...current, status: code === 0 || signal ? "stopped" : "failed", exitCode: code, signal, finishedAt: new Date().toISOString(), pid: undefined, ...(code === 0 || signal ? {} : { error: `启动命令退出，状态码 ${code ?? "未知"}` }) }));
  });
  return runtime;
}

export function stopProjectRuntime(service: ProjectService, projectId: string): ProjectRuntimeProcess {
  const child = activeProcesses.get(projectId);
  if (!child) throw new ProjectRuntimeError("RUNTIME_NOT_RUNNING", "项目当前没有运行中的进程");
  terminateRuntimeProcess(child, "SIGTERM");
  setTimeout(() => { if (activeProcesses.get(projectId) === child) terminateRuntimeProcess(child, "SIGKILL"); }, 1000).unref();
  return projectRuntimeProcess(service, projectId);
}

export async function runProjectRuntimeChecks(service: ProjectService, project: Project, config: ProjectRuntimeConfig, expectedRunId?: string, expectedConfigFingerprint?: string): Promise<ProjectRuntimeProcess> {
  if (!activeProcesses.has(project.id)) throw new ProjectRuntimeError("RUNTIME_NOT_RUNNING", "请先启动项目，再执行运行检查");
  if (activeChecks.has(project.id)) throw new ProjectRuntimeError("RUNTIME_CHECK_ALREADY_RUNNING", "项目运行检查正在执行");
  activeChecks.add(project.id);
  const startedAt = new Date().toISOString();
  const initialRuntime = projectRuntimeProcess(service, project.id);
  const runId = expectedRunId || initialRuntime.runId;
  const requestedConfigFingerprint = runtimeConfigFingerprint(config);
  const configFingerprint = expectedConfigFingerprint || requestedConfigFingerprint;
  if (!runId || initialRuntime.runId !== runId || initialRuntime.configFingerprint !== configFingerprint || configFingerprint !== requestedConfigFingerprint) {
    activeChecks.delete(project.id);
    return projectRuntimeProcess(service, project.id);
  }
  updateRuntime(service, project.id, (runtime) => runtime.runId === runId && runtime.configFingerprint === configFingerprint
    ? { ...runtime, checks: { status: "running", startedAt, results: [], runId, configFingerprint } }
    : runtime);
  try {
    const runtime = projectRuntimeProcess(service, project.id);
    const evidencePlan = runtimeEvidencePlan(service, project.id);
    const capabilities = projectDeliveryProfile(project).capabilities;
    const results: ProjectRuntimeCheckResult[] = [];
    if (capabilities.includes("ui") || project.nativeWorkspace && config.pageCheckPath?.trim()) results.push(await runHttpCheck(project.id, "page", "页面检查", runtime.url, config.pageCheckPath, true, evidencePlan.scoped ? evidencePlan.page : undefined));
    if (capabilities.includes("ui") || capabilities.includes("http-api") || project.nativeWorkspace && config.apiHealthCheckPath?.trim()) results.push(await runHttpCheck(project.id, "api", "接口检查", runtime.url, config.apiHealthCheckPath, false, evidencePlan.scoped ? evidencePlan.api : undefined));
    if (config.databaseCheckCommand?.trim()) results.push(await runDatabaseCheck(config, evidencePlan.scoped ? evidencePlan.database : undefined));
    const status = results.some((result) => result.status === "failed") ? "failed" as const : results.some((result) => result.status === "passed") ? "passed" as const : "skipped" as const;
    const finishedAt = new Date().toISOString();
    const passed = results.filter((result) => result.status === "passed").length;
    const failed = results.filter((result) => result.status === "failed").length;
    const skipped = results.filter((result) => result.status === "skipped").length;
    const summary = `通过 ${passed} 项，失败 ${failed} 项，跳过 ${skipped} 项`;
    const state = service.agentStatus(project.id);
    if (state?.runtime && state.runtime.runId === runId && state.runtime.configFingerprint === configFingerprint) {
      state.runtime.checks = { status, startedAt, finishedAt, results, runId, configFingerprint };
      state.runtime.staleChecks = undefined;
      state.runtime.logs = [...state.runtime.logs, `[${clock()}] ${status === "failed" ? "WARN" : "INFO"} 运行检查完成：${summary}`].slice(-200);
      state.logs.push(`[${clock()}] ${status === "failed" ? "WARN" : "INFO"} 项目运行检查完成：${summary}`);
      state.timeline.unshift({ id: `event_${Date.now()}_runtime_check`, color: status === "failed" ? "red" : status === "skipped" ? "orange" : skipped > 0 ? "orange" : "green", title: status === "failed" ? "项目运行检查未通过" : status === "skipped" ? "项目运行检查已跳过" : "项目运行检查完成", detail: summary, time: clock() });
      service.updateAgentState(project.id, state);
    }
    return projectRuntimeProcess(service, project.id);
  } finally {
    activeChecks.delete(project.id);
  }
}

type RuntimeRepairDependencies = {
  runAgentTask: typeof runNextAgentTask;
  maxAttempts: number;
};

export function startProjectRuntimeRepair(service: ProjectService, project: Project, config: ProjectRuntimeConfig, dependencies: Partial<RuntimeRepairDependencies> = {}): ProjectRuntimeProcess {
  const current = projectRuntimeProcess(service, project.id);
  if (activeRepairs.has(project.id) || current.repair?.status === "running") throw new ProjectRuntimeError("RUNTIME_REPAIR_ALREADY_RUNNING", "项目自动修复正在执行");
  if (current.checks?.status !== "failed") throw new ProjectRuntimeError("RUNTIME_REPAIR_NOT_REQUIRED", "当前运行检查没有失败项");
  const state = service.agentStatus(project.id);
  if (!state) throw new ProjectRuntimeError("WORKSPACE_UNAVAILABLE", "项目状态不存在");
  if (state.tasks.some((task) => task.status === "running" || task.status === "awaiting-review")) throw new ProjectRuntimeError("RUNTIME_REPAIR_BLOCKED", "请先完成当前 Agent 任务或文件审阅");
  const maxAttempts = dependencies.maxAttempts || DEFAULT_REPAIR_ATTEMPTS;
  const startedAt = new Date().toISOString();
  current.repair = { status: "running", attempt: 0, maxAttempts, message: "正在准备自动修复", startedAt };
  current.logs = [...current.logs, `[${clock()}] INFO 已启动自动修复，最多尝试 ${maxAttempts} 次`].slice(-200);
  state.runtime = current;
  state.logs.push(`[${clock()}] INFO 项目运行检查失败，开始自动修复`);
  state.timeline.unshift({ id: `event_${Date.now()}_runtime_repair_start`, color: "blue", title: "开始自动修复", detail: `最多尝试 ${maxAttempts} 次`, time: clock() });
  service.updateAgentState(project.id, state);
  activeRepairs.add(project.id);
  void runRuntimeRepairLoop(service, project, config, { runAgentTask: dependencies.runAgentTask || runNextAgentTask, maxAttempts })
    .catch((error) => finishRuntimeRepair(service, project.id, "failed", error instanceof Error ? error.message : "自动修复异常"))
    .finally(() => activeRepairs.delete(project.id));
  return projectRuntimeProcess(service, project.id);
}

async function runRuntimeRepairLoop(service: ProjectService, project: Project, initialConfig: ProjectRuntimeConfig, dependencies: RuntimeRepairDependencies) {
  let lastMessage = "运行检查仍未通过";
  for (let attempt = 1; attempt <= dependencies.maxAttempts; attempt += 1) {
    const failedChecks = projectRuntimeProcess(service, project.id).checks?.results.filter((result) => result.status === "failed") || [];
    if (failedChecks.length === 0) {
      finishRuntimeRepair(service, project.id, "passed", "运行检查已通过，无需继续修复");
      return;
    }
    updateRepair(service, project.id, { attempt, message: `第 ${attempt}/${dependencies.maxAttempts} 次：Agent 正在修复 ${failedChecks.length} 项失败` });
    const created = service.createRuntimeRepairTask(project.id, failedChecks, attempt, dependencies.maxAttempts);
    if (!created) throw new ProjectRuntimeError("WORKSPACE_UNAVAILABLE", "项目状态不存在");
    updateRepair(service, project.id, { taskId: created.taskId });
    const next = await dependencies.runAgentTask(service, project.id);
    const task = next?.tasks.find((item) => item.id === created.taskId);
    if (task?.status !== "done") {
      lastMessage = task?.detail || "Agent 修复任务未完成";
      appendRepairLog(service, project.id, "WARN", `第 ${attempt} 次 Agent 修复未完成：${lastMessage}`);
      continue;
    }
    updateRepair(service, project.id, { message: `第 ${attempt}/${dependencies.maxAttempts} 次：正在重启项目并重新检查` });
    await stopRuntimeForRepair(service, project.id);
    const config = service.projectRuntime(project.id) || initialConfig;
    const started = startProjectRuntime(service, project, config);
    const checked = await waitForRuntimeChecks(service, project.id, started.startedAt);
    if (checked.checks?.status === "passed") {
      finishRuntimeRepair(service, project.id, "passed", `第 ${attempt} 次修复后运行检查全部通过`);
      return;
    }
    const failedCount = checked.checks?.results.filter((result) => result.status === "failed").length || 0;
    lastMessage = `第 ${attempt} 次修复后仍有 ${failedCount} 项运行检查失败`;
    appendRepairLog(service, project.id, "WARN", lastMessage);
  }
  finishRuntimeRepair(service, project.id, "failed", `${lastMessage}，已达到 ${dependencies.maxAttempts} 次上限`);
}

async function stopRuntimeForRepair(service: ProjectService, projectId: string) {
  if (!activeProcesses.has(projectId)) return;
  stopProjectRuntime(service, projectId);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (!activeProcesses.has(projectId)) return;
    await delay(50);
  }
  throw new Error("项目旧进程未在预期时间内停止");
}

async function waitForRuntimeChecks(service: ProjectService, projectId: string, runtimeStartedAt?: string) {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    const runtime = projectRuntimeProcess(service, projectId);
    if (runtime.startedAt === runtimeStartedAt && runtime.checks && runtime.checks.status !== "running") return runtime;
    if (runtime.startedAt === runtimeStartedAt && ["failed", "stopped"].includes(runtime.status) && !runtime.checks) throw new Error(runtime.error || "项目重启后未进入运行检查");
    await delay(50);
  }
  throw new Error("等待项目重启检查超时");
}

function updateRepair(service: ProjectService, projectId: string, update: Partial<NonNullable<ProjectRuntimeProcess["repair"]>>) {
  updateRuntime(service, projectId, (runtime) => runtime.repair ? { ...runtime, repair: { ...runtime.repair, ...update } } : runtime);
}

function appendRepairLog(service: ProjectService, projectId: string, level: "INFO" | "WARN", message: string) {
  const state = service.agentStatus(projectId);
  if (!state?.runtime) return;
  state.runtime.logs = [...state.runtime.logs, `[${clock()}] ${level} ${message}`].slice(-200);
  state.logs.push(`[${clock()}] ${level} ${message}`);
  service.updateAgentState(projectId, state);
}

function finishRuntimeRepair(service: ProjectService, projectId: string, status: "passed" | "failed", message: string) {
  const state = service.agentStatus(projectId);
  if (!state?.runtime?.repair) return;
  state.runtime.repair = { ...state.runtime.repair, status, message, finishedAt: new Date().toISOString() };
  state.runtime.logs = [...state.runtime.logs, `[${clock()}] ${status === "passed" ? "INFO" : "WARN"} 自动修复${status === "passed" ? "完成" : "结束"}：${message}`].slice(-200);
  state.logs.push(`[${clock()}] ${status === "passed" ? "INFO" : "WARN"} 项目自动修复${status === "passed" ? "完成" : "失败"}：${message}`);
  state.timeline.unshift({ id: `event_${Date.now()}_runtime_repair_finish`, color: status === "passed" ? "green" : "red", title: status === "passed" ? "自动修复完成" : "自动修复未通过", detail: message, time: clock() });
  service.updateAgentState(projectId, state);
}

function updateRuntime(service: ProjectService, projectId: string, update: (runtime: ProjectRuntimeProcess) => ProjectRuntimeProcess) {
  const state = service.agentStatus(projectId);
  if (!state?.runtime) return;
  state.runtime = update(state.runtime);
  service.updateAgentState(projectId, state);
}

function runtimeEvidencePlan(service: ProjectService, projectId: string): RuntimeEvidencePlan {
  const plan: RuntimeEvidencePlan = { page: [], api: [], database: [], scoped: false };
  const tasks = service.currentAgentTasks(projectId);
  for (const task of tasks) {
    if (task.stale) continue;
    for (const [index, label] of (task.acceptanceCriteria || []).entries()) {
      if (acceptanceCriterionCategory(label) !== "requirement") continue;
      plan.scoped = true;
      const criterionId = acceptanceCriterionId(index);
      const refs = `${task.id}:${criterionId}`;
      for (const kind of requiredTaskEvidenceKinds(label, criterionId, task.acceptanceEvidenceMatrix)) {
        if (kind === "page" || kind === "api" || kind === "database") plan[kind].push(refs);
      }
    }
  }
  return { page: [...new Set(plan.page)], api: [...new Set(plan.api)], database: [...new Set(plan.database)], scoped: plan.scoped };
}

function expectedRefs(refs?: string[]) {
  return refs?.length ? { expectedAcceptanceCriterionRefs: refs } : {};
}

function acceptedRuntimeRefs(value: string, expected?: string[]) {
  const refs = acceptanceCriterionRefs(value);
  return expected ? refs.filter((ref) => expected.includes(ref)) : refs;
}

async function runHttpCheck(projectId: string, kind: "page" | "api", label: string, baseUrl: string | undefined, path: string | undefined, requireHtml: boolean, expected?: string[]): Promise<ProjectRuntimeCheckResult> {
  const started = Date.now();
  const startedAt = new Date(started).toISOString();
  if (!path?.trim()) return skippedCheck(kind, label, "未配置", "未配置检查路径", started, startedAt, expected);
  if (!baseUrl) return skippedCheck(kind, label, path, "未配置项目运行端口", started, startedAt, expected);
  const target = new URL(path, `${baseUrl.replace(/\/$/, "")}/`).toString();
  let lastMessage = "请求未完成";
  let lastStatusCode: number | undefined;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (!activeProcesses.has(projectId)) { lastMessage = "项目进程已停止"; break; }
    try {
      const response = await fetch(target, { headers: { Accept: requireHtml ? "text/html" : "application/json, text/plain, */*" }, signal: AbortSignal.timeout(2000) });
      lastStatusCode = response.status;
      const body = await response.text();
      const html = response.headers.get("content-type")?.includes("text/html") || /<!doctype html|<html[\s>]/i.test(body);
      if (response.ok && (!requireHtml || html)) {
        const refs = acceptedRuntimeRefs(`${response.headers.get("x-specpilot-acceptance") || ""}\n${body}`, expected);
        return { ...completedCheck(kind, label, "passed", target, `HTTP ${response.status}${requireHtml ? "，页面 HTML 可读取" : "，接口响应正常"}`, started, startedAt, response.status, expected), ...(refs.length ? { acceptanceCriterionRefs: refs } : {}) };
      }
      lastMessage = response.ok ? "响应不是可读取的 HTML 页面" : `HTTP ${response.status}`;
    } catch (error) {
      lastMessage = error instanceof Error ? error.message : "请求失败";
    }
    await delay(250);
  }
  return completedCheck(kind, label, "failed", target, lastMessage, started, startedAt, lastStatusCode, expected);
}

function runDatabaseCheck(config: ProjectRuntimeConfig, expected?: string[]): Promise<ProjectRuntimeCheckResult> {
  const started = Date.now();
  const startedAt = new Date(started).toISOString();
  const command = config.databaseCheckCommand?.trim();
  if (!command) return Promise.resolve(skippedCheck("database", "数据库检查", "未配置", "未配置数据库检查命令", started, startedAt, expected));
  return runProcess(...runtimeScript(command, true), config.workspacePath, 15_000, undefined, { ...isolatedProjectEnvironment(), ...(config.port ? { PORT: String(config.port) } : {}) }, undefined, undefined, undefined, executionSandboxModeFromEnvironment())
    .then((result) => {
      const output = `${result.stdout}${result.stderr}`.split(/\r?\n/).filter(Boolean).slice(-50).map((line) => line.slice(0, 4000));
      const refs = acceptedRuntimeRefs(output.join("\n"), expected);
      return { ...completedCheck("database", "数据库检查", result.code === 0 ? "passed" : "failed", command, result.code === 0 ? "数据库检查命令执行成功" : `数据库检查退出码 ${result.code}`, started, startedAt, undefined, expected), ...(output.length ? { output } : {}), ...(refs.length ? { acceptanceCriterionRefs: refs } : {}) };
    })
    .catch((error) => completedCheck("database", "数据库检查", "failed", command, error instanceof Error ? error.message : "数据库检查失败", started, startedAt, undefined, expected));
}

function terminateRuntimeProcess(child: ChildProcessByStdio<null, Readable, Readable>, signal: NodeJS.Signals) {
  if (child.pid) {
    try { signalTree(child.pid, signal); return; } catch { /* The group may have exited already. */ }
  }
  if (process.platform !== 'win32') child.kill(signal);
}

function completedCheck(kind: ProjectRuntimeCheckResult["kind"], label: string, status: "passed" | "failed", target: string, message: string, started: number, startedAt: string, statusCode?: number, expected?: string[]): ProjectRuntimeCheckResult {
  const finished = Date.now();
  return { kind, label, status, target, message, startedAt, finishedAt: new Date(finished).toISOString(), durationMs: finished - started, ...expectedRefs(expected), ...(statusCode !== undefined ? { statusCode } : {}) };
}

function skippedCheck(kind: ProjectRuntimeCheckResult["kind"], label: string, target: string, message: string, started: number, startedAt: string, expected?: string[]): ProjectRuntimeCheckResult {
  const finished = Date.now();
  return { kind, label, status: "skipped", target, message, startedAt, finishedAt: new Date(finished).toISOString(), durationMs: finished - started, ...expectedRefs(expected) };
}

function recordCheckFailure(service: ProjectService, projectId: string, error: unknown, expectedRunId?: string) {
  const state = service.agentStatus(projectId);
  if (!state?.runtime?.checks || state.runtime.checks.status !== "running" || expectedRunId && (state.runtime.runId !== expectedRunId || state.runtime.checks.runId !== expectedRunId)) return;
  const message = error instanceof Error ? error.message : "运行检查失败";
  state.runtime.checks = { ...state.runtime.checks, status: "failed", finishedAt: new Date().toISOString() };
  state.runtime.logs = [...state.runtime.logs, `[${clock()}] WARN 运行检查异常：${message}`].slice(-200);
  service.updateAgentState(projectId, state);
}

function delay(milliseconds: number) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function clock() {
  return new Date().toLocaleTimeString("zh-CN", { hour12: false });
}

export function runtimeConfigFingerprint(config: ProjectRuntimeConfig) {
  const normalized = {
    workspacePath: config.workspacePath,
    startCommand: config.startCommand || "",
    port: config.port || 0,
    pageCheckPath: config.pageCheckPath || "",
    apiHealthCheckPath: config.apiHealthCheckPath || "",
    databaseCheckCommand: config.databaseCheckCommand || ""
  };
  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex").slice(0, 24);
}
