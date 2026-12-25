// @vitest-environment node
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {mkdtempSync,mkdirSync,realpathSync,writeFileSync,readFileSync,rmSync,existsSync,statSync,symlinkSync,linkSync,chmodSync} from 'node:fs';
import {join,resolve} from 'node:path';import {tmpdir} from 'node:os';import {randomUUID} from 'node:crypto';
import {antigravityArchive,saveAntigravitySession} from './antigravity-workspace-session.mjs';
import {runCli} from '../../services/provider-cli';import {pendingToolApproval,decideToolApproval,cancelDurableProcess} from './durable-process';
import {StateStore,emptyState} from '../stateStore';import {ProjectService} from '../../services/projectService';import {ConversationRuns} from '../conversation-runs';
import type {Project,AgentProcessHandle} from '../../domain/project/types';
let root:string,workspace:string,store:string,id:string,token:string;
beforeEach(()=>{root=realpathSync(mkdtempSync(join(tmpdir(),'agy-session-test-')));workspace=join(root,'workspace');store=join(root,'state');id=randomUUID();token=randomUUID();mkdirSync(workspace);mkdirSync(join(store,'conversations'),{recursive:true});mkdirSync(join(root,token));});
afterEach(()=>{vi.restoreAllMocks();rmSync(root,{recursive:true,force:true});});
function record(){writeFileSync(join(root,token,'record.json'),JSON.stringify({runToken:token,run:{projectId:'p'},sessionBinding:'binding',transport:'antigravity-acp',status:'exited',result:{reason:'exit',code:0,sessionId:id}}));}
function database(text='fixture'){const path=join(store,'conversations',id+'.db');writeFileSync(path,Buffer.concat([Buffer.from('SQLite format 3\0'),Buffer.from(text)]));return path;}
it('keeps bounded immutable history only for matching completed project/binding/session',()=>{
 database();record();expect(saveAntigravitySession(store,join(root,token),id,[])).toBe(true);
 expect(statSync(join(root,token,'antigravity-history/conversations',id+'.db')).mode&0o777).toBe(0o400);
 expect(antigravityArchive(root,token,'p','binding',id,[])?.files.size).toBe(1);
 expect(antigravityArchive(root,token,'foreign','binding',id,[])).toBeUndefined();expect(antigravityArchive(root,token,'p','other',id,[])).toBeUndefined();
 const p=join(root,token,'record.json'),r=JSON.parse(readFileSync(p,'utf8'));r.result.reason='cancelled';writeFileSync(p,JSON.stringify(r));expect(antigravityArchive(root,token,'p','binding',id,[])).toBeUndefined();
});
it.each(['credential','escaped','bidi','symlink','hardlink'])('rejects unsafe native database snapshots: %s',kind=>{
 const p=database(kind==='credential'?'sk-'+'z'.repeat(40):kind==='escaped'?'\\u0073\\u006b-'+'z'.repeat(40):kind==='bidi'?'\u202e':'fixture');
 if(kind==='symlink'||kind==='hardlink'){rmSync(p);const other=join(root,'outside.db');writeFileSync(other,'fixture');if(kind==='symlink')symlinkSync(other,p);else linkSync(other,p);}
 expect(saveAntigravitySession(store,join(root,token),id,[])).toBe(false);expect(existsSync(join(root,token,'antigravity-session.json'))).toBe(false);
});
it('rejects cross-index archive paths and checksum drift',()=>{database();record();expect(saveAntigravitySession(store,join(root,token),id,[])).toBe(true);const p=join(root,token,'antigravity-session.json'),v=JSON.parse(readFileSync(p,'utf8'));v.files[0].path='../config/auth.json';writeFileSync(p,JSON.stringify(v));expect(antigravityArchive(root,token,'p','binding',id,[])).toBeUndefined();});
function cli(){const command=join(root,'agy');writeFileSync(command,`#!${process.execPath}\nimport(${JSON.stringify(resolve('src/server/process/fixtures/antigravity.mjs'))});`);chmodSync(command,0o700);return {id:'antigravity' as const,name:'AGY fixture',kind:'cli' as const,enabled:true,command,capabilities:['analysis' as const]};}
async function wait(fn:()=>unknown){await vi.waitFor(()=>expect(fn()).toBeTruthy(),{timeout:12000,interval:25});}
it('restores native context over isolated processes, ignores history replay and exposes per-turn cache usage',async()=>{
 const profile=cli();let prior:any;const events:any[]=[];
 for(let i=0;i<2;i++){let h!:AgentProcessHandle;const r=await runCli(profile,workspace,i?'RECALL':'REMEMBER_ORCHARD','workspace-write',10000,undefined,undefined,'medium',undefined,{root:join(root,'processes'),isCurrent:()=>true,run:{kind:'conversation',runId:randomUUID(),projectId:'p',clientRequestId:randomUUID()},antigravitySession:{binding:'binding',...(prior?{source:prior.runToken,id:prior.id}:{})},onStart:x=>h=x,onProgress(){},onEvent:(_,e)=>{if(e.type==='usage')events.push(e)}});
 expect(r.code).toBe(0);expect(r.stdout).toContain('ORCHARD_317');expect(r.stdout).not.toContain('REPLAY_MUST_NOT_PUBLISH');expect(existsSync(join(h.recordPath!,'antigravity-session.json'))).toBe(true);if(prior)expect(r.sessionId).toBe(prior.id);prior={runToken:h.runToken,id:r.sessionId};}
 expect(events.at(-1)).toMatchObject({inputTokens:1000,outputTokens:2,cachedInputTokens:900});
},20000);
it.each([true,false])('keeps native ACP permission single use, including decline continuation: %s',async approved=>{
 const profile=cli(),runId=randomUUID();let h!:AgentProcessHandle;const promise=runCli(profile,workspace,'ASK_PERMISSION','workspace-write',10000,undefined,undefined,'medium',undefined,{root:join(root,'processes'),isCurrent:()=>true,run:{kind:'conversation',runId,projectId:'p',clientRequestId:randomUUID()},antigravitySession:{binding:'binding'},onStart:x=>h=x,onProgress(){}});
 await wait(()=>h&&pendingToolApproval(h,runId,'p'));const q=pendingToolApproval(h,runId,'p')!;expect(decideToolApproval(h,runId,q.id,approved,'p')).toBe(true);const r=await promise;expect(r.code).toBe(0);expect(r.stdout).toContain(approved?'APPROVED_ONCE':'DECLINED_CONTINUED');expect(existsSync(join(workspace,'approved.txt'))).toBe(approved);expect(decideToolApproval(h,runId,q.id,true,'p')).toBe(false);
},20000);
it('enables success-only context baselines through the actual coordinator, with failed-run snapshot isolation',async()=>{
 const {runs,real}=coordinator();
 try {const send=async(message:string)=>{const run=runs.start('p',{message,clientRequestId:randomUUID()});await wait(()=>['completed','failed'].includes(runs.store.get(run.id)!.status));return runs.store.get(run.id)!;};const first=await send('REMEMBER_ORCHARD');expect(first.status).toBe('completed');expect(first.native?.completed?.archiveToken).toBeTruthy();expect(first.native?.completed?.contextBaseline).toBeTruthy();const failed=await send('FAIL_HISTORY');expect(failed.status).toBe('failed');expect(failed.native?.completed).toBeUndefined();const second=await send('RECALL');expect(second.status).toBe('completed');expect(second.native?.completed?.threadId).toBe(first.native?.completed?.threadId);expect(second.result?.revision.reply).toContain('ORCHARD_317');expect(second.result?.revision.reply).not.toContain('POLLUTED_FAILURE');expect(second.result?.revision.conversationRun?.usage).toMatchObject({cachedInputTokens:900});}
 finally{runs.close();}
},20000);

