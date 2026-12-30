import { decisionBlock, memoryVersion, reanchor as shouldAnchor } from '../memory';
import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import {
  ephemeral,
  warmOnlyLead,
  interactionSafe,
  WarmProcessPool,
  type Turn,
  type Live,
  type Reply,
} from '@specpilot/core-runtime';
import { gitHead } from '../worktree/git';

export type Role = 'execution' | 'thinking' | 'review';
export type Job = Turn & {
  roleId: Role;
  worktreeId?: string;
  isCurrent?: () => boolean;
  inbox?: (fresh: boolean, cursor: number) => string;
  handoff?: () => string;
};
export function suspension(error: unknown) {
  const msg = String(error);
  if (/429|rate.?limit|quota exceeded/i.test(msg)) return 'rate_limit';
  if (/401|auth.*expired|unauthorized|not authenticated/i.test(msg)) return 'auth_expired';
}
export class UnifiedSteer {
  private active = new Map<string, { job: Job; text?: string }>();
  constructor(
    readonly pool: WarmProcessPool,
    private token: string,
  ) {}
  async steer(id: string, text: string) {
    const a = this.active.get(id);
    if (!a || a.text || !interactionSafe(text, [this.token])) return false;
    if (a.job.provider !== 'antigravity') return this.pool.steer(a.job, text);
    a.text = text;
    await this.pool.invalidate(a.job, 'cancel');
    return true;
  }
  async run(id: string, job: Job, emit: (v: Live) => void, signal?: AbortSignal) {
    const active: { job: Job; text?: string } = { job };
    this.active.set(id, active);
    try {
      return await this.pool.run(job, emit);
    } catch (error) {
      if (!active.text || signal?.aborted || !String(error).includes('已取消')) throw error;
      emit({ type: 'delta', text: '', replace: true });
      return this.pool.run({ ...job, prompt: active.text }, emit);
    } finally {
      this.active.delete(id);
    }
  }
}
export class RoleThreadPool {
  readonly control: UnifiedSteer;
  constructor(
    private db: DatabaseSync,
    readonly pool: WarmProcessPool,
    private token: string,
  ) {
    this.control = new UnifiedSteer(pool, token);
  }
  invalidate(graph: string, status: 'dirty' | 'invalidated' = 'dirty') {
    this.db.prepare('UPDATE role_threads SET status=? WHERE graphId=?').run(status, graph);
  }
  get(j: Job) {
    return this.db
      .prepare(
        'SELECT * FROM role_threads WHERE graphId=? AND roleId=? AND slot=? AND provider=? AND model=? AND worktreeId=?',
      )
      .get(j.taskGraphId, j.roleId, j.slot ?? '', j.provider, j.model ?? '', j.worktreeId ?? '');
  }
  async run(id: string, j: Job, emit: (v: Live) => void, signal?: AbortSignal, resume = false) {
    const graph = j.taskGraphId,
      role = j.roleId,
      mode = j.mode ?? (role === 'execution' ? 'workspace-write' : 'read-only'),
      once = ephemeral({ ...j, mode }),
      warmOnly = warmOnlyLead(j),
      head = gitHead(j.workingDir);
    // Switching back to an earlier model must not reopen an out-of-date conversation.
    this.db
      .prepare(
        "UPDATE role_threads SET status='dirty' WHERE graphId=? AND roleId=? AND slot=? AND worktreeId=? AND (provider<>? OR model<>? OR configHash<>?)",
      )
      .run(graph, role, j.slot ?? '', j.worktreeId ?? '', j.provider, j.model ?? '', j.configHash ?? '');
    const prev = this.get(j);
    const reset = !!(j.slot === 'lead' && (j.inbox || warmOnly) && prev?.reanchor);
    if (reset && !resume) await this.pool.invalidate(j);
    const space = String(
      this.db.prepare('SELECT workspaceId FROM task_graphs WHERE id=?').get(graph)?.workspaceId,
    );
    const revision = memoryVersion(this.db, space);
    // A recovered supervisor cannot attest which decision set it saw before a restart.
    const stale = () => (resume && revision > 0) || memoryVersion(this.db, space) !== revision;
    const memory = () => decisionBlock(this.db, space, this.token);
    const clean =
      !reset &&
      // Read-only Codex stores its resumable thread in the private invocation scratch.
      (resume || j.provider !== 'codex' || j.mode !== 'read-only' || this.pool.hasWarm(j)) &&
      !j.local &&
      !once &&
      prev &&
      prev.configHash === (j.configHash ?? '') &&
      prev.status === 'clean' &&
      (warmOnly ? !prev.archiveRef && this.pool.hasWarm(j) : j.provider === 'codex' || !!prev.archiveRef) &&
      prev.memoryVersion === revision &&
      prev.gitHead === head &&
      prev.worktreeId === (j.worktreeId ?? '');
    if (warmOnly && !clean && !resume) await this.pool.releaseLead(graph);
    const turn: Job = {
      ...j,
      runId: j.runId ?? randomUUID(),
      mode,
      sessionId: clean ? String(prev.sessionId) : undefined,
      lastTurnId: clean ? prev.lastTurnId?.toString() : undefined,
      archiveRef: clean ? prev.archiveRef?.toString() : undefined,
    };
    const fresh = () => {
      turn.sessionId = turn.lastTurnId = turn.archiveRef = undefined;
      turn.prompt = j.prompt + (j.handoff?.() ?? '') + (j.inbox?.(true, 0) ?? '') + memory();
    };
    if (!clean && !once && prev && !resume) fresh();
    else if (!resume)
      turn.prompt += (j.inbox?.(!clean, Number(prev?.ledgerSeq ?? 0)) ?? '') + (clean ? '' : memory());
    if (!interactionSafe(turn.prompt, [this.token], 150000)) throw Error('任务含敏感内容');
    let noArchive = false;
    const cancel = () => {
      void this.pool.invalidate(j, 'cancel');
    };
    signal?.throwIfAborted();
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      let result: Reply;
      try {
        result = await (resume
          ? this.pool.resume(turn.runId!, emit)
          : this.control.run(id, turn, emit, signal));
      } catch (error) {
        // Retry only stale pre-inference handshakes, never an ambiguous lost response.
        if (
          resume ||
          !clean ||
          !/原 Codex 会话已变化|AGY 热会话已失效|原生归档缺失|成功会话快照已失效|会话来源|历史会话/.test(String(error))
        )
          throw error;
        if (stale()) throw error;
        this.invalidate(graph);
        fresh();
        if (!interactionSafe(turn.prompt, [this.token], 150000)) throw Error('任务含敏感内容');
        signal?.throwIfAborted();
        result = await this.control.run(id, turn, emit, signal);
      }
      noArchive = j.provider !== 'codex' && !result.archiveRef && !(warmOnly && this.pool.hasWarm(j));
      signal?.throwIfAborted();
      if (j.isCurrent && !j.isCurrent()) throw Error('决策过期');
      if (gitHead(j.workingDir) !== head) {
        this.invalidate(graph);
        throw Error('Git HEAD 已改变');
      }
      if (
        this.db
          .prepare(
            "SELECT 1 FROM role_threads WHERE graphId=? AND sessionId=? AND (roleId<>? OR slot<>? OR roleId='review')",
          )
          .get(graph, result.sessionId, role, j.slot ?? '') ||
        this.db
          .prepare(
            "SELECT 1 FROM task_nodes WHERE graphId=? AND sessionId=? AND (roleId<>? OR slot<>? OR roleId='review')",
          )
          .get(graph, result.sessionId, role, j.slot ?? '')
      )
        throw Error('角色会话重复');
      // Let in-flight work finish, but never publish its old session as clean.
      if (stale()) {
        this.db
          .prepare(
            "UPDATE role_threads SET status='invalidated',archiveRef=NULL,reanchor=1 WHERE graphId=? AND roleId=? AND slot=?",
          )
          .run(graph, role, j.slot ?? '');
        return result;
      }
      const same = turn.sessionId === result.sessionId;
      const usage = result.usage,
        old = same && prev?.usage ? JSON.parse(String(prev.usage)) : undefined;
      const rounds = same ? Number(prev?.rounds) + 1 : 1;
      const reanchor = shouldAnchor(
        usage?.inputTokens ?? 0,
        usage?.contextWindow,
        usage ? old?.inputTokens : undefined,
        rounds,
      );
      this.db
        .prepare(
          'INSERT OR REPLACE INTO role_threads(graphId,roleId,provider,model,sessionId,lastTurnId,archiveRef,usage,status,gitHead,worktreeId,rounds,reanchor,slot,configHash,ledgerSeq,memoryVersion) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        )
        .run(
          graph,
          role,
          j.provider,
          j.model ?? '',
          result.sessionId,
          result.lastTurnId ?? null,
          result.archiveRef ?? null,
          usage ? JSON.stringify(usage) : null,
          once || noArchive || j.local ? 'invalidated' : 'clean',
          head,
          j.worktreeId ?? '',
          rounds,
          Number(!!reanchor),
          j.slot ?? '',
          j.configHash ?? '',
          same ? Number(prev?.ledgerSeq ?? 0) : 0,
          revision,
        );
      return result;
    } finally {
      signal?.removeEventListener('abort', cancel);
      if (once || noArchive || signal?.aborted || stale()) await this.pool.invalidate(j);
    }
  }
}
