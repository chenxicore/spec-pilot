import { cliLaunch } from '../../../src/server/process/cli-launch.mjs';
import { signalTree } from '../../../src/server/process/process-tree.mjs';
// One isolated discovery per process. The shared reader spawns a detached CLI;
// notify the owner of that exact process group without changing the shared spawn.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { piList } from '../../core-runtime/src/pi';
import { subscribe } from 'node:diagnostics_channel';
import type { ChildProcess } from 'node:child_process';
import { runProcess } from '../../../src/services/provider-process';
import { isolatedProviderEnvironment } from '../../../src/server/process/execution-environment';
import { discoverProviderModels } from '../../../src/services/provider-models';

const [, , id, command] = process.argv;
if (!process.send || !['codex', 'antigravity', 'opencode', 'pi'].includes(id))
  throw Error('Invalid model probe');
// Shared discovery builds a second isolated environment. Forward only the parent-filtered
// proxy entries to this helper's exact command, never to unrelated children.
const launchFile = cliLaunch(command, []).file;
const proxies = Object.fromEntries(
  Object.entries(process.env).filter(([key]) =>
    /^(HTTP|HTTPS|ALL|NO)_PROXY$|^(http|https|all|no)_proxy$/.test(key),
  ),
);
if (id === 'codex' || id === 'opencode')
  subscribe('tracing:child_process.spawn:start', (event) => {
    const { options } = event as { options: { file: string; envPairs: string[] } };
    if (options.file === launchFile) {
      if (id === 'codex') {
        if (!process.env.CODEX_HOME) throw Error('Missing isolated Codex home');
        options.envPairs.push('CODEX_HOME=' + process.env.CODEX_HOME);
      }
      for (const [key, value] of Object.entries(proxies)) options.envPairs.push(key + '=' + value);
    }
  });
let group: number | undefined;
subscribe('child_process', (event) => {
  const child = (event as { process: ChildProcess }).process;
  child.once('spawn', () => {
    const isPiSandbox =
      id === 'pi' &&
      ((child.spawnfile === '/usr/bin/sandbox-exec' && child.spawnargs[3] === command) ||
        (process.platform === 'linux' &&
          /(?:^|\/)bwrap$/.test(child.spawnfile) &&
          child.spawnargs.indexOf('--') >= 0 &&
          child.spawnargs[child.spawnargs.indexOf('--') + 1] === command));
    if ((child.spawnfile !== launchFile && !isPiSandbox) || !child.pid) return;
    group = child.pid;
    process.send?.({ group });
  });
});
process.on('disconnect', () => {
  if (group)
    try {
      signalTree(group, 'SIGKILL');
    } catch {
      /* already gone */
    }
  process.exit(1);
});
// The shared model reader hard-codes 12s. AGY can take longer on a cold network.
async function agyModels() {
  const env = isolatedProviderEnvironment(process.env, proxies);
  const result = await runProcess(command, ['models'], process.cwd(), 16_000, undefined, env);
  if (result.code !== 0 || Buffer.byteLength(result.stdout) > 512 * 1024) return [];
  const rows = new Map<string, string>();
  for (const line of result.stdout.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/)) {
    const [key, ...parts] = line.trim().split('\t');
    if (key && parts.length) rows.set(key, parts.join(' '));
  }
  return Array.from(rows, ([id, label]) => ({ id, label })).slice(0, 200);
}
async function piModels() {
  // Pi extensions require OS isolation. This restriction is not a blanket CLI ban.
  if (process.platform !== 'darwin' && process.platform !== 'linux') return [];
  const cwd = join(process.cwd(), 'catalog');
  mkdirSync(cwd, { mode: 0o700 });
  const inv = piList(command, cwd);
  try {
    const r = await runProcess(inv.command, inv.args, cwd, 8000, undefined, inv.env);
    if (r.code !== 0 || Buffer.byteLength(r.stdout) > 512 * 1024) return [];
    const [header, ...rows] = r.stdout.trim().split(/\r?\n/);
    if (header.trim().split(/\s+/).join(' ') !== 'provider model context max-out thinking images') return [];
    const ids = new Set<string>();
    for (const row of rows) {
      const fields = row.trim().split(/\s+/);
      if (
        fields.length === 6 &&
        /^[\w.-]+$/.test(fields[0]) &&
        /^[\w][\w./-]*$/.test(fields[1]) &&
        fields.slice(4).every((x) => /^(yes|no)$/.test(x))
      )
        ids.add(fields[0] + '/' + fields[1]);
    }
    return Array.from(ids, (id) => ({ id, label: id.split('/').slice(1).join('/') })).slice(0, 200);
  } finally {
    inv.cleanup();
  }
}
const models =
  id === 'pi'
    ? await piModels().catch(() => [])
    : id === 'antigravity'
      ? await agyModels().catch(() => [])
      : (
          await discoverProviderModels({
            id: id as 'codex' | 'opencode',
            name: id,
            command,
            kind: 'cli',
            enabled: true,
            capabilities: [],
          })
        ).models;
process.send({ models }, () => process.exit(0));
