// @vitest-environment node
import { expect, it } from 'vitest';
import { normalizedUsage, antigravityCounters, antigravityUsage } from './provider-token-usage.mjs';
it('distinguishes unknown from reported zero and bounds all numeric counters',()=>{
 expect(normalizedUsage(10,2)).toEqual({inputTokens:10,outputTokens:2});
 expect(normalizedUsage(10,2,{cachedInputTokens:0})).toMatchObject({cachedInputTokens:0});
 for(const value of [-1,1.2,NaN,Infinity,1e12,'3']) expect(normalizedUsage(value,2)).toBeUndefined();
 expect(normalizedUsage(10,2,{cachedInputTokens:11})).toBeUndefined();expect(normalizedUsage(10,2,{cachedInputTokens:8,cacheWriteInputTokens:3})).toBeUndefined();
});
it('normalizes real AGY cumulative uncached/cache counters by per-turn deltas',()=>{
 const a={input_tokens:18854,output_tokens:134,cache_read_tokens:0},b={input_tokens:21279,output_tokens:186,cache_read_tokens:16797},c={input_tokens:23607,output_tokens:238,cache_read_tokens:33970};
 expect(antigravityUsage(a)).toEqual({inputTokens:18854,outputTokens:134,cachedInputTokens:0});
 expect(antigravityUsage(b,a,true)).toEqual({inputTokens:19222,outputTokens:52,cachedInputTokens:16797});
 expect(antigravityUsage(c,b,true)).toEqual({inputTokens:19501,outputTokens:52,cachedInputTokens:17173});
});
it('omits ambiguous resumed, drifted or malformed usage without inventing zero',()=>{
 const a={input_tokens:10,output_tokens:2,cache_read_tokens:5};
 expect(antigravityUsage(a,undefined,true)).toBeUndefined();expect(antigravityUsage({input_tokens:9,output_tokens:2,cache_read_tokens:5},a,true)).toBeUndefined();
 expect(antigravityUsage({input_tokens:10,output_tokens:2})).toEqual({inputTokens:10,outputTokens:2});
 expect(antigravityCounters({input_tokens:1,output_tokens:0,cache_read_tokens:-1})).toBeUndefined();
});

it('preserves Codex inclusive cached counters and Claude separate cache read/write counters', async()=>{
 const {createAgentProtocol}=await import('./agent-protocol.mjs');const codex:any[]=[],claude:any[]=[];
 const p=createAgentProtocol('codex-app-server',{cwd:'/fixture',mode:'read-only',prompt:'hello',send(){},usage:u=>codex.push(u)});
 const push=(v:object)=>p.push(JSON.stringify(v)+'\n');p.start();push({id:1,result:{userAgent:'fixture'}});push({id:2,result:{sandbox:{type:'readOnly'},approvalPolicy:'never',thread:{id:'t'}}});push({id:3,result:{turn:{id:'turn',status:'inProgress'}}});
 push({method:'thread/tokenUsage/updated',params:{threadId:'foreign',tokenUsage:{last:{inputTokens:100,outputTokens:2,cachedInputTokens:90}}}});
 push({method:'thread/tokenUsage/updated',params:{threadId:'t',turnId:'turn',tokenUsage:{last:{inputTokens:100,outputTokens:2,cachedInputTokens:90},modelContextWindow:200000}}});
 expect(codex).toEqual([{inputTokens:100,outputTokens:2,cachedInputTokens:90,contextWindow:200000}]);p.abort();
 const c=createAgentProtocol('claude-control',{cwd:'/fixture',mode:'workspace-write',sessionId:'s',stdin:JSON.stringify({type:'user',message:{role:'user',content:'hello'}}),send(){},usage:u=>claude.push(u)});
 c.start();c.push(JSON.stringify({type:'control_response',response:{subtype:'success',request_id:'specpilot-initialize',response:{current_permission_mode:'default'}}})+'\n');
 c.push(JSON.stringify({type:'result',subtype:'success',session_id:'s',result:'done',usage:{input_tokens:10,output_tokens:2,cache_read_input_tokens:80,cache_creation_input_tokens:10}})+'\n');
 expect(claude).toEqual([{inputTokens:100,outputTokens:2,cachedInputTokens:80,cacheWriteInputTokens:10}]);c.finish();
});
