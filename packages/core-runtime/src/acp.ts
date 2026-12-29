import { createAgentProtocol } from '../../../src/server/process/agent-protocol.mjs';
import { normalizedUsage } from '../../../src/server/process/provider-token-usage.mjs';
import { interactionSafe } from '../../../src/server/process/workspace-interaction.mjs';
import type { Profile } from './profiles';
export type { AcpProfile, SessionStrategy } from './profiles';
export type Negotiation = { version: string; models: string[]; write: boolean; load: boolean };
type Options = NonNullable<Parameters<typeof createAgentProtocol>[1]>;
type Protocol = ReturnType<typeof createAgentProtocol>;
const validId = (s: unknown): s is string => typeof s === 'string' && /^[a-zA-Z0-9._:-]{1,128}$/.test(s);
const record = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
function choices(r: Record<string, any>, kind: 'mode' | 'model') {
  const config =
    Array.isArray(r.configOptions) &&
    r.configOptions.find((c: any) => c?.category === kind || c?.id === kind);
  const values = config?.options ?? (kind === 'model' ? r.models?.availableModels : r.modes?.availableModes);
  if (!Array.isArray(values)) return [];
  return values
    .map((x) => x?.value ?? x?.modelId ?? x?.id)
    .filter((x): x is string => typeof x === 'string' && /^[\w][\w.:/-]{0,99}$/.test(x))
    .slice(0, 256);
}
// The pool frames stdout one complete line at a time. Never accept a host RPC by default.
export function AcpTransport(spec: Profile, o: Options, probe?: (result: Negotiation) => void): Protocol {
  // Native ACP calls activity unconditionally on tool_call(_update). The
  // outer protocol's default isn't forwarded. Keep tool as the single UI event.
  if (spec.strategy === 'archive')
    return createAgentProtocol('antigravity-acp', { ...o, activity: o.activity ?? (() => {}) });
  const acp = spec.acp!;
  let stage = '',
    id = 0,
    sessionId: string | undefined,
    modeId: string | undefined,
    stdout = '',
    protocolError: string | undefined,
    ended = false;
  let capabilities: Negotiation = { version: '', models: [], write: false, load: false };
  const send = (body: object) => o.send!({ jsonrpc: '2.0', ...body });
  const request = (method: string, params: object) => {
    stage = method;
    send({ id: ++id, method, params });
  };
  const fail = (reason: string) => {
    if (ended) return;
    ended = true;
    protocolError = reason;
    o.failed?.();
  };
  const done = () => {
    ended = true;
    o.complete?.();
  };
  const prompt = () => request('session/prompt', { sessionId, prompt: [{ type: 'text', text: o.prompt }] });
  const cancel = () => {
    if (sessionId) send({ method: 'session/cancel', params: { sessionId } });
  };
  const seen = new Set<string>();
  function client(m: Record<string, any>) {
    const params = m.params;
    if (m.id === undefined && m.method === 'session/update') {
      if (stage === 'session/load') return; // historical updates, not a second inference
      if (!sessionId || params?.sessionId !== sessionId) return fail('ACP 会话不匹配');
      if (stage !== 'session/prompt') return;
      const u = params.update;
      if (
        u?.sessionUpdate === 'agent_message_chunk' &&
        u.content?.type === 'text' &&
        typeof u.content.text === 'string'
      ) {
        stdout += u.content.text;
        o.reply?.(u.content.text);
      } else if (u?.sessionUpdate === 'tool_call' && typeof u.title === 'string') o.tool?.(u.title);
      else if (u?.sessionUpdate === 'tool_call_update' ||
        (u?.sessionUpdate === 'agent_thought_chunk' && u.content?.type === 'text' && u.content.text))
        o.pulse?.();
      return;
    }
    if (
      m.method !== 'session/request_permission' ||
      !(validId(m.id) || Number.isSafeInteger(m.id)) ||
      stage !== 'session/prompt' ||
      params?.sessionId !== sessionId ||
      seen.has(String(m.id))
    ) {
      if (m.id !== undefined)
        send({ id: m.id, error: { code: -32601, message: 'Unsupported client method' } });
      return fail('ACP 请求未声明的宿主能力');
    }
    seen.add(String(m.id));
    const options = params.options,
      call = params.toolCall;
    const allowed =
      Array.isArray(options) &&
      options.every((x) => validId(x?.optionId)) &&
      new Set(options.map((x) => x.optionId)).size === options.length &&
      options.find((x) => x.kind === 'allow_once');
    const answer = (yes: boolean) => {
      if (!ended)
        send({
          id: m.id,
          result: {
            outcome:
              yes && allowed ? { outcome: 'selected', optionId: allowed.optionId } : { outcome: 'cancelled' },
          },
        });
    };
    if (
      !allowed ||
      o.mode === 'read-only' ||
      typeof call?.title !== 'string' ||
      !record(call.rawInput) ||
      !o.requestApproval?.({ title: call.title, rawInput: call.rawInput }, answer)
    )
      answer(false);
  }
  return {
    start() {
      request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    },
    abort: cancel,
    finish() {
      return { sessionId, stdout, protocolError };
    },
    push(line) {
      if (ended) return;
      try {
        const m = JSON.parse(line);
        if (!record(m) || m.jsonrpc !== '2.0') return fail('ACP 非 JSON-RPC 2.0');
        if (m.method !== undefined) return client(m);
        const r = m.result;
        if (m.id !== id || m.error || !record(r))
          return fail(stage === 'session/set_model' ? 'ACP 模型被拒绝' : `ACP ${stage} failed`);
        switch (stage) {
          case 'initialize': {
            if (r.protocolVersion !== 1) return fail('ACP protocolVersion ≠ 1');
            capabilities.load = r.agentCapabilities?.loadSession === true;
            if (validId(r.agentInfo?.version)) capabilities.version = r.agentInfo.version;
            if (o.sessionId && (!validId(o.sessionId) || spec.strategy !== 'load' || !capabilities.load))
              return fail('ACP session/load unavailable');
            return request(o.sessionId ? 'session/load' : 'session/new', {
              sessionId: o.sessionId,
              cwd: o.cwd,
              mcpServers: [],
            });
          }
          case 'session/new':
          case 'session/load': {
            const sid = r.sessionId ?? (stage === 'session/load' ? o.sessionId : undefined);
            if (!validId(sid) || (o.sessionId && sid !== o.sessionId) || !interactionSafe(sid, o.secrets))
              return fail('ACP 会话不匹配');
            sessionId = sid;
            const modes = choices(r, 'mode');
            capabilities.models = choices(r, 'model');
            capabilities.write = acp.writeModes.some((x) => modes.includes(x));
            if (!interactionSafe(capabilities, o.secrets, 64000)) return fail('ACP 配置含敏感内容');
            modeId = (o.mode === 'read-only' ? acp.readModes : acp.writeModes).find((x) => modes.includes(x));
            if (!modeId)
              return fail(o.mode === 'read-only' ? 'ACP Agent 未声明只读模式' : 'ACP Agent 未声明写模式');
            if (o.model && !capabilities.models.includes(o.model)) return fail('ACP 模型被拒绝');
            return request('session/set_mode', { sessionId, modeId });
          }
          case 'session/set_mode':
            if ([r.modeId, r.currentModeId].some((v) => v !== undefined && v !== modeId))
              return fail('ACP 模式不匹配');
            if (probe) {
              probe(capabilities);
              cancel();
              return done();
            }
            if (o.model) return request('session/set_model', { sessionId, modelId: o.model });
            return prompt();
          case 'session/set_model':
            if ([r.modelId, r.currentModelId].some((v) => v !== undefined && v !== o.model))
              return fail('ACP 模型被拒绝');
            return prompt();
          case 'session/prompt': {
            if (r.stopReason !== 'end_turn')
              return fail(
                'ACP stopReason: ' +
                  (['max_tokens', 'max_turn_requests', 'refusal', 'cancelled'].includes(r.stopReason)
                    ? r.stopReason
                    : 'unknown'),
              );
            const u = r.usage,
              usage = normalizedUsage(u?.inputTokens, u?.outputTokens, {
                cachedInputTokens: u?.cachedInputTokens ?? u?.cachedReadTokens,
                contextWindow: u?.contextWindow,
              });
            if (usage) o.usage?.(usage);
            return done();
          }
        }
      } catch {
        fail('ACP 协议错误');
      }
    },
  };
}
