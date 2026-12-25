import { containsCredentialMarker } from "../server/process/credential-markers.mjs";
import { constants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ConversationFileSource } from "../domain/project/conversation-run";

export type ConversationLocalFile = ConversationFileSource & { content?: string };
const MAX_FILES = 6, MAX_BYTES = 128 * 1024, MAX_CHARS = 24_000, TOTAL_CHARS = 48_000;
const TEXT_EXTENSION = /\.(?:md|mdx|txt|json|jsonc|ya?ml|toml|ts|tsx|js|jsx|mjs|cjs|py|rs|go|mod|java|sql|html|css|scss|vue|svelte|xml|csv|ini|sh|rb|c|h|cpp|cs)$/i;
const SENSITIVE = /(?:^|\/)(?:\.env(?:\.[^/]*)?|\.ssh|\.aws|\.gnupg|\.codex|\.claude|\.gemini|\.antigravity|\.config|\.specpilot|\.git|\.npmrc|\.netrc|credentials?(?:\.[^/]*)?|auth(?:\.[^/]*)?|tokens?(?:\.[^/]*)?|secrets?(?:\.[^/]*)?|id_rsa|id_ed25519)(?:\/|$)|\.(?:pem|key|p12|pfx)$/i;
const normalize = (path: string) => path.replaceAll("\\", "/");
const textFile = (path: string) => TEXT_EXTENSION.test(path) || /(?:^|\/)(?:README|Dockerfile|Makefile)$/i.test(normalize(path));
const inside = (root: string, target: string) => { const path = relative(root, target); return path !== ".." && !path.startsWith("../") && !path.startsWith("..\\") && !isAbsolute(path); };

// Shared by bounded planning discovery; file bodies never grant new read scope.
export const localContextPathPolicy = { sensitive: (path: string) => SENSITIVE.test(normalize(path)), textFile, inside };

/** Extract references only from user messages, never from material/file bodies. */
export function conversationFileReferences(message: string): string[] {
  const result: string[] = [];
  const add = (raw: string) => { const value = raw.replace(/:\d+(?::\d+)?$/, ""); if (value.length <= 1000 && !/[\x00-\x1f]/u.test(value) && !/^https?:/i.test(value) && !result.includes(value)) result.push(value); };
  // Quoting supports spaces and Chinese filenames. Mask matches before bare scanning.
  const bare = message.replace(/`([^`\n]+)`|"([^"\n]+)"|'([^'\n]+)'|“([^”\n]+)”|\]\(([^)\n]+)\)/g, (match, ...args) => {
    const value = args.slice(0, 5).find(item => typeof item === "string");
    if (value && (/^(?:\/|~\/|\.\.?\/|[a-z]:[\\/]|file:\/\/)/i.test(value) || textFile(value))) { add(value); return " ".repeat(match.length); }
    return match;
  });
  const pattern = /(?:file:\/\/[^\s`"'<>，。；！？、（）()]+|(?:~\/|[a-z]:[\\/]|\.{1,2}\/|\/(?!\/))[^\s`"'<>，。；！？、（）()]+|[a-zA-Z_][\w./-]*\.(?:md|mdx|txt|json|jsonc|ya?ml|toml|ts|tsx|js|jsx|mjs|cjs|py|rs|go|mod|java|sql|html|css|scss|vue|svelte|xml|csv|ini|sh|rb|cpp|cs)\b|\b(?:README|Dockerfile|Makefile)\b)/gi;
  for (const match of bare.matchAll(pattern)) {
    if (match.index && /[a-zA-Z0-9_:/\\]/.test(bare[match.index - 1])) continue;
    // Common prose has no space after .md (e.g. README.md和这个比较).
    const value = match[0].replace(/(\.(?:md|mdx|txt|json|ya?ml|toml|tsx?|jsx?|mjs|cjs|py|rs|go|java|sql|html|css|vue|svelte))(?=[\u3400-\u9fff])[^]*$/i, "$1").replace(/:\d+(?::\d+)?$/, "").replace(/[.,;!?]+$/, "");
    add(value);
  }
  return result;
}

