import { isIP } from 'node:net';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { transaction } from './db';

export type RemoteScope = 'operator' | 'admin';
export type RemoteAuth = {
  kind: 'master' | 'cli' | 'bearer' | 'cookie';
  scope: RemoteScope;
  deviceId?: string;
  tokenHash?: string;
};

export type PairedDeviceRow = {
  id: string;
  name: string;
  scope: RemoteScope;
  createdAt: number;
  lastSeenAt: number | null;
  revokedAt: number | null;
};

export const SESSION_COOKIE_NAME = 'sp_session';
export const PAIR_MAX_FAILURES = 5;
const PAIR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const QUERY_SECRET_KEYS = new Set(['token', 'auth', 'authorization', 'access_token', 'session', 'api_key']);
const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX_ATTEMPTS = 20;

export function hashSecret(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

export function normalizePairingCode(raw: string) {
  return raw.trim().toUpperCase().replace(/[\s-]+/g, '');
}

function generatePairingCode() {
  const bytes = randomBytes(12);
  let raw = '';
  for (let i = 0; i < 12; i++) raw += PAIR_ALPHABET[bytes[i] % PAIR_ALPHABET.length];
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

function singleHeader(req: Request, name: string): string | undefined | false {
  let count = 0;
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    if (req.rawHeaders[i].toLowerCase() === name) count += 1;
  }
  const value = req.headers[name];
  if (count > 1 || Array.isArray(value)) return false;
  return value;
}

function normalizeIp(address: string | undefined) {
  if (!address) return '';
  return address.startsWith('::ffff:') ? address.slice(7) : address;
}

function parseAuthorityHost(raw: string | undefined): { host: string; hostname: string } | undefined {
  if (!raw || /[\s/@?#,\\%\x00-\x1f]/.test(raw)) return undefined;
  try {
    const url = new URL(`http://${raw}`);
    if (url.host !== raw.toLowerCase()) return undefined;
    return { host: url.host, hostname: url.hostname };
  } catch {
    return undefined;
  }
}

function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (key && !(key in result)) result[key] = val;
  }
  return result;
}

function safeEqualText(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function createPairingCode(
  db: DatabaseSync,
  options: { scope?: RemoteScope; ttlSec?: number; now?: number } = {},
) {
  const scope = z.enum(['operator', 'admin']).parse(options.scope ?? 'operator');
  const ttlSec = z.number().int().min(30).max(3600).parse(options.ttlSec ?? 300);
  const now = options.now ?? Date.now();
  const id = randomUUID();
  const code = generatePairingCode();
  const codeHash = hashSecret(normalizePairingCode(code));
  const expiresAt = now + ttlSec * 1000;
  db.prepare(
    'INSERT INTO pairing_codes(id,codeHash,scope,expiresAt,usedAt,failures,createdAt) VALUES(?,?,?,?,NULL,0,?)',
  ).run(id, codeHash, scope, expiresAt, now);
  return { id, code, scope, expiresAt };
}

const exchangeSchema = z
  .object({
    code: z.string().trim().min(6).max(64),
    deviceName: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[^\x00-\x1f]+$/),
    transport: z.enum(['cookie', 'bearer']),
  })
  .strict();

export type ExchangeResult =
  | { ok: true; deviceId: string; scope: RemoteScope; rawToken: string; csrfToken: string }
  | { ok: false; status: number; code: string; error: string };

export function exchangePairingCode(
  db: DatabaseSync,
  input: unknown,
  csrfFor: (deviceId: string, tokenHash: string) => string,
  now = Date.now(),
): ExchangeResult {
  const parsed = exchangeSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, status: 400, code: 'PAIR_INVALID_INPUT', error: '配对参数格式不正确' };
  }
  const { code, deviceName, transport } = parsed.data;
  const codeHash = hashSecret(normalizePairingCode(code));
  if (normalizePairingCode(deviceName).includes(normalizePairingCode(code)) || /[a-f0-9]{64}/i.test(deviceName))
    return { ok: false, status: 400, code: 'PAIR_INVALID_INPUT', error: '设备名称无效' };
  return transaction(db, () => {
    const row = db
      .prepare(
        'SELECT id,scope FROM pairing_codes WHERE codeHash=? AND usedAt IS NULL AND expiresAt>? AND failures<?',
      )
      .get(codeHash, now, PAIR_MAX_FAILURES) as { id: string; scope: RemoteScope } | undefined;
    if (!row) {
      // Replaying a consumed code must not exhaust other outstanding codes.
      if (db.prepare('SELECT 1 FROM pairing_codes WHERE codeHash=? AND usedAt IS NOT NULL').get(codeHash))
        return { ok: false, status: 401, code: 'PAIR_CODE_USED', error: '配对码已被使用' };
      db.prepare(
        'UPDATE pairing_codes SET failures=failures+1 WHERE usedAt IS NULL AND expiresAt>? AND failures<?',
      ).run(now, PAIR_MAX_FAILURES);
      return { ok: false, status: 401, code: 'PAIR_CODE_INVALID', error: '配对码无效、已过期或已失效' };
    }
    const updated = db
      .prepare(
        'UPDATE pairing_codes SET usedAt=? WHERE id=? AND usedAt IS NULL AND expiresAt>? AND failures<?',
      )
      .run(now, row.id, now, PAIR_MAX_FAILURES);
    if (updated.changes !== 1) {
      return { ok: false, status: 401, code: 'PAIR_CODE_USED', error: '配对码已被使用' };
    }
    const deviceId = randomUUID();
    const rawToken = randomBytes(32).toString('hex');
    const tokenHash = hashSecret(rawToken);
    db.prepare(
      'INSERT INTO devices(id,name,scope,tokenHash,createdAt,lastSeenAt,revokedAt) VALUES(?,?,?,?,?,?,NULL)',
    ).run(deviceId, deviceName, row.scope, tokenHash, now, now);
    return {
      ok: true,
      deviceId,
      scope: row.scope,
      rawToken,
      csrfToken: transport === 'cookie' ? csrfFor(deviceId, tokenHash) : '',
    };
  });
}

