// @vitest-environment node
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentProfile } from '../domain/project/types';
import { createAgentProtocol, type AgentWireFormat } from '../server/process/agent-protocol.mjs';
import { getDefaultProfiles, providerInvocation } from './provider-adapters';
import { runCli, shouldPreservePrototypeAfterVisualRepairFailure } from './provider-cli';
import { cliConnection } from './provider-readiness';

const directories: string[] = [];
afterEach(() => { directories.splice(0).forEach(path => rmSync(path, { recursive: true, force: true })); });
function root() { const path = mkdtempSync(join(tmpdir(), 'specpilot-wire-')); directories.push(path); return path; }
function fakeCli(id: AgentProfile['id'], behavior = 'success') {
  const cwd = root(); const command = join(cwd, 'agent');
  const source = `#!/usr/bin/env node
import fs from 'node:fs';
import { spawn } from 'node:child_process';
const id = ${JSON.stringify(id)}, behavior = ${JSON.stringify(behavior)};
const emit = value => process.stdout.write(JSON.stringify(value) + '\\n');
if (process.argv.includes('--version')) { console.log('fixture 1.0'); process.exit(0); }
if (process.argv.includes('--help')) {
  const help = '--input-format --output-format stream-json --mode auto plan --sandbox --new-project --conversation --model --effort --disable-slash-commands --dangerously-skip-permissions --include-partial-messages';
  console.log(behavior === 'legacy' ? 'legacy CLI' : behavior === 'missing-sandbox' ? help.replace('--sandbox', '') : behavior === 'missing-skip' ? help.replace('--dangerously-skip-permissions', '') : help);
  process.exit(0);
}
const output = () => {
  if (id === 'antigravity') {
    process.stderr.write('AGY_ERROR private token\\n');
    emit({event:'init',conversation_id:'fixture'});
    emit({event:'step_update',step_update:{step_type:'user_input',text_delta:'private token'}});
    emit({event:'step_update',step_update:{step_type:'tool',tool_info:{parameters:'private token',output:'private token'}}});
    if (behavior === 'hang') { setInterval(()=>{},1000); return; }
    if (behavior === 'late-write') {
      const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setTimeout(()=>require('fs').writeFileSync('late-write.txt','unexpected'),7000);setInterval(()=>{},1000)"],{stdio:'ignore'});
      fs.writeFileSync('descendant-pid.txt',String(child.pid));
      setInterval(()=>{},1000); return;
    }
    if (behavior === 'incomplete') return;
    emit({event:'step_update',step_update:{step_type:'agent_response',text_delta:'SPECPILOT_OK'}});
    emit({event:'result',result:{status:behavior === 'error' ? 'ERROR' : 'SUCCESS',response:'SPECPILOT_OK',...(behavior === 'error' ? {error:'private token'} : {})}});
  } else if (id === 'grok') {
    const path = process.argv[process.argv.indexOf('--prompt-file') + 1];
    fs.writeFileSync('prompt-evidence.json', JSON.stringify({ path, mode: fs.statSync(path).mode & 511, content: fs.readFileSync(path, 'utf8') }));
    if (behavior === 'hang') { setInterval(()=>{},1000); return; }
    console.log('SPECPILOT_OK');
  } else if (id === 'codex') {
    emit({type:'thread.started',thread_id:'test-thread'});
    emit({type:'item.completed',item:{type:'agent_message',text:'SPECPILOT_OK'}});
    emit({type:'turn.completed',usage:{}});
  } else if (id === 'gemini') {
    emit({type:'init', model:'test'});
    emit({type:'message', role:'assistant', content:'SPECPILOT_OK'});
    emit({type:'result',status:behavior === 'error' ? 'error' : 'success'});
  } else if (id === 'opencode') {
    emit({type:'text',part:{text:'SPECPILOT_OK'}});
    emit(behavior === 'error' ? {type:'error',error:{message:'private token'}} : {type:'step_finish',part:{reason:'stop'}});
  } else if (id === 'claude') emit({type:'result',subtype:'success',is_error:behavior === 'error',result:'SPECPILOT_OK'});
  else if (id === 'copilot') { emit({type:'assistant.message_delta',data:{deltaContent:'SPECPILOT_OK'}}); emit({type:'result',success:behavior !== 'error',exitCode:behavior === 'error' ? 1 : 0}); }
};
if (id === 'pi' || id === 'kimi' || id === 'hermes') {
  process.stdin.setEncoding('utf8'); let buffer='';
  process.stdin.on('data', chunk => {
    buffer += chunk; let nl;
    while ((nl=buffer.indexOf('\\n'))>=0) {
      const message=JSON.parse(buffer.slice(0,nl)); buffer=buffer.slice(nl+1);
      fs.appendFileSync('requests.jsonl',JSON.stringify(message)+'\\n');
      if (behavior === 'hang') continue;
      if (id === 'pi' && message.type === 'prompt') {
        emit({type:'response',id:message.id,command:'prompt',success:behavior !== 'error'});
        if (behavior === 'dialog') { emit({type:'extension_ui_request',id:'dialog',method:'confirm'}); continue; }
        emit({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:'SPECPILOT_OK'}});
        emit({type:'agent_end',messages:[]});
      } else if (message.method === 'initialize') emit({jsonrpc:'2.0',id:message.id,result:{protocolVersion:1}});
      else if (message.method === 'session/new') emit({jsonrpc:'2.0',id:message.id,result:{sessionId:'fixture-session',modes:{availableModes:behavior === 'no-plan' ? [] : [{id:'plan'}]}}});
      else if (message.method === 'session/set_model' || message.method === 'session/set_mode') emit({jsonrpc:'2.0',id:message.id,result:{}});
      else if (message.id === 81 && message.result?.outcome?.outcome === 'selected') {
        emit({jsonrpc:'2.0',method:'session/update',params:{sessionId:'fixture-session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'SPECPILOT_OK'}}}});
        emit({jsonrpc:'2.0',id:3,result:{stopReason:'end_turn'}});
      }
      else if (message.method === 'session/prompt') {
        if (behavior === 'ask-once') { emit({jsonrpc:'2.0',id:81,method:'session/request_permission',params:{sessionId:'fixture-session',toolCall:{title:'Edit file',kind:'edit',rawInput:{path:'main.ts'}},options:[{optionId:'just-once',kind:'allow_once'}]}}); continue; }
        if (behavior === 'permission') { emit({jsonrpc:'2.0',id:81,method:'session/request_permission',params:{sessionId:'fixture-session',options:[{optionId:'yes',kind:'allow_always'}]}}); continue; }
        emit({jsonrpc:'2.0',method:'session/update',params:{sessionId:'fixture-session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'SPECPILOT_OK'}}}});
        emit({jsonrpc:'2.0',id:behavior === 'wrong-id' ? 999 : message.id,result:{stopReason:behavior === 'error' ? 'cancelled' : 'end_turn'}});
      }
    }
  });
  process.stdin.on('end',()=>process.exit(0));
} else if (['codex','claude','opencode','copilot','gemini','antigravity'].includes(id)) {
  let prompt=''; process.stdin.setEncoding('utf8'); process.stdin.on('data',chunk=>prompt+=chunk);
  process.stdin.on('end',()=>{fs.writeFileSync('stdin.txt',prompt);fs.writeFileSync('argv.json',JSON.stringify(process.argv));output();});
} else output();
`;
  writeFileSync(command, source.replace('#!/usr/bin/env node', `#!${process.execPath}`)); chmodSync(command, 0o700);
  const profile = { ...getDefaultProfiles().find(profile => profile.id === id)!, enabled: true, command };
  return { cwd, profile };
}

