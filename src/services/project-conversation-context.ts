import { projectMemoryContext } from "./project-memory-context";
import type { MemoryMessage } from "../domain/project/project-memory";
import type { Deliverable, Project, ProjectRevision } from "../domain/project/types";
import type { ConversationLocalFile } from "./conversation-file-context";
import { createReadonlyContextBundle, type ReadonlyContextBundle } from "./readonly-context-bundle";

/** Bound text, not line counts: a single document section may contain a full table or contract. */
export function projectConversationContext(input: { project: Project; deliverables: Deliverable[]; history: ProjectRevision[]; message: string; interruptedMessages?: string[]; localFiles?: ConversationLocalFile[]; viewed?: MemoryMessage["viewed"] }, bundle: ReadonlyContextBundle = createReadonlyContextBundle()) {
  const budget = (limit: number) => {
    let remaining = limit;
    return (text: string | undefined, cap = limit) => {
      const value = text || "";
      const content = value.slice(0, Math.max(0, Math.min(remaining, cap)));
      remaining -= content.length;
      return { content, truncated: content.length < value.length };
    };
  };
  const historyText = budget(16_000);
  const materials = input.project.materials.slice(0, 24).map(item => ({ name: item.name || item.label, purpose: item.purpose, sourceKind: item.sourceKind, ...bundle.entry("materials", item.content) }));
  const deliverables = input.deliverables.map(item => ({ id: item.id, title: item.title, version: item.version, status: item.status, ...bundle.entry("deliverables", item.lines.join("\n\n")) }));
  const history = input.history.slice(0, 20).map(item => ({ kind: item.kind || "revision", request: historyText(item.request, 2000), reply: historyText(item.reply, 8000), interruptedMessages: item.conversationRun?.interruptedMessages?.slice(-12).map(message => historyText(message, 2000)) })).reverse();
  return bundle.sanitize({
    projectMemory: projectMemoryContext(input.project, input.history, input.viewed),
    project: { name: input.project.name, sourceIdea: input.project.sourceIdea, summary: input.project.summary, analysis: input.project.analysis },
    coverage: { materialsTotal: input.project.materials.length, materialsIncluded: materials.length, historyTotal: input.history.length, historyIncluded: history.length, directoryAccess: "materials为已导入快照；localFiles为宿主本轮读取的本地文件及明确失败记录。路径不代表已读取，只有status=read才提供正文；truncated=true仅为节选。未列出文件未读取，未递归扫描目录。" },
    localFiles: (input.localFiles || []).map(({ content, ...file }) => ({ ...file,
      ...(file.status === "read" && content !== undefined ? { sourceTruncated: file.truncated, ...bundle.entry("local", content) } : {}) })),
    contextRead: bundle.guidance,
    materials, deliverables, history, interruptedMessages: input.interruptedMessages?.slice(-12).map(message => message.slice(0, 2000)), message: input.message
  });
}
