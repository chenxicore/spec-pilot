import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createCodexEventStream } from '../server/process/codex-events.mjs';
import { readDurableOutput, readDurableRecord } from '../server/process/durable-process';
import type { AgentProcessHandle, AgentProfile } from '../domain/project/types';
import { cliArgs, parseJson, runCli, runProcess } from './providerRuntime';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));
const encode = (...events: object[]) => events.map(event => JSON.stringify(event)).join('\n');
const message = (text: string) => ({ type: 'item.completed', item: { id: 'message', type: 'agent_message', text } });
const complete = { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } };
function fixture(code: string) {
  const root = mkdtempSync(join(tmpdir(), 'specpilot-codex-events-')); roots.push(root);
  const command = join(root, 'fake-codex');
  writeFileSync(command, `#!${process.execPath}\n${code}`); chmodSync(command, 0o700);
  const profile = { id: 'codex', name: 'Codex fixture', kind: 'cli', command } as AgentProfile;
  return { root, profile };
}

describe('Codex structured execution protocol', () => {
  it.each([false, true])('preserves a sanitized rate-limit code through the real transport (durable=%s)', async durable => {
    const diagnostic = 'exceeded retry limit, last status: 429 Too Many Requests, request id: PRIVATE_REQUEST; token=PRIVATE_TOKEN';
    const input = encode({ type: 'error', message: diagnostic }, { type: 'turn.failed', error: { message: diagnostic } });
    const { root, profile } = fixture(`process.stdout.write(${JSON.stringify(input)});`);
    const logs: string[] = [];
    let handle!: AgentProcessHandle;
    await expect(runCli(profile, root, 'prompt', 'read-only', 5000, undefined, (_stream, line) => logs.push(line), undefined, undefined, durable ? {
      root, onStart: value => { handle = value; }, onProgress: (_handle, lines) => logs.push(...lines.map(line => line.line)), isCurrent: () => true
    } : undefined)).rejects.toMatchObject({ code: 'AGENT_RATE_LIMITED', message: expect.stringContaining('429') });
    expect(logs.join('\n')).toContain('请求受限');
    expect(logs.join('\n')).not.toMatch(/PRIVATE_REQUEST|PRIVATE_TOKEN/);
    if (durable) expect(readDurableRecord(handle)?.result).toMatchObject({ protocolErrorCode: 'AGENT_RATE_LIMITED' });
  });

  it('does not classify numbers in unrelated errors or command output as rate limits', () => {
    const stream = createCodexEventStream();
    stream.push(encode({ type: 'error', message: 'Invalid configuration at line 429' }));
    expect(stream.finish()).not.toHaveProperty('protocolErrorCode');
    const commandStream = createCodexEventStream();
    commandStream.push(encode({ type: 'item.completed', item: { type: 'command_execution', status: 'failed', exit_code: 1, aggregated_output: '429 Too Many Requests' } }, message('recovered'), complete));
    expect(commandStream.finish().protocolError).toBeUndefined();
  });

  it('separates final JSON from tool output, partial messages and reasoning across chunks', () => {
    const activities: string[] = [];
    const stream = createCodexEventStream(value => activities.push(value));
    const input = encode(
      { type: 'thread.started', thread_id: 'thread' },
      { type: 'turn.started' },
      { type: 'item.completed', item: { type: 'reasoning', text: 'private reasoning' } },
      message('working'),
      { type: 'item.started', item: { type: 'command_execution', command: 'echo TOKEN', aggregated_output: 'private output' } },
      { type: 'item.completed', item: { type: 'command_execution', status: 'completed', exit_code: 0, aggregated_output: '{"wrong":true}' } },
      { type: 'item.completed', item: { type: 'file_change', status: 'completed', changes: [{ path: 'artifact/app.js', kind: 'update' }] } },
      { type: 'item.completed', item: { type: 'mcp_tool_call', server: 'tools', tool: 'inspect', arguments: { secret: 'TOKEN' } } },
      message('{"summary":"中文🙂"}'), complete);
    for (let index = 0; index < input.length; index += 7) stream.push(input.slice(index, index + 7));
    const result = stream.finish();
    expect(result.protocolError).toBeUndefined();
    expect(result.sessionId).toBe('thread');
    expect(parseJson(result.stdout)).toEqual({ summary: '中文🙂' });
    expect(activities).toContain('文件修改 · 已完成 · artifact/app.js');
    expect(activities).toContain('调用工具 · 已完成 · tools/inspect');
    expect(activities.join('\n')).not.toMatch(/TOKEN|private|wrong|summary/);
  });

  it.each([
    ['malformed JSON', '{no-json}\n' + encode(complete)],
    ['plain legacy output', 'done'],
    ['unfinished reconnect', encode({ type: 'error', message: 'Reconnecting... 1/5' }, message('partial'))],
    ['terminal reconnect error', encode({ type: 'turn.failed', error: { message: 'Reconnecting... 1/5' } }, complete)],
    ['missing completion', encode(message('done'))],
    ['turn failure despite completion', encode({ type: 'turn.failed', error: { message: 'secret' } }, complete)],
    ['fatal error', encode({ type: 'error', message: 'secret' }, complete)],
    ['invalid envelope', encode({ hello: 'world' }, complete)],
    ['missing item type', encode({ type: 'item.completed', item: null }, complete)]
  ])('rejects %s', (_label, input) => {
    const stream = createCodexEventStream(); stream.push(input);
    expect(stream.finish().protocolError).toBeTruthy();
  });

  it('ignores future event types and treats individual command failures as repairable', () => {
    const stream = createCodexEventStream();
    stream.push(encode({ type: 'future.event', payload: {} }, { type: 'item.completed', item: { type: 'command_execution', status: 'failed', exit_code: 1 } }, message('fixed'), complete));
    expect(stream.finish()).toEqual({ stdout: 'fixed', protocolError: undefined });
  });

  it('bounds oversized events and rejects incomplete records instead of salvaging success', () => {
    const stream = createCodexEventStream();
    stream.push('x'.repeat(4 * 1024 * 1024 + 1));
    stream.push('\n' + encode(message('done'), complete));
    expect(stream.finish()).toMatchObject({ protocolError: 'Codex 单条事件超过大小限制' });
  });

  it.each([false, true])('handles actual subprocess output and replay (durable=%s)', async durable => {
    const payload = JSON.stringify({ summary: '中文🙂', content: 'x'.repeat(90_000) });
    const input = encode(
      { type: 'item.completed', item: { type: 'command_execution', command: 'TOKEN', aggregated_output: 'SECRET'.repeat(20_000), status: 'completed', exit_code: 0 } },
      message(payload), complete);
    const { root, profile } = fixture(`if (!process.argv.includes('--json')) process.exit(2); const data=Buffer.from(${JSON.stringify(input)}); for (let i=0;i<data.length;i+=13) process.stdout.write(data.subarray(i,i+13));`);
    const activity: string[] = [];
    let handle!: AgentProcessHandle;
    const result = await runCli(profile, root, 'prompt', 'read-only', 5000, undefined, (_stream, line) => activity.push(line), undefined, undefined, durable ? {
      root, onStart: value => { handle = value; }, onProgress: (_handle, lines) => activity.push(...lines.map(line => line.line)), isCurrent: () => true
    } : undefined);
    expect(result.code).toBe(0);
    expect(parseJson(result.stdout)).toEqual(JSON.parse(payload));
    expect(activity).toContain('执行命令 · 已完成（退出码 0）');
    expect(activity.join('\n')).not.toMatch(/SECRET|TOKEN|aggregated_output/);
    if (durable) {
      expect(readDurableRecord(handle)?.result?.stdout).toBe(payload);
      expect(readDurableOutput({ ...handle, logOffset: 0 }).lines.map(item => item.line)).toEqual(activity);
      expect(readFileSync(join(handle.recordPath!, 'output.ndjson'), 'utf8')).not.toContain('SECRET');
    }
  }, 10_000);

  it.each([false, true])('rejects a fatal event even with process exit zero (durable=%s)', async durable => {
    const input = encode(message('looks successful'), { type: 'turn.failed', error: { message: 'failure' } });
    const { root, profile } = fixture(`process.stdout.write(${JSON.stringify(input)});`);
    let handle!: AgentProcessHandle;
    await expect(runCli(profile, root, 'prompt', 'read-only', 5000, undefined, undefined, undefined, undefined, durable ? {
      root, onStart: value => { handle = value; }, onProgress: () => {}, isCurrent: () => true
    } : undefined)).rejects.toMatchObject({ code: 'AGENT_PROTOCOL_INVALID' });
    if (durable) {
      expect(readDurableRecord(handle)?.result).toMatchObject({ code: 1, protocolError: 'Codex 报告执行失败' });
    }
  });

  it('suppresses late activity after cancellation and retains group cancellation', async () => {
    const controller = new AbortController();
    const activities: string[] = [];
    const running = runProcess(process.execPath, ['-e', `console.log(${JSON.stringify(encode({ type: 'turn.started' }))}); setInterval(()=>console.log(${JSON.stringify(encode({ type: 'turn.started' }))}),20);`], tmpdir(), 5000, controller.signal, process.env, (_stream, line) => { activities.push(line); controller.abort(); }, undefined, 'codex-jsonl');
    await expect(running).rejects.toMatchObject({ code: 'AGENT_CANCELLED' });
    expect(activities).toEqual(['Agent 开始处理任务']);
  }, 6000);

  it.each(['cancelled', 'timeout'] as const)('keeps %s as the durable terminal reason, not a truncated-stream error', async reason => {
    const { root, profile } = fixture(`console.log(${JSON.stringify(encode({ type: 'turn.started' }))});setInterval(()=>{},100);`);
    const controller = new AbortController();
    let handle!: AgentProcessHandle;
    await expect(runCli(profile, root, 'prompt', 'read-only', reason === 'timeout' ? 100 : 5000, controller.signal, undefined, undefined, undefined, {
      root, onStart: value => { handle = value; }, onProgress: (_handle, lines) => { if (reason === 'cancelled' && lines.length) controller.abort(); }, isCurrent: () => true
    })).rejects.toMatchObject({ code: reason === 'timeout' ? 'AGENT_TIMEOUT' : 'AGENT_CANCELLED' });
    expect(readDurableRecord(handle)?.result?.reason).toBe(reason);
    expect(readDurableRecord(handle)?.result?.protocolError).toBeUndefined();
  }, 6000);

  it('enables JSON only for Codex and resumes only an explicitly supplied task session', () => {
    const fresh = cliArgs('codex', '/tmp', 'prompt', 'read-only');
    expect(fresh).toEqual(expect.arrayContaining(['--json', '-C', '/tmp', '--sandbox', 'read-only']));
    expect(fresh).not.toContain('resume');
    expect(fresh).not.toContain('--last');
    const resumed = cliArgs('codex', '/tmp', 'incremental prompt', 'read-only', undefined, undefined, [], 'task-owned-session');
    expect(resumed.slice(0, 2)).toEqual(['exec', 'resume']);
    expect(resumed.at(-1)).toBe('task-owned-session');
    expect(resumed).not.toContain('incremental prompt');
    expect(resumed).not.toContain('--last');
    expect(cliArgs('claude', '/tmp', 'prompt', 'read-only')).not.toContain('--json');
  });
});