it('rejects read-only interactive approval and exposes no writable operation',async()=>{
 let h!:AgentProcessHandle;const runId=randomUUID();const r=await runCli(cli(),workspace,'ASK_PERMISSION','read-only',10000,undefined,undefined,'medium',undefined,{root:join(root,'processes'),isCurrent:()=>true,run:{kind:'conversation',runId,projectId:'p',clientRequestId:randomUUID()},antigravitySession:{binding:'binding'},onStart:x=>h=x,onProgress(){}});
 expect(r.code).toBe(0);expect(r.stdout).toContain('DECLINED_CONTINUED');expect(pendingToolApproval(h,runId,'p')).toBeUndefined();expect(existsSync(join(workspace,'approved.txt'))).toBe(false);
},20000);
it.each(['cancel','timeout'])('confirms native group ESRCH on %s and keeps the previous successful history',async kind=>{
 const profile=cli();let first!:AgentProcessHandle;const base={root:join(root,'processes'),isCurrent:()=>true,run:{kind:'conversation' as const,runId:randomUUID(),projectId:'p',clientRequestId:randomUUID()},onProgress(){}};
 const a=await runCli(profile,workspace,'REMEMBER_ORCHARD','workspace-write',10000,undefined,undefined,'medium',undefined,{...base,antigravitySession:{binding:'binding'},onStart:h=>first=h});
 const archive=join(first.recordPath!,'antigravity-session.json'),before=readFileSync(archive);let hanging!:AgentProcessHandle;
 const promise=runCli(profile,workspace,'HANG_HISTORY','workspace-write',kind==='timeout'?1200:10000,undefined,undefined,'medium',undefined,{...base,run:{...base.run,runId:randomUUID()},antigravitySession:{binding:'binding',id:a.sessionId,source:first.runToken},onStart:h=>hanging=h});
 const checked=promise.then(()=>({code:'UNEXPECTED_SUCCESS'}),(e:Error&{code:string})=>e);
 await wait(()=>existsSync(join(workspace,'hang-pid')));const pid=Number(readFileSync(join(workspace,'hang-pid'),'utf8'));if(kind==='cancel')expect(cancelDurableProcess(hanging)).toBe(true);
 expect((await checked).code).toBe(kind==='cancel'?'AGENT_CANCELLED':'AGENT_TIMEOUT');
 try{process.kill(-pid,0);throw new Error('Group remains alive');}catch(e:any){expect(e.code).toBe('ESRCH');}
 expect(existsSync(join(hanging.recordPath!,'antigravity-session.json'))).toBe(false);expect(readFileSync(archive)).toEqual(before);
 const r=await runCli(profile,workspace,'RECALL','workspace-write',10000,undefined,undefined,'medium',undefined,{...base,run:{...base.run,runId:randomUUID()},antigravitySession:{binding:'binding',id:a.sessionId,source:first.runToken},onStart(){}});expect(r.stdout).toContain('ORCHARD_317');expect(r.stdout).not.toContain('POLLUTED_CANCEL');
 await new Promise(r=>setTimeout(r,6100));expect(existsSync(join(workspace,'late.txt'))).toBe(false);
},20000);
it('recreates stable private scratch exclusively and rejects collisions and non-UUID keys',async()=>{
 const {invocationScratch}=await import('./invocation-scratch.mjs');
 for(const value of ['../escape','/tmp/escape','abc', '', null])expect(()=>invocationScratch('fixture-',value as string)).toThrow();
 const key=randomUUID(),path=invocationScratch('fixture-',key);try{expect(statSync(path).mode&0o777).toBe(0o700);expect(()=>invocationScratch('fixture-',key)).toThrow();}finally{rmSync(path,{recursive:true});}
 const again=invocationScratch('fixture-',key);expect(again).toBe(path);rmSync(again,{recursive:true});symlinkSync(workspace,path);try{expect(()=>invocationScratch('fixture-',key)).toThrow();}finally{rmSync(path);}
});

