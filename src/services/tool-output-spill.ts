import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { containsCredentialMarker, containsCredentialValue } from "../server/process/credential-markers.mjs";
import { redactAgentCallText } from "../server/process/agent-call-records.mjs";
import type { ModelTool } from "./provider-model-client";

export type ToolOutputProjection = { text: string; visible: Array<[number, number]>; redacted: boolean; handle?: string; storedChars?: number };
type ProjectionObserver = (projection: ToolOutputProjection) => void;
export const TOOL_OUTPUT_INLINE_CHARS = 8000;
export const TOOL_OUTPUT_MAX_BYTES = 2 * 1024 * 1024;
export const TOOL_OUTPUT_SOURCE_LIMIT = "〔源输出达到采集上限，已截断〕";
const HANDLE = /^spill_[a-f0-9]{32}$/;
const MAX_RECORD_BYTES = TOOL_OUTPUT_MAX_BYTES * 6 + 16_384;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const prefix = (value: string) => value.match(/^退出码：(?:-?\d+|null)\n/)?.[0] || "";
const inside = (root: string, path: string) => { const p = relative(root, path); return !p || (!isAbsolute(p) && p !== ".." && !p.startsWith("../")); };

/** UTF-16 offsets; never split an input surrogate pair at an emitted boundary. */
export function outputSlice(value: string, start: number, end: number) {
  if (start > 0 && /[\uDC00-\uDFFF]/.test(value[start] || "") && /[\uD800-\uDBFF]/.test(value[start - 1])) start--;
  if (end < value.length && /[\uDC00-\uDFFF]/.test(value[end] || "") && /[\uD800-\uDBFF]/.test(value[end - 1])) end--;
  return { content: value.slice(start, end), start, end };
}

/** Filter the complete value before byte clipping, previews, or pagination. */
export function cleanToolOutput(value: string, secrets: readonly string[] = []) {
  let text = redactAgentCallText(value, [...secrets]);
  let remaining = containsCredentialMarker(text, secrets);
  try { remaining ||= containsCredentialValue(JSON.parse(text), secrets); } catch { /* ordinary tool text */ }
  if (remaining) text = prefix(text) + "〔输出含凭据标记，正文已隐藏〕";
  return { text, redacted: text !== value || /\[(?:已脱敏|私钥已脱敏|图片数据已省略)\]|〔输出含凭据标记，正文已隐藏〕/.test(text) };
}

function byteClip(value: string, bytes: number) {
  const buffer = Buffer.from(value);
  if (buffer.length <= bytes) return value;
  // Decode only complete UTF-8 characters (including astral characters).
  let end = bytes;
  while (end > 0 && (buffer[end] & 0xc0) === 0x80) end--;
  return buffer.subarray(0, end).toString("utf8");
}

export type ToolOutputSpillOptions = {
  directory: string; workspace: string; projectId: string; runId: string; secrets?: readonly string[];
  inlineChars?: number; maxEntryBytes?: number; maxRunBytes?: number; maxEntries?: number;
  ttlMs?: number; now?: () => number;
};
type RecordValue = {
  handle: string; projectId: string; runId: string; toolName: string;
  totalChars: number; originalChars: number; createdAt: number; expiresAt: number;
  truncated: boolean; redacted: boolean; digest: string; content: string;
};
class SpillError extends Error { constructor(readonly code: string) { super(code); } }
const fail = (code: string): never => { throw new SpillError(code); };

