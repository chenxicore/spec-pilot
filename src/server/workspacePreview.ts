import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, relative, resolve } from "node:path";
import { isAllowedWorkspacePath } from "./workspaceFiles";

const previewEntryCandidates = ["dist/index.html", "build/index.html", "out/index.html", "index.html"];

const previewMimeTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".avif": "image/avif",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".txt": "text/plain; charset=utf-8"
};

export type WorkspacePreviewStatus = {
  available: boolean;
  entryPath?: string;
  reason: string;
};

export function inspectWorkspacePreview(workspacePath: string): WorkspacePreviewStatus {
  const workspace = workspacePath.trim();
  if (!workspace) return { available: false, reason: "项目工作区路径未配置" };
  if (!existsSync(workspace) || !statSync(workspace).isDirectory()) return { available: false, reason: "项目工作区不可用" };
  let sourceEntryFound = false;
  for (const entryPath of previewEntryCandidates) {
    const entry = readWorkspacePreviewFile(workspace, entryPath);
    if (!entry) continue;
    if (entryReferencesSourceCode(entry.content.toString("utf8"))) { sourceEntryFound = true; continue; }
    return { available: true, entryPath, reason: entryPath === "index.html" ? "工作区静态入口可运行" : `工作区构建产物可运行 · ${entryPath}` };
  }
  return sourceEntryFound ? { available: false, reason: "工作区入口仍引用 TSX、JSX、Vue 或 Svelte 源码，请先完成项目构建" } : { available: false, reason: "工作区没有可直接运行的 index.html 或构建产物" };
}

export function readWorkspacePreviewFile(workspacePath: string, filePath: string) {
  const workspace = workspacePath.trim();
  const normalizedPath = filePath.replaceAll("\\", "/").replace(/^\/+/, "");
  if (!workspace || !normalizedPath || normalizedPath.split("/").some((part) => !part || part === "." || part === ".." || part.startsWith("."))) return undefined;
  const mimeType = previewMimeTypes[extname(normalizedPath).toLowerCase()];
  if (!mimeType || !existsSync(workspace) || !statSync(workspace).isDirectory()) return undefined;
  const workspaceRoot = realpathSync(workspace);
  const requested = resolve(workspaceRoot, normalizedPath);
  if (!existsSync(requested) || !statSync(requested).isFile()) return undefined;
  const target = realpathSync(requested);
  const targetRelativePath = relative(workspaceRoot, target);
  const normalizedTargetPath = targetRelativePath.replaceAll("\\", "/");
  if (!targetRelativePath || targetRelativePath.startsWith("..") || targetRelativePath.includes("/../") || normalizedTargetPath.split("/").some((part) => part.startsWith(".")) || !isAllowedWorkspacePath(normalizedTargetPath)) return undefined;
  return { name: normalizedPath.split("/").at(-1) || "workspace-file", mimeType, content: readFileSync(target) };
}

export function rewriteWorkspacePreviewHtml(html: string, projectId: string, entryPath: string) {
  const prefix = workspacePreviewPrefix(projectId, entryPath);
  return html
    .replace(/(<(?:script|img|source|video|audio)\b[^>]*\s(?:src|poster)=["'])\/(?!\/)/gi, `$1${prefix}`)
    .replace(/(<link\b[^>]*\shref=["'])\/(?!\/)/gi, `$1${prefix}`)
    .replace(/(<(?:img|source)\b[^>]*\ssrcset=["'])([^"']+)/gi, (_match, opening: string, value: string) => `${opening}${value.split(",").map((candidate) => { const [url, descriptor] = candidate.trim().split(/\s+/, 2); return `${url.startsWith("/") && !url.startsWith("//") ? `${prefix}${url.slice(1)}` : url}${descriptor ? ` ${descriptor}` : ""}`; }).join(", ")}`);
}

export function rewriteWorkspacePreviewCss(css: string, projectId: string, entryPath: string) {
  const prefix = workspacePreviewPrefix(projectId, entryPath);
  return css
    .replace(/url\((['"]?)\/(?!\/)/gi, `url($1${prefix}`)
    .replace(/(@import\s+['"])\/(?!\/)/gi, `$1${prefix}`);
}

function entryReferencesSourceCode(html: string) {
  return /(?:src|href)\s*=\s*["'][^"']+\.(?:tsx?|jsx|vue|svelte)(?:[?#][^"']*)?["']/i.test(html);
}

function workspacePreviewPrefix(projectId: string, entryPath: string) {
  const directory = dirname(entryPath).replaceAll("\\", "/");
  const basePath = directory === "." ? "" : `${directory.split("/").map(encodeURIComponent).join("/")}/`;
  return `/api/projects/${encodeURIComponent(projectId)}/workspace-preview/files/${basePath}`;
}
