import { workspaceArtifactPaths } from "./workspace-artifact-dependencies";
import { checkWorkspaceAcceptance } from "./workspace-acceptance";
import type { WorkspaceAcceptancePlan } from "../domain/project/workspace-acceptance";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, linkSync, mkdtempSync, existsSync, lstatSync, readFileSync, readdirSync, writeFileSync, rmSync, mkdirSync, realpathSync, renameSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { localContextPathPolicy } from "../services/conversation-file-context";
import { ProjectServiceError } from "../services/projectServiceHelpers";
import { reviewCodeSecurityFiles, containsCredentialMarker } from "./code-security-review";
import { frozenRunPreviewCsp } from "./local-request-boundary";
import { isolatedPrototypeContext, withPrototypeBrowser } from "./prototype-browser-session";
import type { WorkspaceTurnEvidence } from "../domain/project/workspace-turn";

const DEFAULT_LIMITS = { files: 50000, bytes: 512 * 1024 * 1024, fileBytes: 64 * 1024 * 1024 };
const REVIEW_BYTES = 64 * 1024 * 1024;
const ignored = new Set([".git", ".specpilot", "node_modules", ".next", ".cache", "coverage"]);
const generatedDirectories = new Set(["dist", "build", ".venv", "target", "vendor", "__pycache__", ".turbo", ".vite"]);

function trackedWorkspacePaths(root: string) {
  try {
    const paths = new Set(execFileSync("git", ["ls-files", "-z", "--cached", "--", "."], {
      cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000, maxBuffer: 8 * 1024 * 1024
    }).split("\0").filter(Boolean));
    const parents = new Set<string>();
    for (const path of paths) for (let parent = dirname(path); parent !== "."; parent = dirname(parent)) parents.add(parent);
    return { paths, parents };
  } catch {
    return { paths: new Set<string>(), parents: new Set<string>() };
  }
}
const previewTypes = /\.(?:html?|css|m?js|png|jpe?g|webp|gif|svg|avif|ico|woff2?|ttf)$/i;

const mimeTypes: Record<string, string> = { ".html":"text/html", ".htm":"text/html", ".css":"text/css", ".js":"text/javascript", ".mjs":"text/javascript", ".png":"image/png", ".jpg":"image/jpeg", ".jpeg":"image/jpeg", ".webp":"image/webp", ".avif":"image/avif", ".gif":"image/gif", ".svg":"image/svg+xml", ".ico":"image/x-icon", ".woff":"font/woff", ".woff2":"font/woff2", ".ttf":"font/ttf", ".md":"text/plain", ".markdown":"text/plain" };
const lookup = (path: string) => mimeTypes[extname(path).toLowerCase()];
function textDiff(path: string, before: string, after: string) {
  const left = before.split("\n"), right = after.split("\n");
  let start = 0, tail = 0;
  while (start < Math.min(left.length, right.length) && left[start] === right[start]) start++;
  while (tail < Math.min(left.length, right.length) - start && left[left.length - 1 - tail] === right[right.length - 1 - tail]) tail++;
  return ["--- " + path, "+++ " + path, "@@ " + (start + 1) + " @@", ...left.slice(start, left.length - tail).map(line => "-" + line), ...right.slice(start, right.length - tail).map(line => "+" + line)].join("\n").slice(0,16000);
}

type Entry = { hash: string; mode: number; size: number; stored?: string; readonly bytes?: Buffer };
type Snapshot = Map<string, Entry>;
type ManifestRow = { path: string; hash: string; mode: number; size?: number; withheld?: boolean };

