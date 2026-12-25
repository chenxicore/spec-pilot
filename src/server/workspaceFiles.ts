import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync, readSync, realpathSync, readdirSync, statSync } from "node:fs";
import type { Dirent } from "node:fs";
import { basename, relative, resolve } from "node:path";
import { containsCredentialMarker } from "./process/credential-markers.mjs";
import { localContextPathPolicy } from "../services/conversation-file-context";

const ignoredDirectories = new Set([".git", ".specpilot", "node_modules"]);
const MAX_WORKSPACE_FILES = 5000;
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;

export type WorkspaceFileEntry = {
  path: string;
  size: number;
  updatedAt: string;
};

export type WorkspaceFileList = {
  files: WorkspaceFileEntry[];
  truncated: boolean;
  omittedSensitive: number;
};

export function listWorkspaceFiles(workspacePath: string): WorkspaceFileList | undefined {
  return scanWorkspaceFiles(workspacePath);
}

export function prepareWorkspaceArchive(workspacePath: string, secrets: readonly string[]): { files: Array<{ path: string; content: Buffer }>; limit?: "files" | "bytes" } | undefined {
  const scanned = scanWorkspaceFiles(workspacePath);
  if (!scanned) return;
  if (scanned.truncated) return { files: [], limit: "files" };
  const files: Array<{ path: string; content: Buffer }> = [];
  let remaining = MAX_ARCHIVE_BYTES;
  for (const file of scanned.files) {
    if (containsCredentialMarker(file.path, secrets)) continue;
    // Send the same bytes we checked. Do not let the archive writer reopen a
    // live file that could have changed since the credential check.
    const source = resolveWorkspaceFile(workspacePath, file.path);
    if (!source || containsCredentialMarker(basename(source), secrets)) continue;
    const fd = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile()) continue;
      if (stat.size > remaining) return { files: [], limit: "bytes" };
      remaining -= stat.size;
      const content = Buffer.alloc(stat.size);
      let length = 0;
      while (length < content.length) {
        const count = readSync(fd, content, length, content.length - length, null);
        if (!count) break;
        length += count;
      }
      const captured = content.subarray(0, length);
      if (!containsCredentialMarker(captured.toString("utf8"), secrets)) files.push({ path: file.path, content: captured });
    } finally { closeSync(fd); }
  }
  return { files };
}

function scanWorkspaceFiles(workspacePath: string): WorkspaceFileList | undefined {
  const workspace = workspacePath.trim();
  if (!workspace || !existsSync(workspace) || !statSync(workspace).isDirectory()) return undefined;
  const workspaceRoot = realpathSync(workspace);
  const files: WorkspaceFileEntry[] = [];
  const directories = [workspaceRoot];
  let omittedSensitive = 0;
  let truncated = false;
  while (directories.length > 0) {
    const directory = directories.pop()!;
    let entries: Dirent[];
    try { entries = readdirSync(directory, { withFileTypes: true }); }
    catch { continue; }
    for (const entry of entries) {
      if (entry.isDirectory() && ignoredDirectories.has(entry.name)) continue;
      const path = resolve(directory, entry.name);
      const relativePath = relative(workspaceRoot, path).replaceAll("\\", "/");
      if (localContextPathPolicy.sensitive(relativePath)) { omittedSensitive += 1; continue; }
      if (entry.isDirectory()) { directories.push(path); continue; }
      if (!entry.isFile()) continue;
      const stats = statSync(path);
      files.push({ path: relativePath, size: stats.size, updatedAt: stats.mtime.toISOString() });
      if (files.length > MAX_WORKSPACE_FILES) { files.pop(); truncated = true; directories.length = 0; break; }
    }
  }
  files.sort((left, right) => left.path.localeCompare(right.path));
  return { files, truncated, omittedSensitive };
}

export function readWorkspaceFile(workspacePath: string, filePath: string) {
  const target = resolveWorkspaceFile(workspacePath, filePath);
  return target ? { name: basename(target), content: readFileSync(target) } : undefined;
}

function resolveWorkspaceFile(workspacePath: string, filePath: string) {
  const workspace = workspacePath.trim();
  const normalizedPath = filePath.replaceAll("\\", "/").replace(/^\/+/, "");
  if (!workspace || !isAllowedWorkspacePath(normalizedPath) || !existsSync(workspace) || !statSync(workspace).isDirectory()) return undefined;
  const workspaceRoot = realpathSync(workspace);
  const requested = resolve(workspaceRoot, normalizedPath);
  if (!existsSync(requested) || !statSync(requested).isFile()) return undefined;
  const target = realpathSync(requested);
  const targetRelativePath = relative(workspaceRoot, target).replaceAll("\\", "/");
  if (!isAllowedWorkspacePath(targetRelativePath)) return undefined;
  return target;
}

export function isAllowedWorkspacePath(path: string) {
  const parts = path.split("/");
  return Boolean(path && !parts.some((part) => !part || part === "." || part === ".." || ignoredDirectories.has(part)) && !localContextPathPolicy.sensitive(path));
}
