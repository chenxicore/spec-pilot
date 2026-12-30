import { findExecutable } from '../../../../src/server/process/cli-launch.mjs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
const locked = [
  '--no-pager',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'maintenance.auto=false',
  '-c',
  'gc.auto=0',
  '-c',
  'protocol.allow=never',
  '--no-optional-locks',
];
const forbidden =
  /^(?:filter\.|diff\..*\.(?:textconv|command)$|diff\.external$|core\.(?:sshcommand|editor|pager|worktree|alternateRefsCommand)$|gpg\.(?:.*\.)?program$|credential\.(?:.*\.)?helper$|include\.|includeif\.|submodule\..*\.update$|merge\..*\.driver$)/i;
export function invocation(cwd: string, args: string[], index?: string) {
  // Avoid the Windows implicit working-directory search for git.exe.
  const file = process.platform === 'win32' ? findExecutable('git') : 'git';
  if (!file || (process.platform === 'win32' && !/\.exe$/i.test(file))) throw Error('Git for Windows 未安装');
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    LANG: 'C',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_NO_LAZY_FETCH: '1',
    GIT_LITERAL_PATHSPECS: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
  };
  if (index) env.GIT_INDEX_FILE = index;
  let root = cwd;
  while (!existsSync(join(root, '.git')) && dirname(root) !== root) root = dirname(root);
  if (existsSync(join(root, '.git'))) {
    {
      let keys: string[];
      try {
        keys = execFileSync(
          file,
          [...locked, 'config', '--no-includes', '--null', '--name-only', '--list'],
          { cwd, env, timeout: 3000, stdio: 'pipe' },
        )
          .toString()
          .split('\0');
      } catch {
        throw Error('Git configuration unavailable');
      }
      if (keys.some((k) => forbidden.test(k))) throw Error('Unsafe Git configuration');
    }
  }
  const command =
    args[0] === 'diff' || args[0] === 'log'
      ? [args[0], '--no-textconv', '--no-ext-diff', ...args.slice(1)]
      : args;
  return { file, env, argv: [...locked, ...command] };
}
