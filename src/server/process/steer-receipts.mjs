import { readFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
/** Private control receipt; transport ACK is intentionally not a read receipt. */
export function readSteerReceipt(directory, id) {
  if (!/^[a-f0-9-]{36}$/i.test(id)) return false;
  try {
    const path = join(directory, 'steer-' + id + '.read.json');
    const info = lstatSync(path);
    return info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && info.size < 256 && JSON.parse(readFileSync(path, 'utf8')) === true;
  } catch { return false; }
}
