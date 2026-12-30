import { remoteAccess } from './remote-access';
import { modelReader } from './models';
import { listPlaybooks, savePlaybook, bindPlaybook } from './memory/playbooks';
import { decisionView, changeDecision, listPresets, savePreset } from './memory';
import { Installer } from './installer';
import { agent, provider, catalogTools } from './agents';
import { saveCli, removeCli, listLocal, registerLocal, updateLocal, localAgent } from './local-agents';
import { message, zh } from '../../ui/src/i18n';
import {
  catalog,
  createPersonalSkill,
  importPersonalSkill,
  updatePersonalSkill,
  deletePersonalSkill,
  defaultSkillRoots,
  globalSkillKey,
  globalSkillRoots,
  scope,
  setGlobalSkillEnabled,
  skillKey,
  skillVersion,
} from './skills';
import { existsSync, readFileSync, chmodSync, lstatSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { control, bounded, registerWorkspace } from './control';
import { cliKey } from './discovery';
import { feedback } from './feedback';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import express, { type Response, type RequestHandler } from 'express';
import { z } from 'zod';
import {
  interactionSafe,
  createLocalRequestBoundary,
  frozenRunPreviewCsp,
  probeLocalProviders,
  probeCliProviders,
  catalogEntry,
  packageCommand,
  providerUpdates,
  redactAgentCallText,
} from '@specpilot/core-runtime';
import {
  createPairingCode as issuePairingCode,
  createRemoteBoundary,
  exchangePairingCode,
  listDevices as readDevices,
  revokeDevice as revokePairedDevice,
  SESSION_COOKIE_NAME,
  type RemoteAuth,
  type RemoteScope,
} from './remote-boundary';
import { database, dataRoot, transaction } from './db';
import { workspace, file, allowed, safe, directoryTree, liveDiff } from './files';
import { rules } from './policy';
import { Runner } from './runner';
import { gitStatus } from './git-delivery';
import { searchHistory } from './search';
import { headlessVerifier, latestProof, screenshot } from './headless-proof';
import { inlinePreview } from './inline-preview';
import { listWebhooks, notifications, removeWebhook } from './notify';
import { browserTarget } from './browser-target';

// Validate the wire shape here. The pool checks the pending interaction, its
// deadline, question IDs, permitted answers and credentials before consuming it.
const decision = z.object({
  id: z.string().uuid(),
  node: z.string().uuid().optional(),
  value: z.union([
    z.boolean(),
    z.null(),
    z.record(
      z.string().regex(/^(?!__proto__$|constructor$|prototype$)[a-zA-Z0-9_-]{1,128}$/),
      z.object({ answers: z.array(z.string().min(1).max(2000)).min(1).max(8) }).strict(),
    ).refine(answers => Object.keys(answers).length > 0),
  ]),
}).strict();

export type BridgeOptions = {
  directory?: string;
  mode?: 'local' | 'remote';
  host?: string;
  port?: number;
  allowedHosts?: readonly string[];
  trustedProxies?: readonly string[];
  heartbeatMs?: number;
  testWebhookLoopback?: boolean;
};

async function createServices(directoryOrOptions?: string | BridgeOptions) {
  const options: BridgeOptions =
    typeof directoryOrOptions === 'string' ? { directory: directoryOrOptions } : (directoryOrOptions ?? {});
  const mode = options.mode ?? 'local';
  const heartbeatMs = options.heartbeatMs ?? 15_000;
  if (mode === 'local' && options.host && options.host !== '127.0.0.1') throw Error('桌面仅支持回环监听');
  if (options.port === 4317) throw Error('端口 4317 为旧版保留端口');
  const root = dataRoot(options.directory);
  const probeDir = join(root, 'probe');
  mkdirSync(probeDir, { recursive: true, mode: 0o700 });
  if (!lstatSync(probeDir).isDirectory() || realpathSync(probeDir) !== probeDir)
    throw Error('Unsafe probe directory');
  // Only legacy CLI homes, never the shared provider state or a link target.
  for (const name of ['Library', '.copilot', '.grok', '.local']) {
    const path = join(probeDir, name);
    if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory())
      rmSync(path, { recursive: true, force: true });
  }
  const db = database(root),
    token = randomBytes(32).toString('hex');
  const runner = new Runner(db, root, token);
  if (process.platform !== 'win32')
    for (const ext of ['', '-wal', '-shm']) chmodSync(join(root, 'specpilot.db' + ext), 0o600);
  await runner.recover();
  const auth = Buffer.from('Bearer ' + token);
  const scoped = cliKey(token);
  const cliAuth = Buffer.from('Bearer ' + scoped);
  const remote =
    mode === 'remote'
      ? createRemoteBoundary({
          db,
          masterToken: token,
          cliToken: scoped,
          allowedHosts: options.allowedHosts,
          trustedProxies: options.trustedProxies,
        })
      : undefined;
  async function discover() {
    const tools = catalogTools(db);
    const dual = probeLocalProviders(probeDir, tools);
    const job = installer.current();
    const installed = job?.status === 'done' ? job.agentId : undefined;
    const [chat, cli] = await Promise.all([dual, probeCliProviders(probeDir, dual, tools, installed)]);
    return [...chat, ...cli];
  }
  let catalogCache: Awaited<ReturnType<typeof discover>> | undefined;
  let scanning: ReturnType<typeof discover> | undefined;
  let invalidated = false;
  async function detected(reload = false) {
    if (catalogCache && !reload) return catalogCache;
    scanning ??= (async () => {
      // An installer may finish while an earlier scan is in flight.
      do {
        invalidated = false;
        const rows = await discover();
        if (!invalidated) catalogCache = rows;
      } while (invalidated);
      return catalogCache!;
    })().finally(() => {
      scanning = undefined;
    });
    return scanning;
  }
  async function localProviders(reload = false) {
    const providers = await detected(reload);
    const secrets = [...runner.redactions, scoped];
    return [...providers, ...listLocal(db)].map((item) => {
      const prefs = agent(db, item.id);
      if (!interactionSafe(prefs, secrets)) throw Error('Unsafe preferences');
      const entry = 'custom' in item || item.id.startsWith('local-') ? undefined : catalogEntry(item.id);
      return {
        ...item,
        ...prefs,
        ...(process.platform === 'win32' ? { windowsHost: true } : {}),
        path: interactionSafe(item.path ?? '', secrets) ? item.path : undefined,
        selectable: item.selectable && prefs.enabled,
        ...(entry
          ? {
              command: entry.command,
              dual: !!entry.dual,
              guide: entry.guide,
              install: packageCommand(item.id, 'install'),
              update: packageCommand(item.id, 'update'),
              runMode: prefs.runMode ?? (entry.dual ? 'chat' : 'cli'),
              cliArgs: prefs.cliArgs ?? [],
            }
          : {}),
      };
    });
  }
  const installer = new Installer(
    root,
    () => catalogTools(db),
    () => [...runner.redactions, scoped],
    () => {
      invalidated = true;
      catalogCache = undefined;
    },
  );
  const models = modelReader(db, root, () => [...runner.redactions, scoped]);
  const add = (path: string, config?: string) => registerWorkspace(db, root, path, config);
  return {
    db, root, runner, token, auth, scoped, cliAuth, heartbeatMs, installer, models,
    localProviders, add, detected, options, mode, remote, scanning: () => scanning, probing: false,
  };
}

