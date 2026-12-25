import { basename } from 'node:path';
import type { AgentTask, Project, ProjectRevision } from '../domain/project/types';
import type { MemoryMessage } from '../domain/project/project-memory';
import type { ModelMessage, ModelTool } from './provider-model-client';
import { cleanToolOutput, outputSlice, type ToolOutputSpill } from './tool-output-spill';
import { freezeProjectDecisions, implementationDecisionContext, memoryPrecedence, projectMemoryContext } from './project-memory-context';
import { decisionBoundaries } from './workspace-context-handoff';
import { ProviderRuntimeError } from './provider-runtime-error';

export type AuthoritativeMemory = { version: number; decisions: unknown[]; boundaries?: unknown[]; resources?: unknown; workspace?: unknown; taskSnapshot?: { changed: boolean; removed: boolean } };
export type EmbeddedContextOptions = {
  contextBudgetChars?: number;
  contextPruneRatio?: number;
  contextCompactRatio?: number;
  preserveRecentExchanges?: number;
  contextSummaryMaxChars?: number;
  readAuthoritativeMemory?: () => AuthoritativeMemory;
};
export type ContextPressure = { chars: number; bytes: number; estimatedTokens: number; images: number };
type Fact = { tool: string; path?: string; status: 'succeeded' | 'failed'; turn: number };
type Unit = { start: number; end: number; from: number; to: number; tools: ModelMessage[] };
type Summary = { from: number; to: number; calls: Fact[]; changedFiles: string[]; handles: string[]; omitted: number };
const handlePattern = /spill_[a-f0-9]{32}/g;
const isRead = (fact: Fact) => ['read_file', 'read_tool_output'].includes(fact.tool) && fact.status === 'succeeded';
const isWrite = (fact: Fact) => ['write_file', 'edit_file'].includes(fact.tool) && fact.status === 'succeeded';

/** A conservative size estimate, not a provider tokenizer or billing measurement. */
export function measureEmbeddedContext(messages: readonly ModelMessage[], tools: readonly ModelTool['definition'][]): ContextPressure {
  const payload = JSON.stringify({ messages, tools }), bytes = Buffer.byteLength(payload);
  const images = messages.reduce((count, message) => count + (Array.isArray(message.content) ? message.content.filter(part => part.type === 'image_url').length : 0), 0);
  return { chars: payload.length, bytes, estimatedTokens: Math.ceil(bytes / 2) + images * 2048, images };
}

/** Reuse the existing scope/active-decision selectors; never read decisions from a summary. */
export function embeddedProjectMemory(project: Project, secrets: readonly string[], target?: MemoryMessage['viewed'], task?: AgentTask, history: ProjectRevision[] = []): AuthoritativeMemory {
  const memory = projectMemoryContext(project, history, target);
  if (!task) return { ...memory, boundaries: decisionBoundaries(project, secrets) };
  const snapshot = implementationDecisionContext(project, task);
  const ids = new Set(task.workspaceSource ? memory.decisions.map(item => item.id) : freezeProjectDecisions(project, [
    { deliverableId: 'task', version: task.sourceDeliverableVersion },
    ...(task.sourcePrototypeVersion !== undefined ? [{ deliverableId: 'prototype' as const, version: task.sourcePrototypeVersion }] : [])
  ]).ids);
  return { version: memory.version, decisions: (project.memory?.decisions || []).filter(item => ids.has(item.id) && item.status === 'active').map(({ id, scope, text, reason }) => ({ id, scope, text, reason })),
    boundaries: decisionBoundaries(project, secrets), taskSnapshot: { changed: snapshot.changed, removed: snapshot.removed } };
}
export function authoritativeMemoryText(memory: AuthoritativeMemory, secrets: readonly string[]) {
  return '\n\n【当前权威项目记忆：本轮直接读取 project.memory；覆盖历史引用、工具资料与压缩摘要中的旧决定】\n' + memoryPrecedence + '\n' + cleanToolOutput(JSON.stringify(memory), secrets).text;
}

