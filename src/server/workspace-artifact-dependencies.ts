import { posix } from "node:path";
import { parse as parseScript } from "acorn";
import { parse as parseHtml } from "parse5";
import { ProjectServiceError } from "../services/projectServiceHelpers";

/** Collect static local dependencies without executing the artifact. Computed URLs remain runtime evidence. */
export function workspaceArtifactPaths(entries: string[], read: (path: string) => Buffer | undefined) {
  const visited = new Set<string>(), scanned = new Set<string>();
  const contents = new Map<string, Buffer>();
  let bytes = 0;
  function resolveReference(owner: string, raw: string): string | undefined {
    const value = raw.trim();
    if (!value || /^(?:#|\?|\/\/|[a-z][a-z\d+.-]*:)/i.test(value)) return;
    let decoded: string;
    try { decoded = decodeURIComponent(value.split(/[?#]/)[0]); }
    catch { throw new ProjectServiceError("WORKSPACE_CONTEXT_INVALID", "成果引用含无效路径编码"); }
    if (/[\\\x00-\x1f]/.test(decoded)) throw new ProjectServiceError("WORKSPACE_CONTEXT_INVALID", "成果引用路径无效");
    const path = posix.normalize(decoded.startsWith("/") ? decoded.slice(1) : posix.join(posix.dirname(owner), decoded));
    if (path === ".." || path.startsWith("../")) throw new ProjectServiceError("WORKSPACE_CONTEXT_INVALID", "成果引用超出工作区");
    return path;
  }
  function visit(path: string, documentPath: string) {
    if (/\.html?$/i.test(path)) documentPath = path;
    const contextKey = path + "\0" + documentPath;
    if (scanned.has(contextKey)) return;
    scanned.add(contextKey);
    if (scanned.size > 4000) throw new ProjectServiceError("WORKSPACE_CONTEXT_LIMIT", "所选成果依赖超过范围预算");
    if (!visited.has(path)) {
      if (visited.size >= 200) throw new ProjectServiceError("WORKSPACE_CONTEXT_LIMIT", "所选成果依赖超过范围预算");
      const content = read(path);
      if (!content) throw new ProjectServiceError("WORKSPACE_CONTEXT_INVALID", "成果依赖缺失或含敏感信息：" + path);
      bytes += content.length;
      if (bytes > 16 * 1024 * 1024) throw new ProjectServiceError("WORKSPACE_CONTEXT_LIMIT", "所选成果依赖超过 16 MiB");
      contents.set(path, content); visited.add(path);
    }
    if (!/\.(?:html?|css|m?js|svg)$/i.test(path)) return;
    const text = contents.get(path)!.toString("utf8");
    const references: Array<{ owner: string; value: string }> = [];
    const ref = (value: string, owner = path) => references.push({ owner, value });
    const css = (source: string) => {
      for (const m of source.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]*))\s*\)|@import\s+["']([^"']+)["']/gi)) ref(m[1] ?? m[2] ?? m[3] ?? m[4]);
    };
    const js = (source: string) => {
      type Ast = { type: string; [key: string]: unknown };
      let ast: Ast;
      try { ast = parseScript(source, { ecmaVersion: "latest", sourceType: "module" }) as unknown as Ast; }
      catch { throw new ProjectServiceError("WORKSPACE_CONTEXT_INVALID", "脚本依赖解析未完成：" + path + "，请先检查语法或使用构建产物"); }
      const literal = (node: unknown) => node && typeof node === "object" && "type" in node && node.type === "Literal" && "value" in node && typeof node.value === "string" ? node.value : undefined;
      const moduleRef = (value?: string) => { if (value && /^[./]/.test(value)) ref(value); };
      const stack: Ast[] = [ast];
      while (stack.length) {
        const node = stack.pop()!;
        if (["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration", "ImportExpression"].includes(node.type)) moduleRef(literal(node.source));
        const callee = node.callee as Ast | undefined, args = node.arguments as Ast[] | undefined;
        if (node.type === "CallExpression" && callee?.type === "Identifier" && callee.name === "fetch") {
          const value = literal(args?.[0]); if (value) ref(value, documentPath);
        }
        if (node.type === "NewExpression" && callee?.type === "Identifier" && callee.name === "URL" && args?.[1]?.type === "MemberExpression") {
          const base = args[1], object = base.object as Ast, property = base.property as Ast;
          if (object?.type === "MetaProperty" && (object.meta as Ast)?.name === "import" && (object.property as Ast)?.name === "meta" && property?.name === "url") {
            const value = literal(args[0]); if (value) ref(value);
          }
        }
        for (const value of Object.values(node)) {
          for (const child of Array.isArray(value) ? value : [value]) if (child && typeof child === "object" && typeof child.type === "string") stack.push(child as Ast);
        }
      }
    };
    if (/\.(?:html?|svg)$/i.test(path)) {
      type HtmlNode = { tagName?: string; value?: string; attrs?: Array<{ name: string; value: string }>; childNodes?: HtmlNode[]; content?: HtmlNode };
      const stack: HtmlNode[] = [parseHtml(text) as HtmlNode];
      while (stack.length) {
        const node = stack.pop()!, attrs = new Map(node.attrs?.map(a => [a.name, a.value]));
        if (node.tagName === "base" && attrs.has("href")) throw new ProjectServiceError("WORKSPACE_CONTEXT_INVALID", "成果使用 base URL，请先将引用改为明确的本地路径");
        if (node.tagName === "script" && (!attrs.get("type") || /^(?:module|(?:text|application)\/(?:java|ecma)script)$/i.test(attrs.get("type")!))) js((node.childNodes || []).map(n => n.value || "").join(""));
        if (node.tagName === "style") css((node.childNodes || []).map(n => n.value || "").join(""));
        for (const [name, value] of attrs) {
          if (name === "style") css(value);
          else if (["src", "href", "poster"].includes(name)) ref(value);
          else if (name === "srcset" && !value.trim().startsWith("data:")) value.split(",").forEach(item => ref(item.trim().split(/\s+/)[0]));
        }
        stack.push(...node.childNodes || []); if (node.content) stack.push(node.content);
      }
    } else if (/\.css$/i.test(path)) css(text);
    else js(text);
    for (const { owner, value } of references) { const dependency = resolveReference(owner, value); if (dependency) visit(dependency, documentPath); }
  }
  for (const entry of entries) {
    if (!entry || entry === "." || entry === ".." || posix.normalize(entry) !== entry || entry.startsWith("/") || entry.startsWith("../") || /[\\:%?#\x00-\x1f]/.test(entry)) throw new ProjectServiceError("WORKSPACE_CONTEXT_INVALID", "成果入口路径无效");
    visit(entry, entry);
  }
  return [...visited];
}
