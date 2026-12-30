import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import express, { type Response } from 'express';
import test, { type TestContext } from 'node:test';
import { redactAgentCallText } from '@specpilot/core-runtime';
import { fixture } from '../../core-runtime/test/fixture';
import { repository } from './repository';
import { startBridge } from '../src/index';
import { database } from '../src/db';
import { createPairingCode, createRemoteBoundary, exchangePairingCode } from '../src/remote-boundary';

const pair = '/api/pair/exchange';
const me = '/api/auth/me';
const input = (code: string, transport = 'cookie') => ({ code, transport, deviceName: 'Phone' });
const proxy = {
  'x-forwarded-host': 'box.ts.net', 'x-forwarded-proto': 'https', 'x-forwarded-for': '100.64.1.2',
};
const origin = { origin: 'https://box.ts.net', 'sec-fetch-site': 'same-origin' };

async function host(t: TestContext, trusted = false) {
  const bridge = await startBridge({
    mode: 'remote', port: 0, directory: fixture().root, heartbeatMs: 50,
    allowedHosts: ['box.ts.net'], trustedProxies: trusted ? ['127.0.0.1'] : [],
  });
  t.after(() => bridge.close());
  const { port } = bridge.config;
  const send = (path: string, body?: unknown, headers: Record<string, string> = {}, method = body ? 'POST' : 'GET') =>
    new Promise<{ status: number; body: any; raw: string; cookie: string }>((resolve, reject) => {
      const req = request({
        hostname: '127.0.0.1', port, path, method, signal: AbortSignal.timeout(5000),
        headers: { 'Content-Type': 'application/json', ...headers },
      }, res => {
        let raw = '';
        res.setEncoding('utf8').on('data', chunk => raw += chunk).on('error', reject).on('end', () => {
          resolve({ status: res.statusCode!, raw, body: res.headers['content-type']?.startsWith('application/json')
            ? JSON.parse(raw) : null, cookie: res.headers['set-cookie']?.[0] ?? '' });
        });
      });
      req.on('error', reject).end(body === undefined ? undefined : JSON.stringify(body));
    });
  return { bridge, send, base: 'http://127.0.0.1:' + port };
}

test('v11 → v12 → v11 → v12: offline only, drop secrets but preserve history', () => {
  const f = repository();
  let db = f.db;
  const sql = readFileSync(new URL('phase-remote-down.sql', import.meta.url), 'utf8');
  const check = (v: number) => {
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, v);
    assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(db.prepare('SELECT id FROM task_graphs').get()?.id, f.graphId);
  };
  for (let i = 0; i < 2; i++) {
    db.exec(readFileSync(new URL('phase-sidebar-down.sql', import.meta.url), 'utf8'));
    db.exec(readFileSync(new URL('phase-b-down.sql', import.meta.url), 'utf8'));
    check(12);
    assert.equal(db.prepare('SELECT * FROM pairing_codes').get(), undefined);
    assert.equal(db.prepare('SELECT * FROM devices').get(), undefined);
    assert(exchangePairingCode(db, input(createPairingCode(db).code, 'bearer'), () => '').ok);
    db.exec("UPDATE task_graphs SET status='running'");
    assert.throws(() => db.exec(sql), /CHECK/);
    db.exec("ROLLBACK;UPDATE task_graphs SET status='done'");
    assert(db.prepare('SELECT 1 FROM devices').get());
    db.exec(sql);
    check(11);
    assert.throws(() => db.prepare('SELECT * FROM devices'), /no such table/);
    assert.throws(() => db.prepare('SELECT * FROM pairing_codes'), /no such table/);
    db.close();
    db = database(f.root);
  }
  check(14);
  db.close();
});

