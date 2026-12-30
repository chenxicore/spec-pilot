import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve, sep } from 'node:path';
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { containsCredentialMarker } from '../../../src/server/process/credential-markers.mjs';

// Project only the simple BYOS transport settings we need. Never link a writable
// config, inherit hooks, or import permissions, session paths or inline secrets.
function transportSettings(source: string) {
  const path = join(source, 'config.toml');
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return '';
  if (!stat.isFile() || stat.size > 1024 * 1024) throw Error('Invalid Codex configuration');
  const text = readFileSync(path, 'utf8');
  const top = text.split(/^\s*\[/m, 1)[0];
  const setting = (key: string, block = top) =>
    block.match(new RegExp('^\\s*' + key + '\\s*=\\s*["\']([^"\'\\r\\n\\\\]+)["\']\\s*(?:#.*)?$', 'm'))?.[1];
  const provider = setting('model_provider');
  const lines = ['sandbox_mode = "read-only"'];
  for (const key of ['model', 'model_reasoning_effort']) {
    const value = setting(key);
    if (value && /^[\w./-]{1,100}$/.test(value) && !containsCredentialMarker(value))
      lines.push(key + ' = ' + JSON.stringify(value));
  }
  if (!provider && /^\s*model_provider\s*=/m.test(top)) throw Error('Unsupported Codex provider');
  if (provider && provider !== 'openai') {
    if (!/^[\w-]{1,64}$/.test(provider) || containsCredentialMarker(provider))
      throw Error('Invalid Codex provider');
    const block = text.split(/^\s*\[/m).find((s) => s.startsWith('model_providers.' + provider + ']'));
    const endpoint = block && setting('base_url', block);
    if (
      !block ||
      !endpoint ||
      /[@?#\s]/.test(endpoint) ||
      containsCredentialMarker(endpoint) ||
      !/^https?:\/\//.test(endpoint) ||
      setting('wire_api', block) !== 'responses'
    )
      throw Error('Unsupported Codex transport');
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
      throw Error('Invalid Codex transport');
    lines.push(
      'model_provider = ' + JSON.stringify(provider),
      '[model_providers.' + provider + ']',
      'name = ' + JSON.stringify(provider),
      'wire_api = "responses"',
      'base_url = ' + JSON.stringify(endpoint),
      'requires_openai_auth = ' + /^\s*requires_openai_auth\s*=\s*true\b/m.test(block),
    );
  }
  return lines.join('\n') + '\n';
}

// The source profile is only an identity/transport input. Different custom
// homes must never share a login link, sqlite database or thread directory.
export function codexSource() {
  const explicit = process.env.CODEX_HOME;
  if (explicit && !isAbsolute(explicit)) throw Error('Expected an absolute CODEX_HOME');
  return resolve(explicit || join(homedir(), '.codex'));
}

export function codexHome(root: string, config = true) {
  const explicit = process.env.CODEX_HOME;
  const source = codexSource();
  const home = join(
    realpathSync(root),
    explicit ? 'codex-home-' + createHash('sha256').update(source).digest('hex').slice(0, 24) : 'codex-home',
  );
  if (home === source || home.startsWith(source + sep) || source.startsWith(home + sep))
    throw Error('Overlapping Codex homes');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const dir = lstatSync(home);
  if (!dir.isDirectory() || realpathSync(home) !== home || (process.platform !== 'win32' && dir.mode & 0o077))
    throw Error('Invalid private Codex home');
  for (const name of ['sessions', 'archived_sessions', 'config.toml']) {
    if (lstatSync(join(home, name), { throwIfNoEntry: false })?.isSymbolicLink())
      throw Error('Linked Codex state rejected');
  }
  const auth = join(source, 'auth.json'),
    link = join(home, 'auth.json');
  const original = lstatSync(auth, { throwIfNoEntry: false });
  if (original && (!original.isFile() || realpathSync(auth) !== auth))
    throw Error('Invalid Codex login source');
  const entry = lstatSync(link, { throwIfNoEntry: false });
  if (entry && (!entry.isSymbolicLink() || readlinkSync(link) !== auth))
    throw Error('Unexpected Codex login destination');
  if (original && !entry) symlinkSync(auth, link);
  if (config) {
    const file = join(home, 'config.toml');
    const next = transportSettings(source) || 'sandbox_mode = "read-only"\n';
    const tmp = join(home, randomUUID() + '.tmp');
    writeFileSync(tmp, next, { flag: 'wx', mode: 0o600 });
    renameSync(tmp, file);
  }
  return home;
}
