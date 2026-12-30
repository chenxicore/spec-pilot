import { cliLaunch } from '../server/process/cli-launch.mjs';
import { signalTree } from '../server/process/process-tree.mjs';
import { preparePromptFile } from '../server/process/provider-prompt-file.mjs';
import { spawn } from 'node:child_process';
import { createAgentProtocol, type AgentTransport, type AgentWireFormat } from '../server/process/agent-protocol.mjs';
import { createProviderSilenceMonitor } from '../server/process/provider-silence.mjs';
import { sandboxedInvocation, type ExecutionSandboxMode } from '../server/process/execution-sandbox';
import { ProviderRuntimeError, throwIfCancelled } from './provider-runtime-error';
import type { AgentCallRecorder } from '../server/process/agent-call-records.mjs';
export type ProcessOutputStream = "stdout" | "stderr";

export type ProcessOutputHandler = (stream: ProcessOutputStream, line: string) => void;
export const PROCESS_OUTPUT_MAX_BYTES = 8 * 1024 * 1024;

export type ProcessLifecycleHandler = (event: { type: "started"; pid: number; command: string; cwd: string; startedAt: string } | { type: "exited"; pid: number; code: number | null; exitedAt: string }) => void;

export type ProcessTerminationOptions = { terminationGraceMs?: number; groupPollMs?: number };

