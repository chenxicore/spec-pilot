import { signalTree } from '../../../src/server/process/process-tree.mjs';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, connect, type Socket } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { isolatedProviderEnvironment } from '../../../src/server/process/execution-environment';
import {
  runDurableProcess,
  cancelDurableProcess,
  ownsDurableProcess,
  renewRelayLease,
  readDurableRecord,
  type DurableOptions,
} from '../../../src/server/process/durable-process';

export type Handle = Parameters<DurableOptions['onStart']>[0];
export type Invocation = { command: string; args: string[]; env: NodeJS.ProcessEnv; cleanup(): void };
const relayLeaseMs = 24 * 3600_000;
export class Channel {
  private server = createServer();
  private temp = mkdtempSync(join(tmpdir(), 'sp-'));
  private controller = new AbortController();
  private socket?: Socket;
  private handle?: Handle;
  private group?: number;
  private exited?: ReturnType<typeof runDurableProcess>;
  resume?: { path: string; auth: string };
  replay = 0;
  private replayLines = 0;
  get replaying() { return this.replayLines > 0; }
  get ownerToken() { return this.handle?.ownerToken; }
  private renewAt = 0;
  activeOwner() {
    const h = this.handle!;
    if (Date.now() >= this.renewAt) {
      renewRelayLease(h);
      this.renewAt = Date.now() + relayLeaseMs / 2;
    }
    return h.ownerToken!;
  }
  pid = 0;
  begin(run: string) {
    this.socket!.write(JSON.stringify({ begin: run }) + '\n');
  }
  async adopt(h: Handle, resume: { path: string; auth: string }, run: string) {
    if (!ownsDurableProcess(h)) throw Error('所有权已失效');
    this.handle = h;
    this.group = readDurableRecord(h)?.taskContextProcessGroup;
    this.resume = resume;
    const socket = (this.socket = connect(resume.path + 'r'));
    await new Promise<void>((ok, fail) => {
      socket.setEncoding('utf8').setTimeout(3000, () => socket.destroy());
      socket.on('error', fail);
      socket.on('close', () => {
        this.alive = false;
        fail(Error('重连失败'));
        this.onLoss?.();
      });
      socket.write(resume.auth + ' ' + run + '\n');
      let buffer = '';
      socket.on('data', (chunk) => {
        buffer += chunk;
        if (buffer.length > 9 * 1024 * 1024) return socket.destroy();
        let end;
        while ((end = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 1);
          try {
            if (!this.pid) {
              const { pid, sent, lines = 0 } = JSON.parse(line);
              if (!Number.isSafeInteger(lines) || lines < 0) return socket.destroy();
              this.replayLines = lines;
              if (!Number.isSafeInteger(pid) || pid < 2 || !Number.isSafeInteger(sent) || sent < 0)
                return socket.destroy();
              this.pid = pid;
              this.replay = sent;
              socket.setTimeout(0);
              socket.pause();
              ok();
              setImmediate(() => {
                socket.emit('data', '');
                socket.resume();
              });
              return;
            }
            if (line.trim()) this.onLine?.(line);
            if (this.replayLines) this.replayLines--;
          } catch {
            socket.destroy();
            return;
          }
        }
      });
    });
  }
  alive = true;
  onLine?: (line: string) => void;
  onLoss?: () => void;
  async open(
    root: string,
    cwd: string,
    invocation: Invocation,
    onStart: DurableOptions['onStart'],
    onGroup: (h: Handle, group: number) => void,
  ) {
    const auth = randomBytes(32).toString('hex');
    const path = process.platform === 'win32' ? '\\\\.\\pipe\\sp-' + randomUUID() : join(this.temp, 's');
    this.resume = { path, auth };
    const args = [fileURLToPath(new URL('./relay.mjs', import.meta.url))];
    await new Promise<void>((ok, fail) => {
      this.server.once('error', fail);
      this.server.listen(path, ok);
    });
    if (!this.alive) throw Error('已取消');
    await new Promise<void>((ok, fail) => {
      const timer = setTimeout(() => fail(Error('本地协议通道启动超时')), 8000);
      const lost = () => {
        clearTimeout(timer);
        this.alive = false;
        fail(Error('Provider 通道中断'));
        this.onLoss?.();
      };
      this.server.on('connection', (socket) => {
        socket.setEncoding('utf8').setTimeout(2000, () => socket.destroy());
        socket.on('error', () => socket.destroy());
        socket.on('close', () => {
          if (this.socket === socket) lost();
        });
        let buffer = '';
        socket.on('data', (chunk) => {
          buffer += chunk;
          if (buffer.length > (this.socket === socket ? 8 * 1024 * 1024 : 128)) return socket.destroy();
          let end;
          while ((end = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, end);
            buffer = buffer.slice(end + 1);
            if (this.socket !== socket) {
              if (this.socket || line !== auth) return socket.destroy();
              this.socket = socket;
              socket.setTimeout(0);
              this.server.close();
              // Persist the real detached group before the relay can start a CLI.
              try {
                const group = this.handle && readDurableRecord(this.handle)?.taskContextProcessGroup;
                if (!group || !this.handle || !ownsDurableProcess(this.handle)) return socket.destroy();
                this.group = group;
                onGroup(this.handle, group);
              } catch {
                return socket.destroy();
              }
              socket.write(JSON.stringify(invocation) + '\n');
            } else if (!this.pid) {
              if (!/^[1-9]\d*$/.test(line)) return socket.destroy();
              this.pid = Number(line);
              clearTimeout(timer);
              ok();
            } else if (line.trim()) {
              try {
                this.onLine?.(line);
              } catch {
                socket.destroy();
                return;
              }
            }
          }
        });
      });
      this.exited = runDurableProcess(
        {
          command: process.execPath,
          args,
          cwd,
          signal: this.controller.signal,
          timeout: relayLeaseMs,
          prepareTaskContext: () => ({ args }),
          env: isolatedProviderEnvironment(process.env, {
            SP_SOCKET: path,
            SP_AUTH: auth,
            ELECTRON_RUN_AS_NODE: '1',
          }),
        },
        {
          root,
          relayLease: true,
          onStart: (h) => {
            this.handle = h;
            onStart(h);
          },
          onProgress() {},
          isCurrent: () => true,
        },
      );
      this.exited.then(lost, lost);
    });
  }
  write(message: object) {
    if (!this.alive || !this.handle || !ownsDurableProcess(this.handle) || !this.socket?.writable)
      throw Error('通道所有权已失效');
    if (this.replay > 0) {
      this.replay--;
      return;
    }
    this.socket.write(JSON.stringify({ packet: message }) + '\n');
  }
  async close() {
    this.alive = false;
    // EOF exits the relay. The durable supervisor's afterGroupExit fences
    // descendants even if a provider ignores TERM or the relay dies first.
    if (this.handle && ownsDurableProcess(this.handle)) {
      this.socket?.end('{"end":true}\n');
      if (!this.exited) {
        cancelDurableProcess(this.handle);
        const deadline = Date.now() + 10000;
        while (readDurableRecord(this.handle)?.status !== 'exited') {
          if (Date.now() > deadline) throw Error('进程组未退净');
          await new Promise((ok) => setTimeout(ok, 50));
        }
      }
    } else this.socket?.destroy();
    this.server.close();
    const abort = setTimeout(() => this.controller.abort(), 250);
    try {
      await this.exited;
      if (this.group) {
        try {
          signalTree(this.group, 0);
          throw Error('进程组未退净');
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e;
        }
      }
    } finally {
      clearTimeout(abort);
      rmSync(this.temp, { recursive: true, force: true });
    }
  }
}
