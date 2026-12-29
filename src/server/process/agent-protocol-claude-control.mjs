import { normalizedUsage, tokenCount } from './provider-token-usage.mjs';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { interactionSafe, normalizeQuestions, validQuestionAnswers } from './workspace-interaction.mjs';
const validId = value => typeof value === 'string' && /^[\w-]{1,160}$/.test(value);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const sensitive = /(?:^|[\\/])(?:\.env(?:\.[^/\\]*)?|\.ssh|\.aws|\.gnupg|\.claude|\.codex|\.config|\.git|credentials?(?:\.[^/\\]*)?|auth(?:\.[^/\\]*)?|tokens?(?:\.[^/\\]*)?|secrets?(?:\.[^/\\]*)?|id_rsa|id_ed25519)(?:[\\/]|$)|\.(?:pem|key|p12|pfx)$/i;
const within = (root, path) => { const rel = relative(root, path); return rel === '' || !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep); };
function canonical(path) {
  try { return realpathSync(path); } catch {
    const parent = dirname(path); if (parent === path) throw new Error('Invalid tool path');
    return resolve(canonical(parent), relative(parent, path));
  }
}
/** Tool inputs never grant new roots or change the CLI permission mode. */
export function claudeToolAllowed(name, input, cwd, readRoots = []) {
  if (!object(input) || !interactionSafe(input, [], 2 * 1024 * 1024)) return false;
  if (!['Bash', 'Read', 'Write', 'Edit', 'MultiEdit', 'Glob', 'Grep', 'LS', 'NotebookRead', 'NotebookEdit', 'TodoWrite', 'AskUserQuestion'].includes(name)) return false;
  const inspect = value => !value || typeof value !== 'object' || Object.entries(value).every(([key, entry]) =>
    !/^(?:updatedPermissions|permission_?mode|sandbox_?permissions|additional_?permissions|dangerouslyDisableSandbox|allow_unsandboxed|settings)$/i.test(key) && inspect(entry));
  if (!inspect(input)) return false;
  const root = canonical(cwd), writes = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(name);
  const roots = writes ? [root] : [root, ...readRoots.map(canonical)];
  const paths = ['file_path', 'path', 'notebook_path'].filter(key => input[key] !== undefined).map(key => input[key]);
  if (name === 'Glob' && (typeof input.pattern !== 'string' || sensitive.test(input.pattern) || !roots.some(root => within(root, canonical(resolve(cwd, input.pattern)))))) return false;
  if (writes && !paths.length || paths.some(path => typeof path !== 'string' || !path || sensitive.test(path) || !roots.some(root => within(root, canonical(resolve(cwd, path)))))) return false;
  if (name === 'Grep' && input.glob !== undefined && (typeof input.glob !== 'string' || sensitive.test(input.glob) || isAbsolute(input.glob) || input.glob.includes('../'))) return false;
  if (name === 'Bash') {
    if (typeof input.command !== 'string' || !input.command.trim() || input.command.length > 3000 || /\$\{|\$HOME\b|~[\\/]|\.\.[\\/]|(?:^|\s)(?:sudo|su)(?:\s|$)/u.test(input.command) || sensitive.test(input.command)) return false;
    const absolute = input.command.match(/\/(?:[^\s'"`<>|;&()]+)/g) || [];
    const tokens = input.command.split(/[\s'"`<>|;&()]+/);
    if (tokens.some(token => sensitive.test(token)) || /\bcd\s+(?:\.\.(?:[\s;]|$)|~|\/)/u.test(input.command)) return false;
    if (absolute.some(path => !/^\/(?:usr\/bin|bin)\/[\w.-]+$/.test(path) && !within(root, canonical(path)))) return false;
  }
  return true;
}
export function createClaudeControlProtocol(options = {}) {
  let buffer = '', failure, errorCode, initialized = false, completed = false, stopped = false, started = false, text = '', partial = false, sessionId = options.sessionId;
  const seen = new Map(), waiting = new Set(), offered = new Set();
  let heldResult, settleTimer;
  const finishResult = event => {
    for (const deny of [...waiting]) deny();
    text = event.result; completed = true; clearTimeout(settleTimer); options.reply?.(text, true); options.complete?.();
  };
  const send = value => options.send?.(value);
  const fail = (message, code = 'AGENT_PROTOCOL_INVALID') => { if (failure || completed) return; failure = message; errorCode = code; clearTimeout(timer); options.failed?.(); };
  const initId = 'specpilot-initialize';
  let timer;
  const response = (requestId, result) => send({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response: result } });
  const handle = event => {
    if (failure || completed || !object(event)) return;
    if (event.type === 'control_response') {
      if (event.response?.request_id !== initId || initialized) return fail('Claude 控制握手归属不匹配');
      if (event.response.subtype !== 'success' || !['manual', 'default'].includes(event.response.response?.current_permission_mode)) return fail('Claude 未确认手动工具审批模式', 'CLAUDE_CONTROL_UNSUPPORTED');
      initialized = true; clearTimeout(timer);
      let user; try { user = JSON.parse(options.stdin); } catch { return fail('Claude 用户输入格式无效'); }
      if (user?.type !== 'user') return fail('Claude 用户输入缺少 user 消息');
      send(user); return;
    }
    if (event.session_id !== undefined && sessionId && event.session_id !== sessionId) return fail('Claude 会话归属不匹配');
    if (event.parent_tool_use_id) return;
    const lifecycle = event.type === 'command_lifecycle' && typeof event.command_uuid === 'string' ? event : undefined;
    const echoed = lifecycle ? lifecycle.state === 'started' ? [lifecycle.command_uuid] : []
      : Array.isArray(event.user_message_uuids) ? event.user_message_uuids : typeof event.user_message_uuid === 'string' ? [event.user_message_uuid] : [];
    for (const id of echoed) if (offered.delete(id)) {
      clearTimeout(settleTimer); heldResult = undefined;
      if (event.type !== 'result') { text = ''; partial = false; }
      options.steerRead?.(id);
    }
    if (lifecycle && ['cancelled', 'discarded', 'refused'].includes(lifecycle.state)) {
      offered.delete(lifecycle.command_uuid);
      if (!offered.size && heldResult) finishResult(heldResult);
      return;
    }
    if (event.type === 'control_request') {
      const id = event.request_id;
      if (!validId(id)) return fail('Claude 控制请求 ID 无效');
      const raw = JSON.stringify(event);
      if (seen.has(id)) { if (seen.get(id) !== raw) fail('Claude 重复控制请求内容不一致'); return; }
      if (seen.size >= 128) return fail('Claude 控制请求数量超过上限');
      seen.set(id, raw);
      let answered = false;
      const reply = value => { if (answered) return; answered = true; waiting.delete(deny); response(id, value); };
      const deny = () => reply({ behavior: 'deny', message: '本次工具请求已拒绝或跳过' });
      deny.requestId = id;
      const request = event.request;
      if (!initialized || stopped || options.mode !== 'workspace-write' || !object(request) || request.subtype !== 'can_use_tool' || !validId(request.tool_use_id) || !interactionSafe(request.input, options.secrets, 2 * 1024 * 1024)) { deny(); return; }
      if (event.session_id !== undefined && event.session_id !== sessionId) { deny(); return fail('Claude 控制请求会话归属不匹配'); }
      const { tool_name: name, input } = request;
      let allowed = false; try { allowed = claudeToolAllowed(name, input, options.cwd, options.readRoots); } catch { /* stale or invalid path denies */ }
      if (!allowed || request.agent_id || request.blocked_path && ![options.cwd, ...(options.readRoots || [])].some(root => within(canonical(root), canonical(request.blocked_path)))) { deny(); return; }
      waiting.add(deny);
      if (name === 'AskUserQuestion') {
        if (!Array.isArray(input.questions) || !input.questions.length || input.questions.length > 8) { deny(); return; }
        const questions = normalizeQuestions(input.questions.map((q, i) => ({ id: 'q' + i, header: q?.header, question: q?.question, options: q?.options, multiSelect: q?.multiSelect, isOther: true })));
        if (!questions || new Set(input.questions.map(q => q.question)).size !== input.questions.length || input.questions.some(q => q.multiSelect !== undefined && typeof q.multiSelect !== 'boolean') || !options.requestQuestion?.(questions, answers => {
          if (stopped || !validQuestionAnswers(questions, answers)) { deny(); return; }
          const updated = Object.fromEntries(input.questions.map((q, i) => [q.question, answers['q' + i].answers.join(', ')]));
          reply({ behavior: 'allow', updatedInput: { ...input, answers: updated } });
        })) deny();
      } else {
        const raw = JSON.stringify(input);
        const rawInput = raw.length <= 3200 ? input : {
          file_path: input.file_path || input.path || input.notebook_path,
          notice: '输入较长，仅展示头尾预览；单次批准将执行已校验的完整原始输入',
          totalChars: raw.length, sha256: createHash('sha256').update(raw).digest('hex'),
          head: raw.slice(0, 800).replace(/[\uD800-\uDBFF]$/, ''), tail: raw.slice(-800).replace(/^[\uDC00-\uDFFF]/, '')
        };
        if (!options.requestApproval?.({ title: 'Claude 请求调用 ' + name, kind: name, rawInput }, accepted => {
          if (accepted === true && !stopped && !failure) reply({ behavior: 'allow', updatedInput: input }); else deny();
        })) deny();
      }
      return;
    }
    if (event.type === 'control_cancel_request') {
      // The provider withdraws its own request; no stale human response can grant it.
      if (!validId(event.request_id)) return fail('Claude 取消请求格式无效');
      const cancel = [...waiting].find(fn => fn.requestId === event.request_id); if (cancel) { options.cancelInteraction?.(); cancel(); } return;
    }
    if (!initialized || stopped || event.parent_tool_use_id) return;
    if (event.session_id !== undefined) {
      if (!validId(event.session_id) || sessionId && event.session_id !== sessionId) return fail('Claude 会话归属不匹配');
      sessionId ||= event.session_id;
    }
    if (event.type === 'stream_event') {
      const update = event.event;
      if (update?.type === 'message_start') partial = false;
      if (update?.type === 'content_block_delta' && (update.delta?.thinking || update.delta?.partial_json)) options.pulse?.();
      if (update?.type === 'content_block_delta' && update.delta?.type === 'text_delta') { partial = true; text += update.delta.text; options.reply?.(text, true); }
      if (update?.type === 'content_block_start' && update.content_block?.type === 'tool_use') options.tool?.(update.content_block.name, 'running');
    } else if (event.type === 'assistant' && !partial) {
      for (const block of event.message?.content || []) {
        if (block.type === 'text') { text += block.text; options.reply?.(text, true); }
        if (block.type === 'tool_use') options.tool?.(block.name, 'running');
      }
    } else if (event.type === 'result') {
      if (event.usage && ['input_tokens','output_tokens'].every(key => tokenCount(event.usage[key])) && ['cache_read_input_tokens','cache_creation_input_tokens'].every(key => event.usage[key] === undefined || tokenCount(event.usage[key]))) { const u = event.usage, usage = normalizedUsage(u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), u.output_tokens, { cachedInputTokens: u.cache_read_input_tokens, cacheWriteInputTokens: u.cache_creation_input_tokens }); if (usage) options.usage?.(usage); }
      if (event.is_error || event.subtype !== 'success') return fail('Claude 本轮未正常完成', 'AGENT_EXECUTION_FAILED');
      if (typeof event.result !== 'string' || event.result.length > 2 * 1024 * 1024 || !sessionId) return fail('Claude 结果缺失或超过大小限制');
      if (offered.size) {
        heldResult = event; clearTimeout(settleTimer);
        settleTimer = setTimeout(() => { if (heldResult && !failure && !stopped) finishResult(heldResult); }, 300);
      } else finishResult(event);
    }
    if (text.length > 2 * 1024 * 1024) fail('Claude 回复超过大小限制');
  };
  return {
    start() { if (started) return; started = true; timer = setTimeout(() => fail('Claude stdio 控制握手超时', 'CLAUDE_CONTROL_UNSUPPORTED'), 12000); send({ type: 'control_request', request_id: initId, request: { subtype: 'initialize', hooks: {} } }); },
    push(chunk) { buffer += chunk; let n; while ((n = buffer.indexOf('\n')) >= 0 && !failure && !completed) { const line = buffer.slice(0, n); buffer = buffer.slice(n + 1); if (line.length > 4 * 1024 * 1024) return fail('Claude 控制事件过大'); if (!line.trim()) continue; try { handle(JSON.parse(line)); } catch { fail('Claude 控制事件格式损坏'); } } if (buffer.length > 4 * 1024 * 1024) fail('Claude 控制事件过大'); },
    steer(message, id, callback) {
      if (!initialized || completed || stopped || failure || options.mode !== 'workspace-write' || !validId(id) || offered.size >= 64) return false;
      offered.add(id);
      send({ type: 'user', uuid: id, session_id: sessionId, parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'text', text: message }] } });
      callback(true); return true;
    },
    abort() { for (const deny of [...waiting]) deny(); stopped = true; clearTimeout(timer); clearTimeout(settleTimer); if (!completed) send({ type: 'control_request', request_id: 'specpilot-interrupt', request: { subtype: 'interrupt' } }); },
    dispose() { clearTimeout(timer); clearTimeout(settleTimer); },
    finish() { clearTimeout(timer); return { stdout: text, ...(completed && !stopped && !failure && sessionId ? { sessionId } : {}), pendingUserMessages: offered.size > 0, protocolError: failure || (!completed ? 'Claude 控制会话未完整结束' : undefined), ...((errorCode || !initialized) ? { protocolErrorCode: errorCode || 'CLAUDE_CONTROL_UNSUPPORTED' } : {}) }; }
  };
}