test('anonymous PWA resources are read-only and restricted to exact public paths', async t => {
  // desktop:test runs before Vite copies public/ into dist/.
  const { db } = repository();
  const app = express();
  app.use(createRemoteBoundary({ db, masterToken: crypto.randomUUID(), cliToken: crypto.randomUUID() }).middleware);
  app.use(express.static(fileURLToPath(new URL('../../ui/public/', import.meta.url))));
  app.use((_, res) => res.sendStatus(418)); // Unknown paths must stop at the boundary.
  const server = app.listen(0, '127.0.0.1');
  t.after(() => {
    server.close();
    server.closeAllConnections();
    db.close();
  });
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const get = (path: string, method = 'GET') => fetch('http://127.0.0.1:' + address.port + path, { method });
  const manifest = '/manifest.webmanifest', icon = '/apple-touch-icon.png';
  for (const path of [manifest, icon]) {
    const response = await get(path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    if (path === manifest) {
      const json = await response.json();
      assert.equal(json.display, 'standalone');
      assert.deepEqual(json.icons, [{ src: icon, sizes: '180x180', type: 'image/png' }]);
    } else {
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.equal(bytes.readUInt32BE(16), 180);
      assert.equal(bytes.readUInt32BE(20), 180);
    }
    assert.equal((await get(path, 'HEAD')).status, 200);
    assert.equal((await get(path, 'POST')).status, 404);
    assert.equal((await get(path + '?token=forbidden')).status, 400);
  }
  for (const path of ['/unknown', '/other.png', icon + '.bak', '/manifest.json'])
    assert.equal((await get(path)).status, 404);
  assert.equal((await get('/api/state')).status, 401);
});

test('pair page never consumes; single-use concurrency, five misses, expiry and per-peer throttling', async t => {
  const { bridge, send } = await host(t);
  const { code } = bridge.createPairingCode();
  const page = await send('/pair?code=' + code);
  assert.equal(page.status, 200);
  assert(!page.raw.includes(code));
  const race = await Promise.all(Array.from({ length: 6 }, () => send(pair, input(code, 'bearer'))));
  assert.deepEqual(race.map(r => r.status).sort(), [200, 401, 401, 401, 401, 401]);
  assert.equal(bridge.listDevices().length, 1);
  const second = bridge.createPairingCode();
  for (let i = 0; i < 5; i++) assert.equal((await send(pair, input('WRONG-CODE'))).status, 401);
  assert.equal((await send(pair, input(second.code))).status, 401);
  const old = createPairingCode(bridge.runner.db, { now: 0 });
  assert.equal((await send(pair, input(old.code))).status, 401);
  for (let i = 13; i <= 20; i++)
    assert.equal((await send(pair, input('WRONG-CODE'), { 'x-forwarded-for': '192.0.2.' + i })).status, i === 20 ? 429 : 401);
});

test('Host and HTTPS cannot be forged through untrusted forwarding headers', async t => {
  const { bridge, send } = await host(t);
  const { code } = bridge.createPairingCode();
  const rejected = await send(pair, input(code), { ...proxy, host: 'box.ts.net', 'x-forwarded-host': 'localhost' });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.body.code, 'HTTPS_REQUIRED_FOR_COOKIE');
  assert.equal((await send(me, undefined, { ...proxy, host: 'bad.example' })).status, 403);
  assert.equal((await send(me, undefined, { 'x-forwarded-host': 'bad.example' })).status, 401);
  const query = await send('/api/events?%74oken=' + code);
  assert.equal(query.status, 400);
  assert.equal(query.body.code, 'QUERY_TOKEN_FORBIDDEN');
  assert(!query.raw.includes(code));
  const bearer = await send(pair, input(code, 'bearer'));
  assert.equal(bearer.status, 200);
  const headers = { authorization: 'Bearer ' + bearer.body.token };
  assert.equal((await send(me, undefined, headers)).status, 200);
  assert.equal((await send('/api/terminal', {}, headers)).status, 403);
  assert.equal((await send('/api/auth/logout', {}, headers)).status, 200);
  assert.equal((await send(me, undefined, headers)).status, 401);
});

