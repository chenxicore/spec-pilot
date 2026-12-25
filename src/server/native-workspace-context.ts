import { createHash } from "node:crypto";
import type { WorkspaceContextBaseline } from "../domain/project/workspace-turn";

export const workspaceContextDigest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

export type WorkspaceImageReference = { path: string; id: string; digest: string; names: string[] };
type Section = { id: string; text: string };
const isDigest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value));

/** Old/incomplete records deliberately initialize in full, including visual inputs. */
export function validWorkspaceContextBaseline(value: unknown): value is WorkspaceContextBaseline {
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.sections) || !isRecord(value.images)) return false;
  return Object.values(value.sections).every(isDigest) && Object.entries(value.images).every(([id, digest]) => isDigest(id) && isDigest(digest));
}

/** Call only with the baseline of the exact resumable, successfully committed thread. */
export function prepareWorkspaceContext(input: {
  sections: Section[]; images: WorkspaceImageReference[]; message: string; supportsImages: boolean;
  previous?: WorkspaceContextBaseline;
}) {
  const previous = validWorkspaceContextBaseline(input.previous) && input.sections.every(section => isDigest(input.previous?.sections[section.id]))
    ? input.previous : undefined;
  const message = input.message.normalize("NFC").toLocaleLowerCase();
  const selected = input.supportsImages ? input.images.filter(image => !previous || previous.images[image.id] !== image.digest ||
    image.names.some(name => name.trim() && message.includes(name.normalize("NFC").toLocaleLowerCase()))) : [];
  const images: Record<string, string> = {};
  for (const image of input.images) if (previous?.images[image.id] === image.digest) images[image.id] = image.digest;
  for (const image of selected) images[image.id] = image.digest;
  const sections = Object.fromEntries(input.sections.map(section => [section.id, workspaceContextDigest(section.text)]));
  const changed = input.sections.filter(section => previous?.sections[section.id] !== sections[section.id]);
  const prompt = changed.map(section => `上下文分段「${section.id}」（完整替换此前同名分段，以本次为准）：\n${section.text || "本段已清空，旧内容不再适用。"}`).join("\n\n");
  return { prompt, imagePaths: selected.map(image => image.path), baseline: { version: 1 as const, sections, images } };
}
