import { posix } from 'node:path';
import { parse, parseFragment, serialize, type DefaultTreeAdapterMap } from 'parse5';
import { z } from 'zod';
import type { Runner } from './runner';
import { allowed, file, safe } from './files';

const limit = 1024 * 1024;
const images: Record<string, string> = {
  svg: 'image/svg+xml',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
};
const policy =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

// Resolve frozen artifacts first. Never substitute the main checkout for a missing worktree.
export function prototypeFiles(runner: Runner, workspace: string, node: string) {
  const row = runner.db
    .prepare(
      "SELECT w.path AS root,n.worktreeId,a.path FROM artifacts a JOIN task_nodes n ON n.id=a.nodeId JOIN task_graphs g ON g.id=n.graphId JOIN workspaces w ON w.id=g.workspaceId WHERE w.id=? AND n.id=? AND a.kind='html' ORDER BY a.rowid LIMIT 1",
    )
    .get(z.string().uuid().parse(workspace), z.string().uuid().parse(node));
  if (!row) throw Error('没有静态原型');
  const path = String(row.path);
  const secrets = runner.redactions;
  const read = (name: string) => {
    if (!allowed(name) || !safe(Buffer.from(name), secrets)) throw Error('原型路径无效');
    const stored = runner.db
      .prepare(
        'SELECT length(content) AS size,CASE WHEN length(content)<=? THEN content END AS content FROM artifacts WHERE nodeId=? AND path=? ORDER BY rowid LIMIT 1',
      )
      .get(limit, node, name);
    if (Number(stored?.size) > limit) throw Error('原型文件超过 1 MiB');
    const bytes =
      stored?.content != null
        ? Buffer.from(stored.content as Uint8Array)
        : file(
            row.worktreeId ? runner.trees.get(String(row.worktreeId)).path : String(row.root),
            name,
            secrets,
          );
    if (bytes.length > limit || !safe(bytes, secrets)) throw Error('原型文件已隐藏');
    return bytes;
  };
  return { path, read };
}

export function inlinePreview(runner: Runner, workspace: string, node: string) {
  const { path, read } = prototypeFiles(runner, workspace, node);
  const entry = read(path);
  const doc = parse(entry.toString());
  const skipped = new Set<string>();
  let total = entry.length,
    truncated = false,
    count = 0;
  const skip = (raw: string) => {
    if (skipped.size < 64) skipped.add(raw.replace(/[?#].*/, '').slice(0, 140));
    else truncated = true;
    return '';
  };
  function asset(raw: string, from: string, kind: 'script' | 'style' | 'image'): string {
    const ref = raw.split(/[?#]/)[0].replace(/^(?:\.\/)+/, '');
    const ext = posix.extname(ref).slice(1).toLowerCase();
    if (
      !allowed(ref) ||
      ref.includes(':') ||
      !(kind === 'script'
        ? /^m?js$/.test(ext)
        : kind === 'style'
          ? ext === 'css'
          : Object.hasOwn(images, ext))
    )
      return skip(raw);
    const name = posix.join(posix.dirname(from), ref);
    if (++count > 128 || total >= 4 * limit) {
      truncated = true;
      return skip(raw);
    }
    let bytes: Buffer;
    try {
      bytes = read(name);
    } catch {
      return skip(raw);
    }
    total += bytes.length;
    if (total > 4 * limit) {
      truncated = true;
      return skip(raw);
    }
    if (kind === 'image') return 'data:' + images[ext] + ';base64,' + bytes.toString('base64');
    return kind === 'style' ? css(bytes.toString(), name) : bytes.toString();
  }
  function image(raw: string, from: string) {
    return /^(?:data:(?:image|font)\/|#)/i.test(raw) ? raw : asset(raw, from, 'image');
  }
  function css(text: string, from: string) {
    return text
      .replace(/@import\b[^;]*/gi, skip)
      .replace(
        /url\(\s*(['"]?)([^)'"]*)\1\s*\)/gi,
        (_, _q, ref) => 'url("' + image(ref.trim(), from).replace(/["\\\n\r]/g, '') + '")',
      )
      .replace(/<\/style/gi, '<\\/style');
  }
  function visit(parent: DefaultTreeAdapterMap['parentNode'], depth = 0) {
    if (depth > 128) throw Error('原型嵌套过深');
    parent.childNodes = parent.childNodes.filter((el) => {
      if (!('tagName' in el)) return true;
      const attr = (key: string) => el.attrs.find((a) => a.name === key)?.value;
      const tag = el.tagName.toLowerCase();
      const link = tag === 'link' && attr('rel')?.toLowerCase() === 'stylesheet';
      if (
        ['base', 'iframe', 'frame', 'object', 'embed', 'portal', 'template'].includes(tag) ||
        (tag === 'meta' && attr('http-equiv') !== undefined) ||
        (tag === 'link' && !link)
      ) {
        const ref = attr('src') ?? attr('href') ?? attr('data');
        if (ref) skip(ref);
        return false;
      }
      if (tag === 'head') {
        const meta = parseFragment('<meta http-equiv="Content-Security-Policy" content="' + policy + '">')
          .childNodes[0];
        visit(el, depth + 1);
        meta.parentNode = el;
        el.childNodes.unshift(meta);
        return true;
      }
      if (tag === 'script' || tag === 'style' || link) {
        const script = tag === 'script';
        const ref = attr(script ? 'src' : 'href');
        const text = el.childNodes.map((n) => ('value' in n ? n.value : '')).join('');
        const code =
          ref !== undefined ? asset(ref, path, script ? 'script' : 'style') : script ? text : css(text, path);
        if (link) el.nodeName = el.tagName = 'style';
        el.attrs = el.attrs.filter((a) => ['type', 'media', 'id'].includes(a.name));
        // The parent shell adds its own per-response CSP nonce in the renderer.
        if (script) el.attrs.push({ name: 'nonce', value: 'SPECPILOT_PREVIEW_NONCE' });
        el.childNodes = [
          {
            nodeName: '#text',
            value: script ? code.replace(/<\/script/gi, '<\\/script') : code,
            parentNode: el,
          },
        ];
        return true;
      }
      el.attrs = el.attrs.filter((a) => {
        if (a.name === 'style') a.value = css(a.value, path);
        if (/^(src|poster|href)$/.test(a.name)) {
          if (a.value.startsWith('#')) return true;
          if (['img', 'image', 'source', 'video', 'input'].includes(tag)) {
            a.value = image(a.value, path);
            return !!a.value;
          }
          skip(a.value);
          return false;
        }
        if (/^(srcset|action|formaction|ping|background|manifest|srcdoc|nonce)$/.test(a.name)) {
          skip(a.value);
          return false;
        }
        return true;
      });
      visit(el, depth + 1);
      return true;
    });
  }
  visit(doc);
  const html = serialize(doc);
  // safe() omits image data in logs. Each embedded asset was checked in raw
  // form above; check the assembled markup without the generated base64 bodies.
  const markup = html.replace(/data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=]+/g, '[image]');
  if (Buffer.byteLength(html) > 4 * limit || !safe(Buffer.from(markup), runner.redactions))
    throw Error('原型过大或包含敏感内容');
  return { path, html, truncated, skippedAssets: [...skipped] };
}
