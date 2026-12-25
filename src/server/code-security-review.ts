import { containsCredentialMarker, credentialAssignmentPattern, providerCredentialPattern } from "./process/credential-markers.mjs";
export { containsCredentialMarker };
// Independent, read-only checks scoped to candidate source and configuration.
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, opendirSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { CodeSecurityReview } from "../domain/project/types";

type SourceFile = { path: string; content: string; encoding?: string };
type Finding = CodeSecurityReview["findings"][number];
type Manifest = Record<string, { hash: string; binary: boolean }>;
const MAX_FILE = 1024 * 1024, MAX_TOTAL = 32 * MAX_FILE, MAX_ENTRIES = 12_000, MAX_FINDINGS = 64;
const ignored = new Set([".git", ".specpilot", "node_modules", "dist", ".next", ".venv", "vendor", "coverage"]);
const digest = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");

function validPath(path: string) {
  return path.length > 0 && path.length <= 1024 && !/[\\\x00-\x1f\x7f]/.test(path) && !path.includes(":") && path.split("/").every(part => part && part !== "." && part !== "..");
}
function inScope(path: string) {
  const name = basename(path);
  if (/^(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lock|composer\.lock|Cargo\.lock)$/.test(name)) return false;
  return /\.(?:[cm]?[jt]sx?|html?|md|mdx|markdown|txt|vue|svelte|astro|css|scss|py|rb|php|go|rs|java|kt|cs|cpp|c|h|swift|sh|ps1|ya?ml|json|toml|ini|conf|properties|pem|key)$/i.test(name) ||
    /^\.env(?:\.|$)|^id_(?:rsa|ed25519|ecdsa)$|^Dockerfile(?:\.|$)/i.test(name);
}
const messages: Record<string, string> = {
  "private-key": "候选内容包含私钥材料，请移除并核对凭据轮换。",
  "provider-secret": "候选内容包含符合服务端凭据格式的值，请改为运行环境注入并核对凭据轮换。",
  "dom-html-input": "外部输入直接写入 HTML 解析接口，请使用文本渲染或经过审阅的 HTML 净化。",
  "dynamic-code-input": "外部输入直接进入动态代码执行接口，请改用受约束的解析与分派。"
};
const pemDelimiter = /-----(BEGIN|END) ((?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY)-----/g;
// Pair delimiters in a single forward pass. A long, plausible but unfinished
// key is inconclusive. An isolated marker in documentation is not a finding.
function scanPrivateKeys(source: string, record: (at: number, body: string) => void) {
  let open: { at: number; bodyStart: number; type: string } | undefined;
  const finish = (end: number, complete: boolean) => {
    if (!open) return;
    const body = source.slice(open.bodyStart, end).replace(/\\[nr]|\s/g, "");
    if (complete && /^[A-Za-z0-9+/]{40,}={0,2}$/.test(body)) record(open.at, body);
    else if (/^[A-Za-z0-9+/]{40}/.test(body)) throw new Error("私钥材料不完整");
  };
  for (const marker of source.matchAll(pemDelimiter)) {
    const at = marker.index!;
    finish(at, marker[1] === "END" && marker[2] === open?.type);
    open = marker[1] === "BEGIN" ? { at, bodyStart: at + marker[0].length, type: marker[2] } : undefined;
  }
  finish(source.length, false);
}
const external = String.raw`(?:(?:window\s*\.\s*)?location\s*\.\s*(?:hash|search)|(?:input|textarea)\s*\.\s*value|(?:event|e)\s*\.\s*target\s*\.\s*value|(?:req|request)\s*\.\s*(?:query|body|params)\s*\.\s*[\w$]+)`;
// Match direct operands only, not escaped/normalized values or literal strings.
const sinks: Array<[string, RegExp]> = [
  ["dom-html-input", new RegExp(String.raw`\.\s*(?:innerHTML|outerHTML)\s*\+?=\s*${external}(?=\s*(?:[;,)}]|$))`, "gm")],
  ["dynamic-code-input", new RegExp(String.raw`\b(?:eval|Function)\s*\(\s*${external}\s*\)`, "g")]
];
function maskJsLiterals(source: string) {
  const parts: string[] = [];
  let start = 0, i = 0;
  while (i < source.length) {
    const at = i, c = source[i++];
    if (c === "/" && source[i] === "/") {
      while (i < source.length && source[i] !== "\n" && source[i] !== "\r") i++;
    } else if (c === "/" && source[i] === "*") {
      const end = source.indexOf("*/", i + 1);
      i = end < 0 ? source.length : end + 2;
    } else if (c === "'" || c === '"' || c === "`") {
      while (i < source.length) {
        const next = source[i++];
        if (next === "\\") i = Math.min(source.length, i + 1);
        else if (next === c || (c !== "`" && (next === "\n" || next === "\r"))) break;
      }
    } else continue;
    parts.push(source.slice(start, at), source.slice(at, i).replace(/[^\r\n]/g, " "));
    start = i;
  }
  parts.push(source.slice(start));
  return parts.join("");
}
type Occurrence = { finding: Finding; key: string };
function detect(path: string, source: string): Occurrence[] {
  const occurrences: Occurrence[] = [];
  const record = (rule: string, at: number, evidence: string) => {
    if (occurrences.length >= MAX_FINDINGS * 2) throw new Error("审查命中数量超过上限");
    const line = 1 + (source.slice(0, at).match(/\n/g)?.length || 0);
    const finding = { path: containsCredentialMarker(path) ? "[credential path]" : path, line, rule, message: messages[rule] };
    occurrences.push({ finding, key: digest(rule + "\0" + evidence.replace(/\s+/g, "")) });
  };
  const collect = (text: string, offset: number, rules: Array<[string, RegExp]>) => {
    for (const [rule, pattern] of rules) {
      for (const match of text.matchAll(pattern)) {
        const at = match.index!;
        // Keep an unrelated legacy receiver from canceling a newly exposed one.
        const receiver = rule === "dom-html-input" ? text.slice(Math.max(0, at - 128), at).match(/[\w$.]+\s*$/)?.[0] || "" : "";
        record(rule, offset + at, receiver + match[0]);
      }
    }
  };
  scanPrivateKeys(source, (at, body) => record("private-key", at, body));
  collect(source, 0, [["provider-secret", providerCredentialPattern], ["provider-secret", credentialAssignmentPattern]]);
  if (/\.[cm]?[jt]sx?$/i.test(path)) collect(maskJsLiterals(source), 0, sinks);
  else if (/\.(?:html?|vue|svelte|astro)$/i.test(path)) {
    const tags = /<!--|<script\b[^>]*>/gi;
    const close = /<\/script\s*>/gi;
    for (let tag = tags.exec(source); tag; tag = tags.exec(source)) {
      if (tag[0] === "<!--") {
        const end = source.indexOf("-->", tags.lastIndex);
        tags.lastIndex = end < 0 ? source.length : end + 3;
        continue;
      }
      const start = tags.lastIndex;
      close.lastIndex = start;
      const end = close.exec(source);
      tags.lastIndex = end ? close.lastIndex : source.length;
      const mime = /\s+type\s*=\s*["']?([^"'\s>]+)/i.exec(tag[0])?.[1]?.toLowerCase();
      if (mime && !["module", "text/javascript", "application/javascript", "text/ecmascript"].includes(mime)) continue;
      collect(maskJsLiterals(source.slice(start, end?.index ?? source.length)), start, sinks);
    }
  }
  return occurrences;
}
const decoder = new TextDecoder("utf-8", { fatal: true });
function sourceText(file: SourceFile) {
  if (typeof file.content !== "string" || Buffer.byteLength(file.content) > 2 * MAX_FILE) throw new Error();
  if (!file.encoding) {
    if (Buffer.byteLength(file.content) > MAX_FILE || file.content.includes("\0")) throw new Error();
    return file.content;
  }
  if (file.encoding !== "base64" || (file.content.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(file.content))) throw new Error();
  const bytes = Buffer.from(file.content, "base64");
  if (bytes.length > MAX_FILE || bytes.includes(0)) throw new Error();
  return decoder.decode(bytes);
}

function unverified(): CodeSecurityReview {
  return { status: "unverified", fingerprint: "", summary: "安全检查未完成：基线或候选文件不可完整、安全地读取，或超出检查预算。", findings: [] };
}

export function reviewCodeSecurityFiles(files: readonly SourceFile[], previousFiles: readonly SourceFile[] = []): CodeSecurityReview {
  try {
    let budget = MAX_TOTAL;
    function sources(list: readonly SourceFile[]) {
      if (list.length > MAX_ENTRIES) throw new Error();
      const sources = new Map<string, string>();
      for (const file of list) {
        if (!validPath(file.path)) throw new Error();
        if (!inScope(file.path)) continue;
        if (sources.has(file.path)) throw new Error();
        const value = sourceText(file);
        budget -= Buffer.byteLength(value);
        if (budget < 0) throw new Error();
        sources.set(file.path, value);
      }
      return sources;
    }
    const before = sources(previousFiles), after = sources(files);
    const fingerprint = createHash("sha256").update("specpilot-security-v1\0");
    const findings: Finding[] = [];
    let changed = 0;
    for (const path of [...new Set([...before.keys(), ...after.keys()])].sort()) {
      const prior = before.get(path), current = after.get(path);
      fingerprint.update(JSON.stringify([path, prior === undefined ? null : digest(prior), current === undefined ? null : digest(current)]));
      if (current === undefined || current === prior) continue;
      changed++;
      const historical = new Map<string, number>();
      if (prior !== undefined) for (const { key } of detect(path, prior)) historical.set(key, (historical.get(key) || 0) + 1);
      for (const { key, finding } of detect(path, current)) {
        const count = historical.get(key) || 0;
        if (count) historical.set(key, count - 1);
        else if (findings.length < MAX_FINDINGS) findings.push(finding);
      }
    }
    const summary = findings.length ? `本次变更新增安全风险（已列出 ${findings.length} 项），请修复后重新检查。`
      : `已检查 ${changed} 个新增或修改的支持类型文件，内置静态规则未发现新增风险。`;
    return { status: findings.length ? "failed" : "passed", summary, fingerprint: fingerprint.digest("hex"), findings };
  } catch { return unverified(); }
}

// Open a bounded regular file with O_NOFOLLOW. Reject symlinked directories
// inside the chosen root, and detect file replacement/truncation while reading.
function readFile(root: string, path: string, limit: number) {
  if (!validPath(path) || !lstatSync(root).isDirectory()) throw new Error();
  let dir = root;
  for (const part of path.split("/").slice(0, -1)) {
    dir = join(dir, part);
    if (!lstatSync(dir).isDirectory()) throw new Error();
  }
  const name = join(root, path);
  const canonicalRoot = realpathSync(root);
  if (realpathSync(name) !== join(canonicalRoot, path)) throw new Error();
  const fd = openSync(name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const initial = fstatSync(fd);
    if (!initial.isFile() || initial.size > limit) throw new Error();
    const bytes = Buffer.alloc(initial.size);
    for (let at = 0; at < bytes.length;) {
      const n = readSync(fd, bytes, at, bytes.length - at, at);
      if (!n) throw new Error();
      at += n;
    }
    const final = lstatSync(name);
    if (realpathSync(name) !== join(canonicalRoot, path)) throw new Error();
    if (final.dev !== initial.dev || final.ino !== initial.ino || final.size !== initial.size || final.ctimeMs !== initial.ctimeMs) throw new Error();
    return bytes;
  } finally { closeSync(fd); }
}

export function reviewWorkspaceSecurity(projectId: string, checkpointId: string, workspace: string): CodeSecurityReview {
  try {
    if (!workspace.trim() || !/^[\w.-]+$/.test(projectId) || projectId === "." || projectId === "..") throw new Error();
    const root = resolve(workspace);
    if (!lstatSync(root).isDirectory()) throw new Error();
    const store = resolve(process.env.SPECPILOT_CHECKPOINT_DIR || ".specpilot/checkpoints");
    let manifest: Manifest = Object.create(null);
    if (checkpointId) {
      if (!/^[\w-]+$/.test(checkpointId)) throw new Error();
      manifest = JSON.parse(decoder.decode(readFile(store, `${projectId}/${checkpointId}/manifest.json`, 4 * MAX_FILE)));
      if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) || Object.keys(manifest).length > MAX_ENTRIES) throw new Error();
      for (const [path, entry] of Object.entries(manifest)) {
        if (!validPath(path) || !entry || !/^[a-f0-9]{64}$/.test(entry.hash) || typeof entry.binary !== "boolean") throw new Error();
      }
    }
    const files: SourceFile[] = [], previous: SourceFile[] = [];
    const seen = new Set<string>();
    let entries = 0, budget = MAX_TOTAL;
    const read = (base: string, path: string) => {
      const bytes = readFile(base, path, Math.min(MAX_FILE, budget));
      budget -= bytes.length;
      if (bytes.includes(0)) throw new Error();
      return bytes;
    };
    // Record source content hashes even for unchanged/deleted paths to bind
    // the reported result to the exact in-scope candidate and baseline.
    const hashes: string[] = [];
    function walk(prefix: string) {
      if (!lstatSync(join(root, prefix)).isDirectory()) throw new Error();
      if (prefix.split("/").length > 80) throw new Error();
      const directory = opendirSync(join(root, prefix));
      try {
        for (let child = directory.readSync(); child; child = directory.readSync()) {
          if (++entries > MAX_ENTRIES) throw new Error();
          const path = prefix ? prefix + "/" + child.name : child.name;
          if (!validPath(path)) throw new Error();
          if (ignored.has(child.name)) continue;
          if (child.isDirectory()) { walk(path); continue; }
          // A directory symlink has unknown descendants. A previous checkpoint
          // also omits symlinks, so treating one as a deletion could hide code.
          if (child.isSymbolicLink()) throw new Error();
          if (!inScope(path)) continue;
          if (!child.isFile()) throw new Error();
          const bytes = read(root, path), hash = digest(bytes);
          const prior = Object.hasOwn(manifest, path) ? manifest[path] : undefined;
          seen.add(path);
          hashes.push(JSON.stringify([path, prior?.hash ?? null, hash]));
          if (hash === prior?.hash) continue;
          files.push({ path, content: decoder.decode(bytes) });
          if (prior) {
            const baseline = read(store, `${projectId}/${checkpointId}/files/${path}`);
            if (digest(baseline) !== prior.hash) throw new Error();
            previous.push({ path, content: decoder.decode(baseline) });
          }
        }
      } finally { directory.closeSync(); }
    }
    walk("");
    for (const [path, item] of Object.entries(manifest)) {
      if (!path.split("/").some(part => ignored.has(part)) && !seen.has(path) && inScope(path)) hashes.push(JSON.stringify([path, item.hash, null]));
    }
    const result = reviewCodeSecurityFiles(files, previous);
    if (result.status !== "unverified") result.fingerprint = digest(JSON.stringify(["specpilot-security-v1", hashes.sort()]));
    return result;
  } catch { return unverified(); }
}