for (const proto of ['http', 'https']) {
  test(`loopback ${proto}: pairing and logout use matching cookie security`, async t => {
    const { bridge, send, base } = await host(t, proto === 'https');
    const headers: Record<string, string> = { origin: base.replace('http:', proto + ':') };
    if (proto === 'https') headers['x-forwarded-proto'] = proto;
    const session = await send(pair, input(bridge.createPairingCode().code), headers);
    assert.equal(session.status, 200);
    const cookie = session.cookie.split(';')[0];
    assert.equal((await send(me, undefined, { ...headers, cookie })).status, 200);
    const logout = await send('/api/auth/logout', {}, {
      ...headers, cookie, 'x-specpilot-csrf': session.body.csrfToken, 'sec-fetch-site': 'same-origin',
    });
    assert.equal(logout.status, 200);
    for (const result of [session, logout]) {
      assert.equal(/; Secure(?:;|$)/i.test(result.cookie), proto === 'https');
      assert.match(result.cookie, /; Path=\/; HttpOnly(?:; Secure)?; SameSite=Lax/);
    }
    assert.match(logout.cookie, /; Max-Age=0$/);
    assert.equal((await send(me, undefined, { ...headers, cookie })).status, 401);
  });
}

test('trusted proxy, operator default deny, CSRF refresh and dynamic redaction', async t => {
  const { bridge, send } = await host(t, true);
  const { code } = bridge.createPairingCode();
  assert.equal((await send(pair, input(code), { ...proxy, host: 'unlisted.net' })).status, 403);
  assert.equal((await send(pair, input(code), { ...proxy, 'x-forwarded-host': 'unlisted.net' })).status, 403);
  const session = await send(pair, input(code), { ...proxy, ...origin });
  assert.equal(session.status, 200);
  assert.match(session.cookie, /HttpOnly; Secure; SameSite=Lax/);
  const cookie = session.cookie.split(';')[0];
  const token = cookie.split('=')[1];
  const refresh = await send(me, undefined, { ...proxy, cookie });
  assert.equal(refresh.status, 200);
  assert.equal(refresh.body.scope, 'operator');
  const csrf = refresh.body.csrfToken;
  assert(csrf && csrf === session.body.csrfToken && !refresh.raw.includes(token));
  const headers = { ...proxy, ...origin, cookie, 'x-specpilot-csrf': csrf };
  for (const [method, path] of [
    ['POST', 'terminal'], ['GET', 'terminal'], ['GET', 'local-agents'], ['POST', 'mcp/test'],
    ['GET', 'mcp/list'], ['POST', 'providers/codex/install'], ['POST','workspaces'],
    ['POST','settings/w'], ['POST','skills'], ['GET','devices'], ['DELETE','devices/x'],
    ['POST','tasks/x/raceReview'], ['POST','tasks/x/merge'], ['POST','tasks/x/adopt'], ['POST','tasks/x/approve'],
    ['POST','local-agents'], ['POST','tasks/x/discardAll'], ['POST','tasks/x/steer'],
    ['GET','tasks/x/edit-impact/y'], ['POST','tasks/x/edit-turn'], ['POST','tasks/x/revert'], ['POST','unknown'], ['POST','turns'], ['POST','cli/pair'],
  ]) assert.equal((await send('/api/' + path, method === 'POST' ? { permission: 'managed' } : undefined, headers, method)).status, 403, path);
  for (const bad of [
    { 'x-specpilot-csrf': '' }, { 'x-specpilot-csrf': 'incorrect' }, { origin: 'https://wrong.ts.net' },
    { origin: '' }, { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': '' },
  ]) assert.equal((await send('/api/auth/logout', {}, { ...headers, ...bad })).status, 403);
  const values = [code, token, csrf];
  const clean = redactAgentCallText(values.join(' '), bridge.runner.redactions);
  const error = await send('/api/turns', { text: values.join(' ') }, headers);
  assert.equal(error.status, 400);
  const stored = ['devices','pairing_codes'].map(table => bridge.runner.db.prepare('SELECT * FROM ' + table).all());
  for (const value of values) {
    assert(!clean.includes(value) && !error.raw.includes(value) && !JSON.stringify(stored).includes(value));
    assert.equal((await send(pair, { ...input('INCORRECT'), deviceName: value }, proxy)).status, 400);
  }
  const logout = await send('/api/auth/logout', {}, headers);
  assert.equal(logout.status, 200);
  assert.match(logout.cookie, /HttpOnly; Secure; SameSite=Lax; Max-Age=0/);
  assert(!bridge.runner.redactions.includes(token));
  assert(!bridge.runner.redactions.includes(csrf));
  assert.equal((await send(me, undefined, headers)).status, 401);
});

test('admin is not CLI; remote named heartbeat and DELETE revocation drain SSE under 1s', async t => {
  const { bridge, send, base } = await host(t);
  const op = await send(pair, input(bridge.createPairingCode().code));
  const admin = await send(pair, input(bridge.createPairingCode({ scope: 'admin' }).code, 'bearer'));
  const headers = { authorization: 'Bearer ' + admin.body.token };
  assert.equal((await send('/api/devices', undefined, headers)).body.devices.length, 2);
  assert.equal((await send('/api/CLI/pair/', {}, headers)).status, 403);
  const cookie = op.cookie.split(';')[0];
  const reader = (await fetch(base + '/api/events', { headers: { cookie }, signal: AbortSignal.timeout(3000) })).body!.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /event: ping\ndata: {}\n\n/);
  const closed = (async () => {
    try { while (!(await reader.read()).done) { /* drain */ } }
    catch (e) { assert.match(String(e), /terminated|socket/); }
  })();
  const start = performance.now();
  assert.equal((await send('/api/devices/' + op.body.deviceId, undefined, headers, 'DELETE')).body.revoked, true);
  await closed;
  assert(performance.now() - start < 1000);
  assert.equal((await send(me, undefined, { cookie })).status, 401);
});

