import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
/** Recreated, never shared writable state. A bounded UUID keeps the logical
 * path stable for a private provider archive without granting host paths. */
export function invocationScratch(prefix, key) {
  if (key === undefined) return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(key)) throw new Error('Invalid private scratch identity');
  const path = join(realpathSync(tmpdir()), 'specpilot-agy-context-' + key);
  mkdirSync(path, { mode: 0o700 }); // EEXIST, including a symlink, fails closed.
  return realpathSync(path);
}
