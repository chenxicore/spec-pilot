import { invocation } from './worktree/policy';
import { structuredPatch } from 'diff';
import { opendir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, readdir, realpath } from 'node:fs/promises';
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
  mkdirSync,
  writeFileSync,
} from 'node:fs';
import { isAbsolute, join, resolve, basename, posix } from 'node:path';
import { localContextPathPolicy as policy } from '../../../src/services/conversation-file-context';
import {
  containsCredentialMarker,
  containsCredentialValue,
} from '../../../src/server/process/credential-markers.mjs';
import { protect } from './db';
export function workspace(path: string, root: string) {
  if (!isAbsolute(path)) throw Error('需要绝对路径');
  protect(resolve(path));
  const cwd = realpathSync.native(path);
  protect(cwd);
  if (
    policy.sensitive(cwd) ||
    policy.inside(root, cwd) ||
    policy.inside(cwd, root) ||
    !statSync(cwd).isDirectory()
  )
    throw Error('工作区路径冲突');
  return cwd;
}
export function allowed(path: string) {
  return (
    !!path &&
    (process.platform !== 'win32' || !/(?:[:<>"|?*]|[. ](?:\/|$)|(?:^|\/)(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|\/|$))/i.test(path)) &&
    !isAbsolute(path) &&
    !/[\\%\x00-\x1f]/.test(path) &&
    !path.split('/').some((p) => !p || p.startsWith('.') || (process.platform === 'win32' ? p.toLowerCase() : p) === 'node_modules') &&
    !policy.sensitive(path) &&
    !containsCredentialMarker(path)
  );
}
type Redactions = string | string[];
export function safe(bytes: Buffer, token: Redactions) {
  const text = bytes.toString();
  const secrets = Array.isArray(token) ? token : [token];
  if (containsCredentialMarker(text, secrets)) return false;
  try {
    return !containsCredentialValue(JSON.parse(text), secrets);
  } catch {
    return true;
  }
}
export const maxFileBytes = 2 ** 21;
class ExcludedFile extends Error {}

export function file(root: string, path: string, token: Redactions) {
  if (!allowed(path) || !safe(Buffer.from(path), token)) throw new ExcludedFile('文件路径无效');
  const target = resolve(root, path);
  if (!policy.inside(root, target) || realpathSync.native(target) !== target) throw Error('文件越界');
  const fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || realpathSync.native(target) !== target)
      throw Error('文件不可用');
    if (stat.size > maxFileBytes) throw new ExcludedFile('文件不可用');
    const bytes = readFileSync(fd);
    if (bytes.length > maxFileBytes) throw new ExcludedFile('文件不可用');
    if (!safe(bytes, token)) throw new ExcludedFile('文件已隐藏');
    return bytes;
  } finally {
    closeSync(fd);
  }
}
// Only initial projection may omit inaccessible or policy-excluded inputs. Verification stays strict.
export function projectionFile(root: string, path: string, token: Redactions) {
  try {
    return file(root, path, token);
  } catch (error) {
    if (error instanceof ExcludedFile || ['ENOENT', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code!))
      return undefined;
    throw error;
  }
}
type Stamp = { stamp: string; blob?: string };
type Snapshot = Map<string, Stamp>;
const visible = (path: string) =>
  allowed(path) && !path.split('/').some((p) => p === 'coverage' || p === 'vendor');
async function git(root: string, args: string[], maxBuffer = 16 * 1024 * 1024) {
  const { file, argv, env } = invocation(root, args);
  const { stdout } = await promisify(execFile)(file, argv, {
    cwd: root,
    timeout: 15000,
    maxBuffer,
    encoding: 'buffer',
    env,
  });
  return stdout;
}
// Do not follow links or expose even a filename when its content fails the shared read policy.
export async function directoryTree(root: string, token: Redactions) {
  const entries: { path: string; directory: boolean }[] = [];
  let budget = 8000,
    bytes = 32 * 1024 * 1024;
  const queue = [''];
  while (queue.length && budget > 0 && entries.length < 2000 && bytes > 0) {
    const dir = queue.shift()!,
      absolute = join(root, dir);
    if ((await realpath(absolute)) !== absolute) throw Error('文件越界');
    for await (const item of await opendir(absolute)) {
      if (--budget <= 0 || entries.length >= 2000 || bytes <= 0) break;
      const path = posix.join(dir, item.name);
      if (!allowed(path) || !safe(Buffer.from(path), token)) continue;
      if (item.isDirectory()) queue.push(path);
      else if (item.isFile()) {
        try {
          const size = (await lstat(join(root, path))).size;
          if (size > 2 ** 21) continue;
          bytes -= size;
          if (file(root, path, token).includes(0)) continue;
        } catch {
          continue;
        }
      } else continue;
      entries.push({ path, directory: item.isDirectory() });
    }
  }
  return {
    entries: entries.sort((a, b) => a.path.localeCompare(b.path)),
    truncated: budget <= 0 || bytes <= 0 || entries.length >= 2000,
  };
}

// Compare approved bytes, never raw Git patch output (textconv, external diff, unsafe preimages).
export async function liveDiff(root: string, token: Redactions) {
  if ((await realpath(root)) !== root) throw Error('文件越界');
  let prefix: string;
  try {
    prefix = (await git(root, ['rev-parse', '--show-prefix'])).toString().replace(/\n$/, '');
  } catch (e) {
    if (String(e).includes('not a git repository')) return null;
    throw Error('Git 工作区检测失败');
  }
  const status = await git(root, [
    'status',
    '--porcelain=v1',
    '-z',
    '--no-renames',
    '--ignore-submodules=all',
    '-uall',
    '--',
    '.',
  ]);
  const paths = new Set(
    status
      .toString()
      .split('\0')
      .filter((s) => s && s.slice(3).startsWith(prefix))
      .map((s) => s.slice(3 + prefix.length))
      .filter((p) => allowed(p) && safe(Buffer.from(p), token)),
  );
  const files: { path: string; diff: string; kind: string }[] = [];
  let remaining = 2 ** 21,
    truncated = paths.size > 200;
  if (!paths.size) return { files, truncated };
  const head = await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']).catch((e) => {
    if (e.code === 1) return null;
    throw e;
  });
  const old = new Map<string, string>();
  if (head) {
    const listing = await git(root, ['ls-tree', '-rz', head.toString().trim(), '--', '.']);
    for (const row of listing.toString().split('\0')) {
      const m = /^100(?:644|755) blob ([a-f0-9]{40,64})\t(.+)$/.exec(row);
      if (m && paths.has(m[2])) old.set(m[2], m[1]);
    }
  }
  for (const path of [...paths].slice(0, 200)) {
    try {
      const hash = old.get(path);
      const a = hash ? await git(root, ['cat-file', 'blob', hash], 2 ** 21) : undefined;
      let b: Buffer | undefined;
      try {
        b = file(root, path, token);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || !a) continue;
      }
      if (a && (!safe(a, token) || (b && a.equals(b)))) continue;
      if (a?.includes(0) || b?.includes(0)) continue;
      if ((a?.length ?? 0) + (b?.length ?? 0) > 1024 * 1024) {
        truncated = true;
        continue;
      }
      const patch = structuredPatch(
        path,
        path,
        a?.toString() ?? '',
        b?.toString() ?? '',
        undefined,
        undefined,
        { timeout: 75, context: 3 },
      );
      if (!patch) {
        truncated = true;
        continue;
      }
      const diff = [
        '--- ' + path,
        '+++ ' + path,
        ...patch.hunks.flatMap((h) => [
          `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`,
          ...h.lines,
        ]),
      ].join('\n');
      if (!safe(Buffer.from(diff), token)) continue;
      if (diff.length > 64000) truncated = true;
      remaining -= Math.min(64000, diff.length);
      if (remaining < 0) {
        truncated = true;
        break;
      }
      files.push({ path, kind: !a ? 'added' : !b ? 'deleted' : 'modified', diff: diff.slice(0, 64000) });
    } catch {
      truncated = true;
    }
  }
  return { files, truncated };
}
async function stamp(root: string, path: string, files: Snapshot) {
  const target = join(root, path);
  try {
    if ((await realpath(target)) !== target) return;
    const s = await lstat(target, { bigint: true });
    if (s.isFile() && s.nlink === 1n) files.set(path, { stamp: s.mtimeNs + ':' + s.size });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

// Index blob IDs are cheap baselines, even for a staged addition. Only paths
// whose worktree differs from the index need a filesystem metadata lookup.
async function gitSnapshot(root: string, prefix: string) {
  const files: Snapshot = new Map();
  const [index, status] = await Promise.all([
    git(root, ['ls-files', '--stage', '-z', '--', '.']),
    git(root, [
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
      '--no-renames',
      '--ignore-submodules=all',
      '--',
      '.',
    ]),
  ]);
  for (const line of index.toString().split('\0')) {
    const match = /^100(?:644|755) ([a-f0-9]{40,64}) 0\t(.+)$/.exec(line);
    if (match && visible(match[2])) files.set(match[2], { stamp: match[1], blob: match[1] });
  }
  const dirty: string[] = [];
  for (const line of status.toString().split('\0')) {
    if (!line || line[1] === ' ') continue;
    const name = line.slice(3);
    if (!name.startsWith(prefix)) continue;
    const path = name.slice(prefix.length);
    if (!visible(path)) continue;
    files.delete(path);
    dirty.push(path);
  }
  for (let i = 0; i < dirty.length; i += 32)
    await Promise.all(dirty.slice(i, i + 32).map((path) => stamp(root, path, files)));
  return files;
}
export async function snapshot(root: string): Promise<Snapshot> {
  if ((await realpath(root)) !== root) throw Error('工作区已更改');
  let prefix: string | undefined;
  try {
    prefix = (await git(root, ['rev-parse', '--show-prefix'])).toString().replace(/\n$/, '');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !String(error).includes('not a git repository'))
      throw Error('Git 工作区检测失败');
  }
  if (prefix !== undefined) return gitSnapshot(root, prefix);
  const files: Snapshot = new Map();
  async function walk(dir: string) {
    const absolute = join(root, dir);
    if ((await realpath(absolute)) !== absolute) throw Error('工作区路径已改变');
    const paths: string[] = [];
    for (const item of await readdir(absolute, { withFileTypes: true })) {
      const path = posix.join(dir, item.name);
      if (!visible(path) || item.isSymbolicLink()) continue;
      if (item.isDirectory()) await walk(path);
      else if (item.isFile()) paths.push(path);
    }
    for (let i = 0; i < paths.length; i += 32)
      await Promise.all(paths.slice(i, i + 32).map((path) => stamp(root, path, files)));
  }
  await walk('');
  return files;
}

export async function changes(root: string, before: Snapshot, after: Snapshot, token: Redactions) {
  const result: { path: string; kind: string; diff: string; content: Buffer | null }[] = [];
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(path),
      current = after.get(path);
    if (old?.stamp === current?.stamp || !visible(path) || !safe(Buffer.from(path), token)) continue;
    let a: Buffer | undefined, b: Buffer | undefined;
    if (current) {
      try {
        b = file(root, path, token);
      } catch {
        continue;
      }
    }
    if (old?.blob) {
      try {
        a = await git(root, ['cat-file', 'blob', old.blob], 2 ** 21);
        if (!safe(a, token)) continue;
      } catch {
        a = undefined;
      }
    }
    if (b && a?.equals(b)) continue;
    const kind = !current ? 'deleted' : /\.html?$/i.test(path) ? 'html' : !old ? 'added' : 'modified';
    const lines = (buf: Buffer | undefined, sign: string) =>
      buf
        ? sign +
          buf
            .subarray(0, 64000)
            .toString()
            .replaceAll('\n', '\n' + sign)
        : '';
    // A metadata-only preimage must not be presented as an empty original.
    const original = old && !a ? '（本轮开始时仅记录元数据，原文未保存）' : lines(a, '-');
    const diff =
      a?.includes(0) || b?.includes(0)
        ? '二进制文件变化'
        : ['--- ' + path, '+++ ' + path, original, lines(b, '+')].join('\n').slice(0, 64000);
    result.push({ path, kind, diff, content: b ?? null });
  }
  return result;
}
export function attach(
  root: string,
  id: string,
  uploads: { name: string; data: string }[],
  token: Redactions,
) {
  const dir = join(root, 'inputs', id);
  if (uploads.length) mkdirSync(dir, { recursive: true, mode: 0o700 });
  return uploads.map(({ name, data }, i) => {
    if (!allowed(name) || name !== basename(name) || name.length > 64) throw Error('附件名无效');
    const bytes = Buffer.from(data, 'base64');
    if (!bytes.length || bytes.length > 2 ** 21 || !safe(bytes, token)) throw Error('附件不可用');
    const path = join(dir, i + '-' + name);
    writeFileSync(path, bytes, { mode: 0o600, flag: 'wx' });
    return path;
  });
}
