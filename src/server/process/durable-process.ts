import { treeGone } from './process-tree.mjs';
import type { WorkspaceInteraction, WorkspaceAnswers } from '../../domain/project/workspace-interaction';
import { interactionSafe, normalizeQuestions, validQuestionAnswers } from './workspace-interaction.mjs';
import type { AgentTransport, AgentWireFormat } from './agent-protocol.mjs';
import { createPublicEventReader } from './public-event-journal.mjs';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentProcessHandle } from '../../domain/project/types';
import type { AgentRunIdentity } from '../../domain/project/run-identity';
import { cleanupTaskContextDirectory, durableTaskContextLocation, taskContextDirectoryForLocation, type TaskContextLocation } from './task-context-files.mjs';

export type DurableResult = { reason: 'exit' | 'cancelled' | 'timeout' | 'start-failed'; code: number | null; signal: string | null; stdout: string; stderr: string; protocolError?: string; protocolErrorCode?: string; sessionId?: string; turnId?: string; usageBaseline?: import('./provider-token-usage.mjs').AntigravityCounters };
export type DurableRecord = { run?: AgentRunIdentity; sessionBinding?: string; transport?: AgentWireFormat; runToken: string; pid: number; cwd: string; startedAt: string; deadlineAt: string; heartbeatAt: string; status: 'running' | 'exited'; finishedAt?: string; result?: DurableResult; taskContext?: TaskContextLocation; taskContextProcessGroup?: number };
export type DurableOptions = {
  root: string;
  run?: AgentRunIdentity;
  callRecord?: { id: string; secrets: string[] };
  redactions?: string[];
  deadlineAt?: string;
  // Only the Desktop relay has a rolling lease. Commands and provider invocations keep absolute limits.
  relayLease?: boolean;
  interactionTimeoutMs?: number;
  previousConversationId?: string;
  antigravitySession?: { binding: string; id?: string; source?: string };
  claudeSession?: { binding: string; id: string; source?: string; readRoots?: string[] };
  codexSession?: { binding: string; resumeId?: string; previousTurnId?: string; resumePrompt: string; workspaceTurn?: boolean };
  onStart: (handle: AgentProcessHandle) => void;
  onProgress: (handle: AgentProcessHandle, lines: DurableLog[]) => void;
  onEvent?: (handle: AgentProcessHandle, event: DurablePublicEvent) => void;
  isCurrent: () => boolean;
};
export type DurableLog = { stream: 'stdout' | 'stderr'; line: string; at: string };
export type DurablePublicEvent = { sequence: number; at: string; type: 'activity' | 'reply' | 'tool' | 'progress' | 'usage'; inputTokens?: number; outputTokens?: number; contextWindow?: number; cachedInputTokens?: number; cacheWriteInputTokens?: number; summary?: string; text?: string; replace?: boolean; name?: string; status?: string };
export class DurableProcessError extends Error {
  constructor(public readonly code: string, message: string) { super(message); }
}
const pauseSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function atomic(path: string, value: string) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, value, { mode: 0o600 });
  for (let attempt = 0; ; attempt++) {
    try { renameSync(tmp, path); return; }
    catch (error) {
      if (process.platform !== 'win32' || attempt >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException)?.code ?? '')) throw error;
      pauseSync(15);
    }
  }
}
function directory(handle: AgentProcessHandle) {
  if (!handle.recordPath || !/^[a-f0-9-]{36}$/.test(handle.runToken) || resolve(handle.recordPath) !== handle.recordPath || basename(handle.recordPath) !== handle.runToken) return undefined;
  return handle.recordPath;
}
export function readDurableRecord(handle: AgentProcessHandle): DurableRecord | undefined {
  const root = directory(handle);
  if (!root) return undefined;
  const path = join(root, 'record.json');
  for (let attempt = 0; ; attempt++) {
    try {
      const record = JSON.parse(readFileSync(path, 'utf8')) as DurableRecord;
      if (record.runToken !== handle.runToken || record.pid !== handle.pid || record.cwd !== handle.cwd || record.startedAt !== handle.startedAt) return undefined;
      if (!['running', 'exited'].includes(record.status) || !Number.isFinite(Date.parse(record.heartbeatAt))) return undefined;
      return record;
    } catch (error) {
      if (process.platform === 'win32' && attempt < 3 && ['EPERM', 'EBUSY', 'EACCES', 'ENOENT'].includes((error as NodeJS.ErrnoException)?.code ?? '')) {
        pauseSync(15);
        continue;
      }
      return undefined;
    }
  }
}
export function durableIsLive(record: DurableRecord) {
  if (record.status !== 'running' || Date.now() - Date.parse(record.heartbeatAt) > 10_000) return false;
  try { process.kill(record.pid, 0); return true; } catch { return false; }
}

