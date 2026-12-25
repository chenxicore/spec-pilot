import { parseFrontmatter, interactionSafe, localContextPathPolicy } from '@specpilot/core-runtime';
import {
  readdirSync,
  realpathSync,
  openSync,
  fstatSync,
  readSync,
  lstatSync,
  renameSync,
  rmSync,
  unlinkSync,
  closeSync,
  constants,
  mkdirSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { protect, transaction } from './db';
import { zh } from '../../ui/src/i18n';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { safe, workspace } from './files';
import { z } from 'zod';
export function scope(db: DatabaseSync, root: string, space: string) {
  const row = db.prepare('SELECT path FROM workspaces WHERE id=?').get(space);
  if (typeof row?.path !== 'string' || workspace(row.path, root) !== row.path) throw Error('工作区不可用');
  return row.path;
}
export const skillKey = z.string().regex(/^(workspace|built-in|personal|user):[a-z0-9][\w-]{0,63}$/i);
export const globalSkillKey = z.string().regex(/^(built-in|personal|user):[a-z0-9][\w-]{0,63}$/i);
const limit = 128 * 1024;
const slug = /^[a-z0-9][a-z0-9-]{0,63}$/;
const editSchema = z
  .object({
    description: z.string().trim().min(1).max(360),
    body: z.string().trim().min(1).max(limit),
  })
  .strict();
const createSchema = editSchema.extend({ name: z.string().trim() });
const frontmatter = /^---\n([\s\S]*?)\n---(?:\n|$)/;

function unquote(value: string) {
  if (value.startsWith('"') && value.endsWith('"')) {
    try {
      return String(JSON.parse(value));
    } catch {
      return value;
    }
  }
  return value.replace(/^'(.*)'$/, '$1');
}

function readMeta(body: string) {
  const block = body.match(frontmatter)?.[1];
  // Nested metadata (e.g. metadata.name) is not the top-level slug.
  const base = parseFrontmatter(
    block
      ? '---\n' +
          block
            .split('\n')
            .filter((l) => /^\S/.test(l))
            .join('\n') +
          '\n---'
      : '',
  );
  let description = (base.description || '').trim();
  if (block && /^[|>][+-]?$/.test(description)) {
    const lines = block.split('\n');
    const idx = lines.findIndex((l) => /^description:\s*[|>][+-]?\s*$/.test(l));
    if (idx !== -1) {
      const collected: string[] = [];
      for (let i = idx + 1; i < lines.length; i++) {
        const line = lines[i];
        if (!line.trim()) {
          if (collected.length) collected.push('');
          continue;
        }
        if (!/^[ \t]+/.test(line)) break;
        collected.push(line.trim());
      }
      description = collected.join(' ').replace(/\s+/g, ' ').trim();
    }
  }
  return {
    name: unquote((base.name || '').trim()),
    description: unquote(description).trim(),
  };
}

function displayLocation(source: string, entryName: string) {
  if (source === 'workspace') return `.agents/skills/${entryName}/SKILL.md`;
  if (source === 'personal') return `specpilot-desktop/skills/${entryName}/SKILL.md`;
  if (source === 'built-in') return `spec-pilot/skills/${entryName}/SKILL.md`;
  return `~/.agents/skills/${entryName}/SKILL.md`;
}

export function globalSkillRoots(root?: string) {
  const roots: Record<string, string> = {};
  if (root) roots.personal = join(root, 'skills');
  const packaged = import.meta.url.endsWith('/Contents/Resources/app/orchestrator/dist/main.mjs');
  roots['built-in'] = fileURLToPath(new URL(packaged ? '../../skills' : '../../../skills', import.meta.url));
  roots.user = join(homedir(), '.agents/skills');
  return roots;
}

export function defaultSkillRoots(dir: string, root?: string) {
  return {
    workspace: join(dir, '.agents/skills'),
    ...globalSkillRoots(root),
  };
}

// An available skill need not have been explicitly enabled for the slash menu.
// A workspace or global denial still wins over opt-in at the other level.
function skillPreferences(db: DatabaseSync, space: string) {
  const disabled = new Set<string>(),
    explicit = new Set<string>();
  for (const row of db.prepare("SELECT id,enabled FROM policy_rules WHERE kind='skill'").all())
    (row.enabled ? explicit : disabled).add(String(row.id).replace(/^skill:/, ''));
  if (space)
    for (const row of db.prepare('SELECT skill,enabled FROM skill_settings WHERE space=?').all(space))
      (row.enabled ? explicit : disabled).add(String(row.skill));
  return { disabled, explicit };
}

export function setGlobalSkillEnabled(db: DatabaseSync, key: string, enabled: boolean) {
  const valid = globalSkillKey.parse(key);
  db.prepare("INSERT OR REPLACE INTO policy_rules(id,kind,rule,enabled) VALUES(?,'skill','{}',?)").run(
    'skill:' + valid,
    Number(enabled),
  );
}

function checkText(bytes: Buffer, token: string, personal: boolean) {
  if (bytes.length > limit || !isUtf8(bytes) || bytes.includes(0)) throw Error(zh.skillTextInvalid);
  const text = bytes
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .replaceAll('\r\n', '\n');
  if (personal && !text.trim()) throw Error(zh.skillTextInvalid);
  if (!safe(bytes, token) || (personal && !interactionSafe(text, [token], limit * 2 + 2)))
    throw Error('内容包含敏感信息');
  return text;
}

// Share the same bounded reader for discovery, imports and mutations.
function readSkill(path: string, token: string, personal: boolean) {
  if (!interactionSafe(path, [token]) || realpathSync(path) !== path || !lstatSync(path).isFile())
    throw Error(zh.skillSourceInvalid);
  const fd = openSync(path, constants.O_NOFOLLOW | constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) throw Error(zh.skillSourceInvalid);
    if (stat.size > limit) throw Error(zh.skillTextInvalid);
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!n) throw Error(zh.skillChanged);
      offset += n;
    }
    const after = lstatSync(path);
    if (
      realpathSync(path) !== path ||
      stat.dev !== after.dev ||
      stat.ino !== after.ino ||
      stat.ctimeMs !== after.ctimeMs ||
      stat.size !== after.size
    )
      throw Error(zh.skillChanged);
    return { text: checkText(bytes, token, personal), stat };
  } finally {
    closeSync(fd);
  }
}