export function listDevices(db: DatabaseSync): PairedDeviceRow[] {
  return db
    .prepare('SELECT id,name,scope,createdAt,lastSeenAt,revokedAt FROM devices ORDER BY createdAt DESC')
    .all() as unknown as PairedDeviceRow[];
}

export function revokeDevice(db: DatabaseSync, id: string, now = Date.now()) {
  const validId = z.string().uuid().safeParse(id);
  if (!validId.success) return false;
  return (
    db.prepare('UPDATE devices SET revokedAt=? WHERE id=? AND revokedAt IS NULL').run(now, validId.data)
      .changes > 0
  );
}

// Strict allowlist for remote operator (mobile/browser default). Everything else is 403.
const OPERATOR_GET_ALLOWLIST = [
  /^\/api\/verify\/browser\/proofs\/[^/]+(?:\/[^/]+\/(?:1440|390)\.png)?$/,
  /^\/api\/projects\/[^/]+\/conversation\/runs\/[^/]+\/inline-preview$/,
  /^\/api\/health$/,
  /^\/api\/auth\/me$/,
  /^\/api\/state$/,
  /^\/api\/events$/,
  /^\/api\/workspaces$/,
  /^\/api\/workspaces\/[^/]+\/(?:git|diff|tree|file|decisions|presets)$/,
  /^\/api\/playbooks$/,
  /^\/api\/providers$/,
  /^\/api\/providers\/[^/]+\/models$/,
  /^\/api\/skills$/,
  /^\/api\/skills\/[^/]+$/,
  /^\/api\/settings\/[^/]+$/,
  /^\/api\/conventions\/[^/]+$/,
  /^\/api\/artifacts$/,
  /^\/api\/artifacts\/[^/]+$/,
  /^\/api\/tasks\/[^/]+\/mailbox$/,
  /^\/api\/search$/,
];

