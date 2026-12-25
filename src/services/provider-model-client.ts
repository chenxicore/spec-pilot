import { providerCallSecrets } from './provider-call-records';
import { cleanToolOutput } from './tool-output-spill';
import type { AgentProfile, AppSettings } from "../domain/project/types";
import { MODEL_REQUEST_TIMEOUT_MS, isValidModelEndpoint, profileApiKey, profileEndpoint, profileModel } from './provider-config';
import { parseJson, tryJson } from './provider-json';
import { ProviderRuntimeError, throwIfCancelled } from './provider-runtime-error';
import type { AgentCallRecorder } from '../server/process/agent-call-records.mjs';

export type ModelToolCall = { id: string; name: string; arguments: string };

export type ModelMessageContent = string | Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }>;

export type ModelMessage = { role: "system" | "user" | "assistant" | "tool"; content: ModelMessageContent | null; tool_call_id?: string; tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }> };

export type ModelTool = { definition: { type: "function"; function: { name: string; description: string; parameters: Record<string, unknown> } }; execute: (input: Record<string, unknown>) => Promise<string> };

export const MODEL_RESPONSE_MAX_BYTES = 16 * 1024 * 1024;
export const MODEL_RESPONSE_IDLE_TIMEOUT_MS = 30_000;

/** Read streaming model responses incrementally with a bounded body and idle guard. */
export async function readModelResponseBody(response: Response, controller: AbortController, idleTimeoutMs = MODEL_RESPONSE_IDLE_TIMEOUT_MS, onChunk?: (text: string) => void) {
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > MODEL_RESPONSE_MAX_BYTES) {
      controller.abort();
      throw new ProviderRuntimeError("MODEL_RESPONSE_TOO_LARGE", "模型响应超过 16 MiB 上限");
    }
    return text;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let output = "";
  try {
    while (true) {
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      const next = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => { idleTimer = setTimeout(() => reject(new ProviderRuntimeError("MODEL_IDLE_TIMEOUT", `模型响应超过 ${Math.round(idleTimeoutMs / 1000)} 秒没有新数据`)), idleTimeoutMs); })
      ]).finally(() => { if (idleTimer) clearTimeout(idleTimer); });
      if (next.done) { const tail = decoder.decode(); output += tail; onChunk?.(tail); break; }
      bytes += next.value.byteLength;
      if (bytes > MODEL_RESPONSE_MAX_BYTES) throw new ProviderRuntimeError("MODEL_RESPONSE_TOO_LARGE", "模型响应超过 16 MiB 上限");
      const text = decoder.decode(next.value, { stream: true });
      output += text; onChunk?.(text);
    }
    return output;
  } catch (error) {
    controller.abort();
    await reader.cancel().catch(() => undefined);
    throw error;
  }
}

export async function callModelJson(profile: AgentProfile, settings: AppSettings, prompt: string, signal?: AbortSignal, images: string[] = [], onDelta?: (text: string) => void, systemInstructions?: string): Promise<unknown> {
  const content: ModelMessageContent = images.length ? [{ type: "text", text: prompt }, ...images.map((url) => ({ type: "image_url" as const, image_url: { url } }))] : prompt;
  const system = ["你是 SpecPilot 的项目交付 Agent。严格返回有效 JSON，外围省略代码围栏和解释。字符串字段按任务要求保留 Markdown 格式。只将有依据的信息写成事实。", systemInstructions].filter(Boolean).join("\n\n");
  const result = await requestModel(profile, settings, [{ role: "system", content: system }, { role: "user", content }], [], signal, MODEL_REQUEST_TIMEOUT_MS, undefined, onDelta);
  if (!result.content.trim()) throw new ProviderRuntimeError("MODEL_EMPTY", "模型没有返回内容");
  return parseJson(result.content);
}

export type ModelRequestOptions = {
  reasoningEffort?: 'low' | 'medium' | 'high';
  maxRetries?: number;
  retryBaseMs?: number;
  retryMaxDelayMs?: number;
  idleTimeoutMs?: number;
  deadlineAt?: string | number;
  isCurrent?: () => boolean;
  onRetry?: (event: { attempt: number; maxAttempts: number; code: string; delayMs: number }) => void;
};
class TransientModelError extends ProviderRuntimeError {
  constructor(code: string, message: string, readonly retryAfterMs = 0) { super(code, message); }
}
const transientStatuses = new Set([408, 429, 500, 502, 503, 504]);
const definitiveErrorTags = new Set([
  'insufficient_quota', 'billing_hard_limit_reached', 'invalid_request_error',
  'authentication_error', 'permission_error'
]);
function definitiveApiError(body: string) {
  const payload = tryJson(body) as { error?: unknown } | undefined;
  const error = payload?.error;
  if (!error || typeof error !== 'object' || Array.isArray(error)) return false;
  const { type, code } = error as { type?: unknown; code?: unknown };
  return [type, code].some(value => typeof value === 'string' && definitiveErrorTags.has(value));
}
function retryAfterMs(value: string | null) {
  if (!value) return 0;
  const seconds = /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(seconds) ? Math.max(0, Math.min(30_000, seconds)) : 0;
}
function waitForRetry(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); resolve(); };
    const abort = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(signal.reason); };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

