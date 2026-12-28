import { invocationScratch } from './invocation-scratch.mjs';
// A required filesystem boundary for providers without native read-only tools.
import { execFileSync } from 'node:child_process';
import { accessSync, constants, existsSync, realpathSync, rmSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
const unavailable = () => Object.assign(new Error('当前主机缺少此 Agent 所需的只读隔离，请使用具备原生只读模式的 Agent'), { code: 'AGENT_READ_ONLY_UNAVAILABLE' });
const literal = value => {
  if (/[\x00-\x1f]/.test(value)) throw unavailable();
  return JSON.stringify(value);
};
function findBwrap(searchPath = process.env.PATH || '') {
  const seen = new Set();
  for (const dir of [...searchPath.split(delimiter), '/usr/bin', '/bin', '/usr/local/bin']) {
    if (!dir || !isAbsolute(dir) || seen.has(dir)) continue;
    seen.add(dir);
    const candidate = join(dir, 'bwrap');
    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return realpathSync(candidate);
    } catch {}
  }
  return undefined;
}
export function readOnlyInvocation(command, args, cwd, env = process.env, privateScratchKey) {
  const scratch = invocationScratch('specpilot-read-only-', privateScratchKey);
  const cleanup = () => rmSync(scratch, { recursive: true, force: true });
  try {
    let invocation;
    if (process.platform === 'darwin') {
      // A private scratch directory is writable; the project and all other host
      // files remain read-only. The supervisor's records live outside this child.
      const profile = `(version 1) (allow default) (deny file-write*) (allow file-write* (subpath ${literal(scratch)}) (subpath "/dev")) (deny file-write* (subpath ${literal(realpathSync(cwd))}))`;
      execFileSync('/usr/bin/sandbox-exec', ['-p', profile, '/usr/bin/true'], { stdio: 'ignore', timeout: 1500 });
      invocation = { command: '/usr/bin/sandbox-exec', args: ['-p', profile, command, ...args] };
    } else if (process.platform === 'linux') {
      const binary = findBwrap(env?.PATH || process.env.PATH || '');
      if (!binary) throw unavailable();
      const trueBin = existsSync('/usr/bin/true') ? '/usr/bin/true' : '/bin/true';
      const sandboxArgs = ['--die-with-parent', '--new-session', '--ro-bind', '/', '/', '--bind', scratch, scratch, '--proc', '/proc', '--dev', '/dev', '--chdir', cwd, '--'];
      execFileSync(binary, [...sandboxArgs, trueBin], { stdio: 'ignore', timeout: 1500 });
      invocation = { command: binary, args: [...sandboxArgs, command, ...args] };
    } else throw unavailable();
    return { ...invocation, env: { ...env, TMPDIR: scratch, TMP: scratch, TEMP: scratch, CLAUDE_CODE_TMPDIR: scratch }, cleanup };
  } catch (error) { cleanup(); if (error?.code === 'AGENT_READ_ONLY_UNAVAILABLE') throw error; throw unavailable(); }
}
