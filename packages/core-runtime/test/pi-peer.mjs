import { createInterface } from 'node:readline';
import { existsSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const args = process.argv.slice(2);
const option = (k) => args[args.indexOf(k) + 1];
const id = option('--session-id'),
  dir = option('--session-dir');
const file = join(dir, '2026-12-21T00-00-00-000Z_' + id + '.jsonl');
const send = (x) => console.log(JSON.stringify(x));
const response = (v, data) => send({ type: 'response', id: v.id, command: v.type, success: true, data });
const mode = option('--tools');
for (const name of [
  '--offline',
  '--no-approve',
  '--no-mcp',
  '--no-extensions',
  '--no-context-files',
  '--no-skills',
])
  assert(args.includes(name));
assert.equal(option('--mode'), 'rpc');
assert.equal(option('--model'), 'loop/mock');
assert.equal(option('--agent-dir'), join(process.env.HOME, 'agent'));
assert(existsSync(option('--extension')));
assert(!args.some((a) => a.includes('yolo') || a.includes('dangerously') || a.includes('allow-all')));
let prompt;
function finish() {
  const review = prompt.startsWith('Goal Alignment Check') && prompt.includes('Roster15');
  if (review) {
    if (prompt.includes('独立审查副本')) {
      assert.match(process.cwd(), /[/\\]control-copy-[a-f0-9-]{36}$/);
      assert.equal(mode, 'read,grep,find,ls,write,edit');
      assert(!existsSync('.git'));
      assert.throws(() => writeFileSync('../outside-' + process.pid, 'no'), { code: /EPERM|EACCES|EROFS/ });
    } else assert.equal(mode, 'read,grep,find,ls');
    assert.equal(option('--thinking'), 'xhigh');
  }
  const text = review ? 'PASS' : option('--thinking') + ' ' + prompt;
  appendFileSync(file, JSON.stringify({ type: 'message', text }) + '\n');
  for (const delta of review ? [text] : ['a'.repeat(300), text])
    send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta } });
  send({ type: 'agent_end', messages: [] });
  send({ type: 'agent_settled', aborted: false });
}
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.type === 'get_state') {
    send({ type: 'extension_ui_request', method: 'notify', message: 'SpecPilot Ready', id: 'ready' });
    const resumed = existsSync(file);
    if (!resumed) writeFileSync(file, JSON.stringify({ type: 'session', id, cwd: process.cwd() }) + '\n');
    response(m, {
      sessionId: id,
      model: { provider: 'loop', id: 'mock' },
      messageCount: resumed ? 2 : 0,
      thinkingLevel: option('--thinking'),
    });
  } else if (m.type === 'prompt') {
    prompt = m.message;
    response(m, { disposition: 'started' });
    if (mode === 'read,grep,find,ls') {
      assert.throws(() => writeFileSync('forbidden', 'no'));
      if (prompt !== 'write') return finish();
    } else assert.equal(mode, 'read,grep,find,ls,write,edit');
    if (prompt === 'hang') {
      process.on('SIGTERM', () => {});
      setTimeout(() => writeFileSync('late', 'failed'), 2500);
      send({ type: 'tool_execution_start', toolName: 'read' });
      return;
    }
    send({
      type: 'extension_ui_request',
      method: 'confirm',
      id: 'permission',
      title: 'SpecPilot',
      message: JSON.stringify({ title: 'write', rawInput: { path: 'approved', content: 'ok' } }),
    });
  } else if (m.type === 'extension_ui_response' && m.confirmed) {
    writeFileSync('approved', 'ok');
    finish();
  }
});
