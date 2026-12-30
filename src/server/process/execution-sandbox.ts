import { workspaceWriteInvocation } from "./workspace-write-invocation.mjs";
import { execFileSync } from "node:child_process";
import { accessSync, constants, existsSync, realpathSync, statSync } from "node:fs";
import { ProviderRuntimeError } from "../../services/provider-runtime-error";

/**
 * OS-level boundary used for untrusted project validation and embedded agent
 * commands. The existing cwd/path checks remain the first line of defence;
 * this layer is deliberately capability based so hosts without a sandbox do
 * not silently pretend to have one.
 */
export type ExecutionSandboxMode = "auto" | "required" | "off";
export type ExecutionSandboxKind = "macos-sandbox-exec" | "linux-bwrap" | "workspace-boundary" | "disabled";
export type ExecutionSandboxStatus = { mode: ExecutionSandboxMode; kind: ExecutionSandboxKind; available: boolean; detail: string };

function executable(name: string) {
  try {
    const result = execFileSync("sh", ["-lc", `command -v ${name}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 1500 }).trim();
    return result || undefined;
  } catch { return undefined; }
}

let macSandboxAvailable: boolean | undefined;
let bubblewrapAvailable: boolean | undefined;

function canUseMacSandbox() {
  if (macSandboxAvailable !== undefined) return macSandboxAvailable;
  const binary = executable("sandbox-exec") || "/usr/bin/sandbox-exec";
  try { execFileSync(binary, ["-p", "(version 1) (allow default)", "true"], { stdio: "ignore", timeout: 1500 }); macSandboxAvailable = true; }
  catch { macSandboxAvailable = false; }
  return macSandboxAvailable;
}

function linuxBwrapBinary() {
  const fromPath = executable("bwrap");
  if (fromPath) return fromPath;
  for (const candidate of ["/usr/bin/bwrap", "/bin/bwrap", "/usr/local/bin/bwrap"]) {
    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return realpathSync(candidate);
    } catch {}
  }
  return undefined;
}

function canUseBubblewrap() {
  if (bubblewrapAvailable !== undefined) return bubblewrapAvailable;
  const binary = linuxBwrapBinary();
  if (!binary) return (bubblewrapAvailable = false);
  const trueBin = existsSync("/usr/bin/true") ? "/usr/bin/true" : "/bin/true";
  try { execFileSync(binary, ["--ro-bind", "/", "/", "--", trueBin], { stdio: "ignore", timeout: 1500 }); bubblewrapAvailable = true; }
  catch { bubblewrapAvailable = false; }
  return bubblewrapAvailable;
}

export function executionSandboxModeFromEnvironment(): ExecutionSandboxMode {
  const value = process.env.SPECPILOT_EXECUTION_SANDBOX?.trim().toLowerCase();
  return value === "off" || value === "disabled" ? "off" : value === "required" ? "required" : "auto";
}

export function executionSandboxStatus(mode: ExecutionSandboxMode = executionSandboxModeFromEnvironment()): ExecutionSandboxStatus {
  if (mode === "off") return { mode, kind: "disabled", available: false, detail: "操作系统沙箱已由配置关闭；仍保留工作区路径、超时和输出边界" };
  if (process.platform === "darwin" && (executable("sandbox-exec") || existsSync("/usr/bin/sandbox-exec")) && canUseMacSandbox()) return { mode, kind: "macos-sandbox-exec", available: true, detail: "macOS sandbox-exec 可用" };
  if (process.platform === "linux" && canUseBubblewrap()) return { mode, kind: "linux-bwrap", available: true, detail: "Linux bubblewrap 可用" };
  return { mode, kind: "workspace-boundary", available: mode !== "required", detail: "当前主机没有可用 OS 沙箱，使用路径校验、超时与输出上限；无 OS 文件写入隔离" };
}

export type SandboxedInvocation = ReturnType<typeof workspaceWriteInvocation> & { status: ExecutionSandboxStatus };

export function sandboxedInvocation(command: string, args: string[], cwd: string, mode: ExecutionSandboxMode = executionSandboxModeFromEnvironment(), env: NodeJS.ProcessEnv = process.env): SandboxedInvocation {
  const status = executionSandboxStatus(mode);
  if (mode === "required" && !status.available) throw new ProviderRuntimeError("EXECUTION_SANDBOX_UNAVAILABLE", status.detail);
  if (process.platform === "win32" && mode === "auto")
    return { ...workspaceWriteInvocation(command, args, { cwd, env, network: "local", allowWindowsBoundary: true }), status };
  if (!status.available || status.kind === "workspace-boundary" || status.kind === "disabled") return { command, args, env, cleanup() {}, status };
  const binary = status.kind === "macos-sandbox-exec" ? executable("sandbox-exec") || "/usr/bin/sandbox-exec" : linuxBwrapBinary() || "bwrap";
  return { ...workspaceWriteInvocation(command, args, { cwd, env, network: "local", binary }), status };
}
