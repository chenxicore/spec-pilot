import { setTimeout as wait } from 'node:timers/promises';
import { codexHome, codexSource } from './codex-home';
import { piInvocation, savePi } from './pi';
import { profile, isBuiltin } from './profiles';
import { isolateAcp, verifyLocal, probeBoundary } from './acp-host';
import type { McpServerConfig } from '../../../src/domain/project/types';
export function permitted(t: Turn): McpServerConfig[] {
  return t.mode === 'workspace-write' && t.roleId === 'execution' && profile(t.provider, t.local).matrix.mcp
    ? (t.mcpServers?.filter((c) => c.enabled) ?? [])
    : [];
}
export function nativeServers(t: Turn) {
  return permitted(t).map(({ id, command, args, env, url, transport, headers }) => {
    const pairs = (m?: Record<string, string>) =>
      Object.entries(m ?? {}).map(([name, value]) => ({ name, value }));
    const name = 'sp_' + id.replaceAll('-', '');
    return t.provider === 'antigravity'
      ? transport === 'stdio'
        ? { name, command, args: args ?? [], env: pairs(env) }
        : { name, type: transport, url, headers: pairs(headers) }
      : {
          name,
          value:
            transport === 'stdio' ? { command, args: args ?? [], env } : { type: transport, url, headers },
        };
  });
}
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  mkdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join, sep } from 'node:path';
import { providerAdapter } from '../../../src/services/provider-adapters';
import { managedWrite, managedCodex } from './managed-write';
import { isolatedProviderEnvironment } from '../../../src/server/process/execution-environment';
import {
  prepareClaudeSession,
  saveClaudeSession,
} from '../../../src/server/process/claude-workspace-session.mjs';
import {
  antigravityArchive,
  prepareAntigravitySession,
  saveAntigravitySession,
} from '../../../src/server/process/antigravity-workspace-session.mjs';
import { readOnlyInvocation } from '../../../src/server/process/read-only-invocation.mjs';
import { executable, codexEnvironment, type CatalogTools } from './providers';
import type { Turn } from './pool';

