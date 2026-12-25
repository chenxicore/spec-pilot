import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
export function peer(base: string) {
  const path = join(base, 'trusted.mjs');
  writeFileSync(
    path,
    '#!' + process.execPath + '\n' + readFileSync(new URL('./acp-peer.mjs', import.meta.url), 'utf8'),
    { mode: 0o700 },
  );
  return path;
}
