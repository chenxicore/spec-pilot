import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { AgentState } from '../domain/project/types';
import { AGENT_LOG_MAX_ENTRIES, AGENT_LOG_MAX_LINE_LENGTH } from './agentLogs';

const taskProgressSchema = z.object({
  id: z.string(),
  startedAt: z.string().optional(),
  processRunToken: z.string().optional(),
  lastHeartbeatAt: z.string().optional(),
  lastActivityAt: z.string().optional(),
  logOffset: z.number().int().nonnegative().optional(),
  lastProbedAt: z.string().optional()
}).strict();
const progressSchema = z.object({
  baseHash: z.string().regex(/^[a-f0-9]{64}$/),
  projectId: z.string(),
  logs: z.array(z.string().max(AGENT_LOG_MAX_LINE_LENGTH + 32)).max(AGENT_LOG_MAX_ENTRIES),
  logOffset: z.number().int().nonnegative(),
  tasks: z.array(taskProgressSchema)
}).strict();
type ProgressRecord = z.infer<typeof progressSchema>;

function recordPath(statePath: string, projectId: string) {
  return join(`${statePath}.runtime`, `${createHash('sha256').update(projectId).digest('hex')}.json`);
}
function readRecord(path: string): ProgressRecord | undefined {
  try { return progressSchema.parse(JSON.parse(readFileSync(path, 'utf8'))); } catch { return undefined; }
}

/** Observations only: execution status, evidence, artifacts and checkpoints stay in the main snapshot. */
export function writeAgentProgress(statePath: string, baseHash: string, state: AgentState, ownsWriter: () => boolean) {
  const record: ProgressRecord = {
    baseHash, projectId: state.projectId, logs: state.logs, logOffset: state.logOffset || 0,
    tasks: state.tasks.filter(task => task.status === 'running').map(task => ({
      id: task.id, startedAt: task.startedAt, lastHeartbeatAt: task.lastHeartbeatAt, lastActivityAt: task.lastActivityAt,
      ...(task.process ? { processRunToken: task.process.runToken, logOffset: task.process.logOffset, lastProbedAt: task.process.lastProbedAt } : {})
    }))
  };
  progressSchema.parse(record);
  if (!ownsWriter()) throw new Error('运行进度写入者已变更');
  const path = recordPath(statePath, state.projectId);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(record), { mode: 0o600 });
    if (!ownsWriter()) throw new Error('运行进度写入者已变更');
    if (readRecord(path)) copyFileSync(path, `${path}.bak`);
    renameSync(temporary, path);
    if (!existsSync(`${path}.bak`)) copyFileSync(path, `${path}.bak`);
  } finally { rmSync(temporary, { force: true }); }
}

/** A record from a different snapshot can never overwrite a saved terminal or rollback state. */
export function restoreAgentProgress(statePath: string, baseHash: string | ((projectId: string) => string | undefined), agents: Record<string, AgentState>, projectIds?: readonly string[]) {
  const selected = projectIds ? new Set(projectIds) : undefined;
  for (const state of Object.values(agents).filter(item => !selected || selected.has(item.projectId))) {
    const expected = typeof baseHash === 'function' ? baseHash(state.projectId) : baseHash;
    if (!expected) continue;
    const path = recordPath(statePath, state.projectId);
    const record = [readRecord(path), readRecord(`${path}.bak`)].find(item => item?.baseHash === expected && item.projectId === state.projectId);
    if (!record) continue;
    // All identities must still be running; apply the record atomically rather than mixing runs.
    if (!record.tasks.length || record.tasks.some(patch => {
      const task = state.tasks.find(item => item.id === patch.id);
      return !task || task.status !== 'running' || task.startedAt !== patch.startedAt || task.process?.runToken !== patch.processRunToken;
    })) continue;
    state.logs = record.logs;
    state.logOffset = record.logOffset;
    for (const patch of record.tasks) {
      const task = state.tasks.find(item => item.id === patch.id)!;
      task.lastHeartbeatAt = patch.lastHeartbeatAt;
      task.lastActivityAt = patch.lastActivityAt;
      if (task.process) {
        task.process.logOffset = patch.logOffset;
        task.process.lastProbedAt = patch.lastProbedAt;
      }
    }
  }
}

export function removeAgentProgress(statePath: string, projectId: string) {
  const path = recordPath(statePath, projectId);
  const directory = dirname(path);
  if (!existsSync(directory)) return;
  const name = path.slice(directory.length + 1);
  for (const entry of readdirSync(directory)) {
    if (entry === name || entry === `${name}.bak` || entry.startsWith(`${name}.`) && entry.endsWith('.tmp')) rmSync(join(directory, entry), { force: true });
  }
}