export function catalog(
  db: DatabaseSync,
  space: string,
  dir: string,
  token: string,
  roots: Record<string, string> = defaultSkillRoots(dir),
  only?: string,
) {
  const { disabled, explicit } = skillPreferences(db, space);
  const items = [];
  for (const [source, base] of Object.entries(roots)) {
    let names;
    try {
      if (realpathSync(base) !== base) continue;
      names = readdirSync(base, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of names.slice(0, 512)) {
      const key = source + ':' + entry.name;
      if (!entry.isDirectory() || !skillKey.safeParse(key).success || (only && only !== key)) continue;
      const path = join(base, entry.name, 'SKILL.md');
      try {
        if (!localContextPathPolicy.inside(base, path) || localContextPathPolicy.sensitive(entry.name))
          continue;
        const { text: body } = readSkill(path, token, source === 'personal');
        const meta = readMeta(body);
        const name = (meta.name || entry.name).slice(0, 100),
          description = meta.description.slice(0, 360);
        if (!interactionSafe({ name, description }, [token])) continue;
        items.push({
          key,
          name,
          description,
          source,
          enabled: !disabled.has(key),
          explicit: explicit.has(key),
          location: displayLocation(source, entry.name),
          path,
          body: only ? body : undefined,
        });
      } catch {
        /* Ignore unreadable or concurrently replaced entries. */
      }
    }
  }
  return items;
}

function personalPaths(root: string, name: string, token: string) {
  if (!slug.test(name) || localContextPathPolicy.sensitive(name) || !interactionSafe(name, [token]))
    throw Error('Skill 名称不合法');
  const base = join(root, 'skills');
  const dir = join(base, name);
  const file = join(dir, 'SKILL.md');
  if (!localContextPathPolicy.inside(base, dir) || !interactionSafe(file, [token]))
    throw Error('目标目录不可用');
  return { base, dir, file };
}

function newPersonal(root: string, token: string, name: string, content: string) {
  const { base, dir, file } = personalPaths(root, name, token);
  checkText(Buffer.from(content), token, true);
  if (realpathSync(root) !== root) throw Error('目标目录不可用');
  mkdirSync(base, { recursive: true, mode: 0o700 });
  if (realpathSync(base) !== base) throw Error('目标目录不可用');
  try {
    mkdirSync(dir, { mode: 0o700 });
    if (realpathSync(dir) !== dir) throw Error('目标目录不可用');
    writeFileSync(file, content, { flag: 'wx', mode: 0o600 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw Error('Skill 已存在');
    throw e;
  }
  return { key: 'personal:' + name, location: displayLocation('personal', name) };
}

function compose(name: string, input: z.infer<typeof editSchema>, token: string, previous = '') {
  if (!interactionSafe(input, [token], limit * 2 + 1024)) throw Error('内容包含敏感信息');
  const description = JSON.stringify(input.description.replace(/[\r\n]+/g, ' '));
  // Keep unrelated frontmatter fields (including nested values) on imported skills.
  const other = previous
    .match(frontmatter)?.[1]
    .split(/\n(?=\S)/)
    .filter((field) => !/^(name|description)\s*:/.test(field))
    .join('\n');
  return [
    '---',
    'name: ' + name,
    'description: ' + description,
    ...(other ? [other] : []),
    '---',
    '',
    input.body.replaceAll('\r\n', '\n'),
    '',
  ].join('\n');
}

export function createPersonalSkill(root: string, token: string, raw: unknown) {
  const input = createSchema.parse(raw);
  return newPersonal(root, token, input.name, compose(input.name, input, token));
}

export function importPersonalSkill(root: string, token: string, sourcePath: string) {
  if (
    !isAbsolute(sourcePath) ||
    resolve(sourcePath) !== sourcePath ||
    localContextPathPolicy.sensitive(sourcePath) ||
    !interactionSafe(sourcePath, [token])
  )
    throw Error(zh.skillSourceInvalid);
  protect(sourcePath);
  let file: string, text: string;
  try {
    if (realpathSync(sourcePath) !== sourcePath) throw Error(zh.skillSourceInvalid);
    file = lstatSync(sourcePath).isDirectory() ? join(sourcePath, 'SKILL.md') : sourcePath;
    if (basename(file) !== 'SKILL.md') throw Error(zh.skillSourceInvalid);
    text = readSkill(file, token, true).text;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code) throw Error(zh.skillSourceInvalid);
    throw e;
  }
  const meta = readMeta(text);
  const name = meta.name || basename(dirname(file));
  if (!interactionSafe(meta, [token], limit * 2 + 1024)) throw Error('内容包含敏感信息');
  return newPersonal(root, token, name, text);
}

function existingPersonal(root: string, token: string, key: string) {
  if (!key.startsWith('personal:')) throw Error(zh.skillReadOnly);
  const name = key.slice('personal:'.length);
  const paths = personalPaths(root, name, token);
  if (realpathSync(paths.dir) !== paths.dir) throw Error(zh.skillSourceInvalid);
  return { ...paths, name, ...readSkill(paths.file, token, true) };
}

export function skillVersion(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

export function updatePersonalSkill(root: string, token: string, key: string, raw: unknown) {
  const { version, ...input } = editSchema
    .extend({
      version: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .optional(),
    })
    .parse(raw);
  const { base, name, file, text, stat } = existingPersonal(root, token, key);
  if (version && version !== skillVersion(text)) throw Error(zh.skillChanged);
  const content = compose(name, input, token, text);
  checkText(Buffer.from(content), token, true);
  const tmp = join(base, '.' + randomUUID());
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    writeFileSync(fd, content);
    const now = lstatSync(file);
    if (
      realpathSync(file) !== file ||
      stat.dev !== now.dev ||
      stat.ino !== now.ino ||
      stat.ctimeMs !== now.ctimeMs
    )
      throw Error(zh.skillChanged);
    renameSync(tmp, file);
  } catch (e) {
    unlinkSync(tmp);
    throw e;
  } finally {
    closeSync(fd);
  }
  return { key, location: displayLocation('personal', name) };
}

export function deletePersonalSkill(db: DatabaseSync, root: string, token: string, key: string) {
  const { base, dir, stat } = existingPersonal(root, token, key);
  // Move out of the live namespace before recursive removal; never follow a swapped link.
  const retired = join(base, '.' + randomUUID());
  let moved = false;
  try {
    transaction(db, () => {
      db.prepare("DELETE FROM policy_rules WHERE id=? AND kind='skill'").run('skill:' + key);
      db.prepare('DELETE FROM skill_settings WHERE skill=?').run(key);
      renameSync(dir, retired);
      moved = true;
      if (realpathSync(retired) !== retired) throw Error(zh.skillChanged);
      const now = lstatSync(join(retired, 'SKILL.md'));
      if (stat.dev !== now.dev || stat.ino !== now.ino) throw Error(zh.skillChanged);
    });
  } catch (e) {
    if (moved) renameSync(retired, dir);
    throw e;
  }
  rmSync(retired, { recursive: true });
}

export function skillPrompt(
  prompt: string,
  db: DatabaseSync,
  space: string,
  dir: string,
  token: string,
  selected: string[] = [],
  bound = '',
  root?: string,
) {
  const keys = [...new Set([...selected, ...bound.split(/[,\s]+/).filter(Boolean)])];
  if (!keys.length) return prompt;
  if (keys.length > 8) throw Error('Skill 数量超限');
  const roots = defaultSkillRoots(dir, root);
  const paths = keys.map((key) => {
    const item = catalog(db, space, dir, token, roots, skillKey.parse(key))[0];
    if (!item?.enabled) throw Error('Skill 不可用');
    return item.path;
  });
  const pointer = '\nSkills: ' + JSON.stringify(paths);
  if (pointer.length > 1024) throw Error('Skill 路径过长');
  return prompt + pointer;
}
