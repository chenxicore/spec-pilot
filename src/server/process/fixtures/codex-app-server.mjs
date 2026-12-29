// Isolated protocol fixture; never contacts a model service.
import fs from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('fixture 1.0'); process.exit(0); }
let behavior = {};
try { behavior = JSON.parse(fs.readFileSync('fixture-behavior.json', 'utf8')); } catch { /* default */ }
const dataPath = name => join(behavior.dataDirectory || '.', name);
const append = (path, value) => fs.appendFileSync(dataPath(path), JSON.stringify(value) + '\n');
const emit = value => console.log(JSON.stringify(value));
if (args[0] !== 'app-server') {
  const prompt = args.includes('-') || args.includes('-C') ? fs.readFileSync(0, 'utf8') : args.at(-1);
  append('inferences.ndjson', { transport: 'exec', prompt });
  emit({ type: 'item.completed', item: { type: 'agent_message', text: 'exec 兼容回复' } });
  emit({ type: 'turn.completed' });
  process.exit(0);
}
if (behavior.mode === 'legacy') { process.stderr.write("error: unrecognized subcommand 'app-server'\n"); process.exit(2); }
fs.writeFileSync(dataPath('provider-pid'), String(process.pid));
if (behavior.ignoreTerm) process.on('SIGTERM', () => {});
let threadId, turnId = randomUUID();
let threads = {}; try { threads = JSON.parse(fs.readFileSync(dataPath('native-threads.json'),'utf8')); } catch {}
const save = () => fs.writeFileSync(dataPath('native-threads.json'), JSON.stringify(threads));
process.stdin.setEncoding('utf8');
let buffer = '';
process.stdin.on('data', chunk => {
  buffer += chunk; let index;
  while ((index = buffer.indexOf('\n')) >= 0) {
    const message = JSON.parse(buffer.slice(0, index)); buffer = buffer.slice(index + 1);
    append('requests.ndjson', message);
    if (message.method === 'initialize') emit(behavior.mode === 'unsupported-method' ? { id: message.id, error: { code: -32601, message: 'not supported' } } : { id: message.id, result: { userAgent: 'fixture' } });
    if (message.method === 'thread/start' || message.method === 'thread/resume') {
      if (message.method === 'thread/resume' && behavior.mode === 'missing-thread') emit({ id: message.id, error: { code: -32600, message: 'thread not found' } });
      else { threadId = message.params.threadId || randomUUID(); emit({ id: message.id, result: { approvalsReviewer: 'user', sandbox: message.params.sandbox === 'workspace-write' ? { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true } : { type: 'readOnly' }, approvalPolicy: message.params.approvalPolicy, thread: { id: threadId, turns: threads[threadId] || [] } } }); }
    }
    if (message.method === 'turn/start') {
      append('inferences.ndjson', { transport: 'app-server', threadId, prompt: message.params.input[0].text });
      threads[threadId] = [{ id: turnId, status: 'inProgress' }]; save();
      if (behavior.mode === 'drop-turn') { process.exit(2); }
      if (behavior.mode === 'turn-error') { emit({ id: message.id, error: { code: -32601, message: 'turn unavailable' } }); continue; }
      emit({ id: message.id, result: { turn: { id: turnId, status: 'inProgress' } } });
      emit({ method: 'turn/started', params: { threadId, turn: { id: turnId } } });
      if (behavior.interaction) {
        const method = behavior.interaction === 'question' ? 'item/tool/requestUserInput' : behavior.interaction === 'file' ? 'item/fileChange/requestApproval' : 'item/commandExecution/requestApproval';
        const params = { threadId, turnId, itemId: 'interaction_item', ...(behavior.interaction === 'question'
          ? { isBlocking: true, questions: [{ id: 'choice', isSecret: false, header: '选择', question: '请选择输出格式', options: [{ label: '简短', description: '只保留结果' }, { label: '详细', description: '包含说明' }], isOther: true }] }
          : { command: 'printf approved', cwd: process.cwd(), reason: '请审阅这次操作', startedAtMs: Date.now() }), ...behavior.interactionParams };
        if (behavior.interaction === 'file') emit({ method: 'item/started', params: { threadId, turnId, item: { id: 'interaction_item', type: 'fileChange', changes: [{ path: join(process.cwd(), 'controlled.txt'), kind: { type: 'add' }, diff: '+approved' }] } } });
        emit({ id: 80, method, params });
        if (behavior.duplicateRequest) emit({ id: 80, method, params });
        continue;
      }
      emit({ method: 'item/reasoning/textDelta', params: { threadId, turnId, delta: 'PRIVATE_REASONING' } });
      emit({ method: 'item/commandExecution/outputDelta', params: { threadId, turnId, delta: 'PRIVATE_OUTPUT' } });
      emit({ method: 'item/started', params: { threadId, turnId, item: { type: 'mcpToolCall', id: 'tool_1', server: 'docs', tool: 'inspect', arguments: 'PRIVATE_ARGS' } } });
      if (behavior.mode === 'permission') { emit({ id: 80, method: 'item/permissions/requestApproval', params: {} }); continue; }
      if (behavior.workspaceDocument) fs.writeFileSync('GUIDE.md', behavior.workspaceDocument);
      if (behavior.mode === 'hang') continue;
      for (let i = 1; i <= behavior.pulses; i++) {
        const event = i <= 4
          ? { method: 'item/reasoning/textDelta', params: { threadId, turnId, delta: 'PRIVATE_REASONING' } }
          : { method: 'item/started', params: { threadId, turnId, item: { id: 'pulse_' + i, type: 'webSearch' } } };
        setTimeout(() => emit(event), i * 200);
      }
      if (behavior.pulses && JSON.stringify(message.params.input).includes('STALL_AFTER_PULSES')) continue;
      if (behavior.commentary) {
        const item = { id: 'commentary_1', type: 'agentMessage', phase: 'commentary', text: behavior.commentary };
        emit({ method: 'item/started', params: { threadId, turnId, item } });
        const size = behavior.chunkSize || behavior.commentary.length;
        for (let offset = 0; offset < behavior.commentary.length; offset += size) emit({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: item.id, delta: behavior.commentary.slice(offset, offset + size) } });
        emit({ method: 'item/completed', params: { threadId, turnId, item } });
      }
      const text = behavior.text || '公开回复 中文🙂';
      const phase = behavior.commentary ? 'final_answer' : undefined;
      emit({ method: 'item/started', params: { threadId, turnId, item: { id: 'message_1', type: 'agentMessage', phase } } });
      const chunkSize = behavior.chunkSize || text.length;
      for (let offset = 0; offset < text.length; offset += chunkSize) emit({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: 'message_1', delta: text.slice(offset, offset + chunkSize) } });
      setTimeout(() => {
        emit({ method: 'item/completed', params: { threadId, turnId, item: { id: 'message_1', type: 'agentMessage', text, phase } } });
        threads[threadId] = [{ id: turnId, status: behavior.mode === 'failed' ? 'failed' : 'completed' }]; save();
        emit({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: behavior.mode === 'failed' ? 'failed' : 'completed' } } });
      }, behavior.delay || 150);
    }
    if (message.id === 80 && !message.method && behavior.interaction) {
      const accepted = message.result?.decision === 'accept';
      if (accepted) fs.writeFileSync('controlled.txt', 'approved');
      const text = behavior.interaction === 'question' ? 'QUESTION_' + JSON.stringify(message.result?.answers) : 'DECISION_' + message.result?.decision;
      emit({ method: 'item/completed', params: { threadId, turnId, item: { id: 'message_1', type: 'agentMessage', text } } });
      threads[threadId] = [{ id: turnId, status: 'completed' }]; save();
      emit({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } });
    }
    if (message.method === 'turn/steer') {
      if (message.params.expectedTurnId === turnId && message.params.threadId === threadId) {
        emit({ id: message.id, result: { turnId } });
        if (behavior.steerRead) emit({ method: 'item/started', params: { threadId, turnId, item: { id: message.params.clientUserMessageId, type: 'userMessage', clientId: message.params.clientUserMessageId } } });
      }
      else emit({ id: message.id, error: { code: -32602, message: 'turn mismatch' } });
    }
    if (message.method === 'turn/interrupt') fs.writeFileSync(dataPath('interrupted'), JSON.stringify(message.params));
  }
});
process.stdin.on('end', () => { if (!behavior.ignoreTerm) process.exit(0); });
