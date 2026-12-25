import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getOfficialMaterial } from "../domain/material/officialCatalog";
import type { PrototypeGenerationContext } from "../domain/project/types";
import { packagePrototypeAssets } from "./prototype-assets";
import { readAndRepairPrototype } from "./providerRuntime";

const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "prototype-assets-"));
  roots.push(root);
  const pack = getOfficialMaterial("official_asset_pack_saas")!;
  const context: PrototypeGenerationContext = { selectedAt: new Date().toISOString(), assetPacks: [{ id: pack.id, label: pack.label, description: pack.description, source: "official", kind: "asset-pack", version: 1, files: pack.files }] };
  return { root, context };
}
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { force: true, recursive: true })));

describe("prototype asset packaging", () => {
  it("copies all seven selected SaaS assets, excludes previews and preserves edits", () => {
    const { root, context } = fixture();
    packagePrototypeAssets(root, context);
    const assets = context.assetPacks[0].files.filter((file) => file.role === "asset");
    expect(assets).toHaveLength(7);
    for (const file of assets) expect(readFileSync(join(root, "artifact", file.path), "utf8")).toBe(file.content);
    for (const file of context.assetPacks[0].files.filter((file) => file.role !== "asset")) expect(existsSync(join(root, "artifact", file.path))).toBe(false);
    const target = join(root, "artifact", assets[0].path);
    writeFileSync(target, "edited asset");
    packagePrototypeAssets(root, context);
    expect(readFileSync(target, "utf8")).toBe("edited asset");
  });

  it("maps workspace-prefixed HTML and CSS URLs to canonical paths, including nested pages", () => {
    const { root, context } = fixture();
    mkdirSync(join(root, "artifact/pages"), { recursive: true });
    const html = '<img src="../source-assets/icons/search/icon.svg?v=1#icon"><a href="https://site.test/source-assets/icons/search/icon.svg">source-assets/icons/search/icon.svg</a><script>const x="source-assets/icons/search/icon.svg";</script>';
    writeFileSync(join(root, "artifact/pages/detail.html"), html);
    writeFileSync(join(root, "artifact/styles.css"), '.icon{background:url("./source-assets/icons/search/icon.svg")} .unknown{background:url(source-assets/unknown.svg)}');
    packagePrototypeAssets(root, context);
    expect(readFileSync(join(root, "artifact/pages/detail.html"), "utf8")).toBe(html.replace('src="../source-assets/', 'src="../'));
    expect(readFileSync(join(root, "artifact/styles.css"), "utf8")).toContain('url("icons/search/icon.svg")');
    expect(readFileSync(join(root, "artifact/styles.css"), "utf8")).toContain("url(source-assets/unknown.svg)");
  });

  it("packages only the selected subset and ignores unselected files", () => {
    const { root, context } = fixture();
    context.assetPacks[0].files = context.assetPacks[0].files.filter((file) => file.path === "icons/search/icon.svg");
    packagePrototypeAssets(root, context);
    expect(existsSync(join(root, "artifact/icons/search/icon.svg"))).toBe(true);
    expect(existsSync(join(root, "artifact/icons/settings/icon.svg"))).toBe(false);
  });

  it("fails on conflicting content or paths outside the artifact", () => {
    const { root, context } = fixture();
    const file = context.assetPacks[0].files.find((file) => file.role === "asset")!;
    context.assetPacks[0].files = [file, { ...file, content: "conflict" }];
    expect(() => packagePrototypeAssets(root, context)).toThrow("Conflicting");
    context.assetPacks[0].files = [{ ...file, path: "../outside.svg" }];
    expect(() => packagePrototypeAssets(root, context)).toThrow("Invalid");
    expect(existsSync(join(root, "outside.svg"))).toBe(false);
  });

  it("does not write through symlinked asset directories", () => {
    const { root, context } = fixture();
    mkdirSync(join(root, "elsewhere"));
    symlinkSync(join(root, "elsewhere"), join(root, "artifact"));
    expect(() => packagePrototypeAssets(root, context)).toThrow("Symlink");
  });

  it("fills missing resources before quality validation without an Agent repair call", async () => {
    const { root, context } = fixture();
    mkdirSync(join(root, "artifact"));
    writeFileSync(join(root, "artifact/index.html"), `<html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:720px){main{padding:16px}}</style></head><body><main><button id="start">Start</button>${"<section>Product content</section>".repeat(100)}</main></body></html>`);
    writeFileSync(join(root, "artifact/specpilot-interactions.json"), JSON.stringify({ contractVersion: 1, entryPath: "index.html", interactions: [{ id: "start", label: "Start", description: "Start", steps: [{ action: "click", selector: "#start" }], expected: { selector: "main", text: "Product content" } }] }));
    const repair = vi.fn(async () => {});
    const result = await readAndRepairPrototype(root, repair, { generationContext: context });
    expect(result.files).toHaveLength(8);
    expect(repair).not.toHaveBeenCalled();
  });
});
