// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it } from 'vitest';
import { createProviderModelCatalogReader, discoverProviderModels } from './provider-models';
import { cliArgs, getDefaultProfiles } from './provider-adapters';
import type { AgentProfile, AppSettings } from '../domain/project/types';
const roots:string[]=[];afterEach(()=>roots.splice(0).forEach(root=>rmSync(root,{recursive:true,force:true})));
function fixture(id:AgentProfile['id'],behavior='success'){
 const root=mkdtempSync(join(tmpdir(),'specpilot-models-'));roots.push(root);const command=join(root,'agent');
 const script=`#!${process.execPath}
import fs from 'node:fs';
const id=${JSON.stringify(id)},behavior=${JSON.stringify(behavior)};
fs.appendFileSync(${JSON.stringify(join(root,'invocations'))},'call\\n');
if(id==='codex'){
 let b='';process.stdin.on('data',c=>{b+=c;let n;while((n=b.indexOf('\\n'))>=0){const m=JSON.parse(b.slice(0,n));b=b.slice(n+1);fs.appendFileSync(${JSON.stringify(join(root,'requests'))},JSON.stringify(m)+'\\n');if(m.id===1)console.log(JSON.stringify({id:1,result:{userAgent:'fixture'}}));if(m.id===2){if(behavior==='malformed'){console.log('private malformed payload');process.exit(0);}if(behavior==='oversized'){console.log('X'.repeat(600000));return;}console.log(JSON.stringify({id:2,result:{data:[{id:'a',model:'codex-local-model',displayName:'Local model'},{id:'a',model:'codex-local-model',displayName:'Local model'},{id:'hidden',model:'hidden-model',hidden:true},{model:'bad id'},{model:'new-custom-model',displayName:'Another model'}]}}));}}});
}else if(behavior==='error'){console.error('private authentication token');process.exit(1);}
else if(id==='antigravity'){console.log('Fetching available models...');console.log('agy-real-model\\tNative model');console.log('bad id\\tbad');}
else console.log('vendor/native-model\\ninvalid header');
`;
 writeFileSync(command,script,{mode:0o700});return{root,profile:{...getDefaultProfiles().find(p=>p.id===id)!,command,enabled:true}};
}
it('queries native Codex models without starting any thread or generation',async()=>{
 const{root,profile}=fixture('codex');const result=await discoverProviderModels(profile);
 expect(result).toMatchObject({providerId:'codex',source:'agent',models:[{id:'codex-local-model',label:'Local model'},{id:'new-custom-model',label:'Another model'}]});
 const requests=readFileSync(join(root,'requests'),'utf8').trim().split('\n').map(l=>JSON.parse(l));
 expect(requests.map(r=>r.method)).toEqual(['initialize','initialized','model/list']);
});
it.each(['malformed','oversized'])('fails gracefully on Codex %s metadata without exposing raw diagnostics',async behavior=>{
 const{profile}=fixture('codex',behavior);const result=await discoverProviderModels(profile);
 expect(result.source).toBe('unavailable');expect(result.models).toEqual([]);expect(JSON.stringify(result)).not.toContain('private');
});
it.each(['antigravity','opencode'] as const)('reads %s model IDs from the native list',async id=>{
 const{profile}=fixture(id);const result=await discoverProviderModels(profile);expect(result.source).toBe('agent');
 expect(result.models.map(m=>m.id)).toEqual([id==='antigravity'?'agy-real-model':'vendor/native-model']);
});
it('keeps unsupported Agent defaults/custom entry and bounds model API discovery to configured model',async()=>{
 expect(await discoverProviderModels(getDefaultProfiles().find(p=>p.id==='pi')!)).toMatchObject({source:'unavailable',models:[]});
 expect(await discoverProviderModels({...getDefaultProfiles()[0],model:'configured-model'})).toMatchObject({source:'configured',models:[{id:'configured-model',label:'configured-model'}]});
});
it('deduplicates concurrent lookups, refreshes on request and invalidates a changed command',async()=>{
 const{root,profile}=fixture('antigravity');const read=createProviderModelCatalogReader();let settings={agentProfiles:[profile]} as AppSettings;
 const [a,b]=await Promise.all([read(settings,'antigravity'),read(settings,'antigravity')]);expect(a).toEqual(b);
 await read(settings,'antigravity');expect(readFileSync(join(root,'invocations'),'utf8').trim().split('\n')).toHaveLength(1);
 await read(settings,'antigravity',true);expect(readFileSync(join(root,'invocations'),'utf8').trim().split('\n')).toHaveLength(2);
 const other=fixture('antigravity');settings={...settings,agentProfiles:[other.profile]};await read(settings,'antigravity');expect(readFileSync(join(other.root,'invocations'),'utf8')).toContain('call');
});
it('redacts discovery errors and leaves default CLI model arguments absent',async()=>{
 const{profile}=fixture('antigravity','error');expect(JSON.stringify(await discoverProviderModels(profile))).not.toContain('private');
 for(const id of ['codex','antigravity','claude','opencode'] as const){expect(cliArgs(id,'/tmp','prompt','read-only')).not.toContain('--model');expect(cliArgs(id,'/tmp','prompt','read-only','custom-id')).toEqual(expect.arrayContaining(['--model','custom-id']));}
});
