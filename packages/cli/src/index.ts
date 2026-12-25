import { request, type IncomingMessage } from 'node:http';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { database, dataRoot, protect } from '../../orchestrator/src/db';
import { workspace } from '../../orchestrator/src/files';
import { hostPointerName, livePointer as live, type Pointer } from '../../orchestrator/src/discovery';
import { bounded, maxBytes, registerWorkspace } from '../../orchestrator/src/control';
import { listWebhooks, removeWebhook } from '../../orchestrator/src/notify';
import { createPairingCode, listDevices, revokeDevice } from '../../orchestrator/src/remote-boundary';

function directory(path: string, root: string) {
  const abs = resolve(path);
  protect(abs);
  return workspace(abs, root);
}
function parse(argv: string[], root: string) {
  const args = argv.filter((s) => s !== '--json');
  const command = args.shift();
  if (command === '.' || command === 'open') {
    if (args.length > (command === '.' ? 0 : 1) || args[0]?.startsWith('-')) throw Error('目录参数无效');
    const path = directory(args[0] ?? '.', root);
    bounded({ path }, []);
    return { action: 'open', body: { path } };
  }
  if (command === 'status' && !args.length) return { action: command, body: {} };
  if (command === 'mailbox' && args.length === 2 && args[0] === '--graph' && /^[a-f0-9-]{36}$/i.test(args[1]))
    return { action: command, body: { graph: args[1] } };
  if (command !== 'context' && command !== 'verify') throw Error('命令无效');
  const body: { workspace?: string; graph?: string } = {};
  while (args.length) {
    const flag = args.shift(),
      value = args.shift();
    if (!value || value.startsWith('-')) throw Error('缺少参数');
    if (flag === '--workspace' && !body.workspace) body.workspace = directory(value, root);
    else if (flag === '--graph' && !body.graph && /^[a-f0-9-]{36}$/.test(value)) body.graph = value;
    else throw Error('参数无效');
  }
  if (!body.workspace && !body.graph) body.workspace = directory('.', root);
  return { action: command, body };
}
async function launch() {
  const packaged = import.meta.url.endsWith('/Contents/Resources/app/cli/dist/index.mjs');
  const app = new URL(packaged ? '../../../../MacOS/' : '../../desktop/', import.meta.url);
  const binary = packaged
    ? fileURLToPath(new URL('SpecPilot', app))
    : (createRequire(new URL('package.json', app))('electron') as string);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(binary, packaged ? [] : ['.'], { cwd: app, env, stdio: 'ignore', detached: true });
  await new Promise<void>((ok, fail) => {
    child.once('error', fail);
    child.once('spawn', ok);
  });
  child.unref();
}
async function serve(args: string[]) {
  const source = import.meta.url.endsWith('.ts');
  const main = new URL(source ? '../../orchestrator/src/main.ts' : '../../orchestrator/dist/main.mjs', import.meta.url);
  const loader = source ? ['--import', import.meta.resolve('tsx/esm')] : [];
  const child = spawn(process.execPath, [...loader, fileURLToPath(main), '--serve', ...args], {
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const term = () => child.kill('SIGTERM');
  const interrupt = () => child.kill('SIGINT');
  process.on('SIGTERM', term);
  process.on('SIGINT', interrupt);
  try {
    await new Promise<void>((ok, fail) => {
      child.once('error', fail);
      child.once('exit', (code) => code === 0 ? ok() : fail(Error('主机异常退出')));
    });
  } finally {
    process.off('SIGTERM', term);
    process.off('SIGINT', interrupt);
  }
}

function management(argv: string[]) {
  const [command, ...args] = argv;
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: {
      'data-dir': { type: 'string' }, json: { type: 'boolean' },
      scope: { type: 'string' }, ttl: { type: 'string' },
      ...(command === 'webhooks' ? {
        name: { type: 'string' as const }, kind: { type: 'string' as const }, url: { type: 'string' as const },
        secret: { type: 'string' as const }, 'chat-id': { type: 'string' as const },
        'public-base-url': { type: 'string' as const }, events: { type: 'string' as const },
      } : {}),
    },
  });
  if (command !== 'pair' && (values.scope !== undefined || values.ttl !== undefined)) throw Error('参数无效');
  const root = dataRoot(values['data-dir']);
  const host = live(root, hostPointerName);
  function offline<T>(run: (db: ReturnType<typeof database>) => T) {
    const db = database(root);
    try {
      return run(db);
    } finally {
      db.close();
    }
  }
  const [verb, value] = positionals;
  if (command === 'pair' && !positionals.length) {
    const scope = values.scope ?? 'operator';
    const ttlSec = Number(values.ttl ?? 300);
    if (scope !== 'admin' && scope !== 'operator') throw Error('权限无效');
    if (!Number.isInteger(ttlSec) || ttlSec < 30 || ttlSec > 3600) throw Error('有效期无效');
    return host ? call(host, 'pair', { scope, ttlSec }) : offline(db => createPairingCode(db, { scope, ttlSec }));
  }
  if (command === 'webhooks') {
    if (verb === 'list' && positionals.length === 1)
      return host ? call(host, 'webhooks/list', {}) : offline(db => ({ webhooks: listWebhooks(db) }));
    if ((verb === 'remove' || verb === 'test') && positionals.length === 2) {
      if (host) return call(host, 'webhooks/' + verb, { id: value });
      if (verb === 'remove') return offline(db => removeWebhook(db, value));
    }
    if (verb === 'add' && positionals.length === 1 && host)
      return call(host, 'webhooks/add', {
        name: values.name, kind: values.kind ?? 'generic', url: values.url ?? process.env.SPECPILOT_WEBHOOK_URL,
        secret: values.secret ?? process.env.SPECPILOT_WEBHOOK_SECRET, chatId: values['chat-id'],
        publicBaseUrl: values['public-base-url'], events: values.events ? String(values.events).split(',') : undefined,
      });
    throw Error('请检查主机连接及 Webhook 参数');
  }
  if (command === 'devices') {
    if (verb === 'list' && positionals.length === 1)
      return host ? call(host, 'devices', {}) : offline(db => ({ devices: listDevices(db) }));
    if (verb === 'revoke' && positionals.length === 2 && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value))
      return host ? call(host, 'revoke', { id: value }) : offline(db => ({ revoked: revokeDevice(db, value) }));
  }
  if (command === 'workspace' && verb === 'add' && positionals.length === 2) {
    const path = directory(value, root);
    bounded({ path }, []);
    const pointer = host ?? live(root);
    if (pointer) return call(pointer, 'open', { path });
    return offline(db => ({ opened: true, path, workspaceId: registerWorkspace(db, root, path).id }));
  }
  throw Error('命令无效');
}

