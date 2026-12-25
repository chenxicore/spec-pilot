// @vitest-environment node
import { execFileSync } from "node:child_process";
import { chmodSync, statSync, existsSync, mkdtempSync, mkdirSync, realpathSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { captureWorkspaceTurn, changesSinceWorkspaceTurn, frozenWorkspaceFile, recordWorkspaceBaseline, restoreWorkspaceTurn } from "./workspace-turn-files";

it.each(["bytes", "files"])("rejects the snapshot %s limit without writing a partial baseline", limit => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "workspace-turn-limit-")));
  try {
    const root = join(folder, "repo"), journal = join(folder, "turn");
    mkdirSync(root);
    if (limit === "bytes") {
      const path = join(root, "large.bin");
      writeFileSync(path, "");
      truncateSync(path, 64 * 1024 * 1024 + 1);
    } else {
      for (let index = 0; index < 6001; index++) writeFileSync(join(root, String(index)), "");
    }
    expect(() => recordWorkspaceBaseline(journal, root, [], { files: 6000, fileBytes: 64 * 1024 * 1024, bytes: 64 * 1024 * 1024 })).toThrow(expect.objectContaining({ code: "WORKSPACE_SNAPSHOT_LIMIT" }));
    expect(existsSync(join(journal, "before"))).toBe(false);
  } finally { rmSync(folder, { force: true, recursive: true }); }
});

it("captures a document and scoped diff, then keeps unrelated changes during rollback", async () => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "workspace-turn-")));
  const root = join(folder, "repo"), journal = join(folder, "turn");
  try {
    mkdirSync(root);
    writeFileSync(join(root, "main.ts"), "const localDraft = 1;\n");
    recordWorkspaceBaseline(journal, root);
    writeFileSync(join(root, "main.ts"), "const localDraft = 2;\n");
    writeFileSync(join(root, "GUIDE.md"), "# Guide\n");
    const evidence = await captureWorkspaceTurn(journal, root);
    expect(evidence.documents).toEqual(["GUIDE.md"]);
    expect(evidence.files.map(file => file.path)).toEqual(["GUIDE.md", "main.ts"]);
    expect(frozenWorkspaceFile(journal, "GUIDE.md")?.bytes.toString()).toBe("# Guide\n");
    writeFileSync(join(root, "unrelated.txt"), "local work");
    writeFileSync(join(root, "main.ts"), "const localDraft = 3;\n");
    expect(() => restoreWorkspaceTurn(journal, root)).toThrow("后来有新变化");
    expect(readFileSync(join(root, "GUIDE.md"), "utf8")).toBe("# Guide\n");
    writeFileSync(join(root, "main.ts"), "const localDraft = 2;\n");
    restoreWorkspaceTurn(journal, root);
    expect(readFileSync(join(root, "main.ts"), "utf8")).toBe("const localDraft = 1;\n");
    expect(readFileSync(join(root, "unrelated.txt"), "utf8")).toBe("local work");
    expect(() => readFileSync(join(root, "GUIDE.md"))).toThrow();
  } finally { rmSync(folder, { force: true, recursive: true }); }
});

it("skips generated directories while preserving versioned vendor files", async () => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "workspace-turn-")));
  const root = join(folder, "repo"), journal = join(folder, "turn");
  try {
    mkdirSync(root);
    for (const directory of ["vendor", "dist", "build", ".venv", "target"]) mkdirSync(join(root, directory));
    execFileSync("git", ["init", "--quiet"], { cwd: root });
    const versioned = join(root, "vendor", "managed.ts");
    writeFileSync(versioned, "export const value = 1;");
    execFileSync("git", ["add", "--", "vendor/managed.ts"], { cwd: root });
    recordWorkspaceBaseline(journal, root);
    for (const directory of ["vendor", "dist", "build", ".venv", "target"]) writeFileSync(join(root, directory, "generated.js"), "generated");
    writeFileSync(versioned, "export const value = 2;");
    expect((await captureWorkspaceTurn(journal, root)).files.map(file => file.path)).toEqual(["vendor/managed.ts"]);
    restoreWorkspaceTurn(journal, root);
    expect(readFileSync(versioned, "utf8")).toContain("value = 1");
    expect(readFileSync(join(root, "dist", "generated.js"), "utf8")).toBe("generated");
  } finally { rmSync(folder, { force: true, recursive: true }); }
});