describe('provider-specific execution transports', () => {
  it('requires the AGY sandbox capability before declaring headless execution available', async () => {
    const modern = fakeCli('antigravity', 'modern-help');
    expect(await cliConnection(modern.profile)).toMatchObject({ available: true });
    const missing = fakeCli('antigravity', 'missing-sandbox');
    expect(await cliConnection(missing.profile)).toMatchObject({ available: false, reason: '请升级 Antigravity CLI 后重试' });
  });
  it.each([false, true])('preserves Antigravity session identity on resume (durable=%s)', async durable => {
    const { cwd, profile } = fakeCli('antigravity');
    const options = durable ? { root: join(cwd, 'runs'), isCurrent: () => true, onStart() {}, onProgress() {} } : undefined;
    const result = await runCli(profile, cwd, 'continue', 'workspace-write', 5000, undefined, undefined, undefined, undefined, options, [], 'fixture');
    expect(result.sessionId).toBe('fixture');
    expect(JSON.parse(readFileSync(join(cwd, 'argv.json'), 'utf8'))).toContain('--conversation');
    await expect(runCli(profile, cwd, 'continue', 'workspace-write', 5000, undefined, undefined, undefined, undefined, options, [], 'different-session')).rejects.toMatchObject({ code: 'AGENT_SESSION_MISMATCH' });
  });
  it.each(['gemini', 'antigravity', 'opencode', 'claude', 'copilot', 'pi', 'kimi', 'hermes'] as const)('decodes %s with the same foreground and durable protocol', async id => {
    for (const durable of [false, true]) {
      const { cwd, profile } = fakeCli(id);
      const logs: string[] = [];
      const result = await runCli(profile, cwd, 'prompt private token', 'workspace-write', 5000, undefined, (_stream, line) => logs.push(line), undefined, undefined,
        durable ? { root: join(cwd, 'runs'), isCurrent: () => true, onStart() {}, onProgress(_handle, lines) { logs.push(...lines.map(line => line.line)); } } : undefined);
      expect(result).toMatchObject({ code: 0, stdout: 'SPECPILOT_OK' });
      expect(logs.join('\n')).not.toContain('private token');
      if (id === 'antigravity') expect(result.stderr).not.toContain('private token');
    }
  }, 12_000);
  it.each(['gemini', 'opencode', 'claude', 'copilot', 'pi', 'kimi'] as const)('rejects %s protocol errors even with exit code zero', async id => {
    const { cwd, profile } = fakeCli(id, 'error');
    await expect(runCli(profile, cwd, 'prompt', 'workspace-write', 5000)).rejects.toMatchObject({ code: id === 'claude' ? 'AGENT_EXECUTION_FAILED' : 'AGENT_PROTOCOL_INVALID' });
  });
  it('sends a long Gemini prompt via stdin without exposing it as argv', async () => {
    const { cwd, profile } = fakeCli('gemini');
    const prompt = '私有项目输入'.repeat(30_000);
    await runCli(profile, cwd, prompt, 'read-only', 5000);
    expect(readFileSync(join(cwd, 'stdin.txt'), 'utf8')).toBe(prompt);
    const args = JSON.parse(readFileSync(join(cwd, 'argv.json'), 'utf8'));
    expect(args).toContain('plan'); expect(args.join(' ')).not.toContain('私有项目输入');
  });
  it('sends Antigravity one NDJSON frame via stdin and keeps model/mode invocation-local', async () => {
    const { cwd, profile } = fakeCli('antigravity');
    const prompt = '私有输入\n"quoted"'.repeat(20_000);
    await runCli({ ...profile, model: 'selected-model' }, cwd, prompt, 'read-only', 5000, undefined, undefined, 'high');
    const stdin = readFileSync(join(cwd, 'stdin.txt'), 'utf8');
    expect(stdin.trim().split('\n')).toHaveLength(1);
    expect(JSON.parse(stdin)).toEqual({ event: 'user', message: { content: prompt } });
    const args: string[] = JSON.parse(readFileSync(join(cwd, 'argv.json'), 'utf8'));
    expect(args).toEqual(expect.arrayContaining(['--input-format', 'stream-json', '--mode', 'plan', '--model', 'selected-model', '--effort', 'high']));
    expect(args.join(' ')).not.toMatch(/私有输入|--continue|--conversation|--dangerously-skip-permissions/);
  });
  it.each([false, true])('uses the production AGY execution policy in foreground and supervisor (durable=%s)', async durable => {
    const { cwd, profile } = fakeCli('antigravity');
    await runCli(profile, cwd, 'local maintenance', 'workspace-write', 5000, undefined, undefined, undefined, undefined,
      durable ? { root: join(cwd, 'runs'), isCurrent: () => true, onStart() {}, onProgress() {} } : undefined);
    const args: string[] = JSON.parse(readFileSync(join(cwd, 'argv.json'), 'utf8'));
    expect(args).not.toContain('--mode');
    expect(args).not.toContain('--sandbox');
    expect(args).toContain('--new-project');
    expect(args).toContain('--dangerously-skip-permissions');
  });
  it.each([false, true])('rejects Antigravity error and incomplete streams (durable=%s)', async durable => {
    for (const behavior of ['error', 'incomplete']) {
      const { cwd, profile } = fakeCli('antigravity', behavior);
      await expect(runCli(profile, cwd, 'prompt', 'workspace-write', 5000, undefined, undefined, undefined, undefined,
        durable ? { root: join(cwd, 'runs'), isCurrent: () => true, onStart() {}, onProgress() {} } : undefined)).rejects.toMatchObject({ code: behavior === 'error' ? 'AGENT_EXECUTION_FAILED' : 'AGENT_PROTOCOL_INVALID' });
    }
  });
  it.each([false, true])('cancels Antigravity in both runners (durable=%s)', async durable => {
    const { cwd, profile } = fakeCli('antigravity', 'hang'); const controller = new AbortController();
    const outcome = expect(runCli(profile, cwd, 'prompt', 'workspace-write', 5000, controller.signal, undefined, undefined, undefined,
      durable ? { root: join(cwd, 'runs'), isCurrent: () => true, onStart() {}, onProgress() {} } : undefined)).rejects.toMatchObject({ code: 'AGENT_CANCELLED' });
    setTimeout(() => controller.abort(), 500);
    await outcome;
  }, 8000);
  it.each([false, true])('reaps Antigravity descendants after timeout and prevents late writes (durable=%s)', async durable => {
    const { cwd, profile } = fakeCli('antigravity', 'late-write');
    await expect(runCli(profile, cwd, 'prompt', 'workspace-write', 2000, undefined, undefined, undefined, undefined,
      durable ? { root: join(cwd, 'runs'), isCurrent: () => true, onStart() {}, onProgress() {} } : undefined)).rejects.toMatchObject({ code: 'AGENT_TIMEOUT' });
    const pid = Number(readFileSync(join(cwd, 'descendant-pid.txt'), 'utf8'));
    // SIGKILL delivery/reaping is asynchronous even after group cleanup returns.
    await new Promise(resolve => setTimeout(resolve, 1500));
    expect(() => process.kill(pid, 0)).toThrow();
    expect(() => readFileSync(join(cwd, 'late-write.txt'))).toThrow();
  }, 8000);
  it.each([
    ['authentication failed or timed out', 'AGENT_AUTH_REQUIRED'],
    ['Individual quota reached', 'AGENT_RATE_LIMITED'],
    ['unknown model', 'AGENT_MODEL_UNAVAILABLE'],
    ['permission approval required', 'AGENT_PERMISSION_REQUIRED'],
    ['private token', 'AGENT_EXECUTION_FAILED']
  ])('classifies Antigravity errors without exposing payload: %s', (error, code) => {
    const parser = createAgentProtocol('antigravity-jsonl');
    parser.push(JSON.stringify({ event: 'result', result: { status: 'ERROR', error } }) + '\n');
    expect(parser.finish()).toMatchObject({ protocolErrorCode: code });
    expect(parser.finish().protocolError).not.toContain('private token');
    expect(shouldPreservePrototypeAfterVisualRepairFailure({ code })).toBe(code !== 'AGENT_EXECUTION_FAILED');
  });
  it('decodes fragmented Antigravity text and uses the final response only as fallback', () => {
    for (const streamed of [true, false]) {
      const parser = createAgentProtocol('antigravity-jsonl');
      const events: object[] = streamed ? [{ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: '你好' } }] : [];
      events.push({ event: 'result', result: { status: 'SUCCESS', response: '你好' } });
      const wire = events.map(event => JSON.stringify(event)).join('\n');
      for (const char of wire) parser.push(char);
      expect(parser.finish()).toMatchObject({ stdout: '你好', protocolError: undefined });
    }
  });
  it('restricts Pi read-only tools and avoids sharing native sessions/extensions', () => {
    const profile = getDefaultProfiles().find(profile => profile.id === 'pi')!;
    const invocation = providerInvocation(profile, { workspace: '/tmp', prompt: 'private', mode: 'read-only', imagePaths: [] });
    expect(invocation.args).toEqual(['--mode', 'rpc', '--no-session', '--no-extensions', '--no-mcp', '--tools', 'read,grep,find,ls']);
    expect(invocation.args).not.toContain('private');
  });
  it.each(['permission', 'no-plan', 'wrong-id'])('fails closed on ACP %s', async behavior => {
    const { cwd, profile } = fakeCli('kimi', behavior);
    await expect(runCli({ ...profile, model: 'chosen-model' }, cwd, 'prompt', behavior !== 'wrong-id' ? 'read-only' : 'workspace-write', 5000)).rejects.toMatchObject({ code: behavior === 'permission' ? 'AGENT_PERMISSION_REQUIRED' : 'AGENT_PROTOCOL_INVALID' });
    if (behavior === 'permission') expect(readFileSync(join(cwd, 'requests.jsonl'), 'utf8')).not.toContain('"optionId":"yes"');
  });
  it('sets the ACP read-only mode and model before submitting its prompt', async () => {
    const { cwd, profile } = fakeCli('kimi');
    await runCli({ ...profile, model: 'chosen-model' }, cwd, 'prompt', 'read-only', 5000);
    const requests = readFileSync(join(cwd, 'requests.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(requests.map(request => request.method)).toEqual(['initialize', 'session/new', 'session/set_mode', 'session/set_model', 'session/prompt']);
    expect(requests[1].params).toEqual({ cwd, mcpServers: [] });
  });
  it('cancels Pi extension dialogs instead of approving them', async () => {
    const { cwd, profile } = fakeCli('pi', 'dialog');
    await expect(runCli(profile, cwd, 'prompt', 'workspace-write', 5000)).rejects.toMatchObject({ code: 'AGENT_PROTOCOL_INVALID' });
  });
  it.each([false, true])('terminates a hung RPC process on cancellation (durable=%s)', async durable => {
    const { cwd, profile } = fakeCli('pi', 'hang'); const controller = new AbortController();
    const run = runCli(profile, cwd, 'prompt', 'workspace-write', 5000, controller.signal, undefined, undefined, undefined,
      durable ? { root: join(cwd, 'runs'), isCurrent: () => true, onStart() {}, onProgress() {} } : undefined);
    const outcome = expect(run).rejects.toMatchObject({ code: 'AGENT_CANCELLED' });
    setTimeout(() => controller.abort(), 500);
    await outcome;
  }, 8000);
  it.each(['gemini-jsonl', 'antigravity-jsonl', 'opencode-jsonl', 'pi-rpc', 'acp-jsonrpc'] as AgentWireFormat[])('requires protocol completion for %s and bounds malformed input', format => {
    const parser = createAgentProtocol(format);
    parser.push('{}\n');
    expect(parser.finish().protocolError).toBeTruthy();
    const oversized = createAgentProtocol(format);
    oversized.push('a'.repeat(4 * 1024 * 1024 + 1));
    expect(oversized.finish().protocolError).toContain('大小限制');
  });
  it('does not mark a command ready when its version probe fails', async () => {
    const cwd = root(); const command = join(cwd, 'invalid'); writeFileSync(command, '#!/bin/sh\nexit 2\n'); chmodSync(command, 0o700);
    expect(await cliConnection({ id: 'pi', name: 'Pi', kind: 'cli', enabled: true, command, capabilities: ['analysis'] })).toMatchObject({ available: false });
  });
  it('detects an older Antigravity CLI without the required background flags', async () => {
    const { profile } = fakeCli('antigravity', 'legacy');
    expect(await cliConnection(profile)).toMatchObject({ available: false, reason: '请升级 Antigravity CLI 后重试' });
  });
});

describe('Open Design invocation parity', () => {
  it.each(['codex', 'claude', 'opencode', 'copilot'] as const)('transmits long %s prompts privately in both runners', async id => {
    const prompt = '长输入\n"quoted" $()'.repeat(15000);
    for (const durable of [false, true]) {
      const { cwd, profile } = fakeCli(id);
      const result = await runCli(profile, cwd, prompt, 'workspace-write', 5000, undefined, undefined, undefined, undefined,
        durable ? { root: join(cwd, 'runs'), isCurrent: () => true, onStart() {}, onProgress() {} } : undefined);
      expect(result).toMatchObject({code: 0, stdout: 'SPECPILOT_OK'});
      const input = readFileSync(join(cwd, 'stdin.txt'), 'utf8');
      expect(id === 'claude' ? JSON.parse(input).message.content : input).toBe(prompt);
      expect(readFileSync(join(cwd, 'argv.json'), 'utf8')).not.toContain('长输入');
    }
  }, 15000);
  it.each([false, true])('cleans Grok private prompt files on success and timeout (durable=%s)', async durable => {
    for (const behavior of ['success', 'hang']) {
      const { cwd, profile } = fakeCli('grok', behavior);
      const run = runCli(profile, cwd, 'private prompt', 'workspace-write', behavior === 'hang' ? 1000 : 5000, undefined, undefined, undefined, undefined,
        durable ? { root: join(cwd, 'runs'), isCurrent: () => true, onStart() {}, onProgress() {} } : undefined);
      if (behavior === 'hang') await expect(run).rejects.toMatchObject({code:'AGENT_TIMEOUT'});
      else expect(await run).toMatchObject({code:0, stdout:'SPECPILOT_OK\n'});
      const evidence = JSON.parse(readFileSync(join(cwd, 'prompt-evidence.json'), 'utf8'));
      expect(evidence).toMatchObject({mode:0o600, content:'private prompt'});
      expect(existsSync(evidence.path)).toBe(false);
    }
  }, 10000);
  it.each([false, true])('rejects persistent ACP tool permission without an individual approval (durable=%s)', async durable => {
    const { cwd, profile } = fakeCli('kimi', 'permission');
    await expect(runCli(profile, cwd, 'write', 'workspace-write', 5000, undefined, undefined, undefined, undefined,
      durable ? { root: join(cwd, 'runs'), isCurrent: () => true, onStart() {}, onProgress() {} } : undefined)).rejects.toMatchObject({ code: 'AGENT_PERMISSION_REQUIRED' });
    expect(readFileSync(join(cwd, 'requests.jsonl'), 'utf8')).not.toContain('"outcome":"selected"');
  });
  it('gates optional OpenCode flags and stops unsupported AGY writes before inference', async () => {
    const older = fakeCli('opencode', 'missing-skip');
    await runCli(older.profile, older.cwd, 'test', 'workspace-write', 5000);
    expect(readFileSync(join(older.cwd, 'argv.json'), 'utf8')).not.toContain('--dangerously-skip-permissions');
    const agy = fakeCli('antigravity', 'missing-skip');
    await expect(runCli(agy.profile, agy.cwd, 'test', 'workspace-write', 5000)).rejects.toMatchObject({code:'AGENT_PERMISSION_REQUIRED'});
    expect(existsSync(join(agy.cwd, 'stdin.txt'))).toBe(false);
    expect(shouldPreservePrototypeAfterVisualRepairFailure({code:'AGENT_PERMISSION_REQUIRED'})).toBe(true);
  });
  it('keeps Claude final text authoritative and excludes thinking, inputs and subagent messages', () => {
    const deltas: string[] = [], tools: string[] = [];
    const parser = createAgentProtocol('claude-json', {reply: text => deltas.push(text), tool:name=>tools.push(name)});
    for (const event of [
      {type:'system',session_id:'session-1'},
      {type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:'Working...'}}},
      {type:'stream_event',event:{type:'content_block_delta',delta:{type:'thinking_delta',thinking:'private'}}},
      {type:'stream_event',event:{type:'content_block_start',content_block:{type:'tool_use',name:'Read',input:'private'}}},
      {type:'stream_event',parent_tool_use_id:'child',event:{type:'content_block_delta',delta:{type:'text_delta',text:'private'}}},
      {type:'result',session_id:'session-1',subtype:'success',result:'Done'}
    ]) parser.push(JSON.stringify(event)+'\n');
    expect(parser.finish()).toMatchObject({stdout:'Done',sessionId:'session-1',protocolError:undefined});
    expect(deltas).toEqual(['Working...', 'Done']); expect(tools).toEqual(['Read']);
  });
  it('supports Claude assistant envelopes when partial events are unavailable', () => {
    const replies:string[]=[];
    const parser=createAgentProtocol('claude-json',{reply:text=>replies.push(text)});
    parser.push(JSON.stringify({type:'assistant',message:{content:[{type:'thinking',thinking:'private'},{type:'text',text:'Hello'}]}})+'\n');
    parser.push(JSON.stringify({type:'result',subtype:'success',result:'Hello'})+'\n');
    expect(replies[0]).toBe('Hello');
    expect(parser.finish()).toMatchObject({stdout:'Hello',protocolError:undefined});
  });
  it.each([
    ['claude-json',{type:'result',subtype:'error_during_execution',is_error:true,result:'Not logged in. private token'},'AGENT_AUTH_REQUIRED'],
    ['copilot-jsonl',{type:'session.error',data:{message:'Execution failed: CAPIError: 400 The requested model is not supported. private token'}},'AGENT_MODEL_UNAVAILABLE'],
  ] as const)('classifies native %s failures without publishing their diagnostics', (format,event,code) => {
    const parser=createAgentProtocol(format);parser.push(JSON.stringify(event)+'\n');
    const result=parser.finish();expect(result.protocolErrorCode).toBe(code);expect(JSON.stringify(result)).not.toContain('private token');
  });
  it.each(['claude-json','opencode-jsonl'] as const)('rejects mismatched native %s sessions', format => {
    const parser = createAgentProtocol(format, {sessionId:'expected'});
    parser.push(JSON.stringify(format === 'claude-json' ? {type:'system',session_id:'other'} : {type:'text',sessionID:'other',part:{text:'private'}})+'\n');
    expect(parser.finish()).toMatchObject({protocolErrorCode:'AGENT_SESSION_MISMATCH',stdout:''});
  });
});