/** A single run's artifacts, not a workspace filesystem or a global storage service. */
export function createToolOutputSpill(options: ToolOutputSpillOptions) {
  const secrets = options.secrets || [];
  const inlineChars = options.inlineChars ?? TOOL_OUTPUT_INLINE_CHARS;
  const maxEntryBytes = options.maxEntryBytes ?? TOOL_OUTPUT_MAX_BYTES;
  const maxRunBytes = options.maxRunBytes ?? 16 * 1024 * 1024;
  const maxEntries = options.maxEntries ?? 64;
  const ttlMs = options.ttlMs ?? 7 * 24 * 3600_000;
  if (![inlineChars, maxEntryBytes, maxRunBytes, maxEntries, ttlMs].every(n => Number.isSafeInteger(n) && n > 0) ||
    inlineChars > 64_000 || maxEntryBytes > TOOL_OUTPUT_MAX_BYTES || maxRunBytes > 64 * 1024 * 1024 || maxEntries > 256) throw new Error("Invalid Spill limits");
  const now = options.now || Date.now;
  let canonical: string | undefined;
  function directory() {
    const path = resolve(options.directory);
    // Validate the nearest existing ancestor before creating anything. A symlink
    // into the workspace must never turn a failed setup into a workspace write.
    let ancestor = path;
    while (true) {
      try { lstatSync(ancestor); break; } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        const parent = resolve(ancestor, ".."); if (parent === ancestor) fail("SPILL_DIRECTORY"); ancestor = parent;
      }
    }
    const workspace = realpathSync(options.workspace);
    if (inside(workspace, path) || inside(workspace, realpathSync(ancestor))) fail("SPILL_DIRECTORY");
    mkdirSync(path, { recursive: true, mode: 0o700 });
    const stat = lstatSync(path), real = realpathSync(path);
    if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) || inside(workspace, real) || (canonical && real !== canonical)) fail("SPILL_DIRECTORY");
    canonical = real;
    return real;
  }
  function load(path: string) {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) || stat.size > MAX_RECORD_BYTES) fail("SPILL_CORRUPT");
      return JSON.parse(readFileSync(fd, "utf8")) as RecordValue;
    } finally { closeSync(fd); }
  }
  function save(toolName: string, value: { text: string; redacted: boolean }) {
    const root = directory();
    const clipped = cleanToolOutput(byteClip(value.text, maxEntryBytes), secrets);
    const content = clipped.text;
    const truncated = content.length < value.text.length || value.text.includes(TOOL_OUTPUT_SOURCE_LIMIT);
    const entries = readdirSync(root);
    if (entries.length >= maxEntries) fail("SPILL_QUOTA");
    let used = 0;
    for (const entry of entries) {
      if (!/^spill_[a-f0-9]{32}\.json$/.test(entry)) fail("SPILL_CORRUPT");
      const path = join(root, entry), stat = lstatSync(path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) fail("SPILL_CORRUPT");
      used += stat.size;
    }
    const handle = "spill_" + randomUUID().replaceAll("-", "");
    const createdAt = now();
    const record: RecordValue = { handle, projectId: options.projectId, runId: options.runId, toolName,
      totalChars: content.length, originalChars: value.text.length, createdAt, expiresAt: createdAt + ttlMs,
      truncated, redacted: value.redacted || clipped.redacted, digest: hash(content), content };
    const encoded = JSON.stringify(record);
    if (containsCredentialMarker(encoded, secrets)) fail("SPILL_REDACTION");
    if (used + Buffer.byteLength(encoded) > maxRunBytes) fail("SPILL_QUOTA");
    const temporary = join(root, handle + ".pending");
    try {
      writeFileSync(temporary, encoded, { flag: "wx", mode: 0o600 });
      renameSync(temporary, join(root, handle + ".json"));
    } finally { rmSync(temporary, { force: true }); }
    return record;
  }
  function project(toolName: string, raw: string, onProjection?: ProjectionObserver) {
    const value = cleanToolOutput(raw, secrets);
    if (value.text.length <= inlineChars) { onProjection?.({ text: value.text, redacted: value.redacted, visible: [[0, value.text.length]] }); return value.text; }
    let record: RecordValue | undefined, error = "SPILL_UNAVAILABLE";
    try { record = save(toolName, value); } catch (e) { error = e instanceof SpillError ? e.code : "SPILL_WRITE_FAILED"; }
    return previewToolOutput(value.text, { inlineChars, redacted: value.redacted, record, error, onProjection });
  }
  function read(input: Record<string, unknown>) {
    const { handle, offset = 0, limit = 8000 } = input;
    try {
      if (Object.keys(input).some(key => !["handle", "offset", "limit"].includes(key)) || typeof handle !== "string" || !HANDLE.test(handle) ||
        !Number.isSafeInteger(offset) || (offset as number) < 0 || !Number.isSafeInteger(limit) || (limit as number) < 2 || (limit as number) > 16_000) fail("SPILL_INVALID_ARGUMENT");
      const record = load(join(directory(), handle as string + ".json"));
      if (record.projectId !== options.projectId || record.runId !== options.runId) fail("SPILL_OWNER_MISMATCH");
      if (record.handle !== handle || typeof record.toolName !== "string" || typeof record.content !== "string" ||
        record.content.length !== record.totalChars || hash(record.content) !== record.digest ||
        record.toolName.length > 256 || Buffer.byteLength(record.content) > TOOL_OUTPUT_MAX_BYTES ||
        !Number.isSafeInteger(record.totalChars) || !Number.isSafeInteger(record.originalChars) || record.originalChars < record.totalChars ||
        typeof record.truncated !== "boolean" || typeof record.redacted !== "boolean" ||
        !Number.isFinite(record.createdAt) || !Number.isFinite(record.expiresAt) || record.expiresAt <= record.createdAt) fail("SPILL_CORRUPT");
      if (now() >= record.expiresAt) fail("SPILL_EXPIRED");
      const value = cleanToolOutput(record.content, secrets);
      if ((offset as number) > value.text.length) fail("SPILL_INVALID_OFFSET");
      const page = outputSlice(value.text, offset as number, Math.min(value.text.length, (offset as number) + (limit as number)));
      return { handle, toolName: cleanToolOutput(record.toolName, secrets).text, offset: page.start, totalChars: value.text.length,
        truncated: record.truncated, redacted: record.redacted || value.redacted, content: page.content, nextOffset: page.end < value.text.length ? page.end : null };
    } catch (e) {
      const code = e instanceof SpillError ? e.code : (e as NodeJS.ErrnoException).code === "ENOENT" ? "SPILL_NOT_FOUND" : "SPILL_UNAVAILABLE";
      return { error: code, content: "输出读取失败：" + code, nextOffset: null };
    }
  }
  const tool: ModelTool = {
    definition: { type: "function", function: { name: "read_tool_output", description: "按受控句柄分页读取当前项目与运行的大工具输出快照；使用返回的 nextOffset 继续。",
      parameters: { type: "object", properties: { handle: { type: "string" }, offset: { type: "integer", minimum: 0 }, limit: { type: "integer", minimum: 2, maximum: 16000 } }, required: ["handle"], additionalProperties: false } } },
    execute: async input => JSON.stringify(read(input))
  };
  // Context compaction can retain accumulated sub-threshold outputs using the
  // same atomic records, redaction, ownership, quota and expiry policy.
  function retain(toolName: string, raw: string) {
    try { const record = save(toolName, cleanToolOutput(raw, secrets)); return { handle: record.handle, totalChars: record.totalChars, truncated: record.truncated }; }
    catch { return undefined; }
  }
  return { project, read, tool, retain };
}
export type ToolOutputSpill = ReturnType<typeof createToolOutputSpill>;

