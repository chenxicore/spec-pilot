import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { profiles } from '@specpilot/core-runtime';
import { model, chatEnabled } from '../agents';
import { transaction } from '../db';
import { checkMemory } from './decisions';

const role = z
  .object({
    provider: z.enum(['pi', 'codex', 'antigravity', 'claude', 'opencode']),
    model: model.optional(),
    effort: z.enum(['low', 'medium', 'high', 'xhigh']).optional(),
  })
  .strict();
export const memberId = z.string().regex(/^[a-z][a-z0-9-]{1,31}$/);
const member = role.extend({
  id: memberId,
  name: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[^\r\n]+$/),
  kind: z.enum(['member', 'review', 'write', 'research']).default('member'),
  focus: z.string().max(240),
});
const base = z
  .object({
    slug: memberId.refine((s) => !['team', 'review', 'clear', 'race'].includes(s)),
    name: z.string().trim().min(1).max(60),
    summary: z.string().max(160).default(''),
    lead: role.nullable(),
    reviewPolicy: z.enum(['on_demand', 'always']).default('on_demand'),
    confirmPlan: z.boolean().default(false),
    style: z.enum(['pragmatic', 'balanced', 'custom']).default('pragmatic'),
    rules: z.string().max(2000),
    maxRework: z.number().int().min(0).max(3),
  })
  .strict();
const schema = base.extend({
  members: z
    .array(member)
    .max(6)
    .refine((rows) => new Set(rows.map((m) => m.id)).size === rows.length),
});
// Read old rows and in-flight graph snapshots without rewriting either on startup.
const legacy = base.extend({ coder: role, reviewer: role }).transform(({ coder, reviewer, ...rest }) => ({
  ...rest,
  members: [
    { ...coder, id: 'coder', name: 'Coder', kind: 'write' as const, focus: '' },
    { ...reviewer, id: 'reviewer', name: 'Reviewer', kind: 'review' as const, focus: '' },
  ],
}));
const input = z.union([schema, legacy])
  .refine((p) => p.reviewPolicy !== 'always' || p.members.some((m) => m.kind === 'review'),
    '强制独审需要至少一位独审成员')
  .refine(({ lead, members }) =>
    [...(lead ? [lead] : []), ...members].every((r) => r.effort !== 'xhigh' || r.provider === 'pi'),
  );
export function restoreBook({ id, ...config }: Playbook): Playbook {
  return { id, ...input.parse(config) };
}
export type Playbook = z.infer<typeof schema> & { id: string };
const binding = z.object({ playbookId: z.string().uuid().nullable() }).strict();

function validate(db: DatabaseSync, token: string, value: unknown, enabled = true) {
  const p = input.parse(value);
  checkMemory(db, token, p);
  if (enabled)
    for (const item of [...(p.lead ? [p.lead] : []), ...p.members]) {
      const caps = profiles[item.provider].matrix;
      if (
        (!('kind' in item) && !chatEnabled(db, item.provider)) ||
        !caps.readOnly ||
        ('kind' in item && item.kind === 'write' && !caps.workspaceWrite) ||
        (item.model && !caps.modelSelection)
      )
        throw Error('Playbook agent unavailable');
    }
  return p;
}
function parse(db: DatabaseSync, token: string, row: Record<string, unknown>, enabled: boolean): Playbook {
  const { id, name, summary, slug, configJson } = row;
  return {
    id: z.string().uuid().parse(id),
    ...validate(db, token, { ...JSON.parse(String(configJson)), name, summary, slug }, enabled),
  };
}
export function listPlaybooks(db: DatabaseSync, token: string) {
  const links = db.prepare('SELECT workspaceId,playbookId FROM workspace_playbooks').all();
  return db
    .prepare('SELECT * FROM team_playbooks ORDER BY rowid')
    .all()
    .map((row) => ({
      ...parse(db, token, row, false),
      workspaceIds: links.filter((l) => l.playbookId === row.id).map((l) => String(l.workspaceId)),
    }));
}
export function resolvePlaybook(db: DatabaseSync, token: string, space: string, choice?: string | null) {
  const id =
    choice === undefined
      ? db.prepare('SELECT playbookId FROM workspace_playbooks WHERE workspaceId=?').get(space)?.playbookId
      : choice;
  if (!id) return;
  const row = db.prepare('SELECT * FROM team_playbooks WHERE id=?').get(id);
  if (!row) throw Error('Playbook not found');
  return parse(db, token, row, true);
}
export function savePlaybook(db: DatabaseSync, token: string, value: unknown, id?: string) {
  const { name, summary, slug, ...config } = validate(db, token, value);
  // Reserve the new command on writes only. Existing teams and graph snapshots remain readable.
  if (slug === 'discuss') throw Error('Reserved command');
  return transaction(db, () => {
    const now = Date.now(),
      key = id ?? randomUUID(),
      json = JSON.stringify(config);
    if (db.prepare('SELECT 1 FROM team_playbooks WHERE slug=? AND id<>?').get(slug, key))
      throw Error('Command already exists');
    if (db.prepare('SELECT 1 FROM team_playbooks WHERE name=? AND id<>?').get(name, key))
      throw Error('Team name already exists');
    if (id) {
      if (
        !db
          .prepare('UPDATE team_playbooks SET name=?,summary=?,slug=?,configJson=?,updatedAt=? WHERE id=?')
          .run(name, summary, slug, json, now, id).changes
      )
        throw Error('Playbook not found');
    } else {
      if (Number(db.prepare('SELECT count(*) n FROM team_playbooks').get()?.n) >= 20)
        throw Error('Playbook limit: 20');
      db.prepare('INSERT INTO team_playbooks VALUES(?,?,?,?,?,?,?)').run(
        key,
        slug,
        name,
        summary,
        json,
        now,
        now,
      );
    }
    return key;
  });
}
export function bindPlaybook(db: DatabaseSync, token: string, space: string, value: unknown) {
  const { playbookId } = binding.parse(value);
  transaction(db, () => {
    if (playbookId === null) db.prepare('DELETE FROM workspace_playbooks WHERE workspaceId=?').run(space);
    else {
      resolvePlaybook(db, token, space, playbookId);
      db.prepare(
        'INSERT INTO workspace_playbooks VALUES(?,?,?) ON CONFLICT(workspaceId) DO UPDATE SET playbookId=excluded.playbookId,updatedAt=excluded.updatedAt',
      ).run(space, playbookId, Date.now());
    }
  });
}
