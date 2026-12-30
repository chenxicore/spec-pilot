import { randomUUID } from 'node:crypto';
import { lstatSync, realpathSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import type { PublicHost } from './index';

type Storage = Pick<Electron.SafeStorage, 'isEncryptionAvailable' | 'encryptString' | 'decryptString'> &
  Partial<Pick<Electron.SafeStorage, 'getSelectedStorageBackend'>>;
const role = z.enum(['operator', 'admin']);
const token = z.string().regex(/^[0-9a-f]{64}$/);
const name = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\x00-\x1f]+$/)
  .refine((s) => !/[a-f0-9]{64}/i.test(s));
const record = z
  .object({
    id: z.string().uuid(),
    name,
    baseUrl: z.string(),
    scope: role,
    createdAt: z.number(),
    lastConnectedAt: z.number().optional(),
    storage: z.enum(['safeStorage', 'file-0600']),
    credential: z.string(),
  })
  .strict();
type Entry = z.infer<typeof record>;

export function hostOrigin(input: string) {
  const invalid = Error('请输入 HTTPS 主机地址，或带端口的本机回环地址');
  if (typeof input !== 'string' || !/^https?:\/\/[^\s\\/@?#%]+\/?$/i.test(input)) throw invalid;
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw invalid;
  }
  if (
    url.port === '4317' ||
    url.port === '0' ||
    /(?:^|\.)preview\.localhost\.*$/i.test(url.hostname) ||
    (url.protocol === 'http:' && !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\/?$/i.test(input))
  )
    throw invalid;
  return url.origin;
}

// Local consent is separate from renderer-editable preferences and remote host credentials.
export async function confirmWindowsHost(root: string, ask: () => Promise<boolean>) {
  const file = join(root, 'windows-host-ack');
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error('无效的本机告知记录');
  if (stat?.size === 2 && readFileSync(file, 'utf8') === 'v1') return true;
  if (!(await ask())) return false;
  const tmp = file + '.' + randomUUID();
  writeFileSync(tmp, 'v1', { flag: 'wx', mode: 0o600, flush: true });
  renameSync(tmp, file);
  return true;
}

export function hostStore(root: string, storage?: Storage) {
  const file = join(root, 'hosts.json');
  function check() {
    const dir = lstatSync(root);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (
      !dir.isDirectory() ||
      realpathSync(root) !== resolve(root) ||
      (stat && (!stat.isFile() || stat.nlink !== 1)) ||
      (process.platform !== 'win32' &&
        (dir.uid !== process.getuid!() ||
          dir.mode & 0o022 ||
          (stat && (stat.uid !== dir.uid || (stat.mode & 0o777) !== 0o600))))
    )
      throw Error('主机配置路径或权限不安全');
    return !!stat;
  }
  function read() {
    if (!check()) return [];
    try {
      const rows = record.array().parse(JSON.parse(readFileSync(file, 'utf8')));
      for (const row of rows) hostOrigin(row.baseUrl);
      return rows;
    } catch {
      throw Error('主机配置损坏');
    }
  }
  function write(rows: Entry[]) {
    check();
    const tmp = file + '.' + randomUUID();
    try {
      writeFileSync(tmp, JSON.stringify(rows), { flag: 'wx', mode: 0o600, flush: true });
      renameSync(tmp, file);
    } catch {
      if (lstatSync(tmp, { throwIfNoEntry: false })?.isFile()) unlinkSync(tmp);
      throw Error('保存主机失败');
    }
  }
  function listHosts(): PublicHost[] {
    return read().map(({ id, name, baseUrl, scope, createdAt, lastConnectedAt }) => ({
      id,
      name,
      baseUrl,
      scope,
      createdAt,
      lastConnectedAt,
    }));
  }
  function removeHost(id: string) {
    write(read().filter((h) => h.id !== id));
  }
  function target(id: string) {
    const row = read().find((h) => h.id === id);
    if (!row) throw Error('未找到主机');
    try {
      const raw =
        row.storage === 'safeStorage'
          ? storage?.decryptString(Buffer.from(row.credential, 'base64'))
          : row.credential;
      return {
        kind: 'remote' as const,
        id,
        name: row.name,
        origin: hostOrigin(row.baseUrl),
        authHeader: 'Bearer ' + token.parse(raw),
      };
    } catch {
      throw Error('请解锁系统密钥环或重新配对');
    }
  }
  async function pairRemoteHost(input: unknown): Promise<PublicHost> {
    const parsed = z
      .object({ name, baseUrl: z.string(), code: z.string().trim().min(6).max(64) })
      .strict()
      .safeParse(input);
    if (!parsed.success) throw Error('请检查主机名称、地址与配对码');
    const { name: deviceName, code } = parsed.data;
    const origin = hostOrigin(parsed.data.baseUrl);
    const baseUrl = origin.startsWith('http:') && !new URL(origin).port ? origin + ':80' : origin;
    read();
    try {
      const response = await fetch(baseUrl + '/api/pair/exchange', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceName, code, transport: 'bearer' }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw Error();
      }
      const auth = z.object({ token, scope: role }).parse(await response.json());
      const secure =
        storage?.isEncryptionAvailable() &&
        !(process.platform === 'linux' && storage.getSelectedStorageBackend?.() === 'basic_text');
      if (!secure && process.platform === 'win32') throw Error('DPAPI unavailable');
      const host = { id: randomUUID(), name: deviceName, baseUrl, scope: auth.scope };
      write([
        ...read(),
        {
          ...host,
          createdAt: Date.now(),
          storage: secure ? 'safeStorage' : 'file-0600',
          credential: secure ? storage!.encryptString(auth.token).toString('base64') : auth.token,
        },
      ]);
      return host;
    } catch {
      throw Error('配对或保存失败，请检查地址、密钥环与一次性配对码');
    }
  }
  async function testRemoteHost(id: string) {
    const t = target(id);
    try {
      const response = await fetch(t.origin + '/api/auth/me', {
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
        headers: { Authorization: t.authHeader },
      });
      if (!response.ok) {
        await response.body?.cancel();
        return { ok: false, error: response.status === 401 ? '设备已吊销，请重新配对' : '主机拒绝连接' };
      }
      const { scope } = z.object({ mode: z.literal('remote'), scope: role }).parse(await response.json());
      const rows = read();
      const row = rows.find((h) => h.id === id);
      if (!row) throw Error();
      row.scope = scope;
      row.lastConnectedAt = Date.now();
      write(rows);
      return { ok: true, scope };
    } catch {
      return { ok: false, error: '主机连接失败' };
    }
  }
  return { listHosts, pairRemoteHost, testRemoteHost, removeHost, target };
}