describe('Antigravity terminal permission evidence', () => {
  it('does not accept SUCCESS when the native CLI reports denied actions', () => {
    const protocol=createAgentProtocol('antigravity-jsonl');protocol.start();
    protocol.push(JSON.stringify({event:'result',result:{status:'SUCCESS',conversation_id:'fixture',response:'部分文件已生成，终端验证未完成',denied_actions:[{action:'command'}]}})+'\n');
    expect(protocol.finish()).toMatchObject({protocolErrorCode:'AGENT_PERMISSION_REQUIRED',stdout:'部分文件已生成，终端验证未完成',sessionId:'fixture'});
  });
  it('classifies an empty-session configuration error before validating session identity', () => {
    const protocol=createAgentProtocol('antigravity-jsonl');protocol.start();
    protocol.push(JSON.stringify({event:'result',result:{status:'ERROR',conversation_id:'',error:'invalid model selection conflicts with --effort=medium'}})+'\n');
    expect(protocol.finish()).toMatchObject({protocolErrorCode:'AGENT_MODEL_UNAVAILABLE'});
  });
});

it("correlates Pi steer acknowledgments and waits through intermediate agent_end until settled", () => {
  const send = vi.fn(), complete = vi.fn(), acknowledged = vi.fn();
  const protocol = createAgentProtocol("pi-rpc", { send, complete, prompt: "initial" });
  const push = (event: object) => protocol.push(JSON.stringify(event) + "\n");
  protocol.start();
  expect(protocol.steer?.("early", "first", acknowledged)).toBe(false);
  push({ type: "response", id: 1, command: "prompt", success: true, data: { disposition: "started" } });
  expect(protocol.steer?.("adjust", "second", acknowledged)).toBe(true);
  expect(send.mock.calls.at(-1)?.[0]).toEqual({ type: "steer", message: "adjust", id: "second" });
  push({ type: "response", id: "wrong", command: "steer", success: true });
  expect(acknowledged).not.toHaveBeenCalled();
  push({ type: "response", id: "second", command: "steer", success: true, data: { disposition: "queued" } });
  expect(acknowledged).toHaveBeenCalledWith(true);
  push({ type: "agent_end", messages: [] });
  expect(complete).not.toHaveBeenCalled();
  push({ type: "agent_settled", aborted: false });
  expect(complete).toHaveBeenCalledOnce();
});


