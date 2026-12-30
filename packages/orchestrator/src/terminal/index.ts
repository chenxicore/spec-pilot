import { signalTree, drainWindowsTree } from '../../../../src/server/process/process-tree.mjs';
import { cliKey } from '../discovery';
import { EventEmitter } from 'node:events';
import { createServer, type Socket } from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { chmodSync, existsSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import {
  interactionSafe,
  redactAgentCallText,
  runDurableProcess,
  readDurableRecord,
  localContextPathPolicy,
  type DurableOptions,
} from '@specpilot/core-runtime';
import { safe } from '../files';

type Handle = Parameters<DurableOptions['onStart']>[0];
const resize = z
  .object({ rows: z.number().int().min(2).max(200), cols: z.number().int().min(10).max(500) })
  .strict();
const signalMsg = z.object({ signal: z.literal('interrupt') }).strict();
const rawData = z.object({ data: z.string().min(1).max(4096) }).strict();
const input = z
  .object({
    input: z
      .string()
      .min(1)
      .max(2048)
      .regex(/^[^\x00-\x1f\x7f]+$/),
  })
  .strict();

const limit = 256 * 1024;
const plainLimit = 65536;
const ansiPattern = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[()][A-Za-z0-9]|[=>])/g;
const suspectTail =
  /(?:sk-[A-Za-z0-9_-]{0,40}|gh[pousr]_[A-Za-z0-9]{0,40}|AKIA[0-9A-Z]{0,20}|AIza[0-9A-Za-z_-]{0,40}|xox[baprs]-[A-Za-z0-9-]{0,40}|Bearer\s+[A-Za-z0-9._-]{0,40}|-----BEGIN[A-Z ]{0,25})$/;

