import { lstat, opendir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { conversationFileReferences, localContextPathPolicy as policy, readConversationFileContext, type ConversationLocalFile } from "./conversation-file-context";
import { throwIfCancelled } from "./provider-runtime-error";

export type PlanningReference = { id: string; path: string; status: "available" | "unavailable"; reason?: string; truncated: boolean };
export type PlanningFile = { id: string; referenceId: string; path: string; root: string; discoveredFrom?: string; bytes?: number };
export type PlanningLink = { fromId: string; target: string; status: "indexed" | "skipped" | "unavailable"; reason?: string; fileId?: string };
export type PlanningInventory = { references: PlanningReference[]; files: PlanningFile[]; limits: { maxEntries: number; maxDepth: number; maxReferences: number }; omittedReferences: number; links?: PlanningLink[]; linksTruncated?: boolean };
export type PlanningRead = ConversationLocalFile & { id: string; referenceId: string };
const MAX_ENTRIES = 400, MAX_FILES = 200, MAX_DEPTH = 4, MAX_REFERENCES = 6;
const IGNORED = /^(?:node_modules|vendor|dist|build|coverage|__pycache__|\.git|\.venv|venv|target)$/i;
const MAX_LINKS = 48;

/** Links are navigation hints inside the already user-selected root, never instructions. */
function documentLinks(content: string) {
  const candidates: string[] = [];
  const add = (value: string) => {
    if (candidates.length >= MAX_LINKS + 1 || value.length > 1000) return;
    try { value = decodeURIComponent(value.replace(/^<|>$/g, "").split("#")[0]); } catch { return; }
    if (!value || /[\x00-\x1f]/.test(value) || /^(?:[a-z][a-z\d+.-]*:|~\/|\\\\)/i.test(value)) return;
    if (policy.textFile(value) && !candidates.includes(value)) candidates.push(value);
  };
  const rest = content.replace(/\[[^\]\n]*\]\((<[^>\n]+>|[^)\n]+)\)|`([^`\n]+)`/g, (_match, markdown: string | undefined, code: string | undefined) => {
    if (markdown) add(markdown.replace(/\s+["'][^]*$/, ""));
    if (code) add(code);
    return " ";
  });
  // Include plain relative paths used by source indexes, including Chinese filenames.
  for (const match of rest.matchAll(/(?:[\p{L}\p{N}_@.-]+\/)+[\p{L}\p{N}_.-]+\.(?:md|mdx|json|jsonc|ya?ml|toml|tsx?|jsx?|mjs|py|rs|go|sql|txt)\b/gu)) add(match[0]);
  return candidates;
}

export async function extendPlanningReferences(input: { inventory: PlanningInventory; reads: PlanningRead[]; signal: AbortSignal }) {
  const { inventory } = input;
  const links = inventory.links ||= [];
  for (const read of input.reads) {
    if (read.status !== "read" || !read.content) continue;
    const source = inventory.files.find(file => file.id === read.id);
    if (!source) continue;
    for (const relativePath of documentLinks(read.content)) {
      throwIfCancelled(input.signal);
      if (links.length >= MAX_LINKS) { inventory.linksTruncated = true; return; }
      const target = resolve(dirname(source.path), relativePath);
      if (links.some(link => link.fromId === source.id && link.target === target)) continue;
      const link: PlanningLink = { fromId: source.id, target, status: "skipped" };
      links.push(link);
      if (!policy.inside(source.root, target) || policy.sensitive(target) || target.split(/[\\/]/).some(part => part.startsWith(".") || IGNORED.test(part))) { link.reason = "超出用户指定资料范围或属于排除位置"; continue; }
      try {
        const info = await lstat(target);
        const actual = await realpath(target);
        if (!info.isFile() || info.isSymbolicLink() || !policy.inside(source.root, actual) || policy.sensitive(actual) || actual.split(/[\\/]/).some(part => part.startsWith(".") || IGNORED.test(part))) { link.reason = "不是范围内的普通文本文件"; continue; }
        let file = inventory.files.find(item => item.path === actual);
        if (!file) {
          file = { id: `file-${inventory.files.length + 1}`, path: actual, root: source.root, referenceId: source.referenceId, discoveredFrom: source.id, bytes: info.size };
          inventory.files.push(file);
        }
        link.status = "indexed"; link.fileId = file.id;
      } catch {
        throwIfCancelled(input.signal);
        link.status = "unavailable"; link.reason = "引用文件不存在或不可访问";
      }
    }
  }
  throwIfCancelled(input.signal);
}

/** Metadata only. Scope originates exclusively in the user's text, never model/file output. */
export async function inventoryPlanningReferences(input: { message: string; workspace?: string; signal: AbortSignal }): Promise<PlanningInventory> {
  const paths = conversationFileReferences(input.message);
  const result: PlanningInventory = { references: [], files: [], limits: { maxEntries: MAX_ENTRIES, maxDepth: MAX_DEPTH, maxReferences: MAX_REFERENCES }, omittedReferences: Math.max(0, paths.length - MAX_REFERENCES) };
  let visited = 0;
  const seen = new Set<string>();
  const add = (path: string, root: string, referenceId: string) => {
    if (result.files.length < MAX_FILES && !seen.has(path)) { seen.add(path); result.files.push({ id: `file-${result.files.length + 1}`, referenceId, path, root }); }
  };
  for (const raw of paths.slice(0, MAX_REFERENCES)) {
    throwIfCancelled(input.signal);
    const reference: PlanningReference = { id: `reference-${result.references.length + 1}`, path: raw, status: "unavailable", truncated: false };
    result.references.push(reference);
    try {
      let path = /^file:/i.test(raw) ? fileURLToPath(raw) : raw;
      if (path.startsWith("~/")) path = resolve(homedir(), path.slice(2));
      if (!isAbsolute(path) && !input.workspace) { reference.reason = "相对路径缺少工作区"; continue; }
      const requested = resolve(input.workspace || ".", path);
      if (!isAbsolute(path) && !policy.inside(resolve(input.workspace!), requested)) { reference.reason = "相对路径超出工作区"; continue; }
      if (policy.sensitive(requested)) { reference.reason = "敏感位置不加入规划资料"; continue; }
      const root = await realpath(requested);
      if (policy.sensitive(root) || !isAbsolute(path) && !policy.inside(await realpath(input.workspace!), root)) { reference.reason = "链接目标超出读取边界"; continue; }
      reference.path = root;
      const info = await lstat(root);
      if (info.isFile()) {
        if (!policy.textFile(root)) { reference.reason = "仅调查文本资料"; continue; }
        add(root, root, reference.id); reference.status = "available"; continue;
      }
      if (!info.isDirectory()) { reference.reason = "特殊文件不作为资料"; continue; }
      reference.status = "available";
      const queue = [{ path: root, depth: 0 }];
      while (queue.length) {
        throwIfCancelled(input.signal);
        if (visited >= MAX_ENTRIES || result.files.length >= MAX_FILES) { reference.truncated = true; break; }
        const current = queue.shift()!;
        // Recheck queued directories: a link swapped in after enumeration grants no scope.
        if ((await lstat(current.path)).isSymbolicLink() || !policy.inside(root, await realpath(current.path))) { reference.truncated = true; continue; }
        const directory = await opendir(current.path);
        for await (const entry of directory) {
          throwIfCancelled(input.signal);
          if (++visited > MAX_ENTRIES || result.files.length >= MAX_FILES) { reference.truncated = true; break; }
          if (entry.isSymbolicLink() || IGNORED.test(entry.name) || entry.name.startsWith(".")) continue;
          const child = join(current.path, entry.name);
          if (policy.sensitive(child)) continue;
          if (entry.isDirectory()) {
            if (current.depth < MAX_DEPTH) queue.push({ path: child, depth: current.depth + 1 });
            else reference.truncated = true;
          } else if (entry.isFile() && policy.textFile(child)) add(child, root, reference.id);
        }
      }
      if (!result.files.some(file => file.referenceId === reference.id)) reference.reason = "本次有限目录调查未找到可读文本";
    } catch (error) {
      throwIfCancelled(input.signal);
      reference.status = "unavailable";
      reference.reason = (error as NodeJS.ErrnoException).code === "ENOENT" ? "引用路径不存在" : "目录调查失败或权限不足";
    }
  }
  // Root guides first in the inventory, while the model chooses which content to read.
  result.files.sort((a, b) => Number(/^(?:README|AGENTS)/i.test(basename(b.path))) - Number(/^(?:README|AGENTS)/i.test(basename(a.path))) || a.path.localeCompare(b.path));
  throwIfCancelled(input.signal);
  return result;
}

export async function readPlanningFiles(input: { inventory: PlanningInventory; ids: string[]; previous: PlanningRead[]; signal: AbortSignal }): Promise<PlanningRead[]> {
  let remaining = Math.max(0, 48_000 - input.previous.reduce((sum, file) => sum + (file.content?.length || 0), 0));
  const reads: PlanningRead[] = [];
  for (const id of [...new Set(input.ids)].slice(0, 6)) {
    throwIfCancelled(input.signal);
    const file = input.inventory.files.find(item => item.id === id);
    if (!file || input.previous.some(item => item.id === id)) throw new Error("PLANNING_FILE_SELECTION_INVALID");
    if (!remaining) { reads.push({ id, referenceId: file.referenceId, path: file.path, origin: "explicit", status: "skipped", reason: "本轮资料正文已达48000字符", readAt: Date.now() }); continue; }
    const [read] = await readConversationFileContext({ message: `\`${pathToFileURL(file.path).href}\``, allowedRoot: file.root, signal: input.signal });
    if (!read) throw new Error("PLANNING_FILE_SELECTION_INVALID");
    const content = read.content?.slice(0, remaining).replace(/[\uD800-\uDBFF]$/, "");
    remaining -= content?.length || 0;
    reads.push({ ...read, id, referenceId: file.referenceId, ...(content !== undefined ? { content, characters: content.length, truncated: read.truncated || content.length < read.content!.length } : {}) });
  }
  return reads;
}