test('IPv6 host keeps management on IPv4 loopback only, CLI issue enters the live redaction set', async t => {
  const bridge = await startBridge({ mode: 'remote', directory: fixture().root, host: '::1', port: 0 });
  t.after(() => bridge.close());
  const { port, token } = bridge.config;
  const { cliKey } = await import('../src/discovery');
  const base = 'http://127.0.0.1:' + port;
  const headers = { authorization: 'Bearer ' + cliKey(token), 'content-type': 'application/json' };
  assert.equal((await fetch(base + '/api/state', { headers })).status, 404);
  const issue = await fetch(base + '/api/cli/pair', { method: 'POST', headers, body: '{}' });
  assert.equal(issue.status, 200);
  const { code } = await issue.json();
  assert(bridge.runner.redactions.includes(code));
  const response = await fetch('http://[::1]:' + port + pair, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input(code)),
  });
  assert.equal(response.status, 200);
  const deviceToken = response.headers.get('set-cookie')!.split(';')[0].split('=')[1];
  const device = await response.json();
  assert.equal((await fetch(base + '/api/cli/revoke', {
    method: 'POST', headers, body: JSON.stringify({ id: device.deviceId }),
  })).status, 200);
  assert(!bridge.runner.redactions.includes(deviceToken));
  assert(!bridge.runner.redactions.includes(device.csrfToken));
});