function wireFormat(provider: Turn['provider']) {
  return provider === 'codex'
    ? 'codex-app-server'
    : provider === 'claude'
      ? 'claude-control'
      : provider === 'pi'
        ? 'pi-rpc'
        : 'antigravity-acp';
}
function sessionBinding(t: Turn) {
  return JSON.stringify([
    t.taskGraphId,
    t.roleId,
    t.workingDir,
    t.provider,
    ...(t.provider === 'pi' ? [t.model ?? '', t.mode ?? 'workspace-write'] : []),
    ...(t.local ? [t.local.binding] : []),
    ...(t.slot || t.configHash ? [t.slot ?? '', t.configHash ?? ''] : []),
  ]);
}
export function prepare(root: string, t: Turn, secrets: string[], tools?: CatalogTools) {
  const { provider, workingDir: cwd, taskGraphId: projectId, roleId, archiveRef: source, sessionId: id } = t;
  const spec = profile(provider, t.local);
  if (t.local) {
    if (isBuiltin(provider)) throw Error('ACP Agent mismatch');
    verifyLocal(t.local);
  }
  if (t.model && !spec.matrix.modelSelection) throw Error('ACP 模型被拒绝');
  if (t.mode !== 'read-only' && !spec.matrix.workspaceWrite && !t.probe) throw Error('ACP 写权限未开启');
  const command =
    provider === 'pi' && tools
      ? tools.resolve('pi')
      : isBuiltin(provider)
        ? executable(provider)
        : spec.command;
  if (!command) throw Error('未找到本机 Agent');
  const transport = wireFormat(provider);
  const binding = sessionBinding(t);
  const record = { run: { projectId }, sessionBinding: binding, transport };
  const env = provider === 'codex' ? codexEnvironment() : isolatedProviderEnvironment();
  if (provider === 'pi' && tools) env.PATH = tools.path;
  const sourceHome = provider === 'codex' ? codexSource() : undefined;
  if (
    sourceHome &&
    (sourceHome === cwd ||
      sourceHome.startsWith(cwd + sep) ||
      (cwd.startsWith(sourceHome + sep) && t.mode !== 'read-only'))
  )
    throw Error('Codex profile overlaps workspace');
  const mode = t.mode ?? 'workspace-write';
  const claudeId = id ?? randomUUID();
  const input = {
    workspace: cwd,
    mode,
    imagePaths: [],
    prompt: '',
    model: t.model,
    reasoningEffort: t.reasoningEffort === 'xhigh' ? undefined : t.reasoningEffort,
    claudeControl: true,
    supportedFlags: ['--include-partial-messages', '--replay-user-messages'],
  };
  const args =
    provider === 'codex'
      ? ['app-server']
      : provider === 'claude'
        ? [...providerAdapter('claude').args(input), source ? '--resume' : '--session-id', claudeId]
        : provider === 'pi'
          ? []
          : spec.acp!.args(cwd);
  if (spec.strategy === 'once' && id) throw Error('ACP session/load unavailable');
  if (provider !== 'codex' && id && !source) throw Error('原生归档缺失，请新建线程');
  const scratchKey =
    provider === 'antigravity'
      ? source && id
        ? antigravityArchive(root, source, projectId, binding, id, secrets)?.scratchKey
        : randomUUID()
      : undefined;
  // Only built-ins with native read-only protocols can use this reduced boundary.
  // Custom ACP and Pi still require an OS sandbox.
  const windows = process.platform === 'win32';
  if (windows && !['codex', 'claude', 'antigravity'].includes(provider))
    throw Error('该 Agent 需要 OS 文件沙箱，Windows 主机不可用');
  const invocation =
    mode === 'read-only' && !windows
      ? readOnlyInvocation(command, args, cwd, env, scratchKey)
      : provider === 'codex'
        ? managedCodex(command, args, cwd, env, roleId === 'review' || roleId === 'thinking')
        : managedWrite(command, args, {
            cwd,
            env,
            network: 'provider',
            privateScratchKey: scratchKey,
          });
  if (provider === 'codex' && (windows || mode === 'workspace-write')) {
    try {
      const home = codexHome(mode === 'read-only' ? invocation.env.TMPDIR! : root);
      invocation.env.CODEX_HOME = home;
      invocation.env.CODEX_SQLITE_HOME = home;
    } catch (error) {
      invocation.cleanup();
      throw error;
    }
  }
  if (!windows && provider === 'codex' && mode === 'read-only') {
    // app-server also writes aliases and per-thread state outside sqlite_home.
    // Resolve the selected BYOS profile through read-only links, never copy credentials.
    const scratch = invocation.env.TMPDIR!;
    const home = join(scratch, 'codex');
    const profile = sourceHome!;
    try {
      mkdirSync(home, { mode: 0o700 });
      // Relative instruction files in config.toml are resolved under CODEX_HOME.
      const docs = existsSync(profile) ? readdirSync(profile).filter((name) => name.endsWith('.md')) : [];
      for (const name of ['auth.json', 'config.toml', 'rules', 'skills', ...docs]) {
        const source = join(profile, name);
        if (existsSync(source)) symlinkSync(source, join(home, name));
      }
    } catch (error) {
      invocation.cleanup();
      throw error;
    }
    invocation.env.CODEX_HOME = home;
    invocation.env.CODEX_SQLITE_HOME = scratch;
    // The OS wrapper has its own flags. Insert Codex options directly before its subcommand.
    invocation.args.splice(
      invocation.args.length - 1,
      0,
      '-c',
      'sqlite_home=' + JSON.stringify(scratch),
      '-c',
      'log_dir=' + JSON.stringify(scratch),
    );
  }
  if (spec.driver === 'acp' && spec.strategy !== 'archive') {
    try {
      const ref = isolateAcp(invocation, root, cwd, t.local, source);
      if (t.probe) probeBoundary(invocation, cwd, mode === 'workspace-write', args.length);
      return { invocation, ...archiveSession(root, t, secrets, { claudeId, data: '', scratchKey: ref }) };
    } catch (error) {
      invocation.cleanup();
      throw error;
    }
  }
  const directory = join(root, 'staging');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  let data = '';
  try {
    if (provider === 'pi') data = piInvocation(invocation, t, root, binding, claudeId, secrets);
    if (provider === 'antigravity')
      data = prepareAntigravitySession({ id, source }, directory, cwd, invocation, record, secrets);
    if (provider === 'claude' && permitted(t).length) {
      const config = join(invocation.env.TMPDIR!, 'mcp-' + randomUUID() + '.json');
      const i = invocation.args.indexOf('--mcp-config');
      if (i < 0) throw Error('MCP 配置不可用');
      writeFileSync(
        config,
        JSON.stringify({
          mcpServers: Object.fromEntries(
            nativeServers(t).map((s) => [s.name, 'value' in s ? s.value : undefined]),
          ),
        }),
        { flag: 'wx', mode: 0o600 },
      );
      invocation.args[i + 1] = config;
    }
    if (provider === 'claude')
      data = prepareClaudeSession({ id: claudeId, source }, directory, cwd, invocation.env, record, secrets);
  } catch (error) {
    invocation.cleanup();
    throw error;
  }
  return { invocation, ...archiveSession(root, t, secrets, { claudeId, data, scratchKey }) };
}
// The shared saver validates each file separately. A warm CLI is still alive:
// fence the entire DB/WAL pair against checkpoint, rotation or replacement.
function databaseStamp(data: string, id: string) {
  if (!/^[a-f0-9-]{36}$/i.test(id)) throw Error('AGY 会话标识无效');
  const db = join(data, 'conversations', id + '.db');
  if (realpathSync(db) !== db) throw Error('AGY 会话目录无效');
  return [db, db + '-wal']
    .map((file) => {
      const s = lstatSync(file, { bigint: true, throwIfNoEntry: false });
      if (!s && file !== db) return '-';
      if (!s?.isFile() || s.nlink !== 1n) throw Error('AGY 会话文件无效');
      return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');
    })
    .join('/');
}

