import { invocationScratch } from './invocation-scratch.mjs';
import { accessSync, constants, lstatSync, realpathSync, rmSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join, resolve } from 'node:path';

function resolveBwrap(binary, searchPath) {
  if (binary !== 'bwrap') return binary;
  const seen = new Set();
  for (const dir of [...(searchPath || '').split(delimiter), '/usr/bin', '/bin', '/usr/local/bin']) {
    if (!dir || !isAbsolute(dir) || seen.has(dir)) continue;
    seen.add(dir);
    const candidate = join(dir, 'bwrap');
    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return realpathSync(candidate);
    } catch {}
  }
  return binary;
}

export function workspaceWriteInvocation(command, args, options) {
  const { cwd, env, network, bindSocket, binary = process.platform === 'darwin' ? '/usr/bin/sandbox-exec' : 'bwrap' } = options;
  const windows = process.platform === 'win32' && options.allowWindowsBoundary &&
    process.env.SPECPILOT_EXECUTION_SANDBOX?.trim().toLowerCase() !== 'required';
  if (!windows && process.platform !== 'darwin' && process.platform !== 'linux') {
    throw Object.assign(new Error('当前主机缺少工作区写入隔离'), { code: 'EXECUTION_SANDBOX_UNAVAILABLE' });
  }
  const root = realpathSync.native(cwd);
  if (windows && (!isAbsolute(cwd) || root !== resolve(cwd) || !statSync(root).isDirectory()))
    throw Error('Invalid Windows workspace');
  const scratch = invocationScratch('specpilot-write-', options.privateScratchKey);
  const cleanup = () => rmSync(scratch, { recursive: true, force: true });
  try {
    const childEnv = { ...env, TMPDIR: scratch, TMP: scratch, TEMP: scratch, CLAUDE_CODE_TMPDIR: scratch };
    // The private TEMP directory is hygiene, not write or network confinement.
    if (windows) {
      childEnv.NoDefaultCurrentDirectoryInExePath = '1';
      return { command, args: [...args], env: childEnv, cleanup };
    }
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
    const socketArgs = [];
    if (bindSocket) {
      if (typeof bindSocket !== 'string' || !isAbsolute(bindSocket) || /[\x00-\x1f]/.test(bindSocket)) {
        throw new Error('沙箱通信套接字路径无效');
      }
      const stat = lstatSync(bindSocket, { throwIfNoEntry: false });
      if (!stat?.isSocket() || realpathSync(bindSocket) !== bindSocket) {
        throw new Error('沙箱通信套接字不可用');
      }
      socketArgs.push('--bind', bindSocket, bindSocket);
    }
    return {
      command: resolveBwrap(binary, env?.PATH || process.env.PATH || ''),
      args: ['--die-with-parent', '--new-session', ...networkArgs, '--ro-bind', '/', '/', '--bind', root, root,
        '--bind', scratch, scratch, ...socketArgs, '--proc', '/proc', '--dev', '/dev', '--chdir', root, '--', command, ...args],
      env: childEnv,
      cleanup
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}