it.each([true, false])("uses the durable owner and a single-use approval for an ACP operation (approved=%s)", async approved => {
  const { pendingToolApproval, decideToolApproval } = await import("../server/process/durable-process");
  const { cwd, profile } = fakeCli("kimi", "ask-once");
  let handle: import("../domain/project/types").AgentProcessHandle | undefined;
  const runId = "approval-run";
  const result = runCli(profile, cwd, "edit", "workspace-write", 12000, undefined, undefined, undefined, undefined, {
    root: root(), isCurrent: () => true, onStart(value) { handle = value; }, onProgress() {},
    run: { runId, kind: "conversation", projectId: "approval-project", clientRequestId: "approval-message" }
  }).then(value => value.stdout, err => err.code);
  await vi.waitFor(() => expect(handle && pendingToolApproval(handle, runId)).toBeTruthy(), { timeout: 8000 });
  const item = pendingToolApproval(handle!, runId)!;
  expect(item.detail).toContain("main.ts");
  expect(decideToolApproval(handle!, "different-run", item.id, true)).toBe(false);
  expect(decideToolApproval(handle!, runId, item.id, approved)).toBe(true);
  expect(decideToolApproval(handle!, runId, item.id, !approved)).toBe(false);
  expect(await result).toBe(approved ? "SPECPILOT_OK" : "AGENT_PERMISSION_REQUIRED");
  expect(existsSync(join(handle!.recordPath!, "approval.json"))).toBe(false);
}, 15000);
