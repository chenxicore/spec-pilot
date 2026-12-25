import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { isRasterImage } from "../domain/material/imageMapping";
import { ANALYSIS_IMAGE_MAX_COUNT, analysisImageMimeType, decodeAnalysisImage } from "../domain/material/analysisImage";
import { imageMappingSchema } from "../domain/material/imageMappingSchema";
import type { Project } from "../domain/project/types";

export type ProjectVisualReference = { name: string; purpose: string; mimeType: string; bytes: Buffer };

/** Read only project-owned screenshot/prototype images from the guarded material store. */
export function loadProjectVisualReferences(project: Pick<Project, "materials">): ProjectVisualReference[] {
  const root = resolve(process.env.SPECPILOT_MATERIAL_DIR || ".specpilot/materials");
  const selected = project.materials.filter((item) => (item.sourceKind === "prototype" || item.type === "prototype") && analysisImageMimeType(item.name || item.label, item.mimeType));
  if (selected.length > ANALYSIS_IMAGE_MAX_COUNT) throw Error(`Prototype visual references exceed ${ANALYSIS_IMAGE_MAX_COUNT} images`);
  return selected.map((item) => {
    if (!item.storageKey) throw Error(`Prototype visual reference has no stored file: ${item.name || item.label}`);
    const source = resolve(root, item.storageKey);
    if (!source.startsWith(root + sep) || !realpathSync(source).startsWith(realpathSync(root) + sep)) throw Error("Prototype visual reference path is outside material storage");
    const bytes = readFileSync(source);
    const validated = decodeAnalysisImage(item.name || item.label, item.mimeType, bytes.toString("base64"));
    if (!validated) throw Error(`Prototype visual reference has invalid image bytes: ${item.name || item.label}`);
    return { name: item.name || item.label, purpose: item.purpose || "reference", mimeType: validated.mimeType, bytes };
  });
}

export function packageProjectVisualReferences(workspace: string, project: Pick<Project, "materials">) {
  const references = loadProjectVisualReferences(project);
  if (!references.length) return [] as string[];
  const folder = join(workspace, "materials");
  mkdirSync(folder, { recursive: true });
  const paths = references.map((item, index) => {
    const extension = item.mimeType === "image/png" ? "png" : item.mimeType === "image/jpeg" ? "jpg" : "webp";
    const relativePath = `materials/visual-reference-${String(index + 1).padStart(2, "0")}.${extension}`;
    const path = join(workspace, relativePath);
    writeFileSync(path, item.bytes);
    return { path, relativePath, name: item.name, purpose: item.purpose };
  });
  writeFileSync(join(workspace, "VISUAL-INPUTS.json"), `${JSON.stringify(paths.map(({ relativePath, name, purpose }) => ({ path: relativePath, name, purpose })), null, 2)}\n`);
  return paths.map((item) => item.path);
}

/** Copy selected project-owned image bytes; keep mapping separate from model-authored content. */
export function packageProjectImages(workspace: string, project: Pick<Project, "materials">) {
  const root = resolve(process.env.SPECPILOT_MATERIAL_DIR || ".specpilot/materials");
  const selected = project.materials.filter(item => item.imageMapping && item.purpose === "asset" && isRasterImage(item.mimeType));
  if (!selected.length) return;
  if (selected.length > 8) throw Error("A prototype supports at most 8 mapped project images");
  let totalBytes = 0;
  const assets = selected.map(item => {
    const mapping = imageMappingSchema.parse(item.imageMapping);
    if (!item.storageKey || !item.id) throw Error("Mapped image has no stored file");
    const source = resolve(root, item.storageKey);
    if (!source.startsWith(root + sep) || !realpathSync(source).startsWith(realpathSync(root) + sep)) throw Error("Image storage path is outside material storage");
    const extension = item.mimeType === "image/jpeg" ? "jpg" : item.mimeType === "image/png" ? "png" : "webp";
    const path = `project-images/${createHash("sha256").update(`${item.id}:${item.version || 1}`).digest("hex").slice(0, 20)}.${extension}`;
    let destination = workspace;
    for (const part of ["artifact", ...path.split("/")]) {
      destination = join(destination, part);
      if (existsSync(destination) && lstatSync(destination).isSymbolicLink()) throw Error("Symlink in project image output");
    }
    const bytes = readFileSync(source);
    if (bytes.length > 8 * 1024 * 1024) throw Error(`Image exceeds 8 MiB prototype limit: ${item.name || item.label}`);
    totalBytes += bytes.length;
    if (totalBytes > 24 * 1024 * 1024) throw Error("Mapped project images exceed 24 MiB prototype limit");
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, bytes);
    return { ...mapping, materialId: item.id, version: item.version || 1, path, mimeType: item.mimeType };
  }).sort((a, b) => a.order - b.order || a.materialId.localeCompare(b.materialId));
  writeFileSync(join(workspace, "PROJECT_IMAGES.json"), JSON.stringify({ assets }, null, 2));
}
