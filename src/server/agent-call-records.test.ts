// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, symlinkSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { createAgentCallRecorder, readAgentCallRecord, redactAgentCallText } from './process/agent-call-records.mjs';
import { runCli } from '../services/provider-cli';
import { runProcess } from '../services/provider-process';
import { getDefaultProfiles } from '../services/provider-adapters';
const directories: string[] = [];
afterEach(() => directories.splice(0).forEach(path => rmSync(path,{recursive:true,force:true})));
function fixture() { const root = mkdtempSync(join(tmpdir(),'specpilot-call-')); directories.push(root); const id=randomUUID(); return {root,id,recorder:createAgentCallRecorder({root,id,projectId:'p',taskId:'t',providerId:'antigravity',providerName:'Antigravity CLI',secrets:['configured-super-secret']})}; }
describe('bounded public Agent call records', () => {
  it('redacts configured and recognizable credentials before persistence, including interrupted prefixes', async () => {
    const {root,id,recorder}=fixture();
    recorder.begin('apiKey="private-value"\nBearer bearer-value\nhttps://user:password@host/path?token=query-secret\nconfigured-super-secret');
    recorder.reply('visible response\n'+ 'x'.repeat(300) + ' configured-super-');
    await new Promise(resolve=>setTimeout(resolve,300));
    expect(JSON.stringify(readAgentCallRecord(root,id))).not.toMatch(/private-value|bearer-value|query-secret|configured-super-/);
    recorder.finish('cancelled');
    const record=readAgentCallRecord(root,id)!;
    expect(record.calls[0]).toMatchObject({status:'cancelled',reply:expect.stringContaining('visible response')});
    expect(JSON.stringify(record)).not.toMatch(/private-value|bearer-value|query-secret|configured-super-/);
    expect(statSync(join(root,'calls',id+'.json')).mode & 0o777).toBe(0o600);
    expect(redactAgentCallText('-----BEGIN PRIVATE KEY-----\nprivate\n-----END PRIVATE KEY-----')).not.toContain('private');
  });
  it('bounds request/reply bodies, keeps recent calls and preserves final replies when tool activity arrives later', () => {
    const {root,id,recorder}=fixture();
    for(let i=0;i<10;i++) { recorder.begin('p'.repeat(70000)); recorder.reply('r'.repeat(70000)); recorder.finish('succeeded'); recorder.tool('read_file','done'); }
    const record=readAgentCallRecord(root,id)!;
    expect(record.calls).toHaveLength(8); expect(record.omittedCalls).toBe(2);
    expect(record.calls[0]).toMatchObject({requestTruncated:true,replyTruncated:true});
    expect(record.calls[0].request).toHaveLength(65536);expect(record.calls[0].reply).toHaveLength(65536);
    expect(record.calls[7].tools[0]).toMatchObject({name:'read_file',status:'done'});
  });
  it('rejects traversal and symlink reads and degrades gracefully if recording storage fails', () => {
    const {root,id}=fixture();
    mkdirSync(join(root,'calls'));writeFileSync(join(root,'outside'),'{}');symlinkSync(join(root,'outside'),join(root,'calls',id+'.json'));
    expect(readAgentCallRecord(root,id)).toBeUndefined();expect(readAgentCallRecord(root,'../outside')).toBeUndefined();
    const broken=join(root,'not-a-directory');writeFileSync(broken,'x');
    const writer=createAgentCallRecorder({root:broken,id:randomUUID()});
    expect(()=>{writer.begin('hello');writer.finish('failed');}).not.toThrow();
  });
  it.each([false,true])('records actual public wire replies in foreground/durable execution (durable=%s)', async durable => {
    const {root,id,recorder}=fixture();recorder.begin('actual private prompt configured-super-secret');
    const source=`const e=v=>console.log(JSON.stringify(v));e({event:'step_update',step_update:{step_type:'user_input',text_delta:'ECHO_PRIVATE'}});e({event:'step_update',step_update:{step_type:'tool',tool_info:{name:'read_file',parameters:'TOOL_PRIVATE',output:'TOOL_PRIVATE'},state:'DONE'}});e({event:'step_update',step_update:{step_type:'agent_response',text_delta:'PUBLIC_REPLY configured-super-secret'}});e({event:'result',result:{status:'SUCCESS',response:'PUBLIC_REPLY configured-super-secret'}});`;
    if(durable){
      const command=join(root,'agy');writeFileSync(command,`#!${process.execPath}
if (process.argv.includes('--help')) { console.log('--dangerously-skip-permissions'); process.exit(0); }
process.stdin.resume();process.stdin.on('end',()=>{${source}});`,{mode:0o700});
      const profile={...getDefaultProfiles().find(p=>p.id==='antigravity')!,command,enabled:true};
      await runCli(profile,root,'actual private prompt configured-super-secret','workspace-write',5000,undefined,undefined,undefined,undefined,{root,isCurrent:()=>true,onStart(){},onProgress(){},callRecord:{id,secrets:['configured-super-secret']}});
    } else await runProcess(process.execPath,['-e',source],root,5000,undefined,process.env,undefined,undefined,'antigravity-jsonl','off',undefined,recorder);
    const record=readAgentCallRecord(root,id)!;
    expect(record.calls[0]).toMatchObject({status:'succeeded',reply:'PUBLIC_REPLY [已脱敏]'});
    expect(JSON.stringify(record)).not.toMatch(/ECHO_PRIVATE|TOOL_PRIVATE|configured-super-secret/);
    expect(record.calls[0].tools[0].name).toBe('read_file');
  });
});
