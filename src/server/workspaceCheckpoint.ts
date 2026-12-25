import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { Dirent } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { FileChange, RuntimeReadiness } from "../domain/project/types";
import { containsCredentialMarker } from "./code-security-review";

type ManifestEntry = { hash: string; binary: boolean };
type Manifest = Record<string, ManifestEntry>;

const ignoredDirectories = new Set([".git", ".specpilot", "node_modules", "dist"]);

export function inspectWorkspaceHealth(workspacePath: string): NonNullable<RuntimeReadiness["workspace"]> {
  const workspace = resolve(workspacePath || ".");
  if (!workspacePath.trim() || !existsSync(workspace)) return { path: workspacePath, status: "missing", fileCount: 0, message: workspacePath.trim() ? "工作区路径不存在" : "工作区路径未配置" };
  if (!statSync(workspace).isDirectory()) return { path: workspace, status: "not-directory", fileCount: 0, message: "工作区路径不是目录" };
  const fileCount = countWorkspaceFiles(workspace);
  return { path: workspace, status: fileCount > 0 ? "populated" : "empty", fileCount, message: fileCount > 0 ? `检测到 ${fileCount} 个项目文件` : "工作区当前没有项目文件" };
}

function countWorkspaceFiles(workspace: string) {
  const directories = [workspace];
  let fileCount = 0;
  let visitedEntries = 0;
  while (directories.length > 0 && visitedEntries < 5000 && fileCount < 2000) {
    const directory = directories.pop()!;
    let entries: Dirent[];
    try { entries = readdirSync(directory, { withFileTypes: true }); }
    catch { continue; }
    for (const entry of entries) {
      visitedEntries += 1;
      if (entry.isDirectory() && ignoredDirectories.has(entry.name)) continue;
      if (entry.isDirectory()) directories.push(join(directory, entry.name));
      else if (entry.isFile()) fileCount += 1;
      if (visitedEntries >= 5000 || fileCount >= 2000) break;
    }
  }
  return fileCount;
}

export function createWorkspaceCheckpoint(projectId: string, workspacePath: string) {
  const workspace = resolve(workspacePath);
  if (!existsSync(workspace) || !statSync(workspace).isDirectory()) throw new Error("工作区路径不存在或不是目录");
  const id = `checkpoint_${Date.now()}`;
  const root = resolve(process.env.SPECPILOT_CHECKPOINT_DIR || ".specpilot/checkpoints", projectId, id);
  const filesRoot = join(root, "files");
  mkdirSync(filesRoot, { recursive: true });
  const manifest = snapshotWorkspace(workspace, filesRoot);
  writeFileSync(join(root, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return { id, workspacePath: workspace, createdAt: new Date().toISOString(), fileCount: Object.keys(manifest).length };
}

export function inspectWorkspaceChanges(projectId: string, checkpointId: string, workspacePath: string): FileChange[] {
  const workspace = resolve(workspacePath);
  const root = checkpointRoot(projectId, checkpointId);
  const beforeManifest = readManifest(root);
  const afterManifest = workspaceManifest(workspace);
  const paths = [...new Set([...Object.keys(beforeManifest), ...Object.keys(afterManifest)])].sort();
  return paths.flatMap((path) => {
    const before = beforeManifest[path];
    const after = afterManifest[path];
    if (before?.hash === after?.hash) return [];
    const type: FileChange["type"] = !before ? "added" : !after ? "deleted" : "modified";
    const binary = Boolean(before?.binary || after?.binary);
    return [{ path, type, binary, diff: binary ? "二进制文件发生变化" : fileDiff(join(root, "files", path), join(workspace, path), type) }];
  });
}

export function inspectWorkspaceChangedPaths(projectId: string, checkpointId: string, workspacePath: string) {
  return compareWorkspaceManifests(readManifest(checkpointRoot(projectId, checkpointId)), workspaceManifest(resolve(workspacePath)));
}

export function compareWorkspaceManifests(before: Manifest, after: Manifest) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(path => before[path]?.hash !== after[path]?.hash).sort();
}

export function restoreWorkspaceCheckpoint(projectId: string, checkpointId: string, workspacePath: string) {
  const workspace = resolve(workspacePath);
  assertRealDirectory(workspace, "工作区");
  const root = checkpointRoot(projectId, checkpointId);
  const manifest = readManifest(root);
  const currentManifest = workspaceManifest(workspace);
  const manifestPaths = Object.keys(manifest).map((path) => normalizeCheckpointPath(path));
  const manifestSet = new Set(manifestPaths);
  for (const path of Object.keys(currentManifest)) {
    const normalizedPath = normalizeCheckpointPath(path);
    assertSafeWorkspaceTarget(workspace, normalizedPath);
    if (!manifestSet.has(normalizedPath)) rmSync(join(workspace, normalizedPath), { force: true });
  }
  for (const path of manifestPaths) {
    const source = join(root, "files", path);
    const target = join(workspace, path);
    assertSafeWorkspaceTarget(workspace, path);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(source, target, { force: true });
  }
  return Object.keys(manifest).length;
}

export function restoreWorkspaceFile(projectId: string, checkpointId: string, workspacePath: string, filePath: string) {
  const workspace = resolve(workspacePath);
  assertRealDirectory(workspace, "工作区");
  const normalizedPath = normalizeCheckpointPath(filePath);
  assertSafeWorkspaceTarget(workspace, normalizedPath);
  const target = join(workspace, normalizedPath);
  const root = checkpointRoot(projectId, checkpointId);
  const manifest = readManifest(root);
  if (manifest[normalizedPath]) {
    const source = join(root, "files", normalizedPath);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(source, target, { force: true });
    return "restored" as const;
  }
  rmSync(target, { recursive: true, force: true });
  return "removed" as const;
}

export function tryReadCheckpointManifest(projectId: string, checkpointId?: string): Manifest | undefined {
  if (!checkpointId?.trim()) return undefined;
  const root = resolve(process.env.SPECPILOT_CHECKPOINT_DIR || ".specpilot/checkpoints", projectId, checkpointId);
  if (!existsSync(join(root, "manifest.json"))) return undefined;
  try { return readManifest(root); } catch { return undefined; }
}

function checkpointRoot(projectId: string, checkpointId: string) {
  const root = resolve(process.env.SPECPILOT_CHECKPOINT_DIR || ".specpilot/checkpoints", projectId, checkpointId);
  if (!existsSync(join(root, "manifest.json"))) throw new Error("工作区检查点不存在");
  return root;
}

function readManifest(root: string) {
  return JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")) as Manifest;
}

function normalizeCheckpointPath(value: string) {
  if (typeof value !== "string" || !value || value.includes("\\") || value.startsWith("/") || value.split("/").some((part) => part === "..")) {
    throw new Error("文件路径超出工作区");
  }
  if (value.split("/").some((part) => !part || part === ".")) {
    throw new Error("检查点文件路径不安全");
  }
  return value;
}

function assertRealDirectory(path: string, label: string) {
  let stat;
  try { stat = lstatSync(path); } catch { throw new Error(`${label}路径不存在`); }
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`${label}路径不能是符号链接`);
}

