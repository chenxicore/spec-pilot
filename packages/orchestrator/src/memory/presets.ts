import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { profile } from '@specpilot/core-runtime';
import { provider, model, agent } from '../agents';
import { localAgent } from '../local-agents';
import { skillKey } from '../skills';
import { transaction } from '../db';
import { checkMemory } from './decisions';

const schema = z
  .object({
    name: z.string().trim().min(1).max(60),
    orchestrationMode: z.enum(['direct', 'coordinated']),
    provider: z.union([z.literal('auto'), provider]),
    model: model.optional(),
    effort: z.enum(['low', 'medium', 'high']).optional(),
    isolation: z.enum(['auto', 'direct', 'worktree']),
    skills: z.array(skillKey).max(8),
    hint: z.string().trim().max(300).optional(),
  })
  .strict()
  .refine((p) => !p.provider.startsWith('local-') || p.orchestrationMode === 'direct');
export function listPresets(db: DatabaseSync, space: string, token: string) {
  return db
    .prepare('SELECT * FROM workflow_presets WHERE workspaceId=? ORDER BY updatedAt DESC,rowid DESC')
    .all(space)
    .map((r) => {
      const config = schema.parse({ ...JSON.parse(String(r.configJson)), name: r.name });
      checkMemory(db, token, config);
      return { id: String(r.id), ...config };
    });
}
export function savePreset(db: DatabaseSync, space: string, token: string, body: unknown, id?: string) {
  const parsed = schema.parse(body);
  checkMemory(db, token, parsed);
  const { name, ...config } = parsed;
  if (config.provider !== 'auto') {
    const local = localAgent(db, config.provider);
    if (
      !agent(db, config.provider).enabled ||
      (config.model &&
        (!profile(config.provider, local).matrix.modelSelection ||
          (local && !local.models.includes(config.model))))
    )
      throw Error('预设模型不可用');
  }
  return transaction(db, () => {
    const now = Date.now(),
      data = JSON.stringify(config);
    if (id) {
      if (
        !db
          .prepare('UPDATE workflow_presets SET name=?,configJson=?,updatedAt=? WHERE workspaceId=? AND id=?')
          .run(name, data, now, space, id).changes
      )
        throw Error('预设不存在');
      return id;
    }
    if (Number(db.prepare('SELECT count(*) n FROM workflow_presets WHERE workspaceId=?').get(space)?.n) >= 20)
      throw Error('协作预设已达 20 条');
    const key = randomUUID();
    db.prepare('INSERT INTO workflow_presets VALUES(?,?,?,?,?,?)').run(key, space, name, data, now, now);
    return key;
  });
}
