import { randomUUID } from 'node:crypto';
import { connect, createServer, type Server } from 'node:net';
import { join, basename } from 'node:path';
import { mkdirSync, existsSync, realpathSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import {
  managedProcess,
  claimDurableProcess,
  readDurableRecord,
  cancelDurableProcess,
  isolatedProviderEnvironment,
  type DurableOptions,
} from '@specpilot/core-runtime';
import { setTimeout as wait } from 'node:timers/promises';
import { protect } from '../db';
import { file } from '../files';
import { git, ref, repo, checkpoint, apply, names, patch } from './git';
export type Tree = {
  id: string;
  graphId: string;
  path: string;
  branch: string;
  baseRef: string;
  deliveryHead?: string;
  target: string;
  port: number;
  status: string;
  handle: string | null;
  conflicts: string | null;
  resolvedBase: string | null;
};
export type Command = { command: string; args: string[] };
type Handle = Parameters<DurableOptions['onStart']>[0];
export function strategy(
  cwd: string,
  opts: { readOnly?: boolean; service?: boolean; concurrent?: boolean; feature?: boolean; risky?: boolean },
) {
  return !opts.readOnly && !opts.service && (opts.concurrent || opts.feature || opts.risky) && repo(cwd)
    ? 'isolated'
    : 'direct';
}
const branchName = (id: string) => 'specpilot/' + id;
export class WorktreeManager {
  private leases = new Map<string, Server>();
  private processes = new Map<string, { controller: AbortController; done: Promise<unknown> }>();
  private base: string;
  // Preserve existing on-disk checkouts from Phase 2 without renaming a user's live branch.
  private legacy = new Set<string>();
  constructor(
    private db: DatabaseSync,
    private root: string,
    private token: string,
  ) {
    this.base = join(root, 'trees');
    protect(this.base);
    mkdirSync(this.base, { recursive: true, mode: 0o700 });
    if (realpathSync.native(this.base) !== this.base) throw Error('隔离目录异常');
  }
  list(graphId?: string) {
    return this.db
      .prepare('SELECT * FROM worktrees' + (graphId ? ' WHERE graphId=?' : ''))
      .all(...(graphId ? [graphId] : [])) as unknown as Tree[];
  }
  get(id: string) {
    const t = this.list().find((t) => t.id === id);
    if (
      !t ||
      t.path !== join(this.base, id) ||
      (t.branch !== branchName(id) && !(this.legacy.has(id) && t.branch === 'codex/' + id)) ||
      !/^[-a-f0-9]{36}$/.test(id)
    )
      throw Error('隔离任务已失效');
    return t;
  }
  private async lease(id: string) {
    const s = createServer();
    await new Promise<void>((ok, fail) => {
      s.once('error', fail);
      s.listen(0, '127.0.0.1', ok);
    });
    const addr = s.address();
    if (!addr || typeof addr === 'string' || addr.port === 4317) {
      s.close();
      throw Error('端口分配失败');
    }
    this.leases.set(id, s);
    this.db.prepare('UPDATE worktrees SET port=? WHERE id=?').run(addr.port, id);
  }
  async create(
    graphId: string,
    target: string,
    options: { bootstrap?: Command | boolean; link?: string[] } = {},
  ) {
    protect(target);
    if (!repo(target)) throw Error('需要有基线的 Git 仓库根目录');
    const id = randomUUID(),
      path = join(this.base, id),
      branch = branchName(id),
      base = ref(target);
    this.db
      .prepare(
        "INSERT INTO worktrees(id,graphId,path,branch,baseRef,target,status) VALUES(?,?,?,?,?,?,'creating')",
      )
      .run(id, graphId, path, branch, base, target);
    try {
      git(target, ['worktree', 'add', '-b', branch, path, base]);
      await this.lease(id);
      for (const name of options.link ?? []) {
        if (!['tsconfig.dev.json', 'development.json'].includes(name) || basename(name) !== name)
          throw Error('配置未列入白名单');
        file(target, name, this.token);
        // A writable hard link would give the CLI a write path into the main tree.
        const { copyFileSync, constants } = await import('node:fs');
        copyFileSync(join(target, name), join(path, name), constants.COPYFILE_EXCL);
      }
      const { bootstrap = false } = options;
      if (bootstrap === true && existsSync(join(path, 'pnpm-lock.yaml'))) {
        await this.command(this.get(id), {
          command: 'corepack',
          args: ['pnpm', 'install', '--offline', '--frozen-lockfile', '--ignore-scripts'],
        }, false);
      } else if (typeof bootstrap === 'object') {
        await this.command(this.get(id), bootstrap, false);
      }
      this.db.prepare("UPDATE worktrees SET status='active' WHERE id=?").run(id);
      return this.get(id);
    } catch (error) {
      await this.discard(id);
      throw error;
    }
  }
  private async command(t: Tree, cmd: Command, preview: boolean) {
    if (this.processes.has(t.id)) throw Error('已有预览');
    if (preview) {
      this.leases.get(t.id)?.close();
      this.leases.delete(t.id);
    }
    const controller = new AbortController();
    const done = managedProcess(
      {
        ...cmd,
        prepareTaskContext: () => ({ args: cmd.args }),
        cwd: t.path,
        signal: controller.signal,
        timeout: preview ? 86400000 : 90000,
        workspaceSandbox: true,
        // On Linux without root/netns bridging, --unshare-net prevents the host
        // from connecting to the supervised preview's 127.0.0.1:PORT. Keep bwrap
        // filesystem and Git metadata isolation; offline bootstrap stays --unshare-net.
        workspaceNetwork: preview && process.platform === 'linux' ? 'provider' : 'local',
        env: isolatedProviderEnvironment(process.env, {
          PORT: String(t.port),
          HOST: '127.0.0.1',
          ELECTRON_RUN_AS_NODE: '1',
          COREPACK_ENABLE_NETWORK: '0',
        }),
      },
      {
        root: join(this.root, 'processes'),
        onStart: (h) =>
          this.db.prepare('UPDATE worktrees SET handle=? WHERE id=?').run(JSON.stringify(h), t.id),
        onProgress() {},
        isCurrent: () => true,
        onEvent() {},
        redactions: [this.token],
      },
    )
      .then((result) => {
        this.db.prepare('UPDATE worktrees SET handle=NULL WHERE id=?').run(t.id);
        if (!controller.signal.aborted && (result.code !== 0 || result.reason !== 'exit'))
          throw Error(preview ? '预览启动失败' : '离线初始化失败');
      })
      .finally(() => this.processes.delete(t.id));
    this.processes.set(t.id, { controller, done });
    if (!preview) return done;
    void done.catch(() =>
      this.db.prepare("UPDATE worktrees SET status='preview_failed' WHERE id=?").run(t.id),
    );
  }
  supervised(id: string) {
    const t = this.get(id);
    return (
      this.processes.has(id) && !!t.handle && readDurableRecord(JSON.parse(t.handle))?.status === 'running'
    );
  }
  async preview(id: string, cmd: Command) {
    if (!this.leases.has(id) && !this.processes.has(id)) await this.lease(id);
    const t = this.get(id);
    await this.command(t, cmd, true);
    return 'http://127.0.0.1:' + t.port;
  }
  // A lease is not a listening app. Publish the candidate URL only once the
  // supervised server accepts connections on its assigned loopback port.
  async candidatePreview(id: string, cmd: Command) {
    const url = await this.preview(id, cmd);
    const { port } = this.get(id);
    for (let i = 0; i < 100 && this.processes.has(id); i++) {
      if (
        this.supervised(id) &&
        (await new Promise<boolean>((resolve) => {
          const socket = connect(port, '127.0.0.1');
          const finish = (ok: boolean) => {
            socket.destroy();
            resolve(ok);
          };
          socket
            .once('connect', () => finish(true))
            .once('error', () => finish(false))
            .setTimeout(250, () => finish(false));
        }))
      )
        return url;
      await wait(100);
    }
    await this.stop(id);
    throw Error('预览启动失败');
  }
  async stop(id: string) {
    const process = this.processes.get(id);
    if (process) {
      process.controller.abort();
      await process.done;
    }
    this.leases.get(id)?.close();
    this.leases.delete(id);
    const t = this.get(id);
    if (t.handle) {
      const h = claimDurableProcess(JSON.parse(t.handle) as Handle);
      if (!h) throw Error('预览进程归属未确认');
      if (readDurableRecord(h)?.status === 'running') cancelDurableProcess(h);
      const deadline = Date.now() + 10000;
      while (readDurableRecord(h)?.status !== 'exited') {
        if (Date.now() > deadline) throw Error('预览进程组尚未退出');
        await wait(100);
      }
      this.db.prepare('UPDATE worktrees SET handle=NULL WHERE id=?').run(id);
    }
  }
  async recover() {
    for (const t of this.list()) {
      if (t.branch === 'codex/' + t.id && t.path === join(this.base, t.id) && /^[a-f0-9-]{36}$/.test(t.id)) {
        if (
          existsSync(t.path) &&
          (realpathSync.native(t.path) !== t.path ||
            git(t.path, ['branch', '--show-current']).toString().trim() !== t.branch)
        )
          throw Error('原隔离分支身份发生变化');
        this.legacy.add(t.id);
      }
      await this.stop(t.id);
      if (['creating', 'removing'].includes(t.status) || !existsSync(t.path)) await this.discard(t.id);
      else await this.lease(t.id);
    }
  }
  async close() {
    await Promise.all(this.list().map((t) => this.stop(t.id)));
  }
  async discard(id: string, emptyOnly = false) {
    const t = this.get(id);
    // Empty-only callers already stopped all previews under the workspace lock.
    // Do not yield between the batch check and Git's own non-forced removal.
    if (!emptyOnly) {
      await this.stop(id);
      this.db.prepare("UPDATE worktrees SET status='removing' WHERE id=?").run(id);
    }
    if (existsSync(t.path)) {
      if (
        realpathSync.native(t.path) !== t.path ||
        git(t.path, ['branch', '--show-current']).toString().trim() !== t.branch
      )
        throw Error('隔离工作区身份已改变');
      git(t.target, ['worktree', 'remove', ...(emptyOnly ? [] : ['--force']), t.path]);
    }
    // Delete only our ref and only while it still points to the original baseline.
    // A user-confirmed commit must survive disposal of the temporary checkout.
    if (!t.deliveryHead) git(t.target, ['update-ref', '-d', 'refs/heads/' + t.branch, t.baseRef]);
    this.db.prepare('DELETE FROM worktrees WHERE id=?').run(id);
    this.legacy.delete(id);
  }
  fingerprint(id: string) {
    const t = this.get(id);
    if (
      realpathSync.native(t.path) !== t.path ||
      git(t.path, ['branch', '--show-current']).toString().trim() !== t.branch ||
      ref(t.path) !== (t.deliveryHead ?? t.baseRef)
    )
      throw Error('隔离分支身份发生变化');
    return checkpoint(t.path, t.baseRef, this.token);
  }
  inspect(id: string) {
    const t = this.get(id),
      tree = this.fingerprint(id);
    const paths = names(t.path, t.baseRef, tree);
    if (realpathSync.native(t.target) !== t.target || ref(t.target) !== t.baseRef)
      throw Error('主目录 HEAD 已变化，需重新核对基线');
    const from = t.resolvedBase || t.baseRef;
    const conflicts = paths.filter((p) => {
      try {
        apply(t.target, patch(t.path, from, tree, [p]), true);
        return false;
      } catch {
        return true;
      }
    });
    if (conflicts.length)
      this.db
        .prepare("UPDATE worktrees SET status='conflict',conflicts=? WHERE id=?")
        .run(JSON.stringify(conflicts), id);
    return { tree, paths, conflicts, from };
  }
  prepareResolution(id: string) {
    const t = this.get(id);
    if (!t.conflicts) throw Error('没有已确认冲突');
    const paths: string[] = JSON.parse(t.conflicts);
    const base = checkpoint(t.target, t.baseRef, this.token, paths);
    this.db
      .prepare("UPDATE worktrees SET resolvedBase=?,status='active',conflicts=NULL WHERE id=?")
      .run(base, id);
    return paths;
  }
  async merge(id: string, approvedTree: string) {
    const t = this.get(id);
    await this.stop(id);
    const result = this.inspect(id);
    if (result.tree !== approvedTree) throw Error('待合并内容已改变，请重新验证');
    if (result.conflicts.length) return result;
    const bytes = patch(t.path, result.from, result.tree, result.paths);
    apply(t.target, bytes, true);
    apply(t.target, bytes);
    await this.discard(id);
    return result;
  }
}
