// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readWorkspacePreviewFile } from "./workspacePreview";

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

describe("workspace preview file boundary", () => {
  it("rejects aliases whose real target is hidden or sensitive", () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-preview-boundary-"));
    roots.push(root);
    mkdirSync(join(root, ".hidden"));
    writeFileSync(join(root, ".env"), "synthetic-secret", "utf8");
    writeFileSync(join(root, ".hidden", "canary.json"), "{}", "utf8");
    symlinkSync(join(root, ".env"), join(root, "public.txt"));
    symlinkSync(join(root, ".hidden", "canary.json"), join(root, "public.json"));
    expect(readWorkspacePreviewFile(root, "public.txt")).toBeUndefined();
    expect(readWorkspacePreviewFile(root, "public.json")).toBeUndefined();
  });

  it("still serves a normal preview file", () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-preview-boundary-"));
    roots.push(root);
    writeFileSync(join(root, "index.html"), "<!doctype html><main>fixture</main>", "utf8");
    expect(readWorkspacePreviewFile(root, "index.html")?.content.toString("utf8")).toContain("fixture");
  });
});
