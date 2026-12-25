import { createAgentProtocol } from '../../../src/server/process/agent-protocol.mjs';
import { interactionSafe } from '../../../src/server/process/workspace-interaction.mjs';
type Options = NonNullable<Parameters<typeof createAgentProtocol>[1]>;

// Desktop adds an identity handshake and the host permission exchange to the
// shared Pi stream/steer/abort decoder. Never forward raw frames as UI events.
export function piRpc(o: Options, resume: boolean): ReturnType<typeof createAgentProtocol> {
  let ready = false,
    started = false,
    accepted = false,
    pending = false,
    error = '';
  const wire = createAgentProtocol('pi-rpc', o);
  const fail = (why: string) => {
    if (!error) {
      error = why;
      o.failed?.();
    }
  };
  function approval(r: { id: string; title: string; message: string }) {
    const answer = (confirmed: boolean) => {
      pending = false;
      o.send!({ type: 'extension_ui_response', id: r.id, confirmed });
      if (!confirmed) fail('Pi write denied');
    };
    if (
      o.mode !== 'workspace-write' ||
      !accepted ||
      pending ||
      r.title !== 'SpecPilot' ||
      typeof r.id !== 'string' ||
      !interactionSafe(r.message, o.secrets, 8192)
    )
      return answer(false);
    const call = JSON.parse(r.message);
    if (
      !['write', 'edit'].includes(call.title) ||
      typeof call.rawInput?.path !== 'string' ||
      !interactionSafe(call, o.secrets)
    )
      return answer(false);
    pending = true;
    if (!o.requestApproval?.({ title: call.title, rawInput: call.rawInput }, answer)) answer(false);
  }
  return {
    ...wire,
    start() {
      o.send!({ id: 'state', type: 'get_state' });
    },
    push(frame) {
      if (error) return;
      try {
        const r = JSON.parse(frame);
        if (r.type === 'extension_ui_request') {
          if (r.method === 'notify' && r.message === 'SpecPilot Ready') {
            ready = true;
            return;
          }
          if (r.method === 'confirm') return approval(r);
          return fail('Pi unsupported interaction');
        }
        if (!started) {
          if (r.type !== 'response' || r.id !== 'state' || r.command !== 'get_state' || !r.success || !ready)
            return fail('Pi RPC gate unavailable');
          const s = r.data;
          if (
            !s.model ||
            s.sessionId !== o.sessionId ||
            (resume ? !(s.messageCount > 0) : s.messageCount !== 0) ||
            (o.model && s.model.provider + '/' + s.model.id !== o.model) ||
            (o.reasoningEffort && o.reasoningEffort !== s.thinkingLevel)
          )
            return fail('Pi session/model/thinking mismatch');
          started = true;
          wire.start();
          return;
        }
        if (r.type === 'response' && r.command === 'prompt') {
          if (accepted || r.id !== 1 || !r.success || r.data?.disposition !== 'started')
            return fail('Pi prompt refused');
          accepted = true;
        }
        if (!accepted || (r.type === 'agent_settled' && (r.aborted !== false || pending)))
          return fail('Pi unfinished turn');
        wire.push(frame);
      } catch {
        fail('Invalid Pi RPC frame');
      }
    },
    finish() {
      const result = wire.finish();
      return { ...result, sessionId: o.sessionId, protocolError: error || result.protocolError };
    },
  };
}