export function runProcess(command: string, args: string[], cwd: string, timeout: number, signal?: AbortSignal, env: NodeJS.ProcessEnv = process.env, onOutput?: ProcessOutputHandler, onLifecycle?: ProcessLifecycleHandler, outputFormat?: AgentWireFormat, sandboxMode: ExecutionSandboxMode = "off", transport?: AgentTransport, callRecorder?: AgentCallRecorder, onDelta?: (text: string, replace?: boolean) => void, onTool?: (name: string, status?: string) => void, onProgressText?: (text: string, replace?: boolean) => void, onActivity?: (summary: string) => void, termination: ProcessTerminationOptions = {}): Promise<{ code: number; stdout: string; stderr: string; protocolError?: string; protocolErrorCode?: string; sessionId?: string }> {
  return new Promise((resolveProcess, rejectProcess) => {
    throwIfCancelled(signal);
    const promptInput = preparePromptFile(args, transport);
    let invocation, child: ReturnType<typeof spawn>;
    try {
      invocation = sandboxedInvocation(command, promptInput.args, cwd, sandboxMode, env);
      const cli = cliLaunch(invocation.command, invocation.args);
      child = spawn(cli.file, cli.args, { windowsHide: true, windowsVerbatimArguments: cli.windowsVerbatimArguments, cwd, env: invocation.env, detached: true, stdio: [transport ? "pipe" : "ignore", "pipe", "pipe"] });
    } catch (error) { invocation?.cleanup(); promptInput.cleanup(); throw error; }
    child.stdout!.setEncoding("utf8"); child.stderr!.setEncoding("utf8");
    let protocolCompleted = false;
    let protocolFailed = false;
    const silence = createProviderSilenceMonitor(summary => onOutput?.('stdout', summary));
    const protocol = outputFormat ? createAgentProtocol(outputFormat, {
      ...transport,
      commentary: (text, replace) => { silence.activity(); if (!aborted && !timedOut && !settled) onProgressText?.(text, replace); },
      reply: (text, replace) => { silence.activity(); callRecorder?.reply(text, replace); if (!aborted && !timedOut && !settled) onDelta?.(text, replace); },
      tool: (name, status) => { silence.activity(); callRecorder?.tool(name, status); if (!aborted && !timedOut && !settled) onTool?.(name, status); },
      activity: summary => { silence.activity(); if (!aborted && !timedOut && !settled) { onOutput?.("stdout", summary); onActivity?.(summary); } },
      send: value => { if (!aborted && !timedOut && !settled && child.stdin?.writable) child.stdin.write(JSON.stringify(value) + "\n"); },
      complete: () => { protocolCompleted = true; child.stdin?.end(); stopProcessGroup(100); },
      failed: () => { protocolFailed = true; stopProcessGroup(100); }
    }) : undefined;
    const startedAt = new Date().toISOString();
    if (child.pid) onLifecycle?.({ type: "started", pid: child.pid, command: invocation.command, cwd, startedAt });
    let stdout = "";
    let stderr = "";
    let stdoutBuffer = "";
    let stderrBuffer = "";
    let settled = false;
    let aborted = Boolean(signal?.aborted);
    let timedOut = false;
    let outputLimited = false;
    let outputBytes = 0;
    const silenceTimer = setInterval(() => {
      if (!aborted && !timedOut && !settled) silence.check();
    }, 1000);
    silenceTimer.unref();
    let exitObserved = false;
    let groupShutdownComplete = false;
    let processExitCode: number | null = null;
    let exitFallbackTimer: ReturnType<typeof setTimeout> | undefined;
    let groupShutdownTimer: ReturnType<typeof setTimeout> | undefined;
    let killAt = Infinity;
    let pendingStartError: ProviderRuntimeError | undefined;
    const grace = Math.max(0, Math.min(2000, termination.terminationGraceMs ?? 2000));
    const pollMs = Math.max(10, Math.min(250, termination.groupPollMs ?? 50));
    const cleanup = () => {
      invocation.cleanup();
      promptInput.cleanup();
      clearTimeout(timer);
      clearInterval(silenceTimer);
      protocol?.abort();
      if (exitFallbackTimer) clearTimeout(exitFallbackTimer);
      if (groupShutdownTimer) clearTimeout(groupShutdownTimer);
      signal?.removeEventListener("abort", onAbort);
    };
    const terminateProcessGroup = (signalName: NodeJS.Signals) => {
      if (!child.pid) return;
      try { signalTree(child.pid, signalName); } catch { if (process.platform !== 'win32') child.kill(signalName); }
    };
    const finishError = (error: ProviderRuntimeError) => {
      if (settled) return;
      settled = true;
      cleanup();
      callRecorder?.finish(error.code === 'AGENT_CANCELLED' ? 'cancelled' : error.code === 'AGENT_TIMEOUT' ? 'timed-out' : 'failed', error.code);
      rejectProcess(error);
    };
    const groupAlive = () => {
      if (!child.pid) return false; // Failed spawn: no group was created.
      try { signalTree(child.pid, 0); return true; }
      catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
    };
    const confirmGroupExit = () => {
      if (settled || groupShutdownComplete) return;
      if (!groupAlive()) {
        groupShutdownComplete = true;
        if (groupShutdownTimer) clearTimeout(groupShutdownTimer);
        groupShutdownTimer = undefined;
        if (pendingStartError) finishError(pendingStartError);
        else settleProcess(processExitCode);
        return;
      }
      if (Date.now() >= killAt) terminateProcessGroup('SIGKILL');
      groupShutdownTimer = setTimeout(confirmGroupExit, pollMs);
    };
    const stopProcessGroup = (graceMs: number) => {
      if (settled || groupShutdownComplete) return;
      killAt = Math.min(killAt, Date.now() + Math.min(grace, graceMs));
      if (groupShutdownTimer) return;
      terminateProcessGroup('SIGTERM');
      confirmGroupExit();
    };
    const onAbort = () => {
      aborted = true;
      protocol?.abort();
      stopProcessGroup(2000);
    };
    const stopForOutputLimit = () => {
      if (outputLimited) return;
      outputLimited = true;
      stopProcessGroup(2000);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      protocol?.abort();
      stopProcessGroup(2000);
    }, timeout);
    const readOutput = (stream: ProcessOutputStream, chunk: string) => {
      if (settled) return;
      const text = chunk;
      outputBytes += Buffer.byteLength(text, "utf8");
      if (outputBytes > PROCESS_OUTPUT_MAX_BYTES) { stopForOutputLimit(); return; }
      if (protocol && stream === "stdout") { protocol.push(text); return; }
      if (!protocol && stream === 'stdout') callRecorder?.reply(text);
      if (!protocol && stream === 'stdout') silence.activity();
      if (outputFormat === 'antigravity-jsonl' && stream === 'stderr') {
        // AGY_ERROR diagnostics can contain prompts/tool data; expose only the
        // classified terminal result, never the raw diagnostic in task logs.
        stderr = 'Antigravity 输出了诊断信息，请在原生客户端查看';
        return;
      }
      if (stream === "stdout") {
        stdout += text;
        stdoutBuffer += text;
      } else {
        stderr += text;
        stderrBuffer += text;
      }
      flushOutput(stream, false);
    };
    const flushOutput = (stream: ProcessOutputStream, final: boolean) => {
      const buffer = stream === "stdout" ? stdoutBuffer : stderrBuffer;
      const parts = buffer.split(/\r\n|\n|\r/);
      const remainder = final ? "" : (parts.pop() || "");
      if (stream === "stdout") stdoutBuffer = remainder;
      else stderrBuffer = remainder;
      parts.forEach((line) => { if (line) onOutput?.(stream, line); });
      if (final && remainder) onOutput?.(stream, remainder);
    };
    child.stdout!.on("data", (chunk: string) => readOutput("stdout", chunk));
    child.stderr!.on("data", (chunk: string) => readOutput("stderr", chunk));
    signal?.addEventListener("abort", onAbort, { once: true });
    if (aborted) onAbort();
    child.on("error", (error) => {
      pendingStartError = new ProviderRuntimeError('AGENT_START_FAILED', error.message);
      stopProcessGroup(100);
    });
    function settleProcess(code: number | null) {
      if (settled) return;
      if (!groupShutdownComplete || !exitObserved && !aborted && !timedOut && !outputLimited && !protocolCompleted && !protocolFailed) return;
      flushOutput("stdout", true);
      flushOutput("stderr", true);
      if (aborted) return finishError(new ProviderRuntimeError("AGENT_CANCELLED", `${command} 已取消`));
      if (timedOut) return finishError(new ProviderRuntimeError("AGENT_TIMEOUT", `${command} 执行超时`));
      if (outputLimited) return finishError(new ProviderRuntimeError("AGENT_OUTPUT_LIMIT", `${command} 输出超过 8 MiB 上限`));
      const decoded = protocol?.finish();
      if (decoded) callRecorder?.reply(decoded.stdout, true);
      callRecorder?.finish(code === 0 && !decoded?.protocolError ? 'succeeded' : 'failed', decoded?.protocolErrorCode || (decoded?.protocolError ? 'AGENT_PROTOCOL_INVALID' : code === 0 ? '' : 'AGENT_EXECUTION_FAILED'));
      settled = true;
      cleanup();
      if (child.pid) onLifecycle?.({ type: "exited", pid: child.pid, code, exitedAt: new Date().toISOString() });
      resolveProcess({ code: decoded?.protocolError || protocolFailed ? code || 1 : protocolCompleted ? 0 : code ?? 1, stdout: decoded?.stdout ?? stdout, stderr, ...(decoded?.protocolError ? { protocolError: decoded.protocolError, ...(decoded.protocolErrorCode ? { protocolErrorCode: decoded.protocolErrorCode } : {}) } : {}), ...(decoded?.sessionId ? { sessionId: decoded.sessionId } : {}) });
    };
    child.on("exit", (code) => {
      exitObserved = true;
      processExitCode = code;
      // An already absent group has no descendants to wait for. Drain normal
      // stdout via close; the fallback only covers inherited open pipe handles.
      if (!groupAlive()) groupShutdownComplete = true;
      else stopProcessGroup(100);
      exitFallbackTimer = setTimeout(() => settleProcess(code), 250);
    });
    child.stdin?.on("error", () => { if (!settled && !protocolCompleted) { protocolFailed = true; stopProcessGroup(100); } });
    protocol?.start();
    if (transport?.stdin !== undefined || transport?.promptFile !== undefined) child.stdin?.end(transport.stdin);
    child.on("close", (code) => {
      exitObserved = true;
      processExitCode = code;
      if (!groupShutdownComplete) stopProcessGroup(100);
      settleProcess(code);
    });
  });
}

export function isProcessAlive(pid: number) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
