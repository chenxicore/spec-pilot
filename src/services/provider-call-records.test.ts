// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { requestModel } from './provider-model-client';
import { createAgentCallRecorder, readAgentCallRecord } from '../server/process/agent-call-records.mjs';
import type { AgentProfile, AppSettings } from '../domain/project/types';
afterEach(()=>vi.unstubAllGlobals());
it('records the actual embedded model request and streams only public content, excluding reasoning and tool arguments',async()=>{
 const root=mkdtempSync(join(tmpdir(),'specpilot-model-call-')),id=randomUUID(),secret='configured-secret-12345678';
 const recorder=createAgentCallRecorder({root,id,projectId:'p',taskId:'t',providerId:'embedded',secrets:[secret]});
 const encoder=new TextEncoder();
 let received='';
 vi.stubGlobal('fetch',vi.fn(async(_url,init)=>{
  received=init.body;
  return new Response(new ReadableStream({start(controller){
   const event=(value:object)=>controller.enqueue(encoder.encode('data: '+JSON.stringify(value)+'\n\n'));
   event({choices:[{delta:{reasoning_content:'PRIVATE_REASONING',tool_calls:[],content:'public '.repeat(80)+secret.slice(0,10)}}]});
   setTimeout(()=>{event({choices:[{delta:{content:secret.slice(10)},finish_reason:'stop'}]});controller.enqueue(encoder.encode('data: [DONE]\n\n'));controller.close();},700);
  }}),{headers:{'Content-Type':'text/event-stream'}});
 }));
 const profile:AgentProfile={id:'embedded',name:'embedded',enabled:true,kind:'model',endpoint:'http://model.test/v1',model:'chosen-model',capabilities:['implementation']};
 try{
  const pending=requestModel(profile,{} as AppSettings,[{role:'user',content:'actual prompt '+secret}],[],undefined,3000,recorder);
  await new Promise(resolve=>setTimeout(resolve,350));
  const partial=readAgentCallRecord(root,id)!;
  expect(partial.calls[0].reply).toContain('public');expect(JSON.stringify(partial)).not.toContain(secret.slice(0,10));
  await pending;
  const final=readAgentCallRecord(root,id)!;
  expect(JSON.parse(received)).toMatchObject({model:'chosen-model',stream:true,messages:[{role:'user',content:'actual prompt '+secret}]});
  expect(final.calls[0]).toMatchObject({status:'succeeded',format:'messages',reply:'public '.repeat(80)+'[已脱敏]'});
  expect(final.calls[0].request).toContain('actual prompt');
  expect(JSON.stringify(final)).not.toMatch(/PRIVATE_REASONING|configured-secret/);
 }finally{recorder.finish('interrupted');rmSync(root,{recursive:true,force:true});}
});
