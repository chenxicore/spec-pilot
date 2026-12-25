import { z } from 'zod';
import type { Runner } from './runner';
import { allowed, safe } from './files';
export function browserTarget(runner: Runner, body: unknown) {
  const id = z.string().uuid();
  const { workspaceId, graphId, nodeId, worktreeId } = z
    .object({ workspaceId: id, graphId: id.optional(), nodeId: id.optional(), worktreeId: id.optional() })
    .strict()
    .parse(body);
  const row = runner.db
    .prepare(
      `SELECT n.id,n.graphId,n.worktreeId,n.checkpoint,a.path,w.path AS root FROM task_nodes n JOIN task_graphs g ON g.id=n.graphId JOIN workspaces w ON g.workspaceId=w.id LEFT JOIN artifacts a ON a.nodeId=n.id AND a.kind='html' WHERE g.workspaceId=? AND (? IS NULL OR g.id=?) AND (? IS NULL OR n.id=?) AND (? IS NULL OR n.worktreeId=?) AND n.checkpoint IS NOT NULL AND n.status NOT IN ('cancelled','running','failed') ORDER BY n.rowid DESC,a.rowid LIMIT 1`,
    )
    .get(
      workspaceId,
      graphId ?? null,
      graphId ?? null,
      nodeId ?? null,
      nodeId ?? null,
      worktreeId ?? null,
      worktreeId ?? null,
    );
  if (!row) throw Error('No browser target');
  const base = {
    workspaceId,
    graphId: String(row.graphId),
    nodeId: String(row.id),
    checkpoint: String(row.checkpoint),
  };
  if (worktreeId) {
    const t = runner.trees.get(worktreeId);
    if (
      t.graphId !== row.graphId ||
      t.target !== row.root ||
      !runner.trees.supervised(worktreeId) ||
      t.port === 4317 ||
      runner.trees.fingerprint(t.id) !== row.checkpoint
    )
      throw Error('Inactive preview');
    return { ...base, worktreeId, port: t.port };
  }
  const path = String(row.path ?? '');
  if (!allowed(path) || !safe(Buffer.from(path), runner.redactions)) throw Error('No signed prototype');
  return { ...base, path };
}
