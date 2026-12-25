import { workspaceWriteInvocation } from "../server/process/workspace-write-invocation.mjs";
import { supportedCliFlags } from './provider-cli-flags';
import { readOnlyInvocation } from '../server/process/read-only-invocation.mjs';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compactProviderFailureMessage, isProviderUnavailableMessage, redactProviderFailureSecrets } from "../domain/project/agentFailure";
import type { AgentProfile, AppSettings } from "../domain/project/types";
import { type DurableOptions, DurableProcessError, runDurableProcess } from "../server/process/durable-process";
import { providerAdapter, providerInvocation, supportsCliImages } from './provider-adapters';
import { runEmbeddedModelAgent } from './provider-agent-loop';
import { IMPLEMENTATION_CLI_TIMEOUT_MS, PROTOTYPE_STUDIO_TIMEOUT_MS, resolveAgentWorkspace } from './provider-config';
import { parseJson } from './provider-json';
import { type ProcessLifecycleHandler, type ProcessOutputHandler, runProcess } from './provider-process';
import { ProviderRuntimeError, throwIfCancelled } from './provider-runtime-error';
import { secureCodingInstructions } from './secure-coding-policy';
import { isolatedProviderEnvironment } from '../server/process/execution-environment';
import { cleanupTaskContextDirectory } from '../server/process/task-context-files.mjs';
import { writeCliTaskContext, type ImplementationTaskContext } from './implementation-task-context';

export const PROVIDER_RETRY_BASE_DELAY_MS = 15_000;

/** Keep provider failures useful for diagnosis without persisting credentials. */
export function sanitizeProviderDiagnostic(stderr: string, maxLength = 2000) {
  return redactProviderFailureSecrets(stderr.trim()).slice(-maxLength);
}

export function providerProcessFailure(profileName: string, stderr: string) {
  const message = compactProviderFailureMessage(stderr, `${profileName} 执行失败`);
  const code = isProviderUnavailableMessage(stderr)
    ? "AGENT_PROVIDER_UNAVAILABLE"
    : "AGENT_EXECUTION_FAILED";
  const diagnostic = sanitizeProviderDiagnostic(stderr);
  return new ProviderRuntimeError(code, message, undefined, diagnostic || undefined);
}

export function providerRetryDelay(attempt: number) {
  return Math.min(45_000, PROVIDER_RETRY_BASE_DELAY_MS * 2 ** Math.max(0, attempt - 1));
}

