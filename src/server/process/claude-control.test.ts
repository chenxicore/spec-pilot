// @vitest-environment node
import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,mkdirSync,rmSync,symlinkSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createAgentProtocol} from './agent-protocol.mjs';
import {claudeToolAllowed} from './agent-protocol-claude-control.mjs';
const roots:string[]=[];afterEach(()=>roots.splice(0).forEach(p=>rmSync(p,{recursive:true,force:true})));
function fixture(mode:'read-only'|'workspace-write'='workspace-write',callbacks:Parameters<typeof createAgentProtocol>[1]={}){
 const root=mkdtempSync(join(tmpdir(),'claude-control-unit-'));roots.push(root);
 const send=vi.fn(),failed=vi.fn(),complete=vi.fn(),reply=vi.fn();const protocol=createAgentProtocol('claude-control',{cwd:root,mode,sessionId:'session_1',stdin:JSON.stringify({type:'user',message:{role:'user',content:'prompt'}}),...callbacks,send,failed,complete,reply});
 const push=(v:object)=>protocol.push(JSON.stringify(v)+'\n');protocol.start();
 const init=()=>push({type:'control_response',response:{subtype:'success',request_id:'specpilot-initialize',response:{current_permission_mode:'default'}}});
 const ask=(name='Write',input:object={file_path:join(root,'a.txt'),content:'hello'},request_id='permission_1')=>push({type:'control_request',request_id,request:{subtype:'can_use_tool',tool_name:name,input,tool_use_id:'tool_1'}});
 return {protocol,send,failed,complete,reply,push,init,ask,root};
}
it('handshakes before sending the user prompt and requires confirmed manual mode',()=>{
 const f=fixture();expect(f.send).toHaveBeenCalledOnce();f.init();expect(f.send.mock.calls[1][0]).toMatchObject({type:'user'});f.protocol.abort();
 const bad=fixture();bad.push({type:'control_response',response:{subtype:'success',request_id:'specpilot-initialize',response:{current_permission_mode:'bypassPermissions'}}});expect(bad.protocol.finish().protocolErrorCode).toBe('CLAUDE_CONTROL_UNSUPPORTED');expect(bad.send).toHaveBeenCalledOnce();
});
it.each([true,false])('answers one tool callback exactly once, accepted=%s, preserving input and continuing',accepted=>{
 let decide:((v:boolean)=>void)|undefined;
 const f=fixture('workspace-write',{requestApproval:(_c,cb)=>{decide=cb;return true}});f.init();f.ask();f.ask();decide!(accepted);decide!(!accepted);f.ask();
 const responses=f.send.mock.calls.map(([v])=>v).filter(v=>v.type==='control_response');expect(responses).toHaveLength(1);
 expect(responses[0].response.response).toEqual(accepted?{behavior:'allow',updatedInput:{file_path:join(f.root,'a.txt'),content:'hello'}}:{behavior:'deny',message:expect.any(String)});
 expect(JSON.stringify(responses)).not.toContain('updatedPermissions');expect(f.failed).not.toHaveBeenCalled();
 f.push({type:'result',subtype:'success',session_id:'session_1',result:'done',permission_denials:accepted?[]:[{tool_name:'Write'}]});expect(f.complete).toHaveBeenCalledOnce();expect(f.protocol.finish().sessionId).toBe('session_1');
});
it.each([false,true])('maps AskUserQuestion to structured question answers, skipped=%s',skipped=>{
 let answer:((a?:Record<string,{answers:string[]}>)=>void)|undefined;const f=fixture('workspace-write',{requestQuestion:(q,cb)=>{expect(q[0]).toMatchObject({id:'q0',header:'格式'});answer=cb;return true}});f.init();f.ask('AskUserQuestion',{questions:[{question:'格式？',header:'格式',options:[{label:'简短',description:''}],multiSelect:false}]});
 answer!(skipped?undefined:{q0:{answers:['简短']}});const out=f.send.mock.calls.at(-1)![0].response.response;
 expect(out.behavior).toBe(skipped?'deny':'allow');if(!skipped)expect(out.updatedInput.answers).toEqual({'格式？':'简短'});f.protocol.abort();
});
it('denies readonly callbacks and unauthorized capabilities without presenting approval',()=>{
 const cb=vi.fn();const f=fixture('read-only',{requestApproval:cb});f.init();f.ask();expect(cb).not.toHaveBeenCalled();expect(f.send.mock.calls.at(-1)![0].response.response.behavior).toBe('deny');f.protocol.abort();
 for(const name of ['ExitPlanMode','EnterPlanMode','Agent','mcp__server__tool','WebFetch'])expect(claudeToolAllowed(name,{},f.root)).toBe(false);
});
it('rejects traversal, symlinks, sensitive paths, controls and permission mutations',()=>{
 const f=fixture();mkdirSync(join(f.root,'workspace'));symlinkSync(tmpdir(),join(f.root,'workspace','link'));
 for(const input of [{file_path:'/etc/passwd'},{file_path:'../outside'},{file_path:join(f.root,'workspace','link','outside')},{file_path:join(f.root,'.env')},{file_path:join(f.root,'a.txt'),updatedPermissions:[]},{file_path:join(f.root,'a.txt'),content:'\u202e'},{file_path:join(f.root,'a.txt'),content:'sk-'+'x'.repeat(40)}])expect(claudeToolAllowed('Write',input,join(f.root,'workspace'))).toBe(false);
 expect(claudeToolAllowed('Grep',{pattern:'value',glob:'.env'},f.root)).toBe(false);expect(claudeToolAllowed('Bash',{command:'cat .env'},f.root)).toBe(false);expect(claudeToolAllowed('Bash',{command:'cd ..; cat config.txt'},f.root)).toBe(false);
 expect(claudeToolAllowed('Bash',{command:'cat ~/.claude/settings.json'},f.root)).toBe(false);expect(claudeToolAllowed('Bash',{command:'echo hello',dangerouslyDisableSandbox:true},f.root)).toBe(false);f.protocol.abort();
});
it('only reads explicitly frozen reference roots outside the workspace',()=>{
 const f=fixture();const ws=join(f.root,'workspace'),refs=join(f.root,'references');mkdirSync(ws);mkdirSync(refs);
 expect(claudeToolAllowed('Read',{file_path:join(refs,'guide.md')},ws,[refs])).toBe(true);
 expect(claudeToolAllowed('Write',{file_path:join(refs,'guide.md')},ws,[refs])).toBe(false);f.protocol.abort();
});
it('interrupts and denies a pending callback once, suppressing late grants',()=>{
 let decide:((a:boolean)=>void)|undefined;const f=fixture('workspace-write',{requestApproval:(_c,cb)=>{decide=cb;return true}});f.init();f.ask();f.protocol.abort();decide!(true);
 expect(f.send.mock.calls.filter(([v])=>v.type==='control_response')).toHaveLength(1);expect(f.send.mock.calls.at(-1)![0]).toMatchObject({type:'control_request',request:{subtype:'interrupt'}});expect(f.protocol.finish().sessionId).toBeUndefined();
});
it('rejects mismatched sessions, mutated IDs and malformed streams',()=>{
 const f=fixture();f.init();f.push({type:'system',session_id:'foreign'});expect(f.failed).toHaveBeenCalledOnce();
 const bad=fixture();bad.protocol.push('bad json\n');expect(bad.failed).toHaveBeenCalledOnce();
 const dup=fixture();dup.init();dup.ask();dup.ask('Read');expect(dup.failed).toHaveBeenCalledOnce();
});

