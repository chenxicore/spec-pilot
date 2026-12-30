import { signalTree, drainWindowsTree } from '../../../src/server/process/process-tree.mjs';
import { codexHome } from '../../core-runtime/src/codex-home';
import { z } from 'zod';
import { fork } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { DatabaseSync } from 'node:sqlite';
import { interactionSafe, isolatedProviderEnvironment, catalogEntry } from '@specpilot/core-runtime';
import { agent, catalogTools, model, provider } from './agents';
import { localAgent } from './local-agents';

type Option = { id: string; label: string };
type Result = { models: Option[]; source: 'agent' | 'builtin' | 'configured' | 'unavailable' };
const empty: Result = { models: [], source: 'unavailable' };
const lifecycle = channel('specpilot.models.exit');
function filtered(value: Result, secrets: string[]): Result {
  const models = value.models
    .filter(
      (row) =>
        model.safeParse(row.id).success &&
        typeof row.label === 'string' &&
        /^[\p{L}\p{N}\p{M} .:_+/@(),\[\]-]{1,160}$/u.test(row.label) &&
        !!row.label.trim() &&
        !row.id.includes('://') &&
        !row.label.includes('://') &&
        interactionSafe(row, secrets),
    )
    .slice(0, 200)
    .map(({ id, label }) => ({ id, label }));
  return models.length ? { models, source: value.source } : empty;
}
// Neither arbitrary URLs nor proxy credentials belong in model discovery.
export function modelProxies(base: NodeJS.ProcessEnv, secrets: string[]) {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY']) {
    for (const name of [key, key.toLowerCase()]) {
      const value = base[name];
      if (!value || value.length > 2048 || /[@%\\\x00-\x1f]/.test(value) || !interactionSafe(value, secrets))
        continue;
      if (key === 'NO_PROXY') {
        if (
          !value
            .split(',')
            .every((part) =>
              /^(?:\*|(?:\*?\.)?[a-z0-9.-]+|\[[a-f0-9:]+\]|::1)(?::\d{1,5}|\/\d{1,3})?$/i.test(part.trim()),
            )
        )
          continue;
      } else {
        if (!/^(?:https?|socks5):\/\/(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::\d{1,5})?\/?$/i.test(value)) continue;
        try {
          const url = new URL(value);
          if (!url.hostname || url.port === '0') continue;
        } catch {
          continue;
        }
      }
      env[name] = value;
    }
  }
  return env;
}

