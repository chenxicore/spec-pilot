import { cliLaunch } from './cli-launch.mjs';
import { signalTree } from './process-tree.mjs';
import { antigravityArchive, prepareAntigravitySession, saveAntigravitySession } from './antigravity-workspace-session.mjs';
import { normalizedUsage } from './provider-token-usage.mjs';
import { interactionSafe, normalizeQuestions, validQuestionAnswers } from './workspace-interaction.mjs';
import { prepareClaudeSession, saveClaudeSession } from "./claude-workspace-session.mjs";
import { workspaceWriteInvocation } from "./workspace-write-invocation.mjs";
import { preparePromptFile } from './provider-prompt-file.mjs';
import { readOnlyInvocation } from './read-only-invocation.mjs';
// Runs independently of Bridge. Only this process owns/signals the Provider child.
import { createAgentProtocol } from './agent-protocol.mjs';
import { createAgentCallRecorder, readAgentCallRecord, redactAgentCallText } from './agent-call-records.mjs';
import { createPublicEventJournal } from './public-event-journal.mjs';
import { createProviderSilenceMonitor } from './provider-silence.mjs';
import { randomUUID } from 'node:crypto';
import { containsCredentialMarker, containsCredentialValue } from './credential-markers.mjs';
import { spawn } from 'node:child_process';
import { appendFileSync, realpathSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep, isAbsolute } from 'node:path';
import { cleanupTaskContextDirectory, durableTaskContextLocation, taskContextDirectoryForLocation } from './task-context-files.mjs';

const directory = process.argv[2];
const token = process.argv[3];
const file = name => join(directory, name);
const contextPath = request => request.taskContext && taskContextDirectoryForLocation(directory,
  request.taskContext === true ? durableTaskContextLocation(directory, process.cwd()) : request.taskContext);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const pauseSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const atomic = (name, value) => {
  const tmp = file(`${name}.tmp`);
  const target = file(name);
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  for (let attempt = 0; ; attempt++) {
    try { renameSync(tmp, target); return; }
    catch (error) {
      if (process.platform !== 'win32' || attempt >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(error?.code)) throw error;
      pauseSync(15);
    }
  }
};
// Do not start any workspace writes until Bridge has persisted the handle.
const startDeadline = Date.now() + 5000;
while (!existsSync(file('ready')) && Date.now() < startDeadline) await sleep(20);
if (!existsSync(file('ready'))) {
  try {
    const path = contextPath(JSON.parse(readFileSync(file('request.json'), 'utf8')));
    if (path) cleanupTaskContextDirectory(path);
  } finally { rmSync(file('request.json'), { force: true }); }
  process.exit(1);
}
const request = JSON.parse(readFileSync(file('request.json'), 'utf8'));
// Opt-in only for embedded plain commands. Keep the existing 8 MiB combined
// output ceiling; external CLI protocol payloads retain their original policy.
const captureToolOutput = request.captureToolOutput === true && !request.outputFormat;
rmSync(file('request.json'), { force: true });
const taskContext = contextPath(request);
const providerEnvironment = { ...process.env };
let promptInput;
let redactions = [];
try { redactions = JSON.parse(providerEnvironment.SPECPILOT_CALL_REDACTIONS || '[]'); } catch { /* no extra redactions */ }
delete providerEnvironment.SPECPILOT_CALL_REDACTIONS;
const callRecorder = request.callRecordId && readAgentCallRecord(dirname(directory), request.callRecordId)
  ? createAgentCallRecorder({ root: dirname(directory), id: request.callRecordId, secrets: redactions }) : undefined;
