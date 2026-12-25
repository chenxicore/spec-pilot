import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fixture } from '../../core-runtime/test/fixture';
import { startBridge } from '../src/index';
import { detectTailscale } from '../src/remote-access';
import { repository } from './repository';

async function bind(server: Server, port = 0) {
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  return addr.port;
}
async function free() {
  const server = createServer();
  const port = await bind(server);
  await new Promise<void>((ok) => server.close(() => ok()));
  return port;
}
const path = '/api/remote-access';
const host = 'box.ts.net';
const proxy = { 'x-forwarded-host': host, 'x-forwarded-proto': 'https', 'x-forwarded-for': '100.64.1.8' };
const base = (port: number) => 'http://127.0.0.1:' + port;
function local(bridge: Awaited<ReturnType<typeof startBridge>>) {
  return (url = path, method = 'GET', body?: unknown) =>
    fetch(base(bridge.config.port) + url, {
      headers: { Authorization: 'Bearer ' + bridge.config.token, 'Content-Type': 'application/json' },
      method,
      body: JSON.stringify(body),
    });
}
async function stream(port: number, headers: Record<string, string>) {
  const res = await fetch(base(port) + '/api/events', { headers, signal: AbortSignal.timeout(15000) });
  assert.equal(res.status, 200);
  const reader = res.body!.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /event: ping/);
  const done = (async () => {
    try {
      while (!(await reader.read()).done) {}
    } catch (e) {
      assert.match(String(e), /terminated|aborted/i);
    }
    return performance.now();
  })();
  return async (start: number) => {
    const end = await Promise.race([done, delay(1000, Infinity, { ref: false })]);
    assert(end - start < 1000);
  };
}