async function reap(group: number) {
  if (process.platform === 'win32') return drainWindowsTree(group);
  for (let i = 0; i < 100; i++) {
    try {
      signalTree(group, i === 0 ? 'SIGKILL' : 0);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ESRCH') return;
      if ((e as NodeJS.ErrnoException).code !== 'EPERM') throw e;
    }
    await delay(25);
  }
  throw Error('Model query process group still active');
}
async function probe(
  id: string,
  command: string,
  path: string,
  root: string,
  proxies: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<Result> {
  const cwd = mkdtempSync(join(root, 'models-'));
  try {
    const compiled = import.meta.specpilotCompiled;
    const env = isolatedProviderEnvironment(process.env, {
      ...proxies,
      PATH: path,
      ELECTRON_RUN_AS_NODE: '1',
      TMPDIR: cwd,
      CODEX_HOME: id === 'codex' ? codexHome(cwd) : undefined,
    });
    delete env.NODE_PATH;
    const child = fork(
      new URL(compiled ? './model-probe.mjs' : './model-probe.ts', import.meta.url),
      [id, command],
      {
        cwd,
        env,
        execArgv: compiled ? [] : ['--import', import.meta.resolve('tsx')],
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        timeout: id === 'antigravity' ? 18000 : 15000,
        killSignal: 'SIGKILL',
      },
    );
    let group: number | undefined,
      models: Option[] = [];
    // Let a starting helper report its detached group before stopping it.
    const stop = () => {
      if (group && child.exitCode === null) child.kill('SIGKILL');
    };
    signal.addEventListener('abort', stop, { once: true });
    const code = await new Promise<number | null>((resolve) => {
      child.on('message', (m: { group?: number; models?: Option[] }) => {
        if (m.group && Number.isSafeInteger(m.group) && m.group > 1) group = m.group;
        if (signal.aborted) stop();
        if (Array.isArray(m.models)) models = m.models;
      });
      child.on('error', () => {
        if (child.pid) child.kill('SIGKILL');
      });
      child.once('close', resolve);
    });
    signal.removeEventListener('abort', stop);
    if (process.platform === 'win32' && child.pid) await drainWindowsTree(child.pid);
    if (!group) return empty;
    await reap(group);
    lifecycle.publish({ id, group, pid: child.pid });
    return code === 0 && !signal.aborted ? { models, source: 'agent' } : empty;
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
}

const ttl = 30 * 60_000;
const stored = z
  .object({
    command: z.string(),
    updatedAt: z.number().int().nonnegative(),
    source: z.literal('agent'),
    models: z
      .array(z.object({ id: z.string(), label: z.string() }).strict())
      .min(1)
      .max(200),
  })
  .strict();

export function modelReader(db: DatabaseSync, root: string, secrets: () => string[]) {
  const pending = new Map<string, Promise<Result>>();
  const controller = new AbortController();
  const { signal } = controller;
  const select = db.prepare("SELECT rule FROM policy_rules WHERE kind='models' AND id=?");
  const save = db.prepare("INSERT OR REPLACE INTO policy_rules(id,kind,rule) VALUES(?,'models',?)");
  function cached(id: string, command: string, privateValues: string[]) {
    const raw = select.get('models:' + id)?.rule;
    if (typeof raw !== 'string' || raw.length > 100_000) return;
    let data;
    try {
      data = stored.safeParse(JSON.parse(raw));
    } catch {
      return;
    }
    if (!data.success || data.data.command !== command || data.data.updatedAt > Date.now()) return;
    const value = filtered(data.data, privateValues);
    if (value.models.length)
      return { value, fresh: Date.now() - data.data.updatedAt < (id === 'pi' ? 60_000 : ttl) };
  }
  async function read(id: string, refresh: boolean, warming = false): Promise<Result> {
    if (signal.aborted) return empty;
    const pref = agent(db, id);
    if (!pref.enabled || (warming && pref.runMode === 'cli') || id.startsWith('cli-')) return empty;
    if (id.startsWith('local-')) {
      const local = localAgent(db, provider.parse(id))!;
      return filtered(
        { source: 'configured', models: local.models.map((id) => ({ id, label: id })) },
        secrets(),
      );
    }
    const tools = catalogTools(db),
      entry = catalogEntry(id),
      command = tools.resolve(entry.command);
    const privateValues = secrets();
    if (!command || !entry.dual || !interactionSafe(command, privateValues)) return empty;
    if (id === 'claude')
      return filtered(
        { source: 'builtin', models: ['sonnet', 'opus', 'haiku'].map((id) => ({ id, label: id })) },
        privateValues,
      );
    // Consult the validated SQLite row before pending work, even during forced refresh.
    const hit = !refresh && cached(id, command, privateValues);
    if (hit && hit.fresh) return hit.value;
    const key = JSON.stringify([id, command]);
    let work = pending.get(key);
    if (!work) {
      work = probe(id, command, tools.path, root, modelProxies(process.env, privateValues), signal)
        .then((raw) => {
          if (signal.aborted || !agent(db, id).enabled || catalogTools(db).resolve(entry.command) !== command)
            return empty;
          const current = secrets();
          const value = filtered(raw, current);
          if (!value.models.length || !interactionSafe(command, current)) return empty;
          save.run('models:' + id, JSON.stringify({ ...value, command, updatedAt: Date.now() }));
          return value;
        })
        .finally(() => pending.delete(key));
      pending.set(key, work);
    }
    if (hit) {
      void work.catch(report);
      return hit.value;
    }
    return work;
  }
  function report() {
    console.warn('Background model discovery failed');
  }
  function warm() {
    for (const id of ['codex', 'opencode', 'antigravity']) {
      void read(id, false, true).catch(report);
    }
  }
  return {
    read,
    warm,
    async close() {
      controller.abort();
      const results = await Promise.allSettled([...pending.values()]);
      const failure = results.find((r) => r.status === 'rejected');
      if (failure) throw failure.reason;
    },
  };
}
