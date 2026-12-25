import type { MemoryMessage } from "../domain/project/project-memory";
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import type { AgentProfile, Deliverable, Project, ProjectRevision } from '../domain/project/types';
import { readDurableRecord, type DurableOptions } from '../server/process/durable-process';
import type { ConversationRunRecord } from '../server/conversation-run-store';

const uuid = /^[a-f0-9-]{36}$/;
function readRecord(path: string) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) throw new Error('Invalid session record');
  return JSON.parse(readFileSync(path, 'utf8')) as ConversationRunRecord;
}
function configurationHash(workspace: string, command: string) {
  const hash = createHash('sha256');
  const files = [join(homedir(), '.codex', 'config.toml'), join(homedir(), '.codex', 'auth.json'), join(homedir(), '.codex', 'AGENTS.md')];
  for (let path = realpathSync(workspace); ; path = dirname(path)) {
    files.push(join(path, '.codex', 'config.toml'), join(path, 'AGENTS.md'), join(path, 'AGENTS.override.md'));
    if (dirname(path) === path) break;
  }
  // A changed binary/wrapper can change native defaults even with the same command string.
  const binary = command.includes('/') ? command : (process.env.PATH || '').split(delimiter).map(path => join(path, command)).find(path => { try { return lstatSync(path).isFile() || lstatSync(path).isSymbolicLink(); } catch { return false; } });
  if (binary) { const path = realpathSync(binary), stat = lstatSync(path); hash.update(JSON.stringify([path, stat.size, stat.mtimeMs])); }
  for (const path of files) {
    hash.update(path);
    try {
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) return randomUUID();
      hash.update(readFileSync(path));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return randomUUID();
      hash.update('absent');
    }
  }
  return hash.digest('hex');
}

/** Reuse only the latest, successfully committed discussion, never a foreign,
 * canceled, failed, stale-context, imported or exec-fallback native session. */
export function discussionSession(input: { project: Project; deliverables: Deliverable[]; history: ProjectRevision[]; message: string; interruptedMessages?: string[]; localFiles?: unknown[]; viewed?: MemoryMessage["viewed"] }, provider: AgentProfile, workspace: string, durable: DurableOptions, instructions: string): NonNullable<DurableOptions['codexSession']> {
  const hash = createHash('sha256');
  hash.update(JSON.stringify({ version: 1, project: { ...input.project, memory: input.project.memory?.version || undefined }, deliverables: input.deliverables, viewed: input.viewed, changes: input.history.filter(item => item.kind !== 'discussion'), provider, workspace: realpathSync(workspace), mode: 'read-only', instructions }));
  hash.update(configurationHash(workspace, provider.command!));
  const binding = hash.digest('hex');
  const result: NonNullable<DurableOptions['codexSession']> = { binding, resumePrompt: `继续当前项目的只读讨论。直接输出公开 Markdown，不修改文件或成果。最新用户消息：\n${input.message}` };
  // A later successful thread may never have seen these interrupted questions.
  // Start fresh so the bounded full prompt includes them and current history.
  if (input.interruptedMessages?.length || input.localFiles?.length) return result;
  const previous = input.history[0];
  const id = previous?.conversationRun?.id;
  if (previous?.kind !== 'discussion' || !id || !uuid.test(id) || durable.previousConversationId !== id || !durable.run || durable.run.projectId !== input.project.id) return result;
  try {
    const root = join(durable.root, 'conversations');
    if (lstatSync(root).isSymbolicLink()) return result;
    const directory = join(root, id);
    if (lstatSync(directory).isSymbolicLink()) return result;
    const run = readRecord(join(directory, 'record.json'));
    if (run.id !== id || run.projectId !== input.project.id || run.status !== 'completed' || run.message !== previous.request) return result;
    if (!run.process || !uuid.test(run.process.runToken) || run.process.recordPath !== join(durable.root, run.process.runToken) || lstatSync(run.process.recordPath).isSymbolicLink()) return result;
    const record = readDurableRecord(run.process);
    if (record?.run?.projectId !== input.project.id || record.run.runId !== id || record.run.kind !== 'conversation' || record.transport !== 'codex-app-server' || record.sessionBinding !== binding || record.status !== 'exited' || record.result?.reason !== 'exit' || record.result.code !== 0 || record.result.protocolError || !/^[a-zA-Z0-9_-]{1,160}$/.test(record.result.sessionId || '')) return result;
    result.resumeId = record.result.sessionId;
    result.previousTurnId = record.result.turnId;
    if (!result.previousTurnId) delete result.resumeId;
  } catch { /* Incomplete, missing or invalid evidence starts a fresh thread. */ }
  return result;
}
