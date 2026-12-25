import type { Deliverable } from "./types";
import { documentSections } from "./documentQuality";

export type MarkdownDocumentKind = NonNullable<Deliverable["markdownFile"]>["kind"];
export function isMarkdownDocumentId(id: string): id is "prd" | "technical" | "plan" {
  return id === "prd" || id === "technical" || id === "plan";
}

/** A restored PRD inherits its source version's document kind, even after expansion. */
export function documentKind(item: Pick<Deliverable, "id" | "title" | "lines" | "markdownFile">, proposalStage: boolean): MarkdownDocumentKind | undefined {
  if (!isMarkdownDocumentId(item.id)) return undefined;
  if (item.id !== "prd") return item.id;
  if (item.markdownFile?.kind === "proposal" || item.markdownFile?.kind === "prd") return item.markdownFile.kind;
  if (proposalStage) return "proposal";
  // The pre-file proposal writer used this exact title and five chapter names.
  // Copies restored by those Bridges have neither typed metadata nor a new project stage.
  if (item.title === "项目方案") {
    const names = documentSections(item.lines)?.map(section => section.title).join("|");
    if (names === "建议方案|为什么这样做|如何使用|第一步与验证|边界与待确认") return "proposal";
  }
  return "prd";
}

export function markdownDocumentFileName(kind: MarkdownDocumentKind, version: number): string {
  const labels = { proposal: "项目方案", prd: "需求说明", technical: "技术方案", plan: "开发计划" };
  return `${labels[kind]}-v${version}.md`;
}

/** Preserve Markdown whitespace while still reading the original bracketed proposal format. */
export function proposalMarkdown(lines: string[]): string {
  const sections = documentSections(lines);
  if (!sections) return lines.join("\n");
  return sections.map(section => `### ${section.title}\n\n${section.items.join("\n\n")}`).join("\n\n");
}