let record = JSON.parse(readFileSync(file('record.json'), 'utf8'));
if (record.runToken !== token) process.exit(1);
let child;
let readOnlyExecution;
let claudeConfig, antigravityData, antigravityScratchKey;
let switching = false;
let protocol;
let stopping;
let terminal = false;
let exitCode = null;
let exitSignal = null;
let logBytes = 0;
let truncated = false;
let outputBytes = 0;
let stdout = '';
let stderr = '';
const buffers = { stdout: '', stderr: '' };
const log = (stream, line) => {
  if (!line) return;
  if (request.publicEvents) line = redactAgentCallText(line, redactions);
  if (line.length > 8000) line = line.slice(0, 8000) + '…（单行日志截断）';
  const event = { stream, line, at: new Date().toISOString() };
  const entry = JSON.stringify(event) + '\n';
  if (logBytes + Buffer.byteLength(entry) > 8 * 1024 * 1024) {
    if (!truncated) { appendFileSync(file('output.ndjson'), JSON.stringify({ stream: 'stderr', line: '运行日志达到 8 MiB 上限，后续只保留结果摘要', at: event.at }) + '\n', { mode: 0o600 }); truncated = true; }
    return;
  }
  appendFileSync(file('output.ndjson'), entry, { mode: 0o600 });
  logBytes += Buffer.byteLength(entry);
};
const publicName = value => String(value || '工具调用').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 120);
const journal = request.publicEvents ? createPublicEventJournal(directory, redactions) : undefined;
let publicProgress = "";
let publicReply = '';
let journalFailure = false;
const publish = event => {
  if (journalFailure) return;
  try { journal?.append(event); } catch { journalFailure = true; }
};
const emitReply = final => {
  if (!journal) return;
  if (!publicReply) { publish({ type: 'reply', text: '', replace: true }); return; }
  const lookahead = Math.max(256, ...redactions.map(value => value.length * 2));
  const text = final ? publicReply : publicReply.slice(0, Math.max(0, publicReply.length - lookahead));
  if (text) publish({ type: 'reply', text, replace: true });
};
const emit = event => {
  silence.activity();
  publish(event);
};
const silence = createProviderSilenceMonitor(summary => {
  log('stdout', summary);
  publish({ type: 'activity', summary });
});
let pendingApproval;
const clearApproval = () => {
  if (!pendingApproval) return;
  rmSync(file('approval.json'), { force: true });
  rmSync(file('decision-' + pendingApproval.id), { force: true });
  pendingApproval = undefined;
};
const currentOwner = () => { try { return readFileSync(file('owner'), 'utf8'); } catch { return undefined; } };
const requestInteraction = (value, respond) => {
  const codex = request.outputFormat === 'codex-app-server' && request.transport?.mode === 'workspace-write';
  const claude = request.outputFormat === 'claude-control' && request.workspaceSandbox === true && request.claudeSession && request.transport?.mode === 'workspace-write';
  if (stopping || pendingApproval || record.run?.kind !== 'conversation' || !(request.workspaceSandbox || codex) ||
      value.kind === 'question' && !(codex || claude) || !interactionSafe(value, redactions)) return false;
  // A decision file in a provider-writable workspace is not a user decision.
  const controlPath = relative(realpathSync.native(record.cwd), realpathSync.native(directory));
  if (controlPath !== '..' && !controlPath.startsWith('..' + sep) && !isAbsolute(controlPath)) return false;
  const owner = currentOwner();
  if (!owner || !/^[a-f0-9-]{36}$/i.test(owner)) return false;
  const interactionTimeout = Number.isFinite(request.interactionTimeoutMs) ? Math.max(1, Math.min(120000, request.interactionTimeoutMs)) : 120000;
  const id = randomUUID(), deadline = Math.min(Date.now() + interactionTimeout, Date.parse(record.deadlineAt));
  if (!Number.isFinite(deadline) || Date.now() >= deadline) return false;
  pendingApproval = { ...value, id, deadline, owner, respond };
  atomic('approval.json', { ...value, id, deadline, owner, projectId: record.run.projectId, runId: record.run.runId });
  emit({ type: 'activity', summary: value.kind === 'question' ? '等待你的回复' : '等待你审阅本次工具操作' });
  return true;
};
const requestApproval = (call, respond) => {
  if (typeof call?.title !== 'string' || !call.title.trim() || !call.rawInput || typeof call.rawInput !== 'object') return false;
  const detail = JSON.stringify({ title: call.title, kind: call.kind, input: call.rawInput }, null, 2);
  if (detail.length > 4096 || !interactionSafe(call, redactions)) return false;
  return requestInteraction({ kind: 'approval', detail }, respond);
};
const requestQuestion = (input, respond) => {
  const questions = normalizeQuestions(input);
  return questions ? requestInteraction({ kind: 'question', questions }, respond) : false;
};
const rejectInteraction = () => {
  if (!pendingApproval) return;
  const { respond, kind } = pendingApproval;
  clearApproval(); respond(kind === 'question' ? undefined : false); silence.activity();
};
const makeProtocol = () => request.outputFormat ? createAgentProtocol(request.outputFormat, {
  ...request.transport,
  secrets: redactions, requestApproval, requestQuestion, cancelInteraction: rejectInteraction,
  usage: value => {
    const usage = normalizedUsage(value.inputTokens, value.outputTokens, value);
    if (!stopping && usage) emit({ type: 'usage', ...usage });
  },
  steerRead: id => { if (!stopping && /^[a-f0-9-]{36}$/i.test(id)) atomic('steer-' + id + '.read.json', true); },
  activity: summary => { if (!stopping) { log('stdout', summary); emit({ type: 'activity', summary: publicName(summary) }); } },
  reply: (text, replace) => {
    if (!stopping) silence.activity();
    callRecorder?.reply(text, replace);
    if (!stopping && journal) { publicReply = (replace ? text : publicReply + text).slice(0, 64 * 1024); emitReply(false); }
  },
  commentary: (text, replace, final) => {
    if (!stopping) silence.activity();
    if (stopping || !journal) return;
    publicProgress = (replace ? text : publicProgress + text).slice(0, 64 * 1024);
    const lookahead = Math.max(256, ...redactions.map(value => value.length * 2));
    const visible = final ? publicProgress : publicProgress.slice(0, Math.max(0, publicProgress.length - lookahead));
    if (visible) publish({ type: 'progress', text: redactAgentCallText(visible, redactions).slice(0, 400), replace: true });
  },
  tool: (name, status) => { callRecorder?.tool(name, status); if (!stopping) emit({ type: 'tool', name: publicName(name), status: publicName(status || 'observed') }); },
  send: value => { if (!stopping && child?.stdin?.writable) child.stdin.write(JSON.stringify(value) + '\n'); },
  complete: () => { exitCode = 0; child?.stdin?.end(); stop('exit'); },
  failed: () => {
    if (protocol?.finish().protocolErrorCode === 'CODEX_APP_SERVER_UNSUPPORTED' && switchFallback()) return;
    exitCode = 1; stop('exit');
  }
}) : undefined;
protocol = makeProtocol();
const output = (stream, chunk) => {
  outputBytes += Buffer.byteLength(chunk);
  if (outputBytes > 8 * 1024 * 1024) { stderr = 'Agent 输出超过 8 MiB 上限'; exitCode = 1; stop('exit'); return; }
  if (protocol && stream === 'stdout') { protocol.push(chunk); return; }
  if (!protocol && stream === 'stdout') callRecorder?.reply(chunk);
  if (!protocol && stream === 'stdout') silence.activity();
  if (request.outputFormat === 'antigravity-jsonl' && stream === 'stderr') {
    stderr = 'Antigravity 输出了诊断信息，请在原生客户端查看';
    return;
  }
  if (stream === 'stdout') stdout = captureToolOutput ? stdout + chunk : (stdout + chunk).slice(-64000);
  else stderr = captureToolOutput ? stderr + chunk : (stderr + chunk).slice(-64000);
  if (captureToolOutput) return; // No raw/partial tool chunks in persisted logs.
  if (request.publicEvents) return; // Raw text/diagnostics are content, not progress metadata.
  buffers[stream] += chunk;
  let newline;
  while ((newline = buffers[stream].search(/[\r\n]/)) >= 0) {
    log(stream, buffers[stream].slice(0, newline));
    buffers[stream] = buffers[stream].slice(newline + 1);
  }
  while (buffers[stream].length > 8000) { log(stream, buffers[stream].slice(0, 8000)); buffers[stream] = buffers[stream].slice(8000); }
};
function signalProviderGroup(provider, signal) {
  if (!provider?.pid) return;
  try { signalTree(provider.pid, signal); } catch { /* Group already exited. */ }
}
const signalGroup = signal => signalProviderGroup(child, signal);
let exitProbeLogged = false;
function afterGroupExit(provider, onExit) {
  if (provider?.pid) {
    try {
      signalTree(provider.pid, 'SIGKILL');
      setTimeout(() => afterGroupExit(provider, onExit), 75);
      return;
    } catch (error) {
      if (error?.code !== 'ESRCH') {
        if (!exitProbeLogged) {
          exitProbeLogged = true;
          log('stderr', `等待进程组退出检查失败，继续重试：${String(error?.message || error).slice(0, 200)}`);
        }
        setTimeout(() => afterGroupExit(provider, onExit), 250);
        return;
      }
    }
  }
  onExit();
}
const finish = (reason, code, signal) => {
  clearApproval();
  if (terminal) return;
  terminal = true;
  log('stdout', buffers.stdout); log('stderr', buffers.stderr);
  const decoded = protocol?.finish();
  if (decoded) stdout = decoded.stdout;
  if (captureToolOutput) {
    const clean = text => {
      const safe = redactAgentCallText(text, redactions);
      let remains = containsCredentialMarker(safe, redactions);
      try { remains ||= containsCredentialValue(JSON.parse(safe), redactions); } catch { /* ordinary command text */ }
      return remains ? '〔输出含凭据标记，正文已隐藏〕' : safe;
    };
    stdout = clean(stdout); stderr = clean(stderr);
  }
  if (request.publicEvents) {
    const clean = value => typeof value === 'string' ? redactAgentCallText(value, redactions) : Array.isArray(value) ? value.map(clean) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clean(item)])) : value;
    try { stdout = JSON.stringify(clean(JSON.parse(stdout))); } catch { stdout = redactAgentCallText(stdout, redactions); }
    stderr = redactAgentCallText(stderr, redactions);
  }
  if (reason === 'exit' && code === 0 && !decoded?.protocolError) { publicReply = stdout.slice(0, 64 * 1024); emitReply(true); }
  if ((decoded?.protocolError || journalFailure) && reason === 'exit') code = code || 1;
  if (decoded) callRecorder?.reply(decoded.stdout, true);
  callRecorder?.finish(reason === 'cancelled' ? 'cancelled' : reason === 'timeout' ? 'timed-out' : reason === 'exit' && code === 0 && !decoded?.protocolError ? 'succeeded' : 'failed', decoded?.protocolErrorCode || (decoded?.protocolError ? 'AGENT_PROTOCOL_INVALID' : reason === 'exit' ? (code === 0 ? '' : 'AGENT_EXECUTION_FAILED') : reason));
  const finishedAt = new Date().toISOString();
  if (taskContext) {
    try { cleanupTaskContextDirectory(taskContext); } catch { log('stderr', '未能清理冻结资料临时副本'); }
  }
  if (claudeConfig && !decoded?.pendingUserMessages && !decoded?.protocolError && reason === 'exit' && code === 0 && decoded?.sessionId === request.claudeSession.id) {
    saveClaudeSession(claudeConfig, directory, decoded.sessionId, redactions);
  }
  if (antigravityData && !decoded?.protocolError && reason === 'exit' && code === 0 && decoded?.sessionId) saveAntigravitySession(antigravityData, directory, decoded.sessionId, redactions, antigravityScratchKey);
  atomic('record.json', { ...record, status: 'exited', heartbeatAt: finishedAt, finishedAt, result: { reason, code, signal, stdout, stderr, ...(decoded?.sessionId ? { sessionId: decoded.sessionId } : {}), ...(decoded?.turnId ? { turnId: decoded.turnId } : {}), ...(decoded?.usageBaseline ? { usageBaseline: decoded.usageBaseline } : {}), ...(reason === 'exit' && decoded?.protocolError ? { protocolError: decoded.protocolError, ...(decoded.protocolErrorCode ? { protocolErrorCode: decoded.protocolErrorCode } : {}) } : {}) } });
  clearInterval(tick);
  readOnlyExecution?.cleanup();
  promptInput?.cleanup();
  process.exit(0);
};
const stop = reason => {
  if (stopping || terminal) return;
  rejectInteraction();
  if (reason !== 'exit') protocol?.abort();
  stopping = reason;
  if (['codex-app-server', 'claude-control'].includes(request.outputFormat) && reason !== 'exit') setTimeout(() => signalGroup('SIGTERM'), 150);
  else signalGroup('SIGTERM');
  // Even if the leader exits, descendants may ignore SIGTERM and keep writing.
  const provider = child;
  setTimeout(() => afterGroupExit(provider, () => finish(reason, exitCode, exitSignal)), reason === 'exit' ? 100 : 2000);
};
const tick = setInterval(() => {
  if (terminal) return;
  if (existsSync(file('cancel')) && readFileSync(file('cancel'), 'utf8') === token) stop('cancelled');
  if (Date.now() >= Date.parse(record.deadlineAt)) stop('timeout');
  if (!stopping && request.relayLease && existsSync(file('renew-relay'))) {
    try {
      const { token: runToken, owner } = JSON.parse(readFileSync(file('renew-relay'), 'utf8'));
      if (runToken === token && owner && owner === currentOwner())
        record.deadlineAt = new Date(Date.now() + request.relayLease).toISOString();
    } catch { /* Malformed lease requests never extend the deadline. */ }
    rmSync(file('renew-relay'), { force: true });
  }
  if (!stopping && ['codex-app-server', 'claude-control', 'pi-rpc'].includes(request.outputFormat) && request.transport?.mode === 'workspace-write' && existsSync(file('steer'))) {
    try {
      const input = JSON.parse(readFileSync(file('steer'), 'utf8'));
      if (input.token !== token || input.owner !== currentOwner() || !/^[a-f0-9-]{36}$/i.test(input.id) || typeof input.message !== 'string' || !Number.isFinite(input.deadline) || Date.now() >= input.deadline) {
        rmSync(file('steer'), { force: true });
      } else {
        const acknowledgment = 'steer-' + input.id + '.json';
        const sent = existsSync(file(acknowledgment)) || protocol?.steer?.(input.message, input.id, accepted => atomic(acknowledgment, accepted));
        if (sent) rmSync(file('steer'), { force: true });
      }
    } catch { /* Ignore stale or malformed control files. */ }
  }
  if (pendingApproval && !stopping) {
    const { id, respond, deadline, owner, kind, questions } = pendingApproval;
    const decision = file('decision-' + id);
    if (currentOwner() !== owner || Date.now() >= deadline || existsSync(decision)) {
      let result = kind === 'question' ? undefined : false;
      if (currentOwner() === owner && Date.now() < deadline) {
        try {
          const response = JSON.parse(readFileSync(decision, 'utf8'));
          if (response.owner === owner && (response.kind || 'approval') === kind && interactionSafe(response, redactions)) {
            result = kind === 'question' ? (response.skipped !== true && validQuestionAnswers(questions, response.answers, redactions) ? response.answers : undefined) : response.approved === true;
          }
        } catch { /* malformed or stale decisions deny/skip */ }
      }
      clearApproval(); respond(result); silence.activity();
    }
  }
  if (!stopping && !pendingApproval) silence.check();
  record.heartbeatAt = new Date().toISOString();
  atomic('record.json', record);
}, 250);
process.on('SIGTERM', () => stop('cancelled'));
process.on('SIGINT', () => stop('cancelled'));
// Fallback is owned by this same supervisor and is restricted to pre-inference
// compatibility failures. The original absolute deadline and Run identity survive.
function switchFallback() {
  if (switching || stopping || terminal || !request.fallback || !protocol?.canFallback?.()) return false;
  switching = true;
  protocol.finish();
  const previous = child;
  signalProviderGroup(previous, 'SIGTERM');
  setTimeout(() => afterGroupExit(previous, () => {
    if (stopping || terminal) return;
    Object.assign(request, request.fallback); delete request.fallback;
    stdout = ''; stderr = ''; buffers.stdout = ''; buffers.stderr = '';
    exitCode = null; exitSignal = null;
    record.transport = request.outputFormat;
    atomic('record.json', record);
    log('stdout', 'Codex app-server 协议不可用，已在推理前切换 exec');
    protocol = makeProtocol(); switching = false;
    startProvider();
  }), 150);
  return true;
}
function startProvider() {
  try {
    if (existsSync(file('cancel'))) stop('cancelled');
    if (Date.now() >= Date.parse(record.deadlineAt)) stop('timeout');
    if (stopping || terminal) return;
    promptInput?.cleanup();
    promptInput = preparePromptFile(request.args, request.transport);
    readOnlyExecution?.cleanup();
    if (request.antigravitySession) {
      const session = request.antigravitySession;
      const archived = session.source && antigravityArchive(dirname(directory), session.source, record.run.projectId, record.sessionBinding, session.id, redactions);
      if (session.source && !archived) throw new Error('AGY 成功会话快照已失效');
      antigravityScratchKey = archived?.scratchKey || randomUUID();
    }
    readOnlyExecution = request.readOnlySandbox ? readOnlyInvocation(request.command, promptInput.args, record.cwd, providerEnvironment, antigravityScratchKey)
      : request.workspaceSandbox ? workspaceWriteInvocation(request.command, promptInput.args, { cwd: record.cwd, env: providerEnvironment, network: request.workspaceNetwork === 'local' ? 'local' : 'provider', bindSocket: request.workspaceSocket, allowWindowsBoundary: request.workspaceNetwork === 'local', privateScratchKey: antigravityScratchKey }) : undefined;
    if (request.claudeSession && ['claude-json', 'claude-control'].includes(request.outputFormat) && readOnlyExecution && (request.workspaceSandbox || request.readOnlySandbox)) {
      claudeConfig = prepareClaudeSession(request.claudeSession, directory, record.cwd, readOnlyExecution.env, record, redactions);
    }
    if (request.antigravitySession && request.outputFormat === 'antigravity-acp') {
      if (!readOnlyExecution || (!request.workspaceSandbox && !request.readOnlySandbox)) throw new Error('AGY 私有会话需要 OS 隔离');
      antigravityData = prepareAntigravitySession(request.antigravitySession, directory, record.cwd, readOnlyExecution, record, redactions);
    }
    const cli = cliLaunch(readOnlyExecution?.command || request.command, readOnlyExecution?.args || promptInput.args);
    const provider = spawn(cli.file, cli.args, { windowsHide: true, windowsVerbatimArguments: cli.windowsVerbatimArguments, env: readOnlyExecution?.env || providerEnvironment, cwd: record.cwd, detached: true, stdio: [request.transport ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    child = provider;
    if (taskContext && provider.pid) {
      record.taskContextProcessGroup = provider.pid;
      atomic('record.json', record);
    }
    provider.stdout.setEncoding('utf8'); provider.stderr.setEncoding('utf8');
    provider.stdout.on('data', chunk => { if (child === provider && !switching) output('stdout', chunk); });
    provider.stderr.on('data', chunk => { if (child === provider && !switching) output('stderr', chunk); });
    provider.on('error', error => { if (child === provider && !switching) { stderr = error.message; finish('start-failed', null, null); } });
    provider.stdin?.on('error', () => { if (child === provider && !switching && !stopping && !terminal) { stderr ||= 'Agent stdin 已关闭'; exitCode = 1; stop('exit'); } });
    provider.on('exit', (code, signal) => {
      if (child !== provider || switching || terminal) return;
      if (!stopping && /(?:unknown|unrecognized|unexpected|invalid) (?:subcommand|argument|option) ['"]?app-server/i.test(stderr) && switchFallback()) return;
      if (stopping !== 'exit') { exitCode = code; exitSignal = signal; }
      if (!stopping) stop('exit');
    });
    protocol?.start();
    if (request.outputFormat !== 'claude-control' && (request.transport?.stdin !== undefined || request.transport?.promptFile !== undefined)) provider.stdin?.end(request.transport.stdin);
  } catch (error) { stderr = error?.code === 'AGENT_READ_ONLY_UNAVAILABLE' ? error.message : String(error); stop('start-failed'); }
}
startProvider();
