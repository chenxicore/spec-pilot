import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export function secureDirectory(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  try { chmodSync(path, 0o700); } catch { /* Windows and restricted filesystems */ }
  return path;
}

export function secureFile(path: string) {
  try { chmodSync(path, 0o600); } catch { /* Windows and restricted filesystems */ }
  return path;
}

export function secureFileParent(path: string) {
  secureDirectory(dirname(path));
  return path;
}
