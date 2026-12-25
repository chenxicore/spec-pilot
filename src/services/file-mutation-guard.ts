import { createHash, randomUUID } from 'node:crypto';
import { closeSync, chmodSync, constants, existsSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { safeWorkspacePath } from './provider-workspace-paths';
import { isWorkspacePathAllowed } from './provider-agent-state';
import { throwIfCancelled } from './provider-runtime-error';

export const FILE_READ_MAX_BYTES = 8 * 1024 * 1024;
export type VisibleSpan = [number, number]; // UTF-16 half-open intervals, never tool/model input.
type Version = { sha256: string; size: number; mtimeMs: number; lineCount: number; dev: number; ino: number; chars: number };
type Snapshot = { path: string; version: Version; text: string; starts: number[]; mode: number };
type Receipt = { version: Version; spans: VisibleSpan[]; emptySeen: boolean; generation: number };
export type FileReadObservation = { path: string; version: Version; output: string; bodyStart: number; sourceStart: number; bodyLength: number; validRange: boolean };
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const same = (a: Version, b: Version) => a.sha256 === b.sha256 && a.size === b.size && a.mtimeMs === b.mtimeMs && a.dev === b.dev && a.ino === b.ino;
const merge = (spans: VisibleSpan[]): VisibleSpan[] => {
  const result: VisibleSpan[] = [];
  for (const [a, b] of spans.filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0])) {
    const last = result.at(-1); if (last && a <= last[1]) last[1] = Math.max(last[1], b); else result.push([a, b]);
  }
  return result;
};
const covers = (spans: VisibleSpan[], a: number, b: number) => spans.some(([start, end]) => start <= a && end >= b);
function lineStarts(text: string) { const starts = [0]; for (let i = 0; i < text.length; i++) if (text[i] === '\n' && i + 1 < text.length) starts.push(i + 1); return starts; }
function lineAt(snapshot: Snapshot, offset: number) {
  let lo = 0, hi = snapshot.starts.length;
  while (lo + 1 < hi) { const mid = (lo + hi) >>> 1; if (snapshot.starts[mid] <= offset) lo = mid; else hi = mid; }
  return lo + 1;
}
function textBytes(text: string) {
  const bytes = Buffer.from(text, 'utf8');
  if (text.includes('\0') || bytes.toString('utf8') !== text) throw new Error('文件工具仅支持有效 UTF-8 文本（不含 NUL）');
  if (bytes.length > FILE_READ_MAX_BYTES) throw new Error('文件超过 8 MiB 物理读取上限；请缩小输入');
  return bytes;
}

/** Receipts belong to this invocation, only for read_file/write_file/edit_file.
 * Commands, scripts, MCP and external CLIs do not acquire or bypass receipts. */
export class FileMutationGuard {
  private readonly root: string;
  private readonly receipts = new Map<string, Receipt>();
  private readonly stale = new Set<string>();
  private generation = 0;
  lastRead?: FileReadObservation;
  lastMutation?: { observation: FileReadObservation; spans: VisibleSpan[] };
  private mutations = 0;
  get mutationCount() { return this.mutations; }
  constructor(private readonly workspace: string, private readonly signal?: AbortSignal,
    private readonly options: { deferReads?: boolean; allowedPaths?: string[]; onDrift?: () => void } = {}) { this.root = realpathSync(workspace); }

