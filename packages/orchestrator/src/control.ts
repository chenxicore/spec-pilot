import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { interactionSafe } from '@specpilot/core-runtime';
import type { Runner } from './runner';
import { workspace, allowed } from './files';
import { decisionView, conventions } from './memory';
export const maxBytes = 1024 * 1024;
const scope = z
  .object({ workspace: z.string().min(1).optional(), graph: z.string().uuid().optional() })
  .strict();
export function bounded(value: unknown, secret: string[]) {
  const body = JSON.stringify(value);
  if (Buffer.byteLength(body) > maxBytes || !interactionSafe(value, secret, maxBytes))
    throw Error('响应含敏感内容或超过 1 MiB');
  return body;
}
export async function control(
  action: string,
  body: unknown,
  runner: Runner,
  root: string,
  token: string,
  add: (path: string) => unknown,
) {
  const db = runner.db;
  if (action === 'open') {
    const { path } = z.object({ path: z.string() }).strict().parse(body);
    const cwd = workspace(path, root);
    if (!interactionSafe(cwd, [token])) throw Error('路径无效');
    const row = add(cwd) as { id: string };
    runner.events.emit('open', cwd);
    return { opened: true, workspaceId: row.id, path: cwd };
  }
  if (action === 'status') {
    z.object({}).strict().parse(body);
    return {
      online: true,
      pid: process.pid,
      workspaces: db.prepare('SELECT id,path FROM workspaces').all(),
      graphs: db
        .prepare(
          "SELECT id,workspaceId,status FROM task_graphs WHERE status IN ('running','waiting_approval','interrupted','failed')",
        )
        .all(),
      worktrees: db.prepare('SELECT id,graphId,branch,port,status FROM worktrees').all(),
      pending: db
        .prepare(
          "SELECT graphId,id AS nodeId,roleId,CASE WHEN pending IS NULL THEN 'gate' ELSE json_extract(pending,'$.kind') END AS kind FROM task_nodes WHERE status='waiting_approval' OR pending IS NOT NULL",
        )
        .all(),
    };
  }
  if (action === 'mailbox') {
    const { graph } = z.object({ graph: z.string().uuid() }).strict().parse(body);
    if (!db.prepare('SELECT 1 FROM task_graphs WHERE id=?').get(graph)) throw Error('任务不存在');
    return runner.mail.view(graph);
  }
  if (!['context', 'verify'].includes(action)) throw Error('操作无效');
  const q = scope.parse(body);
  const path = q.workspace ? workspace(q.workspace, root) : undefined;
  const graph = q.graph
    ? db.prepare('SELECT workspaceId FROM task_graphs WHERE id=?').get(q.graph)
    : undefined;
  if (q.graph && !graph) throw Error('任务不存在');
  const w = path
    ? db.prepare('SELECT id,path FROM workspaces WHERE path=?').get(path)
    : db.prepare('SELECT id,path FROM workspaces WHERE id=?').get(graph?.workspaceId ?? null);
  if (!w || (graph && w.id !== graph.workspaceId) || workspace(String(w.path), root) !== w.path)
    throw Error('工作区不匹配');
  const id = String(w.id);
  const graphId =
    q.graph ??
    db
      .prepare('SELECT id FROM task_graphs WHERE workspaceId=? ORDER BY updated DESC,rowid DESC LIMIT 1')
      .get(id)
      ?.id?.toString();
  if (action === 'verify') return runner.verifyConfigured(id, String(w.path), graphId);
  const docs = conventions(String(w.path), token);
  const artifacts = graphId
    ? db
        .prepare(
          'SELECT a.id,a.nodeId,a.path,a.kind FROM artifacts a JOIN task_nodes n ON a.nodeId=n.id WHERE n.graphId=? ORDER BY a.rowid DESC LIMIT 10001',
        )
        .all(graphId)
    : [];
  if (artifacts.length > 10000 || artifacts.some((a) => !allowed(String(a.path))))
    throw Error('产物清单过长或含敏感路径');
  return {
    ...decisionView(db, id, token),
    workspaceId: id,
    graphId: graphId ?? null,
    anchor: graphId ? runner.memory.get(graphId) : null,
    conventions: docs.map((d) => ({
      name: d.name,
      summary: d.text.slice(0, 2048),
      truncated: d.text.length > 2048,
    })),
    artifacts,
  };
}

export function registerWorkspace(db: DatabaseSync, root: string, path: string, config?: string) {
  const cwd = workspace(path, root);
  db.prepare('INSERT OR IGNORE INTO workspaces(id,path,config) VALUES(?,?,?)').run(randomUUID(), cwd, config ?? null);
  return db.prepare('SELECT * FROM workspaces WHERE path=?').get(cwd)!;
}
