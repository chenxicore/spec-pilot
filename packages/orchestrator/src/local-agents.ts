import { randomUUID } from 'node:crypto';
import { accessSync, constants, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  identity,
  interactionSafe,
  isBuiltin,
  profile,
  verifyLocal,
  type LocalAgent,
  type Negotiation,
  type Provider,
  type WarmProcessPool,
} from '@specpilot/core-runtime';
import { catalogTools } from './catalog-tools';
import { cliArgs } from './cli-options';
import { transaction } from './db';
const environment = z.record(z.string(), z.string());
const config = z
  .object({
    trusted: z.literal(true),
    name: z.string().trim().min(1).max(48),
    command: z.string().max(1024),
    argv: z.array(z.string()).max(32),
    env: environment.default({}),
  })
  .strict();
type Registered = LocalAgent & { canWrite: boolean };
type CustomCli = Pick<LocalAgent, 'name' | 'command' | 'argv' | 'env' | 'sha256' | 'binding'> & {
  id: string;
};
function registered<T extends CustomCli>(db: DatabaseSync, id: string): T {
  const row = db
    .prepare('SELECT config,valuesJson FROM local_agents JOIN agent_private USING(id) WHERE id=?')
    .get(id);
  if (!row) throw Error('ACP Agent 未注册');
  const data = JSON.parse(String(row.config));
  if (data.id !== id) throw Error('Agent identity mismatch');
  return { ...data, env: JSON.parse(String(row.valuesJson)) };
}

export function localAgent(db: DatabaseSync, id: Provider) {
  if (isBuiltin(id)) return;
  if (!id.startsWith('local-')) throw Error('ACP Agent 未注册');
  return registered<Registered>(db, id);
}

// Disjoint namespace: these ids can never pass isProvider(), even for read-only chat.
export function customCli(db: DatabaseSync, id: string) {
  if (!/^cli-[a-f0-9-]{36}$/.test(id)) throw Error('Unknown CLI');
  return registered<CustomCli>(db, id);
}

export function saveCli(db: DatabaseSync, body: unknown, secrets: string[], id?: string) {
  const previous = id ? customCli(db, id) : undefined;
  const {
    name,
    command,
    argv,
    env: supplied,
  } = config
    .extend({
      argv: cliArgs,
      env: environment.optional(),
    })
    .parse(body);
  const env = supplied ?? (previous?.command === command ? previous.env : {});
  if (
    !catalogTools(db).trusted(command) ||
    /^(?:(?:npm|npx)-cli\.js|(?:nodejs|corepack|busybox|fish|ash|nu|wsl|cscript|wscript|pipx|pip[0-9.]*)(?:\.exe)?)$/i.test(
      basename(command),
    ) ||
    Object.keys(env).length > 32 ||
    !interactionSafe([name, command, argv, Object.keys(env)], [...secrets, ...Object.values(env)], 20000)
  )
    throw Error('Invalid CLI configuration');
  const key = id ?? 'cli-' + randomUUID();
  const stored = { id: key, name, command, argv, ...identity(command, argv, env) };
  transaction(db, () => {
    db.prepare(
      'INSERT INTO local_agents VALUES(?,?) ON CONFLICT(id) DO UPDATE SET config=excluded.config',
    ).run(key, JSON.stringify(stored));
    db.prepare('INSERT OR REPLACE INTO agent_private VALUES(?,?)').run(key, JSON.stringify(env));
  });
}
export function removeCli(db: DatabaseSync, id: string) {
  customCli(db, id);
  transaction(db, () => {
    db.prepare('DELETE FROM local_agents WHERE id=?').run(id);
    db.prepare('DELETE FROM policy_rules WHERE id=?').run('agent:' + id);
  });
}

