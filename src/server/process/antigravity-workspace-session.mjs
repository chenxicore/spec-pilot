// Native AGY history is mutable. Every run gets a disposable private data root;
// only a successful, bounded, credential-free snapshot may become a resume source.
import { constants, openSync, closeSync, fstatSync, lstatSync, readFileSync, writeFileSync, mkdirSync, opendirSync, realpathSync, existsSync, symlinkSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { providerCredentialPattern } from './credential-markers.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { interactionSafe } from './workspace-interaction.mjs';
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const maxBytes = 16 * 1024 * 1024;
const allowed = (path, id) => path === 'installation_id' || path === `conversations/${id}.db` || path === `conversations/${id}.db-wal` || path.startsWith(`brain/${id}/`) && !path.split('/').some(p => !p || p === '.' || p === '..') && /^[\w./-]+$/.test(path);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function safeBytes(path, secrets, binary) {
  let fd;
  try {
    if (realpathSync(path) !== path) return;
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = fstatSync(fd);
    if (!before.isFile() || before.nlink !== 1 || !before.size || before.size > maxBytes) return;
    const bytes = readFileSync(fd), after = fstatSync(fd);
    if (before.ino !== after.ino || before.dev !== after.dev || before.size !== after.size || before.mtimeMs !== after.mtimeMs) return;
    // SQLite/protobuf framing is binary. Remove framing controls for inspection
    // only; the snapshot bytes remain exact. Decode JSON escapes before using
    // the shared credential/BiDi authority so binary archives hide no markers.
    let text = bytes.toString('utf8');
    if (binary) text = text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ');
    const decoded = text.replace(/\\u([a-f0-9]{4})/gi, (_, n) => String.fromCharCode(parseInt(n, 16)));
    const binaryMarker = new RegExp(providerCredentialPattern.source.replace(/\\b/g, ''), providerCredentialPattern.flags);
    if (binary && (binaryMarker.test(text) || new RegExp(binaryMarker.source, binaryMarker.flags).test(decoded))) return;
    if (!interactionSafe(text, secrets, maxBytes * 10) || !interactionSafe(decoded, secrets, maxBytes * 10)) return;
    return bytes;
  } catch { return; } finally { if (fd !== undefined) closeSync(fd); }
}
export function antigravityArchive(root, source, projectId, binding, id, secrets = []) {
  try {
    if (!uuid.test(source) || !uuid.test(id)) return;
    const dir = join(realpathSync(root), source);
    if (realpathSync(dir) !== dir) return;
    const record = JSON.parse(readFileSync(join(dir, 'record.json'), 'utf8'));
    if (record.runToken !== source || record.run?.projectId !== projectId || record.sessionBinding !== binding || record.transport !== 'antigravity-acp' || record.status !== 'exited' || record.result?.reason !== 'exit' || record.result?.code !== 0 || record.result?.protocolError || record.result?.sessionId !== id) return;
    const meta = safeBytes(join(dir, 'antigravity-session.json'), secrets, false);
    if (!meta) return;
    const entry = JSON.parse(meta.toString());
    if (entry.version !== 1 || entry.id !== id || !uuid.test(entry.scratchKey) || !Array.isArray(entry.files) || !entry.files.length || entry.files.length > 64 || !entry.files.some(f => f.path === `conversations/${id}.db`)) return;
    const files = new Map(); let total = 0;
    for (const f of entry.files) {
      if (typeof f.path !== 'string' || !allowed(f.path, id) || files.has(f.path)) return;
      const bytes = safeBytes(join(dir, 'antigravity-history', f.path), secrets, f.path.startsWith('conversations/'));
      if (!bytes || bytes.length !== f.bytes || digest(bytes) !== f.sha256 || (total += bytes.length) > maxBytes) return;
      files.set(f.path, bytes);
    }
    return { files, scratchKey: entry.scratchKey };
  } catch { return; }
}
export function prepareAntigravitySession(options, directory, cwd, invocation, record, secrets = []) {
  const rel = relative(realpathSync(cwd), realpathSync(directory));
  if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)) throw new Error('AGY 会话控制目录须位于工作区外');
  const base = join(realpathSync(invocation.env.TMPDIR), 'agy-context');
  mkdirSync(base, { mode: 0o700 });
  // Authentication stays in the original HOME. Only OS-sandboxed hosts can
  // enforce read-only links; native session state always goes into scratch.
  const userConfig = join(invocation.env.HOME || '', '.gemini');
  for (const name of ['config', 'oauth_creds.json', 'google_accounts.json', 'installation_id', 'settings.json']) {
    const source = join(userConfig, name);
    if (existsSync(source) && (lstatSync(source).isFile() || name === 'config' && lstatSync(source).isDirectory())) symlinkSync(realpathSync(source), join(base, name), name === 'config' ? 'dir' : 'file');
  }
  const data = join(base, 'state'); mkdirSync(data, { mode: 0o700 });
  if (options.source) {
    const archive = antigravityArchive(dirname(directory), options.source, record.run.projectId, record.sessionBinding, options.id, secrets);
    if (!archive) throw new Error('AGY 成功会话快照已失效，请重开会话');
    for (const [path, bytes] of archive.files) { const target = join(data, path); mkdirSync(dirname(target), { recursive: true, mode: 0o700 }); writeFileSync(target, bytes, { flag: 'wx', mode: 0o600 }); }
  }
  const index = invocation.args.indexOf('__SPECPILOT_AGY_CONTEXT__');
  if (index < 0) throw new Error('AGY 私有数据目录参数缺失');
  invocation.args[index] = base;
  return data;
}
export function saveAntigravitySession(data, directory, id, secrets = [], scratchKey = randomUUID()) {
  if (!uuid.test(id) || !data) return false;
  try {
    const paths = [`conversations/${id}.db`];
    if (existsSync(join(data, 'installation_id'))) paths.push('installation_id');
    if (existsSync(join(data, paths[0] + '-wal'))) paths.push(paths[0] + '-wal');
    const brain = join(data, 'brain', id);
    let entries = 0;
    const scan = (dir, depth) => {
      if (depth > 8 || realpathSync(dir) !== dir) throw new Error('Invalid AGY history');
      const directory = opendirSync(dir);
      try {
        let f;
        while ((f = directory.readSync())) {
          if (++entries > 256 || f.isSymbolicLink()) throw new Error('AGY history entry quota');
          const path = join(dir, f.name);
          if (f.isDirectory()) scan(path, depth + 1);
          else if (f.isFile()) paths.push(relative(data, path).split(sep).join('/'));
          else throw new Error('Invalid AGY history');
          if (paths.length > 64) throw new Error('AGY history quota');
        }
      } finally { directory.closeSync(); }
    };
    if (existsSync(brain)) scan(brain, 0);
    const files = []; let total = 0;
    for (const path of paths) {
      if (!allowed(path, id)) return false;
      const bytes = safeBytes(join(data, path), secrets, path.startsWith('conversations/'));
      if (!bytes || (total += bytes.length) > maxBytes || path.endsWith('.db') && !bytes.subarray(0,16).equals(Buffer.from('SQLite format 3\0'))) return false;
      files.push({ path, bytes, sha256: digest(bytes) });
    }
    for (const f of files) { const target = join(directory, 'antigravity-history', f.path); mkdirSync(dirname(target), { recursive: true, mode: 0o700 }); writeFileSync(target, f.bytes, { mode: 0o400, flag: 'wx' }); }
    writeFileSync(join(directory, 'antigravity-session.json'), JSON.stringify({ version: 1, id, scratchKey, files: files.map(f => ({ path: f.path, bytes: f.bytes.length, sha256: f.sha256 })) }), { flag: 'wx', mode: 0o600 });
    return true;
  } catch { return false; }
}
