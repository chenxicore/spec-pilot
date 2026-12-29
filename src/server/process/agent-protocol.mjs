import { antigravityCounters, antigravityUsage } from './provider-token-usage.mjs';
import { createClaudeControlProtocol } from './agent-protocol-claude-control.mjs';
// Shared by Bridge and the standalone supervisor. Protocol payloads are never
// progress logs: only bounded, content-free activity summaries leave this layer.
import { createCodexEventStream } from './codex-events.mjs';
import { createAcpProtocol } from './agent-protocol-acp.mjs';
import { createCodexAppServerProtocol } from './agent-protocol-codex-app-server.mjs';
const MAX_LINE = 4 * 1024 * 1024;
const MAX_MESSAGE = 2 * 1024 * 1024;
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};

export function createAgentProtocol(format, options = {}) {
  if (format === 'claude-control') return createClaudeControlProtocol(options);
  if (format === 'codex-app-server') return createCodexAppServerProtocol(options);
  const { activity = () => {}, send = () => {}, complete = () => {}, failed = () => {} } = options;
  if (format === 'codex-jsonl') return { ...createCodexEventStream(activity, options), start() {}, abort() {} };
  let buffer = '', text = '', failure, completed = false, started = false, promptAccepted = false;
  let discarding = false, lastActivity = 0, protocolErrorCode;
  let sessionId, usageBaseline, claudePartialMessage = false;
  const piSteers = new Map();
  let piWaitForSettled = false;
  const acceptSession = value => {
    if (value === undefined) return;
    if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value)) return fail('Agent 会话标识格式错误');
    if ((options.sessionId && value !== options.sessionId) || (sessionId && sessionId !== value)) return fail('Agent 会话归属不匹配', 'AGENT_SESSION_MISMATCH');
    sessionId = value;
  };
  const fail = (message, code) => { if (!failure) { failure = message; protocolErrorCode = code; failed(); } };
  const append = value => {
    if (typeof value !== 'string') return;
    if (text.length + value.length > MAX_MESSAGE) return fail('Agent 回复超过大小限制');
    text += value;
    options.reply?.(value);
    if (value && Date.now() - lastActivity >= 1000) { lastActivity = Date.now(); activity('Agent 正在生成回复'); }
  };
  const done = () => { completed = true; activity('Agent 执行已结束 · 等待独立验收'); };
  const acp = ['acp-jsonrpc', 'antigravity-acp'].includes(format) ? createAcpProtocol({ ...options, nativeSession: format === 'antigravity-acp', ...(format === 'antigravity-acp' ? { onSession: acceptSession } : {}), append, fail, done: () => { done(); complete(); } }) : undefined;
  const handle = event => {
    if (failure || completed) return;
    if (!event || typeof event !== 'object' || Array.isArray(event)) return fail('Agent 事件格式错误');
    if (acp) return acp.handle(event);
    if (format === 'antigravity-jsonl') {
      if (typeof event.event !== 'string') return fail('Antigravity 事件缺少类型');
      if (event.event === 'init') acceptSession(event.conversation_id);
      if (event.event === 'step_update') {
        const step = object(event.step_update);
        if (typeof step.step_type !== 'string') return fail('Antigravity 步骤格式错误');
        if (step.step_type === 'agent_response') append(step.text_delta);
        // Prompt echoes, tool arguments/results, and subagent payloads stay private.
        else if (step.step_type === 'tool' && Date.now() - lastActivity >= 1000) {
          lastActivity = Date.now(); activity('Agent 正在调用工具');
        }
      } else if (event.event === 'result') {
        const result = object(event.result);
        if (result.status === 'ERROR') {
          const error = typeof result.error === 'string' ? result.error : '';
          if (/invalid model selection|conflicts with --effort/i.test(error)) return fail('Antigravity 模型与推理强度配置冲突，请检查调用参数', 'AGENT_MODEL_UNAVAILABLE');
          if (/authenticat|not logged in|login required|sign.?in|unauthenticated|\b401\b/i.test(error)) return fail('Antigravity 登录失效，请运行 agy 登录后重试', 'AGENT_AUTH_REQUIRED');
          if (/quota|resource.exhausted|rate.limit|\b429\b/i.test(error)) return fail('Antigravity 额度或速率受限，请稍后重试', 'AGENT_RATE_LIMITED');
          if (/model.*(not found|unsupported|invalid|unavailable)|unknown model/i.test(error)) return fail('Antigravity 当前模型不可用，请检查模型配置', 'AGENT_MODEL_UNAVAILABLE');
          if (/permission|approval|confirmation/i.test(error)) return fail('Antigravity 需要交互确认，请在原生客户端处理后重试', 'AGENT_PERMISSION_REQUIRED');
          return fail('Antigravity 执行失败，请在原生客户端检查诊断', 'AGENT_EXECUTION_FAILED');
        }
        if (result.status !== 'SUCCESS' || result.error) return fail('Antigravity 终态格式错误');
        acceptSession(result.conversation_id);
        if (failure) return;
        if (!text) append(result.response);
        if (Array.isArray(result.denied_actions) && result.denied_actions.length) return fail('Antigravity 的工具权限被阻止，本轮未完成；请检查原生执行模式', 'AGENT_PERMISSION_REQUIRED');
        if (!failure) {
          usageBaseline = antigravityCounters(result.usage);
          const usage = antigravityUsage(result.usage, options.usageBaseline, Boolean(options.sessionId));
          if (usage) options.usage?.(usage);
          done();
        }
      }
      if (event.event === 'step_update' && event.step_update?.step_type === 'tool') options.tool?.(event.step_update.tool_info?.name || event.step_update.tool_name || '工具调用', event.step_update.state || 'running');
      return;
    }
    if (typeof event.type !== 'string') return fail('Agent 事件缺少类型');
    if (format === 'pi-rpc') {
      if (event.type === 'response') {
        if (event.command === 'steer') {
          const acknowledge = piSteers.get(event.id);
          if (acknowledge) {
            piSteers.delete(event.id);
            acknowledge(event.success === true && event.data?.disposition === 'queued');
          }
          return;
        }
        if (event.id !== 1 || event.command !== 'prompt') return;
        if (event.success !== true) return fail('Pi prompt 请求失败');
        promptAccepted = true;
        piWaitForSettled = ['started', 'queued'].includes(event.data?.disposition);
        if (event.data?.disposition === 'handled') { done(); complete(); }
      } else if (event.type === 'message_update') {
        const update = object(event.assistantMessageEvent);
        if (update.type === 'text_delta') append(update.delta);
        if (['thinking_delta', 'toolcall_delta'].includes(update.type) && update.delta) options.pulse?.();
        if (update.type === 'error') fail('Pi 模型执行失败');
      } else if (event.type === 'message_end') {
        const message = object(event.message);
        if (['error', 'aborted'].includes(message.stopReason)) fail('Pi 模型执行失败');
      } else if (event.type === 'agent_end') {
        if (!promptAccepted) return fail('Pi 缺少 prompt 确认');
        const messages = Array.isArray(event.messages) ? event.messages : [];
        if (messages.some(message => ['error', 'aborted'].includes(message?.stopReason))) return fail('Pi 模型执行失败');
        if (!piWaitForSettled) { done(); complete(); }
      } else if (event.type === 'agent_settled' && promptAccepted && piWaitForSettled) {
        if (event.aborted) return fail('Pi 已停止本轮执行');
        done(); complete();
      } else if (event.type === 'extension_ui_request' && event.id != null) {
        if (['notify', 'setStatus', 'setWidget', 'setTitle', 'set_editor_text'].includes(event.method)) return;
        send({ type: 'extension_ui_response', id: event.id, cancelled: true });
        fail('Pi 请求交互确认，请在原生客户端处理后重试');
      } else if (event.type === 'tool_execution_start' || event.type === 'tool_execution_end') { activity('Agent 正在调用工具'); options.tool?.(event.toolName || '工具调用', event.type === 'tool_execution_end' ? (event.isError ? 'failed' : 'done') : 'running'); }
      else if (event.type === 'error') fail('Pi 报告执行失败');
      return;
    }
    if (format === 'gemini-jsonl') {
      if (event.type === 'message' && event.role === 'assistant') append(event.content);
      else if (event.type === 'result') {
        if (event.status !== 'success' || event.error) return fail('Gemini 报告执行失败');
        done();
      } else if (event.type === 'error' && event.severity !== 'warning') fail('Gemini 报告执行失败');
      else if (event.type === 'tool_use') { activity('Agent 正在调用工具'); options.tool?.(event.tool_name || event.name || '工具调用'); }
      return;
    }
    if (format === 'opencode-jsonl') {
      acceptSession(event.sessionID);
      if (failure) return;
      if (event.type === 'text') append(object(event.part).text);
      else if (event.type === 'error') fail('OpenCode 报告执行失败');
      else if (event.type === 'step_finish') {
        // OpenCode emits step_finish after tool steps too. Only stop ends the turn.
        if (object(event.part).reason === 'stop') done();
      } else if (event.type === 'tool_use') { activity('Agent 正在调用工具'); options.tool?.(object(event.part).tool || '工具调用'); }
      return;
    }
    if (format === 'copilot-jsonl') {
      const data = object(event.data);
      if (event.type === 'assistant.message_delta') append(data.deltaContent);
      else if (event.type === 'assistant.message' && !text) append(data.content);
      else if (event.type === 'result') {
        if (event.success === false || (event.exitCode !== undefined && event.exitCode !== 0) || (event.success !== true && event.exitCode !== 0)) return fail('Copilot 报告执行失败');
        done();
      } else if (event.type === 'session.error' || event.type === 'error') {
        const diagnostic = typeof data.message === 'string' ? data.message : '';
        if (/model.*(not supported|unsupported|not found|unavailable)/i.test(diagnostic)) return fail('Copilot 当前模型不可用，请检查模型配置', 'AGENT_MODEL_UNAVAILABLE');
        if (/not logged in|not signed in|unauthenticated|authentication|\b401\b/i.test(diagnostic)) return fail('Copilot 登录或凭据不可用，请在原生客户端检查', 'AGENT_AUTH_REQUIRED');
        if (/rate.limit|quota|\b429\b/i.test(diagnostic)) return fail('Copilot 额度或速率受限，请稍后重试', 'AGENT_RATE_LIMITED');
        fail('Copilot 报告执行失败', 'AGENT_EXECUTION_FAILED');
      }
      else if (event.type === 'tool.execution_start') { activity('Agent 正在调用工具'); options.tool?.(data.toolName || '工具调用'); }
      return;
    }
    if (format === 'claude-json') {
      // Ignore subagent streams; only the root session is the public reply.
      if (event.parent_tool_use_id) return;
      acceptSession(event.session_id);
      if (failure) return;
      if (event.type === 'stream_event') {
        const update = object(event.event);
        if (update.type === 'message_start') claudePartialMessage = false;
        if (update.type === 'content_block_delta' && update.delta?.type === 'text_delta') { claudePartialMessage = true; append(update.delta.text); }
        if (update.type === 'content_block_start' && update.content_block?.type === 'tool_use') options.tool?.(update.content_block.name || '工具调用', 'running');
      } else if (event.type === 'assistant' && !claudePartialMessage) {
        for (const block of Array.isArray(event.message?.content) ? event.message.content : []) {
          if (block.type === 'text') append(block.text);
          else if (block.type === 'tool_use') options.tool?.(block.name || '工具调用', 'running');
        }
      } else if (event.type === 'result') {
        if (event.is_error || event.subtype !== 'success') {
          const diagnostic = [event.result, ...(Array.isArray(event.errors) ? event.errors : [])].filter(value => typeof value === 'string').join(' ');
          if (/not logged in|login required|invalid.api.key|unauthenticated|authentication|\b401\b/i.test(diagnostic)) return fail('Claude Code 登录或凭据不可用，请在原生客户端检查', 'AGENT_AUTH_REQUIRED');
          if (/rate.limit|quota|\b429\b/i.test(diagnostic)) return fail('Claude Code 额度或速率受限，请稍后重试', 'AGENT_RATE_LIMITED');
          return fail('Claude Code 报告执行失败', 'AGENT_EXECUTION_FAILED');
        }
        if (Array.isArray(event.permission_denials) && event.permission_denials.length) return fail('Claude Code 的工具权限被阻止，本轮未完成', 'AGENT_PERMISSION_REQUIRED');
        // Result is authoritative: deltas can include earlier tool-round prose.
        if (typeof event.result === 'string') {
          if (event.result.length > MAX_MESSAGE) return fail('Agent 回复超过大小限制');
          text = event.result; options.reply?.(text, true);
        }
        done();
      }
    }
  };
  const line = value => {
    if (!value.trim()) return;
    try { handle(JSON.parse(value)); } catch { fail('Agent JSON 事件格式损坏'); }
  };
  return {
    start() {
      if (started) return;
      started = true;
      activity('Agent 开始处理任务');
      if (acp) acp.start();
      else if (format === 'pi-rpc') send({ id: 1, type: 'prompt', message: options.prompt });
    },
    push(chunk) {
      for (const [index, part] of chunk.split('\n').entries()) {
        if (index > 0) { if (!discarding) line(buffer); buffer = ''; discarding = false; }
        if (discarding) continue;
        if (buffer.length + part.length > MAX_LINE) { buffer = ''; discarding = true; fail('Agent 单条事件超过大小限制'); }
        else buffer += part;
      }
    },
    steer(message, id, acknowledge) {
      if (format !== 'pi-rpc' || !promptAccepted || !piWaitForSettled || completed || failure || piSteers.has(id)) return false;
      piSteers.set(id, acknowledge);
      send({ id, type: 'steer', message });
      return true;
    },
    abort() {
      if (completed || failure) return;
      if (acp) acp.abort();
      else if (format === 'pi-rpc') send({ id: 2, type: 'abort' });
    },
    finish() {
      if (!discarding && buffer) line(buffer);
      buffer = '';
      acp?.dispose();
      return { stdout: text, protocolError: failure || (!completed ? 'Agent 事件流未完整结束' : undefined), ...(protocolErrorCode ? { protocolErrorCode } : {}), ...(sessionId ? { sessionId } : {}), ...(usageBaseline ? { usageBaseline } : {}) };
    }
  };
}
