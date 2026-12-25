import { providerCredentialPattern } from "./credential-markers.mjs";
// Bounded public request/reply records, separate from progress logs and state snapshots.
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const TEXT_LIMIT = 64 * 1024;
const FILE_LIMIT = 8 * 1024 * 1024;
const ID = /^[a-f0-9-]{36}$/;
export function redactAgentCallText(value, secrets = []) {
  let text = String(value ?? '');
  for (const secret of [...new Set(secrets.filter(s => typeof s === 'string' && s.length >= 4))].sort((a,b) => b.length-a.length)) text = text.split(secret).join('[已脱敏]');
  // Interrupted responses may end halfway through a configured credential.
  for (const secret of secrets) {
    let start = text.indexOf(secret.slice(0,4), Math.max(0, text.length-secret.length+1));
    while (start >= 0) {
      if (secret.startsWith(text.slice(start))) { text = text.slice(0,start) + '[已脱敏]'; break; }
      start = text.indexOf(secret.slice(0,4), start+1);
    }
  }
  return text
    .replace(providerCredentialPattern, '[已脱敏]')
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g, '[私钥已脱敏]')
    .replace(/\b(Bearer|Basic)\s+[^\s"',;]+/gi, '$1 [已脱敏]')
    .replace(/((?:["']?)(?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|client[-_ ]?secret|password|passwd|token|secret|cookie|set-cookie)["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/gi, '$1[已脱敏]')
    .replace(/([?&](?:key|api[-_]?key|token|signature|sig)=)[^&\s"']+/gi, '$1[已脱敏]')
    .replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[已脱敏]@')
    .replace(/\b(?:eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}|(?:sk|rk|pk)-[\w-]{12,})\b/g, '[已脱敏]')
    .replace(/data:image\/[^;\s]+;base64,[A-Za-z0-9+/=]+/g, '[图片数据已省略]');
}
function recordPath(root, id, create = false) {
  if (!ID.test(id)) throw new Error('Invalid call record identity');
  if (create) mkdirSync(root, { recursive: true, mode: 0o700 });
  const canonical = realpathSync(root), directory = join(canonical, 'calls');
  if (create) mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (realpathSync(directory) !== directory) throw new Error('Invalid call record directory');
  return join(directory, id + '.json');
}
export function readAgentCallRecord(root, id) {
  try {
    const path = recordPath(root, id);
    if (lstatSync(path).isSymbolicLink() || statSync(path).size > FILE_LIMIT) return undefined;
    const value = JSON.parse(readFileSync(path, 'utf8'));
    if (value.id !== id || typeof value.projectId !== 'string' || typeof value.taskId !== 'string' || !Array.isArray(value.calls) || value.calls.length > 8) return undefined;
    if (!value.calls.every(call => call && typeof call.id === 'string' && typeof call.request === 'string' && call.request.length <= TEXT_LIMIT && typeof call.reply === 'string' && call.reply.length <= TEXT_LIMIT && ['running','succeeded','failed','cancelled','timed-out','interrupted'].includes(call.status) && Array.isArray(call.tools) && call.tools.length <= 32 && call.tools.every(tool => typeof tool.name === 'string' && typeof tool.status === 'string'))) return undefined;
    return value;
  } catch { return undefined; }
}
export function createAgentCallRecorder(options) {
  const { root, id } = options;
  const secrets = Array.isArray(options.secrets) ? options.secrets.filter(s => typeof s === 'string' && s.length >= 4) : [];
  let record = readAgentCallRecord(root, id) || { id, projectId: options.projectId, taskId: options.taskId, calls: [], omittedCalls: 0 };
  let rawReply = '', timer, closed = false;
  const clean = text => redactAgentCallText(text, secrets);
  const current = () => record.calls.at(-1);
  const persist = () => {
    clearTimeout(timer); timer = undefined;
    record.updatedAt = new Date().toISOString();
    let temporary;
    try { const path = recordPath(root, id, true); temporary = path + '.' + randomUUID() + '.tmp'; writeFileSync(temporary, JSON.stringify(record), { mode: 0o600 }); renameSync(temporary, path); }
    catch { closed = true; /* Recording failures must not interrupt workspace execution. */ }
    finally { if (temporary) rmSync(temporary, { force: true }); }
  };
  const flushReply = final => {
    const call = current(); if (!call) return;
    // Keep a lookahead window so split credentials are redacted before publication.
    const lookahead = Math.max(256, ...secrets.map(s => s.length * 2));
    call.reply = clean(final ? rawReply : rawReply.slice(0, Math.max(0, rawReply.length-lookahead))).slice(0,TEXT_LIMIT);
    persist();
  };
  return {
    begin(request, format = 'text') {
      closed = false; rawReply = '';
      const safe = clean(request);
      record.calls.push({ id: randomUUID(), providerId: options.providerId, providerName: options.providerName ? clean(options.providerName) : undefined, model: options.model ? clean(options.model) : undefined, startedAt: new Date().toISOString(), status: 'running', format, request: safe.slice(0,TEXT_LIMIT), requestTruncated: safe.length > TEXT_LIMIT, reply: '', replyTruncated: false, tools: [] });
      if (record.calls.length > 8) { record.calls.shift(); record.omittedCalls++; }
      persist();
    },
    reply(text, replace = false) {
      if (closed || !current() || typeof text !== 'string') return;
      const next = replace ? text : rawReply + text;
      rawReply = next.slice(0,TEXT_LIMIT + Math.max(256, ...secrets.map(s => s.length * 2)));
      current().replyTruncated ||= next.length > TEXT_LIMIT;
      if (!timer) { timer = setTimeout(() => flushReply(false), 250); timer.unref(); }
    },
    tool(name, status = 'running') {
      if (!current()) return;
      status = ['DONE','done','completed'].includes(status) ? 'done' : ['ERROR','error','failed'].includes(status) ? 'failed' : 'running';
      const tools = current().tools;
      const safeName = clean(String(name || '工具调用')).slice(0,120);
      const previous = tools.at(-1);
      if (previous?.name === safeName && previous.status === 'running') { previous.status = status; previous.updatedAt = new Date().toISOString(); }
      else { tools.push({ name: safeName, status, updatedAt: new Date().toISOString() }); if (tools.length > 32) tools.shift(); }
      if (closed) persist();
      else if (!timer) { timer = setTimeout(() => flushReply(false), 250); timer.unref(); }
    },
    finish(status, detail = '', preserveReply = false) {
      if (closed) return;
      clearTimeout(timer); timer = undefined;
      if (preserveReply) record = readAgentCallRecord(root,id) || record;
      const call = current(); if (!call || call.status !== 'running') { closed = true; return; }
      if (!preserveReply) call.reply = clean(rawReply).slice(0,TEXT_LIMIT);
      call.status = status; call.detail = clean(detail).slice(0,500); call.finishedAt = new Date().toISOString();
      closed = true; persist();
    }
  };
}
