import { normalizedUsage, tokenCount } from './provider-token-usage.mjs';
// ACP v1 over JSONL. The client exposes no filesystem/terminal RPC capability.
// Provider permission requests require a human decision for this call only.
export function createAcpProtocol({ prompt, cwd, model, mode, send, append, fail, done, activity, pulse, tool, requestApproval, nativeSession = false, sessionId: resumeId, onSession, usage, reasoningEffort }) {
  let nextId = 0, expectedId, stage, sessionId, stageTimer, selectedModel;
  const request = (method, params) => {
    stage = method; expectedId = ++nextId;
    clearTimeout(stageTimer);
    if (method !== 'session/prompt') stageTimer = setTimeout(() => fail('ACP 握手阶段超时'), 15_000);
    send({ jsonrpc: '2.0', id: expectedId, method, params });
  };
  const sendPrompt = () => request('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] });
  return {
    start() {
      request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'SpecPilot', version: '0.1.0' } });
    },
    dispose() { clearTimeout(stageTimer); },
    abort() { clearTimeout(stageTimer); if (sessionId) send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } }); },
    handle(event) {
      if (event.jsonrpc !== '2.0') return fail('ACP JSON-RPC 版本错误');
      if (event.method) {
        if (event.method === 'session/update') {
          if (!sessionId || event.params?.sessionId !== sessionId) return fail('ACP 会话归属不匹配');
          const update = event.params?.update;
          if (nativeSession && stage !== 'session/prompt') return; // load replays are not a new reply
          if (update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') append(update.content.text);
          else if (update?.sessionUpdate === 'agent_thought_chunk' && update.content?.type === 'text' && update.content.text) pulse?.();
          else if (update?.sessionUpdate === 'tool_call' || update?.sessionUpdate === 'tool_call_update') { activity('Agent 正在调用工具'); tool?.(update.title || '工具调用', update.status || 'running'); }
        } else if (event.id != null) {
          if (event.method === 'session/request_permission') {
            const options = event.params?.options;
            const valid = Array.isArray(options) && options.length > 0 && options.length <= 32
              && options.every(option => typeof option?.optionId === 'string' && option.optionId.length > 0 && option.optionId.length <= 128
                && ['allow_once', 'allow_always', 'reject_once', 'reject_always'].includes(option.kind))
              && new Set(options.map(option => option.optionId)).size === options.length;
            const once = valid && options.find(option => option.kind === 'allow_once');
            const call = event.params?.toolCall;
            const respond = accepted => {
              const outcome = accepted ? { outcome: 'selected', optionId: once.optionId } : { outcome: 'cancelled' };
              send({ jsonrpc: '2.0', id: event.id, result: { outcome } });
              if (!accepted && !nativeSession) fail('本次工具操作未获单次批准', 'AGENT_PERMISSION_REQUIRED');
            };
            if (mode !== 'workspace-write' || stage !== 'session/prompt' || !sessionId ||
                event.params?.sessionId !== sessionId || !once || !call || !requestApproval ||
                !requestApproval(call, respond)) respond(false);
          } else {
            send({ jsonrpc: '2.0', id: event.id, error: { code: -32601, message: 'Client method is not supported' } });
            fail('ACP Agent 请求了未声明的宿主能力');
          }
        }
        return;
      }
      if (event.id !== expectedId) return fail('ACP 响应 ID 不匹配');
      if (event.error || !event.result || typeof event.result !== 'object') return fail('ACP 请求失败或响应缺失');
      clearTimeout(stageTimer);
      const result = event.result;
      if (stage === 'initialize') {
        if (result.protocolVersion !== 1) return fail('ACP 协议版本不兼容');
        if (nativeSession && resumeId) {
          if (result.agentCapabilities?.loadSession !== true && result.agentCapabilities?.load_session !== true) return fail('AGY 未声明原生会话恢复能力', 'AGY_SESSION_UNSUPPORTED');
          sessionId = resumeId; request('session/load', { sessionId, cwd, mcpServers: [] });
        } else request('session/new', { cwd, mcpServers: [] });
      } else if (stage === 'session/new' || nativeSession && stage === 'session/load') {
        const id = result.sessionId || (nativeSession && stage === 'session/load' ? resumeId : undefined);
        if (typeof id !== 'string' || !id || nativeSession && (!/^[a-f0-9-]{36}$/i.test(id) || resumeId && id !== resumeId)) return fail('ACP 会话 ID 缺失或归属不匹配');
        sessionId = id; onSession?.(id);
        selectedModel = model;
        if (nativeSession && !selectedModel && reasoningEffort) {
          const current = result.models?.currentModelId;
          if (typeof current === 'string') {
            const candidate = current.replace(/-(low|medium|high|xhigh|max)$/, '') + '-' + reasoningEffort;
            if (result.models?.availableModels?.some(item => item.modelId === candidate)) selectedModel = candidate;
          }
        }
        if (mode === 'read-only') {
          const available = result.modes?.availableModes || [];
          const readMode = available.find(item => ['plan', 'read-only', 'readonly'].includes(item.id));
          if (!readMode) return fail('ACP Agent 未声明只读模式');
          request('session/set_mode', { sessionId, modeId: readMode.id });
        } else if (nativeSession) request('session/set_mode', { sessionId, modeId: 'default' });
        else if (model) request('session/set_model', { sessionId, modelId: model });
        else sendPrompt();
      } else if (stage === 'session/set_mode') {
        if (selectedModel || model) request('session/set_model', { sessionId, modelId: selectedModel || model });
        else sendPrompt();
      } else if (stage === 'session/set_model') sendPrompt();
      else if (stage === 'session/prompt') {
        if (result.stopReason !== 'end_turn') return fail('ACP 任务未正常完成');
        if (nativeSession && result.usage && ['inputTokens', 'outputTokens'].every(key => tokenCount(result.usage[key])) && ['cachedReadTokens', 'cachedWriteTokens'].every(key => result.usage[key] === undefined || tokenCount(result.usage[key]))) {
          const u = result.usage;
          const normalized = normalizedUsage(u.inputTokens + (u.cachedReadTokens ?? 0) + (u.cachedWriteTokens ?? 0), u.outputTokens, { cachedInputTokens: u.cachedReadTokens, cacheWriteInputTokens: u.cachedWriteTokens });
          if (normalized) usage?.(normalized);
        }
        done();
      }
    }
  };
}