function capture(directory: string, root: string, secrets: readonly string[], before?: Snapshot, limits = DEFAULT_LIMITS) {
  const rows: ManifestRow[] = [];
  let total = 0;
  let seen = 0;
  const tracked = trackedWorkspacePaths(root);
  mkdirSync(dirname(directory), { recursive: true, mode: 0o700 });
  const staging = mkdtempSync(directory + "-pending-");
  const walk = (current: string, inGeneratedDirectory = false) => {
    for (const item of readdirSync(current, { withFileTypes: true })) {
      const fullPath = join(current, item.name);
      const path = relative(root, fullPath);
      if (ignored.has(item.name) || containsCredentialMarker(path, secrets) || localContextPathPolicy.sensitive(path) || item.isSymbolicLink()) continue;
      const generated = inGeneratedDirectory || item.isDirectory() && generatedDirectories.has(item.name);
      if (generated && !(item.isDirectory() ? tracked.parents.has(path) : tracked.paths.has(path))) continue;
      if (++seen > limits.files * 2) throw new ProjectServiceError("WORKSPACE_SNAPSHOT_LIMIT", "工作区文件过多");
      if (item.isDirectory()) { walk(fullPath, generated); continue; }
      if (!item.isFile()) continue;
      const stat = lstatSync(fullPath);
      total += stat.size;
      if (!stat.isFile() || rows.length >= limits.files || stat.size > limits.fileBytes || total > limits.bytes) {
        throw new ProjectServiceError("WORKSPACE_SNAPSHOT_LIMIT", "工作区超过快照的文件数或字节上限");
      }
      const bytes = readFileSync(fullPath);
      const hash = createHash("sha256").update(bytes).digest("hex");
      const withheld = containsCredentialMarker(bytes.toString("utf8"), secrets);
      if (!withheld) {
        const target = join(staging, String(rows.length));
        const prior = before?.get(path);
        if (prior?.stored && prior.hash === hash) linkSync(prior.stored, target);
        else writeFileSync(target, bytes, { mode: 0o600 });
      }
      rows.push({ path, hash, mode: stat.mode & 0o777, size: bytes.length, ...(withheld ? { withheld: true } : {}) });
    }
  };
  try {
    walk(root);
    writeFileSync(join(staging, "manifest.json"), JSON.stringify(rows), { mode: 0o600 });
    // A restarted evidence capture may encounter its already committed snapshot.
    if (!existsSync(directory)) renameSync(staging, directory);
  } finally { rmSync(staging, { recursive: true, force: true }); }
}

export function recordWorkspaceBaseline(directory: string, root: string, secrets: readonly string[] = [], limits = DEFAULT_LIMITS, previousDirectory?: string) {
  const prior = previousDirectory && join(previousDirectory, "after");
  const snapshot = prior && existsSync(join(prior, "manifest.json")) ? load(prior, secrets) : undefined;
  capture(join(directory, "before"), root, secrets, snapshot, limits);
}

/** Compare already-recorded manifests without reopening file contents. */
export function changesSinceWorkspaceTurn(currentDirectory: string, previousDirectory: string, rollbacks: Array<{ directory: string; paths: string[] }> = []) {
  type EntryMeta = { path: string; hash: string; mode: number };
  const entries = (directory: string, kind: "before" | "after") => {
    const data: EntryMeta[] = JSON.parse(readFileSync(join(directory, kind, "manifest.json"), "utf8"));
    return new Map(data.map(entry => [entry.path, entry.hash + ":" + entry.mode]));
  };
  try {
    const frozen = existsSync(join(previousDirectory, "after", "manifest.json"));
    const before = entries(previousDirectory, frozen ? "after" : "before");
    // A rollback restores only files changed by that turn. Keep the newer
    // snapshot for all other files and apply recorded rollbacks in order.
    for (const rollback of rollbacks) {
      const restored = entries(rollback.directory, "before");
      for (const path of rollback.paths) {
        const entry = restored.get(path);
        if (entry === undefined) before.delete(path);
        else before.set(path, entry);
      }
    }
    const now = entries(currentDirectory, "before");
    const paths = [...new Set([...before.keys(), ...now.keys()])].filter(path => before.get(path) !== now.get(path)).sort();
    return { count: paths.length, paths: paths.slice(0, 30) };
  } catch { return undefined; }
}

function load(directory: string, secrets: readonly string[]): Snapshot {
  const entries: ManifestRow[] = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"));
  return new Map(entries.map(({ path, hash, mode, withheld, size }, index) => {
    const stored = withheld ? undefined : join(directory, String(index));
    return [path, { hash, mode, stored, size: size ?? (stored ? lstatSync(stored).size : 0), get bytes() {
      if (!stored) return undefined;
      const bytes = readFileSync(stored);
      return containsCredentialMarker(bytes.toString("utf8"), secrets) ? undefined : bytes;
    } }];
  }));
}

const fingerprint = (entry?: Entry) => entry && entry.hash + ":" + entry.mode;
const changed = (before: Snapshot, after: Snapshot) => [...new Set([...before.keys(), ...after.keys()])].filter(path => fingerprint(before.get(path)) !== fingerprint(after.get(path))).sort();
const isText = (bytes: Buffer) => !bytes.subarray(0, 8000).includes(0);

