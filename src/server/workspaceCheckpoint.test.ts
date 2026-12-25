import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkspaceCheckpoint, inspectWorkspaceChangedPaths, inspectWorkspaceChanges, inspectWorkspaceHealth, restoreWorkspaceCheckpoint, restoreWorkspaceFile } from "./workspaceCheckpoint";

const directories: string[] = [];
const previousCheckpointDirectory = process.env.SPECPILOT_CHECKPOINT_DIR;

afterEach(() => {
  directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true }));
  if (previousCheckpointDirectory === undefined) delete process.env.SPECPILOT_CHECKPOINT_DIR;
  else process.env.SPECPILOT_CHECKPOINT_DIR = previousCheckpointDirectory;
});

describe("workspace checkpoints", () => {
  it("treats empty nested directories as an empty workspace", () => {
    const workspace = mkdtempSync(join(tmpdir(), "specpilot-workspace-health-"));
    directories.push(workspace);
    mkdirSync(join(workspace, "docs"));
    mkdirSync(join(workspace, "test"));
    expect(inspectWorkspaceHealth(workspace)).toEqual({ path: workspace, status: "empty", fileCount: 0, message: "工作区当前没有项目文件" });
    writeFileSync(join(workspace, "docs", "README.md"), "project\n", "utf8");
    expect(inspectWorkspaceHealth(workspace)).toEqual({ path: workspace, status: "populated", fileCount: 1, message: "检测到 1 个项目文件" });
  });

  it("records added, modified and deleted files and restores the real workspace", () => {
    const workspace = mkdtempSync(join(tmpdir(), "specpilot-workspace-"));
    const checkpoints = mkdtempSync(join(tmpdir(), "specpilot-checkpoints-"));
    directories.push(workspace, checkpoints);
    process.env.SPECPILOT_CHECKPOINT_DIR = checkpoints;
    writeFileSync(join(workspace, "keep.txt"), "before\n", "utf8");
    writeFileSync(join(workspace, "delete.txt"), "restore me\n", "utf8");

    const checkpoint = createWorkspaceCheckpoint("project_test", workspace);
    expect(inspectWorkspaceChangedPaths("project_test", checkpoint.id, workspace)).toEqual([]);
    writeFileSync(join(workspace, "keep.txt"), "after\n", "utf8");
    writeFileSync(join(workspace, "added.txt"), "new\n", "utf8");
    rmSync(join(workspace, "delete.txt"));

    const changes = inspectWorkspaceChanges("project_test", checkpoint.id, workspace);
    expect(inspectWorkspaceChangedPaths("project_test", checkpoint.id, workspace)).toEqual(["added.txt", "delete.txt", "keep.txt"]);
    expect(changes.map((change) => [change.path, change.type])).toEqual([
      ["added.txt", "added"],
      ["delete.txt", "deleted"],
      ["keep.txt", "modified"]
    ]);
    expect(changes.find((change) => change.path === "keep.txt")?.diff).toContain("after");

    restoreWorkspaceFile("project_test", checkpoint.id, workspace, "keep.txt");
    restoreWorkspaceFile("project_test", checkpoint.id, workspace, "added.txt");
    expect(readFileSync(join(workspace, "keep.txt"), "utf8")).toBe("before\n");
    expect(() => readFileSync(join(workspace, "added.txt"), "utf8")).toThrow();
    expect(() => restoreWorkspaceFile("project_test", checkpoint.id, workspace, "../outside.txt")).toThrow("文件路径超出工作区");

    restoreWorkspaceCheckpoint("project_test", checkpoint.id, workspace);
    expect(inspectWorkspaceChangedPaths("project_test", checkpoint.id, workspace)).toEqual([]);
    expect(readFileSync(join(workspace, "keep.txt"), "utf8")).toBe("before\n");
    expect(readFileSync(join(workspace, "delete.txt"), "utf8")).toBe("restore me\n");
    expect(() => readFileSync(join(workspace, "added.txt"), "utf8")).toThrow();
  });

  it("rejects symlinked restore targets before touching outside files", () => {
    const workspace = mkdtempSync(join(tmpdir(), "specpilot-workspace-symlink-"));
    const outside = mkdtempSync(join(tmpdir(), "specpilot-workspace-outside-"));
    const checkpoints = mkdtempSync(join(tmpdir(), "specpilot-checkpoints-symlink-"));
    directories.push(workspace, outside, checkpoints);
    process.env.SPECPILOT_CHECKPOINT_DIR = checkpoints;
    mkdirSync(join(workspace, "nested"));
    writeFileSync(join(workspace, "nested", "config.txt"), "inside\n", "utf8");
    const checkpoint = createWorkspaceCheckpoint("project_symlink", workspace);
    rmSync(join(workspace, "nested"), { recursive: true, force: true });
    symlinkSync(outside, join(workspace, "nested"), "dir");
    writeFileSync(join(outside, "config.txt"), "outside-before\n", "utf8");

    expect(() => restoreWorkspaceFile("project_symlink", checkpoint.id, workspace, "nested/config.txt")).toThrow("符号链接");
    expect(readFileSync(join(outside, "config.txt"), "utf8")).toBe("outside-before\n");
  });
});
