import { createHash, timingSafeEqual } from 'node:crypto';
import { createWriteStream, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const REPO_URL = 'https://github.com/chenxicore/spec-pilot';
const ALLOWED_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
]);
const VERSION_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const MAX_SHA_BYTES = 4096;
const MAX_ASSET_BYTES = 512 * 1024 * 1024;
const MAX_REDIRECTS = 5;

export type AppUpdateInfo = {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  releaseUrl: string;
  assetName?: string;
  sha256Name?: string;
  canDownload: boolean;
  checkedAt: number;
};

export type AppUpdateInstallResult = {
  ok: true;
  version: string;
  path?: string;
  sha256?: string;
  action: 'installer' | 'dmg' | 'release';
};

type ParsedVersion = { major: number; minor: number; patch: number; pre: string[] };

export function normalizeVersion(raw: string): string {
  const m = VERSION_RE.exec(raw.trim());
  if (!m) throw Error('版本号格式无效');
  return `${Number(m[1])}.${Number(m[2])}.${Number(m[3])}${m[4] ? '-' + m[4] : ''}`;
}

export function parseVersion(raw: string): ParsedVersion {
  const m = VERSION_RE.exec(raw.trim());
  if (!m) throw Error('版本号格式无效');
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] ? m[4].split('.') : [],
  };
}

export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (const k of ['major', 'minor', 'patch'] as const) {
    if (left[k] !== right[k]) return left[k] > right[k] ? 1 : -1;
  }
  if (!left.pre.length && !right.pre.length) return 0;
  if (!left.pre.length) return 1;
  if (!right.pre.length) return -1;
  const len = Math.max(left.pre.length, right.pre.length);
  for (let i = 0; i < len; i++) {
    const x = left.pre[i];
    const y = right.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) return Number(x) > Number(y) ? 1 : -1;
    if (xNum) return -1;
    if (yNum) return 1;
    return x > y ? 1 : -1;
  }
  return 0;
}

export function platformAsset(
  version: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | undefined {
  const v = normalizeVersion(version);
  if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64'))
    return `SpecPilot-${v}-macOS-${arch}.dmg`;
  if (platform === 'win32' && arch === 'x64') return `SpecPilot-Setup-${v}-Windows-x64.exe`;
  return undefined;
}

export function releasePageUrl(version?: string, repoUrl = REPO_URL): string {
  const base = repoUrl.replace(/\/+$/, '');
  if (!version) return `${base}/releases/latest`;
  return `${base}/releases/tag/v${normalizeVersion(version)}`;
}

export function parseReleaseLocation(location: string, repoUrl = REPO_URL): string {
  const base = repoUrl.replace(/\/+$/, '');
  const resolved = new URL(location, `${base}/releases/latest`).href;
  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`^${escaped}/releases/tag/v(\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?)$`).exec(
    resolved,
  );
  if (!match) throw Error('GitHub 返回的发布地址或版本号格式异常');
  return normalizeVersion(match[1]);
}

export function parseSha256(text: string, expectedFile?: string): string {
  const line = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find(Boolean);
  if (!line) throw Error('SHA-256 校验文件内容为空');
  const match = /^([a-fA-F0-9]{64})(?:\s+\*?(.+))?$/.exec(line);
  if (!match) throw Error('SHA-256 校验文件格式异常');
  if (expectedFile && match[2] && basename(match[2].trim()) !== expectedFile)
    throw Error('SHA-256 校验文件与目标安装包不匹配');
  return match[1].toLowerCase();
}

function assertAllowedUrl(raw: string, repoUrl: string): URL {
  const url = new URL(raw);
  if (url.username || url.password) throw Error('拒绝含凭据的更新地址');
  const repoOrigin = new URL(repoUrl).origin;
  if (url.origin === repoOrigin && (url.protocol === 'https:' || url.hostname === '127.0.0.1')) return url;
  if (url.protocol !== 'https:' || !ALLOWED_HOSTS.has(url.hostname))
    throw Error('更新下载地址不在官方白名单内');
  return url;
}

function describeNetworkError(error: unknown): Error {
  if (error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)) return error;
  const msg = error instanceof Error ? error.message : String(error);
  if (/abort|timeout/i.test(msg)) return Error('连接 GitHub 超时，请稍后重试');
  return Error('无法连接 GitHub，请检查网络或代理设置后重试');
}