export async function captureWorkspaceTurn(directory: string, root: string, signal?: AbortSignal, incomplete = false, secrets: readonly string[] = [], acceptancePlan?: WorkspaceAcceptancePlan): Promise<WorkspaceTurnEvidence> {
  const before = load(join(directory, "before"), secrets);
  capture(join(directory, "after"), root, secrets, before);
  const after = load(join(directory, "after"), secrets);
  const paths = changed(before, after);
  const sourceFiles = (snapshot: Snapshot) => paths.flatMap(path => {
    const bytes = snapshot.get(path)?.bytes;
    return bytes && isText(bytes) ? [{ path, content: bytes.toString("utf8") }] : [];
  });
  const reviewSize = paths.reduce((sum, path) => sum + (before.get(path)?.size ?? 0) + (after.get(path)?.size ?? 0), 0);
  const security = reviewSize > REVIEW_BYTES ? "unverified" : paths.some(path => after.has(path) && !after.get(path)?.bytes)
    ? "failed" : reviewCodeSecurityFiles(sourceFiles(after), sourceFiles(before)).status;
  const files = paths.map(path => {
    const old = before.get(path), next = after.get(path);
    const type = !old ? "added" as const : !next ? "deleted" as const : "modified" as const;
    if (security !== "passed") return { path, type, binary: false, diff: "差异待检查" };
    const left = old?.bytes, right = next?.bytes;
    if ((old && !left) || (next && !right)) return { path, type, binary: false, diff: "差异待检查" };
    const binary = Boolean((left && !isText(left)) || (right && !isText(right)));
    const diff = binary ? "二进制文件已变化" : (left?.length ?? 0) + (right?.length ?? 0) > 256000 ? "文件过大，差异未展开"
      : textDiff(path, left?.toString("utf8") ?? "", right?.toString("utf8") ?? "");
    return { path, type, binary, diff };
  });
  // Keep prior files for rollback and only expose artifacts from the frozen result.

  const documents = !incomplete && security === "passed" ? paths.filter(path => /\.(?:md|markdown)$/i.test(path) && Boolean(after.get(path)?.bytes)) : [];
  const previews: WorkspaceTurnEvidence["previews"] = [];
  const candidates = [...after].filter(([path, entry]) => entry.stored && previewTypes.test(path));
  const needsBrowser = security === "passed" && !incomplete && (paths.some(path => previewTypes.test(path)) || Boolean(acceptancePlan?.scenarios.length && paths.length));
  const oversizePreview = candidates.reduce((sum, [, entry]) => sum + entry.size, 0) > REVIEW_BYTES;
  if (needsBrowser && oversizePreview) {
    for (const [path] of candidates.filter(([path]) => /\.html?$/i.test(path)).slice(0, 6)) previews.push({ path, status: "failed", detail: "浏览器资源超出预览预算，待独立验证" });
  }
  const browserFiles = !needsBrowser || oversizePreview ? [] : candidates.flatMap(([path, entry]) => {
    const bytes = entry.bytes;
    return bytes ? [{ path, mimeType: lookup(path) || "application/octet-stream", content: bytes.toString("base64"), encoding: "base64" as const }] : [];
  });
  const pages = !incomplete && paths.some(path => previewTypes.test(path)) ? browserFiles.filter(file => /\.html?$/i.test(file.path)).slice(0, 6) : [];
  if (security === "passed" && pages.length) {
    try {
      await withPrototypeBrowser({ files: browserFiles }, { signal, timeoutMs: 20000, documentCsp: frozenRunPreviewCsp(true) }, async session => {
        for (const entry of pages) {
          const issues: string[] = [];
          for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
            const context = await isolatedPrototypeContext(session, viewport, issues);
            try {
              const page = await context.newPage();
              await page.exposeBinding("__specpilotPreviewPolicyViolation", () => {
                if (!issues.includes("页面依赖被预览策略拦截")) issues.push("页面依赖被预览策略拦截");
              });
              await page.addInitScript(() => {
                document.addEventListener("securitypolicyviolation", () => {
                  void (window as unknown as { __specpilotPreviewPolicyViolation(): Promise<void> }).__specpilotPreviewPolicyViolation();
                });
              });
              await page.goto(session.origin + "/" + entry.path.split("/").map(encodeURIComponent).join("/"), { waitUntil: "load", timeout: Math.min(5000, session.remaining()) });
              if (!await page.locator("body").isVisible()) issues.push("页面没有可见内容");
              if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) issues.push(viewport.width + "px 视口存在整页横向溢出");
            } catch { issues.push(viewport.width + "px 视口加载失败"); }
            finally { await context.close(); }
          }
          previews.push({ path: entry.path, status: issues.length ? "failed" : "passed", detail: issues.length ? (issues.find(issue => issue.includes("视口")) || "页面加载或运行检查有异常") : "桌面和手机视口加载通过，业务交互待验收" });
        }
      });
    } catch {
      signal?.throwIfAborted();
      for (const page of pages.filter(item => !previews.some(entry => entry.path === item.path))) previews.push({ path: page.path, status: "failed", detail: "浏览器检查未完成" });
    }
  }
  const acceptance = acceptancePlan?.scenarios.length && paths.length ? security === "passed" && !incomplete && !oversizePreview
    ? await checkWorkspaceAcceptance(browserFiles, acceptancePlan, signal)
    : { version: acceptancePlan.version, checkedAt: new Date().toISOString(), status: "unverified" as const, results: [] } : undefined;
  return { files, documents, previews, security, ...(acceptance ? { acceptance } : {}), ...(incomplete ? { incomplete: true } : {}) };
}

