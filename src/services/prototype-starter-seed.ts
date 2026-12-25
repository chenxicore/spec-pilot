import { posix } from "node:path";
import type { OfficialMaterialFile, PrototypeBrief, PrototypeGenerationResource } from "../domain/project/types";
import { sanitizePrototypeRouteToPath } from "./prototypeQuality";

const htmlFile = /\.html?$/i;
const platformFiles = new Set(["specpilot-brief.json", "specpilot-interactions.json"]);

function resolveReference(owner: string, reference: string) {
  const [pathname] = reference.trim().split(/[?#]/, 1);
  if (!pathname || /^(?:[\w+.-]+:|\/\/)/.test(pathname) || pathname.includes("\\")) return;
  const path = posix.normalize(pathname.startsWith("/") ? pathname.slice(1) : posix.join(posix.dirname(owner), pathname));
  if (path !== ".." && !path.startsWith("../") && !platformFiles.has(path)) return path;
}

function htmlReferences(source: string, use: (reference: string) => string) {
  return source.replace(/<!--[\s\S]*?-->|<[a-z][^>]*>/gi, tag => {
    if (tag.startsWith("<!--")) return tag;
    return tag.replace(/(\s(?:href|src|poster)\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi,
      (attribute, name: string, double: string | undefined, single: string | undefined, bare: string | undefined) => {
        const original = (double ?? single ?? bare)!;
        const updated = use(original);
        if (original === updated) return attribute;
        const quote = single !== undefined ? "'" : '"';
        return `${name}${quote}${updated}${quote}`;
      });
  });
}

function localReferences(file: OfficialMaterialFile) {
  if (file.encoding) return [];
  const references: string[] = [];
  const collect = (reference: string) => { references.push(reference); return reference; };
  if (htmlFile.test(file.path)) htmlReferences(file.content, collect);
  if (/\.(?:html?|css)$/i.test(file.path)) {
    for (const [, url, imported] of file.content.matchAll(/\burl\(\s*["']?([^\s"')]+)["']?\s*\)|@import\s+["']([^"']+)["']/gi)) {
      references.push(url ?? imported);
    }
  }
  if (/\.[cm]?js$/i.test(file.path)) {
    for (const [, specifier] of file.content.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']((?:\.{1,2}\/|\/(?!\/))[^"']+)["']/g)) references.push(specifier);
  }
  return references;
}

/** Select the entry and Brief pages from the frozen sample, then follow their
 * local asset references. Links to excluded demo pages do not seed those pages. */
export function prototypeStarterSeed(starter?: PrototypeGenerationResource, brief?: PrototypeBrief) {
  if (!starter || starter.kind !== "starter" || starter.source === "company-template") return [];
  const byPath = new Map(starter.files.map(file => [file.path, file]));
  const entry = byPath.get("index.html") ?? starter.files.find(file => file.role === "template" && htmlFile.test(file.path));
  if (!entry || entry.encoding) return [];
  const paths = new Set<string>();
  for (const { route } of brief?.pageMap ?? []) {
    const exact = resolveReference("index.html", route);
    const path = exact && byPath.has(exact) ? exact : sanitizePrototypeRouteToPath(route);
    if (htmlFile.test(path) && byPath.has(path) && path !== entry.path) paths.add(path);
  }
  const pending = [entry.path, ...paths];
  const selected = new Map<string, OfficialMaterialFile>();
  const queued = new Set(pending);
  for (const path of pending) {
    const file = byPath.get(path);
    if (!file || selected.has(path)) continue;
    selected.set(path, file);
    for (const reference of localReferences(file)) {
      const target = resolveReference(path, reference);
      if (!target || htmlFile.test(target) || !byPath.has(target) || queued.has(target)) continue;
      queued.add(target);
      pending.push(target);
    }
  }
  if (entry.path !== "index.html") {
    // Output has a stable root entry. Keep relative assets of nested custom
    // entries at their original locations and adjust the entry's HTML URLs.
    const content = htmlReferences(entry.content, reference => {
      const target = resolveReference(entry.path, reference);
      if (!target || !byPath.has(target)) return reference;
      const suffix = reference.match(/[?#].*$/)?.[0] ?? "";
      return (target === entry.path ? "index.html" : target) + suffix;
    });
    selected.delete(entry.path);
    selected.set("index.html", { ...entry, path: "index.html", content, size: Buffer.byteLength(content) });
  }
  return [...selected.values()];
}
