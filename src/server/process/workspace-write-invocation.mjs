import { invocationScratch } from './invocation-scratch.mjs';
import { realpathSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

export function workspaceWriteInvocation(command, args, options) {
  const { cwd, env, network, binary = process.platform === 'darwin' ? '/usr/bin/sandbox-exec' : 'bwrap' } = options;
  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    throw Object.assign(new Error('当前主机缺少工作区写入隔离'), { code: 'EXECUTION_SANDBOX_UNAVAILABLE' });
  }
  const root = realpathSync(cwd);
  const scratch = invocationScratch('specpilot-write-', options.privateScratchKey);
  const cleanup = () => rmSync(scratch, { recursive: true, force: true });
  try {
    const childEnv = { ...env, TMPDIR: scratch, TMP: scratch, TEMP: scratch, CLAUDE_CODE_TMPDIR: scratch };
    if (process.platform === 'darwin') {
      const literal = value => {
        if (/[\x00-\x1f]/.test(value)) throw new Error('沙箱路径包含不支持的控制字符');
        return JSON.stringify(value);
      };
      const denyPaths = ['.ssh', '.aws', '.gnupg', '.config/gcloud', '.npmrc', '.azure', '.kube']
        .flatMap(relative => {
          const path = resolve(env.HOME || process.env.HOME || '/Users', relative);
          try { return [path, realpathSync(path)]; } catch { return [path]; }
        })
        .map(path => '(deny file-read* (subpath ' + literal(path) + '))');
      const localOnly = network === 'local' ? '(deny network-outbound) (allow network-outbound (remote ip "localhost:*"))' : '';
      const profile = ['(version 1) (allow default) (deny file-write*)',
        '(allow file-write* (subpath ' + literal(root) + ') (subpath ' + literal(scratch) + ') (subpath "/dev"))',
        ...denyPaths, localOnly].join(' ');
      return { command: binary, args: ['-p', profile, command, ...args], env: childEnv, cleanup };
    }
    const networkArgs = network === 'local' ? ['--unshare-net'] : [];
    return {
      command: binary,
      args: ['--die-with-parent', '--new-session', ...networkArgs, '--ro-bind', '/', '/', '--bind', root, root,
        '--bind', scratch, scratch, '--proc', '/proc', '--dev', '/dev', '--chdir', root, '--', command, ...args],
      env: childEnv,
      cleanup
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}