const OPERATOR_POST_ALLOWLIST = [
  /^\/api\/verify\/browser\/run$/,
  /^\/api\/auth\/logout$/,
  /^\/api\/turns$/,
  /^\/api\/tasks\/[^/]+\/(?:cancel|end|decide|cancelCandidate|compareReview|discussSynthesis)$/,
  /^\/api\/graphs\/[^/]+\/reset-thread$/,
];

export function operatorRouteAllowed(method: string, path: string): boolean {
  if (method === 'GET' || method === 'HEAD') return OPERATOR_GET_ALLOWLIST.some((re) => re.test(path));
  if (method === 'POST') return OPERATOR_POST_ALLOWLIST.some((re) => re.test(path));
  return false;
}

export function operatorBodyAllowed(method: string, path: string, body: unknown): boolean {
  if (method === 'POST' && path === '/api/turns' && body && typeof body === 'object') {
    const permission = (body as { permission?: unknown }).permission;
    if ((permission !== undefined && permission !== 'workspace-write' && permission !== 'read-only') || 'worker' in body) return false;
  }
  return true;
}

export type RemoteBoundaryOptions = {
  db: DatabaseSync;
  masterToken: string;
  cliToken: string;
  allowedHosts?: readonly string[];
  trustedProxies?: readonly string[];
  maxAttemptsPerWindow?: number;
};

