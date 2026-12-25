import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import { interactionSafe } from '@specpilot/core-runtime';
import { matchesGlob, join } from 'node:path';
import { existsSync, constants, openSync, closeSync, fstatSync, writeFileSync, realpathSync } from 'node:fs';
import { transaction } from '../db';
import { file } from '../files';
import { apply, patch } from '../worktree/git';
import type { WorktreeManager } from '../worktree';
const fields = z
  .object({ goal: z.string(), lockedDecisions: z.string(), outOfScope: z.string(), exitCriteria: z.string() })
  .strict();
export const anchor = fields.refine((a) => format(a).length <= 400, '锚点超过 400 字');
export type TaskAnchor = z.infer<typeof fields>;
export function format(a: TaskAnchor) {
  return [
    a.goal && '目标 ' + a.goal,
    a.lockedDecisions && '锁定 ' + a.lockedDecisions,
    a.outOfScope && '排除 ' + a.outOfScope,
    a.exitCriteria && '验收 ' + a.exitCriteria,
  ]
    .filter(Boolean)
    .join('\n');
}
export function reanchor(
  input: number,
  context: number | undefined,
  last: number | undefined,
  rounds: number,
) {
  return (
    (rounds % 8 === 0 && rounds > 0) || (!!context && input > context * 0.7) || (!!last && input < last * 0.6)
  );
}
export function drift(paths: string[], a: TaskAnchor) {
  const excludes = a.outOfScope.split(/[\s,，;；]+/).filter(Boolean);
  return (
    paths.length > 15 ||
    paths.some((p) =>
      excludes.some((g) => p === g || p.startsWith(g.replace(/\/$/, '') + '/') || matchesGlob(p, g)),
    )
  );
}
export function conventions(cwd: string, token: string, append?: unknown) {
  if (append !== undefined) {
    const { name, text } = z
      .object({
        name: z.enum(['AGENTS.md', 'CLAUDE.md']),
        text: z
          .string()
          .trim()
          .min(1)
          .max(400)
          .regex(/^[^\r\n<>]+$/),
      })
      .strict()
      .parse(append);
    if (!interactionSafe(text, [token])) throw Error('约定含敏感信息');
    const path = join(cwd, name);
    if (existsSync(path)) file(cwd, name, token);
    const fd = openSync(
      path,
      constants.O_NOFOLLOW |
        constants.O_APPEND |
        constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_NONBLOCK,
      0o600,
    );
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || realpathSync(path) !== path) throw Error('约定路径异常');
      writeFileSync(fd, '\n- ' + text + '\n');
    } finally {
      closeSync(fd);
    }
  }
  return ['AGENTS.md', 'CLAUDE.md']
    .filter((name) => existsSync(join(cwd, name)))
    .map((name) => ({ name, text: file(cwd, name, token).toString() }));
}
export class Memory {
  constructor(
    private db: DatabaseSync,
    private token: string,
  ) {}
  get(id: string): TaskAnchor {
    const a = this.db.prepare("SELECT content FROM task_anchors WHERE graphId=? AND kind='goal'").get(id);
    return a
      ? anchor.parse(JSON.parse(String(a.content)))
      : { goal: '', lockedDecisions: '', outOfScope: '', exitCriteria: '' };
  }
  set(id: string, value: unknown) {
    const a = value === null ? null : anchor.parse(value);
    if (!interactionSafe(a, [this.token])) throw Error('锚点含敏感内容');
    transaction(this.db, () => {
      this.db.prepare("DELETE FROM task_anchors WHERE graphId=? AND kind='goal'").run(id);
      if (a)
        this.db.prepare("INSERT INTO task_anchors VALUES(?,?,'goal',?,1)").run(id, id, JSON.stringify(a));
      this.db.prepare("UPDATE role_threads SET status='dirty',reanchor=1 WHERE graphId=?").run(id);
    });
    return this.get(id);
  }
  restore(
    trees: WorktreeManager,
    graph: string,
    id: string,
    current: string,
    target: string,
    rerun: () => void,
  ) {
    const t = trees.get(id);
    if (t.graphId !== graph || current !== trees.fingerprint(id)) throw Error('存在外部改动，已停止回退');
    const bytes = patch(t.path, current, target);
    apply(t.path, bytes, true);
    apply(t.path, bytes);
    try {
      if (trees.fingerprint(id) !== target) throw Error('基线不匹配');
      transaction(this.db, () => {
        this.db.prepare("UPDATE role_threads SET status='dirty',reanchor=1 WHERE graphId=?").run(graph);
        rerun();
      });
    } catch (e) {
      if (trees.fingerprint(id) === target) apply(t.path, patch(t.path, target, current));
      throw e;
    }
  }
}
export * from './decisions';
export * from './presets';
