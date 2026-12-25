import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, cpSync, readdirSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { runCli } from '../../src/services/provider-cli.ts';
import { resolveProvider } from '../../src/services/provider-readiness.ts';
import { type AgentProfile } from '../../src/domain/project/types.ts';
import { type AgentProcessHandle } from '../../src/domain/project/types.ts';
import { cancelDurableProcess } from '../../src/server/process/durable-process.ts';
import { fixtures, seedWorkspace, specification, type FixtureId } from './fixtures.mts';
import { executeCase, type Group } from './controller.mts';
import { save, treeHash, command, startWeb, isolatedCommand } from './runtime.mts';
import { browserLoop, libraryLoop } from './verification.mts';
import { libraryHoldout, adminHoldout, type Check } from './holdout.mts';
import { selectCases } from './selection.mts';
import { stableAdminLoop } from './admin-acceptance.mts';
const repository=resolve('.');
const verifierMode=process.env.SPECPILOT_BENCHMARK_VERIFIER ?? 'model-script';
if(!['model-script','stable'].includes(verifierMode))throw Error('Unknown benchmark verifier');
const selection=selectCases(process.env.SPECPILOT_BENCHMARK_CASES);
const denyNativeMcp=process.env.SPECPILOT_BENCHMARK_DENY_MCP==='1';
const root=resolve(process.env.SPECPILOT_BENCHMARK_ROOT||'.specpilot/evidence/direct-benchmark-20261118/matrix-v4');
mkdirSync(root,{recursive:true,mode:0o700});
if(existsSync(join(root,'started.json')))throw Error('Matrix already exists; refusing to overwrite or silently rerun');
const raw=await(await fetch('http://127.0.0.1:4317/api/settings')).json();const settings=raw.settings||raw;
const execution=await resolveProvider(settings,'implementation','execution');const review=verifierMode==='model-script'?await resolveProvider(settings,'testing','review'):undefined;const thinking=await resolveProvider(settings,'planning','thinking');
if(execution.kind!=='cli'||!['codex','antigravity'].includes(execution.id))throw Error('Experiment requires explicitly supported resumable CLI');
const revision=(file:string)=>createHash('sha256').update(readFileSync(resolve('scripts/direct-benchmark',file))).digest('hex');
const workspaceRoot=mkdtempSync(join(tmpdir(),'specpilot-direct-matrix-'));
const active=new Map<string,AgentProcessHandle>();const abort=new AbortController();
process.on('SIGINT',()=>abort.abort(Error('runner interrupted (SIGINT)')));process.on('SIGTERM',()=>abort.abort(Error('runner interrupted (SIGTERM')));
const route=(p:AgentProfile)=>({provider:p.id,model:p.model});
save(join(root,'started.json'),{startedAt:new Date().toISOString(),workspaceRoot,verifierMode,verifierRevision:verifierMode==='stable'?Object.fromEntries(['browser-check-runner.mts','admin-controls.mts','admin-acceptance.mts','../../src/server/prototypeText.ts'].map(name=>[name,revision(name)])):null,routing:{execution:route(execution),review:review?route(review):null,thinking:route(thinking)},nativeExecutionMode:'Requested AGY auto+sandbox per child; CLI may use account default (native warning observed); fresh project unless resuming',budgetMs:1800000,maxRounds:5,repetitions:2,fixtureSpecHash:revision('fixtures.mts'),holdoutHash:revision('holdout.mts'),scoringFrozenBeforeRuns:true,commonExecutionPolicy:'All groups: native sandbox, local unit/build self-tests; browser checks run independently by host, no unsandboxed retry.',dependencyLayout:'Local COW dependency copies per admin trial; no external node_modules symlink.',holdoutBoundary:'Not supplied to agents, outside workspaces, hash checked; native AGY tool backend filesystem isolation is not claimed',acceptanceConfirmation:'Experimental specifications fixed under user-delegated judgement; not individually signed by user',fairness:'A/B/C use the configured execution provider/model; this is a native-Agent comparison, not a Codex-only benchmark',decisionRule:'Proceed to two more product classes only if C improves holdout by >=2 of16 checks (admin) or >=1 of8 (library) on average, or reduces measured human minutes by >=25%, with no additional core regression; two repetitions are directional only'});
for(const id of ['admin','library'] as const)writeFileSync(join(root,id+'-spec.md'),specification(id),{mode:0o600});
// Discover all workspace locations before any writer runs so sibling trials
// can be concealed, regardless of matrix order.
const cases=selection.map(c=>({...c,workspace:join(workspaceRoot,c.id)}));
save(join(root,'selection.json'),{caseIds:cases.map(c=>c.id),totalDesigned:12,selected:cases.length,completionScope:'Only selected cases, not the full original matrix'});
save(join(root,'tool-scope.json'),{denyNativeMcp,policy:denyNativeMcp?'AGY per-session deny mcp(*); local workspace only; changed conditions, report separately':'Original native configuration'});
for(const c of cases){seedWorkspace(c.fixture,c.workspace,repository);mkdirSync(join(workspaceRoot,c.id+'-verifier'),{recursive:true});}
const secrets:string[]=[]; // Runtime credentials remain in the CLI's own store.
const runModel=async(profile:AgentProfile,workspace:string,prompt:string,recordRoot:string,deadline:number,signal:AbortSignal,sessionId?:string)=>{
 const promptBytes=Buffer.byteLength(prompt);if(promptBytes>5120)throw Error(`Entry prompt exceeded 5KiB (${promptBytes})`);
 const protectedPaths=[root,resolve('scripts/direct-benchmark'),resolve('.git'),...cases.flatMap(c=>[c.workspace,join(workspaceRoot,c.id+'-verifier')]).filter(path=>path!==workspace)];
 const wrapper=isolatedCommand({root:join(workspaceRoot,'wrappers'),workspace,protectedPaths,command:profile.command!,name:randomUUID(),nativeAuto:profile.id==='antigravity',nativeSandbox:profile.id==='codex',denyNativeMcp});
 const started=Date.now();const events:Array<Record<string,unknown>>=[];
 const result=await runCli({...profile,command:wrapper},workspace,prompt,'workspace-write',Math.max(1,deadline-Date.now()),signal,undefined,undefined,undefined,{
   root:join(recordRoot,'supervisor'),deadlineAt:new Date(deadline).toISOString(),redactions:secrets,isCurrent:()=>true,
   onStart(handle){active.set(recordRoot,handle);save(join(recordRoot,'active-process.json'),handle);},onProgress(_handle,lines){for(const line of lines)events.push({at:line.at,stream:line.stream,line:line.line});},
   onEvent(_handle,event){if(event.type==='activity'||event.type==='tool')events.push(event);}
 },[],sessionId);
 active.delete(recordRoot);save(join(recordRoot,'provider-result.json'),{...result,elapsedMs:Date.now()-started,promptBytes,requestedProvider:profile.id,requestedModel:profile.model,requestedSession:sessionId||null,nativeExecutionMode:profile.id==='antigravity'?'requested auto+sandbox; account fallback possible':'workspace-write',events,contextTokens:null,contextMeasurement:'Actual input token/file-read totals unavailable from current normalized transport; promptBytes is not total context.'});
 if(result.code!==0)throw Error(`Provider exited ${result.code}`);if(!result.sessionId)throw Error('Provider did not return a session identity');
 if(sessionId&&result.sessionId!==sessionId)throw Error('Session changed during continuation');return result;
};
const results:Array<Record<string,unknown>>=[];
for(const c of cases){
 abort.signal.throwIfAborted();const trial=join(root,c.id);mkdirSync(trial,{recursive:true,mode:0o700});
 const started=Date.now(),deadline=started+1800000;const timeout=AbortSignal.timeout(1800000),signal=AbortSignal.any([abort.signal,timeout]);let sessionId:string|undefined;let web:Awaited<ReturnType<typeof startWeb>>|undefined;let verifierScript:string|undefined;let verifierTime=0;let phase:'generation'|'verification'='generation';
 let implementationBaseline:string;const initialHash=treeHash(c.workspace);save(join(trial,'started.json'),{...c,startedAt:new Date(started).toISOString(),initialHash,delivery:'browser-local implementation' });
 console.log(JSON.stringify({event:'start',id:c.id,provider:execution.id,model:execution.model}));
 let outcome:Record<string,unknown>;
 try {
  if(c.group!=='A'){writeFileSync(join(c.workspace,'REQUIREMENTS.md'),fixtures[c.fixture].original);writeFileSync(join(c.workspace,'ACCEPTANCE.md'),specification(c.fixture));}
  implementationBaseline=treeHash(c.workspace);
  outcome=await executeCase({group:c.group,deadline,maxRounds:5,signal},{
   generate:async(round,feedback)=>{
    phase='generation';web?.stop();web=undefined;const turn=join(trial,`turn-${round}`);mkdirSync(turn,{recursive:true});
    const content=feedback|| (c.group==='A'?fixtures[c.fixture].original:`${fixtures[c.fixture].original}\n具体行为规格与能力边界见工作区 REQUIREMENTS.md 和 ACCEPTANCE.md。自行读文件、实现并运行自测，保留同一份代码，不需要额外生成规划文档。`);
    const prompt=content+'\n统一执行约束：保持原生沙箱，在工作区运行单元测试和构建自测。浏览器验收由宿主负责，本轮不要自行启动浏览器或使用浏览器自动化工具。遇到权限拒绝立即报告，不关闭沙箱，不重试被拒动作。'+(denyNativeMcp?'\n此次任务所需资料均在当前工作区。只使用本地文件与终端工具；不调用MCP，不读取SpecPilot项目上下文或其它项目。':'');
    save(join(turn,'request.json'),{prompt,sessionId:sessionId||null,deadline,mode:'workspace-write'});
    const result=await runModel(execution,c.workspace,prompt,turn,deadline,signal,sessionId);sessionId=result.sessionId;
   },
   validate:async()=>{
    phase='verification';signal.throwIfAborted();if(c.fixture==='library')return libraryLoop(c.workspace,signal);
    if(!web)web=await startWeb(c.workspace,signal);
    if(verifierMode==='stable'){
     const stamp=Date.now();
     try{return await stableAdminLoop({url:web.url,evidence:trial,signal});}
     finally{verifierTime+=Date.now()-stamp;}
    }
    if(!verifierScript){
     if(!review)throw Error('Model-script verifier requires a review provider');
     const stamp=Date.now();const verifier=join(workspaceRoot,c.id+'-verifier');mkdirSync(verifier,{recursive:true});
     // Copy source separately: independent verifier sees implementation, never
     // the writer conversation or the final holdout suite.
     cpSync(c.workspace,join(verifier,'app'),{recursive:true,filter:source=>!source.includes('/node_modules')&&!source.includes('/.git')});
     writeFileSync(join(verifier,'SPEC.md'),specification('admin'));
     const script=join(verifier,'validate.mjs');
     const prompt=`你是独立产品验收工程师。读取SPEC.md和app源码，应用正在${web.url}运行。只在当前目录编写validate.mjs，导出async function validate(page,{viewport})，由宿主传入Playwright Page（已打开应用；每个操作默认超时5秒，整个validate每个视口上限90秒，不是总共5秒），分别在桌面和手机新context执行。每个视口都要返回完整8项，桌面核对桌面操作与溢出，手机严格核对390×844。打开表单后等待初始化完成再输入或断言；使用有界轮询等待异步渲染，步骤失败后关闭残留弹窗，避免级联误报。不得修改app或规格，不能访问写代码会话。按控件role/label/可见文字定位，不要求新增data属性。每个ADM-1..ADM-8至少返回一项{id,status:"passed"|"failed"|"unverified",detail}，无运行证据不判通过；断言失败捕获到对应需求，尽量继续；脚本/定位不确定用unverified，产品缺失或实际不符合用failed。覆盖新建(样本:循环橙子笔,SKU LOOP-401)、必填/重复SKU/负价/小数库存、编辑、搜索分类、删除取消/确认、刷新持久化、无溢出和真实能力。优先识别原生confirm与页面确认两种实现。脚本只用传入的page，不导入playwright，不读取其他文件，不发外网；不要把app实际行为当成预期结果。保持原生sandbox，仅可用node --check validate.mjs检查语法，不启动浏览器或请求沙箱外执行；宿主会执行脚本。完成后结束。`;
     const records=join(trial,'verifier-generation');mkdirSync(records,{recursive:true});try{await runModel(review,verifier,prompt,records,deadline,signal);}finally{verifierTime+=Date.now()-stamp;}if(!existsSync(script))throw Error('Independent verifier did not write validate.mjs');
     verifierScript=join(trial,'validate.mjs');cpSync(script,verifierScript);save(join(trial,'verifier-metadata.json'),{provider:review.id,model:review.model,sha256:createHash('sha256').update(readFileSync(script)).digest('hex'),elapsedMs:Date.now()-stamp});
    }
    return browserLoop(verifierScript,web.url,trial,signal);
   },record:event=>{writeFileSync(join(trial,'loop-events.ndjson'),JSON.stringify({...event,at:new Date().toISOString()})+'\n',{flag:'a',mode:0o600});}
  });
 } catch(e){outcome={phase,status:signal.aborted?'cancelled-or-timed-out':'execution-blocked',error:String(e)};}
 finally{for(const [key,handle] of active){if(key.startsWith(trial)){cancelDurableProcess(handle);active.delete(key);}}web?.stop();web=undefined;}
 if(revision('holdout.mts')!==JSON.parse(readFileSync(join(root,'started.json'),'utf8')).holdoutHash)throw Error('Holdout changed; stop matrix');
 const elapsedMs=Date.now()-started;if(treeHash(c.workspace)===(implementationBaseline!||initialHash)&&outcome.status==='generated')outcome={...outcome,status:'no-implementation-change'};let holdout:Check[]=[];
 // Final scoring is never fed back into any model, and has its own bounded
 // budget. Every trial receives identical frozen checks and fresh state.
 try{
  if(c.fixture==='library')holdout=await libraryHoldout(c.workspace);
  else {web=await startWeb(c.workspace,AbortSignal.timeout(120000));holdout=await adminHoldout(web.url,trial);}
 }catch(e){holdout=[{id:'evaluation',status:'unverified',detail:String(e)}];}finally{web?.stop();}
 const artifact=join(trial,'artifact');cpSync(c.workspace,artifact,{recursive:true,verbatimSymlinks:true,filter:path=>!path.split('/').some(part=>['node_modules','.git','dist','.vite','coverage'].includes(part))});
 if(treeHash(artifact)!==treeHash(c.workspace))throw Error('Artifact archive differs from scored workspace');
 const result={...c,...outcome,elapsedMs,verifierTimeMs:verifierTime,holdout,passed:holdout.filter(x=>x.status==='passed').length,failed:holdout.filter(x=>x.status==='failed').length,unverified:holdout.filter(x=>x.status==='unverified').length,initialHash,finalHash:treeHash(c.workspace),sessionId,manualInterventions:0,humanMinutes:null,subjectiveScore:null,scopeOmissions:'Derived only from failed or unverified requirement IDs; review manually before product claims'};
 save(join(trial,'result.json'),result);results.push(result);save(join(root,'results.json'),results);console.log(JSON.stringify({event:'terminal',id:c.id,status:outcome.status,passed:result.passed,failed:result.failed,unverified:result.unverified,elapsedMs}));
 if(abort.signal.aborted)break;
 if(outcome.status==='execution-blocked'||outcome.status==='no-implementation-change'){save(join(root,'blocked.json'),{case:c.id,reason:outcome,completed:results.length});break;}
}
const successful=results.filter(result=>['generated','passed'].includes(String(result.status))).length;
save(join(root,results.length===cases.length?'completed.json':'incomplete.json'),{completedAt:new Date().toISOString(),count:results.length,selectedCount:cases.length,successful,blockedOrFailed:results.length-successful,allSelectedReachedTerminal:results.length===cases.length,allSelectedCompletedSuccessfully:successful===cases.length,holdoutHash:revision('holdout.mts'),fixtureSpecHash:revision('fixtures.mts')});
console.log(JSON.stringify({event:results.length===cases.length?'selected-cases-finished':'matrix-stopped',count:results.length,successful,blockedOrFailed:results.length-successful}));
