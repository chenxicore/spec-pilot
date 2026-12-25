import { chromium } from 'playwright';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { libraryHoldout, type Check } from './holdout.mts';
import { command } from './runtime.mts';
import type { Observation } from './controller.mts';
/** Public loop checks intentionally differ in data and cases from holdout. */
export async function libraryLoop(workspace:string,signal:AbortSignal):Promise<Observation> {
 const modulePath=pathToFileURL(join(workspace,'src/task-store.mjs')).href;
 const probe=`import assert from 'node:assert/strict';import {createTaskStore} from ${JSON.stringify(modulePath)};const s=createTaskStore();const a=s.addTask({title:'  Orange  '}),b=s.addTask({title:'Blue',priority:'low'});assert.equal(a.title,'Orange');assert.equal(a.status,'pending');s.completeTask(a.id);assert.equal(s.listTasks({status:'done',query:'ORANGE'}).length,1);assert.equal(s.deleteTask(b.id),true);const r=createTaskStore(JSON.parse(s.exportTasks()));assert.equal(r.listTasks()[0].status,'done');assert.throws(()=>s.addTask({title:' '}),e=>e.code==='INVALID_INPUT');console.log('loop passed');`;
 const result=await command(process.execPath,['--input-type=module','-e',probe],workspace,signal,20000);
 return result.code===0?{status:'passed',productFailures:[],infrastructureErrors:[]}:{status:'failed',productFailures:[`任务库公开路径失败：${result.stderr.slice(-3000)}`],infrastructureErrors:[]};
}
export async function browserLoop(script:string,url:string,evidence:string,signal:AbortSignal):Promise<Observation> {
 const browser=await chromium.launch({headless:true});
 try {
  const imported=await import(pathToFileURL(script).href+'?run='+Date.now());if(typeof imported.validate!=='function')return {status:'unverified',productFailures:[],infrastructureErrors:['验证器未导出validate']};
  const failures:string[]=[],infra:string[]=[];
  for(const [name,width,height] of [['desktop',1440,900],['mobile',390,844]] as const){
   signal.throwIfAborted();const context=await browser.newContext({viewport:{width,height}});const page=await context.newPage();page.setDefaultTimeout(5000);
   try{
    await page.goto(url,{waitUntil:'networkidle',timeout:15000});
    let timeout: ReturnType<typeof setTimeout>;
    const results=await Promise.race([imported.validate(page,{viewport:name}),new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('验证脚本超过90秒')),90000);})]).finally(()=>clearTimeout(timeout!)) as Check[];
    if(!Array.isArray(results)||new Set(results.map(x=>x.id)).size!==8||results.some(x=>!/^ADM-[1-8]$/.test(x.id)||!['passed','failed','unverified'].includes(x.status)||typeof x.detail!=='string'))infra.push(`${name}: 验证结果格式或需求覆盖不完整`);
    else for(const result of results){if(result.status==='failed')failures.push(`${result.id} ${name}: ${result.detail}`);if(result.status==='unverified')infra.push(`${result.id} ${name}: ${result.detail}`);}
   }catch(e){infra.push(`${name}: ${String(e)}`);}
   await page.screenshot({path:join(evidence,`loop-${name}-${Date.now()}.png`)}).catch(()=>{});await context.close();
  }
  return {status:infra.length?'unverified':failures.length?'failed':'passed',productFailures:failures,infrastructureErrors:infra};
 } finally{await browser.close();}
}
