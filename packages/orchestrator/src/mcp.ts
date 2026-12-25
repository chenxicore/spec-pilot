import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  validateMcpServerConfig,
  mcpConfigFingerprint,
  interactionSafe,
  isolatedProviderEnvironment,
  runDurableProcess,
  type McpServerConfig,
} from '@specpilot/core-runtime';
import { transaction } from './db';
import { file } from './files';
declare global {
  interface ImportMeta {
    readonly specpilotCompiled?: boolean;
  }
}
const pairs = z
  .record(z.string().max(128), z.string().min(1).max(4096))
  .refine((m) => Object.keys(m).length <= 64);
const schema = z
  .object({
    label: z.string().trim().min(1).max(80),
    transport: z.enum(['stdio', 'http', 'sse']),
    command: z.string().max(500).optional(),
    args: z.array(z.string().max(2048)).max(48).optional(),
    url: z.string().max(2048).optional(),
    enabled: z.boolean().default(false),
    env: pairs.optional(),
    headers: pairs.optional(),
  })
  .strict();
function values(c: McpServerConfig) {
  return [...Object.values(c.env ?? {}), ...Object.values(c.headers ?? {})];
}
export class Servers {
  private jobs = new Map<string, { abort: AbortController; job: Promise<unknown> }>();
  constructor(
    private db: DatabaseSync,
    private root: string,
    private token: string,
  ) {}
  private rows(space: string) {
    return this.db
      .prepare(
        `SELECT s.*,p.valuesJson,g.server FROM mcp_servers s
 JOIN mcp_private p ON p.id=s.id LEFT JOIN mcp_grants g ON g.space=s.space AND g.server=s.id
 WHERE s.space=? ORDER BY s.rowid`,
      )
      .all(space)
      .map((r) => {
        const config: McpServerConfig = {
          ...JSON.parse(String(r.config)),
          ...JSON.parse(String(r.valuesJson)),
        };
        validateMcpServerConfig(config);
        return {
          config,
          granted: !!r.server,
          verified: r.verified === mcpConfigFingerprint(config),
          tools: JSON.parse(String(r.tools ?? '[]')),
        };
      });
  }
  list(space: string) {
    return this.rows(space).map(({ config: { env, headers, ...publicData }, ...info }) => ({
      ...publicData,
      ...info,
      envKeys: Object.keys(env ?? {}),
      headerKeys: Object.keys(headers ?? {}),
      masked: !!(Object.keys(env ?? {}).length + Object.keys(headers ?? {}).length),
    }));
  }
  save(space: string, body: unknown, existing?: string) {
    const id = existing ?? randomUUID();
    const { env, headers, ...data } = schema.parse(body);
    const rows = this.rows(space),
      old = rows.find((r) => r.config.id === id)?.config;
    if ((existing && !old) || (!existing && rows.length >= 16)) throw Error();
    const publicData = { id, ...data };
    const secrets = { env: env ?? old?.env ?? {}, headers: headers ?? old?.headers ?? {} };
    const config = { ...publicData, ...secrets };
    validateMcpServerConfig(config);
    if (
      !interactionSafe(
        [publicData, Object.keys(secrets.env), Object.keys(secrets.headers)],
        [this.token, ...values(config)],
      ) ||
      (config.transport === 'stdio' && (config.url || Object.keys(secrets.headers).length)) ||
      (config.transport !== 'stdio' &&
        (config.command ||
          config.args ||
          Object.keys(secrets.env).length ||
          new URL(config.url!).port === '4317' ||
          new URL(config.url!).search ||
          new URL(config.url!).hash))
    )
      throw Error();
    // Never carry private fields forward when the destination changes.
    if (
      old &&
      (old.command !== data.command ||
        old.url !== data.url ||
        JSON.stringify(old.args) !== JSON.stringify(data.args)) &&
      ((env === undefined && Object.keys(secrets.env).length) ||
        (headers === undefined && Object.keys(secrets.headers).length))
    )
      throw Error();
    transaction(this.db, () => {
      this.db
        .prepare('INSERT OR REPLACE INTO mcp_servers(id,space,config) VALUES(?,?,?)')
        .run(id, space, JSON.stringify(publicData));
      this.db.prepare('INSERT INTO mcp_private VALUES(?,?)').run(id, JSON.stringify(secrets));
    });
    return { id };
  }
  remove(space: string, id: string) {
    this.db.prepare('DELETE FROM mcp_servers WHERE space=? AND id=?').run(space, id);
  }
  grant(space: string, id: string, allowed: boolean) {
    if (allowed) {
      if (!this.rows(space).some((r) => r.config.id === id && r.config.enabled && r.verified)) throw Error();
      this.db.prepare('INSERT OR IGNORE INTO mcp_grants VALUES(?,?)').run(space, id);
    } else this.db.prepare('DELETE FROM mcp_grants WHERE space=? AND server=?').run(space, id);
  }
  forTurn(space: string, role: string, write: boolean) {
    if (role !== 'execution' || !write) return [];
    return this.rows(space)
      .filter((r) => r.granted && r.verified && r.config.enabled)
      .map((r) => r.config);
  }
  async probe(space: string, id: string) {
    const c = this.rows(space).find((r) => r.config.id === id)?.config;
    if (!c || this.jobs.size >= 3 || this.jobs.has(id)) throw Error();
    const abort = new AbortController();
    const job = this.runProbe(c, space, abort.signal);
    this.jobs.set(id, { abort, job });
    try {
      return await job;
    } finally {
      this.jobs.delete(id);
    }
  }
  async shutdown() {
    const jobs = [...this.jobs.values()];
    for (const j of jobs) j.abort.abort();
    await Promise.allSettled(jobs.map((j) => j.job));
  }
  private async runProbe(c: McpServerConfig, space: string, signal: AbortSignal) {
    const cwd = mkdtempSync(join(this.root, 'probe-'));
    this.db.prepare('UPDATE mcp_servers SET verified=NULL,tools=NULL WHERE id=?').run(c.id);
    try {
      writeFileSync(join(cwd, 'server.json'), JSON.stringify(c), { mode: 0o600, flag: 'wx' });
      const result = await runDurableProcess(
        {
          command: process.execPath,
          args: import.meta.specpilotCompiled
            ? [fileURLToPath(new URL('./probe.mjs', import.meta.url))]
            : ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL('./probe.ts', import.meta.url))],
          cwd,
          timeout: 20000,
          signal,
          workspaceSandbox: true,
          env: isolatedProviderEnvironment(process.env, { ELECTRON_RUN_AS_NODE: '1' }),
        },
        {
          root: join(this.root, 'mcp-tests'),
          redactions: [this.token, ...values(c)],
          onStart() {},
          onProgress() {},
          isCurrent: () => true,
        },
      );
      if (result.code !== 0 || result.reason !== 'exit') throw Error();
      const tools = z
        .array(
          z
            .object({
              name: z.string().min(1).max(256),
              risk: z.enum(['read', 'write', 'destructive', 'unknown']),
            })
            .strict(),
        )
        .max(200)
        .parse(JSON.parse(file(cwd, 'tools.json', this.token).toString()));
      const current = this.rows(space).find((r) => r.config.id === c.id);
      const fingerprint = mcpConfigFingerprint(c);
      if (
        !current ||
        mcpConfigFingerprint(current.config) !== fingerprint ||
        !interactionSafe(tools, [this.token, ...values(c)])
      )
        throw Error();
      this.db
        .prepare('UPDATE mcp_servers SET verified=?,tools=? WHERE id=?')
        .run(fingerprint, JSON.stringify(tools), c.id);
      return { tools };
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }
}