export function createRemoteBoundary(options: RemoteBoundaryOptions) {
  const csrfSecret = randomBytes(32);
  const csrfForDevice = (deviceId: string, tokenHash: string) =>
    createHmac('sha256', csrfSecret).update(`specpilot-csrf/v1:${deviceId}:${tokenHash}`).digest('hex');

  const allowedHostnames = new Set<string>(LOOPBACK_HOSTS);
  for (const item of options.allowedHosts ?? []) {
    const parsed = parseAuthorityHost(item.trim());
    if (!parsed) throw Error(`无效的 allowedHost: ${item}`);
    allowedHostnames.add(parsed.hostname);
  }
  const trustedProxySet = new Set<string>((options.trustedProxies ?? []).map((ip) => normalizeIp(ip.trim())));
  for (const ip of trustedProxySet) if (!isIP(ip)) throw Error('代理地址必须是 IP');
  const maxAttempts = options.maxAttemptsPerWindow ?? RATE_MAX_ATTEMPTS;

  const masterHeader = 'Bearer ' + options.masterToken;
  const cliHeader = 'Bearer ' + options.cliToken;
  const pairingSecrets = new Set<string>();
  const deviceSecrets = new Map<string, Set<string>>();
  const attempts = new Map<string, number[]>();
  const streams = new Map<Response, { deviceId?: string }>();

  // Only short-lived pairing codes compete for FIFO slots.
  function registerCode(raw: string) {
    const code = normalizePairingCode(raw);
    const formatted = code.slice(0, 4) + '-' + code.slice(4, 8) + '-' + code.slice(8);
    for (const secret of [raw, code, formatted]) {
      pairingSecrets.add(secret);
      if (pairingSecrets.size > 256) pairingSecrets.delete(pairingSecrets.values().next().value!);
    }
  }

  function registerDeviceSecrets(deviceId: string, ...values: string[]) {
    const secrets = deviceSecrets.get(deviceId) ?? new Set<string>();
    for (const value of values) if (value) secrets.add(value);
    deviceSecrets.set(deviceId, secrets);
  }

  function redactions() {
    const values = [options.cliToken, ...pairingSecrets];
    for (const secrets of deviceSecrets.values()) values.push(...secrets);
    return values;
  }

  function trackStream(res: Response, deviceId?: string) {
    streams.set(res, { deviceId });
    return () => {
      streams.delete(res);
    };
  }

  function disconnectDevice(deviceId: string) {
    deviceSecrets.delete(deviceId);
    for (const [res, meta] of [...streams.entries()]) {
      if (meta.deviceId !== deviceId) continue;
      streams.delete(res);
      try {
        res.end();
        res.destroy();
      } catch {}
    }
  }

  function closeAllStreams() {
    for (const res of [...streams.keys()]) {
      streams.delete(res);
      try {
        res.end();
        res.destroy();
      } catch {}
    }
  }

  function resolveRequestContext(req: Request) {
    const remoteIp = normalizeIp(req.socket.remoteAddress);
    const trusted = trustedProxySet.has(remoteIp);

    const rawHost = singleHeader(req, 'host');
    if (rawHost === false || !rawHost) return { error: 'REMOTE_HOST_INVALID', status: 400 } as const;
    const rawForwardedHost = trusted ? singleHeader(req, 'x-forwarded-host') : undefined;
    const rawForwardedProto = trusted ? singleHeader(req, 'x-forwarded-proto') : undefined;
    const rawForwardedFor = trusted ? singleHeader(req, 'x-forwarded-for') : undefined;
    if (rawForwardedHost === false || rawForwardedProto === false || rawForwardedFor === false) {
      return { error: 'REMOTE_HEADERS_INVALID', status: 400 } as const;
    }

    // Never trust proxy headers unless the immediate peer IP is explicitly configured.
    const hostCandidate = trusted && rawForwardedHost ? rawForwardedHost : rawHost;
    const authority = parseAuthorityHost(hostCandidate);
    const direct = parseAuthorityHost(rawHost);
    if (!direct || !allowedHostnames.has(direct.hostname) || !authority || !allowedHostnames.has(authority.hostname)) {
      return { error: 'REMOTE_HOST_REJECTED', status: 403 } as const;
    }

    let proto: 'http' | 'https' = (req.socket as { encrypted?: boolean }).encrypted ? 'https' : 'http';
    if (trusted && rawForwardedProto) {
      const normalized = rawForwardedProto.trim().toLowerCase();
      if (normalized !== 'http' && normalized !== 'https') {
        return { error: 'REMOTE_PROTO_INVALID', status: 400 } as const;
      }
      proto = normalized;
    }

    let clientIp = remoteIp || 'unknown';
    if (trusted && rawForwardedFor) {
      // Walk from the trusted end; a client can prepend arbitrary addresses.
      for (const part of rawForwardedFor.split(',').reverse()) {
        if (!trustedProxySet.has(clientIp)) break;
        clientIp = normalizeIp(part.trim());
        if (!isIP(clientIp)) return { error: 'REMOTE_HEADERS_INVALID', status: 400 } as const;
      }
    }

    const isLoopback = LOOPBACK_HOSTS.has(authority.hostname) &&
      (remoteIp === '127.0.0.1' || remoteIp === '::1') &&
      (clientIp === '127.0.0.1' || clientIp === '::1');
    return {
      host: authority.host,
      hostname: authority.hostname,
      proto,
      origin: new URL(`${proto}://${authority.host}`).origin,
      clientIp,
      isLoopback,
    } as const;
  }

  function checkPairRateLimit(ip: string, now = Date.now()) {
    if (attempts.size >= 4096) {
      for (const [key, times] of attempts)
        if (now - times[times.length - 1] >= RATE_WINDOW_MS) attempts.delete(key);
      if (!attempts.has(ip) && attempts.size >= 4096) return false;
    }
    const list = (attempts.get(ip) ?? []).filter((ts) => now - ts < RATE_WINDOW_MS);
    if (list.length >= maxAttempts) {
      attempts.set(ip, list);
      return false;
    }
    list.push(now);
    attempts.set(ip, list);
    return true;
  }

  function hasForbiddenQuerySecret(rawUrl: string) {
    const queryIndex = rawUrl.indexOf('?');
    if (queryIndex < 0) return false;
    const params = new URLSearchParams(rawUrl.slice(queryIndex + 1));
    for (const key of params.keys()) {
      if (QUERY_SECRET_KEYS.has(key.toLowerCase())) return true;
    }
    return false;
  }

  const middleware: RequestHandler = (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');

    const ctx = resolveRequestContext(req);
    if (ctx.error !== undefined) {
      res.status(ctx.status).json({ code: ctx.error, error: '请求来源或主机名不被允许' });
      return;
    }
    res.locals.remoteContext = ctx;

    const path = req.url.split('?', 1)[0];
    if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
      res.status(400).json({ code: 'REMOTE_PATH_INVALID', error: '路径无效' });
      return;
    }

    const isApi = /^\/api(?:\/|$)/i.test(path);
    if (hasForbiddenQuerySecret(req.url)) {
      res.status(400).json({ code: 'QUERY_TOKEN_FORBIDDEN', error: '禁止在 URL 参数中传递凭据' });
      return;
    }

    // Minimal public surface: static UI shell + pairing page + pairing exchange POST.
    if (!isApi) {
      if (
        (req.method === 'GET' || req.method === 'HEAD') &&
        (path === '/' ||
          path === '/pair' ||
          path.startsWith('/assets/') ||
          path === '/manifest.webmanifest' ||
          path === '/apple-touch-icon.png' ||
          /^\/favicon\./.test(path))
      ) {
        if (path === '/' || path === '/pair') res.setHeader('Cache-Control', 'no-store');
        next();
        return;
      }
      res.sendStatus(404);
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');

    const originHeader = singleHeader(req, 'origin');
    const siteHeader = singleHeader(req, 'sec-fetch-site');
    const csrfHeader = singleHeader(req, 'x-specpilot-csrf');
    if (originHeader === false || siteHeader === false || csrfHeader === false) {
      res.status(400).json({ code: 'REMOTE_HEADERS_INVALID', error: '请求头无效' });
      return;
    }

    if (path === '/api/pair/exchange') {
      if (req.method !== 'POST') {
        res.status(405).json({ code: 'METHOD_NOT_ALLOWED', error: '仅支持 POST 配对请求' });
        return;
      }
      if (originHeader && originHeader !== ctx.origin) {
        res.status(403).json({ code: 'REMOTE_ORIGIN_REJECTED', error: '来源不匹配' });
        return;
      }
      if (siteHeader && siteHeader !== 'same-origin' && siteHeader !== 'none') {
        res.status(403).json({ code: 'REMOTE_SITE_REJECTED', error: '跨站请求被拒绝' });
        return;
      }
      if (!checkPairRateLimit(ctx.clientIp)) {
        res.status(429).json({ code: 'PAIR_RATE_LIMITED', error: '配对尝试过于频繁，请稍后再试' });
        return;
      }
      next();
      return;
    }

    // Authenticate via Bearer (master / cli / device) or HttpOnly Cookie.
    const authHeader = singleHeader(req, 'authorization');
    if (authHeader === false) {
      res.status(400).json({ code: 'REMOTE_HEADERS_INVALID', error: '请求头无效' });
      return;
    }

    let auth: RemoteAuth | undefined;
    if (authHeader) {
      const isCliRoute = /^\/api\/cli\/(status|context|open|verify|mailbox|pair|devices|revoke|webhooks\/(?:list|add|remove|test))$/.test(path);
      if (isCliRoute && ctx.isLoopback && safeEqualText(authHeader, cliHeader)) {
        auth = { kind: 'cli', scope: 'admin' };
      } else if (ctx.isLoopback && !isCliRoute && safeEqualText(authHeader, masterHeader)) {
        auth = { kind: 'master', scope: 'admin' };
      } else if (authHeader.startsWith('Bearer ')) {
        const raw = authHeader.slice(7);
        if (/^[a-f0-9]{64}$/.test(raw)) {
          const tokenHash = hashSecret(raw);
          const row = options.db
            .prepare('SELECT id,scope FROM devices WHERE tokenHash=? AND revokedAt IS NULL')
            .get(tokenHash) as { id: string; scope: RemoteScope } | undefined;
          if (row) {
            options.db.prepare('UPDATE devices SET lastSeenAt=? WHERE id=?').run(Date.now(), row.id);
            registerDeviceSecrets(row.id, raw);
            auth = { kind: 'bearer', scope: row.scope, deviceId: row.id, tokenHash };
          }
        }
      }
    } else {
      const cookies = parseCookies(req.headers.cookie);
      const raw = cookies[SESSION_COOKIE_NAME];
      if (raw && /^[a-f0-9]{64}$/.test(raw)) {
        if (!ctx.isLoopback && ctx.proto !== 'https') {
          res.status(403).json({ code: 'HTTPS_REQUIRED', error: '远程 Cookie 会话必须通过 HTTPS 访问' });
          return;
        }
        const tokenHash = hashSecret(raw);
        const row = options.db
          .prepare('SELECT id,scope FROM devices WHERE tokenHash=? AND revokedAt IS NULL')
          .get(tokenHash) as { id: string; scope: RemoteScope } | undefined;
        if (row) {
          options.db.prepare('UPDATE devices SET lastSeenAt=? WHERE id=?').run(Date.now(), row.id);
          registerDeviceSecrets(row.id, raw, csrfForDevice(row.id, tokenHash));
          auth = { kind: 'cookie', scope: row.scope, deviceId: row.id, tokenHash };
        }
      }
    }

    if (!auth) {
      res.status(401).json({ code: 'UNAUTHORIZED', error: '未登录或设备已吊销，请重新配对' });
      return;
    }

    // Express routes are case-insensitive and decode parameters. No device,
    // including admin, may exercise the host-only CLI capability.
    if (/^\/api\/cli(?:\/|$)/i.test(path) && auth.kind !== 'cli') {
      res.sendStatus(403);
      return;
    }

    // Cookie write requests require exact Origin + Sec-Fetch-Site: same-origin + X-SpecPilot-CSRF.
    if (auth.kind === 'cookie' && !READ_METHODS.has(req.method)) {
      const expectedCsrf = csrfForDevice(auth.deviceId!, auth.tokenHash!);
      if (
        originHeader !== ctx.origin ||
        siteHeader !== 'same-origin' ||
        !csrfHeader ||
        !safeEqualText(csrfHeader, expectedCsrf)
      ) {
        res.status(403).json({ code: 'REMOTE_CSRF_REJECTED', error: '跨站或 CSRF 校验失败' });
        return;
      }
    }

    if (auth.scope === 'operator' && !operatorRouteAllowed(req.method, path)) {
      res.status(403).json({ code: 'REMOTE_SCOPE_FORBIDDEN', error: '当前设备权限不足（仅限管理员设备）' });
      return;
    }

    res.locals.remoteAuth = auth;
    next();
  };

  const bodyGuard: RequestHandler = (req, res, next) => {
    const auth = res.locals.remoteAuth as RemoteAuth | undefined;
    // A revoke may have committed while express.json was awaiting the body.
    if (auth?.deviceId && !options.db.prepare('SELECT 1 FROM devices WHERE id=? AND revokedAt IS NULL').get(auth.deviceId)) {
      res.sendStatus(401);
      return;
    }
    if (auth?.scope === 'operator' && !operatorBodyAllowed(req.method, req.path, req.body)) {
      res.status(403).json({ code: 'REMOTE_SCOPE_FORBIDDEN', error: '当前设备不允许自动放行权限' });
      return;
    }
    // Omitting permission must not inherit a project's managed default.
    if (auth?.scope === 'operator' && req.method === 'POST' && req.path === '/api/turns' &&
        req.body && req.body.permission === undefined) req.body.permission = 'workspace-write';
    next();
  };

  return {
    middleware,
    bodyGuard,
    csrfForDevice,
    registerDeviceSecrets,
    registerCode,
    redactions,
    trackStream,
    disconnectDevice,
    closeAllStreams,
    activeStreamCount: () => streams.size,
  };
}
