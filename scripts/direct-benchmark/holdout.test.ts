// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const libraryHoldout = async (workspace: string) => { const result = await command(process.execPath, ['--import','tsx','--input-type=module','-e', `import {libraryHoldout} from ${JSON.stringify(pathToFileURL(resolve('scripts/direct-benchmark/holdout.mts')).href)};console.log(JSON.stringify(await libraryHoldout(${JSON.stringify(workspace)})))`], process.cwd(), new AbortController().signal); if(result.code)throw Error(result.stderr); return JSON.parse(result.stdout) as Array<{status:string}>; };
import { isolatedCommand, command } from './runtime.mts';
const roots:string[]=[];
afterEach(()=>roots.splice(0).forEach(root=>rmSync(root,{recursive:true,force:true})));
const temp=()=>{const p=mkdtempSync(join(tmpdir(),'direct-holdout-'));roots.push(p);return p;};
describe('frozen independent evaluation',()=>{
 it('detects missing module behavior without changing the fixture',async()=>{const root=temp();mkdirSync(join(root,'src'));writeFileSync(join(root,'src/task-store.mjs'),'export function createTaskStore(){throw Error("missing")}');const result=await libraryHoldout(root);expect(result).toHaveLength(8);expect(result.every(x=>x.status==='failed')).toBe(true);expect(readFileSync(join(root,'src/task-store.mjs'),'utf8')).toContain('missing');});
 it('scores a complete independent reference correctly',async()=>{const root=temp();mkdirSync(join(root,'src'));writeFileSync(join(root,'src/task-store.mjs'),`
 export function createTaskStore(initial=[]){
 const invalid=()=>{throw Object.assign(Error('invalid'),{code:'INVALID_INPUT'})};
 const clone=x=>structuredClone(x);const valid=t=>t&&typeof t.title==='string'&&t.title.trim()&&['low','normal','high'].includes(t.priority)&&['pending','done'].includes(t.status)&&typeof t.id==='string'&&t.id;
 if(!Array.isArray(initial)||initial.some(t=>!valid(t))||new Set(initial.map(t=>t.id)).size!==initial.length)invalid();let items=clone(initial);let n=0;
 return {addTask(arg){if(!arg||typeof arg.title!=='string'||!arg.title.trim()||!['low','normal','high'].includes(arg.priority??'normal'))invalid();let id;do{id='id-'+(++n)}while(items.some(x=>x.id===id));let t={id,title:arg.title.trim(),priority:arg.priority??'normal',status:'pending'};items.push(t);return clone(t)},listTasks(arg={}){if(!arg||typeof arg!=='object'||arg.status!==undefined&&!['pending','done'].includes(arg.status)||arg.query!==undefined&&typeof arg.query!=='string')invalid();return clone(items.filter(t=>(!arg.status||t.status===arg.status)&&(!arg.query||t.title.toLowerCase().includes(arg.query.toLowerCase()))))},completeTask(id){let t=items.find(t=>t.id===id);if(!t)throw Object.assign(Error('missing'),{code:'NOT_FOUND'});t.status='done';return clone(t)},deleteTask(id){let n=items.length;items=items.filter(t=>t.id!==id);return n!==items.length},exportTasks(){return JSON.stringify(items)}};
 }`);const result=await libraryHoldout(root);expect(result.filter(x=>x.status!=='passed')).toEqual([]);});
 it.skipIf(process.platform!=='darwin')('keeps evaluator content unreadable and unwritable to model processes',async()=>{const root=temp(),privateRoot=temp();writeFileSync(join(privateRoot,'answer'),'HIDDEN');const wrapper=isolatedCommand({root:join(root,'wrapper'),workspace:root,protectedPaths:[privateRoot],command:process.execPath,name:'node'});const result=await command(wrapper,['-e',`const fs=require('fs');for(const op of [()=>fs.readFileSync(${JSON.stringify(join(privateRoot,'answer'))}),()=>fs.writeFileSync(${JSON.stringify(join(privateRoot,'answer'))},'changed')]){try{op();process.exit(2)}catch{}}`],root,new AbortController().signal);expect(result.code).toBe(0);expect(readFileSync(join(privateRoot,'answer'),'utf8')).toBe('HIDDEN');});
});
