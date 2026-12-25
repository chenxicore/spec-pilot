import { createHash } from 'node:crypto';
import { existsSync, realpathSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { interactionSafe } from '@specpilot/core-runtime';
import { safe, file, allowed } from './files';
import { git, ref, checkpoint, repo, patch, apply } from './worktree/git';
const hash = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
function identity(root: string) {
  const branch = git(root, ['symbolic-ref', 'HEAD']).toString().trim();
  if (
    !branch.startsWith('refs/heads/') ||
    realpathSync(git(root, ['rev-parse', '--show-toplevel']).toString().trim()) !== root
  )
    throw Error('Git workspace changed');
  const head = git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']).toString().trim();
  return { branch, head, index: hash(git(root, ['ls-files', '--stage', '-z'])) };
}
function checkPath(
  root: string,
  path: string,
  secrets: string[],
  staged: boolean,
  index: Map<string, string>,
) {
  if (!allowed(path) || !safe(Buffer.from(path), secrets) || path.includes('\ufffd'))
    throw Error('Unsafe path');
  if (lstatSync(join(root, path), { throwIfNoEntry: false })) file(root, path, secrets);
  const listing = index.get(path);
  if (listing && !/^100(?:644|755) [a-f0-9]+ 0$/.test(listing)) throw Error('Unsupported index entry');
  if (staged && listing) {
    const blob = git(root, ['cat-file', 'blob', listing.split(' ')[1]]);
    if (blob.length > 2 ** 21 || !safe(blob, secrets)) throw Error('Unsafe staged file');
  }
}
export function gitStatus(root: string, secrets: string[]) {
  if (!existsSync(join(root, '.git'))) return null;
  const state = identity(root);
  const staged: string[] = [],
    unstaged: string[] = [],
    untracked: string[] = [];
  let blocked = false,
    blockedIndex = false;
  const status = git(root, [
    'status',
    '--porcelain=v1',
    '-z',
    '--no-renames',
    '--untracked-files=all',
  ]).toString();
  const rows = status.split('\0').filter(Boolean);
  if (rows.length > 2000 || rows.filter((row) => ![' ', '?'].includes(row[0])).length > 500)
    throw Error('变更数量超出检查范围');
  const index = new Map<string, string>();
  for (const line of git(root, ['ls-files', '--stage', '-z']).toString().split('\0')) {
    const split = line.indexOf('\t');
    if (split > 0) index.set(line.slice(split + 1), line.slice(0, split));
  }
  for (const row of rows) {
    const path = row.slice(3),
      inIndex = ![' ', '?'].includes(row[0]);
    try {
      checkPath(root, path, secrets, inIndex, index);
    } catch {
      blocked = true;
      blockedIndex ||= inIndex;
      continue;
    }
    if (inIndex) staged.push(path);
    if (row.startsWith('??')) untracked.push(path);
    else if (row[1] !== ' ') unstaged.push(path);
  }
  const history = git(root, ['log', '-20', '--format=%h%x00%at%x00%s'])
    .toString()
    .trimEnd()
    .split('\n')
    .flatMap((line) => {
      const [id, at, title] = line.split('\0');
      if (!title || !safe(Buffer.from(title), secrets)) {
        blocked = true;
        return [];
      }
      return [{ id, at: Number(at), title: title.slice(0, 180) }];
    });
  return {
    staged,
    unstaged,
    untracked,
    blocked,
    blockedIndex,
    history,
    revision: hash(JSON.stringify([root, state, status])),
  };
}
const input = z
  .object({ revision: z.string().length(64), paths: z.array(z.string()).min(1).max(500) })
  .strict();
export function deliver(root: string, secrets: string[], action: string, body: unknown) {
  const request =
    action === 'commit'
      ? input.extend({ confirmed: z.literal(true), message: z.string().trim().min(1).max(1000) }).parse(body)
      : input.parse(body);
  const state = identity(root),
    current = gitStatus(root, secrets);
  if (!current || current.revision !== request.revision) throw Error('Git selection changed');
  const { paths } = request;
  if (action === 'commit' && 'message' in request && typeof request.message === 'string') {
    if (
      current.blockedIndex ||
      JSON.stringify(paths) !== JSON.stringify(current.staged) ||
      !interactionSafe(request.message, secrets) ||
      !safe(Buffer.from(request.message), secrets)
    )
      throw Error('Unsafe Git selection');
    const metadata = git(root, ['rev-parse', '--absolute-git-dir']).toString().trim();
    for (const marker of [
      'MERGE_HEAD',
      'REBASE_HEAD',
      'CHERRY_PICK_HEAD',
      'REVERT_HEAD',
      'rebase-apply',
      'rebase-merge',
      'sequencer',
      'index.lock',
    ])
      if (existsSync(join(metadata, marker))) throw Error('Git operation pending');
    const tree = refFromIndex(root);
    const actual = git(root, ['diff', '--name-only', '--no-renames', '-z', state.head, tree])
      .toString()
      .split('\0')
      .filter(Boolean);
    if (JSON.stringify([...paths].sort()) !== JSON.stringify([...actual].sort()))
      throw Error('Git selection changed');
    const id = git(
      root,
      ['commit-tree', tree, '-p', state.head, '-F', '-'],
      Buffer.from(request.message + '\n'),
    )
      .toString()
      .trim();
    if (JSON.stringify(identity(root)) !== JSON.stringify(state) || refFromIndex(root) !== tree)
      throw Error('Git selection changed');
    git(root, ['update-ref', state.branch, id, state.head]);
    return { hash: id, paths: actual };
  }
  const choices = action === 'stage' ? [...current.unstaged, ...current.untracked] : current.staged;
  if (!['stage', 'unstage'].includes(action) || !paths.every((p) => choices.includes(p)))
    throw Error('Unsafe Git selection');
  if (JSON.stringify(identity(root)) !== JSON.stringify(state)) throw Error('Git selection changed');
  git(
    root,
    action === 'stage' ? ['add', '--', ...paths] : ['restore', '--staged', '--source=HEAD', '--', ...paths],
  );
  return { paths };
}
const refFromIndex = (root: string) => git(root, ['write-tree']).toString().trim();
export type Baseline = { head: string; branch: string; index: string; tree: string; after?: string };
export function baseline(root: string, secrets: string[]): Baseline | undefined {
  try {
    if (!repo(root)) return;
    const state = identity(root);
    return { ...state, branch: hash(state.branch), tree: checkpoint(root, state.head, secrets) };
  } catch {
    return;
  }
}
export function aligned(a: Baseline, b: Baseline | undefined) {
  return !!b && a.index === b.index && a.head === b.head && a.branch === b.branch;
}
export function restoreDirect(root: string, secrets: string[], base: Baseline, finish: () => void) {
  const current = baseline(root, secrets);
  if (!base.after || !aligned(base, current) || current?.tree !== base.after)
    throw Error('存在外部改动，已停止回退');
  const bytes = patch(root, base.after, base.tree);
  if (!bytes.length) throw Error('没有健康基线');
  apply(root, bytes, true);
  apply(root, bytes);
  try {
    if (baseline(root, secrets)?.tree !== base.tree) throw Error('基线不匹配');
    finish();
  } catch (e) {
    if (baseline(root, secrets)?.tree === base.tree) apply(root, patch(root, base.tree, base.after));
    throw e;
  }
}
