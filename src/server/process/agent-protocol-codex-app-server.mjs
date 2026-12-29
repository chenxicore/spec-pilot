import { normalizedUsage } from './provider-token-usage.mjs';
import { normalizeQuestions, validQuestionAnswers, interactionSafe } from './workspace-interaction.mjs';
// Stable app-server JSONL client. Only the supervisor owns the transport.
// Public messages/tool names cross this boundary; reasoning and tool payloads do not.
const MAX_LINE = 4 * 1024 * 1024;
const MAX_TEXT = 2 * 1024 * 1024;
// Rule review is interactive; permission escalation, networking and persistent grants are not.
export const codexWorkspaceApprovalPolicy = { granular: { sandbox_approval: false, rules: true, mcp_elicitations: false, request_permissions: false, skill_approval: false } };
const samePolicy = (actual, expected) => typeof expected === 'string' ? actual === expected
  : actual && Object.keys(actual).length === 1 && actual.granular && Object.keys(actual.granular).length === Object.keys(expected.granular).length && Object.entries(expected.granular).every(([key, value]) => actual.granular[key] === value);
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(value);
export function createCodexAppServerProtocol(options) {
  let buffer = '', failure, errorCode, completed = false, started = false, aborted = false;
  let nextId = 0, expectedId, stage, timer, threadId, turnId, sentTurn = false;
  const offeredSteers = new Set();
  const steering = new Map(), serverRequests = new Map(), interactionReplies = new Set(), fileChanges = new Map();
  let messages = new Map(), phases = new Map(), currentText = '';
  const fail = (message, code = 'AGENT_PROTOCOL_INVALID') => {
    if (failure || completed) return;
    failure = message; errorCode = code; clearTimeout(timer); options.failed?.();
  };
  const request = (method, params) => {
    stage = method; expectedId = ++nextId; clearTimeout(timer);
    if (method !== 'turn/start') timer = setTimeout(() => fail('Codex app-server 握手超时', method === 'initialize' ? 'CODEX_APP_SERVER_UNSUPPORTED' : 'AGENT_PROTOCOL_INVALID'), method === 'initialize' ? 4000 : 12_000);
    options.send?.({ id: expectedId, method, params });
  };
  const writable = options.mode === 'workspace-write';
  const sandboxPolicy = writable
    ? { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true }
    : { type: 'readOnly' };
  const resumeFailed = () => writable
    ? fail('原 Codex 会话已变化，请从工作台开启新会话', 'CODEX_SESSION_STALE')
    : request('thread/start', threadOptions());
  const approvalPolicy = writable ? codexWorkspaceApprovalPolicy : 'never';
  const threadOptions = () => ({ cwd: options.cwd, approvalPolicy, sandbox: writable ? 'workspace-write' : 'read-only',
    ...(writable ? { approvalsReviewer: 'user', config: { 'sandbox_workspace_write.writable_roots': [], 'sandbox_workspace_write.network_access': false, 'sandbox_workspace_write.exclude_tmpdir_env_var': true, 'sandbox_workspace_write.exclude_slash_tmp': true } } : {}),
    ...(options.model ? { model: options.model } : {}) });
  const beginTurn = () => {
    sentTurn = true; // From this point even a lost acknowledgement must never cause a retry.
    request('turn/start', { threadId, cwd: options.cwd, approvalPolicy, ...(writable ? { approvalsReviewer: 'user' } : {}), sandboxPolicy, ...(options.model ? { model: options.model } : {}), ...(options.reasoningEffort ? { effort: options.reasoningEffort } : {}), input: [{ type: 'text', text: options.sessionId === threadId ? options.resumePrompt : options.prompt }, ...(options.imagePaths || []).map(path => ({ type: 'localImage', path }))] });
  };
  const publish = () => {
    if (messages.size > 128 || [...messages.values()].reduce((sum, text) => sum + text.length, 0) > MAX_TEXT) return fail('Codex 回复超过大小限制');
    const finals = [...messages].filter(([id]) => phases.get(id) === 'final_answer');
    const answer = finals.length ? finals : [...messages].filter(([id]) => phases.get(id) !== 'commentary');
    const nextText = answer.map(([, text]) => text).join('\n\n');
    // Commentary and repeated completed items must not emit empty/identical
    // answer snapshots. A real correction to empty still clears an old reply.
    if (nextText === currentText) return;
    currentText = nextText;
    options.reply?.(currentText, true);
  };
  const phase = item => {
    if (['commentary', 'partial_answer', 'final_answer'].includes(item.phase)) phases.set(item.id, item.phase);
  };
  const handle = event => {
    if (failure || completed || !event || typeof event !== 'object' || Array.isArray(event)) return;
    if (event.method && event.id != null) {
      const rpcId = event.id;
      if (!(typeof rpcId === 'number' && Number.isSafeInteger(rpcId) && rpcId >= 0 || validId(rpcId))) return fail('Codex 宿主请求 ID 无效');
      const key = typeof rpcId + ':' + rpcId;
      if (serverRequests.has(key)) {
        if (serverRequests.get(key) !== JSON.stringify(event)) fail('Codex 重复请求内容不一致');
        return; // A JSON-RPC server request is answered at most once.
      }
      if (serverRequests.size >= 128) return fail('Codex 宿主请求超过上限');
      serverRequests.set(key, JSON.stringify(event));
      let answered = false;
      const sendResult = result => {
        if (answered) return; answered = true; interactionReplies.delete(cancel);
        options.send?.({ id: rpcId, result });
      };
      const question = event.method === 'item/tool/requestUserInput';
      const cancel = () => sendResult(question ? { answers: {} } : { decision: 'decline' });
      if (!['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/tool/requestUserInput'].includes(event.method)) {
        options.send?.({ id: rpcId, error: { code: -32601, message: 'Host capability is not supported' } });
        return fail('Codex 请求了本轮未开放的宿主能力', 'AGENT_PERMISSION_REQUIRED');
      }
      const params = event.params;
      if (!writable || !sentTurn || !turnId || aborted || !params || params.threadId !== threadId || params.turnId !== turnId || !validId(params.itemId)) {
        cancel(); return fail('Codex 交互请求归属或模式不匹配', 'AGENT_PERMISSION_REQUIRED');
      }
      const questions = question ? normalizeQuestions(params.questions) : undefined;
      if (question && (!questions || params.isBlocking !== undefined && typeof params.isBlocking !== 'boolean')) {
        cancel(); return fail('Codex 问题参数无效');
      }
      // isSecret is validated metadata, not a credential assignment. Never feed its
      // boolean spelling to the general text redactor; true is rejected above.
      if (!interactionSafe(question ? { ...params, questions } : params)) { cancel(); return; }
      interactionReplies.add(cancel);
      if (question) {
        if (!options.requestQuestion?.(questions, answers => {
          sendResult({ answers: !aborted && !failure && !completed && validQuestionAnswers(questions, answers) ? answers : {} });
        })) cancel();
        return;
      }
      // Reject overlays and persistent grants before presenting a single-action review.
      if (params.grantRoot != null || params.networkApprovalContext != null || params.environmentId != null ||
          params.proposedNetworkPolicyAmendments?.length ||
          params.additionalPermissions != null || params.permissions != null ||
          params.kind !== undefined && !['command', 'writeStdin', 'humanCommand'].includes(params.kind)) { cancel(); return; }
      const title = event.method === 'item/fileChange/requestApproval' ? 'Codex 请求修改文件' : 'Codex 请求执行命令';
      const changes = fileChanges.get(params.itemId);
      const call = { title, kind: event.method, rawInput: { ...params, ...(changes ? { changes } : {}) } };
      if (!options.requestApproval?.(call, accepted => sendResult({ decision: accepted === true && !aborted && !failure && !completed ? 'accept' : 'decline' }))) cancel();
      return;
    }
    if (event.id != null) {
      if (steering.has(event.id)) {
        const callback = steering.get(event.id);
        steering.delete(event.id);
        callback(!event.error && event.result?.turnId === turnId);
        return;
      }
      if (event.id !== expectedId) return fail('Codex 响应 ID 不匹配');
      clearTimeout(timer);
      if (event.error) {
        if (!sentTurn && event.error.code === -32601) return fail('Codex app-server 协议不可用', 'CODEX_APP_SERVER_UNSUPPORTED');
        // A deleted thread is safe to replace before any inference. Other errors stay failures.
        if (stage === 'thread/resume' && /thread.*(?:not found|does not exist)|no rollout found/i.test(event.error.message || '')) return resumeFailed();
        return fail('Codex app-server 请求失败', 'AGENT_EXECUTION_FAILED');
      }
      if (!event.result || typeof event.result !== 'object') return fail('Codex 响应缺少结果');
      if (stage === 'initialize') {
        options.send?.({ method: 'initialized', params: {} });
        request(options.sessionId ? 'thread/resume' : 'thread/start', { ...threadOptions(), ...(options.sessionId ? { threadId: options.sessionId } : {}) });
      } else if (stage === 'thread/start' || stage === 'thread/resume') {
        const id = event.result.thread?.id;
        if (!validId(id) || stage === 'thread/resume' && id !== options.sessionId) return fail('Codex 会话归属不匹配');
        if (event.result.sandbox?.type !== sandboxPolicy.type || !samePolicy(event.result.approvalPolicy, approvalPolicy) || writable && (event.result.approvalsReviewer !== 'user' || event.result.sandbox.networkAccess !== false || !Array.isArray(event.result.sandbox.writableRoots) || event.result.sandbox.writableRoots.length !== 0 || event.result.sandbox.excludeTmpdirEnvVar !== true || event.result.sandbox.excludeSlashTmp !== true)) return fail('Codex 未确认本轮工作区边界', 'AGENT_PERMISSION_REQUIRED');
        if (stage === 'thread/resume') {
          const latest = event.result.thread.turns?.at(-1);
          if (!options.previousTurnId || latest?.id !== options.previousTurnId || latest.status !== 'completed') return resumeFailed();
        }
        threadId = id; beginTurn();
      } else if (stage === 'turn/start') {
        const id = event.result.turn?.id;
        if (!validId(id) || turnId && turnId !== id) return fail('Codex 轮次归属不匹配');
        turnId = id;
      }
      return;
    }
    const params = event.params || {};
    if (!sentTurn || aborted || !event.method) return;
    if (event.method === 'thread/tokenUsage/updated' && params.threadId === threadId && (!params.turnId || params.turnId === turnId)) {
      const usage = params.tokenUsage?.last;
      if (usage) { const normalized = normalizedUsage(usage.inputTokens, usage.outputTokens, { cachedInputTokens: usage.cachedInputTokens, contextWindow: params.tokenUsage.modelContextWindow }); if (normalized) options.usage?.(normalized); }
      return;
    }
    // Count only scoped, nonempty private deltas. Never forward their contents.
    if (['item/reasoning/textDelta', 'item/reasoning/summaryTextDelta', 'item/commandExecution/outputDelta', 'item/fileChange/outputDelta'].includes(event.method)) {
      if (params.threadId === threadId && turnId && params.turnId === turnId && typeof params.delta === 'string' && params.delta)
        options.pulse?.();
      return;
    }
    const publicEvent = ['turn/started', 'turn/completed', 'item/agentMessage/delta', 'item/started', 'item/completed'].includes(event.method);
    if (!publicEvent) return; // Ignore raw reasoning, command output, diffs and unrelated metadata.
    if (params.threadId !== threadId) return fail('Codex 事件会话归属不匹配');
    const id = params.turn?.id || params.turnId;
    if (!validId(id) || turnId && id !== turnId) return fail('Codex 事件轮次归属不匹配');
    turnId ||= id;
    if (event.method === 'turn/started') options.activity?.('Agent 开始处理本轮');
    if (event.method === 'item/agentMessage/delta') {
      if (!validId(params.itemId) || typeof params.delta !== 'string') return fail('Codex 消息增量格式错误');
      messages.set(params.itemId, (messages.get(params.itemId) || '') + params.delta);
      if (phases.get(params.itemId) === 'commentary') options.commentary?.(messages.get(params.itemId), true, false);
      publish();
    }
    if (event.method === 'item/started' || event.method === 'item/completed') {
      const item = params.item || {};
      if (item.type === 'userMessage' && offeredSteers.delete(item.clientId)) options.steerRead?.(item.clientId);
      if (item.type === 'fileChange' && validId(item.id) && Array.isArray(item.changes) && JSON.stringify(item.changes).length <= 4096 && fileChanges.size < 64) fileChanges.set(item.id, item.changes);
      if (item.type === 'agentMessage') {
        phase(item);
        if (event.method === 'item/started') return;
        if (!validId(item.id) || typeof item.text !== 'string') return fail('Codex 公开消息格式错误');
        messages.set(item.id, item.text);
        if (phases.get(item.id) === 'commentary') options.commentary?.(item.text, true, true);
        publish();
      } else if (['commandExecution', 'mcpToolCall', 'dynamicToolCall', 'webSearch', 'fileChange'].includes(item.type)) {
        const name = item.type === 'mcpToolCall' ? `${item.server || 'MCP'}/${item.tool || 'tool'}` : item.type;
        const failed = ['failed', 'declined'].includes(item.status) || (typeof item.exitCode === 'number' && item.exitCode !== 0);
        options.tool?.(name, event.method === 'item/started' ? 'running' : failed ? 'failed' : 'done');
      }
    }
    if (event.method === 'turn/completed') {
      if (params.turn.status !== 'completed') return fail('Codex 本轮未完成', params.turn.status === 'interrupted' ? 'AGENT_CANCELLED' : 'AGENT_EXECUTION_FAILED');
      completed = true; clearTimeout(timer); options.complete?.();
    }
  };
  return {
    start() {
      if (started) return; started = true;
      request('initialize', { clientInfo: { name: 'specpilot', title: 'SpecPilot', version: '0.1.0' }, ...(writable ? { capabilities: { experimentalApi: true } } : {}) });
    },
    push(chunk) {
      if (failure || completed) return;
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0 && !failure && !completed) {
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
        if (line.length > MAX_LINE) return fail('Codex 单条事件超过大小限制');
        if (!line.trim()) continue;
        let event; try { event = JSON.parse(line); } catch { return fail('Codex JSON 事件格式损坏'); }
        handle(event);
      }
      if (buffer.length > MAX_LINE) fail('Codex 单条事件超过大小限制');
    },
    steer(text, clientUserMessageId, callback) {
      if (!writable || !threadId || !turnId || completed || aborted || failure) return false;
      const id = ++nextId;
      if (offeredSteers.size >= 64) return false;
      offeredSteers.add(clientUserMessageId);
      steering.set(id, callback);
      options.send?.({ id, method: 'turn/steer', params: { threadId, expectedTurnId: turnId, clientUserMessageId, input: [{ type: 'text', text }] } });
      return true;
    },
    abort() {
      for (const cancel of [...interactionReplies]) cancel();
      aborted = true; clearTimeout(timer);
      if (threadId && turnId && !completed) options.send?.({ id: ++nextId, method: 'turn/interrupt', params: { threadId, turnId } });
    },
    dispose() { clearTimeout(timer); },
    canFallback() { return !sentTurn && (!failure || errorCode === 'CODEX_APP_SERVER_UNSUPPORTED'); },
    finish() {
      clearTimeout(timer);
      return { stdout: currentText, ...(completed && !aborted && threadId ? { sessionId: threadId, turnId } : {}), protocolError: failure || (!completed ? 'Codex 事件流未完整结束' : undefined), ...(errorCode ? { protocolErrorCode: errorCode } : {}) };
    }
  };
}
