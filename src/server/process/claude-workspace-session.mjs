// Persist only a completed, bounded native transcript outside the project.
// The CLI writes to its own private scratch. It never gets write access to the
// host's transcript archive or to the user's Claude configuration directory.
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { interactionSafe } from './workspace-interaction.mjs';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
function transcript(path, secrets) {
  if (realpathSync(path) !== path) return;
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > 16 * 1024 * 1024) return;
  const bytes = readFileSync(path);
  const text = bytes.toString('utf8');
  if (interactionSafe(text, secrets, 32 * 1024 * 1024) && text.split('\n').filter(Boolean).every(line => { try { return interactionSafe(JSON.parse(line), secrets, 32 * 1024 * 1024); } catch { return false; } })) return bytes;
}
export function claudeArchive(root, source, projectId, binding, sessionId, secrets) {
  try {
    if (!uuid.test(source) || !uuid.test(sessionId)) return;
    const dir = join(realpathSync(root), source);
    const record = JSON.parse(readFileSync(join(dir, 'record.json'), 'utf8'));
    if (record.runToken !== source || record.run?.projectId !== projectId || record.sessionBinding !== binding ||
        !['claude-json', 'claude-control'].includes(record.transport) || record.status !== 'exited' || record.result?.reason !== 'exit' || record.result?.code !== 0 || record.result?.protocolError || record.result?.sessionId !== sessionId) return;
    const entry = JSON.parse(readFileSync(join(dir, 'claude-session.json'), 'utf8'));
    if (typeof entry.project !== 'string' || !/^[-\w.]{1,255}$/.test(entry.project) || ['.', '..'].includes(entry.project)) return;
    const bytes = transcript(join(dir, 'claude-session.jsonl'), secrets);
    if (bytes) return { bytes, project: entry.project };
  } catch { /* expired or ineligible sessions fall back to project handoff */ }
}
export function prepareClaudeSession(options, directory, cwd, env, record, secrets) {
  const rel = relative(realpathSync(cwd), realpathSync(directory));
  if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)) throw new Error('Claude 独立会话目录必须位于工作区外');
  const config = realpathSync(env.TMPDIR);
  env.CLAUDE_CONFIG_DIR = config;
  if (options.source) {
    const previous = claudeArchive(dirname(directory), options.source, record.run.projectId, record.sessionBinding, options.id, secrets);
    if (!previous) throw new Error('Claude 会话记录已变化，请重开会话');
    const dir = join(config, 'projects', previous.project);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, options.id + '.jsonl'), previous.bytes, { flag: 'wx', mode: 0o600 });
  }
  return config;
}
export function saveClaudeSession(config, directory, id, secrets) {
  if (!uuid.test(id) || !config) return false;
  try {
    const projects = join(config, 'projects');
    if (!existsSync(projects) || realpathSync(projects) !== projects) return false;
    for (const dir of readdirSync(projects, { withFileTypes: true })) {
      if (!dir.isDirectory() || !/^[-\w.]{1,255}$/.test(dir.name)) continue;
      const path = join(projects, dir.name, id + '.jsonl');
      if (!existsSync(path)) continue;
      const bytes = transcript(path, secrets);
      if (!bytes) return false;
      writeFileSync(join(directory, 'claude-session.jsonl'), bytes, { flag: 'wx', mode: 0o600 });
      writeFileSync(join(directory, 'claude-session.json'), JSON.stringify({ project: basename(dir.name) }), { flag: 'wx', mode: 0o600 });
      return true;
    }
  } catch { /* output still completes if retaining native history is ineligible */ }
  return false;
}
