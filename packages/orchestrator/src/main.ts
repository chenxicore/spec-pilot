import { probeLinuxSandbox } from '@specpilot/core-runtime';
import { dataRoot } from './db';
import { hostPointerName, livePointer, publish } from './discovery';
import { startBridge, type BridgeOptions } from './index';

if (process.platform !== 'win32') process.umask(0o077);

function parseServeArgs(argv: string[]) {
  const opts: BridgeOptions = { mode: 'remote', host: '127.0.0.1', port: 4318 };
  const allowedHosts: string[] = [];
  const trustedProxies: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--serve' || arg === '--remote') continue;
    const next = argv[++i];
    if (!next || next.startsWith('-')) throw Error(`缺少参数值: ${arg}`);
    if (arg === '--port') {
      const port = Number(next);
      if (!Number.isInteger(port) || (port !== 0 && port < 1024) || port > 65535 || port === 4317)
        throw Error('端口无效（1024-65535，且不能为 4317）');
      opts.port = port;
    } else if (arg === '--host') {
      opts.host = next;
    } else if (arg === '--allowed-host') {
      allowedHosts.push(next);
    } else if (arg === '--trusted-proxy') {
      trustedProxies.push(next);
    } else if (arg === '--data-dir') {
      opts.directory = next;
    } else {
      throw Error(`未知参数: ${arg}`);
    }
  }
  if (allowedHosts.length) opts.allowedHosts = allowedHosts;
  if (trustedProxies.length) opts.trustedProxies = trustedProxies;
  return opts;
}

const serveMode = process.argv.includes('--serve');
if (serveMode && process.platform === 'linux') {
  const probe = probeLinuxSandbox();
  if (!probe.ok) {
    console.error(probe.detail);
    process.exit(1);
  }
}

const serveOptions = serveMode ? parseServeArgs(process.argv.slice(2)) : undefined;
const root = dataRoot(serveOptions?.directory);
if (livePointer(root, hostPointerName) || (serveMode && livePointer(root)))
  throw Error('该数据目录已有运行中的实例，请指定独立 --data-dir');
const bridge = await startBridge(serveOptions);
const removePointer = serveMode ? publish(root, bridge.config, hostPointerName) : undefined;
if (!serveMode) bridge.runner.events.on('open', (path) => console.log(JSON.stringify({ open: path })));
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  try {
    await bridge.close();
    removePointer?.();
    process.exit(0);
  } catch {
    console.error('Bridge 退净未确认');
    process.exitCode = 1;
  }
}
process.on('SIGTERM', close);
process.on('SIGINT', close);
if (!serveMode) {
  process.stdin.on('end', close).resume();
  console.log(JSON.stringify(bridge.config));
} else {
  console.log(
    JSON.stringify({
      ready: true,
      mode: bridge.mode,
      pid: bridge.config.pid,
      port: bridge.config.port,
      host: serveOptions?.host ?? '127.0.0.1',
    }),
  );
}
