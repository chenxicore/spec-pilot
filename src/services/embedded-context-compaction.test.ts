// @vitest-environment node
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { ModelMessage, ModelTool } from './provider-model-client';
import { createEmbeddedContextCompactor, measureEmbeddedContext } from './embedded-context-compaction';
import { createToolOutputSpill } from './tool-output-spill';
const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });
const initial = (): ModelMessage[] => [{ role: 'system', content: '规则' }, { role: 'user', content: '保留完整任务目标' }];
function pair(index: number, output: string, args: Record<string, unknown> = { path: `file-${index}.txt` }, tool = 'read_file'): ModelMessage[] {
  return [{ role: 'assistant', content: null, tool_calls: [{ id: `id-${index}`, type: 'function', function: { name: tool, arguments: JSON.stringify(args) } }] }, { role: 'tool', tool_call_id: `id-${index}`, content: output }];
}
export function assertPaired(messages: ModelMessage[]) {
  let pending = new Set<string>();
  for (const message of messages) {
    if (message.role === 'tool') { expect(pending.delete(message.tool_call_id!)).toBe(true); }
    else { expect(pending.size).toBe(0); pending = new Set(message.tool_calls?.map(call => call.id)); }
  }
  expect(pending.size).toBe(0);
}
function store(maxEntries = 64) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'specpilot-3c-unit-'))); roots.push(root); const workspace = join(root, 'workspace'); mkdirSync(workspace);
  return createToolOutputSpill({ directory: join(root, 'spills'), workspace, projectId: 'p', runId: 'r', maxEntries });
}
it('measures serialized messages, call arguments, tools, mixed text and visual data conservatively without changing low-pressure messages', () => {
  const messages = [...initial(), ...pair(1, 'hello中文🙂')], tools: ModelTool['definition'][] = [{ type: 'function', function: { name: '工具', description: '中文 description', parameters: {} } }];
  const spill = store(), retain = vi.spyOn(spill, 'retain'), before = structuredClone(messages);
  const result = createEmbeddedContextCompactor({ secrets: [], store: spill }).prepare(messages, tools, 2);
  expect(result.messages).toBe(messages); expect(messages).toEqual(before); expect(retain).not.toHaveBeenCalled();
  expect(result.before).toMatchObject({ chars: JSON.stringify({ messages, tools }).length, bytes: Buffer.byteLength(JSON.stringify({ messages, tools })) });
  expect(result.before.estimatedTokens).toBeGreaterThanOrEqual(Math.ceil(result.before.bytes / 2)); expect(result.pruned + result.compactedUnits + result.unloadedImages).toBe(0);
});
it('prunes oldest tool bodies first, keeps existing handles and retains sub-threshold bodies in the original Spill store', () => {
  const spill = store(), existing = spill.retain('read_file', 'original body')!.handle;
  const messages = [...initial(), ...pair(1, 'existing ' + existing + 'x'.repeat(3000)), ...pair(2, 'small inline ' + 'y'.repeat(3000)), ...pair(3, 'recent middle ' + 'z'.repeat(3000)), ...pair(4, 'recent ' + 'w'.repeat(3000))];
  const result = createEmbeddedContextCompactor({ secrets: [], store: spill, contextBudgetChars: 12000, preserveRecentExchanges: 1 }).prepare(messages, [], 5);
  expect(result.pruned).toBe(2); expect(result.compactedUnits).toBe(0); expect(result.messages.slice(-2)).toEqual(messages.slice(-2));
  expect(result.messages[3].content).toContain(existing); const newHandle = String(result.messages[5].content).match(/spill_[a-f0-9]{32}/)![0];
  expect(spill.read({ handle: newHandle })).toMatchObject({ content: 'small inline ' + 'y'.repeat(3000), truncated: false });
  expect(result.after.chars).toBeLessThan(result.before.chars); assertPaired(result.messages);
});
it.each([false, true])('falls back to bounded redacted stubs when Spill is absent/full (%s)', full => {
  const spill = full ? store(1) : undefined; spill?.retain('fixture', 'occupy');
  const secret = 'configured-context-private-key';
  const messages = [...initial(), ...pair(1, secret + 'x'.repeat(5000)), ...pair(2, 'recent')];
  const result = createEmbeddedContextCompactor({ secrets: [secret], store: spill, contextBudgetChars: 5000, preserveRecentExchanges: 1 }).prepare(messages, [], 3);
  expect(result.pruned).toBe(1); expect(result.messages[3].content).toContain('旧工具输出已裁剪'); expect(JSON.stringify(result.messages)).not.toContain(secret); expect(String(result.messages[3].content)).toContain('"truncated":true');
});
it('summarizes only execution metadata, preserves complete recent groups, and merges repeated summaries within a strict bound', () => {
  const factory = createEmbeddedContextCompactor({ secrets: ['configured-summary-secret'], contextBudgetChars: 8000, preserveRecentExchanges: 2, contextSummaryMaxChars: 800 });
  const messages = [...initial(), ...Array.from({ length: 6 }, (_, i) => pair(i + 1, '已写入', { path: `changed-${i}.txt`, content: (i < 4 ? 'REVOKED_DECISION configured-summary-secret' : 'recent') + 'x'.repeat(5000) }, 'write_file')).flat()];
  const result = factory.prepare(messages, [], 7);
  expect(result.compactedUnits).toBe(4); expect(result.messages.slice(-4)).toEqual(messages.slice(-4));
  let summaries = result.messages.filter(message => String(message.content).startsWith('【上下文事实摘要'));
  expect(summaries).toHaveLength(1); expect(String(summaries[0].content).length).toBeLessThanOrEqual(800); expect(summaries[0].content).not.toMatch(/REVOKED_DECISION|configured-summary-secret/); assertPaired(result.messages);
  const again = factory.prepare([...result.messages, ...pair(7, '已写入', { path: 'new.txt', content: 'new'.repeat(1700) }, 'write_file')], [], 8);
  summaries = again.messages.filter(message => String(message.content).startsWith('【上下文事实摘要'));
  expect(summaries).toHaveLength(1); expect(String(summaries[0].content).length).toBeLessThanOrEqual(800); expect(summaries[0].content).toContain('changed-'); assertPaired(again.messages);
  expect(factory.prepare(again.messages, [], 9).compactedUnits).toBe(0);
});
it('keeps multi-call units atomic and rejects orphan/missing/duplicate tool results', () => {
  const multi: ModelMessage[] = [...initial(), { role: 'assistant', content: null, tool_calls: [pair(1, '')[0].tool_calls![0], pair(2, '')[0].tool_calls![0]] }, pair(2, 'b')[1], pair(1, 'a')[1]];
  assertPaired(createEmbeddedContextCompactor({ secrets: [] }).prepare(multi, [], 2).messages);
  for (const messages of [[...initial(), pair(1, 'x')[1]], [...initial(), pair(1, 'x')[0]], [...initial(), pair(1, 'x')[0], pair(1, 'x')[1], pair(1, 'x')[1]]]) {
    expect(() => createEmbeddedContextCompactor({ secrets: [] }).prepare(messages, [], 2)).toThrow(/工具/);
  }
});
it('unloads only base64 image data after the first logical turn and preserves source labels without visual invention', () => {
  const messages = initial(); messages[1].content = [{ type: 'text', text: '任务原文' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,' + Buffer.alloc(10000, 1).toString('base64') } }];
  const factory = createEmbeddedContextCompactor({ secrets: [], contextBudgetChars: 4000 });
  const first = factory.prepare(messages, [], 1, ['/fixture/references/real.png']); expect(first.messages).toBe(messages); expect(first.unloadedImages).toBe(0); expect(first.before.images).toBe(1);
  const second = factory.prepare([...messages, ...pair(1, 'files')], [], 2, ['/fixture/references/real.png']);
  expect(second.unloadedImages).toBe(1); expect(JSON.stringify(second.messages[1])).toContain('real.png'); expect(JSON.stringify(second.messages[1])).toContain('未生成图片内容摘要'); expect(JSON.stringify(second.messages[1])).not.toContain('data:image'); expect(second.after.chars).toBeLessThan(first.before.chars / 3);
});
it('retains immutable system/task/tools even when that protected payload alone exceeds the budget', () => {
  const messages = initial(); messages[0].content = '决定'.repeat(5000);
  const result = createEmbeddedContextCompactor({ secrets: [], contextBudgetChars: 1000 }).prepare(messages, [], 1);
  expect(result.messages).toBe(messages); expect(result.after.chars).toBeGreaterThan(1000);
});