export async function waitForProviderRetry(signal: AbortSignal | undefined, attempt: number) {
  throwIfCancelled(signal);
  const delay = providerRetryDelay(attempt);
  await new Promise<void>((resolveDelay, reject) => {
    const onAbort = () => { clearTimeout(timer); reject(signal?.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolveDelay(); }, delay);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function runPrototypeStudio(provider: AgentProfile, settings: AppSettings, workspace: string, prompt: string, timeout = PROTOTYPE_STUDIO_TIMEOUT_MS, maxAttempts = 3, signal?: AbortSignal, imagePaths: string[] = [], onActivity?: (summary: string) => void) {
  const deadline = Date.now() + timeout;
  throwIfCancelled(signal);
  // The embedded editor applies the skill in its system message on every turn.
  const editPrompt = provider.kind === "model" ? prompt : `${prompt}\n\n${secureCodingInstructions()}`;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    throwIfCancelled(signal);
    const attemptTimeout = deadline - Date.now();
    if (attemptTimeout <= 0) throw new ProviderRuntimeError("AGENT_TIMEOUT", "原型编辑预算已用尽");
    try {
      if (provider.kind === "model") {
        const controller = new AbortController();
        const abortFromCaller = () => controller.abort();
        signal?.addEventListener("abort", abortFromCaller, { once: true });
        const timer = setTimeout(() => controller.abort(), attemptTimeout);
        try { await runEmbeddedModelAgent(provider, settings, workspace, editPrompt, controller.signal, undefined, imagePaths); }
        catch (error) {
          throwIfCancelled(signal);
          if (controller.signal.aborted) throw new ProviderRuntimeError("AGENT_TIMEOUT", "原型编辑超时，当前版本已保留");
          throw error;
        } finally { clearTimeout(timer); signal?.removeEventListener("abort", abortFromCaller); }
        return;
      }
      if (imagePaths.length && !supportsCliImages(provider.id)) throw new ProviderRuntimeError("ANALYSIS_IMAGE_PROVIDER_UNSUPPORTED", "当前原型 Agent 不支持图片输入，请选择已接入图片传输的 Agent 或视觉模型");
      const result = await runCli(provider, workspace, editPrompt, "workspace-write", attemptTimeout, signal, (stream, line) => {
        if (stream === "stdout" && providerAdapter(provider.id).capabilities.outputFormat !== "text" && !signal?.aborted) onActivity?.(line);
        if (process.env.DEBUG_PROTOTYPE) console.log(`[studio:${stream}] ${line.slice(0, 160)}`);
      }, "low", undefined, undefined, imagePaths);
      if (result.code !== 0) {
        console.error(`[studio:failed] ${provider.name} (code ${result.code}):`, sanitizeProviderDiagnostic(result.stderr || result.stdout));
        const indexFile = join(workspace, "artifact", "index.html");
        const interactionsFile = join(workspace, "artifact", "specpilot-interactions.json");
        if (existsSync(indexFile) && statSync(indexFile).size > 0 && existsSync(interactionsFile)) {
          try {
            const manifest = JSON.parse(readFileSync(interactionsFile, "utf8"));
            if (Array.isArray(manifest.interactions) && manifest.interactions.length > 0) {
              return;
            }
          } catch {}
        }
        throw providerProcessFailure(provider.name, result.stderr);
      }
      return;
    } catch (error) {
      throwIfCancelled(signal);
      lastError = error;
      if (attempt >= maxAttempts || !isTransientProviderFailure(error)) throw error;
      // Attempts and backoff share this invocation's deadline.
      if (deadline - Date.now() <= providerRetryDelay(attempt)) throw error;
      await waitForProviderRetry(signal, attempt);
    }
  }
  throw lastError instanceof Error ? lastError : new ProviderRuntimeError("AGENT_EXECUTION_FAILED", `${provider.name} 原型生成失败`);
}

export function isTransientProviderFailure(error: unknown) {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  if (code === "AGENT_TIMEOUT" || code === "PROTOTYPE_GENERATION_TIMEOUT" || code === "AGENT_CANCELLED") return false;
  const message = error instanceof Error ? error.message : String(error || "");
  return /(?:HTTP\s*5\d\d|status\s*5\d\d|503|502|server[_ -]?overloaded|servers?\s+(?:are\s+)?(?:currently\s+)?overloaded|temporarily unavailable|stream disconnected|upstream|rate.?limit|timeout|超时|reconnect|(?:at|当前) capacity|capacity (?:is )?(?:currently )?(?:full|limited|unavailable)|容量已满)/i.test(message);
}

export function shouldPreservePrototypeAfterVisualRepairFailure(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  if (["AGENT_AUTH_REQUIRED", "AGENT_RATE_LIMITED", "AGENT_MODEL_UNAVAILABLE", "AGENT_PERMISSION_REQUIRED"].includes(String(code))) return true;
  if (code === "AGENT_TIMEOUT" || code === "PROTOTYPE_STAGE_BUDGET_EXHAUSTED" || code === "PROTOTYPE_VISUAL_IMAGE_INPUT_REQUIRED" || isTransientProviderFailure(error)) return true;
  const message = error instanceof Error ? error.message : String(error || "");
  return /(?:auth[_ -]?unavailable|invalidated oauth token|unauthorized|authentication required)/i.test(message);
}

export async function runCliJson(profile: AgentProfile, settings: AppSettings, prompt: string, mode: "read-only" | "workspace-write", signal?: AbortSignal, maxAttempts = 3, imagePaths: string[] = [], onDelta?: (text: string, replace?: boolean) => void, onTool?: (name: string, status?: string) => void, durable?: DurableOptions, timeout = 10 * 60 * 1000, taskContext?: CliTaskContext) {
  const workspace = resolveAgentWorkspace(settings.workspacePath);
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    throwIfCancelled(signal);
    try {
      const result = await runCli(profile, workspace, prompt, mode, timeout, signal, (stream, line) => {
        if (process.env.DEBUG_PROTOTYPE || process.stdout.isTTY) {
          console.log(`[cli-json:${stream}] ${line.slice(0, 100)}`);
        }
      }, "medium", undefined, durable, imagePaths, undefined, onDelta, onTool, undefined, undefined, taskContext);
      if (result.code !== 0) throw providerProcessFailure(profile.name, result.stderr);
      try {
        return parseJson(result.stdout || result.stderr);
      } catch (error) {
        const output = (result.stdout || result.stderr).trim().slice(-1200);
        throw new ProviderRuntimeError("AGENT_JSON_INVALID", `${error instanceof Error ? error.message : "Agent JSON 解析失败"}：${output}`);
      }
    } catch (error) {
      throwIfCancelled(signal);
      lastError = error;
      if (attempt >= maxAttempts || !isTransientProviderFailure(error)) throw error;
      await waitForProviderRetry(signal, attempt);
    }
  }
  throw lastError instanceof Error ? lastError : new ProviderRuntimeError("AGENT_EXECUTION_FAILED", `${profile.name} 执行失败`);
}

type CliTaskContext = { files: ImplementationTaskContext["files"]; onPrompt?: (prompt: string) => void };

export async function runCli(profile: AgentProfile, workspace: string, prompt: string, mode: "read-only" | "workspace-write", timeout = IMPLEMENTATION_CLI_TIMEOUT_MS, signal?: AbortSignal, onOutput?: ProcessOutputHandler, reasoningEffort?: "low" | "medium" | "high", onLifecycle?: ProcessLifecycleHandler, durable?: DurableOptions, imagePaths: string[] = [], sessionId?: string, onDelta?: (text: string, replace?: boolean) => void, onTool?: (name: string, status?: string) => void, onProgressText?: (text: string, replace?: boolean) => void, onActivity?: (summary: string) => void, taskContext?: CliTaskContext) {
  const command = profile.command;
  if (!command) throw new ProviderRuntimeError("AGENT_COMMAND_MISSING", `${profile.name} 未配置命令`);
  throwIfCancelled(signal);
  const probeStartedAt = Date.now();
  const supportedFlags = await supportedCliFlags(profile, timeout, signal, Boolean(durable?.antigravitySession));
  throwIfCancelled(signal);
  timeout -= Date.now() - probeStartedAt;
  if (timeout <= 0) throw new ProviderRuntimeError('AGENT_TIMEOUT', 'Agent 能力探测超时');
  if (profile.id === 'antigravity' && !durable?.antigravitySession && mode === 'workspace-write' && !supportedFlags.includes('--dangerously-skip-permissions')) {
    throw new ProviderRuntimeError('AGENT_PERMISSION_REQUIRED', '当前 agy 未确认支持非交互执行权限参数，请升级 CLI 后重试');
  }
  const makeInvocation = (text: string) => providerInvocation(profile, { workspace, prompt: text, mode, model: profile.model, reasoningEffort, imagePaths, sessionId, supportedFlags, claudeControl: profile.id === 'claude' && mode === 'workspace-write' && Boolean(durable?.claudeSession) });
  const invocation = makeInvocation(prompt);
  if (profile.id === 'antigravity' && durable?.antigravitySession) {
    if (!['--stdio','--gemini-dir','--app-data-dir','--sandbox'].every(flag => supportedFlags.includes(flag))) throw new ProviderRuntimeError('AGY_SESSION_UNSUPPORTED', '当前 agy 未确认支持私有原生会话，请升级后重试');
    Object.assign(invocation, { args: ['acp', '--stdio', '--sandbox', '--disable-telemetry', '--app-data-dir', 'state', '--gemini-dir', '__SPECPILOT_AGY_CONTEXT__'], outputFormat: 'antigravity-acp', transport: { format: 'antigravity-acp', prompt, cwd: workspace, mode, model: profile.model?.trim() === 'default' ? undefined : profile.model?.trim(), reasoningEffort, sessionId: durable.antigravitySession.id } });
  }
  if (profile.id === "claude" && durable?.claudeSession) {
    const session = durable.claudeSession;
    invocation.args.push(session.source ? "--resume" : "--session-id", session.id);
    if (invocation.transport) { invocation.transport.sessionId = session.id; invocation.transport.readRoots = session.readRoots; }
    const userSettings = join(process.env.HOME || "", ".claude", "settings.json");
    if (existsSync(userSettings)) invocation.args.push("--settings", userSettings);
  }
  let prepareTaskContext: Parameters<typeof runDurableProcess>[0]["prepareTaskContext"] = taskContext ? (directory: string) => {
    writeCliTaskContext(directory, workspace, taskContext.files);
    const contextPrompt = `${prompt}\n\n冻结资料目录（只读）：${JSON.stringify(directory)}。将 frozenTaskContext 或 contextPath 中的相对路径拼到该目录按需读取；不要修改其中的文件，也不要将该目录作为工作目录。`;
    taskContext.onPrompt?.(contextPrompt);
    return makeInvocation(contextPrompt);
  } : undefined;
  const environment = { ...isolatedAgentEnvironment(), ...invocation.env };
  const requireWorkspaceSandbox = mode === 'workspace-write' && profile.id !== 'codex';
  // Private native Claude sessions need writable scratch for their transcript,
  // while the business workspace remains OS-enforced read-only.
  const requireReadOnlySandbox = mode === 'read-only' && (
    providerAdapter(profile.id).capabilities.readOnlyPolicy === 'os-sandbox' ||
    profile.id === 'claude' && Boolean(durable?.claudeSession) || profile.id === 'antigravity' && Boolean(durable?.antigravitySession)
  );
  if (durable) {
    try {
      const nativeDiscussion = profile.id === 'codex' && durable.run?.kind === 'conversation' && durable.codexSession && (durable.codexSession.workspaceTurn || mode === 'read-only' && !imagePaths.length);
      const nativeInvocation = nativeDiscussion ? {
        args: ['app-server'], outputFormat: 'codex-app-server' as const,
        transport: { format: 'codex-app-server' as const, prompt, resumePrompt: durable.codexSession!.resumePrompt, sessionId: durable.codexSession!.resumeId, previousTurnId: durable.codexSession!.previousTurnId, cwd: workspace, mode, model: profile.model, reasoningEffort, imagePaths },
        ...(durable.codexSession!.workspaceTurn ? {} : { fallback: invocation })
      } : invocation;
      if (nativeDiscussion && prepareTaskContext) {
        const freeze = prepareTaskContext;
        prepareTaskContext = directory => {
          const prepared = freeze(directory);
          const fullPrompt = prepared.transport?.prompt;
          if (typeof fullPrompt !== "string") throw new ProviderRuntimeError("TASK_CONTEXT_INVALID", "冻结资料缺少传输输入");
          return { ...nativeInvocation, transport: { ...nativeInvocation.transport,
            prompt: fullPrompt, resumePrompt: (durable.codexSession!.resumePrompt || prompt) + fullPrompt.slice(prompt.length) },
            fallback: prepared };
        };
      }
      const result = await runDurableProcess({ command, ...nativeInvocation, readOnlySandbox: requireReadOnlySandbox, workspaceSandbox: requireWorkspaceSandbox, cwd: workspace, timeout, signal, env: environment, prepareTaskContext }, {
        ...durable,
        ...((onDelta || onTool || onProgressText || onActivity || durable.onEvent) ? { onEvent: (handle, event) => {
          if (event.type === 'reply' && typeof event.text === 'string') onDelta?.(event.text, event.replace);
          if (event.type === 'progress' && typeof event.text === 'string') onProgressText?.(event.text, event.replace);
          if (event.type === 'activity' && typeof event.summary === 'string') onActivity?.(event.summary);
          if (event.type === 'tool' && event.name) onTool?.(event.name, event.status);
          durable.onEvent?.(handle, event);
        } } : {})
      });
      if (result.reason !== "exit") throw new ProviderRuntimeError(result.reason === "timeout" ? "AGENT_TIMEOUT" : result.reason === "cancelled" ? "AGENT_CANCELLED" : "AGENT_START_FAILED", result.reason === "timeout" ? "Agent 执行超时" : result.reason === "cancelled" ? "Agent 执行已取消" : result.stderr);
      if (result.protocolError) throw new ProviderRuntimeError(result.protocolErrorCode || "AGENT_PROTOCOL_INVALID", result.protocolError);
      return { code: result.code ?? 1, stdout: result.stdout, stderr: result.stderr, ...(result.sessionId ? { sessionId: result.sessionId, turnId: result.turnId } : {}) };
    } catch (error) {
      if (error instanceof DurableProcessError) throw new ProviderRuntimeError(error.code, error.message);
      throw error;
    }
  }
  const scratch = prepareTaskContext ? mkdtempSync(join(tmpdir(), "specpilot-implementation-")) : undefined;
  const directory = scratch ? join(scratch, "task-context") : undefined;
  try {
    const activeInvocation = directory ? prepareTaskContext!(directory) : invocation;
    const execution = requireReadOnlySandbox ? readOnlyInvocation(command, activeInvocation.args, workspace, environment) : requireWorkspaceSandbox ? workspaceWriteInvocation(command, activeInvocation.args, { cwd: workspace, env: environment, network: "provider" }) : { command, args: activeInvocation.args, env: environment, cleanup() {} };
    try {
      const result = await runProcess(execution.command, execution.args, workspace, timeout, signal, execution.env, onOutput, onLifecycle, activeInvocation.outputFormat, "off", activeInvocation.transport, undefined, onDelta, onTool, onProgressText, onActivity);
      if (result.protocolError) throw new ProviderRuntimeError(result.protocolErrorCode || "AGENT_PROTOCOL_INVALID", result.protocolError);
      return result;
    } finally { execution.cleanup(); }
  } finally {
    if (directory) cleanupTaskContextDirectory(directory);
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

export function isolatedAgentEnvironment() {
  const environment = isolatedProviderEnvironment();
  delete environment.CODEX_THREAD_ID;
  delete environment.CODEX_INTERNAL_ORIGINATOR_OVERRIDE;
  return environment;
}