async function fetchFollowPinned(
  initialUrl: string,
  repoUrl: string,
  timeoutMs: number,
): Promise<Response> {
  let current = assertAllowedUrl(initialUrl, repoUrl).href;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let response: Response;
    try {
      response = await fetch(current, {
        redirect: 'manual',
        headers: { 'User-Agent': 'SpecPilot-Updater' },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw describeNetworkError(error);
    }
    if (response.status >= 300 && response.status < 400) {
      const loc = response.headers.get('location');
      await response.body?.cancel();
      if (!loc) throw Error('更新重定向缺少目标地址');
      current = assertAllowedUrl(new URL(loc, current).href, repoUrl).href;
      continue;
    }
    return response;
  }
  throw Error('更新下载重定向次数过多');
}

export async function checkLatestRelease(opts: {
  currentVersion: string;
  platform?: NodeJS.Platform;
  arch?: string;
  repoUrl?: string;
  timeoutMs?: number;
}): Promise<AppUpdateInfo> {
  const repoUrl = (opts.repoUrl ?? REPO_URL).replace(/\/+$/, '');
  const currentVersion = normalizeVersion(opts.currentVersion);
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const timeoutMs = opts.timeoutMs ?? 12_000;
  const latestUrl = assertAllowedUrl(`${repoUrl}/releases/latest`, repoUrl).href;
  let response: Response;
  try {
    response = await fetch(latestUrl, {
      redirect: 'manual',
      headers: { 'User-Agent': 'SpecPilot-Updater' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw describeNetworkError(error);
  }
  await response.body?.cancel();
  if (response.status === 404) {
    return {
      currentVersion,
      latestVersion: currentVersion,
      updateAvailable: false,
      releaseUrl: `${repoUrl}/releases`,
      canDownload: false,
      checkedAt: Date.now(),
    };
  }
  if (response.status === 403 || response.status === 429)
    throw Error(`GitHub 限制了此次请求（HTTP ${response.status}），请稍后重试`);
  if (response.status < 300 || response.status >= 400)
    throw Error(`GitHub 返回异常状态（HTTP ${response.status}）`);
  const location = response.headers.get('location');
  if (!location) throw Error('GitHub 未返回可识别的正式发布版本');
  const latestVersion = parseReleaseLocation(location, repoUrl);
  const updateAvailable = compareVersions(latestVersion, currentVersion) > 0;
  const assetName = platformAsset(latestVersion, platform, arch);
  return {
    currentVersion,
    latestVersion,
    updateAvailable,
    releaseUrl: releasePageUrl(latestVersion, repoUrl),
    assetName,
    sha256Name: assetName ? `${assetName}.sha256` : undefined,
    canDownload: Boolean(assetName),
    checkedAt: Date.now(),
  };
}

export async function downloadVerifiedUpdate(opts: {
  version: string;
  platform?: NodeJS.Platform;
  arch?: string;
  repoUrl?: string;
  destRoot?: string;
  timeoutMs?: number;
}): Promise<{ file: string; assetName: string; sha256: string; version: string }> {
  const repoUrl = (opts.repoUrl ?? REPO_URL).replace(/\/+$/, '');
  const version = normalizeVersion(opts.version);
  const assetName = platformAsset(version, opts.platform ?? process.platform, opts.arch ?? process.arch);
  if (!assetName) throw Error('当前平台暂不支持应用内下载，请前往发布页手动下载');
  const shaName = `${assetName}.sha256`;
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const baseDownload = `${repoUrl}/releases/download/v${version}`;

  const shaRes = await fetchFollowPinned(`${baseDownload}/${shaName}`, repoUrl, Math.min(timeoutMs, 20_000));
  if (!shaRes.ok) {
    await shaRes.body?.cancel();
    throw Error(`无法下载校验文件（HTTP ${shaRes.status}）`);
  }
  const shaBuf = Buffer.from(await shaRes.arrayBuffer());
  if (shaBuf.length > MAX_SHA_BYTES) throw Error('SHA-256 校验文件超出大小限制');
  const expected = parseSha256(shaBuf.toString('utf8'), assetName);

  const assetRes = await fetchFollowPinned(`${baseDownload}/${assetName}`, repoUrl, timeoutMs);
  if (!assetRes.ok || !assetRes.body) {
    await assetRes.body?.cancel();
    throw Error(`无法下载安装包（HTTP ${assetRes.status}）`);
  }

  const root = opts.destRoot ?? tmpdir();
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(root, 'specpilot-update-'));
  const file = join(dir, assetName);
  const hash = createHash('sha256');
  let total = 0;

  try {
    const out = createWriteStream(file, { flags: 'wx', mode: 0o600 });
    const webStream = assetRes.body as unknown as Parameters<typeof Readable.fromWeb>[0];
    const source = Readable.fromWeb(webStream);
    source.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_ASSET_BYTES) {
        source.destroy(Error('安装包超过安全大小限制'));
        return;
      }
      hash.update(chunk);
    });
    await pipeline(source, out);
    const actual = hash.digest('hex');
    if (
      actual.length !== expected.length ||
      !timingSafeEqual(Buffer.from(actual, 'utf8'), Buffer.from(expected, 'utf8'))
    ) {
      throw Error('安装包校验失败（SHA-256 不匹配），已删除下载文件');
    }
    return { file, assetName, sha256: actual, version };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw describeNetworkError(error);
  }
}