/** Reject symlinked ancestors before any restore write or delete. */
function assertSafeWorkspaceTarget(workspace: string, relativePath: string) {
  normalizeCheckpointPath(relativePath);
  const target = resolve(workspace, relativePath);
  if (target !== workspace && !target.startsWith(`${workspace}/`)) throw new Error("文件路径超出工作区");
  let current = workspace;
  for (const segment of relativePath.split("/")) {
    current = join(current, segment);
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink()) throw new Error("工作区恢复目标不能经过符号链接");
    } catch (error) {
      if (error instanceof Error && error.message === "工作区恢复目标不能经过符号链接") throw error;
      break;
    }
  }
}

function snapshotWorkspace(workspace: string, destination: string) {
  const manifest: Manifest = {};
  for (const path of listWorkspaceFiles(workspace)) {
    const source = join(workspace, path);
    const target = join(destination, path);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(source, target, { force: true });
    manifest[path] = fileEntry(source);
  }
  return manifest;
}

export function workspaceManifest(workspace: string) {
  return Object.fromEntries(listWorkspaceFiles(workspace).map((path) => [path, fileEntry(join(workspace, path))]));
}

function listWorkspaceFiles(workspace: string) {
  const files: string[] = [];
  walk(workspace, workspace, files);
  return files.sort();
}

function walk(root: string, directory: string, output: string[]) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && ignoredDirectories.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) walk(root, path, output);
    else if (entry.isFile()) output.push(relative(root, path));
  }
}

function fileEntry(path: string): ManifestEntry {
  const content = readFileSync(path);
  return { hash: createHash("sha256").update(content).digest("hex"), binary: content.subarray(0, 8000).includes(0) };
}

function fileDiff(beforePath: string, afterPath: string, type: FileChange["type"]) {
  const before = type === "added" ? "/dev/null" : beforePath;
  const after = type === "deleted" ? "/dev/null" : afterPath;
  let output: string;
  try {
    output = execFileSync("git", ["diff", "--no-index", "--no-color", "--", before, after], { encoding: "utf8", maxBuffer: 512 * 1024 });
  } catch (error) {
    const value = error as Error & { stdout?: string; status?: number };
    // Incomplete output may omit credential markers outside the retained chunk.
    if (value.status !== 1) return "文件内容发生变化，差异正文未记录";
    output = value.stdout || "文件内容发生变化";
  }
  return containsCredentialMarker(output) ? "差异包含凭据标记，正文已隐藏" : output.slice(0, 30000);
}
