// Adapter for the public codex exec --json protocol. Never persist tool arguments,
// command output, reasoning, or message payloads as progress logs.
const MAX_LINE = 4 * 1024 * 1024;
const MAX_MESSAGE = 2 * 1024 * 1024;
const compact = value => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 160) : '';

export function createCodexEventStream(onActivity = () => {}, options = {}) {
  let buffer = '';
  let discarding = false;
  let completed = false;
  let finalMessage = '';
  let sessionId;
  let failure;
  let protocolErrorCode;
  const fail = (message, code) => {
    if (failure) return;
    failure = message;
    protocolErrorCode = code;
  };
  const line = text => {
    if (!text.trim()) return;
    let event;
    try { event = JSON.parse(text); } catch { fail('Codex 事件格式损坏'); return; }
    if (!event || typeof event.type !== 'string') { fail('Codex 事件缺少类型'); return; }
    if (event.type === 'thread.started' && typeof (event.thread_id || event.thread?.id) === 'string') {
      sessionId = event.thread_id || event.thread.id;
    } else if (event.type === 'turn.failed' || event.type === 'error') {
      // Classify terminal metadata only. Raw messages may contain endpoints,
      // credentials or echoed prompts and must never enter progress records.
      const diagnostic = typeof event.error?.message === 'string' ? event.error.message : typeof event.message === 'string' ? event.message : '';
      if (event.type === 'error' && /^reconnecting(?:\.{3}|…)\s*\d+\s*\/\s*\d+\s*$/i.test(diagnostic.trim())) {
        onActivity('Codex 正在重新连接');
        return; // Advisory only: finish() still requires the terminal turn.completed.
      }
      const rateLimited = /\b429\s+Too Many Requests\b|\b(?:HTTP|status(?:\s+code)?)\s*[:=]?\s*429\b|\brate[_ -]limit(?:[_ -]exceeded|ed)?\b|\binsufficient_quota\b/i.test(diagnostic);
      fail(rateLimited ? 'Codex 请求受限（429／额度），请稍后重试或检查账号额度' : 'Codex 报告执行失败', rateLimited ? 'AGENT_RATE_LIMITED' : undefined);
      onActivity(rateLimited ? '请求受限 · 请稍后重试或检查账号额度' : '执行失败 · 请检查 Provider 诊断');
    } else if (event.type === 'turn.completed') {
      completed = true;
      onActivity('Agent 执行已结束 · 等待独立验收');
    } else if (event.type === 'turn.started') {
      onActivity('Agent 开始处理任务');
    } else if (event.type === 'item.started' || event.type === 'item.completed') {
      const item = event.item;
      if (!item || typeof item.type !== 'string') { fail('Codex 活动缺少类型'); return; }
      const done = event.type === 'item.completed';
      const status = item.status === 'failed' ? '失败' : done ? '已完成' : '进行中';
      if (item.type === 'agent_message' && done) {
        if (typeof item.text !== 'string' || item.text.length > MAX_MESSAGE) fail('Codex 最终回复缺失或超过大小限制');
        else { finalMessage = item.text; options.reply?.(item.text, true); }
      } else if (item.type === 'command_execution') {
        options.tool?.('执行命令', item.status === 'failed' || (done && Number.isInteger(item.exit_code) && item.exit_code !== 0) ? 'failed' : done ? 'done' : 'running');
        onActivity(`执行命令 · ${status}${Number.isInteger(item.exit_code) ? `（退出码 ${item.exit_code}）` : ''}`);
      } else if (item.type === 'file_change') {
        options.tool?.('文件修改', done ? (item.status === 'failed' ? 'failed' : 'done') : 'running');
        const paths = Array.isArray(item.changes) ? item.changes.slice(0, 3).map(change => compact(change?.path)).filter(Boolean) : [];
        onActivity(`文件修改 · ${status}${paths.length ? ` · ${paths.join('、')}` : ''}`);
      } else if (item.type === 'mcp_tool_call') {
        options.tool?.(`${compact(item.server)}/${compact(item.tool)}`, done ? (item.status === 'failed' ? 'failed' : 'done') : 'running');
        onActivity(`调用工具 · ${status} · ${compact(item.server)}/${compact(item.tool)}`);
      } else if (item.type === 'web_search') {
        options.tool?.('搜索资料', done ? 'done' : 'running');
        onActivity(`搜索资料 · ${status}`);
      }
    }
    // Unknown event types are forward compatible, but never count as completion.
  };
  return {
    push(chunk) {
      for (const [index, part] of chunk.split('\n').entries()) {
        if (index > 0) { if (!discarding) line(buffer); buffer = ''; discarding = false; }
        if (discarding) continue;
        if (buffer.length + part.length > MAX_LINE) { buffer = ''; discarding = true; fail('Codex 单条事件超过大小限制'); }
        else buffer += part;
      }
    },
    finish() {
      if (!discarding && buffer) line(buffer);
      buffer = '';
      return { stdout: finalMessage, sessionId, protocolError: failure || (!completed ? 'Codex 事件流未完整结束' : undefined), ...(protocolErrorCode ? { protocolErrorCode } : {}) };
    }
  };
}