/** Retry only this immutable model request; tools and Agent state remain caller-owned. */
export async function requestModel(profile: AgentProfile, settings: AppSettings, messages: ModelMessage[], tools: ModelTool["definition"][] = [], signal?: AbortSignal, timeoutMs = MODEL_REQUEST_TIMEOUT_MS, observer?: AgentCallRecorder, onDelta?: (text: string) => void, maxTokens = 16000, options: ModelRequestOptions = {}) {
  throwIfCancelled(signal);
  const endpoint = profileEndpoint(profile, settings), apiKey = profileApiKey(profile, settings), model = profileModel(profile, settings);
  if (!endpoint || !model) throw new ProviderRuntimeError("MODEL_REQUIRED", "内置 Agent 需要配置模型接口和模型名称");
  if (!isValidModelEndpoint(endpoint)) throw new ProviderRuntimeError("MODEL_ENDPOINT_INVALID", "模型接口必须是不含凭据的 HTTP 或 HTTPS 地址");
  const retries = options.maxRetries ?? 0, base = options.retryBaseMs ?? 300, maxDelay = options.retryMaxDelayMs ?? 5000;
  const idle = options.idleTimeoutMs ?? MODEL_RESPONSE_IDLE_TIMEOUT_MS;
  if (!Number.isInteger(retries) || retries < 0 || retries > 5 || ![base, maxDelay, idle, timeoutMs].every(n => Number.isFinite(n) && n > 0)) throw new ProviderRuntimeError('MODEL_OPTIONS_INVALID', '模型重试次数或超时配置无效');
  const deadline = Math.min(Date.now() + timeoutMs, options.deadlineAt === undefined ? Infinity : typeof options.deadlineAt === 'number' ? options.deadlineAt : Date.parse(options.deadlineAt));
  const budget = new AbortController();
  const abortFromCaller = () => budget.abort(signal?.reason);
  const timeout = setTimeout(() => budget.abort(), Math.max(0, deadline - Date.now()));
  signal?.addEventListener('abort', abortFromCaller, { once: true });
  const checkActive = () => {
    throwIfCancelled(signal);
    if (options.isCurrent?.() === false) throw new ProviderRuntimeError('AGENT_OWNER_CHANGED', '执行已由新的服务接管');
    if (!Number.isFinite(deadline) || Date.now() >= deadline || budget.signal.aborted) throw new ProviderRuntimeError('MODEL_TIMEOUT', `模型请求超过 ${Math.round(timeoutMs / 1000)} 秒总预算`);
  };
  const secrets = providerCallSecrets(settings);
  const payload = JSON.stringify({ model, messages, stream: true, max_tokens: maxTokens, ...(options.reasoningEffort ? { reasoning_effort: options.reasoningEffort } : {}), ...(tools.length ? { tools, tool_choice: 'auto' } : {}) });
  try {
    for (let attempt = 0; attempt <= retries; attempt++) {
      checkActive();
      const controller = new AbortController();
      const abortAttempt = () => controller.abort();
      budget.signal.addEventListener('abort', abortAttempt, { once: true });
      let phase: 'transport' | 'protocol' | 'publication' = 'transport';
      observer?.begin(payload, 'messages');
      try {
        const response = await fetch(chatCompletionEndpoint(endpoint), {
          method: 'POST', headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
          body: payload, redirect: 'error', signal: controller.signal
        });
        let pending = '';
        const body = await readModelResponseBody(response, controller, idle, (observer || onDelta && retries === 0) && response.ok ? chunk => {
          pending += chunk;
          const lines = pending.split('\n'); pending = lines.pop() || '';
          for (const line of lines) if (line.startsWith('data:')) {
            try {
              const value = JSON.parse(line.slice(5)), text = value.choices?.[0]?.delta?.content;
              if (typeof text === 'string') { observer?.reply(text); if (retries === 0) onDelta?.(text); }
            } catch { /* The authoritative parser below validates the complete attempt. */ }
          }
          if (pending.length > MODEL_RESPONSE_MAX_BYTES) pending = '';
        } : undefined);
        checkActive(); phase = 'protocol';
        if (!response.ok) {
          // Compatible APIs normally wrap rate/server failures in JSON error.
          // Only explicit permanent type/code tags override a transient status;
          // message text alone cannot turn a retryable HTTP response permanent.
          if (retries > 0 && transientStatuses.has(response.status)) {
            if (definitiveApiError(body)) throw new ProviderRuntimeError('MODEL_PROTOCOL_INVALID', modelErrorMessage(body, response.status));
            throw new TransientModelError('MODEL_TRANSIENT_HTTP', `模型服务暂时返回 HTTP ${response.status}`, retryAfterMs(response.headers.get('Retry-After')));
          }
          throw new ProviderRuntimeError('MODEL_FAILED', modelErrorMessage(body, response.status));
        }
        const result = parseModelResponse(body, retries > 0 ? 'MODEL_STREAM_INTERRUPTED' : 'MODEL_PROTOCOL_INVALID');
        checkActive(); phase = 'publication';
        observer?.reply(result.content, true); observer?.finish('succeeded');
        if (retries > 0) onDelta?.(cleanToolOutput(result.content, secrets).text);
        return result;
      } catch (error) {
        let failure: ProviderRuntimeError | undefined;
        try { checkActive(); }
        catch (activeError) { failure = activeError as ProviderRuntimeError; }
        failure ??= error instanceof ProviderRuntimeError ? error : phase === 'transport' && retries > 0
          ? new TransientModelError('MODEL_STREAM_INTERRUPTED', '模型连接中断，请求未完成')
          : new ProviderRuntimeError('MODEL_FAILED', error instanceof Error ? error.message : '模型请求失败');
        if (!signal?.aborted) failure = Object.assign(new ProviderRuntimeError(failure.code, cleanToolOutput(failure.message, secrets).text.slice(0, 500)), failure instanceof TransientModelError ? { retryAfterMs: failure.retryAfterMs } : {});
        observer?.finish(signal?.aborted ? 'cancelled' : ['MODEL_TIMEOUT', 'MODEL_IDLE_TIMEOUT'].includes(failure.code) ? 'timed-out' : 'failed', failure.code);
        const retryable = ['MODEL_TRANSIENT_HTTP', 'MODEL_IDLE_TIMEOUT', 'MODEL_STREAM_INTERRUPTED'].includes(failure.code);
        if (!retryable || attempt >= retries) throw failure;
        checkActive();
        const exponential = Math.min(maxDelay, base * 2 ** attempt) * (0.8 + Math.random() * 0.4);
        const delayMs = Math.min(30_000, Math.max(Math.min(maxDelay, exponential), (failure as TransientModelError).retryAfterMs || 0));
        if (delayMs >= deadline - Date.now()) throw new ProviderRuntimeError('MODEL_TIMEOUT', '模型请求剩余总预算不足以重试');
        options.onRetry?.({ attempt: attempt + 2, maxAttempts: retries + 1, code: failure.code, delayMs });
        try { await waitForRetry(delayMs, budget.signal); } catch { checkActive(); }
      } finally { budget.signal.removeEventListener('abort', abortAttempt); }
    }
    throw new ProviderRuntimeError('MODEL_FAILED', '模型请求未完成');
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abortFromCaller);
  }
}

