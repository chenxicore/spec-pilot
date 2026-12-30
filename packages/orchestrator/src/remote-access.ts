import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  accessSync,
  constants,
  lstatSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import type { Express } from 'express';
import { z } from 'zod';
import { createRemoteBoundary, createPairingCode, listDevices, revokeDevice } from './remote-boundary';
import type { notifications } from './notify';
import type { headlessVerifier } from './headless-proof';

function validDomain(host: string) {
  return (
    host.length <= 253 &&
    host.includes('.') &&
    !/(^|\.)localhost$/i.test(host) &&
    /^[a-z]/i.test(host.split('.').at(-1)!) &&
    host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
  );
}

const settings = z
  .object({
    enabled: z.boolean(),
    port: z
      .number()
      .int()
      .min(1024)
      .max(65535)
      .refine((p) => p !== 4317)
      .default(4318),
    allowedHost: z.string().toLowerCase().default(''),
    trustedProxies: z
      .array(z.string().refine((ip) => !!isIP(ip)))
      .max(16)
      .default(['127.0.0.1']),
  })
  .strict()
  .refine((c) => (!c.enabled && !c.allowedHost) || validDomain(c.allowedHost));
const pairing = z
  .object({
    scope: z.enum(['operator', 'admin']),
    ttlSec: z.number().int().min(30).max(3600).optional(),
  })
  .strict();

