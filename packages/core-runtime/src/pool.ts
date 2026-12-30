import { signalTree } from '../../../src/server/process/process-tree.mjs';
import { codexSteps } from './codex-step';
import { turnClock, turnDeadline } from './turn-clock';
import { piRpc } from './pi-rpc';
import { confirmed, selectProfile } from './codex-profile';
import {
  claimDurableProcess,
  cancelDurableProcess,
  readDurableRecord,
} from '../../../src/server/process/durable-process';
import { setTimeout as wait } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, rmSync, readdirSync, writeFileSync, realpathSync, readFileSync, watch, type FSWatcher } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { providerAdapter } from '../../../src/services/provider-adapters';
import { createAgentProtocol } from '../../../src/server/process/agent-protocol.mjs';
import { redactAgentCallText } from '../../../src/server/process/agent-call-records.mjs';
import { interactionSafe, validQuestionAnswers } from '../../../src/server/process/workspace-interaction.mjs';
import type {
  WorkspaceInteraction,
  WorkspaceAnswers,
} from '../../../src/domain/project/workspace-interaction';
import type { ProviderTokenUsage } from '../../../src/server/process/provider-token-usage.mjs';
import { Channel, type Handle } from './channel';
import type { McpServerConfig } from '../../../src/domain/project/types';
import { prepare, archiveSession, nativeServers, permitted } from './session';
import { profile, type LocalAgent, type Provider } from './profiles';
import { AcpTransport, type Negotiation } from './acp';

// Only an unambiguous, single-use refusal may replace ACP cancellation.
function rejectOnce(options: unknown, secrets: string[]) {
  if (!Array.isArray(options) || options.length > 32) return;
  const ids = new Set<string>();
  let reject: string | undefined;
  for (const option of options) {
    const id = option?.optionId;
    if (typeof id !== 'string' || !id.trim() || id.length > 128 || ids.has(id) ||
        !['allow_once', 'allow_always', 'reject_once', 'reject_always'].includes(option.kind)) return;
    ids.add(id);
    if (option.kind === 'reject_once') {
      if (reject || !interactionSafe(id, secrets)) return;
      reject = id;
    }
  }
  return reject;
}

export type Key = {
  slot?: string;
  provider?: string;
  configHash?: string;
  taskGraphId: string;
  roleId: string;
  workingDir: string;
};
export type Turn = Key & {
  mcpServers?: McpServerConfig[];
  mode?: 'read-only' | 'workspace-write';
  provider: Provider;
  local?: LocalAgent;
  probe?: (result: Negotiation) => void;
  model?: string;
  reasoningEffort?: 'low' | 'medium' | 'high' | 'xhigh';
  approve?: (call: { title: string; rawInput?: object }) => boolean;
  prompt: string;
  sessionId?: string;
  lastTurnId?: string;
  archiveRef?: string;
  images?: string[];
  timeout?: number;
  runId?: string;
};
export type Reply = {
  text: string;
  sessionId: string;
  lastTurnId?: string;
  usage?: ProviderTokenUsage;
  archiveRef?: string;
  pid: number;
  reused: boolean;
};
// The lead can continue on its live channel only. Never export or restore its native DB.
export function warmOnlyLead(t: Key) {
  return t.provider === 'antigravity' && t.roleId === 'thinking' && t.slot === 'lead';
}
export function ephemeral(t: Turn) {
  return (
    /^(?:race-[abc]|discuss-(?:[abc]|summary))$/.test(t.slot ?? '') ||
    t.roleId === 'review' ||
    (t.mode === 'read-only' && t.roleId === 'advisor')
  );
}
export type Interaction = WorkspaceInteraction;
export type Live =
  | { type: 'delta' | 'tool' | 'progress'; text: string; replace?: boolean; final?: boolean; stepId?: number }
  | { type: 'pending'; pending?: Interaction };