/** Invocation-local, deterministic compaction. No model calls, no new persistence. */
export function createEmbeddedContextCompactor(options: EmbeddedContextOptions & { secrets: readonly string[]; store?: ToolOutputSpill }) {
  const budget = options.contextBudgetChars ?? 120_000, prune = options.contextPruneRatio ?? 0.7, compact = options.contextCompactRatio ?? 0.85;
  const preserve = options.preserveRecentExchanges ?? 3, summaryLimit = options.contextSummaryMaxChars ?? Math.min(4000, Math.max(256, Math.floor(budget * 0.08)));
  if (!Number.isSafeInteger(budget) || budget < 256 || !Number.isFinite(prune) || prune <= 0 || prune >= compact || compact >= 1 ||
    !Number.isFinite(compact) || !Number.isSafeInteger(preserve) || preserve < 1 || !Number.isSafeInteger(summaryLimit) || summaryLimit < 256 || summaryLimit > 8000) throw new ProviderRuntimeError('AGENT_CONTEXT_OPTIONS_INVALID', '上下文预算、触发比例或保留窗口配置无效');
  const facts = new WeakMap<ModelMessage, Fact>(), turns = new WeakMap<ModelMessage, number>();
  let summaryMessage: ModelMessage | undefined, summaryFacts: Summary | undefined;
  const safe = (text: string, limit: number) => outputSlice(cleanToolOutput(text, options.secrets).text, 0, limit).content;
  const handles = (value: unknown) => [...new Set(String(value || '').match(handlePattern) || [])].slice(0, 16);
  function record(message: ModelMessage, tool: string, args: Record<string, unknown>, failed: boolean, turn: number, readPath?: string) {
    facts.set(message, { tool, ...(readPath || typeof args.path === 'string' ? { path: readPath || String(args.path) } : {}), status: failed ? 'failed' : 'succeeded', turn });
  }
  function units(messages: readonly ModelMessage[]) {
    const result: Unit[] = [];
    if (messages[0]?.role !== 'system' || messages[1]?.role !== 'user') throw new ProviderRuntimeError('AGENT_CONTEXT_PROTOCOL_INVALID', '上下文必须保留 system 和首条 user 任务');
    for (let index = 2; index < messages.length;) {
      if (messages[index] === summaryMessage) { index++; continue; }
      const message = messages[index], start = index++, toolMessages: ModelMessage[] = [];
      if (message.role === 'tool') throw new ProviderRuntimeError('AGENT_CONTEXT_PROTOCOL_INVALID', '上下文中出现孤立工具结果');
      if (message.tool_calls?.length) {
        if (message.role !== 'assistant') throw new ProviderRuntimeError('AGENT_CONTEXT_PROTOCOL_INVALID', '工具调用必须属于 assistant');
        const pending = new Map(message.tool_calls.map(call => [call.id, call]));
        if (pending.size !== message.tool_calls.length) throw new ProviderRuntimeError('AGENT_CONTEXT_PROTOCOL_INVALID', '同轮工具调用 ID 重复');
        while (index < messages.length && messages[index].role === 'tool') {
          const response = messages[index++], call = response.tool_call_id && pending.get(response.tool_call_id);
          if (!call) throw new ProviderRuntimeError('AGENT_CONTEXT_PROTOCOL_INVALID', '工具结果不属于当前原子轮次');
          pending.delete(call.id); toolMessages.push(response);
          if (!facts.has(response)) {
            let args: Record<string, unknown> = {}; try { args = JSON.parse(call.function.arguments); } catch { /* no arbitrary free-text arguments enter facts */ }
            const output = String(response.content || '');
            record(response, call.function.name, args, output.startsWith('工具执行失败') || call.function.name === 'run_command' && !/^退出码：0\n/.test(output), turns.get(message) ?? result.length + 1);
          }
        }
        if (pending.size) throw new ProviderRuntimeError('AGENT_CONTEXT_PROTOCOL_INVALID', '工具调用缺少完整对应结果');
      }
      const turn = turns.get(message) ?? facts.get(toolMessages[0])?.turn ?? (summaryFacts?.to ?? 0) + result.length + 1;
      result.push({ start, end: index, from: turn, to: turn, tools: toolMessages });
    }
    return result;
  }
  function prepare(messages: ModelMessage[], tools: ModelTool['definition'][], turnCount: number, imagePaths: string[] = []) {
    const before = measureEmbeddedContext(messages, tools), grouped = units(messages), recent = grouped.slice(-preserve);
    const retainedTools = recent.flatMap(unit => unit.tools);
    const lostReads = new Set<string>();
    const lose = (message: ModelMessage, entireUnit = false) => { const fact = facts.get(message); if (fact?.path && (isRead(fact) || entireUnit && isWrite(fact))) lostReads.add(fact.path); };
    let next = messages, pruned = 0, unloadedImages = 0, compactedUnits = 0;
    let measured = before, dirty = false;
    const pressure = () => { if (dirty) { measured = measureEmbeddedContext(next, tools); dirty = false; } return measured; };
    const replace = (index: number, value: ModelMessage) => { if (next === messages) next = messages.slice(); next[index] = value; dirty = true; };
    if (before.chars >= budget * prune) {
      for (const unit of grouped.slice(0, Math.max(0, grouped.length - preserve))) {
        for (let index = unit.start + 1; index < unit.end && pressure().chars >= budget * prune; index++) {
          const original = next[index];
          if (original.role !== 'tool' || typeof original.content !== 'string' || original.content.length <= 512) continue;
          const fact = facts.get(original)!;
          const text = cleanToolOutput(original.content, options.secrets).text;
          let references = handles(text);
          if (!references.length && fact.tool !== 'read_tool_output') {
            const stored = options.store?.retain(fact.tool, text); if (stored) references = [stored.handle];
          }
          const content = '〔旧工具输出已裁剪；按需回查句柄，修改文件前重新 read_file〕' + JSON.stringify({ tool: safe(fact.tool, 100), status: fact.status,
            handles: references.slice(0, 4), chars: text.length, head: safe(text, 70), tail: safe(outputSlice(text, Math.max(0, text.length - 50), text.length).content, 50), truncated: true });
          if (content.length >= original.content.length) continue;
          const replacement = { ...original, content }; facts.set(replacement, fact); replace(index, replacement); lose(original); pruned++;
        }
      }
      if (turnCount > 1 && pressure().chars >= budget * prune && Array.isArray(next[1]?.content)) {
        let image = 0;
        const content = next[1].content.map(part => {
          if (part.type !== 'image_url') return part;
          const path = imagePaths[image++];
          if (!/^data:image\/[^;]+;base64,/i.test(part.image_url.url)) return part;
          unloadedImages++;
          return { type: 'text' as const, text: `旧视觉附件已卸载，未生成图片内容摘要。源文件 ${safe(path || `image-${image}`, 300)}（${safe(basename(path || `image-${image}`), 120)}）；原生资料仍位于本轮只读 references/ 索引，可按原路径查阅。` };
        });
        if (unloadedImages) replace(1, { ...next[1], content });
      }
      if (pressure().chars >= budget * compact) {
        const candidates = units(next), old = candidates.slice(0, Math.max(0, candidates.length - preserve));
        if (old.length) {
          const merged: Summary = { from: summaryFacts?.from ?? old[0].from, to: old.at(-1)!.to,
            calls: [...(summaryFacts?.calls || [])], changedFiles: [...(summaryFacts?.changedFiles || [])], handles: [...(summaryFacts?.handles || [])], omitted: summaryFacts?.omitted ?? 0 };
          for (const unit of old) for (const message of unit.tools) {
            const fact = facts.get(message)!;
            merged.calls.push({ tool: safe(fact.tool, 100), ...(fact.path ? { path: safe(fact.path, 240) } : {}), status: fact.status, turn: fact.turn });
            if (fact.path && isWrite(fact)) merged.changedFiles.push(safe(fact.path, 240));
            merged.handles.push(...handles(message.content));
          }
          merged.changedFiles = [...new Set(merged.changedFiles)]; merged.handles = [...new Set(merged.handles)];
          merged.omitted += Math.max(0, merged.changedFiles.length - 24) + Math.max(0, merged.handles.length - 16);
          merged.changedFiles = merged.changedFiles.slice(-24); merged.handles = merged.handles.slice(-16);
          const render = () => '【上下文事实摘要：不包含历史决定，当前有效决定仅以系统权威区段为准】\n' + cleanToolOutput(JSON.stringify(merged), options.secrets).text;
          while (merged.calls.length > 24 || render().length > summaryLimit && merged.calls.length) { merged.calls.shift(); merged.omitted++; }
          while (render().length > summaryLimit && merged.changedFiles.length) { merged.changedFiles.shift(); merged.omitted++; }
          while (render().length > summaryLimit && merged.handles.length) { merged.handles.shift(); merged.omitted++; }
          const replacement: ModelMessage = { role: 'assistant', content: render() };
          const candidate = [next[0], next[1], replacement, ...candidates.slice(-preserve).flatMap(unit => next.slice(unit.start, unit.end))];
          if (measureEmbeddedContext(candidate, tools).chars < pressure().chars) {
            for (const unit of old) unit.tools.forEach(message => lose(message, true));
            next = candidate; dirty = true; summaryMessage = replacement; summaryFacts = merged; compactedUnits = old.length;
          }
        }
      }
    }
    const after = next === messages ? before : pressure();
    return { messages: next, before, after, pruned, unloadedImages, compactedUnits, lostReads: [...lostReads], retainedTools,
      retainedWrites: retainedTools.map(message => facts.get(message)!).filter(fact => fact.path && fact.tool === 'write_file' && fact.status === 'succeeded').map(fact => fact.path!) };
  }
  return { prepare, record, assistant(message: ModelMessage, turn: number) { turns.set(message, turn); } };
}
