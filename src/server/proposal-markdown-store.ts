import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { projectWantsProposal } from "../domain/project/delivery-profile";
import { documentKind, markdownDocumentFileName, proposalMarkdown, type MarkdownDocumentKind } from "../domain/project/proposal-markdown";
import type { Deliverable } from "../domain/project/types";
import type { PersistedState } from "./stateStore";

function hash(content: string) {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

/** Digest and version come from the owned deliverable. Ignore any imported path or filename. */
function document(item: Deliverable, kind: MarkdownDocumentKind) {
  const version = item.version ?? 1;
  const content = proposalMarkdown(item.lines);
  const fileName = markdownDocumentFileName(kind, version);
  const sha256 = hash(content);
  return { kind, fileName, version, content, sha256 };
}

export function proposalFileMetadata(item: Deliverable): NonNullable<Deliverable["markdownFile"]> {
  const { fileName, sha256 } = document(item, "proposal");
  return { kind: "proposal", fileName, sha256 };
}

function objectPath(statePath: string, sha256: string) {
  return join(`${statePath}.objects`, "markdown", `${sha256}.md`);
}

export function readDocumentFile(statePath: string | null, item: Deliverable, kind: MarkdownDocumentKind) {
  const doc = document(item, kind);
  // Pre-file versions and memory-backed stores can serve the exact saved document.
  if (!statePath || !item.markdownFile) return doc;
  if (item.markdownFile.sha256 !== doc.sha256) throw new Error("方案版本与 Markdown 文件引用不一致");
  const bytes = readFileSync(objectPath(statePath, doc.sha256));
  if (createHash("sha256").update(bytes).digest("hex") !== doc.sha256) throw new Error("方案 Markdown 文件校验失败");
  return { ...doc, content: bytes.toString("utf8") };
}

export type PreparedDocumentFiles = WeakMap<Deliverable, { version: number; lines: string[]; sha256: string }>;

/** Stage immutable files before their project records are committed. A failed commit
 * can leave an unreferenced object, but cannot overwrite a previous version. */
export function prepareDocumentFiles(statePath: string | null, state: PersistedState, cache: PreparedDocumentFiles, projectIds?: readonly string[]) {
  for (const projectId of projectIds ?? Object.keys(state.deliverables)) {
    const current = state.deliverables[projectId];
    if (!current) continue;
    const project = state.projects.find(value => value.id === projectId);
    if (!project) continue;
    const proposal = Boolean(project.analysis && projectWantsProposal(project));
    const history = state.deliverableHistory[projectId];
    const items = [...current, ...(history?.prd || []), ...(history?.technical || []), ...(history?.plan || [])];
    for (const item of items) {
      const kind = documentKind(item, proposal);
      if (!kind) continue;
      const known = cache.get(item);
      if (known && known.version === (item.version ?? 1) && known.sha256 === item.markdownFile?.sha256
        && known.lines.length === item.lines.length && known.lines.every((line, index) => line === item.lines[index])) continue;
      const doc = document(item, kind);
      if (statePath) {
        const path = objectPath(statePath, doc.sha256);
        if (existsSync(path)) {
          const saved = readFileSync(path);
          if (createHash("sha256").update(saved).digest("hex") !== doc.sha256) throw new Error("既有方案 Markdown 文件已损坏");
        } else {
          mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
          const tmp = `${path}.${randomUUID()}.tmp`;
          try {
            writeFileSync(tmp, doc.content, { encoding: "utf8", mode: 0o600, flag: "wx" });
            renameSync(tmp, path);
          } finally { rmSync(tmp, { force: true }); }
        }
      }
      item.markdownFile = { kind, fileName: doc.fileName, sha256: doc.sha256 };
      cache.set(item, { version: doc.version, lines: [...item.lines], sha256: doc.sha256 });
    }
  }
}
