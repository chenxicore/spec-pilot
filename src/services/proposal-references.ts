import { writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { redactAgentCallText } from "../server/process/agent-call-records.mjs";
import { extendPlanningReferences, inventoryPlanningReferences, readPlanningFiles, type PlanningFile, type PlanningInventory } from "./planning-file-context";
import { readConversationFileContext } from "./conversation-file-context";
import { pathToFileURL } from "node:url";

const guide = (name: string) => /^(?:readme|agents)(?:\.|$)|^(?:index\.md|package\.json|cargo\.toml|pyproject\.toml)$|索引/i.test(name);
const mentions = (text: string, name: string) => {
  if (name.length < 2) return false;
  const escaped = name.replace(/[.*+?${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![a-z0-9_])${escaped}(?![a-z0-9_])`, "iu").test(text);
};
const label = (f: PlanningFile) => relative(f.root, f.path) || basename(f.path);

/** Select explicit files, entry guides and a small sample of the named scope.
 * Never fill leftover capacity from neighbouring projects. Keep a reference's
 * scope when following a link from a shared root guide. */
function choose(inventory: PlanningInventory, message: string, prototype = false) {
  const explicitPaths = new Set(inventory.references.map(r => r.path));
  const explicit = (f: PlanningFile) => explicitPaths.has(f.path);
  const named = (f: PlanningFile) => mentions(message, basename(f.path));
  const directories = new Map<string, Set<string>>();
  for (const f of inventory.files) {
    const parts = label(f).split(sep).slice(0, -1);
    const selected = directories.get(f.root) ?? new Set<string>();
    parts.forEach((part, i) => {
      if (mentions(message.replaceAll(f.root, ""), part)) selected.add(parts.slice(0, i + 1).join(sep));
    });
    directories.set(f.root, selected);
  }
  const inTarget = (f: PlanningFile) => [...directories.get(f.root) || []].some(dir => label(f).startsWith(dir + sep));
  const rootGuide = (f: PlanningFile) => dirname(f.path) === f.root && guide(basename(f.path));
  const scopeAllows = (f: PlanningFile) => explicit(f) || !directories.get(f.root)?.size || inTarget(f) || rootGuide(f);
  const ordered = [...inventory.files].sort((a,b) => label(a).split(sep).length - label(b).split(sep).length || label(a).localeCompare(label(b), "en", { numeric: true }));
  const selected = new Set(ordered.filter(f => explicit(f) || (named(f) && scopeAllows(f))));
  for (const ref of inventory.references) {
    const files = ordered.filter(f => f.referenceId === ref.id);
    const target = files.filter(inTarget);
    if (prototype) {
      const designDoc = /^(?:requirements?|prd|detailed[-_]design|design|需求(?:文档|说明)?|详细设计)(?:[.-].*)?\.md$/i;
      files.filter(f => scopeAllows(f) && designDoc.test(basename(f.path))).slice(0, 4).forEach(f => selected.add(f));
    }
    files.filter(rootGuide).slice(0, 2).forEach(f => selected.add(f));
    target.filter(f => guide(basename(f.path))).slice(0, 2).forEach(f => selected.add(f));
    const examples = target.length ? target : files.filter(f => dirname(f.path) === f.root && !guide(basename(f.path)));
    const sample = examples.filter(f => !selected.has(f));
    const example = target.length || sample.length === 1 ? sample[0] : sample.find(f => /^(?:index|main|cli)\.(?:ts|js|py|go|rs)$/i.test(basename(f.path)));
    if (example) selected.add(example);
  }
  return { primary: [...selected].sort((a,b) => Number(explicit(b)) - Number(explicit(a))).slice(0, 12), scopeAllows };
}

export async function proposalReferences(input: { message: string; workspace?: string; signal: AbortSignal; prototype?: boolean; onReading?: () => void; fullText?: boolean }) {
  const inventory = await inventoryPlanningReferences(input);
  if (!inventory.references.length) return;
  input.onReading?.();
  const { primary, scopeAllows } = choose(inventory, input.message, input.prototype);
  // Pass only bounded excerpts to a text-only provider. Clip each read before
  // accounting the next so a single large guide cannot consume every slot.
  const read = async (files: PlanningFile[], max: number) => {
    const result = [];
    for (const file of files) {
      const [read] = input.fullText
        ? await readConversationFileContext({ message: `\`${pathToFileURL(file.path).href}\``, allowedRoot: file.root, signal: input.signal, fullText: true })
        : await readPlanningFiles({ inventory, ids: [file.id], previous: [], signal: input.signal });
      const r = { ...read, id: file.id, referenceId: file.referenceId };
      const content = input.fullText ? r.content : r.content?.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
      result.push({ ...r, content, truncated: r.truncated || content !== r.content });
    }
    return result;
  };
  // An explicitly linked file is evidence the user actually requested, not
  // an automatically chosen excerpt. Preserve the existing 24k/file bound.
  const paths = new Set(inventory.references.map(ref => ref.path));
  const direct = primary.filter(file => paths.has(file.path));
  const auto = primary.filter(file => !paths.has(file.path));
  const reads = await read(direct, Math.min(24000, Math.floor(48000 / Math.max(1, direct.length))));
  let remaining = 48000 - reads.reduce((n, r) => n + (r.content?.length ?? 0), 0);
  if (input.fullText || remaining > 0) reads.push(...await read(auto, Math.min(4000, Math.floor(Math.min(remaining, 12000) / Math.max(1, auto.length)))));
  await extendPlanningReferences({ inventory, reads, signal: input.signal });
  const links = new Set(inventory.links?.filter(l => l.status === "indexed").map(l => l.fileId));
  const linked = inventory.files.filter(f => links.has(f.id) && !primary.includes(f) && scopeAllows(f)).slice(0, 2);
  remaining = 48000 - reads.reduce((n, r) => n + (r.content?.length ?? 0), 0);
  if (input.fullText || remaining > 0) reads.push(...await read(linked, Math.min(2000, Math.floor(remaining / Math.max(1, linked.length)))));
  const names = new Map(inventory.files.map(f => [f.id, label(f)]));
  return {
    references: inventory.references.map(({ id, path, status, reason, truncated }) => ({ id, name: basename(path), status, reason, truncated })),
    omittedReferences: inventory.omittedReferences, unreadFiles: inventory.files.length - reads.filter(r => r.status === "read").length,
    files: reads.map(({ id, referenceId, status, content, truncated, reason }) => ({ id, name: names.get(id), referenceId, status, content, truncated, reason }))
  };
}

/** No symlinks to the original tree. Use opaque names (even AGENTS.md is data,
 * not a workspace instruction) and the same credential redaction as the prompt. */
export async function stageCodexProposalReferences(sources: Awaited<ReturnType<typeof proposalReferences>>, workspace: string, secrets: string[]) {
  if (!sources) return;
  const files = await Promise.all(sources.files.map(async ({ content, ...meta }) => {
    if (!content || meta.status !== "read") return meta;
    const snapshot = `reference-${meta.id}.txt`;
    await writeFile(join(workspace, snapshot), redactAgentCallText(content, secrets), { mode: 0o600, flag: "wx" });
    return { ...meta, snapshot };
  }));
  return { ...sources, files, guidance: "snapshot 是当前工作目录中的只读资料摘录。需要资料依据时先打开相关摘录，只引用实际读到的内容；索引不是证据。未覆盖之处标明待核实，不另行遍历原始目录。" };
}