it("replays rollback paths against a newer snapshot while keeping later manual edits detectable", async () => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "workspace-turn-")));
  const root = join(folder, "repo"), older = join(folder, "older"), latest = join(folder, "latest"), next = join(folder, "next");
  try {
    mkdirSync(root);
    writeFileSync(join(root, "existing.txt"), "original");
    recordWorkspaceBaseline(older, root);
    writeFileSync(join(root, "existing.txt"), "old turn changed this");
    writeFileSync(join(root, "introduced.txt"), "old turn added this");
    const olderEvidence = await captureWorkspaceTurn(older, root);
    recordWorkspaceBaseline(latest, root);
    writeFileSync(join(root, "other.txt"), "newer turn");
    await captureWorkspaceTurn(latest, root);
    restoreWorkspaceTurn(older, root);
    writeFileSync(join(root, "existing.txt"), "user edit after rollback");
    recordWorkspaceBaseline(next, root);
    const rollbacks = [{ directory: older, paths: olderEvidence.files.map(file => file.path) }];
    expect(changesSinceWorkspaceTurn(next, latest, rollbacks)).toEqual({ count: 1, paths: ["existing.txt"] });
    expect(readFileSync(join(root, "other.txt"), "utf8")).toBe("newer turn");
  } finally { rmSync(folder, { force: true, recursive: true }); }
});

it("withholds configured credentials and common credential formats from stored files, previews and rollback", async () => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "workspace-credential-test-")));
  const root = join(folder, "repo"), journal = join(folder, "turn");
  try {
    mkdirSync(root);
    const configured = "audit-configured-inert-sentinel";
    const secrets = [configured];
    const markers = [
      "AKIA" + "X".repeat(16),
      "sk-ant-" + "audit".repeat(9),
      'api_key="' + "sample".repeat(8) + '"',
      configured
    ];
    writeFileSync(join(root, "GUIDE.md"), configured);
    recordWorkspaceBaseline(journal, root, secrets);
    expect(JSON.parse(readFileSync(join(journal, "before", "manifest.json"), "utf8"))).toMatchObject([{ withheld: true }]);
    expect(() => readFileSync(join(journal, "before", "0"))).toThrow();
    writeFileSync(join(root, "GUIDE.md"), "# Updated guide");
    for (const [index, marker] of markers.entries()) writeFileSync(join(root, "docs-" + index + ".md"), marker);
    const evidence = await captureWorkspaceTurn(journal, root, undefined, false, secrets);
    expect(evidence.security).toBe("failed");
    expect(evidence.documents).toEqual([]);
    for (const [index, marker] of markers.entries()) {
      expect(JSON.stringify(evidence)).not.toContain(marker);
      expect(frozenWorkspaceFile(journal, "docs-" + index + ".md", secrets)).toBeUndefined();
    }
    expect(JSON.parse(readFileSync(join(journal, "after", "manifest.json"), "utf8")).filter((item: { withheld?: boolean }) => item.withheld)).toHaveLength(markers.length);
    expect(() => restoreWorkspaceTurn(journal, root, secrets)).toThrow("原文件含凭据");
    expect(readFileSync(join(root, "GUIDE.md"), "utf8")).toBe("# Updated guide");
  } finally { rmSync(folder, { force: true, recursive: true }); }
});

it("preserves the original permission bits and does not report a restored file as an IDE edit", async () => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "workspace-mode-")));
  const root = join(folder, "repo"), turn = join(folder, "turn"), next = join(folder, "next");
  try {
    mkdirSync(root);
    const file = join(root, "script.sh");
    writeFileSync(file, "before");
    chmodSync(file, 0o777);
    recordWorkspaceBaseline(turn, root);
    writeFileSync(file, "after");
    chmodSync(file, 0o700);
    await captureWorkspaceTurn(turn, root);
    const mask = process.umask(0o077);
    try { restoreWorkspaceTurn(turn, root); } finally { process.umask(mask); }
    expect(readFileSync(file, "utf8")).toBe("before");
    expect(statSync(file).mode & 0o777).toBe(0o777);
    recordWorkspaceBaseline(next, root);
    expect(changesSinceWorkspaceTurn(next, turn, [{ directory: turn, paths: ["script.sh"] }])).toEqual({ count: 0, paths: [] });
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

it("shares unchanged frozen bytes across turns without aliasing the user's working files", async () => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "workspace-turn-links-")));
  try {
    const root = join(folder, "repo"), first = join(folder, "first"), second = join(folder, "second");
    mkdirSync(root);
    writeFileSync(join(root, "main.ts"), "original");
    recordWorkspaceBaseline(first, root);
    await captureWorkspaceTurn(first, root);
    recordWorkspaceBaseline(second, root, [], undefined, first);
    expect(statSync(join(second, "before/0")).ino).toBe(statSync(join(first, "before/0")).ino);
    writeFileSync(join(root, "main.ts"), "updated");
    await captureWorkspaceTurn(second, root);
    expect(readFileSync(join(first, "after/0"), "utf8")).toBe("original");
    restoreWorkspaceTurn(second, root);
    expect(readFileSync(join(root, "main.ts"), "utf8")).toBe("original");
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
