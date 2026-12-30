import { realpathSync } from 'node:fs';
import { delimiter, isAbsolute } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { findExecutable, localContextPathPolicy } from '@specpilot/core-runtime';

// A project checkout must not supply an unsandboxed version probe, package manager or interpreter.
export function catalogTools(db: DatabaseSync) {
  const roots = db
    .prepare('SELECT path FROM workspaces UNION SELECT path FROM worktrees')
    .all()
    .map((r) => String(r.path));
  const trusted = (file: string) => !roots.some((root) => localContextPathPolicy.inside(root, file));
  const path = (process.env.PATH ?? '')
    .split(delimiter)
    .filter(isAbsolute)
    .flatMap((dir) => {
      try {
        const real = realpathSync(dir);
        return trusted(real) && !/(?:^|[\\/])node_modules[\\/]\.bin$/i.test(real) ? [real] : [];
      } catch {
        return [];
      }
    })
    .join(delimiter);
  return {
    trusted,
    path,
    resolve(command: string) {
      const file = findExecutable(command, path);
      return file && trusted(file) ? file : undefined;
    },
  };
}
