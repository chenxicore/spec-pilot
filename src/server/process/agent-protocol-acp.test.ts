// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createAgentProtocol } from './agent-protocol.mjs';

function session(mode: 'read-only' | 'workspace-write' = 'workspace-write', requestApproval?: (call: {title:string}, respond:(approved:boolean)=>void)=>boolean) {
  const sent: any[] = [];
  const protocol = createAgentProtocol('acp-jsonrpc', {mode, prompt:'task', cwd:'/workspace', requestApproval, send:value=>sent.push(value)});
  const push = (value: unknown) => protocol.push(JSON.stringify(value)+'\n');
  protocol.start();
  push({jsonrpc:'2.0',id:1,result:{protocolVersion:1}});
  push({jsonrpc:'2.0',id:2,result:{sessionId:'session',modes:{availableModes:[{id:'plan'}]}}});
  if(mode === 'read-only') push({jsonrpc:'2.0',id:3,result:{}});
  const permission = (options: unknown, sessionId='session') => push({jsonrpc:'2.0',id:20,method:'session/request_permission',params:{sessionId,options,toolCall:{title:'测试操作',rawInput:{path:'test.txt'}}}});
  return {protocol, sent, permission};
}
describe('ACP execution permission policy',()=>{
  it("waits for a human and only grants the requested action once", () => {
    let decide: ((approved: boolean) => void) | undefined;
    const { protocol, sent, permission } = session("workspace-write", (_call, respond) => { decide = respond; return true; });
    permission([{ kind: "allow_always", optionId: "approve_for_session" }, { kind: "allow_once", optionId: "once" }]);
    expect(sent.at(-1).method).toBe("session/prompt");
    decide!(true);
    expect(sent.at(-1)).toMatchObject({ id: 20, result: { outcome: { outcome: "selected", optionId: "once" } } });
    protocol.abort(); protocol.finish();
  });
  it.each([
    undefined, [], [{kind:'reject_once',optionId:'approve_for_session'}],
    [{kind:'allow_once',optionId:''}], [{kind:'invented',optionId:'yes'}],
    [{kind:'allow_once',optionId:'same'},{kind:'reject_once',optionId:'same'}],
  ])('rejects malformed or unapprovable options', options=>{
    const {protocol, sent, permission}=session();permission(options);
    expect(sent.at(-1)).toMatchObject({result:{outcome:{outcome:'cancelled'}}});
    expect(protocol.finish().protocolErrorCode).toBe('AGENT_PERMISSION_REQUIRED');
  });
  it.each(['read-only','foreign-session'])('does not approve %s permissions', test=>{
    const {protocol,sent,permission}=session(test==='read-only'?'read-only':'workspace-write');
    permission([{kind:'allow_always',optionId:'yes'}],test==='foreign-session'?'other':'session');
    expect(sent.at(-1)).toMatchObject({result:{outcome:{outcome:'cancelled'}}});
    expect(protocol.finish().protocolErrorCode).toBe('AGENT_PERMISSION_REQUIRED');
  });
});
