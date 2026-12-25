import type { DatabaseSync } from 'node:sqlite';
import { basename } from 'node:path';
import { z } from 'zod';
import { isBuiltin, profiles } from '../../core-runtime/src/profiles';
import { redactAgentCallText } from '../../../src/server/process/agent-call-records.mjs';
import { interactionSafe } from '../../../src/server/process/workspace-interaction.mjs';
import { safe } from './files';

// Only infer individual credentials from long, mixed URL components.
// Recheck on read too: earlier v13 rows stored ordinary route names in tokens.
export function isWebhookToken(value: string) {
  return value.length >= 16 && /[a-z]/i.test(value) && /[0-9]/.test(value);
}

export function privateValues(db: DatabaseSync) {
  // Search backfill also runs before the v13 migration.
  const hooks = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='webhook_private'").get()
    ? `UNION SELECT atom, path='$.tokens' AS derived FROM webhook_private, json_tree(valuesJson)
       WHERE type='text' AND (fullkey IN ('$.url','$.secret') OR path='$.tokens'
         OR (fullkey='$.chatId' AND length(atom)>=8))` : '';
  return db
    .prepare(
      `SELECT DISTINCT atom, 0 AS derived FROM (SELECT valuesJson FROM agent_private UNION ALL SELECT valuesJson FROM mcp_private),
       json_tree(valuesJson) WHERE type='text' AND length(atom)>0 ${hooks}`,
    )
    .all()
    .filter((row) => !row.derived || isWebhookToken(String(row.atom)))
    .map((row) => String(row.atom));
}
// Trigger and migration use exactly the same projection. Never copy artifact bodies.
export function registerSearch(db: DatabaseSync) {
  db.function('search_clean', (v) => {
    const secrets = privateValues(db);
    const text = redactAgentCallText(String(v ?? ''), secrets);
    return safe(Buffer.from(text), secrets) ? text.slice(0, 65536) : '';
  });
}
export function migrateSearch(db: DatabaseSync) {
  db.exec(
    `CREATE VIRTUAL TABLE search_index USING fts5(graphId UNINDEXED,nodeId UNINDEXED,workspaceId UNINDEXED,provider,kind UNINDEXED,text,source UNINDEXED,tokenize='unicode61');`,
  );
  for (const [kind, table, column, joins, g, n, p] of [
    ['title', 'task_graphs', 'title', '', 's', 'NULL', "''"],
    ['prompt', 'task_nodes', 'prompt', 'JOIN task_graphs g ON g.id=s.graphId', 'g', 's.id', 's.provider'],
    ['reply', 'task_nodes', 'reply', 'JOIN task_graphs g ON g.id=s.graphId', 'g', 's.id', 's.provider'],
    [
      'artifact',
      'artifacts',
      'path',
      'JOIN task_nodes n ON n.id=s.nodeId JOIN task_graphs g ON g.id=n.graphId',
      'g',
      'n.id',
      'n.provider',
    ],
  ]) {
    const insert = `INSERT INTO search_index SELECT ${g}.id,${n},${g}.workspaceId,search_clean(${p}),'${kind}',search_clean(s.${column}),s.id FROM ${table} s ${joins} WHERE length(s.${column})>0`;
    const remove = `DELETE FROM search_index WHERE kind='${kind}' AND source=old.id;`;
    db.exec(`${insert}; CREATE TRIGGER search_${kind}_insert AFTER INSERT ON ${table} BEGIN ${insert} AND s.id=new.id; END;
 CREATE TRIGGER search_${kind}_update AFTER UPDATE OF ${column}${table === 'task_nodes' ? ',provider' : ''} ON ${table} WHEN old.${column} IS NOT new.${column}${table === 'task_nodes' ? ' OR old.provider IS NOT new.provider' : ''} BEGIN ${remove} ${insert} AND s.id=new.id; END;
 CREATE TRIGGER search_${kind}_delete AFTER DELETE ON ${table} BEGIN ${remove} END;`);
  }
  db.exec(`CREATE TRIGGER search_artifact_provider AFTER UPDATE OF provider ON task_nodes WHEN old.provider IS NOT new.provider BEGIN UPDATE search_index SET provider=search_clean(new.provider) WHERE kind='artifact' AND nodeId=new.id; END;
  ALTER TABLE worktrees ADD COLUMN deliveryHead TEXT; PRAGMA user_version=9`);
}
export function searchHistory(db: DatabaseSync, input: unknown, secrets: string[]) {
  const { q, workspaceId, provider } = z
    .object({
      q: z.string().trim().min(1).max(100),
      workspaceId: z.string().optional(),
      provider: z.string().optional(),
    })
    .strict()
    .parse(input);
  if (!interactionSafe(q, secrets)) return [];
  const terms = q.match(/[\p{L}\p{N}_]+/gu)?.slice(0, 10);
  if (!terms?.length) return [];
  const match = terms.map((t) => '"' + t + '"*').join(' AND ');
  const sql = `WITH hits AS (SELECT rowid AS k,rank AS score FROM search_index WHERE search_index MATCH ?
 UNION ALL SELECT rowid,0 FROM search_index WHERE instr(lower(text),lower(?))>0 OR instr(lower(provider),lower(?))>0 OR provider IN (SELECT id FROM local_agents WHERE instr(lower(json_extract(config,'$.name')),lower(?))>0) OR (provider='antigravity' AND lower(?)='agy'))
 SELECT i.graphId,i.nodeId,i.workspaceId,i.provider,i.kind,i.text,w.path,coalesce(n.created,g.updated,w.created) AS time,l.config
 FROM hits JOIN search_index i ON i.rowid=hits.k JOIN task_graphs g ON g.id=i.graphId JOIN workspaces w ON w.id=g.workspaceId LEFT JOIN task_nodes n ON n.id=i.nodeId LEFT JOIN local_agents l ON l.id=i.provider
 WHERE (? IS NULL OR i.workspaceId=?) AND (? IS NULL OR i.provider=?) GROUP BY hits.k ORDER BY min(score),time DESC LIMIT 30`;
  return db
    .prepare(sql)
    .all(match, q, q, q, q, workspaceId ?? null, workspaceId ?? null, provider ?? null, provider ?? null)
    .flatMap(({ text, path, config, ...r }) => {
      const id = String(r.provider),
        name = isBuiltin(id) ? profiles[id].name : config ? JSON.parse(String(config)).name : id;
      const value = redactAgentCallText(String(text), secrets);
      const start = Math.max(0, value.toLowerCase().indexOf(terms[0].toLowerCase()) - 42);
      const hit = {
        ...r,
        agent: name,
        workspace: basename(String(path)),
        snippet: value.slice(start, start + 155),
        terms,
      };
      return interactionSafe(hit, secrets) ? [hit] : [];
    });
}
