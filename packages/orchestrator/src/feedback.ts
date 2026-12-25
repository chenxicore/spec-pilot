import { z } from 'zod';
import { interactionSafe } from '@specpilot/core-runtime';
import { allowed } from './files';
const annotation = z
  .object({
    file: z.string().max(512).refine(allowed),
    line: z.number().int().positive().max(10000000),
    snippet: z.string().min(1).max(300).regex(/^[+-]/),
    comment: z.string().trim().min(1).max(500),
  })
  .strict();
export function feedback(value: unknown, token: string) {
  const rows = z.array(annotation).min(1).max(20).parse(value);
  if (!interactionSafe(rows, [token], 8000)) throw Error('批注含敏感信息或超长');
  return JSON.stringify(rows);
}
