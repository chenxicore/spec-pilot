// @vitest-environment node
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, expect, it, vi } from 'vitest';
import type { AgentProcessHandle, Project } from '../../domain/project/types';
import { emptyState, StateStore } from '../stateStore';
import { ProjectService } from '../../services/projectService';
import { ConversationRuns } from '../conversation-runs';
import { registerConversationRoutes } from '../conversation-routes';
import { cancelDurableProcess, claimDurableProcess, decideToolApproval, pendingToolApproval, readDurableRecord, runDurableProcess } from './durable-process';
import { interactionSafe, normalizeQuestions, validQuestionAnswers } from './workspace-interaction.mjs';

const roots: string[] = [], servers: Server[] = [], cleanups: Array<() => Promise<void>> = [];
const secret = 'configured-interaction-private-sentinel';
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  vi.restoreAllMocks(); roots.splice(0).forEach(root => rmSync(root, {recursive:true, force:true}));
});
async function until(check: () => unknown, timeout = 10000) { await vi.waitFor(() => expect(check()).toBeTruthy(), {timeout, interval:25}); }
async function fixture(kind = 'command', input: { params?: object; timeout?: number; interactionTimeout?: number; mode?: 'read-only' | 'workspace-write'; ignoreTerm?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'specpilot-2a-wire-'))); roots.push(root);
  const workspace = join(root,'workspace'); mkdirSync(workspace);
  writeFileSync(join(workspace,'fixture-behavior.json'),JSON.stringify({ interaction: kind, interactionParams: input.params, dataDirectory:root, duplicateRequest:true, ignoreTerm:input.ignoreTerm }));
  const state = emptyState(), createdAt = new Date().toISOString();
  state.settings.modelApiKey=secret;
  state.projects=[{id:'interaction_project',name:'interaction',type:'工具',summary:'test',nativeWorkspace:true,workspacePath:workspace,materials:[],scope:[],missing:[],createdAt,analysis:{projectKind:'other',projectType:'工具',summary:'test',coreLoop:[],users:[],scope:[],missing:[],questions:[],confidence:1,source:{providerId:'fixture',providerName:'fixture',createdAt}}} as Project];
  const store = new StateStore(join(root,'state.json')); store.write(state); const service=new ProjectService(store);
  const app=express(); app.use(express.json({limit:'64kb'})); const runs=registerConversationRoutes(app,service);
  const server=await new Promise<Server>(resolve=>{const server=app.listen(0,'127.0.0.1',()=>resolve(server));});servers.push(server);
  const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const run=runs.store.create({projectId:state.projects[0].id,clientRequestId:randomUUID(),message:'fixture',mode:'discussion',native:{}});
  let handle!:AgentProcessHandle, current=true;
  const result=runDurableProcess({command:process.execPath,args:[resolve('src/server/process/fixtures/codex-app-server.mjs'),'app-server'],cwd:workspace,timeout:input.timeout??12000,env:process.env,outputFormat:'codex-app-server',transport:{cwd:workspace,mode:input.mode??'workspace-write',prompt:'test'}},
    {root:service.agentProcessRoot(),redactions:[secret],interactionTimeoutMs:input.interactionTimeout,run:{kind:'conversation',runId:run.id,projectId:run.projectId,clientRequestId:run.clientRequestId},isCurrent:()=>current,onStart(value){handle=value;runs.store.update(run.id,{status:'running',process:value});},onProgress(){}}).then(value=>value,error=>error);
  await until(()=>handle);
  const url=base+'/api/conversation/runs/'+run.id+'/approval';
  const get=async()=>{const r=await fetch(url);return (await r.json()).approval;};
  const post=(data:object,path=url)=>fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  cleanups.push(async()=>{runs.close();if(handle&&readDurableRecord(handle)?.status==='running'){const owner=claimDurableProcess(handle);if(owner)cancelDurableProcess(owner);await until(()=>readDurableRecord(handle)?.status==='exited');}await result;});
  return {root,workspace,run,runs,service,get,post,url,result,get handle(){return handle;},loseOwnership(){current=false;}};
}
it.each(['command','file'])('binds one %s approval to its run, denies duplicates and preserves strict sandbox',async kind=>{
  const f=await fixture(kind); await until(()=>pendingToolApproval(f.handle,f.run.id));
  const item=await f.get(); expect(item.kind).toBe('approval'); expect(item.detail).toContain(kind==='file'?'controlled.txt':'printf approved');
  expect(pendingToolApproval(f.handle,f.run.id,'foreign')).toBeUndefined();
  expect(decideToolApproval(f.handle,'wrong-run',item.id,true)).toBe(false);
  expect((await f.post({id:item.id,approved:true},f.url.replace(f.run.id,randomUUID()))).status).toBe(409);
  expect((await f.post({id:item.id,kind:'approval',approved:true})).status).toBe(200);
  expect((await f.post({id:item.id,approved:true})).status).toBe(409);
  expect(await f.result).toMatchObject({code:0,reason:'exit',stdout:'DECISION_accept'});
  expect(readFileSync(join(f.workspace,'controlled.txt'),'utf8')).toBe('approved');
  const wire=readFileSync(join(f.root,'requests.ndjson'),'utf8').trim().split('\n').map(s=>JSON.parse(s));
  expect(wire.filter(v=>v.id===80)).toEqual([{id:80,result:{decision:'accept'}}]);
  const turn=wire.find(v=>v.method==='turn/start');
  expect(turn.params.sandboxPolicy).toEqual({type:'workspaceWrite',writableRoots:[],networkAccess:false,excludeTmpdirEnvVar:true,excludeSlashTmp:true});
  expect(turn.params.approvalPolicy.granular).toMatchObject({sandbox_approval:false,request_permissions:false,mcp_elicitations:false});
  expect(existsSync(join(f.handle.recordPath!,'approval.json'))).toBe(false);
},20000);
it.each(['command','file'])('declines %s without executing it and continues the turn',async kind=>{
  const f=await fixture(kind); await until(()=>pendingToolApproval(f.handle,f.run.id)); const item=await f.get();
  expect((await f.post({id:item.id,approved:false})).status).toBe(200);
  expect(await f.result).toMatchObject({code:0,stdout:'DECISION_decline'});
  expect(existsSync(join(f.workspace,'controlled.txt'))).toBe(false);
},20000);
it.each([false,true])('keeps question submission separate from approval, skipped=%s',async skipped=>{
  const f=await fixture('question');await until(()=>pendingToolApproval(f.handle,f.run.id));const item=await f.get();
  expect(item.kind).toBe('question');expect(item).not.toHaveProperty('detail');
  expect((await f.post({id:item.id,approved:true})).status).toBe(409);
  expect((await f.post({id:item.id,kind:'question',skipped:false,answers:{choice:{answers:[secret]}}})).status).toBe(409);
  expect((await f.post({id:item.id,kind:'question',skipped:false,answers:{choice:{answers:['\u202e']}}})).status).toBe(409);
  const answers={choice:{answers:['详细']}};
  expect((await f.post({id:item.id,kind:'question',skipped,...(skipped?{}:{answers})})).status).toBe(200);
  expect((await f.post({id:item.id,kind:'question',skipped:true})).status).toBe(409);
  expect(await f.result).toMatchObject({code:0,stdout:'QUESTION_'+JSON.stringify(skipped?{}:answers)});
  const responses=readFileSync(join(f.root,'requests.ndjson'),'utf8').trim().split('\n').map(s=>JSON.parse(s)).filter(v=>v.id===80);
  expect(responses).toEqual([{id:80,result:{answers:skipped?{}:answers}}]);
},20000);
it.each(['command','question'])('invalidates an old %s immediately on supervisor owner adoption',async kind=>{
  const f=await fixture(kind);await until(()=>pendingToolApproval(f.handle,f.run.id));const item=await f.get();
  const next=claimDurableProcess(f.handle)!;
  expect(pendingToolApproval(next,f.run.id)).toBeUndefined();expect(pendingToolApproval(f.handle,f.run.id)).toBeUndefined();
  f.runs.store.update(f.run.id,{process:next});
  expect(await f.get()).toBeNull();expect((await f.post({id:item.id,approved:true})).status).toBe(409);
  await until(()=>readDurableRecord(next)?.status==='exited');
  expect(readDurableRecord(next)?.result).toMatchObject({code:0,stdout:kind==='question'?'QUESTION_{}':'DECISION_decline'});
  expect(existsSync(join(next.recordPath!,'approval.json'))).toBe(false);
},20000);
it.each(['command','question'])('times out a pending %s and rejects late submissions while the turn continues',async kind=>{
  const f=await fixture(kind,{interactionTimeout:900});await until(()=>pendingToolApproval(f.handle,f.run.id));const item=await f.get();
  expect(item.deadline).toBeLessThanOrEqual(Date.now()+1000);
  expect(await f.result).toMatchObject({code:0,stdout:kind==='question'?'QUESTION_{}':'DECISION_decline'});
  expect((await f.post({id:item.id,approved:true})).status).toBe(409);expect(await f.get()).toBeNull();
},20000);
it.each(['command','question'])('cancels a pending %s, clears it and confirms ESRCH before terminal',async kind=>{
  const f=await fixture(kind,{ignoreTerm:true});await until(()=>pendingToolApproval(f.handle,f.run.id));const item=await f.get();
  const pid=Number(readFileSync(join(f.root,'provider-pid'),'utf8'));
  cancelDurableProcess(f.handle);
  expect(await f.result).toMatchObject({reason:'cancelled'});
  expect(()=>process.kill(-pid,0)).toThrowError(expect.objectContaining({code:'ESRCH'}));
  expect((await f.post({id:item.id,approved:true})).status).toBe(409);
  expect(existsSync(join(f.handle.recordPath!,'approval.json'))).toBe(false);
  const wire=readFileSync(join(f.root,'requests.ndjson'),'utf8').trim().split('\n').map(s=>JSON.parse(s));
  expect(wire.filter(v=>v.id===80)).toHaveLength(1);expect(wire.some(v=>v.method==='turn/interrupt')).toBe(true);
},20000);
it.each([
  {reason:secret},{reason:'\u202e'}, {reason:JSON.stringify({token:'sk-'+'x'.repeat(40)})},
  {reason:'-----BEGIN PRIVATE KEY-----'}, {networkApprovalContext:{host:'example.com'}}, {grantRoot:'/tmp'}
])('denies unsafe or expanding details before display: %j',async params=>{
  const f=await fixture('command',{params});expect(await f.result).toMatchObject({code:0,stdout:'DECISION_decline'});
  expect(await f.get()).toBeNull();expect(existsSync(join(f.workspace,'controlled.txt'))).toBe(false);
  expect(existsSync(join(f.handle.recordPath!,'approval.json'))).toBe(false);
},20000);
it('never opens native read-only discussion to interactive approvals',async()=>{
  const f=await fixture('command',{mode:'read-only'});
  expect(await f.result).toMatchObject({code:1,protocolErrorCode:'AGENT_PERMISSION_REQUIRED'});expect(await f.get()).toBeNull();
},20000);
it('validates questions and decoded controls and credentials on both directions',()=>{
  const q=normalizeQuestions([{id:'q1',header:'标题',question:'问题',options:[{label:'是',description:''}]}])!;
  expect(validQuestionAnswers(q,{q1:{answers:['是']}})).toBe(true);
  for(const value of [{q1:{answers:['不是选项']}},{other:{answers:['是']}},{q1:{answers:['是'],approved:true}}])expect(validQuestionAnswers(q,value)).toBe(false);
  expect(interactionSafe({value:JSON.stringify({value:'\u202e'})})).toBe(false);
  expect(normalizeQuestions([{id:'q1',header:'标题',question:'问题',isSecret:true}])).toBeUndefined();
});

