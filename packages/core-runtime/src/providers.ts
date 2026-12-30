/// <reference path="./semver.d.ts" />
import { drainWindowsTree, signalTree } from '../../../src/server/process/process-tree.mjs';
import { cliLaunch, findExecutable } from '../../../src/server/process/cli-launch.mjs';
import { codexHome } from './codex-home';
import { valid, gt } from 'semver';
import { interactionSafe } from '../../../src/server/process/workspace-interaction.mjs';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { channel } from 'node:diagnostics_channel';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn, spawnSync } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import { providerAdapter } from '../../../src/services/provider-adapters';
import { isolatedProviderEnvironment } from '../../../src/server/process/execution-environment';

export function buildCleanPrompt(
  text: string,
  pointers: { paths?: string[]; rollback?: boolean; anchor?: string } = {},
) {
  const lines = [...new Set(pointers.paths?.filter((p) => p.trim()))].map((p) => '附件 ' + JSON.stringify(p));
  if (pointers.rollback) lines.push('已回滚，以当前工作区为准。');
  if (pointers.anchor?.trim()) lines.push('锁定 ' + JSON.stringify(pointers.anchor));
  const block = lines.length ? '\n\n' + lines.join('\n') : '';
  if (block.length > 400) throw Error('指针超过 400 字，请减少附件或缩短路径');
  return text + block;
}

import { profiles, builtins, type Builtin as Provider } from './profiles';
export function executable(id: Provider) {
  return findExecutable(profiles[id].command);
}
export { findExecutable };
// Status may be written to stderr and include a masked key. Never return the output.
export function codexLoginState(result?: {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}): 'unknown' | 'signedIn' | 'signedOut' {
  if (!result || result.error || result.status === null) return 'unknown';
  const lines = stripVTControlCharacters(result.stdout + '\n' + result.stderr);
  if (/^\s*not logged in\b/im.test(lines)) return 'signedOut';
  if (result.status === 0 && /^\s*(?:logged in|API key configured)\b/im.test(lines)) return 'signedIn';
  return 'unknown';
}

export type CatalogTools = { path: string; resolve: (command: string) => string | undefined };
// A version launcher can exit before its children close the inherited pipes.
const probeExit = channel('specpilot.catalog.exit');
async function inspect(file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeout: number) {
  const grouped = process.platform !== 'win32';
  const cli = cliLaunch(file, args);
  const child = spawn(cli.file, cli.args, { cwd, env, windowsHide: true, windowsVerbatimArguments: cli.windowsVerbatimArguments, detached: grouped, stdio: ['ignore', 'pipe', 'pipe'] });
  const group = child.pid;
  let stdout = '',
    stderr = '',
    bytes = 0,
    failed = false;
  function kill() {
    try {
      if (group) signalTree(group, 'SIGKILL');
      else child.kill('SIGKILL');
    } catch (e) {
      // Darwin can briefly return EPERM for a group containing only exiting processes.
      // Never throw from an event handler; the post-close check still requires ESRCH.
      if (!['ESRCH', 'EPERM'].includes((e as NodeJS.ErrnoException).code ?? '')) failed = true;
    }
  }
  function stop() {
    failed = true;
    kill();
    child.stdout.destroy();
    child.stderr.destroy();
  }
  function collect(chunk: Buffer) {
    bytes += chunk.length;
    if (bytes > 65536 && !failed) stop();
    return failed ? '' : chunk.toString();
  }
  child.stdout.on('data', (buf) => {
    stdout += collect(buf);
  });
  child.stderr.on('data', (buf) => {
    stderr += collect(buf);
  });
  const timer = setTimeout(stop, timeout);
  const status = await new Promise<number | null>((done) => {
    child.once('error', () => done(null));
    if (grouped) child.once('exit', kill);
    child.once('close', done);
  });
  clearTimeout(timer);
  if (group && !grouped) await drainWindowsTree(group);
  else if (group) {
    for (let i = 0; ; i++) {
      try {
        signalTree(group, 0);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ESRCH') break;
        if ((e as NodeJS.ErrnoException).code !== 'EPERM') throw e;
      }
      if (i === 50) throw Error('CLI probe still active');
      await delay(20);
    }
    probeExit.publish({ file, group: -group });
  }
  return { status: failed ? null : status, stdout, stderr };
}