function findTailscale() {
  const paths = (process.env.PATH || '')
    .split(delimiter)
    .filter(isAbsolute)
    .map((dir) => join(dir, process.platform === 'win32' ? 'tailscale.exe' : 'tailscale'));
  if (process.platform === 'win32')
    paths.unshift(join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe'));
  if (process.platform === 'darwin') paths.push('/Applications/Tailscale.app/Contents/MacOS/Tailscale');
  for (const path of paths) {
    try {
      const file = realpathSync(path);
      const info = statSync(file);
      if (!info.isFile() || (process.platform !== 'win32' &&
          (info.mode & 0o022 || ![0, process.getuid?.()].includes(info.uid)))) continue;
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      /* Not installed in this directory. */
    }
  }
  return '';
}

export async function detectTailscale(port: number, binary = findTailscale()) {
  const serveCommand = 'tailscale serve --bg http://127.0.0.1:' + port;
  const result: { installed: boolean; dnsName?: string; serveActive?: boolean; serveCommand: string } = {
    installed: !!binary,
    serveCommand,
  };
  if (!binary) return result;
  async function status(args: string[]) {
    const { stdout } = await promisify(execFile)(binary, args, {
      timeout: 2500,
      killSignal: 'SIGKILL',
      maxBuffer: 2 ** 20,
    });
    return JSON.parse(stdout);
  }
  try {
    const dns = (await status(['status', '--json'])).Self?.DNSName;
    if (typeof dns !== 'string') return result;
    const host = dns.replace(/\.$/, '').toLowerCase();
    if (!validDomain(host)) return result;
    result.dnsName = host;
    const serve = await status(['serve', 'status', '--json']);
    const proxy = serve.Web?.[host + ':443']?.Handlers?.['/']?.Proxy;
    const target = 'http://127.0.0.1:' + port;
    result.serveActive = (proxy === target || proxy === target + '/') && serve.TCP?.['443']?.HTTPS !== false;
  } catch {
    /* Offline, timed out, or old CLI. Do not expose output or stderr. */
  }
  return result;
}

type Boundary = ReturnType<typeof createRemoteBoundary>;
type Attached = {
  app: Express;
  hooks?: ReturnType<typeof notifications>;
  verifier?: ReturnType<typeof headlessVerifier>;
};

export function remoteAccess(
  root: string,
  db: DatabaseSync,
  attach: (boundary: Boundary) => Attached,
  directory = process.env.SPECPILOT_DESKTOP_DATA_DIR || join(homedir(), '.local/share/specpilot-desktop'),
) {
  const configuredRoot = resolve(directory);
  const path = join(root, 'remote-access.json');
  let config = settings.parse({ enabled: false });
  let localPort = 0;
  let error: string | undefined;
  let current: Awaited<ReturnType<typeof listen>> | undefined;
  let pending = Promise.resolve();
  let closed = false;
  let detection: { port: number; until: number; value: ReturnType<typeof detectTailscale> } | undefined;

  function checkPath() {
    const dir = lstatSync(root);
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (
      !lstatSync(configuredRoot).isDirectory() ||
      realpathSync(configuredRoot) !== root ||
      !dir.isDirectory() ||
      realpathSync(root) !== root ||
      (process.platform !== 'win32' && (dir.uid !== process.getuid?.() || dir.mode & 0o022)) ||
      (file &&
        (!file.isFile() ||
          file.uid !== dir.uid ||
          file.nlink !== 1 ||
          (process.platform !== 'win32' && (file.mode & 0o777) !== 0o600) ||
          file.size > 8192))
    )
      throw Error('远程访问配置路径或权限不安全');
    return !!file;
  }
  function parse(value: unknown) {
    const parsed = settings.parse(value);
    if (parsed.port === localPort) throw Error('端口与桌面主监听冲突');
    return parsed;
  }
  function save(next: typeof config) {
    checkPath();
    const tmp = path + '.' + randomUUID();
    try {
      writeFileSync(tmp, JSON.stringify(next), { flag: 'wx', mode: 0o600, flush: true });
      renameSync(tmp, path);
    } finally {
      rmSync(tmp, { force: true });
    }
  }
  async function listen() {
    // Never share the Electron master or CLI capability with the second socket.
    const boundary = createRemoteBoundary({
      db,
      masterToken: randomBytes(32).toString('hex'),
      cliToken: randomBytes(32).toString('hex'),
      allowedHosts: [config.allowedHost],
      trustedProxies: config.trustedProxies,
    });
    const server = createServer();
    await new Promise<void>((ok, fail) => {
      server.once('error', fail);
      server.listen(config.port, '127.0.0.1', () => {
        server.off('error', fail);
        ok();
      });
    });
    try {
      const { app, hooks, verifier } = attach(boundary);
      server.on('request', app);
      return {
        boundary,
        hooks,
        async stop() {
          hooks?.close();
          boundary.closeAllStreams();
          const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
          server.closeAllConnections();
          await Promise.all([stopped, verifier?.close()]);
        },
      };
    } catch (e) {
      server.close();
      throw e;
    }
  }
  async function stop() {
    const old = current;
    current = undefined;
    if (!old) return;
    // A code printed before disabling or changing the host must not work on a new listener.
    try {
      db.prepare('UPDATE pairing_codes SET usedAt=? WHERE usedAt IS NULL').run(Date.now());
    } finally {
      await old.stop();
    }
  }
  async function apply(next: typeof config) {
    await stop();
    config = next;
    detection = undefined;
    error = undefined;
    if (!config.enabled || closed) return;
    try {
      current = await listen();
    } catch (e) {
      error =
        (e as NodeJS.ErrnoException).code === 'EADDRINUSE'
          ? '端口已被占用，请更换端口后重试'
          : '远程监听启动失败，请检查端口和权限';
    }
  }
  async function status() {
    if (!detection || detection.port !== config.port || detection.until < Date.now())
      detection = { port: config.port, until: Date.now() + 15000, value: detectTailscale(config.port) };
    const probe = detection;
    const tailscale = await probe.value;
    if (closed) throw Error('桌面正在退出');
    if (probe.port !== config.port) return status();
    return {
      ...config,
      running: !!current,
      error,
      tailscale,
      devices: listDevices(db).filter((d) => !d.revokedAt),
    };
  }
  function revoke(id: string) {
    const revoked = revokeDevice(db, id);
    current?.boundary.disconnectDevice(id);
    return revoked;
  }
  function register(app: Express) {
    app.get('/api/remote-access', (_req, res, next) => {
      void status()
        .then((s) => res.json(s))
        .catch(next);
    });
    app.put('/api/remote-access', (req, res, next) => {
      const value = parse(req.body);
      const update = pending.then(async () => {
        if (closed) throw Error('桌面正在退出');
        save(value);
        await apply(value);
      });
      pending = update.catch(() => {});
      void update
        .then(status)
        .then((s) => res.json(s))
        .catch(next);
    });
    app.post('/api/remote-access/pair', (req, res) => {
      if (!current) {
        res.status(409).json({ error: '请先启用远程访问' });
        return;
      }
      const created = createPairingCode(db, pairing.parse(req.body));
      current.boundary.registerCode(created.code);
      res
        .set('Cache-Control', 'no-store')
        .json({ ...created, pairUrl: 'https://' + config.allowedHost + '/pair' });
    });
    app.delete('/api/remote-access/devices/:id', (req, res) => {
      res.json({ revoked: revoke(z.string().uuid().parse(req.params.id)) });
    });
  }
  return {
    register,
    revoke,
    hooks: () => current?.hooks,
    boundary: () => current?.boundary,
    async restore(port: number) {
      localPort = port;
      try {
        if (checkPath()) await apply(parse(JSON.parse(readFileSync(path, 'utf8'))));
      } catch {
        error = '远程访问配置无效，请检查路径、权限与端口';
      }
    },
    async close() {
      closed = true;
      await pending;
      await stop();
    },
  };
}