test('desktop sharing: same history, distinct credentials, revoke and stop live streams, local-only controls', async (t) => {
  const f = repository();
  f.db.close();
  const bridge = await startBridge({ directory: f.root, heartbeatMs: 30, testWebhookLoopback: true });
  t.after(() => bridge.close());
  const call = local(bridge);
  const file = join(f.root, 'remote-access.json');
  const initial = await (await call()).json();
  assert(!initial.enabled && !initial.running && !existsSync(file));
  assert.equal(initial.port, 4318);
  assert.deepEqual(initial.trustedProxies, ['127.0.0.1']);
  assert.equal((await call('/api/webhooks')).status, 404);
  assert.equal((await call(path + '/pair', 'POST', { scope: 'admin' })).status, 409);
  const port = await free();
  const cfg = { enabled: true, port, allowedHost: host };
  await assert.rejects(fetch(base(port) + '/api/health'));
  const running = await (await call(path, 'PUT', cfg)).json();
  assert(running.enabled && running.running);
  assert.equal(lstatSync(file).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { ...cfg, trustedProxies: ['127.0.0.1'] });
  assert.equal(bridge.runner.db.prepare('PRAGMA user_version').get()?.user_version, 13);
  assert.equal(
    (await fetch(base(port) + '/api/state', { headers: { authorization: 'Bearer ' + bridge.config.token } }))
      .status,
    401,
  );
  assert.equal(
    (await fetch(base(port) + '/api/state', { headers: { ...proxy, 'x-forwarded-host': 'wrong.invalid' } }))
      .status,
    403,
  );
  assert.equal((await fetch(base(port) + '/api/state?token=bad')).status, 400);
  assert.equal((await fetch(base(bridge.config.port) + path)).status, 401);
  assert.equal(
    (
      await fetch(base(bridge.config.port) + path, {
        headers: { authorization: 'Bearer ' + bridge.config.token, origin: 'https://' + host },
      })
    ).status,
    403,
  );
  for (const body of [
    { scope: 'master' },
    { scope: 'admin', ttlSec: 29 },
    { scope: 'operator', ttlSec: 3601 },
  ])
    assert.equal((await call(path + '/pair', 'POST', body)).status, 400);
  const streams = [];
  for (const scope of ['operator', 'admin']) {
    const code = await (await call(path + '/pair', 'POST', { scope, ttlSec: 90 })).json();
    assert.equal(code.pairUrl, 'https://box.ts.net/pair');
    assert(bridge.runner.redactions.includes(code.code));
    const res = await fetch(base(port) + '/api/pair/exchange', {
      method: 'POST',
      headers: { ...proxy, 'content-type': 'application/json' },
      body: JSON.stringify({
        code: code.code,
        deviceName: scope,
        transport: scope === 'operator' ? 'cookie' : 'bearer',
      }),
    });
    assert.equal(res.status, 200);
    const auth = await res.json();
    const cookie = res.headers.get('set-cookie')?.split(';')[0];
    const headers: Record<string, string> = {
      ...proxy,
      ...(cookie ? { cookie } : { authorization: 'Bearer ' + auth.token }),
    };
    const get = (url: string, method = 'GET') => fetch(base(port) + url, { headers, method });
    const session = await (await get('/api/auth/me')).json();
    assert.equal(session.scope, scope);
    assert.equal(session.mode, 'remote');
    if (cookie) {
      assert.equal((await get(path, 'PUT')).status, 403);
      Object.assign(headers, { origin: 'https://' + host, 'x-specpilot-csrf': session.csrfToken });
      assert(bridge.runner.redactions.includes(session.csrfToken));
    }
    const token = cookie?.split('=')[1] ?? auth.token;
    assert(bridge.runner.redactions.includes(token));
    const state = await (await get('/api/state')).json();
    assert.equal(state.graphs[0].id, f.graphId);
    assert.equal(state.workspaces[0].path, f.workingDir);
    const title = bridge.runner.db.prepare('UPDATE task_graphs SET title=? WHERE id=?');
    title.run(code.code, f.graphId);
    const blocked = await get('/api/state');
    assert.equal(blocked.status, 400);
    assert(!(await blocked.text()).includes(code.code));
    title.run('fixture', f.graphId);
    assert.equal(
      (
        await fetch(base(bridge.config.port) + '/api/state', {
          headers: { authorization: 'Bearer ' + token },
        })
      ).status,
      401,
    );
    for (const [url, method] of [
      [path, 'GET'],
      [path, 'PUT'],
      [path + '/pair', 'POST'],
      [path + '/devices/' + auth.deviceId, 'DELETE'],
    ])
      assert([403, 404].includes((await get(url, method)).status));
    assert.equal((await get('/api/webhooks')).status, scope === 'admin' ? 200 : 403);
    const devices = (await (await call()).json()).devices;
    assert.equal(devices[0].id, auth.deviceId);
    assert(!/token|hash|secret|csrf/i.test(JSON.stringify(devices)));
    streams.push({ get, token, id: auth.deviceId, ended: await stream(port, headers) });
  }
  const [phone, desktop] = streams;
  const start = performance.now();
  assert.equal((await call(path + '/devices/' + phone.id, 'DELETE')).status, 200);
  await phone.ended(start);
  assert(!bridge.runner.redactions.includes(phone.token));
  assert.equal((await phone.get('/api/state')).status, 401);
  assert.equal((await desktop.get('/api/state')).status, 200);
  let count = 0;
  const receiver = createServer((req, res) => {
    req.resume();
    count++;
    res.end();
  });
  const url = base(await bind(receiver)) + '/notify';
  t.after(() => {
    receiver.close();
  });
  assert.equal((await call('/api/webhooks', 'POST', { url, kind: 'generic', name: 'Test' })).status, 200);
  const frame = JSON.stringify({ type: 'done', graphId: f.graphId });
  bridge.runner.events.emit('frame', 1, frame);
  for (let i = 0; !count && i < 50; i++) await delay(20);
  assert.equal(count, 1);
  const stop = performance.now();
  assert.equal((await call(path, 'PUT', { ...cfg, enabled: false })).status, 200);
  await desktop.ended(stop);
  await assert.rejects(fetch(base(port) + '/api/state'));
  assert.equal((await call('/api/webhooks')).status, 404);
  bridge.runner.events.emit('frame', 2, frame);
  await delay(100);
  assert.equal(count, 1);
  assert.equal((await call('/api/state')).status, 200);
});