export function chatCompletionEndpoint(endpoint: string) { const value = endpoint.replace(/\/$/, ""); return /\/chat\/completions$/i.test(value) ? value : `${value}/chat/completions`; }

export function modelErrorMessage(body: string, status: number) { const parsed = tryJson(body) as { error?: { message?: string }; message?: string } | undefined; return parsed?.error?.message || parsed?.message || `模型请求失败：${status}`; }

export function parseModelResponse(body: string, interruptedCode = "MODEL_PROTOCOL_INVALID"): { content: string; toolCalls: ModelToolCall[] } {
  const direct = tryJson(body) as Record<string, unknown> | undefined;
  if (direct) return parseModelMessage(direct);
  let content = "";
  const calls = new Map<number, ModelToolCall>();
  let sawTerminal = false;
  let sawDone = false;
  for (const line of body.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload) continue;
    if (payload === "[DONE]") { sawDone = true; continue; }
    const chunk = tryJson(payload) as { error?: { message?: string }; choices?: Array<{ finish_reason?: string | null; delta?: { content?: string; tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> } }> } | undefined;
    if (!chunk) {
      // A transport can end halfway through the final SSE event. Keep completed
      // protocol/API errors definitive, but classify an unfinished stream as a
      // transport interruption for the opt-in retry caller.
      const completed = body.split("\n").some(line => {
        if (!line.startsWith('data:')) return false;
        const event = tryJson(line.slice(5)) as { error?: unknown; choices?: Array<{ finish_reason?: unknown }> } | undefined;
        return Boolean(event?.error) || typeof event?.choices?.[0]?.finish_reason === 'string';
      });
      throw new ProviderRuntimeError(completed ? 'MODEL_PROTOCOL_INVALID' : interruptedCode, "模型流包含未完成或无效的事件");
    }
    if (chunk?.error) throw new ProviderRuntimeError("MODEL_PROTOCOL_INVALID", chunk.error.message || "模型流返回错误");
    const finishReason = chunk?.choices?.[0]?.finish_reason;
    if (finishReason !== undefined && finishReason !== null) {
      if (!["stop", "tool_calls", "function_call"].includes(finishReason)) {
        const code = finishReason === "length" ? "MODEL_OUTPUT_TRUNCATED" : finishReason === "content_filter" ? "MODEL_CONTENT_FILTERED" : "MODEL_PROTOCOL_INVALID";
        throw new ProviderRuntimeError(code, finishReason === "length" ? "模型输出达到长度上限，结果不完整" : finishReason === "content_filter" ? "模型输出被 Provider 内容过滤器截断" : `模型返回了不支持的结束状态：${finishReason}`);
      }
      sawTerminal = true;
    }
    const delta = chunk?.choices?.[0]?.delta;
    if (!delta) continue;
    content += delta.content || "";
    for (const incoming of delta.tool_calls || []) {
      const index = incoming.index || 0;
      const current = calls.get(index) || { id: incoming.id || `tool_${index}`, name: "", arguments: "" };
      current.id = incoming.id || current.id;
      current.name += incoming.function?.name || "";
      current.arguments += incoming.function?.arguments || "";
      calls.set(index, current);
    }
  }
  if (!sawTerminal) throw new ProviderRuntimeError(interruptedCode, sawDone ? "模型流缺少有效结束状态" : "模型流缺少结束标记");
  if (!content && calls.size === 0) throw new ProviderRuntimeError("MODEL_EMPTY", "模型没有返回内容");
  validateToolCalls([...calls.values()]);
  return { content, toolCalls: [...calls.values()] };
}