export async function probeLocalProviders(directory: string, tools?: CatalogTools) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return Promise.all(
    builtins.map(async (id) => {
      const path = tools ? tools.resolve(profiles[id].command) : executable(id);
      let probeHome: string | undefined;
      let loginLinkDenied = false;
      if (id === 'codex' && path) {
        try { probeHome = codexHome(directory, false); }
        catch (error) {
          if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
          // Missing symlink privilege must not disable unrelated Agents or copy login data.
          loginLinkDenied = true;
        }
      }
      const read = (args: string[]) =>
        path && !loginLinkDenied
          ? inspect(
              path,
              args,
              directory,
              {
                ...isolatedProviderEnvironment(process.env, { CODEX_HOME: probeHome }),
                PATH: tools?.path ?? process.env.PATH,
              },
              2200,
            )
          : undefined;
      const [probe, login] = await Promise.all([
        read(['--version']),
        id === 'codex'
          ? read(['login', 'status'])
          : id === 'claude'
            ? read(['auth', 'status', '--json'])
            : undefined,
      ]);
      const version =
        probe?.status === 0
          ? String(probe.stdout).match(/\b\d{1,4}\.\d{1,5}(?:\.\d{1,6})?(?:-[\w.-]{1,48})?\b/)?.[0]
          : undefined;
      let auth: 'unknown' | 'signedIn' | 'signedOut' = 'unknown';
      if (path && id === 'codex') auth = codexLoginState(login);
      if (path && id === 'claude') {
        try {
          const data = JSON.parse(login?.stdout ?? '');
          if (typeof data.loggedIn === 'boolean') auth = data.loggedIn ? 'signedIn' : 'signedOut';
        } catch {
          /* Unsupported status output */
        }
      }
      const available = probe?.status === 0;
      return {
        id,
        path: path && interactionSafe(path) ? path : undefined,
        auth,
        version,
        executable: !!path,
        ...(loginLinkDenied ? { loginLinkDenied: true } : {}),
        available,
        flags: [] as string[],
        name: profiles[id].name,
        driver: profiles[id].driver,
        matrix: profiles[id].matrix,
        capabilities: {
          ...providerAdapter(id).capabilities,
          ...(id === 'pi' ? { resumableSession: true, readOnlyPolicy: 'os-sandbox' } : {}),
          ...(id === 'opencode' ? { transport: 'acp', outputFormat: 'ACP', resumableSession: true } : {}),
        },
        selectable:
          available &&
          auth !== 'signedOut' &&
          (id !== 'pi' || ['darwin', 'linux'].includes(process.platform)) &&
          (id !== 'opencode' || ['darwin', 'linux'].includes(process.platform)),
      };
    }),
  );
}