function previewToolOutput(text: string, input: { inlineChars: number; redacted: boolean; record?: RecordValue; error: string; onProjection?: ProjectionObserver }) {
  const headSlice = outputSlice(text, 0, Math.min(text.length, Math.max(prefix(text).length, Math.floor(input.inlineChars / 2)))), head = headSlice.content;
  const tailSlice = outputSlice(text, Math.max(head.length, text.length - Math.floor(input.inlineChars / 8)), text.length), tail = tailSlice.content;
  input.onProjection?.({ text, redacted: input.redacted, visible: [[headSlice.start, headSlice.end], [tailSlice.start, tailSlice.end]], handle: input.record?.handle, storedChars: input.record?.totalChars });
  const reference = input.record
    ? `受控句柄：${input.record.handle}；可回查 ${input.record.totalChars} 字符；truncated: ${input.record.truncated}。调用 read_tool_output({"handle":"${input.record.handle}","offset":0})，按 nextOffset 翻页。`
    : `完整回查不可用：${input.error}；truncated: true（仅保留本次头尾预览）。`;
  return `${head}\n\n〔中段省略；总字符数 ${text.length}；redacted: ${input.redacted}〕\n${reference}\n\n${tail}`;
}

export function boundedToolOutput(toolName: string, text: string, options: { store?: ToolOutputSpill; secrets: readonly string[]; inlineChars?: number; onProjection?: ProjectionObserver }) {
  if (options.store) return options.store.project(toolName, text, options.onProjection);
  const value = cleanToolOutput(text, options.secrets);
  const inlineChars = options.inlineChars ?? TOOL_OUTPUT_INLINE_CHARS;
  if (value.text.length <= inlineChars) { options.onProjection?.({ text: value.text, redacted: value.redacted, visible: [[0, value.text.length]] }); return value.text; }
  return previewToolOutput(value.text, { inlineChars, redacted: value.redacted, error: "SPILL_NOT_CONFIGURED", onProjection: options.onProjection });
}

/** Hash a validated identity into one stable path segment; no lossy replacement collisions. */
export function spillIdentitySegment(value: string) {
  if (!value || value.length > 500 || /[\\/\x00-\x1f]/.test(value) || value === "." || value === "..") throw new Error("Invalid Spill identity");
  return hash(value);
}
