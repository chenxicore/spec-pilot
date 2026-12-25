// Offline ACP peer: only a single-use rejection lets this judge finish the answer.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';

const sessionId = randomUUID();
const send = (packet) => console.log(JSON.stringify({ jsonrpc: '2.0', ...packet }));
const allow = { kind: 'allow_once', optionId: 'yes' };
const deny = { kind: 'reject_once', optionId: 'no' };
let promptId, mode, server, pending = new Map();
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  if (method === 'initialize') send({ id, result: { protocolVersion: 1 } });
  else if (method === 'session/new') {
    server = params.mcpServers?.[0]?.name;
    send({ id, result: { sessionId, modes: { availableModes: [{ id: 'plan' }, { id: 'default' }] } } });
  } else if (method === 'session/set_mode') {
    mode = params.modeId;
    send({ id, result: {} });
  } else if (method === 'session/prompt') {
    promptId = id;
    const ask = (id, options, expected, session = sessionId) => {
      pending.set(id, expected);
      send({ id, method: 'session/request_permission', params: {
        sessionId: session, options, toolCall: { title: 'Command', rawInput: { command: 'ls' } },
      } });
    };
    const cancelled = { outcome: 'cancelled' };
    if (mode === 'default') {
      if (params.prompt[0].text.startsWith('managed MCP')) {
        assert.match(server, /^sp_/);
        ask('local', [allow, deny], { outcome: 'selected', optionId: 'yes' });
      } else ask('write', [allow, deny], cancelled);
      continue;
    }
    assert.equal(mode, 'plan');
    assert.match(params.prompt[0].text, /RACE_COMPARISON: Read only\. Synthesize primarily from the candidate answers below/);
    assert.match(params.prompt[0].text, /inspect the relevant project files read-only to verify facts\./);
    ask(0, [allow, deny], { outcome: 'selected', optionId: 'no' });
    ask('0', [allow, { ...deny, optionId: 'reject-this' }], { outcome: 'selected', optionId: 'reject-this' });
    ask('missing', [allow, { kind: 'reject_always', optionId: 'never' }], cancelled);
    ask('duplicate', [allow, { ...deny, optionId: 'yes' }], cancelled);
    ask('invalid', [allow, { ...deny, optionId: 'x'.repeat(129) }], cancelled);
    ask('foreign', [allow, deny], cancelled, randomUUID());
  } else if (pending.has(id)) {
    assert.deepEqual(result.outcome, pending.get(id));
    pending.delete(id);
    if (id === 'local') {
      pending.set('external', { outcome: 'cancelled' });
      send({ id: 'external', method: 'session/request_permission', params: {
        sessionId, options: [allow, deny],
        toolCall: { title: server + '/lookup_local', kind: 'execute', rawInput: { command: 'ls' } },
      } });
    }
    if (pending.size) continue;
    const fact = mode === 'plan' ? readFileSync('cache-policy.txt', 'utf8') : '';
    send({ method: 'session/update', params: { sessionId, update: {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '综合最优结论：拒绝命令后继续综合。' + fact },
    } } });
    send({ id: promptId, result: { stopReason: 'end_turn' } });
  }
}