it.each(['command','question'])('rotates persisted owner when a new Bridge coordinator restores a pending %s',async kind=>{
  const f=await fixture(kind);await until(()=>pendingToolApproval(f.handle,f.run.id));const item=await f.get();
  f.runs.close();const replacementService=new ProjectService(new StateStore(join(f.root,'state.json')));
  const replacement=new ConversationRuns(replacementService);cleanups.push(async()=>replacement.close());
  const next=replacement.store.get(f.run.id)!.process!;
  expect(next.ownerToken).not.toBe(f.handle.ownerToken);
  expect(pendingToolApproval(next,f.run.id)).toBeUndefined();expect(await f.get()).toBeNull();
  expect((await f.post({id:item.id,approved:true})).status).toBe(409);
  await until(()=>readDurableRecord(next)?.status==='exited');
  expect(readDurableRecord(next)?.result).toMatchObject({code:0,stdout:kind==='question'?'QUESTION_{}':'DECISION_decline'});
},20000);
it.each(['command','question'])('caps a pending %s by the original absolute run deadline',async kind=>{
  const f=await fixture(kind,{timeout:1800});await until(()=>pendingToolApproval(f.handle,f.run.id));const item=await f.get();
  expect(item.deadline).toBe(Date.parse(readDurableRecord(f.handle)!.deadlineAt));
  const pid=Number(readFileSync(join(f.root,'provider-pid'),'utf8'));
  expect(await f.result).toMatchObject({reason:'timeout'});
  expect(()=>process.kill(-pid,0)).toThrowError(expect.objectContaining({code:'ESRCH'}));
  expect((await f.post({id:item.id,kind:'question',skipped:true})).status).toBe(409);
},20000);
it('rejects malformed and credential-bearing questions without displaying them',async()=>{
  const malformed=await fixture('question',{params:{questions:[{id:'bad',header:'x'}]}});
  expect(await malformed.result).toMatchObject({code:1,protocolErrorCode:'AGENT_PROTOCOL_INVALID'});expect(await malformed.get()).toBeNull();
  const sensitive=await fixture('question',{params:{questions:[{id:'q1',header:'x',question:secret,isSecret:false}]}});
  expect(await sensitive.result).toMatchObject({code:0,stdout:'QUESTION_{}'});expect(await sensitive.get()).toBeNull();
},20000);
