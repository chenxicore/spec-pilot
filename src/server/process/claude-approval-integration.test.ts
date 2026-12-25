// @vitest-environment node
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';import {tmpdir} from 'node:os';import {randomUUID} from 'node:crypto';
import type {Server} from 'node:http';import type {AddressInfo} from 'node:net';import express from 'express';
import {afterEach,expect,it,vi} from 'vitest';
import type {AgentProcessHandle,Project} from '../../domain/project/types';
import {emptyState,StateStore} from '../stateStore';import {ProjectService} from '../../services/projectService';
import {registerConversationRoutes} from '../conversation-routes';import {ConversationRuns} from '../conversation-runs';
import {conversationIsTerminal} from '../conversation-run-store';
import * as memory from '../../services/provider-project-memory';
import {runCli} from '../../services/provider-cli';
import {cancelDurableProcess,claimDurableProcess,decideToolApproval,decideToolQuestion,pendingToolApproval,readDurableRecord,runDurableProcess} from './durable-process';
const roots:string[]=[],servers:Server[]=[],cleanups:Array<()=>Promise<void>>=[];const secret='configured-claude-interaction-sentinel';
afterEach(async()=>{for(const fn of cleanups.splice(0))await fn();for(const s of servers.splice(0)){s.closeAllConnections();await new Promise<void>(r=>s.close(()=>r()))}vi.restoreAllMocks();roots.splice(0).forEach(p=>rmSync(p,{recursive:true,force:true}))});
const until=async(check:()=>unknown,timeout=12000)=>vi.waitFor(()=>expect(check()).toBeTruthy(),{timeout,interval:25});
function setup(){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'specpilot-2b-wire-')));roots.push(root);const workspace=join(root,'workspace');mkdirSync(workspace);
 const command=join(root,'claude');writeFileSync(command,`#!${process.execPath}\nimport(${JSON.stringify(resolve('src/server/process/fixtures/claude-control.mjs'))});`);chmodSync(command,0o700);
 const state=emptyState(),createdAt=new Date().toISOString();state.settings.modelApiKey=secret;state.settings.workspacePath=workspace;
 const profile={id:'claude' as const,name:'Claude fixture',kind:'cli' as const,command,enabled:true,capabilities:['analysis' as const]};state.settings.agentProfiles=[profile];state.settings.defaultProviderId='claude';
 state.projects=[{id:'claude_project',name:'Claude',type:'工具',summary:'test',nativeWorkspace:true,workspacePath:workspace,materials:[],scope:[],missing:[],createdAt,runtimeConfig:{providerId:'claude',workspacePath:workspace,testCommand:'',buildCommand:'',typecheckCommand:'',lintCommand:''},analysis:{projectKind:'other',projectType:'工具',summary:'test',coreLoop:[],users:[],scope:[],missing:[],questions:[],confidence:1,source:{providerId:'fixture',providerName:'fixture',createdAt}}} as Project];
 const store=new StateStore(join(root,'state.json'));store.write(state);const service=new ProjectService(store);
 return{root,workspace,command,profile,service,state};
}
async function fixture(kind='approval',input:{tool?:string;input?:object;request?:object;timeout?:number;interactionTimeout?:number;mode?:'read-only'|'workspace-write';ignoreTerm?:boolean;legacy?:boolean}={}){
 const f=setup();writeFileSync(join(f.workspace,'fixture-behavior.json'),JSON.stringify({kind,tool:input.tool,input:input.input,request:input.request,duplicate:true,ignoreTerm:input.ignoreTerm,legacy:input.legacy}));
 const app=express();app.use(express.json());const runs=registerConversationRoutes(app,f.service);
 const server=await new Promise<Server>(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s))});servers.push(server);
 const run=runs.store.create({projectId:'claude_project',clientRequestId:randomUUID(),message:'fixture',mode:'discussion',native:{}});let handle!:AgentProcessHandle;const sessionId=randomUUID();
 const result=runDurableProcess({command:process.execPath,args:[resolve('src/server/process/fixtures/claude-control.mjs'),'-p','--input-format','stream-json','--output-format','stream-json','--permission-prompt-tool','stdio','--permission-mode','manual','--session-id',sessionId],cwd:f.workspace,timeout:input.timeout??12000,env:process.env,workspaceSandbox:true,outputFormat:'claude-control',transport:{mode:input.mode??'workspace-write',cwd:f.workspace,sessionId,stdin:JSON.stringify({type:'user',message:{role:'user',content:'test'}})}},
 {root:f.service.agentProcessRoot(),redactions:[secret],claudeSession:{binding:'binding',id:sessionId},interactionTimeoutMs:input.interactionTimeout,run:{kind:'conversation',runId:run.id,projectId:run.projectId,clientRequestId:run.clientRequestId},onStart(value){handle=value;runs.store.update(run.id,{status:'running',process:value})},onProgress(){},isCurrent:()=>true}).then(v=>v,e=>e);
 await until(()=>handle);const url=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/conversation/runs/${run.id}/approval`;
 const get=async()=> (await(await fetch(url)).json()).approval;
 const post=(data:object,path=url)=>fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
 const wire=()=>readFileSync(join(f.workspace,'wire.ndjson'),'utf8').trim().split('\n').map(s=>JSON.parse(s));
 const responses=()=>wire().filter(v=>v.type==='control_response'&&v.response.request_id==='permission_1');
 cleanups.push(async()=>{runs.close();if(readDurableRecord(handle)?.status==='running'){const owner=claimDurableProcess(handle);if(owner)cancelDurableProcess(owner);await until(()=>readDurableRecord(handle)?.status==='exited')}await result});
 return{...f,run,runs,sessionId,result,get,post,url,wire,responses,get handle(){return handle}};
}
it.each([true,false])('allows/denies one tool call without expanding permissions, approved=%s',async approved=>{
 const f=await fixture();await until(()=>pendingToolApproval(f.handle,f.run.id));const item=await f.get();expect(item.kind).toBe('approval');
 expect((await f.post({id:item.id,approved},f.url.replace(f.run.id,randomUUID()))).status).toBe(409);
 expect((await f.post({id:item.id,approved})).status).toBe(200);expect((await f.post({id:item.id,approved})).status).toBe(409);
 expect(await f.result).toMatchObject({code:0,stdout:approved?'DECISION_allow':'DECISION_deny',sessionId:f.sessionId});
 expect(existsSync(join(f.workspace,'controlled.txt'))).toBe(approved);expect(f.responses()).toHaveLength(1);
 const response=f.responses()[0].response.response;expect(response.behavior).toBe(approved?'allow':'deny');expect(response).not.toHaveProperty('updatedPermissions');
 if(approved)expect(response.updatedInput).toEqual({file_path:join(f.workspace,'controlled.txt'),content:'approved'});
 const obs=JSON.parse(readFileSync(join(f.workspace,'observation.json'),'utf8'));expect(obs.config).toBe(obs.tmp);expect(obs.claudeTmp).toBe(obs.tmp);expect(obs.tmp.startsWith(f.workspace+'/')).toBe(false);
 expect(existsSync(join(f.handle.recordPath!,'claude-session.jsonl'))).toBe(true);
},20000);
it.each([false,true])('separates questions and preserves original question keys, skipped=%s',async skipped=>{
 const f=await fixture('question');await until(()=>pendingToolApproval(f.handle,f.run.id));const item=await f.get();expect(item.kind).toBe('question');expect(item.questions[0].id).toBe('q0');
 expect((await f.post({id:item.id,approved:true})).status).toBe(409);
 for(const value of [secret,'\u202e'])expect((await f.post({id:item.id,kind:'question',skipped:false,answers:{q0:{answers:[value]}}})).status).toBe(409);
 expect((await f.post({id:item.id,kind:'question',skipped,...(skipped?{}:{answers:{q0:{answers:['详细']}}})})).status).toBe(200);
 expect(await f.result).toMatchObject({code:0,stdout:'QUESTION_'+JSON.stringify(skipped?{}:{'请选择格式':'详细'})});expect(f.responses()).toHaveLength(1);
},20000);
it.each(['approval','question'])('invalidates old %s on owner adoption and returns one negative answer',async kind=>{
 const f=await fixture(kind);await until(()=>pendingToolApproval(f.handle,f.run.id));const item=await f.get();const next=claimDurableProcess(f.handle)!;
 expect(pendingToolApproval(next,f.run.id)).toBeUndefined();f.runs.store.update(f.run.id,{process:next});expect(await f.get()).toBeNull();expect((await f.post({id:item.id,approved:true})).status).toBe(409);
 await until(()=>readDurableRecord(next)?.status==='exited');expect(readDurableRecord(next)?.result).toMatchObject({code:0,stdout:kind==='question'?'QUESTION_{}':'DECISION_deny'});expect(f.responses()).toHaveLength(1);
},20000);
it.each(['approval','question'])('new Bridge coordinator rotates owner for a pending Claude %s',async kind=>{
 const f=await fixture(kind);await until(()=>pendingToolApproval(f.handle,f.run.id));const item=await f.get();f.runs.close();
 const replacement=new ConversationRuns(new ProjectService(new StateStore(join(f.root,'state.json'))));cleanups.push(async()=>replacement.close());const next=replacement.store.get(f.run.id)!.process!;
 expect(next.ownerToken).not.toBe(f.handle.ownerToken);expect(pendingToolApproval(next,f.run.id)).toBeUndefined();expect((await f.post({id:item.id,approved:true})).status).toBe(409);
 await until(()=>readDurableRecord(next)?.status==='exited');expect(readDurableRecord(next)?.result?.stdout).toBe(kind==='question'?'QUESTION_{}':'DECISION_deny');
},20000);
it.each(['approval','question'])('times out %s without killing the turn and rejects late answers',async kind=>{
 const f=await fixture(kind,{interactionTimeout:900});await until(()=>pendingToolApproval(f.handle,f.run.id));const item=await f.get();
 expect(await f.result).toMatchObject({code:0,stdout:kind==='question'?'QUESTION_{}':'DECISION_deny'});expect((await f.post({id:item.id,approved:true})).status).toBe(409);
},20000);
it.each(['approval','question'])('cancels pending %s, denies once, archives nothing and confirms ESRCH',async kind=>{
 const f=await fixture(kind,{ignoreTerm:true});await until(()=>pendingToolApproval(f.handle,f.run.id));const item=await f.get();const pid=JSON.parse(readFileSync(join(f.workspace,'observation.json'),'utf8')).pid;
 cancelDurableProcess(f.handle);expect(await f.result).toMatchObject({reason:'cancelled'});expect(()=>process.kill(-pid,0)).toThrowError(expect.objectContaining({code:'ESRCH'}));
 expect(f.responses()).toHaveLength(1);expect(existsSync(join(f.workspace,'interrupted'))).toBe(true);expect(existsSync(join(f.handle.recordPath!,'claude-session.jsonl'))).toBe(false);
 expect((await f.post({id:item.id,approved:true})).status).toBe(409);
},20000);
it.each(['approval','question'])('caps %s by the absolute run deadline',async kind=>{
 const f=await fixture(kind,{timeout:1800});await until(()=>pendingToolApproval(f.handle,f.run.id));const item=await f.get();expect(item.deadline).toBe(Date.parse(readDurableRecord(f.handle)!.deadlineAt));
 expect(await f.result).toMatchObject({reason:'timeout'});expect(existsSync(join(f.handle.recordPath!,'claude-session.jsonl'))).toBe(false);
},20000);
it.each([
 {tool:'Write',input:{file_path:'/etc/passwd',content:'unsafe'}},
 {tool:'Read',input:{file_path:'/Users/host/.claude/settings.json'}},
 {tool:'ExitPlanMode',input:{}},{tool:'mcp__platform__write',input:{}},
 {tool:'Bash',input:{command:'cat ~/.ssh/id_rsa'}},
 {tool:'Write',input:{file_path:'controlled.txt',content:secret}},
 {tool:'Write',input:{file_path:'controlled.txt',content:JSON.stringify({password:'sk-'+'x'.repeat(40)})}},
 {tool:'Write',input:{file_path:'controlled.txt',content:'\u202e'}},
 {tool:'Write',input:{file_path:'controlled.txt',content:'ok',updatedPermissions:[]}}
])('rejects unsafe tools/inputs before offering an approval: %j',async request=>{
 const f=await fixture('approval',request);expect(await f.result).toMatchObject({code:0,stdout:'DECISION_deny'});expect(await f.get()).toBeNull();expect(f.responses()).toHaveLength(1);
 expect(existsSync(join(f.handle.recordPath!,'approval.json'))).toBe(false);expect(existsSync(join(f.workspace,'controlled.txt'))).toBe(false);
},20000);
it('denies readonly control callbacks and unsupported CLI handshakes without bypassing',async()=>{
 const f=await fixture('approval',{mode:'read-only'});expect(await f.result).toMatchObject({code:0,stdout:'DECISION_deny'});expect(await f.get()).toBeNull();
 const old=await fixture('approval',{legacy:true});expect(await old.result).toMatchObject({code:2,protocolErrorCode:'CLAUDE_CONTROL_UNSUPPORTED'});expect(await old.get()).toBeNull();
},20000);
it('wires the native private-session CLI with manual permissions and no skipped checks',async()=>{
 const f=setup();writeFileSync(join(f.workspace,'fixture-behavior.json'),JSON.stringify({noInteraction:true}));let handle!:AgentProcessHandle;const id=randomUUID();
 const result=await runCli(f.profile,f.workspace,'private marker','workspace-write',12000,undefined,undefined,undefined,undefined,{root:f.service.agentProcessRoot(),claudeSession:{binding:'binding',id},run:{kind:'conversation',runId:randomUUID(),projectId:'claude_project',clientRequestId:randomUUID()},onStart(v){handle=v},onProgress(){},isCurrent:()=>true});
 expect(result).toMatchObject({code:0,sessionId:id});expect(readDurableRecord(handle)?.transport).toBe('claude-control');const obs=JSON.parse(readFileSync(join(f.workspace,'observation.json'),'utf8'));
 expect(obs.args).toEqual(expect.arrayContaining(['--permission-prompt-tool','stdio','--permission-mode','manual']));expect(obs.args).not.toContain('--dangerously-skip-permissions');expect(obs.args).not.toContain('bypassPermissions');
},20000);
it('preserves successful private archives and committed 1A baselines through failure and cancellation',async()=>{
 const f=setup();vi.spyOn(memory,'extractProjectDecisions').mockResolvedValue({operations:[]});const runs=new ConversationRuns(f.service);cleanups.push(async()=>runs.close());
 const behavior=(extra:object)=>writeFileSync(join(f.workspace,'fixture-behavior.json'),JSON.stringify({noInteraction:true,...extra}));
 const send=async(message:string)=>{const run=runs.start('claude_project',{message,clientRequestId:randomUUID()});await until(()=>conversationIsTerminal(runs.store.get(run.id)!.status),15000);return runs.store.get(run.id)!};
 behavior({text:'first'});const first=await send('remember FIRST_MARKER');expect(first.status,JSON.stringify(first.error)).toBe('completed');
 behavior({text:'second'});const second=await send('继续');expect(second.status).toBe('completed');expect(second.native?.completed?.threadId).toBe(first.native?.completed?.threadId);
 const secondArchive=readFileSync(join(second.process!.recordPath!,'claude-session.jsonl'),'utf8');expect(secondArchive).toContain('FIRST_MARKER');expect(second.native?.completed?.contextBaseline).toBeDefined();
 const observation=JSON.parse(readFileSync(join(f.workspace,'observation.json'),'utf8'));expect(observation.restored).toContain('FIRST_MARKER');
 const wire=readFileSync(join(f.workspace,'wire.ndjson'),'utf8').trim().split('\n').map(s=>JSON.parse(s));const prompts=wire.filter(v=>v.type==='user').map(v=>v.message.content);expect(prompts[1].length).toBeLessThan(prompts[0].length/2);
 behavior({mode:'fail'});const failed=await send('FAILED_MARKER');expect(failed.status).toBe('failed');expect(failed.native?.completed).toBeUndefined();expect(existsSync(join(failed.process!.recordPath!,'claude-session.jsonl'))).toBe(false);
 behavior({text:'retry'});const retry=await send('重试');expect(retry.status).toBe('completed');expect(retry.native?.completed?.threadId).toBe(second.native?.completed?.threadId);
 const restored=JSON.parse(readFileSync(join(f.workspace,'observation.json'),'utf8')).restored;expect(restored).not.toContain('FAILED_MARKER');expect(readFileSync(join(second.process!.recordPath!,'claude-session.jsonl'),'utf8')).toBe(secondArchive);
 behavior({mode:'hang'});const hanging=runs.start('claude_project',{message:'CANCELED_MARKER',clientRequestId:randomUUID()});await until(()=>runs.store.get(hanging.id)?.process);await until(()=>readFileSync(join(f.workspace,'observation.json'),'utf8').includes('CANCELED_MARKER')||readFileSync(join(f.workspace,'wire.ndjson'),'utf8').includes('CANCELED_MARKER'));
 runs.cancel(hanging.id);await until(()=>conversationIsTerminal(runs.store.get(hanging.id)!.status));const canceled=runs.store.get(hanging.id)!;expect(canceled.native?.completed).toBeUndefined();expect(existsSync(join(canceled.process!.recordPath!,'claude-session.jsonl'))).toBe(false);
 behavior({text:'after cancel'});const after=await send('再继续');expect(after.status).toBe('completed');expect(after.native?.completed?.threadId).toBe(second.native?.completed?.threadId);expect(JSON.parse(readFileSync(join(f.workspace,'observation.json'),'utf8')).restored).not.toContain('CANCELED_MARKER');
},60000);

it('fails old native CLIs before user inference without falling back to skipped permissions',async()=>{
 const f=setup();writeFileSync(f.command,`#!${process.execPath}\nif(process.argv.includes('--help')){console.log('--include-partial-messages');process.exit(0)}if(process.argv.includes('--version')){console.log('old fixture');process.exit(0)}require('fs').writeFileSync(${JSON.stringify(join(f.workspace,'unexpected-inference'))},'unexpected');`);chmodSync(f.command,0o700);
 vi.spyOn(memory,'extractProjectDecisions').mockResolvedValue({operations:[]});const runs=new ConversationRuns(f.service);cleanups.push(async()=>runs.close());
 const run=runs.start('claude_project',{message:'检查旧 CLI',clientRequestId:randomUUID()});await until(()=>conversationIsTerminal(runs.store.get(run.id)!.status));
 expect(runs.store.get(run.id)).toMatchObject({status:'failed',error:{code:'CLAUDE_CONTROL_UNSUPPORTED'}});expect(existsSync(join(f.workspace,'unexpected-inference'))).toBe(false);
});

it('approves a sandboxed Bash call once while preserving its original command input',async()=>{
 const input={command:'printf approved'};const f=await fixture('approval',{tool:'Bash',input});await until(()=>pendingToolApproval(f.handle,f.run.id));const item=await f.get();
 expect(item.detail).toContain('printf approved');expect((await f.post({id:item.id,approved:true})).status).toBe(200);
 expect(await f.result).toMatchObject({code:0,stdout:'DECISION_allow'});expect(f.responses()[0].response.response).toEqual({behavior:'allow',updatedInput:input});
},20000);