export type CatalogEntry = Readonly<{
  id: string;
  name: string;
  command: string;
  dual?: boolean;
  npm?: string;
  guide?: string;
  env?: Readonly<Record<string, string>>;
}>;
const claudePackage = '@anthropic-ai/claude-code';
// Only entries with a known package have an executable installation action.
export const agentCatalog: readonly CatalogEntry[] = Object.freeze(
  [
    {
      id: 'codex',
      name: 'Codex',
      command: 'codex',
      dual: true,
      npm: '@openai/codex',
      guide: 'https://developers.openai.com/codex/cli/',
    },
    {
      id: 'claude',
      name: 'Claude',
      command: 'claude',
      dual: true,
      npm: claudePackage,
      guide: 'https://code.claude.com/docs/en/setup',
    },
    {
      id: 'antigravity',
      name: 'Antigravity',
      command: 'agy',
      dual: true,
      guide: 'https://antigravity.google/',
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      command: 'opencode',
      dual: true,
      npm: 'opencode-ai',
      guide: 'https://opencode.ai/docs/',
    },
    {
      id: 'claude-teams',
      name: 'Claude Agent Teams',
      command: 'claude',
      env: Object.freeze({ CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1' }),
      npm: claudePackage,
      guide: 'https://code.claude.com/docs/en/agent-teams',
    },
    {
      id: 'gemini',
      name: 'Gemini CLI',
      command: 'gemini',
      npm: '@google/gemini-cli',
      guide: 'https://github.com/google-gemini/gemini-cli',
    },
    {
      id: 'copilot',
      name: 'GitHub Copilot',
      command: 'copilot',
      npm: '@github/copilot',
      guide: 'https://github.com/github/copilot-cli',
    },
    { id: 'grok', name: 'Grok', command: 'grok', guide: 'https://docs.x.ai/' },
    {
      id: 'qwen',
      name: 'Qwen Code',
      command: 'qwen',
      npm: '@qwen-code/qwen-code',
      guide: 'https://github.com/QwenLM/qwen-code',
    },
    { id: 'kiro', name: 'Kiro', command: 'kiro', guide: 'https://kiro.dev/cli/' },
    { id: 'aider', name: 'Aider', command: 'aider', guide: 'https://aider.chat/docs/install.html' },
    {
      id: 'goose',
      name: 'Goose',
      command: 'goose',
      guide: 'https://block.github.io/goose/docs/getting-started/installation/',
    },
    { id: 'trae', name: 'Trae', command: 'trae', guide: 'https://www.trae.ai/' },
    { id: 'mcode', name: 'MiniMax Code', command: 'mcode', guide: 'https://platform.minimax.io/' },
    { id: 'mimo', name: 'MiMo Code', command: 'mimo', guide: 'https://mimo.xiaomi.com/' },
    {
      id: 'droid',
      name: 'Factory Droid',
      command: 'droid',
      guide: 'https://docs.factory.ai/cli/getting-started/quickstart',
    },
    {
      id: 'auggie',
      name: 'Auggie',
      command: 'auggie',
      npm: '@augmentcode/auggie',
      guide: 'https://docs.augmentcode.com/cli/overview',
    },
    { id: 'amp', name: 'Amp', command: 'amp', guide: 'https://ampcode.com/manual' },
    {
      id: 'openclaude',
      name: 'OpenClaude',
      command: 'openclaude',
      guide: 'https://github.com/Gitlawb/openclaude',
    },
    { id: 'pi', name: 'Pi', command: 'pi', dual: true, guide: 'https://pi.dev/' },
    { id: 'zcode', name: 'ZCode', command: 'zcode', guide: 'https://zcode.z.ai/' },
    { id: 'opencode2', name: 'OpenCode 2', command: 'opencode2', guide: 'https://opencode.ai/terminal' },
    { id: 'ante', name: 'Ante', command: 'ante' },
    {
      id: 'cursor-agent',
      name: 'Cursor Agent',
      command: 'cursor-agent',
      guide: 'https://cursor.com/cli',
    },
    { id: 'cline', name: 'Cline', command: 'cline', guide: 'https://docs.cline.bot/usage/cli-overview' },
    { id: 'kimi', name: 'Kimi CLI', command: 'kimi', guide: 'https://moonshotai.github.io/kimi-cli/' },
    { id: 'crush', name: 'Crush', command: 'crush', guide: 'https://github.com/charmbracelet/crush' },
    { id: 'vibe', name: 'Mistral Vibe', command: 'vibe', guide: 'https://github.com/mistralai/mistral-vibe' },
    { id: 'iflow', name: 'iFlow CLI', command: 'iflow', guide: 'https://cli.iflow.cn/' },
    {
      id: 'codebuddy',
      name: 'CodeBuddy',
      command: 'codebuddy',
      guide: 'https://www.codebuddy.ai/docs/cli/overview',
    },
    { id: 'qoder', name: 'Qoder', command: 'qoder', guide: 'https://docs.qoder.com/cli/installation' },
    {
      id: 'cody',
      name: 'Sourcegraph Cody',
      command: 'cody',
      guide: 'https://sourcegraph.com/docs/cody/clients/install-cli',
    },
    { id: 'continue', name: 'Continue CLI', command: 'cn', guide: 'https://docs.continue.dev/' },
  ].map((entry) => Object.freeze(entry)),
);
export function catalogEntry(id: string) {
  const item = agentCatalog.find((a) => a.id === id);
  if (!item) throw Error('Unknown catalog agent');
  return item;
}
export function packageCommand(id: string, action: 'install' | 'update') {
  const { npm } = catalogEntry(id);
  return npm ? ['npm', 'install', '-g', npm + (action === 'update' ? '@latest' : '')] : undefined;
}
export async function probeCliProviders(
  directory: string,
  dual: ReturnType<typeof probeLocalProviders>,
  tools?: CatalogTools,
  justInstalled?: string,
) {
  return Promise.all(
    agentCatalog
      .filter((c) => !c.dual)
      .map(async (c) => {
        const shared = builtins.some((id) => profiles[id].command === c.command)
          ? (await dual).find((d) => profiles[d.id].command === c.command)
          : undefined;
        const path = shared ? shared.path : (tools?.resolve ?? findExecutable)(c.command);
        let version = shared?.version;
        if (path && !shared) {
          const home = mkdtempSync(join(directory, 'cli-'));
          let drained = false;
          try {
            const probe = await inspect(
              path,
              ['--version'],
              home,
              {
                PATH: tools?.path ?? process.env.PATH, HOME: home, TMPDIR: home,
                ...(process.platform === 'win32' ? {
                  SystemRoot: process.env.SystemRoot, USERPROFILE: home, TMP: home, TEMP: home,
                  NoDefaultCurrentDirectoryInExePath: '1',
                } : {}),
              },
              // First launch after an explicit install can incur an OS security scan.
              c.id === justInstalled ? 1800 : 900,
            );
            drained = true; // inspect confirms group exit even on timeout.
            if (probe.status === 0)
              version = (probe.stdout + probe.stderr).match(
                /\b\d{1,4}\.\d{1,5}(?:\.\d{1,6})?(?:-[\w.-]{1,48})?\b/,
              )?.[0];
          } finally {
            if (drained) rmSync(home, { recursive: true, force: true });
          }
        }
        return {
          id: c.id,
          name: c.name,
          path: path && interactionSafe(path) ? path : undefined,
          version,
          executable: !!path,
          available: !!path,
          auth: shared?.auth ?? 'unknown',
          selectable: false,
          driver: 'cli',
          matrix: {},
          capabilities: { transport: 'pty', resumableSession: false, outputFormat: 'terminal' },
        };
      }),
  );
}
export async function providerUpdates(
  installed: { id: string; version?: string; path?: string }[],
  request = fetch,
  includeCli = false,
) {
  const signal = AbortSignal.timeout(4200);
  return Promise.all(
    agentCatalog
      .filter((c) => c.dual || (includeCli && installed.some((i) => i.id === c.id && i.path)))
      .map(async ({ id, npm: pkg }) => {
        const cli = installed.find((p) => p.id === id);
        const currentVersion = cli?.version ?? null;
        const upgradeCommand = packageCommand(id, 'update')?.join(' ') ?? null;
        const base = { id, currentVersion, upgradeCommand, latestVersion: null, updateAvailable: false };
        if (!pkg) return { ...base, status: 'manual' };
        try {
          const res = await request(`https://registry.npmjs.org/${encodeURIComponent(pkg)}/latest`, {
            redirect: 'error',
            signal,
          });
          if (!res.ok) throw Error();
          const { version } = await res.json();
          const latestVersion = typeof version === 'string' && valid(version);
          if (!latestVersion) throw Error();
          if (!currentVersion || !valid(currentVersion)) return { ...base, latestVersion, status: 'unknown' };
          const updateAvailable = gt(latestVersion, currentVersion);
          return {
            ...base,
            latestVersion,
            updateAvailable,
            status: updateAvailable ? 'available' : 'current',
          };
        } catch {
          return { ...base, status: 'offline' };
        }
      }),
  );
}
// Let Codex resolve ~/.codex itself unless the user selected a custom profile.
export function codexEnvironment() {
  return isolatedProviderEnvironment(process.env, { CODEX_HOME: process.env.CODEX_HOME || undefined });
}
export function automaticProvider(control: string, enabled: (p: Provider) => boolean = () => true) {
  const codex = executable('codex');
  if (codex && enabled('codex')) {
    mkdirSync(control, { recursive: true, mode: 0o700 });
    const cli = cliLaunch(codex, ['login', 'status']);
    const result = spawnSync(cli.file, cli.args, {
      windowsHide: true, windowsVerbatimArguments: cli.windowsVerbatimArguments,
      cwd: control,
      timeout: 1500,
      maxBuffer: 65536,
      encoding: 'utf8',
      env: isolatedProviderEnvironment(process.env, { CODEX_HOME: codexHome(control, false) }),
    });
    if (result.status === 0 && !/not logged in/i.test(String(result.stdout) + String(result.stderr)))
      return 'codex';
  }
  return (['antigravity', 'claude'] as const).find((p) => enabled(p) && executable(p));
}
