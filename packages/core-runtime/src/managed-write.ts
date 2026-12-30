import { findExecutable } from './providers';
import { nativeWriter } from './codex-profile';
import { execFileSync } from 'node:child_process';
import { accessSync, constants, existsSync, lstatSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { workspaceWriteInvocation } from '../../../src/server/process/workspace-write-invocation.mjs';
import { runDurableProcess } from '../../../src/server/process/durable-process';

export type LinuxSandboxProbe =
  | { ok: true; binary: string }
  | { ok: false; reason: 'bwrap-missing' | 'userns-restricted' | 'probe-failed'; binary?: string; detail: string };

export function findBwrap(searchPath = process.env.PATH || ''): string | undefined {
  const dirs = [...searchPath.split(delimiter), '/usr/bin', '/bin', '/usr/local/bin'];
  const seen = new Set<string>();
  for (const dir of dirs) {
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

export function probeLinuxSandbox(binary = findBwrap()): LinuxSandboxProbe {
  if (!binary || !existsSync(binary)) {
    return {
      ok: false,
      reason: 'bwrap-missing',
      detail: '未找到 bubblewrap (bwrap)。Ubuntu/Debian 请执行 sudo apt install bubblewrap；SpecPilot 不会静默降级为无沙箱。',
    };
  }
  try {
    const trueBin = existsSync('/usr/bin/true') ? '/usr/bin/true' : '/bin/true';
    execFileSync(binary, ['--die-with-parent', '--ro-bind', '/', '/', '--', trueBin], {
      stdio: 'pipe',
      timeout: 2500,
    });
    return { ok: true, binary };
  } catch (error) {
    const raw = String(
      (error as { stderr?: Buffer | string; message?: string })?.stderr ??
        (error instanceof Error ? error.message : error),
    );
    if (/permission denied|operation not permitted|uid_map|user namespace|apparmor|eperm/i.test(raw)) {
      return {
        ok: false,
        reason: 'userns-restricted',
        binary,
        detail:
          'Linux bubblewrap 无法创建用户命名空间（常见于 Ubuntu 24.04 AppArmor 或受限容器）。请配置 bwrap AppArmor profile 或启用 unprivileged user namespaces；SpecPilot 不会静默降级为无沙箱。',
      };
    }
    return {
      ok: false,
      reason: 'probe-failed',
      binary,
      detail: 'Linux bubblewrap 沙箱自检失败，已拒绝降级执行。',
    };
  }
}

export function injectGitNoAttributes(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env };
  const count = Number(next.GIT_CONFIG_COUNT ?? 0);
  if (!Number.isSafeInteger(count) || count < 0 || count >= 2147483647) throw Error('Invalid GIT_CONFIG_COUNT');
  next[`GIT_CONFIG_KEY_${count}`] = 'core.attributesFile';
  next[`GIT_CONFIG_VALUE_${count}`] = '/dev/null';
  next.GIT_CONFIG_COUNT = String(count + 1);
  return next;
}

export function applyLinuxGitProtection(
  inv: { command: string; args: string[]; env: NodeJS.ProcessEnv },
  cwd: string,
  binary: string,
) {
  const split = inv.args.indexOf('--');
  if (split < 0) throw Error('Git metadata protection unavailable');
  const roBinds: string[] = [];
  const queue = [cwd];
  let visited = 0;
  while (queue.length) {
    const dir = queue.shift()!;
    if (++visited > 5000) throw Error('Git metadata protection unavailable');
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      continue;
    }
    for (const entry of entries) {
      const name = entry.name;
      const target = join(dir, name);
      if (name === '.git' || name === '.gitattributes') {
        const stat = lstatSync(target, { throwIfNoEntry: false });
        if (!stat) continue;
        if (!(stat.isFile() || (name === '.git' && stat.isDirectory())) || realpathSync(target) !== target) {
          throw Error('Git metadata protection unavailable');
        }
        roBinds.push('--ro-bind', target, target);
        continue;
      }
      if (entry.isDirectory() && !entry.isSymbolicLink() && name !== 'node_modules') {
        queue.push(target);
      }
    }
  }
  inv.command = binary;
  if (roBinds.length) inv.args.splice(split, 0, ...roBinds);
  inv.env = injectGitNoAttributes(inv.env);
  return inv;
}

// Deny metadata even for new repositories and linked worktrees. The ordinary
// workspace allowlist already excludes a linked tree's external common dir.
function metadataRule(root: string) {
  if (/[\x00-\x1f]/.test(root)) throw Error('Invalid workspace');
  const paths = ['.git', '.gitattributes'].map((p) => `(subpath ${JSON.stringify(join(root, p))})`);
  return ` (deny file-write* ${paths.join(' ')} (regex #"/[.][gG][iI][tT](/|$)") (regex #"/[.][gG][iI][tT][aA][tT][tT][rR][iI][bB][uU][tT][eE][sS]$"))`;
}
// On macOS the signed app-server enforces Git protection in its own tool
// sandbox. Keep the outer metadata deny for every other invocation.
export function managedCodex(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, copy = false) {
  if (process.platform !== 'darwin') return managedWrite(command, args, { cwd, env, network: 'provider' });
  const native = nativeWriter(command, args, env);
  if (native) return native;
  if (copy) return managedWrite(command, args, { cwd, env, network: 'provider' });
  const rule = '(version 1) (allow default)' + metadataRule(realpathSync(cwd));
  return { command: '/usr/bin/sandbox-exec', args: ['-p', rule, command, ...args], env, cleanup() {} };
}
export function managedWrite(...params: Parameters<typeof workspaceWriteInvocation>) {
  const linuxBinary = process.platform === 'linux' ? findBwrap() : undefined;
  const effectiveParams: Parameters<typeof workspaceWriteInvocation> =
    process.platform === 'linux' && linuxBinary && !params[2].binary
      ? [params[0], params[1], { ...params[2], binary: linuxBinary }]
      : params;
  if (process.platform === 'win32')
    return workspaceWriteInvocation(params[0], params[1], { ...params[2], allowWindowsBoundary: true });
  const inv = workspaceWriteInvocation(...effectiveParams);
  try {
    const cwd = realpathSync(params[2].cwd);
    if (process.platform === 'darwin' && inv.args[0] === '-p') {
      inv.args[1] += metadataRule(cwd);
    } else if (process.platform === 'linux') {
      const binary = linuxBinary;
      if (!binary) throw Error('Linux bubblewrap (bwrap) unavailable');
      applyLinuxGitProtection(inv, cwd, binary);
    } else throw Error('Git metadata protection unavailable');
    return inv;
  } catch (error) {
    inv.cleanup();
    throw error;
  }
}
export async function managedProcess(
  input: Parameters<typeof runDurableProcess>[0],
  options: Parameters<typeof runDurableProcess>[1],
) {
  let command = input.command;
  if (process.platform === 'win32' && !isAbsolute(command)) {
    const file = findExecutable(command, input.env.PATH) ?? (command === 'node' ? process.execPath : undefined);
    if (!file) throw Error('找不到验证命令：' + command);
    command = file;
  }
  const inv = managedWrite(command, input.args, {
    cwd: input.cwd,
    env: input.env,
    network: input.workspaceNetwork ?? 'local',
  });
  try {
    return await runDurableProcess(
      {
        ...input,
        workspaceSandbox: false,
        command: inv.command,
        env: inv.env,
        args: inv.args,
        prepareTaskContext: () => ({ args: inv.args }),
      },
      options,
    );
  } finally {
    inv.cleanup();
  }
}