export async function readConversationFileContext(input: {
  message: string; interruptedMessages?: string[]; workspace?: string;
  previousFiles?: ConversationFileSource[]; signal: AbortSignal;
  allowedRoot?: string;
  /** Selected legacy consumers freeze full, already validated text for paging. */
  fullText?: boolean;
}): Promise<ConversationLocalFile[]> {
  input.signal.throwIfAborted();
  const explicit = conversationFileReferences(input.message);
  const interrupted = (input.interruptedMessages || []).flatMap(conversationFileReferences);
  const requests: Array<{ path: string; origin: ConversationFileSource["origin"] }> = [...new Set([...explicit, ...interrupted])].map(path => ({ path, origin: "explicit" }));
  if (!requests.length && /继续|刚才|这个文件|该文件|上述|同一个|continue|that file|same file/i.test(input.message)) {
    for (const file of input.previousFiles || []) if (file.status === "read") requests.push({ path: file.path, origin: "followup" });
  }
  let workspace: string | undefined;
  if (input.workspace) { try { workspace = await realpath(input.workspace); } catch { /* Explicit absolute files can still be read. */ } }
  if (!requests.length && workspace && /项目|工程|代码|架构|实现|readme|repository|workspace|code|architecture/i.test(input.message)) {
    for (const path of ["README.md", "package.json", "pyproject.toml", "Cargo.toml", "go.mod"]) {
      try { if ((await stat(resolve(workspace, path))).isFile()) requests.push({ path: resolve(workspace, path), origin: "workspace" }); } catch { /* Optional root documents. */ }
    }
  }
  const files: ConversationLocalFile[] = [], seen = new Set<string>();
  let remaining = input.fullText ? MAX_FILES * MAX_BYTES : TOTAL_CHARS;
  for (const request of requests.slice(0, MAX_FILES + 1)) {
    input.signal.throwIfAborted();
    let path = request.path;
    const source = (): ConversationFileSource => ({ path, origin: request.origin, status: "failed", readAt: Date.now() });
    if (files.length >= MAX_FILES) { files.push({ ...source(), status: "skipped", reason: `每轮最多读取 ${MAX_FILES} 个文件，其余文件未读取` }); break; }
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      if (/^file:/i.test(path)) path = fileURLToPath(path);
      if (process.platform !== "win32" && /^[a-z]:[\\/]/i.test(path)) { files.push({ ...source(), reason: "该路径属于 Windows，请使用当前主机的文件路径" }); continue; }
      if (path.startsWith("~/")) path = resolve(homedir(), path.slice(2));
      const absolute = isAbsolute(path);
      if (!absolute && !workspace) { files.push({ ...source(), reason: "相对文件路径需要绑定项目工作区" }); continue; }
      const requested = resolve(workspace || ".", path);
      if (!absolute && !inside(workspace!, requested)) { files.push({ ...source(), status: "skipped", reason: "相对路径超出项目工作区，请明确指定目标文件的绝对路径" }); continue; }
      path = requested;
      if (SENSITIVE.test(normalize(path))) { files.push({ ...source(), status: "skipped", reason: "敏感配置或凭据文件不自动加入对话" }); continue; }
      const target = await realpath(path);
      if (input.allowedRoot && !inside(input.allowedRoot, target)) { files.push({ ...source(), status: "skipped", reason: "文件已移出本轮资料目录" }); continue; }
      if (SENSITIVE.test(normalize(target)) || !absolute && !inside(workspace!, target)) { files.push({ ...source(), status: "skipped", reason: "链接目标属于敏感位置或超出项目工作区" }); continue; }
      if (seen.has(target)) continue;
      seen.add(target);
      const info = await stat(target);
      if (!info.isFile()) { files.push({ ...source(), status: "skipped", reason: "指定的是目录或特殊文件，请指定具体文本文件；未递归扫描" }); continue; }
      if (!textFile(target) && !/go\.mod$/i.test(target)) { files.push({ ...source(), status: "skipped", reason: "该格式未作为文本读取" }); continue; }
      if (remaining <= 0) { files.push({ ...source(), status: "skipped", reason: "本轮文件内容已达到总长度限制" }); continue; }
      input.signal.throwIfAborted();
      handle = await open(target, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW || 0));
      const opened = await handle.stat();
      if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino) throw new Error("FILE_CHANGED");
      if (opened.size > MAX_BYTES) { files.push({ ...source(), status: "skipped", reason: "文件超过128 KiB，请拆分或导入所需片段" }); continue; }
      const buffer = Buffer.alloc(MAX_BYTES + 1); let length = 0;
      while (length < buffer.length) { input.signal.throwIfAborted(); const read = await handle.read(buffer, length, buffer.length - length, null); if (!read.bytesRead) break; length += read.bytesRead; }
      if (length > MAX_BYTES) throw new Error("FILE_CHANGED");
      const after = await handle.stat();
      if (after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || length !== opened.size) throw new Error("FILE_CHANGED");
      const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length));
      if (text.includes("\0")) { files.push({ ...source(), status: "skipped", reason: "文件包含二进制内容" }); continue; }
      if (containsCredentialMarker(text)) { files.push({ ...source(), status: "skipped", reason: "检测到疑似凭据内容，未发送文件正文" }); continue; }
      const content = text.slice(0, Math.min(input.fullText ? MAX_BYTES : MAX_CHARS, remaining)).replace(/[\uD800-\uDBFF]$/, ""); remaining -= content.length;
      files.push({ ...source(), status: "read", content, characters: content.length, truncated: content.length < text.length, sha256: createHash("sha256").update(buffer.subarray(0, length)).digest("hex") });
    } catch (error) {
      input.signal.throwIfAborted();
      const code = (error as NodeJS.ErrnoException).code;
      files.push({ ...source(), reason: code === "ENOENT" ? "文件不存在" : code === "EACCES" || code === "EPERM" ? "文件读取权限不足" : error instanceof TypeError ? "文件不是有效的UTF-8文本" : "读取期间文件变化或读取失败，请重试" });
    } finally { await handle?.close(); }
  }
  input.signal.throwIfAborted();
  return files;
}