type Pending = {
  item: Interaction;
  reply: (answer?: WorkspaceAnswers | boolean) => void;
  timer: NodeJS.Timeout;
};
type Entry = {
  mode: NonNullable<Turn['mode']>;
  nativeProfile?: string;
  watcher?: FSWatcher;
  channel: Channel;
  session: ReturnType<typeof prepare>;
  key: Key;
  branch: string;
  provider: string;
  model?: string;
  init?: string;
  protocol?: ReturnType<typeof createAgentProtocol>;
  pending?: Pending;
  stop?: (message: string) => void;
  idle?: NodeJS.Timeout;
  busy: boolean;
  closing?: Promise<void>;
  last?: Reply;
};
export function head(cwd: string) {
  try {
    return readFileSync(join(cwd, '.git', 'HEAD'), 'utf8');
  } catch {
    return '';
  }
}
const keyOf = (k: Key) =>
  JSON.stringify([k.taskGraphId, k.roleId, k.workingDir, k.slot ?? '', k.provider ?? '', k.configHash ?? '']);
export class WarmProcessPool {
  private entries = new Map<string, Entry>();
  private copies = new Set<string>();
  // Only the pool can mint a writable non-delivery root. Never trust a path supplied by a turn.
  createCopy() {
    const path = this.root + '-copy-' + randomUUID();
    mkdirSync(path, { mode: 0o700 });
    try {
      writeFileSync(join(this.root, basename(path)), '', { flag: 'wx', mode: 0o600 });
    } catch (error) {
      rmSync(path, { recursive: true });
      throw error;
    }
    this.copies.add(path);
    return path;
  }
  async releaseCopy(path: string) {
    if (!this.copies.has(path)) throw Error('无效的临时副本');
    for (const e of this.entries.values()) if (e.key.workingDir === path) await this.remove(e);
    rmSync(path, { force: true, recursive: true });
    rmSync(join(this.root, basename(path)), { force: true });
    this.copies.delete(path);
  }
  private wal: DatabaseSync;
  private closed = false;
  private busy = new Set<string>();
  constructor(
    private root: string,
    private options: {
      piTools?: () => import('./providers').CatalogTools;
      limit?: number;
      idleMs?: number;
      secrets?: string[];
      onStart?: (h: Handle) => void;
    } = {},
  ) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    this.root = realpathSync.native(root);
    this.wal = new DatabaseSync(join(root, 'control.db'));
    this.wal.exec(
      'PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,run TEXT,body TEXT); CREATE TABLE IF NOT EXISTS owners(id TEXT PRIMARY KEY,handle TEXT)',
    );
  }
  replay(run: string) {
    return this.wal
      .prepare('SELECT body FROM events WHERE run=? ORDER BY seq')
      .all(run)
      .map((r) => JSON.parse(String(r.body)));
  }
  private adopted = new Map<string, { entry: Entry; turn: Turn; reused: boolean }>();
  async recover(active = new Set<string>()) {
    for (const row of this.wal.prepare('SELECT * FROM owners').all()) {
      const previous = JSON.parse(String(row.handle)) as Handle & { taskContextProcessGroup?: number };
      // A missing heartbeat or unreadable record does not certify group exit.
      if (
        !/^[0-9a-f-]{36}$/.test(previous.runToken) ||
        previous.recordPath !== join(this.root, previous.runToken)
      )
        throw Error('历史进程目录无效');
      if (!lstatSync(previous.recordPath, { throwIfNoEntry: false })) {
        const group = previous.taskContextProcessGroup;
        if (
          !group ||
          !Number.isSafeInteger(group) ||
          group <= 1 ||
          !Number.isSafeInteger(previous.pid) ||
          previous.pid <= 1
        )
          throw Error('历史进程组未知');
        for (const pid of [previous.pid, -previous.pid, -group]) {
          try {
            if (pid < 0) signalTree(-pid, 0);
            else process.kill(pid, 0);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ESRCH') continue;
            throw error;
          }
          throw Error('历史进程组尚未确认退出');
        }
        this.wal.prepare('DELETE FROM owners WHERE id=?').run(row.id);
        continue;
      }
      const h = claimDurableProcess(previous);
      if (!h) throw Error('历史进程归属未确认');
      const meta = JSON.parse(String(row.handle));
      if (
        !meta.hasMcp &&
        !meta.turn?.workingDir?.startsWith(this.root + '-copy-') &&
        meta.turn &&
        active.has(meta.turn.runId) &&
        readDurableRecord(h)?.status === 'running'
      ) {
        const t: Turn = meta.turn;
        // A v6 supervisor has a three-component key. Upgrade only its exact owner.
        if (!t.slot && !t.configHash && row.id === JSON.stringify([t.taskGraphId, t.roleId, t.workingDir])) {
          this.wal.prepare('UPDATE owners SET id=? WHERE id=?').run(keyOf(t), row.id);
          row.id = keyOf(t);
        }
        if (keyOf(t) !== row.id || h.cwd !== t.workingDir) throw Error('恢复身份不一致');
        const entry: Entry = {
          key: t,
          branch: meta.branch,
          mode: t.mode ?? 'workspace-write',
          provider: t.provider,
          model: t.model,
          busy: true,
          init: meta.init,
          nativeProfile: meta.nativeProfile,
          channel: new Channel(),
          session: {
            ...archiveSession(this.root, t, this.secrets, meta.state),
            invocation: { command: '', args: [], env: {}, cleanup() {} },
          },
        };
        this.entries.set(keyOf(t), entry);
        this.adopted.set(t.runId!, { entry, turn: t, reused: meta.reused });
        this.wal
          .prepare('UPDATE owners SET handle=? WHERE id=?')
          .run(JSON.stringify({ ...meta, ...h }), row.id);
        continue;
      }
      if (readDurableRecord(h)?.status === 'running') cancelDurableProcess(h);
      const deadline = Date.now() + 10000;
      while (readDurableRecord(h)?.status !== 'exited') {
        if (Date.now() > deadline) throw Error('历史进程组尚未确认退出');
        await wait(100);
      }
      this.wal.prepare('DELETE FROM owners WHERE id=?').run(row.id);
    }
    // A copy is never resumed. Sweep only after the old process groups have exited.
    const prefix = basename(this.root) + '-copy-';
    for (const entry of readdirSync(this.root)) {
      if (entry.startsWith(prefix) && /^[a-f0-9-]{36}$/.test(entry.slice(prefix.length))) {
        rmSync(join(dirname(this.root), entry), { recursive: true, force: true });
        rmSync(join(this.root, entry));
      }
    }
  }
  adoptedConfig(run: string) {
    return this.adopted.get(run)?.turn.configHash;
  }
  async resume(run: string, emit: (event: Live) => void) {
    const found = this.adopted.get(run);
    if (!found) {
      const last = this.replay(run).at(-1);
      if (last?.type === 'done') return last.result as Reply;
      throw Error('监督进程已中断，请从基线重试');
    }
    const { entry, turn, reused } = found;
    this.adopted.delete(run);
    const key = keyOf(turn);
    const meta = JSON.parse(
      String(this.wal.prepare('SELECT handle FROM owners WHERE id=?').get(key)?.handle),
    );
    try {
      await entry.channel.adopt(meta, meta.resume, run);
      if (entry.branch !== head(turn.workingDir) || !Number.isFinite(meta.deadline) || meta.deadline <= Date.now())
        throw Error('恢复已过期');
      const result = await this.execute(entry, turn, reused, emit, meta.deadline);
      this.wal
        .prepare('INSERT INTO events(run,body) VALUES(?,?)')
        .run(run, JSON.stringify({ type: 'done', result }));
      return result;
    } finally {
      await this.remove(entry);
    }
  }
  private get secrets() {
    return this.options.secrets ?? [];
  }
  private async remove(e: Entry) {
    if (!e.closing)
      e.closing = (async () => {
        e.watcher?.close();
        clearTimeout(e.idle);
        clearTimeout(e.pending?.timer);
        e.stop?.('已取消');
        await e.channel.close();
        e.session.invocation.cleanup();
        this.entries.delete(keyOf(e.key));
        if (e.channel.ownerToken)
          this.wal.prepare("DELETE FROM owners WHERE id=? AND json_extract(handle,'$.ownerToken')=?")
            .run(keyOf(e.key), e.channel.ownerToken);
      })();
    await e.closing;
  }
  hasWarm(key: Key) {
    const e = this.entries.get(keyOf(key));
    return !!e?.channel.alive && !e.closing && !e.busy;
  }
  async releaseIdle(graphs: Set<string>) {
    await Promise.all(
      [...this.entries.entries()]
        .filter(([key, e]) => graphs.has(e.key.taskGraphId) && !e.busy && !this.busy.has(key))
        .map(([, e]) => this.remove(e)),
    );
  }
  async invalidateGraph(graph: string) {
    await Promise.all(
      [...this.entries.values()].filter((e) => e.key.taskGraphId === graph).map((e) => this.remove(e)),
    );
  }
  async releaseLead(graph: string) {
    await Promise.all([...this.entries.values()]
      .filter((e) => e.key.taskGraphId === graph && warmOnlyLead(e.key))
      .map((e) => this.remove(e)));
  }
  async invalidate(key: Key, reason: 'branch' | 'rollback' | 'end' | 'cancel' = 'end') {
    const e = this.entries.get(keyOf(key));
    if (e) await this.remove(e);
  }
  async close() {
    this.closed = true;
    await Promise.all([...this.entries.values()].map((e) => this.remove(e)));
    while (this.busy.size) await wait(10);
    for (const path of this.copies) await this.releaseCopy(path);
    this.wal.close();
  }
  decide(key: Key, id: string, value: unknown) {
    const e = this.entries.get(keyOf(key)),
      p = e?.pending;
    if (!e || !p || e.closing || p.item.id !== id || Date.now() >= p.item.deadline) return false;
    if (
      p.item.kind === 'approval'
        ? typeof value !== 'boolean'
        : value !== null && !validQuestionAnswers(p.item.questions, value, this.secrets)
    )
      return false;
    clearTimeout(p.timer);
    e.pending = undefined;
    p.reply(value === null ? undefined : (value as WorkspaceAnswers | boolean));
    return true;
  }
  // Only the Codex RPC response proves acceptance. Claude's send callback
  // confirms a local write, not receipt; keep it in the durable inbox instead.
  offer(key: Key, id: string, text: string, accepted: () => void) {
    const e = this.entries.get(keyOf(key));
    if (e?.provider === 'codex' && !e.closing && interactionSafe(text, this.secrets, 32768))
      e.protocol?.steer?.(text, id, (ok) => {
        if (ok) accepted();
      });
  }
  steer(key: Key, text: string) {
    const e = this.entries.get(keyOf(key));
    if (!e?.protocol || e.closing || !interactionSafe(text, this.secrets)) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 6000);
      const done = (ok: boolean) => {
        clearTimeout(timer);
        resolve(ok);
      };
      if (!e.protocol?.steer?.(text, randomUUID(), done)) done(false);
    });
  }
  async run(t: Turn, emit: (event: Live) => void = () => {}): Promise<Reply> {
    const isolated = this.copies.has(t.workingDir);
    if (t.roleId === 'review' && t.mode !== 'read-only' && !isolated) throw Error('独审原树仅允许只读模式');
    if (t.roleId === 'thinking' && t.mode !== 'read-only' && !isolated) throw Error('调研原树仅允许只读模式');
    const warmOnly = warmOnlyLead(t);
    if (warmOnly && ((!isolated && t.mode !== 'read-only') || t.archiveRef || t.lastTurnId))
      throw Error('AGY 主控仅允许只读热会话');
    if (ephemeral(t) && (t.sessionId || t.archiveRef || t.lastTurnId)) throw Error('一次性会话禁止续接');
    const key = keyOf(t),
      run = t.runId ?? randomUUID();
    const outside = (a: string, b: string) =>
      isAbsolute(relative(a, b)) || relative(a, b) === '..' || relative(a, b).startsWith('..' + sep);
    if (
      realpathSync.native(t.workingDir) !== t.workingDir ||
      !outside(t.workingDir, this.root) ||
      !outside(this.root, t.workingDir)
    )
      throw Error('控制目录与工作区必须隔离');
    if (this.closed || this.busy.has(key)) throw Error('线程正在使用');
    this.busy.add(key);
    const write = (event: object) =>
      this.wal.prepare('INSERT INTO events(run,body) VALUES(?,?)').run(run, JSON.stringify(event));
    let e = this.entries.get(key);
    try {
      const branch = head(t.workingDir);
      if (
        e &&
        (e.closing ||
          !e.channel.alive ||
          e.provider !== t.provider ||
          e.model !== t.model ||
          !profile(t.provider, t.local).matrix.warmReuse ||
          permitted(t).length > 0 ||
          e.mode !== (t.mode ?? 'workspace-write') ||
          e.branch !== branch ||
          !t.sessionId ||
          e.last?.sessionId !== t.sessionId ||
          e.last?.lastTurnId !== t.lastTurnId ||
          e.last?.archiveRef !== t.archiveRef)
      ) {
        await this.remove(e);
        e = undefined;
      }
      if (warmOnly && !e && t.sessionId) throw Error('AGY 热会话已失效，禁止续接');
      const reused = !!e;
      write({ type: 'start', reused });
      if (!e) {
        while (!this.closed && this.entries.size >= (this.options.limit ?? 4)) {
          const idle = [...this.entries.entries()].filter(([id, x]) => !x.busy && !this.busy.has(id));
          const free =
            idle.find(([, x]) => x.key.slot !== 'lead' && x.mode === 'read-only') ??
            idle.find(([, x]) => x.key.slot !== 'lead') ??
            idle[0];
          if (!free) throw Error('进程池已满');
          await this.remove(free[1]);
        }
        if (this.closed || this.entries.size >= (this.options.limit ?? 4)) throw Error('进程池不可用');
        const session = prepare(
          this.root,
          t,
          this.turnSecrets(t),
          t.provider === 'pi' ? this.options.piTools?.() : undefined,
        );
        e = {
          session,
          nativeProfile: 'profile' in session.invocation ? String(session.invocation.profile) : undefined,
          channel: new Channel(),
          key: {
            slot: t.slot,
            provider: t.provider,
            configHash: t.configHash,
            taskGraphId: t.taskGraphId,
            roleId: t.roleId,
            workingDir: t.workingDir,
          },
          branch,
          provider: t.provider,
          model: t.model,
          mode: t.mode ?? 'workspace-write',
          busy: true,
        };
        this.entries.set(key, e);
        if (branch) {
          const current = e;
          current.watcher = watch(join(t.workingDir, '.git'), (_, name) => {
            if ((!name || name === 'HEAD') && branch !== head(t.workingDir)) void this.remove(current);
          });
          current.watcher.once('error', () => void this.remove(current));
        }
        await e.channel.open(
          this.root,
          t.workingDir,
          session.invocation,
          (h) => {
            this.wal.prepare('INSERT OR REPLACE INTO owners VALUES(?,?)').run(key, JSON.stringify(h));
            this.options.onStart?.(h);
          },
          (h, group) => {
            this.wal
              .prepare('UPDATE owners SET handle=? WHERE id=?')
              .run(JSON.stringify({ ...h, taskContextProcessGroup: group }), key);
          },
        );
      }
      clearTimeout(e.idle);
      e.busy = true;
      if (e.closing || !e.channel.alive) throw Error('已取消');
      const owner = JSON.parse(
        String(this.wal.prepare('SELECT handle FROM owners WHERE id=?').get(key)?.handle),
      );
      const deadline = turnDeadline(t.timeout);
      this.wal.prepare('UPDATE owners SET handle=? WHERE id=?').run(
        JSON.stringify({
          ...owner,
          turn: t.local || t.probe ? undefined : { ...t, mcpServers: undefined, runId: run },
          hasMcp: permitted(t).length > 0,
          state: e.session.state,
          nativeProfile: e.nativeProfile,
          resume: e.channel.resume,
          reused,
          init: e.init,
          branch,
          deadline,
        }),
        key,
      );
      e.channel.begin(run);
      const result = await this.execute(e, t, reused, (event) => {
        write(event);
        emit(event);
      }, deadline);
      if (e.closing) throw Error('已取消');
      e.last = result;
      if (
        ephemeral(t) ||
        (t.provider !== 'codex' && !warmOnly && !result.archiveRef) ||
        permitted(t).length ||
        !profile(t.provider, t.local).matrix.warmReuse ||
        branch !== head(t.workingDir)
      )
        await this.remove(e);
      else {
        e.busy = false;
        const idle = e;
        e.idle = setTimeout(() => void this.remove(idle), this.options.idleMs ?? 300000);
      }
      write({ type: 'done', result });
      return result;
    } catch (error) {
      if (e) await this.remove(e);
      write({ type: 'failed' });
      throw error;
    } finally {
      this.busy.delete(key);
    }
  }
  private turnSecrets(t: Turn) {
    return [
      ...this.secrets,
      ...Object.values(t.local?.env ?? {}),
      ...permitted(t).flatMap((c) => [...Object.values(c.env ?? {}), ...Object.values(c.headers ?? {})]),
    ];
  }
  private execute(e: Entry, t: Turn, reused: boolean, emit: (event: Live) => void, deadline: number) {
    const { channel, session } = e;
    const secrets = this.turnSecrets(t);
    const safe = (value: string) => redactAgentCallText(value, secrets);
    return new Promise<Reply>((resolve, reject) => {
      const native = e.nativeProfile;
      const summarize = codexSteps(secrets);
      const refusals = t.provider === 'antigravity' && e.mode === 'read-only'
        ? new Map<string | number, string>() : undefined;
      let promptSession: string | undefined;
      let item: Parameters<typeof summarize>[0] | undefined;
      let threadRequest: number | undefined;
      let problem = '';
      let bytes = 0,
        raw = '',
        visible = '',
        usage: ProviderTokenUsage | undefined,
        finished = false;
      const renew = this.wal.prepare(
        "UPDATE owners SET handle=json_set(handle,'$.deadline',?) WHERE id=? AND json_extract(handle,'$.ownerToken')=?",
      );
      const clock = turnClock(deadline, () => stop('执行超时'), t.timeout, (next) => {
        if (!renew.run(next, keyOf(t), channel.activeOwner()).changes) throw Error('通道所有权已失效');
      });
      const refresh = (replaying: boolean) => {
        if (finished) return;
        try {
          clock.activity(e.pending?.item.deadline, replaying);
        } catch (error) {
          stop(String(error));
        }
      };
      const activity = () => refresh(channel.replaying);
      const clear = () => {
        finished = true;
        clock.clear();
        refusals?.clear();
        clearTimeout(e.pending?.timer);
        channel.onLine = channel.onLoss = e.protocol = e.pending = e.stop = undefined;
      };
      const stop = (e.stop = (msg: string) => {
        if (finished) return;
        try {
          e.protocol?.abort();
        } catch {}
        clear();
        reject(Error(safe(msg)));
      });
      channel.onLoss = () => stop('Agent 连接已断开');
      const ask = (
        fields:
          | { kind: 'approval'; detail: string }
          | { kind: 'question'; questions: Extract<Interaction, { kind: 'question' }>['questions'] },
        respond: Pending['reply'],
      ) => {
        if (e.pending || finished || !interactionSafe(fields, secrets)) return false;
        const item = { ...fields, id: randomUUID(), deadline: Date.now() + 120000 };
        const reply: Pending['reply'] = (v) => {
          // A new decision can arrive synchronously while the request is being replayed.
          refresh(false);
          emit({ type: 'pending' });
          respond(v);
        };
        e.pending = {
          item,
          reply,
          timer: setTimeout(() => {
            e.pending = undefined;
            reply();
          }, 120000),
        };
        activity();
        emit({ type: 'pending', pending: item });
        return true;
      };
      // Keep a tail for markers split across chunks. Emit only sanitized diffs.
      const limit = 262_144;
      const tail = Math.max(256, ...secrets.map((s) => 2 * s.length));
      const publish = (final = false) => {
        // Redact across the display boundary, not a pre-truncated credential.
        const clean = safe(raw);
        const end = final ? limit : Math.min(limit, Math.max(0, clean.length - tail));
        const next = clean.slice(0, end).replace(/[\uD800-\uDBFF]$/, '');
        if (next === visible) return;
        const append = next.startsWith(visible);
        emit({ type: 'delta', text: append ? next.slice(visible.length) : next, replace: !append });
        visible = next;
      };
      const spec = profile(t.provider, t.local);
      const create = (o: NonNullable<Parameters<typeof createAgentProtocol>[1]>) =>
        spec.driver === 'pi-rpc'
          ? piRpc(o, !!t.sessionId)
          : spec.driver === 'acp'
            ? AcpTransport(spec, o, t.probe)
            : createAgentProtocol(spec.driver, o);
      const protocol = (e.protocol = create({
        activity,
        pulse: activity,
        model: t.model,
        reasoningEffort: t.reasoningEffort,
        prompt: t.prompt,
        resumePrompt: t.prompt,
        sessionId: t.provider === 'claude' || t.provider === 'pi' ? session.claudeId : t.sessionId,
        previousTurnId: t.lastTurnId,
        stdin:
          t.provider === 'claude'
            ? providerAdapter('claude').encodeStdinPrompt!(t.prompt, t.images ?? [])
            : undefined,
        imagePaths: t.images,
        mode: e.mode,
        cwd: t.workingDir,
        secrets: secrets,
        send(value) {
          // Replay only the negotiated connection greeting. Native resume,
          // policy and last-turn checks still run on every request.
          const method = (value as { method?: string }).method;
          if (reused && method === 'initialize') {
            queueMicrotask(() => {
              if (!finished) protocol.push(e.init! + '\n');
            });
            return;
          }
          if (reused && method === 'initialized') return;
          if (native) {
            const packet = value as { method?: string; params?: Record<string, unknown>; id?: number };
            if (method === 'thread/start' || method === 'thread/resume') threadRequest = packet.id;
            channel.write(selectProfile(packet, native));
            return;
          }
          if (refusals) {
            const packet = value as { id: string | number; params?: { sessionId?: string };
              result?: { outcome?: { outcome?: string } } };
            if (method === 'session/prompt') promptSession = packet.params?.sessionId;
            if (!method && refusals.has(packet.id)) {
              const optionId = refusals.get(packet.id);
              refusals.delete(packet.id);
              if (packet.result?.outcome?.outcome === 'cancelled')
                return channel.write({ ...value, result: { outcome: { outcome: 'selected', optionId } } });
            }
          }
          if (t.provider === 'antigravity' && (method === 'session/new' || method === 'session/load')) {
            const request = value as { params: object };
            channel.write({ ...value, params: { ...request.params, mcpServers: nativeServers(t) } });
          } else channel.write(value);
        },
        requestApproval(call, respond) {
          if (e.mode === 'read-only') return false;
          if (channel.replay > 0) {
            channel.replay--;
            return true;
          }
          activity();
          if (t.approve?.(call) === true) {
            queueMicrotask(() => respond(true));
            return true;
          }
          const detail = JSON.stringify(call, null, 2);
          return (
            !!call.rawInput &&
            !!call.title &&
            detail.length <= 4096 &&
            ask({ kind: 'approval', detail }, (v) => respond(v === true))
          );
        },
        requestQuestion: (questions, respond) =>
          ask({ kind: 'question', questions }, (v) => respond(typeof v === 'object' ? v : undefined)),
        cancelInteraction: () => {
          clearTimeout(e.pending?.timer);
          e.pending = undefined;
          activity();
          emit({ type: 'pending' });
        },
        usage: (v) => {
          usage = v;
        },
        reply: (text, replace) => {
          if (text) activity();
          raw = (replace ? text : raw + text).slice(0, limit + tail);
          if (t.local && Object.values(t.local.env).some((value) => raw.includes(value)))
            return stop('ACP 输出含私有变量');
          publish();
        },
        commentary: (text, replace, final) => {
          if (!text) return;
          activity();
          emit({ type: 'progress', text: safe(text).slice(0, 400), replace, final });
        },
        tool: (name, status) => {
          if (!name) return;
          activity();
          const step = item && item.type === name && (name === 'commandExecution' || name === 'fileChange')
            ? summarize(item, status === 'running')
            : undefined;
          const label = step?.label ?? safe(name).slice(0, 224);
          emit({ type: 'tool', text: safe(label + ' ' + (status ?? '')).slice(0, 240), stepId: step?.stepId });
        },
        failed: () => queueMicrotask(() => stop(problem || protocol.finish().protocolError || '协议错误')),
        complete: () =>
          queueMicrotask(async () => {
            if (finished || !e.protocol) return;
            try {
              const r = protocol.finish();
              if (!r.sessionId || r.protocolError || r.pendingUserMessages || e.pending)
                return stop('会话未完整结束');
              // Seal the turn before the first asynchronous snapshot retry.
              channel.onLine = e.protocol = undefined;
              raw = r.stdout;
              publish(true);
              const archiveRef = ephemeral(t) || warmOnlyLead(t)
                ? undefined : await session.archive(r.sessionId, () => finished);
              if (finished) return;
              clear();
              resolve({
                pid: channel.pid,
                reused,
                text: visible,
                usage,
                sessionId: r.sessionId,
                lastTurnId: r.turnId,
                archiveRef,
              });
            } catch (error) {
              stop(String(error));
            }
          }),
      }));
      channel.onLine = (line) => {
        if ((bytes += Buffer.byteLength(line)) > 8 * 1024 * 1024) return stop('输出过大');
        if (t.local && Object.values(t.local.env).some((value) => line.includes(value)))
          return stop('ACP 输出含私有变量');
        if (!e.init && t.provider !== 'claude') {
          try {
            if (JSON.parse(line)?.id === 1) e.init = line;
          } catch {
            stop('Agent 握手事件格式错误');
            return;
          }
        }
        try {
          const packet = JSON.parse(line);
          // Normalize the parser's copy only. Claude still runs in plan mode;
          // both its OS sandbox and the host's read-only tool denial stay in force.
          if (t.provider === 'claude' && e.mode === 'read-only' &&
              packet.type === 'control_response' && packet.response?.request_id === 'specpilot-initialize' &&
              packet.response.subtype === 'success' && packet.response.response?.current_permission_mode === 'plan') {
            packet.response.response.current_permission_mode = 'default';
            line = JSON.stringify(packet);
          }
          if (refusals && packet.jsonrpc === '2.0' && packet.method === 'session/request_permission' &&
              promptSession && packet.params?.sessionId === promptSession &&
              (Number.isSafeInteger(packet.id) || (typeof packet.id === 'string' && packet.id.length <= 128))) {
            refusals.delete(packet.id);
            const option = rejectOnce(packet.params.options, secrets);
            if (option && refusals.size < 32) refusals.set(packet.id, option);
          }
          // Capture only for the synchronous, protocol-validated tool callback below.
          if (t.provider === 'codex' && ['item/started', 'item/completed'].includes(packet.method))
            item = packet.params?.item;
          if (
            native &&
            threadRequest !== undefined &&
            packet.id === threadRequest &&
            !packet.error &&
            !confirmed(packet.result, native, t.workingDir)
          )
            return stop('Codex 未确认本轮工作区边界');
          const error = packet.error ?? packet.params?.turn?.error ?? packet.params?.error;
          if (error) {
            const msg = JSON.stringify(error);
            if (/429|rate.?limit|quota exceeded/i.test(msg)) problem = '429';
            if (/401|auth.*expired|unauthorized|not authenticated/i.test(msg)) problem = 'Auth Expired';
          }
        } catch {
          if (t.provider === 'antigravity') return stop('ACP 非 JSON 数据帧');
        }
        protocol.push(line + '\n');
        item = undefined;
      };
      protocol.start();
    });
  }
}