export function listLocal(db: DatabaseSync) {
  return db
    .prepare('SELECT id FROM local_agents ORDER BY rowid DESC')
    .all()
    .map((row) => {
      const id = String(row.id);
      if (id.startsWith('cli-')) {
        const a = customCli(db, id);
        let executable = false;
        try {
          accessSync(a.command, constants.X_OK);
          executable = realpathSync(a.command) === a.command;
        } catch {
          /* Keep missing tools editable. Launch always checks the full binding. */
        }
        return {
          id,
          name: a.name,
          path: a.command,
          command: basename(a.command),
          cliArgs: a.argv,
          driver: 'cli',
          custom: true,
          runMode: 'cli',
          matrix: {},
          auth: 'unknown',
          envKeys: Object.keys(a.env),
          sha256: a.sha256,
          capabilities: { transport: 'pty', outputFormat: 'terminal', resumableSession: false },
          available: executable,
          executable,
          selectable: false,
        };
      }
      const a = localAgent(db, id as Provider)!;
      const spec = profile(a.id, a);
      return {
        id: a.id,
        name: a.name,
        path: a.command,
        version: a.version,
        driver: spec.driver,
        matrix: spec.matrix,
        auth: 'unknown',
        experimental: true,
        canWrite: a.canWrite,
        models: a.models,
        envKeys: Object.keys(a.env),
        sha256: a.sha256,
        capabilities: { outputFormat: 'ACP', resumableSession: false },
        available: true,
        executable: true,
        selectable: true,
      };
    });
}
export async function registerLocal(
  db: DatabaseSync,
  pool: WarmProcessPool,
  body: unknown,
  secrets: string[],
) {
  const { trusted, ...fields } = config.parse(body);
  const { env, ...pub } = fields;
  if (!interactionSafe(pub, [...secrets, ...Object.values(env)], 20000) || Object.keys(env).length > 32)
    throw Error('ACP 配置不受信任');
  const a: Registered = {
    ...fields,
    id: `local-${randomUUID()}`,
    ...identity(fields.command, fields.argv, env),
    write: false,
    canWrite: false,
    models: [],
  };
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'sp-acp-check-'))),
    workingDir = join(base, 'work');
  mkdirSync(workingDir);
  const key = { workingDir, taskGraphId: randomUUID(), roleId: 'probe' };
  try {
    const run = async (mode: 'read-only' | 'workspace-write') => {
      let result: Negotiation | undefined;
      await pool.run({
        ...key,
        provider: a.id,
        local: a,
        mode,
        prompt: '',
        timeout: 10000,
        probe: (r) => {
          result = r;
        },
      });
      if (!result?.version) throw Error('ACP version missing');
      return result;
    };
    const result = await run('read-only');
    a.version = result.version;
    a.models = result.models;
    if (result.write) {
      const w = await run('workspace-write');
      if (w.version !== a.version) throw Error('ACP version changed');
      a.canWrite = true;
    }
    verifyLocal(a);
    const { env: values, ...stored } = a;
    transaction(db, () => {
      db.prepare('INSERT INTO local_agents VALUES(?,?)').run(a.id, JSON.stringify(stored));
      db.prepare('INSERT INTO agent_private VALUES(?,?)').run(a.id, JSON.stringify(values));
    });
  } finally {
    await pool.invalidate(key);
    rmSync(base, { recursive: true, force: true });
  }
}
export function updateLocal(db: DatabaseSync, id: Provider, write?: boolean) {
  const a = localAgent(db, id);
  if (!a) throw Error('ACP Agent 未注册');
  transaction(db, () => {
    if (write === undefined) {
      db.prepare('DELETE FROM local_agents WHERE id=?').run(id);
      db.prepare('DELETE FROM policy_rules WHERE id=?').run('agent:' + id);
    } else {
      verifyLocal(a);
      if (write && !a.canWrite) throw Error('ACP 写权限未开启');
      const { env, ...stored } = a;
      db.prepare('UPDATE local_agents SET config=? WHERE id=?').run(JSON.stringify({ ...stored, write }), id);
    }
    db.prepare("UPDATE role_threads SET status='invalidated' WHERE provider=?").run(id);
  });
}
