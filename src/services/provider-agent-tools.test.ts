// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentProfile, AgentRunState } from '../domain/project/types';
import { emptyState } from '../server/stateStore';
import { fileEditTool } from './provider-file-edit';
import { embeddedTools, runEmbeddedModelAgent } from './provider-agent-loop';

const roots: string[] = [];
const workspace = () => { const root = mkdtempSync(join(tmpdir(), 'specpilot-local-edit-')); roots.push(root); return root; };
afterEach(() => { vi.restoreAllMocks(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const profile: AgentProfile = { id: 'embedded', name: 'Fixture model', kind: 'model', enabled: true, endpoint: 'http://fixture.test/v1', model: 'fixture', capabilities: ['implementation'] };
const call = (name: string, args: Record<string, unknown>, id = name) => ({ id, function: { name, arguments: JSON.stringify(args) } });

describe('guarded local edit', () => {
  it('preserves a large UTF-8 file, BOM, CRLF and all bytes outside one replacement', async () => {
    const root = workspace();
    const prefix = '\uFEFF' + '保持原样🌏\r\n'.repeat(9000);
    const suffix = '\r\n// 尾部保持原样\r\n';
    writeFileSync(join(root, 'large.txt'), prefix + 'const value = 1;' + suffix);
    await fileEditTool(root).execute({ path: 'large.txt', oldText: 'const value = 1;', newText: 'const value = 2;' });
    expect(readFileSync(join(root, 'large.txt'))).toEqual(Buffer.from(prefix + 'const value = 2;' + suffix));
  });

  it.each([
    ['stale', 'hello', 'missing', 'updated'],
    ['ambiguous', 'hello hello', 'hello', 'updated'],
    ['overlapping', 'aaa', 'aa', 'updated'],
    ['empty', 'hello', '', 'updated'],
    ['unchanged', 'hello', 'hello', 'hello'],
    ['binary', 'hello\0binary', 'hello', 'updated']
  ])('rejects %s edits without changing any file bytes', async (_kind, content, oldText, newText) => {
    const root = workspace(); const path = join(root, 'file.txt'); writeFileSync(path, content);
    const before = readFileSync(path);
    await expect(fileEditTool(root).execute({ path: 'file.txt', oldText, newText })).rejects.toThrow();
    expect(readFileSync(path)).toEqual(before);
  });

  it('allows deleting a unique block, and rejects traversal, symlink escape and cancellation', async () => {
    const root = workspace(); const outside = workspace();
    writeFileSync(join(root, 'file.txt'), 'before\nremove\nafter');
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    symlinkSync(join(outside, 'secret.txt'), join(root, 'link.txt'));
    const tool = fileEditTool(root);
    await tool.execute({ path: 'file.txt', oldText: 'remove\n', newText: '' });
    expect(readFileSync(join(root, 'file.txt'), 'utf8')).toBe('before\nafter');
    await expect(tool.execute({ path: join(outside, 'secret.txt'), oldText: 'secret', newText: 'changed' })).rejects.toThrow();
    await expect(tool.execute({ path: 'link.txt', oldText: 'secret', newText: 'changed' })).rejects.toThrow();
    const controller = new AbortController(); controller.abort();
    await expect(fileEditTool(root, controller.signal).execute({ path: 'file.txt', oldText: 'before', newText: 'changed' })).rejects.toThrow();
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('secret');
    expect(readFileSync(join(root, 'file.txt'), 'utf8')).toBe('before\nafter');
  });
});

describe('embedded edit execution and evidence', () => {
  it('blocks shell traversal and environment enumeration while keeping workspace commands available', async () => {
    const root = workspace();
    const outside = join(root, '..', 'specpilot-agent-outside.txt');
    writeFileSync(outside, 'outside');
    const commandTool = embeddedTools(root).find((tool) => tool.definition.function.name === 'run_command')!;
    await expect(commandTool.execute({ command: `cat ../${outside.split('/').pop()}` })).rejects.toThrow(/工作区外/);
    await expect(commandTool.execute({ command: 'env' })).rejects.toThrow(/工作区外/);
    await expect(commandTool.execute({ command: 'printf ok' })).resolves.toContain('退出码：0');
    rmSync(outside, { force: true });
  });

  it('rejects read and write through a workspace symlink', async () => {
    const root = workspace();
    const outside = workspace();
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    symlinkSync(outside, join(root, 'linked'));
    const tools = embeddedTools(root);
    const read = tools.find((tool) => tool.definition.function.name === 'read_file')!;
    const write = tools.find((tool) => tool.definition.function.name === 'write_file')!;
    await expect(read.execute({ path: 'linked/secret.txt' })).rejects.toThrow(/工作区/);
    await expect(write.execute({ path: 'linked/new.txt', content: 'nope' })).rejects.toThrow(/工作区/);
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('secret');
  });

  it('does not list symlinked files or directories as workspace entries', async () => {
    const root = workspace();
    const outside = workspace();
    writeFileSync(join(root, 'local.txt'), 'local');
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    symlinkSync(join(outside, 'secret.txt'), join(root, 'linked-file.txt'));
    symlinkSync(outside, join(root, 'linked-dir'));
    const list = embeddedTools(root).find((tool) => tool.definition.function.name === 'list_files')!;
    const result = await list.execute({ path: "." });
    expect(result).toContain("local.txt");
    expect(result).not.toContain("linked-file.txt");
    expect(result).not.toContain("linked-dir");
  });

  it('invalidates stale reads, reuses an identical successful edit once, and requires real validation', async () => {
    const root = workspace(); writeFileSync(join(root, 'file.txt'), 'before');
    const edit = { path: 'file.txt', oldText: 'before', newText: 'before + after' };
    let turn = 0;
    const sequence = [
      [call('read_file', { path: 'file.txt' }), call('complete_step', { stepId: 'S1', evidence: 'read_file(file.txt)' })],
      [call('edit_file', edit), call('edit_file', edit, 'retry'), call('read_file', { path: 'file.txt' }), call('complete_step', { stepId: 'S2', evidence: 'edit_file(file.txt)' })],
      [call('run_command', { command: "test \"$(cat file.txt)\" = 'before + after'" }), call('complete_step', { stepId: 'S3', evidence: 'run_command(test "$(cat file.txt)" = \'before + after\')' })]
    ];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ choices: [{ message: turn < sequence.length ? { tool_calls: sequence[turn++] } : { content: 'done' } }] })));
    const result = await runEmbeddedModelAgent(profile, emptyState().settings, root, 'guarded edit', undefined, undefined, [], { allowedPaths: ['file.txt'] });
    expect(result.runState.status).toBe('completed');
    expect(readFileSync(join(root, 'file.txt'), 'utf8')).toBe('before + after');
    expect(result.runState.workspaceRevision).toBe(1);
    expect(result.runState.toolLedger.filter(entry => entry.toolName === 'read_file').map(entry => entry.lastOutput)).toEqual(['before', 'before + after']);
    expect(result.runState.toolLedger.filter(entry => entry.toolName === 'edit_file')).toMatchObject([{ count: 2, workspaceRevision: 1 }]);
    expect(result.runState.plan[1].evidence).toContain('edit_file(file.txt)');
  });

  it('blocks edits outside allowedPaths before any mutation', async () => {
    const root = workspace(); writeFileSync(join(root, 'forbidden.txt'), 'before');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { tool_calls: [call('edit_file', { path: 'forbidden.txt', oldText: 'before', newText: 'after' })] } }] })));
    await expect(runEmbeddedModelAgent(profile, emptyState().settings, root, 'bounded edit', undefined, undefined, [], { allowedPaths: ['allowed.txt'] })).rejects.toMatchObject({ code: 'AGENT_OUT_OF_SCOPE_PATH' });
    expect(readFileSync(join(root, 'forbidden.txt'), 'utf8')).toBe('before');
  });

  it('keeps a failed edit out of successful step evidence and retains the baseline revision', async () => {
    const root = workspace(); writeFileSync(join(root, 'file.txt'), 'before'); const states: AgentRunState[] = [];
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { tool_calls: [call('read_file', { path: 'file.txt' })] } }] }))).mockResolvedValueOnce(Response.json({ choices: [{ message: { tool_calls: [call('edit_file', { path: 'file.txt', oldText: 'stale', newText: 'after' })] } }] })).mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: 'done' } }] })));
    await expect(runEmbeddedModelAgent(profile, emptyState().settings, root, 'stale edit', undefined, undefined, [], { onRunStateChange: state => states.push(state) })).resolves.toMatchObject({ runState: { status: 'completed' } });
    expect(states.at(-1)?.workspaceRevision).toBe(0);
    expect(states.at(-1)?.plan[0].evidence).toEqual(['read_file(file.txt)']);
    expect(states.at(-1)?.plan[0].evidence).not.toContain('edit_file(file.txt)');
    expect(states.at(-1)?.toolLedger.find(entry => entry.toolName === 'edit_file')?.lastOutput).toContain('不匹配');
  });
});

it('reruns identical read-only commands after a failed check without cached output or a step-report gate', async () => {
  const root = workspace();
  const runner = vi.fn().mockResolvedValueOnce({ code: 1, stdout: 'service not ready', stderr: '' }).mockResolvedValueOnce({ code: 0, stdout: 'service ready now', stderr: '' });
  const fetch = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ choices: [{ message: { tool_calls: [call('run_command', { command: 'pwd' }, 'first')] } }] }))
    .mockResolvedValueOnce(Response.json({ choices: [{ message: { tool_calls: [call('run_command', { command: 'pwd' }, 'second')] } }] }))
    .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: 'checked' } }] }));
  const result = await runEmbeddedModelAgent(profile, emptyState().settings, root, 'retry the check', undefined, undefined, [], { commandRunner: runner });
  expect(runner).toHaveBeenCalledTimes(2);
  expect(result.runState.workspaceRevision).toBe(0);
  expect(result.runState.plan.every(step => step.status === 'unreported')).toBe(true);
  const body = JSON.parse(String(fetch.mock.calls[2][1]?.body));
  expect(body.messages.filter((m: { role: string }) => m.role === 'tool').at(-1).content).toContain('service ready now');
  expect(result.runState.toolLedger).toHaveLength(2);
});