it('shows bounded large-input evidence while allowing the exact validated original payload',()=>{
 let decide:((accepted:boolean)=>void)|undefined;let detail:object|undefined;const content='x'.repeat(12000)+'TAIL';
 const f=fixture('workspace-write',{requestApproval:(call,cb)=>{detail=call.rawInput;decide=cb;return true}});f.init();const input={file_path:join(f.root,'large.txt'),content};f.ask('Write',input);
 expect(JSON.stringify(detail).length).toBeLessThan(3200);expect(detail).toHaveProperty('totalChars');decide!(true);expect(f.send.mock.calls.at(-1)![0].response.response.updatedInput).toEqual(input);f.protocol.abort();
 const unsafe=fixture('workspace-write',{secrets:['configured-large-input-secret'],requestApproval:vi.fn()});unsafe.init();unsafe.ask('Write',{file_path:join(unsafe.root,'large.txt'),content:'x'.repeat(6000)+'configured-large-input-secret'+'x'.repeat(6000)});expect(unsafe.send.mock.calls.at(-1)![0].response.response.behavior).toBe('deny');unsafe.protocol.abort();
});

it('withdraws the matching pending interaction without accepting a late reply',()=>{
 let decide:((a:boolean)=>void)|undefined;const cancelInteraction=vi.fn(()=>decide!(false));
 const f=fixture('workspace-write',{requestApproval:(_call,cb)=>{decide=cb;return true},cancelInteraction});f.init();f.ask();
 f.push({type:'control_cancel_request',request_id:'other'});expect(cancelInteraction).not.toHaveBeenCalled();
 f.push({type:'control_cancel_request',request_id:'permission_1'});decide!(true);
 expect(cancelInteraction).toHaveBeenCalledOnce();expect(f.send.mock.calls.filter(([v])=>v.type==='control_response')).toHaveLength(1);f.protocol.abort();
});
