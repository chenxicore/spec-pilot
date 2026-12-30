import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { invocation } from './policy';
import { file, allowed, safe } from '../files';

export function git(cwd: string, args: string[], input?: Buffer, index?: string) {
  const { file, env, argv } = invocation(cwd, args, index);
  try {
    return execFileSync(file, argv, {
      cwd,
      env,
      input,
      timeout: 15000,
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch {
    throw Error('Git ' + args[0] + ' 失败，请检查仓库状态');
  }
}
export const ref = (cwd: string, name = 'HEAD') =>
  git(cwd, ['rev-parse', '--verify', name]).toString().trim();
export function gitHead(cwd: string) {
  try {
    return ref(cwd);
  } catch {
    return '';
  }
}
export function repo(cwd: string) {
  try {
    return (
      realpathSync.native(git(cwd, ['rev-parse', '--show-toplevel']).toString().trim()) === cwd && !!gitHead(cwd)
    );
  } catch {
    return false;
  }
}
export const names = (cwd: string, from: string, to: string) =>
  git(cwd, ['diff', '--no-renames', '--name-only', '-z', from, to]).toString().split('\0').filter(Boolean);
export function modified(cwd: string, base: string) {
  const tracked = git(cwd, ['diff', '--no-renames', '--name-only', '-z', base, '--', '.']);
  const untracked = git(cwd, ['ls-files', '--others', '--exclude-standard', '-z']);
  return [...new Set(Buffer.concat([tracked, untracked]).toString().split('\0').filter(Boolean))];
}
// An independent index captures the workspace without changing either user's staging area.
export function checkpoint(cwd: string, base: string, token: string | string[], paths = modified(cwd, base)) {
  if (!paths.length) return ref(cwd, base + '^{tree}');
  if (paths.length > 2000) throw Error('变更数量超出检查范围');
  const scratch = mkdtempSync(join(tmpdir(), 'sp-index-')),
    index = join(scratch, 'index');
  try {
    git(cwd, ['read-tree', base], undefined, index);
    for (const path of paths) {
      if (!allowed(path) || !safe(Buffer.from(path), token)) throw Error('变更含敏感或保留路径，需手动检查');
      const full = join(cwd, path);
      if (lstatSync(full, { throwIfNoEntry: false })) {
        file(cwd, path, token);
      } else if (!existsSync(full)) continue;
    }
    // Preserve literal path boundaries without spawning a config scan per file.
    git(
      cwd,
      ['update-index', '--add', '--remove', '-z', '--stdin'],
      Buffer.from(paths.join('\0') + '\0'),
      index,
    );
    return git(cwd, ['write-tree'], undefined, index).toString().trim();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
export function patch(cwd: string, from: string, to: string, paths: string[] = []) {
  return git(cwd, ['diff', '--binary', '--no-ext-diff', '--no-renames', from, to, '--', ...paths]);
}
export function apply(cwd: string, bytes: Buffer, check = false) {
  if (!bytes.length) return;
  git(cwd, ['apply', '--whitespace=nowarn', ...(check ? ['--check'] : []), '-'], bytes);
}