function stripAnsi(value: string) {
  return value.replace(ansiPattern, '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}

function ensureSpawnHelperExecutable() {
  if (process.platform !== 'darwin') return;
  try {
    const req = createRequire(import.meta.url);
    const pkgDir = dirname(req.resolve('node-pty/package.json'));
    for (const rel of [`prebuilds/darwin-${process.arch}/spawn-helper`, 'build/Release/spawn-helper']) {
      const target = join(pkgDir, rel);
      if (existsSync(target)) {
        const mode = statSync(target).mode & 0o777;
        if ((mode & 0o111) === 0) chmodSync(target, 0o755);
      }
    }
  } catch {
    /* Fall back to runtime error if node-pty helper is missing. */
  }
}

export async function drainPosixGroup(pgid: number) {
  if (pgid <= 1) return;
  if (process.platform === 'win32') return drainWindowsTree(pgid);
  const alive = () => {
    try {
      signalTree(pgid, 0);
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ESRCH') return false;
      throw e;
    }
  };
  if (!alive()) return;
  try {
    signalTree(pgid, 'SIGTERM');
  } catch {}
  for (let i = 0; i < 15 && alive(); i++) await new Promise((r) => setTimeout(r, 40));
  if (alive()) {
    try {
      signalTree(pgid, 'SIGKILL');
    } catch {}
    for (let i = 0; i < 25 && alive(); i++) await new Promise((r) => setTimeout(r, 40));
  }
  if (alive()) throw Error('终端进程组尚未退出');
}

type Launch = ReturnType<typeof import('../agents').hostedAgent>;
export class Terminal {
  readonly id = randomUUID();
  readonly events = new EventEmitter();
  private abort = new AbortController();
  private socket?: Socket;
  private handle?: Handle;
  private done?: Promise<unknown>;
  private chunks: Array<{ seq: number; data: string }> = [];
  private chunkBytes = 0;
  private text = '';
  private pending = '';
  private flushTimer?: NodeJS.Timeout;
  private sequence = 0;
  private ended = false;
  get exited() {
    return this.ended;
  }
  group = 0;
  pid = 0;
  constructor(
    readonly workspace: string,
    readonly cwd: string,
    private root: string,
    private token: string,
    private launch?: Launch,
    private privateValues: string[] = [],
    private remoteSecrets?: () => string[],
  ) {}

  private secrets() {
    return [
      this.token,
      cliKey(this.token),
      ...this.privateValues,
      ...(this.remoteSecrets?.() ?? []),
      ...(this.launch?.sha256 ? (Object.values(this.launch.env) as string[]) : []),
    ];
  }

  private sanitizeChunk(raw: string): string {
    const secrets = this.secrets();
    let result = redactAgentCallText(raw, secrets);
    if (this.launch?.sha256) {
      const text = stripAnsi(result);
      if ((Object.values(this.launch.env) as string[]).some((value) => text.includes(value)))
        return '[redacted]';
    }
    const plain = stripAnsi(result);
    if (plain.length > 16384 || !interactionSafe(plain, secrets) || !safe(Buffer.from(plain), this.token)) {
      // Redact line-by-line so an adjacent safe prompt/line is not lost unnecessarily.
      result = result
        .split(/(\r?\n)/)
        .map((part, idx) => {
          if (idx % 2 === 1) return part;
          const p = stripAnsi(part);
          if (!p) return part;
          const ok = p.length <= 8192 && interactionSafe(p, secrets) && safe(Buffer.from(p), this.token);
          return ok ? part : '[已隐藏]';
        })
        .join('');
    }
    return result;
  }

  private emitData(raw: string) {
    if (!raw) return;
    const clean = this.sanitizeChunk(raw);
    this.sequence++;
    this.chunks.push({ seq: this.sequence, data: clean });
    this.chunkBytes += clean.length;
    while (this.chunkBytes > limit && this.chunks.length > 1) {
      this.chunkBytes -= this.chunks.shift()!.data.length;
    }
    const plain = stripAnsi(clean).replace(/\r\n/g, '\n').replace(/\r/g, '');
    if (plain) this.text = (this.text + plain).slice(-plainLimit);
    this.events.emit('chunk', { seq: this.sequence, data: clean });
  }

  private output(chunk: string, force = false) {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
    const combined = this.pending + chunk;
    this.pending = '';
    if (!combined) return;
    // Private CLI values may arrive in separate PTY frames, even across long pauses.
    if (!force && this.launch?.sha256) {
      const plain = stripAnsi(combined);
      let keep = 0;
      for (const value of Object.values(this.launch.env) as string[]) {
        for (let n = Math.min(plain.length, value.length - 1); n > keep; n--) {
          if (plain.endsWith(value.slice(0, n))) {
            keep = n;
            break;
          }
        }
      }
      if (keep) {
        if (combined.length > 16384) this.emitData('[redacted]');
        else this.pending = combined;
        return;
      }
    }
    if (force || combined.length > 512) {
      this.emitData(combined);
      return;
    }
    // Hold only an incomplete potential secret prefix briefly so split-write secrets
    // (e.g. `printf 'sk-'; printf '%032d\n' 7`) are redacted as a single unit.
    const plain = stripAnsi(combined);
    const match = suspectTail.exec(plain);
    const tokenPrefix = this.secrets().some(
      (s) =>
        s.length >= 8 && plain.length >= 4 && s.startsWith(plain.slice(-Math.min(plain.length, s.length))),
    );
    if (match || tokenPrefix) {
      this.pending = combined;
      this.flushTimer = setTimeout(() => {
        this.flushTimer = undefined;
        if (this.pending) this.output('', true);
      }, 45);
      return;
    }
    this.emitData(combined);
  }

  async start() {
    if (realpathSync.native(this.cwd) !== this.cwd) throw Error('终端目录已变更');
    ensureSpawnHelperExecutable();
    const nonce = randomBytes(32).toString('hex');
    const useUnixSocket = process.platform === 'linux';
    const sockDir = useUnixSocket ? realpathSync.native(mkdtempSync(join(tmpdir(), 'sp-pty-'))) : undefined;
    const sockPath = sockDir ? join(sockDir, 's') : undefined;
    const server = createServer();
    try {
      let port = 0;
      if (sockPath) {
        await new Promise<void>((ok, fail) => {
          server.on('error', fail);
          server.listen(sockPath, ok);
        });
        chmodSync(sockPath, 0o600);
      } else {
        await new Promise<void>((ok, fail) => {
          server.on('error', fail);
          server.listen(0, '127.0.0.1', ok);
        });
        const addr = server.address();
        if (!addr || typeof addr === 'string' || addr.port === 4317) throw Error('端口异常');
        port = addr.port;
      }
      if (this.abort.signal.aborted) throw Error('终端已关闭');
      const args = [fileURLToPath(new URL('./pty-host.mjs', import.meta.url))];
      await new Promise<void>((ok, fail) => {
        const timer = setTimeout(() => fail(Error('终端启动超时')), 8000);
        server.on('connection', (s) => {
          s.setEncoding('utf8').setTimeout(3500, () => s.destroy());
          s.on('error', () => s.destroy());
          let buffer = '';
          s.on('data', (part) => {
            if (this.pid && s === this.socket) {
              this.output(String(part));
              return;
            }
            buffer += part;
            if (!this.socket) {
              if (!buffer.includes('\n')) {
                if (buffer.length > 64) s.destroy();
                return;
              }
              if (!buffer.startsWith(nonce + '\n')) return s.destroy();
              this.socket = s;
              // Only the authenticated relay receives the private environment. Never put it in argv.
              const launch = this.launch;
              s.write(
                JSON.stringify(
                  launch
                    ? {
                        file: launch.file,
                        args: launch.args,
                        env: launch.env,
                        sha256: launch.sha256,
                      }
                    : null,
                ) + '\n',
              );
              buffer = buffer.slice(65);
            }
            if (this.socket !== s) return s.destroy();
            if (!buffer.includes('\n')) return;
            const firstLine = buffer.split('\n')[0];
            const pid = Number(firstLine);
            const group = this.handle && readDurableRecord(this.handle)?.taskContextProcessGroup;
            if (!group || group <= 1) return s.destroy();
            if (!Number.isSafeInteger(pid) || pid <= 1) {
              clearTimeout(timer);
              s.destroy();
              fail(Error(buffer.slice(buffer.indexOf('\n') + 1).trim() || '终端启动失败'));
              return;
            }
            this.group = group || 0;
            this.pid = pid;
            s.setTimeout(0);
            this.output(buffer.slice(buffer.indexOf('\n') + 1));
            clearTimeout(timer);
            ok();
          });
        });
        this.done = runDurableProcess(
          {
            command: process.execPath,
            args,
            prepareTaskContext: () => ({ args }),
            cwd: this.cwd,
            signal: this.abort.signal,
            timeout: 3600000,
            workspaceSandbox: true,
            workspaceNetwork: 'local',
            workspaceSocket: sockPath,
            env: {
              PATH: this.launch?.path ?? process.env.PATH,
              HOME: process.env.HOME ?? process.env.USERPROFILE,
              LANG: process.env.LANG || 'en_US.UTF-8',
              COMSPEC: process.env.COMSPEC,
              ...(process.platform === 'win32' ? {
                ProgramFiles: process.env.ProgramFiles, USERPROFILE: process.env.USERPROFILE,
                LOCALAPPDATA: process.env.LOCALAPPDATA, APPDATA: process.env.APPDATA,
                WINDIR: process.env.WINDIR, SystemDrive: process.env.SystemDrive,
                TEMP: process.env.TEMP, TMP: process.env.TMP,
                PATHEXT: process.env.PATHEXT, PSModulePath: process.env.PSModulePath,
              } : {}),
              SystemRoot: process.env.SystemRoot,
              ELECTRON_RUN_AS_NODE: '1',
              ...(sockPath ? { SP_SOCK: sockPath } : { SP_PORT: String(port) }),
              SP_NONCE: nonce,
            },
          },
          {
            root: join(this.root, 'terminals'),
            onStart: (h) => {
              this.handle = h;
            },
            onProgress() {},
            isCurrent: () => true,
            redactions: [...this.secrets(), nonce],
          },
        ).finally(async () => {
          await drainPosixGroup(this.pid);
          await drainPosixGroup(this.group);
          if (this.pending) this.output('', true);
          this.ended = true;
          this.events.emit('end');
        });
        this.done.then(
          () => {
            clearTimeout(timer);
            fail(Error('终端进程已退出'));
          },
          (e) => {
            clearTimeout(timer);
            fail(e);
          },
        );
      });
      return { id: this.id, pid: this.pid, group: this.group, cwd: this.cwd };
    } catch (error) {
      await this.close();
      throw error;
    } finally {
      server.close();
      if (sockDir) rmSync(sockDir, { recursive: true, force: true });
    }
  }

  send(body: unknown) {
    const msg = z.union([resize, rawData, input, signalMsg]).parse(body);
    // Late layout notifications have no effect after the PTY exits. Never accept late input.
    if ('rows' in msg && (this.ended || !this.socket?.writable)) return;
    if ('input' in msg) {
      if (!interactionSafe(msg.input, this.secrets()) || Buffer.byteLength(msg.input) > 8192)
        throw Error('输入含敏感内容或过长');
    } else if ('data' in msg) {
      const printable = stripAnsi(msg.data);
      if (
        Buffer.byteLength(msg.data) > 8192 ||
        (printable && !interactionSafe(printable, this.secrets())) ||
        this.secrets().some((s) => s && msg.data.includes(s))
      )
        throw Error('输入含敏感内容或过长');
    }
    if (
      this.ended ||
      !this.socket?.writable ||
      this.socket.writableLength > limit ||
      realpathSync.native(this.cwd) !== this.cwd
    )
      throw Error('终端不可用');
    this.socket.write(JSON.stringify(msg) + '\n');
  }

  read(after = 0) {
    return { seq: this.sequence, text: after === this.sequence ? undefined : this.text, ended: this.ended };
  }

  since(after = 0) {
    return this.chunks.filter((c) => c.seq > after);
  }

  async close() {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
    this.socket?.destroy();
    this.abort.abort();
    await this.done;
    if (process.platform === 'win32') return; // already fenced by this.done
    if (this.pid > 1) await drainPosixGroup(this.pid);
    if (this.group > 1) await drainPosixGroup(this.group);
  }
}

export class Terminals {
  private sessions = new Map<string, Terminal>();
  constructor(
    private root: string,
    private token: string,
    private remoteSecrets?: () => string[],
  ) {}
  busy(dir: string) {
    return [...this.sessions.values()].some(
      (t) =>
        !t.exited &&
        (localContextPathPolicy.inside(dir, t.workspace) || localContextPathPolicy.inside(t.workspace, dir)),
    );
  }
  async open(workspace: string, cwd: string, launch?: Launch, secrets?: string[]) {
    for (const [id, t] of this.sessions) if (t.exited) this.sessions.delete(id);
    if (this.busy(workspace) || this.sessions.size >= 4) throw Error('终端忙');
    const t = new Terminal(workspace, cwd, this.root, this.token, launch, secrets, this.remoteSecrets);
    this.sessions.set(t.id, t);
    try {
      return await t.start();
    } catch (e) {
      this.sessions.delete(t.id);
      throw e;
    }
  }
  get(id: string) {
    const t = this.sessions.get(id);
    if (!t) throw Error('终端不存在');
    return t;
  }
  async close(id: string) {
    const t = this.sessions.get(id);
    if (!t) return;
    await t.close();
    this.sessions.delete(id);
  }
  async shutdown() {
    await Promise.all([...this.sessions.keys()].map((id) => this.close(id)));
  }
}