export async function execute(argv: string[], start = launch) {
  if (argv[0] === 'serve') return serve(argv.slice(1));
  if (['pair', 'devices', 'workspace', 'webhooks'].includes(argv[0])) return management(argv);
  const root = dataRoot();
  const { action, body } = parse(argv, root);
  let config = live(root);
  if (!config && action === 'open') {
    await start();
    for (let i = 0; i < 100 && !config; i++) {
      await delay(100);
      config = live(root);
    }
  }
  if (!config) {
    if (action === 'status') return { online: false };
    throw Error('桌面未启动');
  }
  return call(config, action, body);
}
async function call(config: Pointer, action: string, body: object) {
  const { token, port, pid } = config;
  const payload = action === 'webhooks/add' ? JSON.stringify(body) : bounded(body, [token]);
  if (Buffer.byteLength(payload) > maxBytes || payload.includes(token)) throw Error('参数无效');
  // One loopback request per CLI process. Avoid fetch's cold startup cost;
  // never use a proxy, follow a redirect, or buffer an unbounded response.
  const res = await new Promise<IncomingMessage>((accept, reject) => {
    request(
      {
        hostname: '127.0.0.1',
        port,
        path: '/api/cli/' + action,
        method: 'POST',
        agent: false,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(action === 'verify' ? 70000 : 6000),
      },
      accept,
    )
      .once('error', reject)
      .end(payload);
  });
  if (res.statusCode !== 200) {
    res.destroy();
    throw Error('Bridge 拒绝操作');
  }
  let size = 0;
  const buffers: Buffer[] = [];
  for await (const chunk of res) {
    if ((size += chunk.length) > maxBytes) throw Error('超过 1 MiB');
    buffers.push(chunk);
  }
  const result = JSON.parse(Buffer.concat(buffers).toString());
  if (!result || typeof result !== 'object' || (action === 'status' && result.pid !== pid))
    throw Error('服务身份异常');
  bounded(result, [token]);
  return result;
}