export function parseModelMessage(payload: Record<string, unknown>): { content: string; toolCalls: ModelToolCall[] } {
  const protocolError = payload.error;
  if (protocolError) {
    const message = typeof protocolError === "object" && protocolError && "message" in protocolError ? String((protocolError as { message?: unknown }).message || "模型返回错误") : "模型返回错误";
    throw new ProviderRuntimeError("MODEL_PROTOCOL_INVALID", message);
  }
  const choices = payload.choices as Array<{ finish_reason?: string | null; message?: { content?: unknown; tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }> } }> | undefined;
  const message = choices?.[0]?.message;
  if (!message) throw new ProviderRuntimeError("MODEL_EMPTY", "模型没有返回内容");
  const finishReason = choices?.[0]?.finish_reason;
  if (finishReason && !["stop", "tool_calls", "function_call"].includes(finishReason)) {
    const code = finishReason === "length" ? "MODEL_OUTPUT_TRUNCATED" : finishReason === "content_filter" ? "MODEL_CONTENT_FILTERED" : "MODEL_PROTOCOL_INVALID";
    throw new ProviderRuntimeError(code, finishReason === "length" ? "模型输出达到长度上限，结果不完整" : finishReason === "content_filter" ? "模型输出被 Provider 内容过滤器截断" : `模型返回了不支持的结束状态：${finishReason}`);
  }
  const content = typeof message.content === "string" ? message.content : Array.isArray(message.content) ? message.content.map((item) => typeof item === "object" && item && "text" in item ? String((item as { text?: unknown }).text || "") : "").join("") : "";
  const toolCalls = (message.tool_calls || []).map((call, index) => ({ id: call.id || `tool_${index}`, name: call.function?.name || "", arguments: call.function?.arguments || "{}" }));
  if (!content && toolCalls.length === 0) throw new ProviderRuntimeError("MODEL_EMPTY", "模型没有返回内容");
  validateToolCalls(toolCalls);
  return { content, toolCalls };
}

function validateToolCalls(toolCalls: ModelToolCall[]) {
  for (const call of toolCalls) {
    if (!call.name.trim()) throw new ProviderRuntimeError("MODEL_PROTOCOL_INVALID", "模型工具调用缺少工具名称");
    let parsed: unknown;
    try { parsed = JSON.parse(call.arguments || "{}"); } catch { throw new ProviderRuntimeError("MODEL_TOOL_ARGUMENTS_INVALID", `工具「${call.name}」的参数不是合法 JSON`); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new ProviderRuntimeError("MODEL_TOOL_ARGUMENTS_INVALID", `工具「${call.name}」的参数必须是 JSON 对象`);
  }
}