test('operator cannot inherit project managed mode by omitting permission', async t => {
  const f = fixture();
  const oldPath = process.env.PATH;
  process.env.PATH = f.path;
  t.after(() => { process.env.PATH = oldPath; });
  const { bridge, send } = await host(t);
  const workspaceId = bridge.addWorkspace(f.workingDir).id;
  const admin = { authorization: 'Bearer ' + bridge.config.token };
  assert.equal((await send('/api/settings/' + workspaceId, { managed: true }, admin)).status, 200);
  const op = await send(pair, input(bridge.createPairingCode().code));
  const cookie = op.cookie.split(';')[0];
  const headers = { cookie, origin: 'http://127.0.0.1:' + bridge.config.port, 'sec-fetch-site': 'same-origin' };
  const body = { workspaceId, provider: 'codex', id: crypto.randomUUID(), text: 'Explain the workspace.' };
  assert.equal((await send('/api/turns', body, headers)).status, 403);
  for (const permission of ['managed', 'full-access']) {
    const response = await send('/api/turns', { ...body, permission }, { ...headers, 'x-specpilot-csrf': op.body.csrfToken });
    assert.equal(response.status, 403);
  }
  const result = await send('/api/turns', body, { ...headers, 'x-specpilot-csrf': op.body.csrfToken });
  assert.equal(result.status, 200, result.raw);
  const row = bridge.runner.db.prepare('SELECT policy FROM task_graphs WHERE id=?').get(result.body.graphId)!;
  assert.equal(JSON.parse(String(row.policy)).managed, false);
  assert.equal(JSON.parse(String(row.policy)).defaultPermission, 'workspace-write');
  await bridge.runner.cancel(result.body.graphId);
});

test('temporary daemon restart restores only the hashed session and rotates CSRF', async t => {
  const options = { mode: 'remote' as const, directory: fixture().root, port: 0 };
  const first = await startBridge(options);
  const issued = first.createPairingCode();
  const response = await fetch('http://127.0.0.1:' + first.config.port + pair, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input(issued.code)),
  });
  const cookie = response.headers.get('set-cookie')!.split(';')[0];
  const previous = await response.json();
  await first.close();
  const second = await startBridge(options);
  t.after(() => second.close());
  const origin = 'http://127.0.0.1:' + second.config.port;
  const current = await (await fetch(origin + me, { headers: { cookie } })).json();
  assert.equal(current.deviceId, previous.deviceId);
  assert.notEqual(current.csrfToken, previous.csrfToken);
  for (const value of [cookie.split('=')[1], current.csrfToken]) assert(second.runner.redactions.includes(value));
  const logout = (csrf: string) => fetch(origin + '/api/auth/logout', {
    method: 'POST', headers: { origin, cookie, 'sec-fetch-site': 'same-origin', 'x-specpilot-csrf': csrf },
  });
  assert.equal((await logout(previous.csrfToken)).status, 403);
  assert.equal((await logout(current.csrfToken)).status, 200);
});

