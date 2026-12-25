// @vitest-environment node
import express from 'express';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { registerAgentCallRoutes } from './agent-call-routes';
import { createAgentCallRecorder, readAgentCallRecord } from './process/agent-call-records.mjs';
import type { AgentTask } from '../domain/project/types';
it('reads only a project/task-owned call, never arbitrary paths or another project, and does not cache replies', async () => {
 const root=mkdtempSync(join(tmpdir(),'specpilot-call-api-')),id=randomUUID();
 const writer=createAgentCallRecorder({root,id,projectId:'p',taskId:'t'});writer.begin('request');writer.reply('partial reply');
 let task: AgentTask | undefined={id:'t',title:'task',agent:'CLI',status:'interrupted',progress:0,detail:'',callRecordId:id};
 const app=express();registerAgentCallRoutes(app,{agentTaskView:()=>task,agentProcessRoot:()=>root});
 const server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
 const address=server.address();const base=`http://127.0.0.1:${typeof address==='object'&&address?address.port:0}`;
 try{
  let response=await fetch(base+'/api/projects/p/agent/tasks/t/calls');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect((await response.json()).record.calls[0]).toMatchObject({request:'request',status:'interrupted'});
  expect(readAgentCallRecord(root,id)!.calls[0].status).toBe('running');
  expect((await(await fetch(base+'/api/projects/other/agent/tasks/t/calls')).json()).record).toBeNull();
  expect((await(await fetch(base+'/api/projects/p/agent/tasks/other/calls')).json()).record).toBeNull();
  task={...task!,callRecordId:'../../outside'};
  expect((await(await fetch(base+'/api/projects/p/agent/tasks/t/calls')).json()).record).toBeNull();
  task=undefined;response=await fetch(base+'/api/projects/p/agent/tasks/t/calls');expect(response.status).toBe(404);
 }finally{writer.finish('interrupted');await new Promise<void>(resolve=>server.close(()=>resolve()));rmSync(root,{recursive:true,force:true});}
});