export function frozenWorkspaceFile(directory: string, path: string, secrets: readonly string[] = []) {
  if (containsCredentialMarker(path, secrets) || localContextPathPolicy.sensitive(path) || (!previewTypes.test(path) && !/\.(?:md|markdown)$/i.test(path))) return;
  const entries: Array<{ path: string; withheld?: boolean }> = JSON.parse(readFileSync(join(directory, "after", "manifest.json"), "utf8"));
  const index = entries.findIndex(entry => entry.path === path);
  if (index < 0 || entries[index].withheld) return;
  const bytes = readFileSync(join(directory, "after", String(index)));
  if (!containsCredentialMarker(bytes.toString("utf8"), secrets)) return { bytes, mime: lookup(path) || "application/octet-stream" };
}

export function restoreWorkspaceTurn(directory: string, root: string, secrets: readonly string[] = []) {
  const before = load(join(directory, "before"), secrets), after = load(join(directory, "after"), secrets);
  const changes = changed(before, after);
  const assertTarget = (path: string) => {
    const target = resolve(root, path);
    if (!localContextPathPolicy.inside(root, target) || realpathSync(root) !== root) throw new ProjectServiceError("WORKSPACE_STALE", "工作区路径已改变");
    let currentPath = root;
    for (const part of path.split("/")) {
      currentPath = join(currentPath, part);
      const stat = lstatSync(currentPath, { throwIfNoEntry: false });
      if (stat?.isSymbolicLink() || (stat && currentPath !== target && !stat.isDirectory()) || (currentPath === target && stat && !stat.isFile())) {
        throw new ProjectServiceError("WORKSPACE_STALE", "撤回目标位置已变化");
      }
    }
    return target;
  };
  const targets = changes.map(path => {
    if (before.has(path) && !before.get(path)?.bytes) throw new ProjectServiceError("WORKSPACE_STALE", "撤回所需的原文件含凭据，未保存正文。请先核对工作区。");
    const target = assertTarget(path);
    const stat = lstatSync(target, { throwIfNoEntry: false });
    const old = after.get(path);
    const matches = !stat ? !old : old && (stat.mode & 0o777) === old.mode
      && createHash("sha256").update(readFileSync(target)).digest("hex") === old.hash;
    if (!matches) throw new ProjectServiceError("WORKSPACE_STALE", "本轮修改过的文件后来有新变化，请先核对差异");
    return target;
  });
  for (const [index, path] of changes.entries()) {
    const target = targets[index], old = before.get(path);
    if (!old) { rmSync(target); continue; }
    mkdirSync(dirname(target), { recursive: true });
    const tmp = target + ".specpilot-restore-" + process.pid;
    writeFileSync(tmp, old.bytes!, { mode: old.mode, flag: "wx" });
    try { chmodSync(tmp, old.mode); renameSync(tmp, target); } finally { rmSync(tmp, { force: true }); }
  }
}

/** A bounded, filtered copy of an immutable snapshot for host checks and handoff. */
export function frozenWorkspaceFiles(directory: string, secrets: readonly string[] = [], selected?: string[], includeDependencies = false) {
  const after = load(join(directory, "after"), secrets);
  const paths = selected && includeDependencies ? workspaceArtifactPaths(selected, path => {
    if (localContextPathPolicy.sensitive(path) || containsCredentialMarker(path, secrets)) return undefined;
    return after.get(path)?.bytes;
  }) : selected ?? [...after.keys()].filter(path => previewTypes.test(path));
  if (paths.length > 200) throw new ProjectServiceError("WORKSPACE_CONTEXT_LIMIT", "所选成果文件超过 200 个，请缩小交接范围");
  let total = 0;
  return paths.map(path => {
    const entry = after.get(path);
    if (!entry || !entry.bytes || localContextPathPolicy.sensitive(path) || containsCredentialMarker(path, secrets)) {
      throw new ProjectServiceError("WORKSPACE_CONTEXT_INVALID", "所选成果文件缺失或含敏感信息");
    }
    total += entry.size;
    if (total > 16 * 1024 * 1024) throw new ProjectServiceError("WORKSPACE_CONTEXT_LIMIT", "所选成果超过 16 MiB，请缩小交接范围");
    return { path, mimeType: lookup(path) || "application/octet-stream", content: entry.bytes.toString("base64"), encoding: "base64" as const };
  });
}