function processIsGone(pid: number) {
  try { process.kill(pid, 0); return false; } catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
}

/** A missed heartbeat is not a death certificate. Detached Provider children
 * can outlive a killed supervisor; never remove their snapshot on that basis. */
export function reapDurableTaskContext(handle: AgentProcessHandle, record?: DurableRecord) {
  const root = directory(handle);
  if (!root) return false;
  const paths = (['run', 'temp'] as const).map(location => ({ location, path: taskContextDirectoryForLocation(root, location) })).filter(item => existsSync(item.path));
  if (!paths.length) return false;
  record ??= readDurableRecord(handle);
  if (!record) return false;
  const group = record.taskContextProcessGroup;
  if (record.status !== 'exited' && (!record.taskContext || !group || !Number.isSafeInteger(group) || group <= 1 || !processIsGone(record.pid) || !treeGone(group))) return false;
  try {
    for (const { location, path } of paths) if (!record.taskContext || record.taskContext === location) cleanupTaskContextDirectory(path);
    return true;
  } catch { return false; } // A later recovery pass can retry.
}
export function ownsDurableProcess(handle: AgentProcessHandle) {
  const root = directory(handle);
  if (!root || !handle.ownerToken) return false;
  try { return readFileSync(join(root, 'owner'), 'utf8') === handle.ownerToken; } catch { return false; }
}
export function renewRelayLease(handle: AgentProcessHandle) {
  if (!ownsDurableProcess(handle)) throw new DurableProcessError('AGENT_OWNER_CHANGED', '通道所有权已失效');
  atomic(join(handle.recordPath!, 'renew-relay'), JSON.stringify({ token: handle.runToken, owner: handle.ownerToken }));
}
export function claimDurableProcess(handle: AgentProcessHandle) {
  if (!readDurableRecord(handle)) return undefined;
  const next = { ...handle, ownerToken: randomUUID(), adoptedAt: new Date().toISOString() };
  atomic(join(next.recordPath!, 'owner'), next.ownerToken);
  return next;
}
export function pendingToolApproval(handle: AgentProcessHandle, runId: string, projectId?: string, secrets: readonly string[] = []): WorkspaceInteraction | undefined {
  const record = readDurableRecord(handle);
  if (record?.run?.kind !== "conversation" || record.run.runId !== runId || projectId !== undefined && record.run.projectId !== projectId || record.status !== "running" || !ownsDurableProcess(handle)) return;
  try {
    const item = JSON.parse(readFileSync(join(handle.recordPath!, "approval.json"), "utf8"));
    if (item.owner !== handle.ownerToken || item.runId !== runId || item.projectId !== record.run.projectId ||
        !/^[a-f0-9-]{36}$/.test(item.id) || !Number.isFinite(item.deadline) || item.deadline > Date.parse(record.deadlineAt) ||
        Date.now() >= item.deadline || existsSync(join(handle.recordPath!, "cancel")) ||
        existsSync(join(handle.recordPath!, "decision-" + item.id)) || !interactionSafe(item, secrets)) return;
    if (item.kind === 'approval' && typeof item.detail === 'string' && item.detail.length <= 4096) return { kind: 'approval', id: item.id, detail: item.detail, deadline: item.deadline };
    const questions = item.kind === 'question' && normalizeQuestions(item.questions);
    if (questions) return { kind: 'question', id: item.id, questions, deadline: item.deadline };
  } catch { return; }
}
function writeDecision(handle: AgentProcessHandle, id: string, decision: object) {
  try {
    writeFileSync(join(handle.recordPath!, "decision-" + id), JSON.stringify({ owner: handle.ownerToken, ...decision }), { mode: 0o600, flag: "wx" });
    return ownsDurableProcess(handle);
  } catch { return false; }
}
export function decideToolApproval(handle: AgentProcessHandle, runId: string, id: string, approved: boolean, projectId?: string, secrets: readonly string[] = []) {
  const pending = pendingToolApproval(handle, runId, projectId, secrets);
  return pending?.kind === 'approval' && pending.id === id && writeDecision(handle, id, { kind: 'approval', approved });
}
export function decideToolQuestion(handle: AgentProcessHandle, runId: string, id: string, input: { skipped: boolean; answers?: WorkspaceAnswers }, projectId?: string, secrets: readonly string[] = []) {
  const pending = pendingToolApproval(handle, runId, projectId, secrets);
  if (pending?.kind !== 'question' || pending.id !== id || !input.skipped && !validQuestionAnswers(pending.questions, input.answers, secrets)) return false;
  return writeDecision(handle, id, { kind: 'question', skipped: input.skipped, ...(input.skipped ? {} : { answers: input.answers }) });
}
export async function steerDurableProcess(handle: AgentProcessHandle, input: { id: string; message: string; deadline?: number }) {
  if (!ownsDurableProcess(handle) || readDurableRecord(handle)?.status !== "running") return false;
  const root = handle.recordPath!;
  const acknowledgment = join(root, "steer-" + input.id + ".json");
  if (!/^[a-f0-9-]{36}$/i.test(input.id)) return false;
  const deadline = input.deadline ?? Date.now() + 6000;
  if (Date.now() >= deadline) return false;
  if (!existsSync(acknowledgment)) atomic(join(root, "steer"), JSON.stringify({ ...input, token: handle.runToken, owner: handle.ownerToken, deadline }));
  while (Date.now() < deadline && ownsDurableProcess(handle)) {
    if (existsSync(acknowledgment)) return readFileSync(acknowledgment, "utf8") === "true";
    if (readDurableRecord(handle)?.status !== "running") return false;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return false;
}

export function cancelDurableProcess(handle: AgentProcessHandle) {
  if (!ownsDurableProcess(handle) || !readDurableRecord(handle)) return false;
  atomic(join(handle.recordPath!, 'cancel'), handle.runToken);
  return true;
}
export function readDurableOutput(handle: AgentProcessHandle) {
  const lines: DurableLog[] = [];
  let cursor = handle.logOffset || 0;
  const root = directory(handle);
  if (!root) return { lines, cursor, caughtUp: true };
  try {
    const path = join(root, 'output.ndjson');
    const size = statSync(path).size;
    const bytes = Buffer.alloc(Math.min(256 * 1024, Math.max(0, size - cursor)));
    const fd = openSync(path, 'r');
    let count: number;
    try { count = readSync(fd, bytes, 0, bytes.length, cursor); } finally { closeSync(fd); }
    const end = bytes.subarray(0, count).lastIndexOf(10);
    if (end >= 0) {
      for (const line of bytes.subarray(0, end).toString('utf8').split('\n')) {
        try { const event = JSON.parse(line); if (['stdout', 'stderr'].includes(event.stream) && typeof event.line === 'string' && typeof event.at === 'string') lines.push(event); } catch { /* incomplete/corrupt line is not an instruction */ }
      }
      cursor += end + 1;
    }
    return { lines, cursor, caughtUp: cursor >= size };
  } catch { return { lines, cursor, caughtUp: true }; }
}
const publicReaders = new Map<string, ReturnType<typeof createPublicEventReader>>();
export function readDurableEvents(handle: AgentProcessHandle) {
  const root = directory(handle);
  const cursor = handle.eventOffset || 0;
  if (!root) return { events: [], cursor, caughtUp: true };
  try {
    let reader = publicReaders.get(root);
    if (!reader) reader = createPublicEventReader(root);
    publicReaders.delete(root); publicReaders.set(root, reader);
    if (publicReaders.size > 16) publicReaders.delete(publicReaders.keys().next().value!);
    const events = reader.read<DurablePublicEvent>(cursor);
    return { events, cursor: events.at(-1)?.sequence || cursor, caughtUp: true };
  } catch { throw new DurableProcessError('AGENT_EVENT_LOG_INVALID', '公开事件记录损坏，运行已保留供检查'); }
}
type DurableInvocation = { args: string[]; outputFormat?: AgentWireFormat; transport?: AgentTransport; fallback?: DurableInvocation };

export async function runDurableProcess(input: DurableInvocation & { command: string; cwd: string; timeout: number; env: NodeJS.ProcessEnv; readOnlySandbox?: boolean; workspaceSandbox?: boolean; workspaceNetwork?: "local" | "provider"; workspaceSocket?: string; captureToolOutput?: boolean; signal?: AbortSignal; fallback?: DurableInvocation; prepareTaskContext?: (directory: string) => DurableInvocation }, options: DurableOptions) {
  if (input.signal?.aborted) throw new DurableProcessError('AGENT_CANCELLED', 'Agent 执行已取消');
  if (!options.isCurrent()) throw new DurableProcessError('AGENT_OWNER_CHANGED', '执行订阅已由新的 Bridge 接替');
  const runToken = randomUUID();
  const root = resolve(options.root, runToken);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const taskContextLocation = input.prepareTaskContext ? durableTaskContextLocation(root, input.cwd) : undefined;
  const taskContext = taskContextLocation ? taskContextDirectoryForLocation(root, taskContextLocation) : undefined;
  let invocation: DurableInvocation = input;
  try {
    if (taskContext) invocation = input.prepareTaskContext!(taskContext);
    const relayLease = options.relayLease === true && !options.deadlineAt && !options.run &&
      !invocation.outputFormat && input.command === process.execPath && invocation.args.length === 1 &&
      /[\\/]relay\.mjs$/.test(invocation.args[0]) ? input.timeout : undefined;
    atomic(join(root, 'request.json'), JSON.stringify({ relayLease, command: input.command, args: invocation.args, interactionTimeoutMs: options.interactionTimeoutMs, readOnlySandbox: input.readOnlySandbox, workspaceSandbox: input.workspaceSandbox, workspaceNetwork: input.workspaceNetwork, workspaceSocket: input.workspaceSocket, captureToolOutput: input.captureToolOutput === true && !invocation.outputFormat, outputFormat: invocation.outputFormat, transport: invocation.transport, claudeSession: options.claudeSession, antigravitySession: options.antigravitySession, fallback: invocation.fallback ?? input.fallback, callRecordId: options.callRecord?.id, publicEvents: Boolean(options.onEvent), taskContext: taskContextLocation }));
  } catch (error) {
    if (taskContext) cleanupTaskContextDirectory(taskContext);
    throw error;
  }
  const startedAt = new Date().toISOString();
  const winSystemEnv = process.platform === 'win32' ? Object.fromEntries(
    Object.entries({
      SystemRoot: input.env.SystemRoot ?? process.env.SystemRoot,
      WINDIR: input.env.WINDIR ?? process.env.WINDIR ?? process.env.SystemRoot,
      SystemDrive: input.env.SystemDrive ?? process.env.SystemDrive,
      COMSPEC: input.env.COMSPEC ?? process.env.COMSPEC,
      TEMP: input.env.TEMP ?? process.env.TEMP,
      TMP: input.env.TMP ?? process.env.TMP,
      PATHEXT: input.env.PATHEXT ?? process.env.PATHEXT,
      PSModulePath: input.env.PSModulePath ?? process.env.PSModulePath,
      ELECTRON_RUN_AS_NODE: '1',
      SPECPILOT_EXECUTION_SANDBOX: process.env.SPECPILOT_EXECUTION_SANDBOX,
    }).filter(([, value]) => value !== undefined),
  ) : {};
  const child = spawn(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'agent-supervisor.mjs'), root, runToken], { windowsHide: true, env: { ...input.env, ...winSystemEnv, SPECPILOT_CALL_REDACTIONS: JSON.stringify(options.redactions || options.callRecord?.secrets || []) }, cwd: input.cwd, detached: true, stdio: 'ignore' });
  let startError: Error | undefined;
  child.on('error', error => { startError = error; });
  child.unref();
  if (!child.pid) {
    if (taskContext) cleanupTaskContextDirectory(taskContext);
    throw new DurableProcessError('AGENT_START_FAILED', '监督进程启动失败');
  }
  const handle: AgentProcessHandle = { pid: child.pid, runToken, ownerToken: randomUUID(), command: input.command, cwd: input.cwd, startedAt, status: 'running', recordPath: root, logOffset: 0 };
  const deadline = Math.min(Date.now() + input.timeout, options.deadlineAt ? Date.parse(options.deadlineAt) : Infinity);
  const record: DurableRecord = { ...(options.run ? { run: options.run } : {}), ...((options.codexSession || options.claudeSession || options.antigravitySession) ? { sessionBinding: (options.codexSession || options.claudeSession || options.antigravitySession)!.binding } : {}), transport: invocation.outputFormat, pid: child.pid, runToken, cwd: input.cwd, startedAt, deadlineAt: new Date(deadline).toISOString(), heartbeatAt: startedAt, status: 'running', taskContext: taskContextLocation };
  atomic(join(root, 'record.json'), JSON.stringify(record));
  atomic(join(root, 'owner'), handle.ownerToken!);
  options.onStart(handle);
  atomic(join(root, 'ready'), runToken);
  const cancel = () => { cancelDurableProcess(handle); };
  input.signal?.addEventListener('abort', cancel, { once: true });
  if (input.signal?.aborted) cancel();
  try {
    while (true) {
      if (input.signal?.aborted && !existsSync(join(root, 'cancel'))) cancel();
      if (!options.isCurrent() || !ownsDurableProcess(handle)) throw new DurableProcessError('AGENT_OWNER_CHANGED', '执行订阅已由新的 Bridge 接替');
      if (startError) throw new DurableProcessError('AGENT_START_FAILED', startError.message);
      const current = readDurableRecord(handle);
      if (!current || current.status === 'running' && !durableIsLive(current)) {
        if (current) reapDurableTaskContext(handle, current);
        throw new DurableProcessError('AGENT_PROCESS_INTERRUPTED', '监督进程已中断，保留工作区供恢复');
      }
      const output = readDurableOutput(handle);
      const events = readDurableEvents(handle);
      handle.logOffset = output.cursor;
      handle.lastProbedAt = current.heartbeatAt;
      options.onProgress(handle, output.lines);
      for (const event of events.events) {
        handle.eventOffset = event.sequence;
        options.onEvent?.(handle, event);
      }
      if (current.status === 'exited' && output.caughtUp) {
        if (current.taskContext) reapDurableTaskContext(handle, current);
        if (!current.result) throw new DurableProcessError('AGENT_PROCESS_INTERRUPTED', '进程缺少退出结果');
        return current.result;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  } finally { input.signal?.removeEventListener('abort', cancel); publicReaders.delete(root); }
}
