import { createHash, randomUUID } from 'node:crypto';
import { accessSync, constants, existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import type { Invocation } from './channel';
import type { LocalAgent } from './profiles';
import { findBwrap } from './managed-write';
import { interactionSafe } from '../../../src/server/process/workspace-interaction.mjs';

export function safeLinuxPath(rawPath = process.env.PATH || '') {
  const base = ['/usr/local/bin', '/usr/bin', '/bin'];
  const extra = rawPath
    .split(delimiter)
    .filter((entry) => entry && isAbsolute(entry) && !/[\x00-\x1f]/.test(entry));
  return [...new Set([...extra, ...base])].join(delimiter);
}
export function digest(value: string | Buffer) {
  return createHash('sha256').update(value).digest('hex');
}
export function identity(command: string, argv: string[], env: Record<string, string>) {
  const bad = () => {
    throw Error('ACP 配置不受信任');
  };
  if (
    !isAbsolute(command) ||
    realpathSync(command) !== command ||
    /[\x00-\x1f]/.test(command) ||
    !statSync(command).isFile() ||
    /^(?:(?:ba|da|z|fi|k|c|tc)?sh|cmd|pwsh|powershell|npm|pnpm|yarn|npx|bunx?|uvx?|env|xargs|node|deno|python[\d.]*|perl|ruby|osascript|sudo|open)(?:\.exe)?$/i.test(
      basename(command),
    )
  )
    bad();
  accessSync(command, constants.X_OK);
  if (
    !Array.isArray(argv) ||
    argv.length > 32 ||
    argv.some(
      (s) =>
        typeof s !== 'string' ||
        s.length > 512 ||
        /[\x00-\x1f;&|`$<>]/.test(s) ||
        /^(?:-c|-e|--eval|--command|npx|uvx|sh)(?:$|[= ])/i.test(s),
    )
  )
    bad();
  for (const [key, val] of Object.entries(env))
    if (
      !/^[A-Z_][A-Z_0-9]{0,63}$/.test(key) ||
      /^(?:(?:PATH|HOME|TMPDIR|TMP|TEMP|NODE_PATH|NODE_OPTIONS|CODEX_HOME|BASH_ENV|ENV|SHELL|IFS|ZDOTDIR|SSH_AUTH_SOCK)$|DYLD_|LD_|ELECTRON_|SP_|SPECPILOT_|XDG_|PYTHON|RUBY|PERL)/.test(
        key,
      ) ||
      typeof val !== 'string' ||
      val.length < 4 ||
      val.length > 4096 ||
      /[\x00-\x1f]/.test(val)
    )
      bad();
  if (!interactionSafe([command, argv, Object.keys(env)], Object.values(env), 20000)) bad();
  const executable = readFileSync(command);
  const header = executable.subarray(0, 512).toString().split('\n', 1)[0];
  if (
    header.startsWith('#!') &&
    /(?:^#!\s*|[\s/])(?:(?:ba|da|z|fi|k|c|tc)?sh|npx|uvx|pwsh|powershell)(?:\s|$)/i.test(header)
  )
    bad();
  const sha256 = digest(executable);
  return { sha256, binding: digest(JSON.stringify([command, argv, env, sha256])) };
}
export function verifyLocal(a: Pick<LocalAgent, 'command' | 'argv' | 'env' | 'sha256' | 'binding'>) {
  const actual = identity(a.command, a.argv, a.env);
  if (actual.sha256 !== a.sha256 || actual.binding !== a.binding)
    throw Error('ACP 可执行文件或配置已变化，请重新确认信任');
}
// Tighten the shared OS invocation, never replace it with an unsandboxed command.
export function isolateAcp(
  inv: Invocation,
  root: string,
  cwd: string,
  local?: LocalAgent,
  previous?: string,
) {
  const scratch = inv.env.TMPDIR!;
  const ref = local ? undefined : (previous ?? randomUUID());
  if (ref && !/^[a-f0-9-]{36}$/.test(ref)) throw Error('ACP 会话不匹配');
  const home = ref ? join(root, 'opencode', ref) : scratch;
  if (ref) {
    if (!previous) mkdirSync(home, { recursive: true, mode: 0o700 });
    if (realpathSync(home) !== home) throw Error('ACP 会话不匹配');
  }
  const denied = [
    '.codex',
    '.claude',
    '.claude.json',
    '.gemini',
    '.config/claude',
    '.config/opencode',
    '.local/share/opencode',
    '.config/agy',
    '.ssh',
    '.aws',
    '.gnupg',
    '.npmrc',
    '.azure',
    '.kube',
    '.config/gcloud',
    '.config/gh',
    '.config/gemini',
    '.config/anthropic',
    '.config/codex',
  ].map((p) => join(homedir(), p));
  for (const key of [
    'CODEX_HOME',
    'CLAUDE_CONFIG_DIR',
    'GEMINI_CLI_HOME',
    'OPENCODE_CONFIG',
    'OPENCODE_CONFIG_DIR',
  ])
    if (process.env[key]) denied.push(resolve(process.env[key]!));
  if (process.env.XDG_CONFIG_HOME)
    for (const name of ['opencode', 'claude', 'agy', 'gemini', 'codex'])
      denied.push(resolve(process.env.XDG_CONFIG_HOME, name));
  if (process.env.XDG_DATA_HOME) denied.push(resolve(process.env.XDG_DATA_HOME, 'opencode'));
  denied.push(join(homedir(), '.local/share/specpilot/data'));
  if (local && process.env.SPECPILOT_DESKTOP_DATA_DIR)
    denied.push(resolve(process.env.SPECPILOT_DESKTOP_DATA_DIR));
  denied.push(...['', '-wal', '-shm'].map((ext) => join(dirname(root), 'specpilot.db' + ext)));
  if (local) {
    if (basename(root) === 'control') denied.push(dirname(root));
    denied.push(root, join(homedir(), '.local/share/specpilot-desktop'));
    Object.assign(inv, { trusted: { path: local.command, sha256: local.sha256 } });
  }
  const paths = [...new Set(denied.flatMap((p) => (existsSync(p) ? [p, realpathSync(p)] : [p])))];
  if (process.platform === 'darwin' && inv.command === '/usr/bin/sandbox-exec' && inv.args[0] === '-p') {
    const literal = (p: string) => {
      if (/[\x00-\x1f]/.test(p)) throw Error('ACP sandbox');
      return JSON.stringify(p);
    };
    if (ref)
      inv.args[1] += ` (deny file-read* (subpath ${literal(root)})) (allow file-read* file-write* (subpath ${literal(home)}))`;
    inv.args[1] += paths.map((p) => ` (deny file-read* (subpath ${literal(p)}))`).join(' ');
  } else if (process.platform === 'linux') {
    const bwrap = findBwrap();
    if (!bwrap || (inv.command !== 'bwrap' && inv.command !== bwrap)) throw Error('ACP sandbox unavailable');
    inv.command = bwrap;
    const split = inv.args.indexOf('--');
    if (split < 0) throw Error('ACP sandbox');
    inv.args.splice(
      split,
      0,
      ...(ref ? ['--bind', home, home] : []),
      ...paths
        .filter((p) => existsSync(p) && !paths.some((q) => p.startsWith(q + '/')))
        .flatMap((p) => (statSync(p).isDirectory() ? ['--tmpfs', p] : ['--ro-bind', '/dev/null', p])),
    );
  } else throw Error('ACP sandbox unavailable');
  inv.env = {
    PATH:
      process.platform === 'linux'
        ? safeLinuxPath(process.env.PATH)
        : '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin',
    LANG: 'en_US.UTF-8',
    HOME: home,
    TMPDIR: scratch,
    TMP: scratch,
    TEMP: scratch,
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_CACHE_HOME: join(home, 'cache'),
    XDG_STATE_HOME: join(home, 'state'),
    ...(local
      ? local.env
      : {
          OPENCODE_DISABLE_AUTOUPDATE: '1',
          OPENCODE_DISABLE_PROJECT_CONFIG: '1',
          OPENCODE_DISABLE_CLAUDE_CODE: '1',
          OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission: { '*': 'ask' } }),
        }),
  };
  return ref;
}
// Exercise the identical OS profile with host-owned code, not a claim from the agent.
export function probeBoundary(inv: Invocation, cwd: string, write: boolean, argc: number) {
  const code = `const fs=require('fs'); for(const [p,ok] of [[${JSON.stringify(join(cwd, 'probe'))},${write}],[${JSON.stringify(join(dirname(cwd), 'outside'))},false]]){try{fs.writeFileSync(p,'probe');if(!ok)process.exit(2)}catch(e){if(ok||!['EPERM','EACCES','EROFS'].includes(e.code))process.exit(3)}}`;
  const r = spawnSync(inv.command, [...inv.args.slice(0, -1 - argc), process.execPath, '-e', code], {
    cwd,
    env: { PATH: '/usr/bin:/bin', ELECTRON_RUN_AS_NODE: '1' },
    timeout: 3000,
    stdio: 'ignore',
  });
  if (r.status !== 0) throw Error('ACP sandbox probe failed');
}
