import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { allowed, file, maxFileBytes, projectionFile, safe } from '../files';
import { git } from './git';

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
type Blob = { path: string; oid: string; size: number; executable: boolean };

// Bound each binary response below git()'s output limit, without spawning Git per file.
function* blobs(source: string, checkpoint: string, secrets: string[]) {
  const batch: Blob[] = [];
  let size = 0;
  function* read() {
    const input = Buffer.from(batch.map(b => b.oid + '\n').join(''));
    const data = git(source, ['cat-file', '--batch'], input);
    let offset = 0;
    for (const blob of batch) {
      const header = Buffer.from(blob.oid + ' blob ' + blob.size + '\n');
      const start = offset + header.length, end = start + blob.size;
      if (!data.subarray(offset, start).equals(header) || data[end] !== 10)
        throw Error('审查副本对象不完整');
      yield { ...blob, bytes: data.subarray(start, end) };
      offset = end + 1;
    }
    if (offset !== data.length) throw Error('审查副本对象不完整');
    batch.length = size = 0;
  }
  for (const entry of git(source, ['ls-tree', '-rlz', checkpoint]).toString().split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    if (tab < 0) throw Error('审查副本条目无效');
    const path = entry.slice(tab + 1);
    if (!allowed(path) || !safe(Buffer.from(path), secrets)) continue;
    const match = /^(100644|100755) blob ([a-f0-9]{40,64}) +(\d+)$/.exec(entry.slice(0, tab));
    if (!match) throw Error('审查副本含不支持的文件类型');
    const length = Number(match[3]);
    if (length > maxFileBytes) continue;
    batch.push({ path, oid: match[2], size: length, executable: match[1] === '100755' });
    size += length;
    if (size >= 8 * 1024 * 1024 || batch.length >= 256) yield* read();
  }
  if (batch.length) yield* read();
}

export function populateCopy(
  source: string, target: string, files: Iterable<string>,
  secrets: string[], checkpoint?: string,
) {
  const hashes = new Map<string, string>();
  let remaining = 256 * 1024 * 1024;
  const copy = (path: string, bytes: Buffer, executable = false) => {
    remaining -= bytes.length;
    if (remaining < 0) throw Error('检查副本超出大小上限');
    const destination = join(target, path);
    mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
    writeFileSync(destination, bytes, { flag: 'wx', mode: executable ? 0o700 : 0o600 });
    hashes.set(path, digest(bytes));
  };
  if (checkpoint) {
    for (const { path, bytes, executable } of blobs(source, checkpoint, secrets))
      if (safe(bytes, secrets)) copy(path, bytes, executable);
  } else {
    for (const path of files) {
      const bytes = projectionFile(source, path, secrets);
      if (bytes) copy(path, bytes);
    }
  }
  return { target, hashes };
}

// New build artifacts are fine. Every projected input must still be readable and byte-identical.
export function verifyCopy({ target, hashes }: ReturnType<typeof populateCopy>, secrets: string[]) {
  for (const [path, hash] of hashes)
    if (digest(file(target, path, secrets)) !== hash) throw Error('验证期间文件发生变化');
}