  private path(candidate: string) {
    throwIfCancelled(this.signal);
    if (typeof candidate !== 'string' || !candidate || candidate.includes('\0')) throw new Error('文件路径无效');
    let lexical = safeWorkspacePath(this.workspace, candidate), base = resolve(this.workspace);
    if (!lexical) { lexical = safeWorkspacePath(this.root, candidate); base = this.root; }
    if (!lexical) throw new Error('文件工具路径超出工作区范围');
    const rel = relative(base, lexical), path = join(this.root, rel);
    if (!safeWorkspacePath(this.root, path) || !isWorkspacePathAllowed(this.root, path, this.options.allowedPaths)) throw new Error('文件工具路径超出允许的工作区范围');
    let probe = this.root;
    for (const part of rel.split(/[\\/]/).filter(Boolean)) {
      probe = join(probe, part);
      try { if (lstatSync(probe).isSymbolicLink()) throw new Error('文件工具拒绝工作区内符号链接路径'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    return path;
  }
  private snapshot(candidate: string): Snapshot {
    const path = this.path(candidate);
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = fstatSync(fd);
      if (!before.isFile() || before.size > FILE_READ_MAX_BYTES) throw new Error('文件超过 8 MiB 物理读取上限或不是普通文件；未读取全文');
      const bytes = Buffer.alloc(before.size + 1); let size = 0;
      while (size < bytes.length) { throwIfCancelled(this.signal); const count = readSync(fd, bytes, size, bytes.length - size, null); if (!count) break; size += count; }
      const after = fstatSync(fd);
      const linked = lstatSync(this.path(path));
      if (size !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs ||
          linked.dev !== before.dev || linked.ino !== before.ino || linked.size !== after.size || linked.mtimeMs !== after.mtimeMs || linked.ctimeMs !== after.ctimeMs || !linked.isFile() || linked.isSymbolicLink()) throw new Error('文件读取期间发生变化，请重新调用 read_file');
      const raw = bytes.subarray(0, size);
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw);
      if (text.includes('\0')) throw new Error('文件工具仅支持 UTF-8 文本（不含 NUL）');
      const starts = lineStarts(text);
      return { path, text, starts, mode: before.mode & 0o7777, version: { sha256: hash(raw), size, mtimeMs: after.mtimeMs, lineCount: starts.length, dev: after.dev, ino: after.ino, chars: text.length } };
    } finally { closeSync(fd); }
  }
  private invalidate(path: string, notify = true) {
    this.receipts.delete(path);
    if (!this.stale.has(path)) { this.stale.add(path); if (notify) this.options.onDrift?.(); }
  }
  externalChanges(paths: string[]) {
    for (const candidate of paths) { try { const path = this.path(candidate); if (this.receipts.has(path)) this.invalidate(path, false); } catch { /* no receipt outside the declared file scope */ } }
  }
  contextKey(candidate: string) { try { return this.path(candidate); } catch { return undefined; } }
  /** Forget model visibility without claiming the disk itself changed. */
  forgetContext(candidate: string) { const path = this.contextKey(candidate); if (path) this.receipts.delete(path); }
  restoreContext(observation: FileReadObservation, spans: VisibleSpan[]) {
    // Ordinary paging keeps the original single snapshot check; only an evicted
    // receipt needs to be seeded again before crediting delivered spans.
    if (this.receipts.has(observation.path)) { this.observe(observation, spans); return; }
    try {
      const current = this.snapshot(observation.path);
      if (!same(current.version, observation.version)) {
        const receipt = this.receipts.get(current.path);
        if (!receipt || !same(receipt.version, current.version)) this.invalidate(current.path);
        return;
      }
      if (this.stale.has(current.path)) return;
      if (!this.receipts.has(current.path)) this.receipts.set(current.path, { version: current.version, spans: [], emptySeen: false, generation: ++this.generation });
      this.observe(observation, spans);
    } catch { /* No receipt is granted for stale or inaccessible retained context. */ }
  }
  private full(receipt: Receipt) { return receipt.version.chars === 0 ? receipt.emptySeen : covers(receipt.spans, 0, receipt.version.chars); }
  private ranges(snapshot: Snapshot, receipt: Receipt): VisibleSpan[] {
    const lines: VisibleSpan[] = [];
    for (let i = 0; i < snapshot.starts.length; i++) {
      if (this.full(receipt) || covers(receipt.spans, snapshot.starts[i], snapshot.starts[i + 1] ?? snapshot.text.length)) lines.push([i + 1, i + 2]);
    }
    return merge(lines).map(([a, b]) => [a, b - 1]);
  }
  inspect(candidate: string) {
    const snapshot = this.snapshot(candidate), receipt = this.receipts.get(snapshot.path);
    if (!receipt || !same(receipt.version, snapshot.version)) return undefined;
    return { ...receipt.version, full: this.full(receipt), ranges: this.ranges(snapshot, receipt), generation: receipt.generation };
  }
  canReuse(candidate: string, whole = false) {
    try {
      const path = this.path(candidate), receipt = this.receipts.get(path); if (!receipt) return false;
      const current = this.snapshot(path);
      if (!same(receipt.version, current.version)) { this.invalidate(path); return false; }
      return !whole || this.full(receipt);
    } catch { return false; }
  }
  read(input: Record<string, unknown>) {
    this.lastRead = undefined;
    const { startLine, endLine } = input;
    if (Object.keys(input).some(key => !['path', 'startLine', 'endLine'].includes(key)) || typeof input.path !== 'string' ||
        [startLine, endLine].some(n => n !== undefined && (!Number.isSafeInteger(n) || (n as number) < 1)) ||
        startLine !== undefined && endLine !== undefined && (startLine as number) > (endLine as number)) throw new Error('read_file 的 startLine/endLine 必须为有效 1-based 闭区间');
    const snapshot = this.snapshot(input.path), previous = this.receipts.get(snapshot.path);
    if (previous && !same(previous.version, snapshot.version)) this.invalidate(snapshot.path);
    const receipt = this.receipts.get(snapshot.path);
    if (!receipt) this.receipts.set(snapshot.path, { version: snapshot.version, spans: [], emptySeen: false, generation: ++this.generation });
    this.stale.delete(snapshot.path);
    const start = (startLine as number | undefined) ?? 1, end = Math.min((endLine as number | undefined) ?? snapshot.starts.length, snapshot.starts.length);
    const validRange = start <= snapshot.starts.length, sourceStart = validRange ? snapshot.starts[start - 1] : snapshot.text.length;
    const body = validRange ? snapshot.text.slice(sourceStart, snapshot.starts[end] ?? snapshot.text.length) : '';
    const header = startLine === undefined && endLine === undefined ? '' : `〔文件共 ${snapshot.starts.length} 行；本次返回 ${validRange ? `${start}..${end}` : '空范围（起始行超出总行数）'}，超出末行的范围已裁到文件末尾〕\n`;
    const observation: FileReadObservation = { path: snapshot.path, version: snapshot.version, output: header + body, bodyStart: header.length, sourceStart, bodyLength: body.length, validRange };
    this.lastRead = observation;
    if (!this.options.deferReads) this.observe(observation, [[0, observation.output.length]]);
    return observation.output;
  }
  /** Only delivery code supplies these offsets; a tool argument cannot forge a receipt. */
  observe(observation: FileReadObservation, visible: VisibleSpan[]) {
    try {
      const current = this.snapshot(observation.path), receipt = this.receipts.get(current.path);
      if (!same(current.version, observation.version)) {
        // Older delivered snapshots never replace a newer valid mutation receipt.
        if (!receipt || !same(current.version, receipt.version)) this.invalidate(current.path);
        return;
      }
      if (!receipt || !same(receipt.version, observation.version) || !observation.validRange) return;
      for (const [start, end] of visible) {
        const a = Math.max(start, observation.bodyStart), b = Math.min(end, observation.bodyStart + observation.bodyLength);
        if (b > a) receipt.spans.push([observation.sourceStart + a - observation.bodyStart, observation.sourceStart + b - observation.bodyStart]);
        if (observation.version.chars === 0 && start <= observation.bodyStart && end >= observation.bodyStart) receipt.emptySeen = true;
      }
      receipt.spans = merge(receipt.spans);
    } catch { this.invalidate(observation.path); }
  }
  private requireReceipt(snapshot: Snapshot, whole: boolean) {
    const receipt = this.receipts.get(snapshot.path);
    if (this.stale.has(snapshot.path) || receipt && !same(receipt.version, snapshot.version)) {
      this.invalidate(snapshot.path); throw new Error('文件自上次读取后已发生变化，请重新调用 read_file 后再编辑');
    }
    if (!receipt) throw new Error('修改既有文件前请先调用 read_file 读取目标文件/区域');
    if (whole && !this.full(receipt)) throw new Error('整文件覆盖前需完整读取该文件；请用 read_file 分段读齐或 read_tool_output 分页补齐，或改用 edit_file 做局部修改');
    return receipt;
  }
  private atomic(path: string, bytes: Buffer, expected?: Snapshot) {
    throwIfCancelled(this.signal);
    mkdirSync(dirname(path), { recursive: true }); this.path(path);
    const parent = lstatSync(dirname(path)), temporary = join(dirname(path), `.specpilot-edit-${randomUUID()}.tmp`);
    try {
      writeFileSync(temporary, bytes, { flag: 'wx', mode: expected?.mode ?? 0o666 });
      if (expected) chmodSync(temporary, expected.mode);
      throwIfCancelled(this.signal); this.path(path);
      const currentParent = lstatSync(dirname(path));
      if (currentParent.dev !== parent.dev || currentParent.ino !== parent.ino) throw new Error('文件父目录在写入期间发生变化，请重新读取');
      if (expected) {
        const current = this.snapshot(path);
        if (!same(expected.version, current.version)) { this.invalidate(path); throw new Error('文件自上次读取后已发生变化，请重新调用 read_file 后再编辑'); }
        renameSync(temporary, path);
      } else {
        try { linkSync(temporary, path); } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('目标文件已由其他写入创建，请调用 read_file 后再修改');
          throw error;
        }
      }
    } finally { if (existsSync(temporary)) unlinkSync(temporary); }
    const current = this.snapshot(path);
    if (current.version.sha256 !== hash(bytes)) { this.invalidate(path); throw new Error('写入后文件再次变化，请重新调用 read_file'); }
    if (!expected || expected.version.sha256 !== current.version.sha256) this.mutations++;
    return current;
  }
  write(candidate: string, content: string) {
    this.lastMutation = undefined;
    const path = this.path(candidate), bytes = textBytes(content);
    let expected: Snapshot | undefined;
    try { lstatSync(path); expected = this.snapshot(path); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (expected) this.requireReceipt(expected, true);
    const current = this.atomic(path, bytes, expected);
    this.stale.delete(path); this.receipts.set(path, { version: current.version, spans: [[0, current.text.length]], emptySeen: true, generation: ++this.generation });
    return `已写入 ${relative(this.root, path)}`;
  }
  edit(candidate: string, oldText: string, newText: string) {
    this.lastMutation = undefined;
    if (!oldText || oldText === newText) throw new Error('edit_file 需要非空且确有变化的 oldText/newText');
    textBytes(oldText); textBytes(newText);
    const snapshot = this.snapshot(candidate), receipt = this.requireReceipt(snapshot, false);
    const offset = snapshot.text.indexOf(oldText);
    if (offset < 0) throw new Error('oldText 与当前文件不匹配，请重新读取后编辑');
    if (snapshot.text.indexOf(oldText, offset + 1) >= 0) throw new Error('oldText 匹配多处，请增加上下文后编辑');
    const first = lineAt(snapshot, offset), last = lineAt(snapshot, offset + oldText.length - 1);
    const a = snapshot.starts[first - 1], b = snapshot.starts[last] ?? snapshot.text.length;
    if (!this.full(receipt) && !covers(receipt.spans, a, b)) throw new Error(`编辑目标行 ${first}..${last} 未完整读取；已读行范围 ${JSON.stringify(this.ranges(snapshot, receipt))}。请调用 read_file 补读目标区域`);
    const next = snapshot.text.slice(0, offset) + newText + snapshot.text.slice(offset + oldText.length), bytes = textBytes(next);
    const wasFull = this.full(receipt), delta = newText.length - oldText.length, end = offset + oldText.length;
    const spans: VisibleSpan[] = [[offset, offset + newText.length]];
    for (const [a, b] of receipt.spans) { if (a < offset) spans.push([a, Math.min(b, offset)]); if (b > end) spans.push([Math.max(a, end) + delta, b + delta]); }
    const current = this.atomic(snapshot.path, bytes, snapshot);
    this.stale.delete(snapshot.path); this.receipts.set(snapshot.path, { version: current.version, spans: wasFull ? [[0, next.length]] : merge(spans), emptySeen: wasFull, generation: ++this.generation });
    const firstWritten = current.starts[lineAt(current, Math.min(offset, Math.max(0, next.length - 1))) - 1];
    const lastWritten = current.starts[lineAt(current, Math.min(offset + Math.max(0, newText.length - 1), Math.max(0, next.length - 1)))] ?? next.length;
    this.lastMutation = { observation: { path: current.path, version: current.version, output: current.text, bodyStart: 0, sourceStart: 0, bodyLength: current.text.length, validRange: true }, spans: newText.length || !next.length ? [[firstWritten, lastWritten]] : [] };
    return `已局部编辑 ${relative(this.root, snapshot.path)}（唯一匹配，保留其余内容）`;
  }
}
