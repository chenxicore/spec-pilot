// @vitest-environment node
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ImageAssetMapping, Material } from "../domain/project/types";
import { loadProjectVisualReferences, packageProjectImages, packageProjectVisualReferences } from "./projectImages";
import { readGeneratedPrototype } from "./providerRuntime";

const directories: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); directories.splice(0).forEach(path => rmSync(path, { recursive: true, force: true })); });
const mapping: ImageAssetMapping = { title: "Portrait", category: "People", gallery: "Studio", order: 2, alt: "Portrait photograph", source: "User upload", kind: "photograph" };
function setup() {
  const root = mkdtempSync(join(tmpdir(), "specpilot-images-")); directories.push(root);
  const storage = join(root, "storage"); mkdirSync(storage);
  vi.stubEnv("SPECPILOT_MATERIAL_DIR", storage);
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK1cAAAAASUVORK5CYII=", "base64");
  writeFileSync(join(storage, "photo.png"), bytes);
  const material: Material = { id: "photo", type: "asset", purpose: "asset", mimeType: "image/png", label: "photo.png", storageKey: "photo.png", version: 2, imageMapping: mapping };
  return { root, storage, bytes, material };
}
describe("project image pipeline", () => {
  it("preserves image bytes and ordered mapping through artifact serialization", () => {
    const { root, bytes, material } = setup();
    packageProjectImages(root, { materials: [material, { ...material, id: "other", imageMapping: { ...mapping, order: 1 } }] });
    const manifest = JSON.parse(readFileSync(join(root, "PROJECT_IMAGES.json"), "utf8"));
    expect(manifest.assets.map((image: { order: number }) => image.order)).toEqual([1, 2]);
    expect(readFileSync(join(root, "artifact", manifest.assets[1].path))).toEqual(bytes);
    writeFileSync(join(root, "artifact/index.html"), "<!doctype html><button id='start'>Start</button>");
    writeFileSync(join(root, "artifact/specpilot-interactions.json"), JSON.stringify({ contractVersion: 1, entryPath: "index.html", interactions: [{ id: "start", label: "Start", description: "Start", steps: [{ action: "click", selector: "#start" }], expected: { selector: "#start", text: "Start" } }] }));
    const artifact = readGeneratedPrototype(root);
    const image = artifact.files.find(file => file.path === manifest.assets[1].path)!;
    expect(image.encoding).toBe("base64");
    expect(image.mimeType).toBe("image/png");
    expect(Buffer.from(image.content, image.encoding)).toEqual(bytes);
    expect(manifest.assets[1]).toMatchObject({ ...mapping, version: 2, materialId: "photo" });
  });
  it("does not promote reference images into final assets", () => {
    const { root, material } = setup();
    expect(packageProjectImages(root, { materials: [{ ...material, purpose: "reference" }] })).toBeUndefined();
  });
  it("packages stored prototype screenshots as visual context without promoting them to output assets", () => {
    const { root, bytes, material } = setup();
    const reference: Material = { ...material, type: "prototype", sourceKind: "prototype", purpose: "reference", imageMapping: undefined };
    expect(loadProjectVisualReferences({ materials: [reference] })).toEqual([{ name: "photo.png", purpose: "reference", mimeType: "image/png", bytes }]);
    const paths = packageProjectVisualReferences(root, { materials: [reference] });
    expect(paths).toEqual([join(root, "materials", "visual-reference-01.png")]);
    expect(readFileSync(paths[0])).toEqual(bytes);
    expect(JSON.parse(readFileSync(join(root, "VISUAL-INPUTS.json"), "utf8"))).toEqual([{ path: "materials/visual-reference-01.png", name: "photo.png", purpose: "reference" }]);
    expect(packageProjectImages(root, { materials: [reference] })).toBeUndefined();
    expect(readFileSync(join(root, "VISUAL-INPUTS.json"), "utf8")).not.toContain(bytes.toString("base64"));
  });
  it("rejects visual reference path traversal and invalid image bytes", () => {
    const { root, storage, material } = setup();
    const reference: Material = { ...material, type: "prototype", sourceKind: "prototype", purpose: "reference" };
    expect(() => packageProjectVisualReferences(root, { materials: [{ ...reference, storageKey: "../outside.png" }] })).toThrow("outside material storage");
    writeFileSync(join(storage, "broken.png"), "not an image");
    expect(() => packageProjectVisualReferences(root, { materials: [{ ...reference, storageKey: "broken.png" }] })).toThrow("invalid image bytes");
  });
  it("rejects source traversal and output symlinks", () => {
    const { root, material } = setup();
    expect(() => packageProjectImages(root, { materials: [{ ...material, storageKey: "../outside.png" }] })).toThrow("outside material storage");
    mkdirSync(join(root, "other")); symlinkSync(join(root, "other"), join(root, "artifact"));
    expect(() => packageProjectImages(root, { materials: [material] })).toThrow("Symlink");
  });
});