function coordinator(){
 const profile=cli(),state=emptyState(),createdAt=new Date().toISOString();state.projects=[{id:'p',name:'native',type:'工具',summary:'native',nativeWorkspace:true,workspacePath:workspace,materials:[],scope:[],missing:[],createdAt,memory:{version:1,pending:[],decisions:[{id:'d1',scope:{kind:'project'},text:'Preserve the search feature',source:{id:'original',quote:'Preserve the search feature'},status:'active',createdAt}]},analysis:{summary:'native',coreLoop:[],users:[],scope:[],missing:[],questions:[],confidence:1,projectKind:'other',projectType:'工具',source:{providerId:'antigravity',providerName:'AGY',createdAt}}} as Project];state.settings.agentProfiles=[profile];state.settings.defaultProviderId='antigravity';
 // ProjectService's collaborators share the initialized state; use a saved store instead.
 const file=join(root,'app-state.json'),saved=new StateStore(file);saved.write(state);const real=new ProjectService(saved);real.acceptMemory=()=>{};const runs=new ConversationRuns(real);
 return {runs,real};
}

it('invalidates pending native permission immediately on coordinator owner takeover',async()=>{
 const {runs,real}=coordinator();let next:ConversationRuns|undefined;
 try{const r=runs.start('p',{message:'ASK_PERMISSION',clientRequestId:randomUUID()});await wait(()=>{const h=runs.store.get(r.id)?.process;return h&&pendingToolApproval(h,r.id,'p')});
 const h=runs.store.get(r.id)!.process!,q=pendingToolApproval(h,r.id,'p')!;runs.close();next=new ConversationRuns(real);
 const adopted=next.store.get(r.id)!.process!;expect(adopted.ownerToken).not.toBe(h.ownerToken);expect(pendingToolApproval(adopted,r.id,'p')).toBeUndefined();expect(decideToolApproval(h,r.id,q.id,true,'p')).toBe(false);
 await wait(()=>next!.store.get(r.id)?.status==='completed');expect(next.store.get(r.id)!.result?.revision.reply).toContain('DECLINED_CONTINUED');expect(existsSync(join(workspace,'approved.txt'))).toBe(false);
 }finally{runs.close();next?.close();}
},20000);
it('rebuilds full context on missing snapshot, effort/model changes, fresh context, rollback and memory revocation',async()=>{
 const {runs,real}=coordinator();
 try{const send=async(input:Record<string,unknown>={})=>{const r=runs.start('p',{message:'REMEMBER_ORCHARD',clientRequestId:randomUUID(),input});await wait(()=>['completed','failed'].includes(runs.store.get(r.id)!.status));const done=runs.store.get(r.id)!;expect(done.status).toBe('completed');return done;};
 let prior=await send();for(const input of [{effort:'high'},{effort:'high',model:'fixture-v2'},{freshContext:true}]){const next=await send(input);expect(next.native?.completed?.threadId).not.toBe(prior.native?.completed?.threadId);prior=next;}
 real.get('p')!.nativeWorkspaceThreadResetAt=new Date().toISOString();let next=await send();expect(next.native?.completed?.threadId).not.toBe(prior.native?.completed?.threadId);prior=next;
 rmSync(join(prior.process!.recordPath!,'antigravity-session.json'));next=await send();expect(next.native?.completed?.threadId).not.toBe(prior.native?.completed?.threadId);expect(next.result?.revision.reply).toContain('ORCHARD_317');prior=next;
 const memory=real.projectMemory.view('p')!;real.projectMemory.remove('p','d1','revoke',memory.version);next=await send();expect(next.native?.completed?.threadId).not.toBe(prior.native?.completed?.threadId);
 }finally{runs.close();}
},20000);

it('bounds private brain enumeration as well as file bytes',()=>{
 database();const brain=join(store,'brain',id);mkdirSync(brain,{recursive:true});
 for(let i=0;i<257;i++)mkdirSync(join(brain,'empty-'+i));
 expect(saveAntigravitySession(store,join(root,token),id,[])).toBe(false);
 expect(existsSync(join(root,token,'antigravity-session.json'))).toBe(false);
});