test('sharing restores on desktop restart, survives occupied ports and rebinds cleanly', async () => {
  const { root } = fixture();
  const port = await free();
  const cfg = { enabled: true, port, allowedHost: host };
  let bridge = await startBridge(root);
  try {
    assert((await (await local(bridge)(path, 'PUT', cfg)).json()).running);
  } finally {
    await bridge.close();
  }
  await assert.rejects(fetch(base(port) + '/api/state'));
  bridge = await startBridge(root);
  try {
    assert((await (await local(bridge)()).json()).running);
    assert.equal((await fetch(base(port) + '/api/state')).status, 401);
  } finally {
    await bridge.close();
  }
  const blocker = createServer();
  await bind(blocker, port);
  try {
    bridge = await startBridge(root);
    const status = await (await local(bridge)()).json();
    assert(status.enabled && !status.running);
    assert.match(status.error, /占用/);
    assert.equal((await local(bridge)('/api/state')).status, 200);
    const next = await free();
    assert((await (await local(bridge)(path, 'PUT', { ...cfg, port: next })).json()).running);
    assert.equal((await fetch(base(next) + '/api/state')).status, 401);
    const other = await free();
    assert((await (await local(bridge)(path, 'PUT', { ...cfg, port: other })).json()).running);
    await assert.rejects(fetch(base(next) + '/api/state'));
  } finally {
    blocker.close();
    await bridge.close();
  }
});

test('invalid ports, domain, proxy and config symlinks fail closed', async (t) => {
  const { root, base } = fixture();
  const b = await startBridge(root);
  t.after(() => b.close());
  const call = local(b);
  const cfg = { enabled: true, allowedHost: host, port: await free() };
  for (const port of [0, 80, 4317, b.config.port, 65536, '4318'])
    assert.equal((await call(path, 'PUT', { ...cfg, port })).status, 400);
  for (const allowedHost of [
    '',
    'https://example.org',
    'a:b@example.org',
    'example.org/a',
    'a.ts.net?x',
    'a.preview.localhost',
    'a..com',
    'x.localhost',
    '127.0.0.1',
    'a:43',
    '-bad.com',
  ])
    assert.equal((await call(path, 'PUT', { ...cfg, allowedHost })).status, 400);
  assert.equal((await call(path, 'PUT', { ...cfg, trustedProxies: ['*'] })).status, 400);
  const file = join(base, 'other');
  writeFileSync(file, 'unchanged', { mode: 0o600 });
  symlinkSync(file, join(root, 'remote-access.json'));
  assert.equal((await call(path, 'PUT', cfg)).status, 400);
  assert.equal(readFileSync(file, 'utf8'), 'unchanged');
  assert(!(await (await call()).json()).running);
  const other = fixture();
  mkdirSync(other.root, { mode: 0o700 });
  const alias = join(base, 'link');
  symlinkSync(other.root, alias);
  const linked = await startBridge(alias);
  t.after(() => linked.close());
  assert.equal((await local(linked)(path, 'PUT', cfg)).status, 400);
  assert(!existsSync(join(other.root, 'remote-access.json')));
});

test('read-only Tailscale detection: exact serve binding, missing, malformed and timeout', async () => {
  const bin = join(fixture().base, 'tailscale');
  const mock = (script: string) => writeFileSync(bin, '#!/bin/sh\n' + script, { mode: 0o700 });
  assert.equal((await detectTailscale(4318, '')).installed, false);
  mock(`case "$*" in
'status --json') echo '{"Self":{"DNSName":"Box.ts.net."},"Private":"redacted"}';;
'serve status --json') echo '{"Web":{"box.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:4318"}}}}}';;
*) exit 2;;
esac`);
  assert.deepEqual(await detectTailscale(4318, bin), {
    installed: true,
    dnsName: host,
    serveActive: true,
    serveCommand: 'tailscale serve --bg http://127.0.0.1:4318',
  });
  assert.equal((await detectTailscale(4319, bin)).serveActive, false);
  mock(`echo '{"Self":{"DNSName":"bad@invalid.com."}}'`);
  assert.equal((await detectTailscale(4318, bin)).dnsName, undefined);
  mock('echo confidential >&2; exec /bin/sleep 12');
  const before = Date.now();
  assert.deepEqual(await detectTailscale(4318, bin), {
    installed: true,
    serveCommand: 'tailscale serve --bg http://127.0.0.1:4318',
  });
  assert(Date.now() - before < 5000);
});