export async function startBridge(directoryOrOptions?: string | BridgeOptions) {
  const services = await createServices(directoryOrOptions);
  const { db, root, runner, token, installer, models, add, remote, mode, options } = services;
  const access = mode === 'local'
    ? remoteAccess(root, db, (boundary) => registerRoutes(services, boundary), options.directory)
    : undefined;
  runner.extraRedactions = () => (remote ?? access?.boundary())?.redactions() ?? [];
  const { app, streams, hooks, verifier, revokeDevice } = registerRoutes(services, remote, access);
  const listenHost = options.host ?? '127.0.0.1';
  const listenPort = options.port ?? (mode === 'remote' ? 4318 : 0);
  const server = createServer(app);
  await new Promise<void>((ok, fail) => {
    server.once('error', fail);
    server.listen(listenPort, listenHost, ok);
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string' || addr.port === 4317) {
    server.close();
    throw Error('端口异常');
  }
  // A specific IPv6 or LAN bind may not accept 127.0.0.1 connections.
  // Keep discovery and its bearer strictly on IPv4 loopback, never the LAN.
  const listeners = [server];
  if (remote && !['127.0.0.1', '0.0.0.0', '::'].includes(addr.address)) {
    const controlServer = createServer((req, res) => {
      if (!req.url?.startsWith('/api/cli/')) return res.writeHead(404).end();
      app(req, res);
    });
    try {
      await new Promise<void>((ok, fail) => {
        controlServer.once('error', fail);
        controlServer.listen(addr.port, '127.0.0.1', ok);
      });
      listeners.push(controlServer);
    } catch (error) {
      server.close();
      server.closeAllConnections();
      db.close();
      throw error;
    }
  }
  await access?.restore(addr.port);
  const warmup = setTimeout(models.warm, 400);
  warmup.unref();
  return {
    mode,
    config: { port: addr.port, pid: process.pid, token },
    runner,
    createPairingCode(opts?: { scope?: RemoteScope; ttlSec?: number }) {
      const created = issuePairingCode(db, opts);
      (remote ?? access?.boundary())?.registerCode(created.code);
      return created;
    },
    listDevices() {
      return readDevices(db);
    },
    revokeDevice,
    addWorkspace(path: string) {
      return add(path);
    },
    async close() {
      clearTimeout(warmup);
      hooks?.close();
      const closing = Promise.all(listeners.map(listener => new Promise<void>(ok => {
        listener.close(() => ok());
        listener.closeAllConnections();
      })));
      remote?.closeAllStreams();
      for (const s of streams) s.end();
      await access?.close();
      await Promise.all([models.close(), runner.servers.shutdown(), verifier?.close(), closing]);
      await installer.close();
      await services.scanning();
      await runner.close();
      db.close();
    },
  };
}

// Build the same business surface behind two independent, non-interchangeable boundaries.
// Only listener resources are per-app; no second recovery, scheduler or provider pool.
function registerRoutes(
  services: Awaited<ReturnType<typeof createServices>>,
  remote?: ReturnType<typeof createRemoteBoundary>,
  access?: ReturnType<typeof remoteAccess>,
) {
  const { db, root, runner, token, auth, scoped, cliAuth, heartbeatMs, installer, models,
    localProviders, detected, add } = services;
  const sensitive = (body: string | Buffer) =>
    remote && [token, scoped, ...remote.redactions()].some((secret) => body.includes(secret));
  const app = express();
  app.disable('x-powered-by');
  if (remote) {
    app.use(remote.middleware);
  } else {
    app.use((req, res, next) => {
      const header = Buffer.from(req.headers.authorization ?? '');
      const expected = /^\/api\/cli\/(status|context|open|verify|mailbox)$/.test(req.path) ? cliAuth : auth;
      if (header.length !== expected.length || !timingSafeEqual(expected, header)) {
        res.sendStatus(401);
        return;
      }
      next();
    });
    app.use(createLocalRequestBoundary({ uiOrigins: [] }));
    app.use((req, res, next) => {
      if (req.hostname.endsWith('.preview.localhost') && !res.locals.previewIsolatedOrigin) {
        res.sendStatus(403);
        return;
      }
      next();
    });
  }
  app.use(express.json({ limit: '16mb' }));
  if (remote) {
    app.use(remote.bodyGuard);
    // Guard JSON snapshots, history and text exports too. Credential issuance
    // endpoints construct their own fixed response (no arbitrary echo).
    app.use((req, res, next) => {
      if (!['/api/cli/pair', '/api/pair/exchange', '/api/auth/me'].includes(req.path)) {
        const send = res.send.bind(res);
        res.send = (body) => {
          if ((typeof body === 'string' || Buffer.isBuffer(body)) && sensitive(body))
            return res.status(400).type('json').end('{"error":"敏感内容已拦截"}');
          return send(body);
        };
      }
      next();
    });
  }
  access?.register(app);
  const streams = new Set<Response>();
  const trackStream = (res: Response, deviceId?: string) => {
    streams.add(res);
    const untrackRemote = remote?.trackStream(res, deviceId);
    return () => {
      streams.delete(res);
      untrackRemote?.();
    };
  };
  const route =
    (handler: RequestHandler): RequestHandler =>
    (req, res, next) => {
      Promise.resolve(handler(req, res, next)).catch(next);
    };
  function revokeDevice(id: string) {
    if (access) return access.revoke(id);
    const revoked = revokePairedDevice(db, id);
    remote?.disconnectDevice(id);
    return revoked;
  }
  app.get('/api/auth/me', (_req, res) => {
    if (!remote) {
      res.json({
        mode: 'local',
        deviceId: 'local-desktop',
        scope: 'admin',
        capabilities: { localActions: true, nativePreview: true, nativePicker: true },
        csrfToken: null,
      });
      return;
    }
    const current = res.locals.remoteAuth as RemoteAuth;
    const csrfToken =
      current.kind === 'cookie' && current.deviceId && current.tokenHash
        ? remote.csrfForDevice(current.deviceId, current.tokenHash)
        : null;
    if (csrfToken && current.deviceId) remote.registerDeviceSecrets(current.deviceId, csrfToken);
    res.json({
      mode: 'remote',
      deviceId: current.deviceId ?? current.kind,
      scope: current.scope,
      capabilities: { localActions: false, nativePreview: false, nativePicker: false },
      csrfToken,
    });
  });
  if (remote) {
    // WebKit rejects Secure cookies on plain loopback HTTP, including logout.
    const sessionCookie = (ctx: { isLoopback: boolean; proto: 'http' | 'https' }, token: string) => {
      const secure = ctx.isLoopback && ctx.proto === 'http' ? '' : '; Secure';
      return `${SESSION_COOKIE_NAME}=${token}; Path=/; HttpOnly${secure}; SameSite=Lax`;
    };
    app.post('/api/pair/exchange', (req, res) => {
      const ctx = res.locals.remoteContext as { isLoopback: boolean; proto: 'http' | 'https' };
      if (req.body?.transport === 'cookie' && !ctx.isLoopback && ctx.proto !== 'https') {
        res.status(400).json({
          code: 'HTTPS_REQUIRED_FOR_COOKIE',
          error: '远程浏览器配对必须通过 HTTPS（例如 tailscale serve），不支持明文 HTTP。',
        });
        return;
      }
      if (typeof req.body?.deviceName === 'string' && !interactionSafe(req.body.deviceName, runner.redactions)) {
        res.status(400).json({ code: 'PAIR_INVALID_INPUT', error: '设备名称无效' });
        return;
      }
      const exchanged = exchangePairingCode(db, req.body, remote.csrfForDevice);
      if (!exchanged.ok) {
        res.status(exchanged.status).json({ code: exchanged.code, error: exchanged.error });
        return;
      }
      remote.registerCode(req.body.code);
      remote.registerDeviceSecrets(exchanged.deviceId, exchanged.rawToken, exchanged.csrfToken);
      if (req.body.transport === 'cookie') {
        res.setHeader('Set-Cookie', sessionCookie(ctx, exchanged.rawToken));
        res.json({ deviceId: exchanged.deviceId, scope: exchanged.scope, csrfToken: exchanged.csrfToken });
        return;
      }
      res.json({ deviceId: exchanged.deviceId, scope: exchanged.scope, token: exchanged.rawToken });
    });
    app.post('/api/auth/logout', (_req, res) => {
      const current = res.locals.remoteAuth as RemoteAuth | undefined;
      if (current?.deviceId) revokeDevice(current.deviceId);
      res.setHeader('Set-Cookie', sessionCookie(res.locals.remoteContext, '') + '; Max-Age=0');
      res.json({ ok: true });
    });
    app.get('/api/devices', (_req, res) => res.json({ devices: readDevices(db) }));
    app.delete('/api/devices/:id', (req, res) => {
      res.json({ revoked: revokeDevice(req.params.id) });
    });
  }
  app.post(
    '/api/graphs/:id/discard-cli',
    route(async (req, res) => {
      await runner.discardCli(String(req.params.id), req.body);
      res.json({ ok: true });
    }),
  );
  app.post('/api/feedback', (req, res) => res.json({ text: feedback(req.body, token) }));
  app.post(
    '/api/terminal',
    route(async (req, res) => {
      const session = await runner.openTerminal(req.body);
      if (res.destroyed) {
        await runner.terminals.close(session.id);
        return;
      }
      res.json(session);
    }),
  );
  app.get('/api/terminal/:id/stream', (req, res) => {
    const term = runner.terminals.get(req.params.id);
    const after = z.coerce
      .number()
      .int()
      .nonnegative()
      .parse(req.headers['last-event-id'] ?? req.query.after ?? 0);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-store');
    res.flushHeaders();
    const deviceId = (res.locals.remoteAuth as RemoteAuth | undefined)?.deviceId;
    const untrack = trackStream(res, deviceId);
    const write = (seq: number, payload: unknown) => {
      if (res.writableEnded || res.destroyed) return;
      if (res.writableLength > 2 ** 20) {
        res.destroy();
        return;
      }
      const body = JSON.stringify(payload);
      if (sensitive(body)) return res.destroy();
      res.write('id: ' + seq + '\ndata: ' + body + '\n\n');
    };
    for (const item of term.since(after)) write(item.seq, item);
    if (term.exited) {
      write(term.read(-1).seq, { ended: true });
      untrack();
      res.end();
      return;
    }
    const ping = remote && heartbeatMs > 0 ? setInterval(() => {
      if (!res.destroyed && !res.writableEnded) res.write(': ping\n\n');
    }, heartbeatMs).unref() : undefined;
    const onChunk = (item: { seq: number; data: string }) => write(item.seq, item);
    const onEnd = () => {
      write(term.read(-1).seq, { ended: true });
      cleanup();
      if (!res.writableEnded) res.end();
    };
    const cleanup = () => {
      clearInterval(ping);
      term.events.off('chunk', onChunk);
      term.events.off('end', onEnd);
      untrack();
    };
    term.events.on('chunk', onChunk);
    term.events.on('end', onEnd);
    res.on('close', cleanup);
  });
  app.get('/api/terminal/:id', (req, res) =>
    res.json(runner.terminals.get(req.params.id).read(Number(req.query.after))),
  );
  app.post('/api/terminal/:id', (req, res) => {
    runner.terminals.get(req.params.id).send(req.body);
    res.json({ ok: true });
  });
  app.delete(
    '/api/terminal/:id',
    route(async (req, res) => {
      await runner.terminals.close(String(req.params.id));
      res.json({ ok: true });
    }),
  );
  app.get('/api/search', (req, res) => {
    const secrets = [...runner.redactions, scoped];
    res
      .set('Cache-Control', 'no-store')
      .type('json')
      .send(bounded(searchHistory(db, req.query, secrets), secrets));
  });
  const verifier = remote && headlessVerifier(runner, root);
  const hooks = remote && notifications(runner, services.options.testWebhookLoopback);
  if (verifier && hooks) {
    app.post('/api/verify/browser/run', route(async (req, res) => {
      const flight = verifier.start(req.body, req.socket.localPort!);
      if (!flight) { res.status(409).json({ error: '已有浏览器验收正在运行' }); return; }
      res.json(await flight);
    }));
    app.get('/api/verify/browser/proofs/:nodeId', (req, res) => {
      res.json({ latest: latestProof(root, req.params.nodeId) });
    });
    app.get('/api/verify/browser/proofs/:nodeId/:proofId/:viewport.png', (req, res) => {
      const { nodeId, proofId, viewport } = req.params;
      const bytes = screenshot(root, nodeId, proofId, viewport);
      res.set('X-Content-Type-Options', 'nosniff').set('Cache-Control', 'no-store').type('image/png').send(bytes);
    });
    app.get('/api/projects/:workspace/conversation/runs/:node/inline-preview', (req, res) => {
      res.json(inlinePreview(runner, req.params.workspace, req.params.node));
    });
  }
  const listHooks = () => ({ webhooks: listWebhooks(db) });
  // The local app is long-lived; resolve the live dispatch service per request.
  app.use('/api/webhooks', (_req, res, next) => {
    if (hooks || access?.hooks()) next();
    else res.sendStatus(404);
  });
  app.get('/api/webhooks', (_, res) => res.json(listHooks()));
  app.post('/api/webhooks', (req, res) => res.json((hooks ?? access?.hooks())!.add(req.body)));
  app.delete('/api/webhooks/:id', (req, res) => res.json(removeWebhook(db, req.params.id)));
  app.post('/api/webhooks/:id/test', route(async (req, res) => {
    res.json(await (hooks ?? access?.hooks())!.test(String(req.params.id)));
  }));
  if (hooks) {
    app.post('/api/cli/webhooks/:op', route(async (req, res) => {
      const op = z.enum(['list', 'add', 'test', 'remove']).parse(req.params.op);
      if (op === 'list') res.json(listHooks());
      else if (op === 'add') res.json(hooks.add(req.body));
      else {
        const { id } = z.object({ id: z.string().uuid() }).strict().parse(req.body);
        res.json(op === 'test' ? await hooks.test(id) : removeWebhook(db, id));
      }
    }));
  }
  app.post('/api/verify/browser/target', (req, res) => res.json(browserTarget(runner, req.body)));
  app.post('/api/verify/browser/sanitize', (req, res) => {
    const secrets = [...runner.redactions, scoped];
    const lines = z.array(z.string().max(4096)).max(30).parse(req.body);
    res.json(
      lines.map((line) => {
        const clean = redactAgentCallText(line, secrets);
        return safe(Buffer.from(clean), secrets) ? clean.slice(0, 220) : '[redacted]';
      }),
    );
  });
  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  for (const action of ['install', 'update'] as const) {
    app.post('/api/providers/:id/' + action, (req, res) =>
      res.json(installer.start(String(req.params.id), action, req.body)),
    );
  }
  app.get('/api/provider-jobs', (_req, res) =>
    res
      .set('Cache-Control', 'no-store')
      .type('json')
      .send(bounded({ job: installer.current() }, [...runner.redactions, scoped])),
  );
  app.get('/api/provider-jobs/:id', (req, res) =>
    res
      .set('Cache-Control', 'no-store')
      .type('json')
      .send(bounded(installer.read(req.params.id), [...runner.redactions, scoped])),
  );
  app.delete(
    '/api/provider-jobs/:id',
    route(async (req, res) => {
      await installer.cancel(String(req.params.id));
      res.json({ ok: true });
    }),
  );
  app.get(
    '/api/providers/:id/models',
    route(async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const { refresh } = z
        .object({ refresh: z.literal('1').optional() })
        .strict()
        .parse(req.query);
      const result = await models.read(String(req.params.id), refresh === '1');
      res.type('json').send(bounded(result, [...runner.redactions, scoped]));
    }),
  );
  app.get(
    '/api/providers',
    route(async (_req, res) => res.set('Cache-Control', 'no-store').json(await localProviders())),
  );
  for (const path of ['/api/local-cli', '/api/local-cli/:id']) {
    app.all(
      path,
      route(async (req, res) => {
        const id = req.params.id as string | undefined;
        if ((!id && req.method === 'POST') || (id && req.method === 'PUT')) {
          try {
            saveCli(db, req.body, [...runner.redactions, scoped], id);
          } catch {
            throw Error(zh.invalidCli);
          }
        } else if (id && req.method === 'DELETE') removeCli(db, id);
        else return res.sendStatus(405);
        res.set('Cache-Control', 'no-store').json(await localProviders());
      }),
    );
  }
  app.post(
    '/api/local-agents',
    route(async (req, res) => {
      if (services.probing) throw Error('任务忙');
      services.probing = true;
      try {
        await registerLocal(db, runner.pool, req.body, [...runner.redactions, scoped]);
        res.set('Cache-Control', 'no-store').json(await localProviders());
      } catch {
        res.status(400).json({
          error: message(
            zh.acpProbeFailed,
            req.headers['accept-language']?.startsWith('en') ? 'en-US' : 'zh-CN',
          ),
        });
      } finally {
        services.probing = false;
      }
    }),
  );
  app.all(
    '/api/local-agents/:id',
    route(async (req, res) => {
      if (!['PATCH', 'DELETE'].includes(req.method)) {
        res.sendStatus(405);
        return;
      }
      if (runner.runs.size || services.probing) throw Error('工作区忙');
      const id = provider.parse(req.params.id);
      updateLocal(
        db,
        id,
        req.method === 'DELETE' ? undefined : z.object({ write: z.boolean() }).strict().parse(req.body).write,
      );
      res.set('Cache-Control', 'no-store').json(await localProviders());
    }),
  );
  app.post(
    '/api/providers/updates',
    route(async (req, res) => {
      const { catalog } = z
        .object({ catalog: z.boolean().optional() })
        .strict()
        .parse(req.body ?? {});
      res.set('Cache-Control', 'no-store').json(await providerUpdates(await detected(), fetch, catalog));
    }),
  );
  app.post(
    '/api/providers/probe',
    route(async (req, res) => {
      z.object({})
        .strict()
        .parse(req.body ?? {});
      res.set('Cache-Control', 'no-store').json(await localProviders(true));
    }),
  );
  app.patch(
    '/api/providers/:id',
    route(async (req, res) => {
      agent(db, String(req.params.id), req.body, [...runner.redactions, scoped]);
      res.set('Cache-Control', 'no-store').json(await localProviders());
    }),
  );
  app.get('/api/events', (req, res) => {
    const after = z.coerce
      .number()
      .int()
      .nonnegative()
      .parse(req.headers['last-event-id'] ?? req.query.after ?? 0);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-store');
    res.flushHeaders();
    const deviceId = (res.locals.remoteAuth as RemoteAuth | undefined)?.deviceId;
    const untrack = trackStream(res, deviceId);
    const frame = (seq: number, body: string) => {
      if (res.writableEnded || res.destroyed) return;
      if (res.writableLength > 2 ** 20) {
        res.destroy();
        return;
      }
      if (sensitive(body)) return res.destroy();
      res.write('id: ' + seq + '\ndata: ' + body + '\n\n');
    };
    const ping =
      heartbeatMs > 0
        ? setInterval(() => {
            if (res.writableEnded || res.destroyed) return;
            if (res.writableLength > 2 ** 20) return res.destroy();
            res.write(remote ? 'event: ping\ndata: {}\n\n' : ': ping\n\n');
          }, heartbeatMs)
        : undefined;
    ping?.unref();
    for (const row of db.prepare('SELECT * FROM events WHERE seq>? ORDER BY seq').iterate(after))
      frame(Number(row.seq), String(row.body));
    runner.events.on('frame', frame);
    res.on('close', () => {
      if (ping) clearInterval(ping);
      runner.events.off('frame', frame);
      untrack();
    });
  });
  const list = () => db.prepare('SELECT * FROM workspaces ORDER BY rowid DESC').all();
  app.post(
    '/api/cli/:action',
    route(async (req, res) => {
      const action = String(req.params.action);
      if (remote && action === 'pair') {
        const opts = z
          .object({ scope: z.enum(['operator', 'admin']).optional(), ttlSec: z.number().int().min(30).max(3600).optional() })
          .strict()
          .parse(req.body ?? {});
        const created = issuePairingCode(db, opts);
        remote.registerCode(created.code);
        res.setHeader('Cache-Control', 'no-store');
        res.json(created);
        return;
      }
      if (remote && action === 'devices') {
        z.object({}).strict().parse(req.body ?? {});
        res.setHeader('Cache-Control', 'no-store');
        res.json({ devices: readDevices(db) });
        return;
      }
      if (remote && action === 'revoke') {
        const { id } = z.object({ id: z.string().uuid() }).strict().parse(req.body);
        const revoked = revokeDevice(id);
        res.setHeader('Cache-Control', 'no-store');
        res.json({ revoked });
        return;
      }
      const payload = await control(action, req.body, runner, root, token, add);
      res.setHeader('Cache-Control', 'no-store');
      res.type('json').send(bounded(payload, [scoped, ...runner.redactions]));
    }),
  );
  const decisions = '/api/workspaces/:id/decisions',
    presets = '/api/workspaces/:id/presets';
  function spaceId(value: unknown) {
    const id = z.string().uuid().parse(value);
    if (!db.prepare('SELECT 1 FROM workspaces WHERE id=?').get(id)) throw Error('工作区不存在');
    return id;
  }
  app.get('/api/playbooks', (_req, res) =>
    res
      .set('Cache-Control', 'no-store')
      .type('json')
      .send(bounded(listPlaybooks(db, token), [scoped, ...runner.redactions])),
  );
  app.post('/api/playbooks', (req, res) => res.json({ id: savePlaybook(db, token, req.body) }));
  app.put('/api/playbooks/:id', (req, res) =>
    res.json({ id: savePlaybook(db, token, req.body, z.string().uuid().parse(req.params.id)) }),
  );
  app.delete('/api/playbooks/:id', (req, res) => {
    if (
      !db.prepare('DELETE FROM team_playbooks WHERE id=?').run(z.string().uuid().parse(req.params.id)).changes
    )
      throw Error('Playbook not found');
    res.json({ ok: true });
  });
  app.put('/api/workspaces/:id/playbook', (req, res) => {
    bindPlaybook(db, token, spaceId(req.params.id), req.body);
    res.json({ ok: true });
  });
  app.get(decisions, (req, res) =>
    res
      .set('Cache-Control', 'no-store')
      .type('json')
      .send(bounded(decisionView(db, spaceId(req.params.id), token, true), [scoped, ...runner.redactions])),
  );
  const updateDecision = route(async (req, res) => {
    await changeDecision(
      db,
      runner.pool,
      token,
      spaceId(String(req.params.id)),
      req.body,
      req.method === 'PATCH',
    );
    res.json({ ok: true });
  });
  app.post(decisions, updateDecision);
  app.patch(decisions, updateDecision);
  app.get(presets, (req, res) =>
    res
      .set('Cache-Control', 'no-store')
      .type('json')
      .send(bounded(listPresets(db, spaceId(req.params.id), token), [scoped, ...runner.redactions])),
  );
  app.post(presets, (req, res) => res.json({ id: savePreset(db, spaceId(req.params.id), token, req.body) }));
  app.put(presets + '/:presetId', (req, res) =>
    res.json({
      id: savePreset(
        db,
        spaceId(req.params.id),
        token,
        req.body,
        z.string().uuid().parse(req.params.presetId),
      ),
    }),
  );
  app.delete(presets + '/:presetId', (req, res) => {
    if (
      !db
        .prepare('DELETE FROM workflow_presets WHERE workspaceId=? AND id=?')
        .run(spaceId(req.params.id), z.string().uuid().parse(req.params.presetId)).changes
    )
      throw Error('预设不存在');
    res.json({ ok: true });
  });
  app.get('/api/workspaces', (_, res) => res.json(list()));
  app.post('/api/workspaces', (req, res) => res.json(add(z.string().parse(req.body.path))));
  app.post('/api/import', (req, res) => {
    const items = z
      .array(z.object({ path: z.string(), provider: provider.optional() }))
      .max(100)
      .parse(req.body);
    res.json(
      transaction(db, () =>
        items.map((item) => {
          if (item.provider) localAgent(db, item.provider);
          return add(item.path, item.provider);
        }),
      ),
    );
  });
  app.delete(
    '/api/workspaces/:id',
    route(async (req, res) => {
      await runner.forget(String(req.params.id));
      res.json(list());
    }),
  );
  app.get(
    '/api/anchor/:id',
    route(async (req, res) => {
      res.json(await runner.remember(String(req.params.id)));
    }),
  );
  app.post(
    '/api/anchor/:id',
    route(async (req, res) => {
      res.json(await runner.remember(String(req.params.id), req.body.anchor));
    }),
  );
  app.get('/api/conventions/:id', (req, res) => res.json(runner.conventions(req.params.id)));
  app.post('/api/conventions/:id', (req, res) => res.json(runner.conventions(req.params.id, req.body)));
  app.get('/api/skills', (_req, res) => {
    res.json(catalog(db, '', root, token, globalSkillRoots(root)).map(({ path, body, ...meta }) => meta));
  });
  app.post('/api/skills', (req, res) => {
    res.json(createPersonalSkill(root, token, req.body));
  });
  app.post('/api/skills/import', (req, res) => {
    const { sourcePath } = z
      .object({ sourcePath: z.string().min(1).max(4096) })
      .strict()
      .parse(req.body);
    res.json(importPersonalSkill(root, token, sourcePath));
  });
  app.put('/api/skills/global/:key', (req, res) => {
    res.json(updatePersonalSkill(root, token, globalSkillKey.parse(req.params.key), req.body));
  });
  app.delete('/api/skills/global/:key', (req, res) => {
    deletePersonalSkill(db, root, token, globalSkillKey.parse(req.params.key));
    res.json({ ok: true });
  });
  app.get('/api/skills/global/:key', (req, res) => {
    const key = globalSkillKey.parse(req.params.key);
    const item = catalog(db, '', root, token, globalSkillRoots(root), key)[0];
    if (!item) throw Error('Skill 不可用');
    res.json({
      body: item.body,
      location: item.location,
      version: item.source === 'personal' && item.body ? skillVersion(item.body) : undefined,
    });
  });
  app.post('/api/skills/global/:key', (req, res) => {
    setGlobalSkillEnabled(db, req.params.key, z.boolean().parse(req.body.enabled));
    res.json({ ok: true });
  });
  app.get('/api/skills/:space', (req, res) => {
    const id = req.params.space;
    const dir = scope(db, root, id);
    res.json(
      catalog(db, id, dir, token, defaultSkillRoots(dir, root)).map(({ path, body, ...meta }) => meta),
    );
  });
  app.get('/api/skills/:space/:key', (req, res) => {
    const { space, key } = req.params;
    const dir = scope(db, root, space);
    const item = catalog(db, space, dir, token, defaultSkillRoots(dir, root), skillKey.parse(key))[0];
    if (!item) throw Error('Skill 不可用');
    res.json({ body: item.body, location: item.location });
  });
  app.post('/api/skills/:space/:key', (req, res) => {
    const { space, key } = req.params;
    scope(db, root, space);
    db.prepare('INSERT OR REPLACE INTO skill_settings VALUES(?,?,?)').run(
      space,
      skillKey.parse(key),
      Number(z.boolean().parse(req.body.enabled)),
    );
    res.json({ ok: true });
  });
  app.all(
    ['/api/mcp/:space', '/api/mcp/:space/:id', '/api/mcp/:space/:id/:op'],
    route(async (req, res) => {
      try {
        const { space, id, op } = req.params as Record<string, string>;
        scope(db, root, space);
        const m = runner.servers;
        res.setHeader('Cache-Control', 'no-store');
        if (!id && req.method === 'GET') res.json(m.list(space));
        else if (!id && req.method === 'POST') res.json(m.save(space, req.body));
        else if (id === 'snippet' && req.method === 'GET')
          res.json({
            command: fileURLToPath(new URL('../../cli/bin/specpilot.mjs', import.meta.url)),
            args: ['context', '--workspace', scope(db, root, space), '--json'],
            readOnly: true,
          });
        else if (id && !op && req.method === 'PUT') res.json(m.save(space, req.body, id));
        else if (id && !op && req.method === 'DELETE') {
          m.remove(space, id);
          res.json({ ok: true });
        } else if (op === 'test' && req.method === 'POST') res.json(await m.probe(space, id));
        else if (op === 'grant' && req.method === 'POST') {
          m.grant(space, id, z.boolean().parse(req.body.allowed));
          res.json({ ok: true });
        } else res.sendStatus(404);
      } catch {
        res.status(400).json({
          error: message(
            'MCP 配置或连接失败',
            req.headers['accept-language']?.startsWith('en') ? 'en-US' : 'zh-CN',
          ),
        });
      }
    }),
  );
  app.get('/api/settings/:id', (req, res) => res.json(rules(db, req.params.id)));
  app.post('/api/settings/:id', (req, res) => res.json(rules(db, req.params.id, req.body, token)));
  app.get('/api/tasks/:id/mailbox', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(runner.mail.view(z.string().uuid().parse(req.params.id), true));
  });
  app.get('/api/state', (_, res) =>
    res.json({
      ...runner.mail.view(),
      workspaces: list(),
      trees: db
        .prepare(
          "SELECT id,graphId,branch,port,status,conflicts,(status='active' AND handle IS NOT NULL) AS previewRunning FROM worktrees",
        )
        .all(),
      graphs: db
        .prepare(
          "SELECT *,json_remove(policy,'$.playbook') AS publicPolicy FROM task_graphs ORDER BY pinned DESC, updated DESC",
        )
        .all()
        .map(({ publicPolicy, ...g }) => ({ ...g, policy: publicPolicy })),
      nodes: db.prepare('SELECT * FROM task_nodes ORDER BY rowid').all(),
      artifacts: db.prepare('SELECT id,nodeId,path,kind FROM artifacts ORDER BY rowid DESC').all(),
      seq: db.prepare('SELECT max(seq) AS n FROM events').get()?.n ?? 0,
    }),
  );
  app.patch('/api/tasks/:id', (req, res) => {
    const id = z.string().uuid().parse(req.params.id);
    const patch = z
      .object({
        title: z.string().trim().min(1).max(80).regex(/^[^\r\n\t]+$/).optional(),
        pinned: z.boolean().optional(),
        archived: z.boolean().optional(),
      })
      .strict()
      .refine((v) => Object.keys(v).length > 0)
      .parse(req.body);
    const { title, pinned, archived } = patch;
    if (title !== undefined && !interactionSafe(title, [...runner.redactions, scoped]))
      throw Error(zh.invalidTitle);
    // Keep conversation recency tied to turns. Replay only an invalidation, never the title.
    const body = JSON.stringify({ type: 'sidebar' });
    const seq = transaction(db, () => {
      const result = db.prepare(
        'UPDATE task_graphs SET title=coalesce(?,title), pinned=coalesce(?,pinned), archived=coalesce(?,archived) WHERE id=?',
      ).run(title ?? null, pinned === undefined ? null : +pinned, archived === undefined ? null : +archived, id);
      if (!result.changes) throw Error('任务不存在');
      return db.prepare('INSERT INTO events(body) VALUES(?)').run(body).lastInsertRowid;
    });
    runner.events.emit('frame', seq, body);
    res.json({ id, ...patch });
  });
  app.delete(
    '/api/tasks/:id',
    route(async (req, res) => {
      await runner.deleteTask(z.string().uuid().parse(req.params.id));
      res.json({ ok: true });
    }),
  );
  app.post(
    '/api/tasks/:id/revert',
    route(async (req, res) => {
      const { node } = z.object({ node: z.string().uuid() }).strict().parse(req.body);
      res.json(await runner.revert(z.string().uuid().parse(req.params.id), node));
    }),
  );
  app.get('/api/tasks/:id/edit-impact/:nodeId', (req, res) => {
    res.json(runner.editImpact(z.string().uuid().parse(req.params.id), z.string().uuid().parse(req.params.nodeId)));
  });
  app.post('/api/tasks/:id/edit-turn', route(async (req, res) => {
    const version = z.coerce.number().int().positive().optional().parse(req.query.version);
    res.json(await runner.editTurn(z.string().uuid().parse(req.params.id), req.body, version));
  }));
  app.post('/api/turns', route(async (req, res) => {
    res.json(await runner.start(req.body));
  }));
  app.post(
    '/api/graphs/:id/reset-thread',
    route(async (req, res) => {
      await runner.resetThread(z.string().uuid().parse(req.params.id));
      res.json({ ok: true });
    }),
  );
  app.post(
    '/api/tasks/:id/:action',
    route(async (req, res) => {
      if (req.params.action === 'end') {
        await runner.end(String(req.params.id));
        res.json({ ok: true });
        return;
      }
      const id = String(req.params.id),
        action = String(req.params.action);
      if (action === 'cancel') {
        await runner.cancel(id);
        res.json({ ok: true });
        return;
      }
      if (action !== 'decide' && action !== 'steer') {
        if (['adopt', 'discardAll', 'compareReview', 'raceReview', 'cancelCandidate', 'discussSynthesis'].includes(action))
          res.set('Cache-Control', 'no-store');
        res.json(await runner.action(id, action, req.body));
        return;
      }
      if (action === 'steer') {
        res.json(runner.steer(id, req.body));
        return;
      }
      const input = decision.parse(req.body);
      const key = runner.active(z.string().uuid().parse(id), input.node);
      const ok = runner.pool.decide(key, input.id, input.value);
      res.status(ok ? 200 : 409).json({ ok });
    }),
  );
  app.get('/api/artifacts', (req, res) =>
    res.json(
      db.prepare('SELECT id,nodeId,path,kind FROM artifacts WHERE nodeId=?').all(String(req.query.nodeId)),
    ),
  );
  app.get('/api/artifacts/:id', (req, res) => {
    const row = db.prepare('SELECT * FROM artifacts WHERE id=?').get(req.params.id);
    if (!row) {
      res.sendStatus(404);
      return;
    }
    const bytes = row.content ? Buffer.from(row.content as Uint8Array) : Buffer.alloc(0);
    if (
      !safe(bytes, runner.redactions) ||
      !safe(Buffer.from(String(row.path)), runner.redactions) ||
      !allowed(String(row.path))
    ) {
      res.sendStatus(403);
      return;
    }
    res.json({
      ...row,
      diff: redactAgentCallText(String(row.diff), runner.redactions),
      content: bytes.includes(0) ? '二进制文件' : bytes.toString(),
    });
  });
  function read(id: string, path: string) {
    const row = db.prepare('SELECT path FROM workspaces WHERE id=?').get(id);
    if (!row || workspace(String(row.path), root) !== row.path) throw Error('工作区无效');
    return file(String(row.path), path, runner.redactions);
  }
  function workingRoot(id: string, treeId: unknown) {
    const dir = scope(db, root, id);
    if (treeId === undefined) return dir;
    const t = runner.trees.get(z.string().uuid().parse(treeId));
    if (
      t.target !== dir ||
      !['active', 'conflict', 'preview_failed'].includes(t.status) ||
      realpathSync(t.path) !== t.path ||
      !db.prepare('SELECT 1 FROM task_graphs WHERE id=? AND workspaceId=?').get(t.graphId, id)
    )
      throw Error('分支归属错误');
    return t.path;
  }
  app.get('/api/workspaces/:id/git', (req, res) => {
    const dir = workingRoot(req.params.id, req.query.treeId);
    res.set('Cache-Control', 'no-store').json(gitStatus(dir, runner.redactions));
  });
  app.post(
    '/api/workspaces/:id/git/:action',
    route(async (req, res) => {
      const id = String(req.params.id),
        tree = z.string().uuid().optional().parse(req.query.treeId);
      workingRoot(id, tree);
      res.json(
        await runner.delivery(
          id,
          workingRoot(id, undefined),
          tree,
          z.enum(['stage', 'unstage', 'commit']).parse(req.params.action),
          req.body,
        ),
      );
    }),
  );
  app.get('/api/workspaces/:id/file', (req, res) => {
    const bytes = file(
      workingRoot(req.params.id, req.query.treeId),
      z.string().parse(req.query.path),
      runner.redactions,
    );
    if (bytes.includes(0)) throw Error('文件不可用');
    res.set('Cache-Control', 'no-store').json({ text: bytes.toString() });
  });
  app.get(
    '/api/workspaces/:id/tree',
    route(async (req, res) => {
      const dir = workingRoot(String(req.params.id), req.query.treeId);
      res.set('Cache-Control', 'no-store').json(await directoryTree(dir, runner.redactions));
    }),
  );
  app.get(
    '/api/workspaces/:id/diff',
    route(async (req, res) => {
      const id = String(req.params.id),
        dir = workingRoot(id, req.query.treeId);
      const secrets = runner.redactions;
      const result = await liveDiff(dir, secrets);
      res.set('Cache-Control', 'no-store');
      if (result) {
        res.json(result);
        return;
      }
      const graph = z.string().uuid().optional().parse(req.query.graphId);
      const node = z.string().uuid().optional().parse(req.query.nodeId);
      const rows =
        graph && !req.query.treeId
          ? db
              .prepare(
                `SELECT a.id,a.path,a.diff,a.kind FROM artifacts a JOIN task_nodes n ON a.nodeId=n.id JOIN task_graphs g ON n.graphId=g.id WHERE g.workspaceId=? AND g.id=? AND (? IS NULL OR n.id=?) ORDER BY a.rowid DESC LIMIT 32`,
              )
              .all(id, graph, node ?? null, node ?? null)
          : [];
      const files = rows.filter(
        (r) =>
          allowed(String(r.path)) &&
          safe(Buffer.from(String(r.path)), secrets) &&
          safe(Buffer.from(String(r.diff)), secrets),
      );
      res.json({ files, truncated: rows.length === 32 });
    }),
  );
  app.get('/api/projects/:workspace/conversation/runs/:node/files/*', (req, res) => {
    if (!res.locals.previewIsolatedOrigin) {
      res.sendStatus(403);
      return;
    }
    const path = String((req.params as Record<string, unknown>)[0]);
    const a = db
      .prepare(
        "SELECT a.content,a.kind,n.worktreeId,json_extract(n.detail,'$.race') AS race FROM task_nodes n JOIN task_graphs g ON g.id=n.graphId LEFT JOIN artifacts a ON a.nodeId=n.id AND a.path=? WHERE n.id=? AND g.workspaceId=?",
      )
      .get(path, req.params.node, req.params.workspace);
    if (
      !a ||
      !allowed(path) ||
      !(/\.(css|m?js|png|webp|jpe?g|svg|gif|woff2?|ico)$/i.test(path) || a.kind === 'html')
    ) {
      res.sendStatus(404);
      return;
    }
    const tree = runner.trees.list().find((t) => t.id === a.worktreeId);
    if (a.race && !tree) {
      res.sendStatus(404);
      return;
    }
    const bytes = a.content
      ? Buffer.from(a.content as Uint8Array)
      : tree
        ? file(tree.path, path, runner.redactions)
        : read(req.params.workspace, path);
    if (!safe(bytes, runner.redactions)) {
      res.sendStatus(403);
      return;
    }
    res.setHeader('Content-Security-Policy', frozenRunPreviewCsp(true));
    res.type(path.split('.').pop()!).send(bytes);
  });
  app.use('/api', (_, res) => res.sendStatus(404));
  app.use((_, res, next) => {
    if (remote) res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-src 'none'; form-action 'none'",
    );
    next();
  });
  const uiDist = fileURLToPath(new URL('../../ui/dist', import.meta.url));
  const uiIndex = existsSync(join(uiDist, 'index.html'))
    ? join(uiDist, 'index.html')
    : fileURLToPath(new URL('../../ui/index.html', import.meta.url));
  if (remote) {
    // about:srcdoc inherits the shell policy. Nonce only the preview scripts,
    // keeping external frame navigation and arbitrary shell inline code blocked.
    app.get(['/', '/pair'], (_req, res) => {
      const nonce = randomBytes(24).toString('base64');
      res.set('Content-Security-Policy', String(res.get('Content-Security-Policy')) +
        "; script-src 'self' 'nonce-" + nonce + "'; frame-ancestors 'none'");
      res.type('html').send(readFileSync(uiIndex, 'utf8')
        .replace('<script ', '<script nonce="' + nonce + '" '));
    });
  }
  app.use(express.static(uiDist));
  const errors: express.ErrorRequestHandler = (err, _req, res, _next) => {
    res.status(400).json({
      error: message(
        err instanceof z.ZodError || (remote && err instanceof SyntaxError)
          ? '参数错误'
          : err?.code
            ? '操作失败'
            : redactAgentCallText(String(err.message), runner.redactions),
        _req.headers['accept-language']?.startsWith('en') ? 'en-US' : 'zh-CN',
      ),
    });
  };
  app.use(errors);
  return { app, streams, hooks, verifier, revokeDevice };
}
