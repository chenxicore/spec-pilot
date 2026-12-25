import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

// macOS denies a second sandbox_apply, including the one used by apply_patch.
// Only the signed native app-server may enforce this single OS tool profile.
// Exact root Git stays readable (including linked worktrees); nested metadata
// and attributes are denied even when the paths do not exist yet.
export function profileFlags(id: string) {
  const filesystem =
    '{":root"="read",":workspace_roots"={"."="write",".git"="read","*/**/.[gG][iI][tT]"="deny","*/**/.[gG][iI][tT]/**"="deny","**/.[gG][iI][tT][aA][tT][tT][rR][iI][bB][uU][tT][eE][sS]"="deny"}}';
  return [
    '-c',
    'permissions.' + id + '.filesystem=' + filesystem,
    '-c',
    'permissions.' + id + '.network.enabled=false',
  ];
}
export function nativeWriter(command: string, args: string[], env: NodeJS.ProcessEnv) {
  if (process.platform !== 'darwin' || args.length !== 1 || args[0] !== 'app-server') return;
  const sha256 = createHash('sha256').update(readFileSync(command)).digest('hex');
  const signed = spawnSync(
    '/usr/bin/codesign',
    [
      '--verify',
      '--strict',
      '-R=anchor apple generic and identifier "codex" and certificate leaf[subject.OU] = "2DC432GLL2"',
      command,
    ],
    { timeout: 5000, stdio: 'ignore' },
  );
  if (signed.status !== 0) return;
  const profile = 'sp_' + randomUUID().replaceAll('-', '');
  return {
    command,
    args: [
      ...profileFlags(profile),
      '-c',
      'features.hooks=false',
      '-c',
      'features.plugins=false',
      '-c',
      'mcp_servers={}',
      ...args,
    ],
    env,
    profile,
    trusted: { path: command, sha256 },
    cleanup() {},
  };
}
export function selectProfile(packet: { method?: string; params?: Record<string, unknown> }, id: string) {
  if (!['thread/start', 'thread/resume', 'turn/start'].includes(packet.method ?? '')) return packet;
  const { sandbox, sandboxPolicy, ...params } = packet.params!;
  return { ...packet, params: { ...params, permissions: id } };
}
export function confirmed(result: any, id: string, cwd: string) {
  return (
    result?.activePermissionProfile?.id === id &&
    result.activePermissionProfile.extends === null &&
    result.cwd === cwd &&
    Array.isArray(result.runtimeWorkspaceRoots) &&
    result.runtimeWorkspaceRoots.length === 1 &&
    result.runtimeWorkspaceRoots[0] === cwd
  );
}
