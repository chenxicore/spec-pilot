import { createHmac, randomUUID } from 'node:crypto';
import {
  closeSync,
  lstatSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

export type Pointer = { pid: number; port: number; token: string };
export const pointerName = 'desktop-runtime.json';
export const hostPointerName = 'host-runtime.json';
// A separate, domain-scoped capability. Never publish the Electron control bearer.
export const cliKey = (token: string) =>
  createHmac('sha256', token).update('specpilot-desktop/cli/v1').digest('hex');
export function publish(root: string, config: Pointer, name = pointerName) {
  const file = join(root, name),
    tmp = file + '.' + randomUUID();
  const data = { port: config.port, pid: config.pid, token: cliKey(config.token) };
  writeFileSync(tmp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
  renameSync(tmp, file);
  return () => {
    try {
      const current = readPointer(root, name);
      if (current?.token === data.token) unlinkSync(file);
    } catch {
      /* An invalid or replaced pointer is not ours to remove. */
    }
  };
}
export function readPointer(root: string, name = pointerName): Pointer | undefined {
  let fd;
  try {
    const path = join(root, name);
    if (process.platform === 'win32' && !lstatSync(path).isFile()) throw Error('Invalid pointer');
    fd = openSync(path, constants.O_NOFOLLOW | constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw Error('运行时指针无效');
  }
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.size > 512 ||
      (process.platform !== 'win32' && ((stat.mode & 0o777) !== 0o600 || stat.uid !== process.getuid?.()))
    )
      throw Error('运行时指针权限异常');
    const data = JSON.parse(readFileSync(fd, 'utf8'));
    if (
      !Number.isSafeInteger(data.pid) ||
      data.pid <= 1 ||
      !Number.isSafeInteger(data.port) ||
      data.port < 1024 ||
      data.port === 4317 ||
      data.port > 65535 ||
      typeof data.token !== 'string' ||
      !/^[a-f0-9]{64}$/.test(data.token)
    )
      throw Error('运行时指针异常');
    return { port: data.port, pid: data.pid, token: data.token };
  } finally {
    closeSync(fd);
  }
}

export function livePointer(root: string, name = pointerName) {
  const pointer = readPointer(root, name);
  if (!pointer) return;
  try {
    process.kill(pointer.pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return;
    throw error;
  }
  return pointer;
}
