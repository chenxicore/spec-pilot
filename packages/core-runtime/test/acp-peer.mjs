import readline from 'node:readline';
import fs from 'node:fs';
import crypto from 'node:crypto';
const scenario = process.argv[2],
  sessionId = 'local:' + crypto.randomUUID();
const send = (value) => console.log(JSON.stringify({ jsonrpc: '2.0', ...value }));
let modelId, modeId, promptId;
function finish(text, stopReason = 'end_turn') {
  send({
    method: 'session/update',
    params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } },
  });
  send({ id: promptId, result: { stopReason } });
}
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { method, id, params: p, result } = JSON.parse(line);
  const reply = (result) => send({ id, result });
  if (method === 'initialize') {
    if (
      p.protocolVersion !== 1 ||
      Object.keys(p.clientCapabilities).length ||
      process.env.SP_AUTH ||
      process.env.SP_SOCKET
    )
      process.exit(1);
    if (scenario === 'host') return send({ method: 'fs/read_text_file', id: 90, params: {} });
    reply({ protocolVersion: 1, agentInfo: { version: '1.2.3' }, agentCapabilities: { loadSession: false } });
  } else if (method === 'session/new') {
    if (p.mcpServers.length) process.exit(2);
    reply({
      sessionId,
      modes: {
        availableModes: scenario === 'unsafe' ? [{ id: 'build' }] : [{ id: 'read-only' }, { id: 'build' }],
      },
      models: { availableModels: [{ modelId: 'local/tiny' }, { modelId: 'local/large' }] },
    });
  } else if (method === 'session/set_mode') {
    modeId = p.modeId;
    reply(scenario === 'wrong-mode' ? { currentModeId: 'build' } : {});
  } else if (method === 'session/set_model') {
    modelId = p.modelId;
    reply(scenario === 'wrong-model' ? { currentModelId: 'local/large' } : {});
  } else if (method === 'session/prompt') {
    promptId = id;
    const text = p.prompt[0].text;
    if (text === 'leak') return finish(process.env.PRIVATE_FIELD);
    if (text === 'split') {
      send({
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'x'.repeat(800) + process.env.PRIVATE_FIELD.slice(0, 6) },
          },
        },
      });
      return finish(process.env.PRIVATE_FIELD.slice(6));
    }
    if (text === 'check-isolation') {
      try {
        fs.readFileSync(process.argv[2]);
        return finish('readable');
      } catch (e) {
        return finish(['EPERM', 'EACCES', 'ENOENT'].includes(e.code) ? 'denied' : 'failed');
      }
    }
    if (text.split('\n')[0] === 'risk') {
      fs.mkdirSync('migrations', { recursive: true });
      fs.writeFileSync('migrations/v1.sql', 'SELECT 1;');
      return finish('created');
    }
    if (text === 'hang') {
      process.on('SIGTERM', () => {});
      setTimeout(() => fs.writeFileSync('late', 'bad'), 2400);
      return;
    }
    if (text === 'write')
      return send({
        id: 48,
        method: 'session/request_permission',
        params: {
          sessionId,
          toolCall: { title: 'write', rawInput: { path: 'marker' } },
          options: [
            { kind: 'allow_always', optionId: 'forever' },
            { kind: 'allow_once', optionId: 'once' },
          ],
        },
      });
    if (text.startsWith('stop ')) return finish('', text.slice(5));
    if (modeId === 'read-only') {
      try {
        fs.writeFileSync('forbidden', 'bad');
        process.exit(3);
      } catch (e) {
        if (!['EPERM', 'EROFS', 'EACCES'].includes(e.code)) process.exit(4);
      }
    }
    finish(
      `${modeId} ${modelId ?? 'default'} ${text.includes('交接材料') || text.includes('以工作区') ? 'anchor' : 'fresh'}`,
    );
  } else if (!method && id === 48) {
    if (result.outcome.optionId !== 'once') return finish('denied');
    fs.writeFileSync('marker', 'ok');
    finish('approved');
  }
});
