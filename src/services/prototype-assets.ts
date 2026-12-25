import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import type { PrototypeGenerationContext } from "../domain/project/types";

/** Package selected assets without spending a model call on file copying. */
export function packagePrototypeAssets(workspace: string, context?: PrototypeGenerationContext) {
  const assets = new Map<string, string>();
  for (const file of context?.assetPacks.flatMap((pack) => pack.files) || []) {
    if (file.role !== "asset") continue;
    if (!file.path || file.path.startsWith("/") || file.path.includes("\\") || file.path.split("/").some((part) => !part || part === "." || part === "..") || /[?#\0]/.test(file.path)) throw new Error(`Invalid prototype asset path: ${file.path}`);
    if (assets.has(file.path) && assets.get(file.path) !== file.content) throw new Error(`Conflicting prototype assets: ${file.path}`);
    assets.set(file.path, file.content);
  }
  if (!assets.size) return;
  const root = join(workspace, "artifact");
  for (const [path, content] of assets) {
    const parts = ["artifact", ...path.split("/")];
    let current = workspace;
    for (const part of parts) {
      current = join(current, part);
      if (existsSync(current) && lstatSync(current).isSymbolicLink()) throw new Error(`Symlink in prototype asset path: ${path}`);
    }
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    if (!existsSync(target)) writeFileSync(target, content, "utf8");
  }
  // Some generators carry the workspace-only source-assets/ prefix into URLs.
  // Rewrite only selected asset references in markup/CSS, never JS or prose.
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) { visit(path); continue; }
      if (!/\.(?:html|css)$/i.test(entry.name)) continue;
      const pagePath = path.slice(root.length + 1).split("\\").join("/");
      const resolveUrl = (url: string) => {
        if (/^(?:[a-z]+:|\/\/|#)/i.test(url)) return url;
        const [, pathname, suffix] = url.match(/^([^?#]*)(.*)$/)!;
        const normalized = pathname.startsWith("/") ? posix.normalize(pathname.slice(1)) : posix.join(posix.dirname(pagePath), pathname);
        if (!normalized.startsWith("source-assets/")) return url;
        const assetPath = normalized.slice("source-assets/".length);
        if (!assets.has(assetPath)) return url;
        return posix.relative(posix.dirname(pagePath), assetPath) + suffix;
      };
      const original = readFileSync(path, "utf8");
      const rewriteCss = (css: string) => css.replace(/url\(\s*(["']?)([^\s"')]+)\1\s*\)/gi, (match, quote: string, url: string) => {
        const rewritten = resolveUrl(url);
        return rewritten === url ? match : `url(${quote}${rewritten}${quote})`;
      });
      const updated = /\.css$/i.test(entry.name) ? rewriteCss(original) : original.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>|<style\b[^>]*>[\s\S]*?<\/style\s*>|<!--[\s\S]*?-->|<[a-z][^>]*>/gi, (tag) => {
        if (/^<(?:script\b|!--)/i.test(tag)) return tag;
        if (/^<style\b/i.test(tag)) return rewriteCss(tag);
        return tag.replace(/(\s(?:src|href)\s*=\s*)(["'])(.*?)\2/gi, (_match, prefix: string, quote: string, url: string) => `${prefix}${quote}${resolveUrl(url)}${quote}`);
      });
      if (updated !== original) writeFileSync(path, updated, "utf8");
    }
  };
  visit(root);
}
