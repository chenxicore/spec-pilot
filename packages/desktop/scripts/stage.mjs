// Shared allowlisted staging for the server and thin clients. Never copy a checkout.
import { transformSync } from 'esbuild';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { containsCredentialMarker } from '../../../src/server/process/credential-markers.mjs';

export const repo = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)));
export const buildRoot = realpathSync(process.env.SPECPILOT_BUILD_ROOT || repo);
export const version = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).version;
export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function source(path) {
  if (!lstatSync(path).isFile() || realpathSync(path) !== path) throw Error('Unexpected staging input');
  return readFileSync(path);
}

export function compiledLauncher() {
  const bin = transformSync(source(join(repo, 'packages/cli/bin/specpilot.mjs')), {
    define: { 'import.meta.specpilotCompiled': 'true' },
    minifySyntax: true,
    format: 'esm',
  }).code;
  if (bin.includes('tsx')) throw Error('CLI loader not eliminated');
  return bin;
}

export function stage(label) {
  const out = resolve(process.env.SPECPILOT_OUT || join(repo, 'packages/desktop/release', label));
  mkdirSync(dirname(out), { recursive: true });
  mkdirSync(out, { mode: 0o700 }); // require a new output directory
  const dir = join(realpathSync(out), label);
  mkdirSync(dir);
  const files = [];
  const paths = [repo, buildRoot].flatMap((p) => [
    p,
    p.replaceAll('\\', '/'),
    JSON.stringify(p).slice(1, -1),
  ]);
  function put(key, bytes, mode = 0o644, binary = false) {
    const file = key.split('/');
    if (
      file.some(
        (name) =>
          !/^[-\w.]+$/.test(name) ||
          /^\.|^(credentials?|secrets?|auth\.json|config\.toml|fixtures?|tests?|__tests__)$|\.(key|pem|p12|mobileprovision|sqlite|db|log|map|tsx?)$/i.test(
            name,
          ),
      )
    )
      throw Error('Forbidden resource ' + key);
    const data = Buffer.from(bytes);
    if (
      paths.some((path) => data.includes(path)) ||
      (!binary && data.includes(0)) ||
      (!data.includes(0) && containsCredentialMarker(data.toString('utf8')))
    )
      throw Error('Sensitive or nonportable resource ' + key);
    const dest = join(dir, ...file);
    mkdirSync(dirname(dest), { recursive: true, mode: 0o755 });
    writeFileSync(dest, data, { flag: 'wx', mode });
    chmodSync(dest, mode);
    const st = lstatSync(dest);
    if (
      (process.platform !== 'win32' && (st.mode & 0o7777) !== mode) ||
      digest(source(dest)) !== digest(data)
    )
      throw Error('Staged resource mismatch ' + key);
    files.push({ path: key, mode: mode.toString(8), bytes: data.length, sha256: digest(data) });
  }
  function ui(prefix = '') {
    const base = join(buildRoot, 'packages/ui/dist');
    const assets = readdirSync(base, { recursive: true }).map((s) => s.split(sep).join('/'));
    const publicFiles = ['manifest.webmanifest', 'apple-touch-icon.png'];
    if (!['index.html', ...publicFiles].every((name) => assets.includes(name)) || !assets.some((s) => s.endsWith('.js')))
      throw Error('Missing UI');
    for (const file of assets.sort()) {
      if (file === 'assets') continue;
      if (!publicFiles.includes(file) && !/^(index\.html|assets\/[\w.-]+\.(css|js))$/.test(file))
        throw Error('Unexpected UI resource');
      const bytes = source(join(base, file));
      if (publicFiles.includes(file) && !bytes.equals(source(join(repo, 'packages/ui/public', file))))
        throw Error('Unexpected UI resource contents ' + file);
      put(prefix + 'ui/dist/' + file, bytes, 0o644, file === 'apple-touch-icon.png');
    }
  }
  function finish(extra = {}) {
    const manifest = { version, label, platform: process.platform, arch: process.arch, ...extra, files };
    writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
    console.log({ out, label, files: files.length, sha256: digest(JSON.stringify(files)) });
  }
  return { out, dir, put, ui, finish };
}