export function archiveSession(
  root: string,
  t: Turn,
  secrets: string[],
  state: { claudeId: string; data: string; scratchKey?: string },
) {
  const { claudeId, data, scratchKey } = state;
  const { provider, taskGraphId: projectId, roleId, workingDir: cwd } = t;
  const transport = wireFormat(provider);
  const record = {
    run: { projectId },
    sessionBinding: sessionBinding(t),
    transport,
  };
  return {
    state,
    transport,
    claudeId,
    async archive(sessionId: string, cancelled: () => boolean) {
      if (provider === 'codex') return;
      if (provider === 'pi') return savePi(root, data, sessionId, cwd, sessionBinding(t), secrets);
      if (provider !== 'antigravity' && provider !== 'claude') return scratchKey;
      const agy = provider === 'antigravity';
      for (const delay of agy ? [0, 50, 100] : [0]) {
        if (delay) await wait(delay);
        if (cancelled()) return;
        const runToken = randomUUID();
        const path = join(root, runToken);
        let staged = false;
        try {
          mkdirSync(path, { mode: 0o700 });
          staged = true;
          if (agy) {
            const before = databaseStamp(data, sessionId);
            const valid = saveAntigravitySession(data, path, sessionId, secrets, scratchKey);
            // Only retry a moving DB/WAL pair, never relax validation on a stable rejection.
            if (before !== databaseStamp(data, sessionId)) continue;
            if (!valid) return;
          } else if (!saveClaudeSession(data, path, sessionId, secrets)) {
            throw Error('Claude 快照无效');
          }
          writeFileSync(
            join(path, 'record.tmp'),
            JSON.stringify({
              ...record,
              runToken,
              status: 'exited',
              result: { sessionId, code: 0, reason: 'exit' },
            }),
            { mode: 0o600, flag: 'wx' },
          );
          renameSync(join(path, 'record.tmp'), join(path, 'record.json'));
          staged = false;
          return runToken;
        } catch (error) {
          if (!agy) throw Error('私有会话归档校验失败');
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return;
        } finally {
          if (staged) rmSync(path, { recursive: true, force: true });
        }
      }
    },
  } as const;
}
