import { invocationScratch } from './invocation-scratch.mjs';
// A required filesystem boundary for providers without native read-only tools.
import { execFileSync } from 'node:child_process';
import { realpathSync, rmSync } from 'node:fs';
const unavailable = () => Object.assign(new Error('当前主机缺少此 Agent 所需的只读隔离，请使用具备原生只读模式的 Agent'), { code: 'AGENT_READ_ONLY_UNAVAILABLE' });
const literal = value => {
  if (/[\x00-\x1f]/.test(value)) throw unavailable();
  return JSON.stringify(value);
};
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
      const sandboxArgs = ['--die-with-parent', '--new-session', '--ro-bind', '/', '/', '--bind', scratch, scratch, '--proc', '/proc', '--dev', '/dev', '--chdir', cwd, '--'];
      execFileSync('bwrap', [...sandboxArgs, 'true'], { stdio: 'ignore', timeout: 1500 });
      invocation = { command: 'bwrap', args: [...sandboxArgs, command, ...args] };
    } else throw unavailable();
    return { ...invocation, env: { ...env, TMPDIR: scratch, TMP: scratch, TEMP: scratch, CLAUDE_CODE_TMPDIR: scratch }, cleanup };
  } catch (error) { cleanup(); if (error?.code === 'AGENT_READ_ONLY_UNAVAILABLE') throw error; throw unavailable(); }
}