for (const [interaction, value, expected] of [
  ['command', true, /DECISION_accept/],
  ['command', false, /DECISION_decline/],
  ['question', { choice: { answers: ['简短'] } }, /QUESTION_.*简短/],
  ['question', null, /QUESTION_\{\}/],
] as const) {
  test('operator decides a live ' + interaction + ': ' + expected.source, { timeout: 20000 }, async t => {
    const f = fixture({ interaction });
    const home = process.env.CODEX_HOME;
    process.env.CODEX_HOME = f.root;
    t.after(() => {
      if (home === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = home;
    });
    const oldPath = process.env.PATH;
    process.env.PATH = f.path;
    t.after(() => { process.env.PATH = oldPath; });
    const { bridge, send, base } = await host(t);
    const workspaceId = bridge.addWorkspace(f.workingDir).id;
    const op = await send(pair, input(bridge.createPairingCode().code));
    const headers = {
      cookie: op.cookie.split(';')[0], origin: base, 'sec-fetch-site': 'same-origin',
      'x-specpilot-csrf': op.body.csrfToken,
    };
    const node = crypto.randomUUID();
    const turn = await send('/api/turns', {
      workspaceId, id: node, provider: 'codex', isolation: 'direct', permission: 'workspace-write', text: 'edit probe',
    }, headers);
    assert.equal(turn.status, 200, turn.raw);
    const graph = turn.body.graphId;
    const run = bridge.runner.runs.get(graph)!;
    const read = () => bridge.runner.db.prepare('SELECT pending,status,reply,error FROM task_nodes WHERE id=?').get(node)!;
    for (let i = 0; i < 150 && !read().pending && read().status !== 'failed'; i++) await wait(50);
    const row = read();
    assert(row.pending, String(row.error ?? row.status));
    const pending = JSON.parse(String(row.pending));
    assert.equal(pending.kind, interaction === 'command' ? 'approval' : 'question');
    const path = '/api/tasks/' + graph + '/decide';
    const valid = { id: pending.id, node, value };
    assert.equal((await send(path, valid, { ...headers, 'x-specpilot-csrf': '' })).status, 403);
    for (const bad of [
      { id: 7 }, { node: null }, { node: [node] }, { value: 'true' }, { value: 1 }, { value: [] },
      { value: {} }, { value: { choice: { answers: [false] } } }, { extra: true },
    ]) assert.equal((await send(path, { ...valid, ...bad }, headers)).status, 400);
    assert.equal((await send(path, { ...valid, id: crypto.randomUUID() }, headers)).status, 409);
    const wrongKind = interaction === 'command' ? null : true;
    assert.equal((await send(path, { ...valid, value: wrongKind }, headers)).status, 409);
    assert.equal((await send(path, valid, headers)).status, 200);
    await run.done;
    assert.equal(read().status, 'done', String(read().error));
    assert.match(String(read().reply), expected);
    assert.equal(read().pending, null);
  });
}

test('device secrets survive pairing FIFO churn and leave only with their own device', async t => {
  const { bridge, send } = await host(t);
  const original = bridge.createPairingCode().code;
  const op = await send(pair, input(original));
  const bearer = await send(pair, input(bridge.createPairingCode({ scope: 'admin' }).code, 'bearer'));
  const token = op.cookie.split(';')[0].split('=')[1];
  const csrf = op.body.csrfToken;
  const admin = bearer.body.token;
  for (let i = 0; i < 300; i++) bridge.createPairingCode();
  // Check before re-authentication can repopulate any entries.
  const secrets = bridge.runner.redactions;
  assert(!secrets.includes(original));
  for (const value of [token, csrf, admin]) {
    assert(secrets.includes(value));
    assert(!redactAgentCallText('before ' + value + ' after', secrets).includes(value));
  }
  const revoked = await send('/api/devices/' + op.body.deviceId, undefined, { authorization: 'Bearer ' + admin }, 'DELETE');
  assert.equal(revoked.body.revoked, true);
  assert(!bridge.runner.redactions.includes(token));
  assert(!bridge.runner.redactions.includes(csrf));
  assert(bridge.runner.redactions.includes(admin));
  assert(bridge.revokeDevice(bearer.body.deviceId));
  assert(!bridge.runner.redactions.includes(admin));
});

test('remote res.send blocks secrets inside binary responses and preserves clean bytes', async t => {
  const { bridge, send, base } = await host(t);
  const session = await send(pair, input(bridge.createPairingCode().code, 'bearer'));
  const token = session.body.token;
  const headers = { authorization: 'Bearer ' + token };
  const clean = Buffer.from([0x00, 0xff, 0x80, 0x41]);
  let bytes = clean;
  // Serve a binary health fixture through the real middleware without exposing a test endpoint.
  t.mock.method(express.response, 'json', function(this: Response) {
    return this.send(bytes);
  });
  const fetchBytes = () => fetch(base + '/api/health', { headers, signal: AbortSignal.timeout(5000) });
  const normal = await fetchBytes();
  assert.equal(normal.status, 200);
  assert.deepEqual(Buffer.from(await normal.arrayBuffer()), clean);
  bytes = Buffer.concat([clean, Buffer.from(token), clean]);
  const blocked = await fetchBytes();
  assert.equal(blocked.status, 400);
  assert.deepEqual(await blocked.json(), { error: '敏感内容已拦截' });
});
