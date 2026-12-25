import { proposalMarkdown } from "./proposal-markdown";
import type { Deliverable } from "./types";

type VersionText = Pick<Deliverable, "title" | "lines">;
type Section = { key: string; title: string; paragraphs: string[] };
export type DocumentChange = { title: string; kind: "修改" | "新增" | "移除" | "调序"; before: string; after: string };

function sections(lines: string[]): Section[] {
  const result: Section[] = [];
  const occurrences = new Map<string, number>();
  let current: Section = { key: "intro", title: "开头", paragraphs: [] };
  let paragraph: string[] = [];
  let fence = "";
  function flush() {
    if (paragraph.length) current.paragraphs.push(paragraph.join("\n"));
    paragraph = [];
  }
  for (const line of proposalMarkdown(lines).replace(/\r\n/g, "\n").split("\n")) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (fence) {
      paragraph.push(line);
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = "";
      continue;
    }
    if (marker) { fence = marker[1]; paragraph.push(line); continue; }
    const heading = /^ {0,3}(#{1,6})\s+(.+?)\s*$/u.exec(line);
    if (heading) {
      flush();
      if (current.key !== "intro" || current.paragraphs.length) result.push(current);
      const title = heading[2];
      const identity = heading[1] + " " + title;
      const count = (occurrences.get(identity) || 0) + 1;
      occurrences.set(identity, count);
      current = { key: JSON.stringify([identity, count]), title, paragraphs: [] };
    } else if (!line.trim()) flush();
    else paragraph.push(line);
  }
  flush();
  if (current.key !== "intro" || current.paragraphs.length) result.push(current);
  return result;
}

// Match common paragraphs in reading order. Each occurrence is consumed at most
// once, including repeated paragraphs. Tables and fenced examples stay together.
function changedParagraphs(before: string[], after: string[]) {
  const locations = new Map<string, number[]>();
  for (let i = before.length - 1; i >= 0; i--) {
    const indices = locations.get(before[i]) || [];
    indices.push(i);
    locations.set(before[i], indices);
  }
  const removed: string[] = [];
  const added: string[] = [];
  let next = 0;
  for (const paragraph of after) {
    const indices = locations.get(paragraph);
    while (indices?.length && indices[indices.length - 1] < next) indices.pop();
    const match = indices?.pop();
    if (match === undefined) added.push(paragraph);
    else {
      for (; next < match; next++) removed.push(before[next]);
      next++;
    }
  }
  return { before: removed.concat(before.slice(next)).join("\n\n"), after: added.join("\n\n") };
}

export function compareDocumentSections(previous: VersionText, current: VersionText): DocumentChange[] {
  const before = sections(previous.lines);
  const after = sections(current.lines);
  const older = new Map(before.map(s => [s.key, s]));
  const newer = new Map(after.map(s => [s.key, s]));
  const changes: DocumentChange[] = [];
  if (previous.title !== current.title) changes.push({ kind: "修改", title: "文档名称", before: previous.title, after: current.title });
  const oldOrder = before.filter(s => newer.has(s.key));
  const newOrder = after.filter(s => older.has(s.key));
  if (oldOrder.some((s, i) => s.key !== newOrder[i].key)) {
    changes.push({ kind: "调序", title: "章节顺序", before: oldOrder.map(s => s.title).join(" → "), after: newOrder.map(s => s.title).join(" → ") });
  }
  for (const section of after) {
    const previousSection = older.get(section.key);
    if (!previousSection) changes.push({ kind: "新增", title: section.title, before: "", after: section.paragraphs.join("\n\n") });
    else {
      const difference = changedParagraphs(previousSection.paragraphs, section.paragraphs);
      if (difference.before || difference.after) changes.push({ kind: "修改", title: section.title, ...difference });
    }
  }
  for (const section of before) {
    if (!newer.has(section.key)) changes.push({ kind: "移除", title: section.title, before: section.paragraphs.join("\n\n"), after: "" });
  }
  return changes;
}
