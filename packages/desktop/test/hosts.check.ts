import test from 'node:test';
import assert from 'node:assert/strict';
import { lstatSync, readFileSync, symlinkSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture } from '../../core-runtime/test/fixture';
import { startBridge } from '../../orchestrator/src/index';
import { confirmWindowsHost, hostOrigin, hostStore } from '../src/hosts';
import { picker } from '../src/picker';

test('Windows host consent persists only after acceptance and only for that data root', async () => {
  const { base, workingDir } = fixture();
  const marker = join(base, 'windows-host-ack');
  assert.equal(await confirmWindowsHost(base, async () => false), false);
  assert(!existsSync(marker));
  assert.equal(await confirmWindowsHost(base, async () => true), true);
  assert.equal(await confirmWindowsHost(base, async () => assert.fail('asked twice')), true);
  assert.equal(await confirmWindowsHost(workingDir, async () => false), false);
  writeFileSync(marker, 'no');
  assert.equal(await confirmWindowsHost(base, async () => false), false);
  assert.equal(await confirmWindowsHost(base, async () => true), true);
  assert.equal(await confirmWindowsHost(base, async () => assert.fail('asked twice')), true);
});

test('host URLs are strictly origins; cleartext is limited to explicit loopback ports', () => {
  for (const url of [
    'http://box.ts.net:4318',
    'https://user:pass@box.ts.net',
    'https://@box.ts.net',
    'https://box.ts.net:4317',
    'http://localhost:04317',
    'https://a.preview.localhost.',
    'http://localhost',
    'http://127.1:80',
    'http://localhost:4318#',
    'https://box.ts.net?code=x',
    'https://box.ts.net/..',
    'file:///tmp',
    'https://example.org\\@localhost',
  ])
    assert.throws(() => hostOrigin(url));
  for (const url of [
    'https://box.ts.net',
    'http://127.0.0.1:4318',
    'http://localhost:4318',
    'http://[::1]:4318',
  ])
    assert.equal(hostOrigin(url + '/'), url);
});

test('host store rejects symlink roots and files', () => {
  const f = fixture();
  symlinkSync(f.workingDir, f.root, 'dir');
  assert.throws(() => hostStore(f.root).listHosts());
  symlinkSync(join(f.base, 'missing'), join(f.workingDir, 'hosts.json'));
  assert.throws(() => hostStore(f.workingDir).listHosts());
});

test('real remote pairing, redacted summaries, protected persistence, revoke and removal', async (t) => {
  const f = fixture();
  const bridge = await startBridge({ mode: 'remote', directory: f.root, port: 0 });
  t.after(() => bridge.close());
  const file = join(f.root, 'hosts.json');
  for (const available of [false, true]) {
    const store = hostStore(f.root, {
      isEncryptionAvailable: () => available,
      encryptString: (text) => Buffer.from(text.split('').reverse().join('')),
      decryptString: (data) => data.toString().split('').reverse().join(''),
    });
    const input = { baseUrl: 'http://127.0.0.1:' + bridge.config.port, name: 'Laptop', code: 'WRONG-1234' };
    await assert.rejects(store.pairRemoteHost(input), /配对或保存失败/);
    assert.deepEqual(store.listHosts(), []);
    if (!available) assert(!existsSync(file));
    const host = await store.pairRemoteHost({
      ...input,
      code: bridge.createPairingCode({ scope: 'operator' }).code,
    });
    assert.deepEqual(Object.keys(host).sort(), ['baseUrl', 'id', 'name', 'scope']);
    if (process.platform !== 'win32') assert.equal(lstatSync(file).mode & 0o777, 0o600);
    const text = readFileSync(file, 'utf8');
    const [{ credential, storage }] = JSON.parse(text);
    const raw = store.target(host.id).authHeader.slice(7);
    assert.equal(storage, available ? 'safeStorage' : 'file-0600');
    assert.equal(text.includes(raw), !available);
    assert.deepEqual(await store.testRemoteHost(host.id), { ok: true, scope: 'operator' });
    const list = JSON.stringify(store.listHosts());
    assert(!list.includes(raw) && !list.includes(credential));
    assert(store.listHosts()[0].lastConnectedAt);
    bridge.revokeDevice(bridge.listDevices().find((d) => !d.revokedAt)!.id);
    assert.deepEqual(await store.testRemoteHost(host.id), { ok: false, error: '设备已吊销，请重新配对' });
    store.removeHost(host.id);
    assert.deepEqual(store.listHosts(), []);
  }
});

test('picker is CSP-protected, static and read-only', async (t) => {
  const { workingDir } = fixture();
  writeFileSync(join(workingDir, 'index.html'), 'picker');
  const server = await picker(workingDir);
  t.after(() => server.stop());
  const response = await fetch(server.origin);
  assert.equal(await response.text(), 'picker');
  assert.match(response.headers.get('content-security-policy')!, /default-src 'none'/);
  assert.equal((await fetch(server.origin + '/api/state')).status, 404);
  assert.equal((await fetch(server.origin, { method: 'POST' })).status, 404);
});

test('pair and test reject redirect responses and never echo transport errors', async t => {
  const f = fixture();
  const store = hostStore(f.base);
  const input = { name: 'Demo', baseUrl: 'https://box.ts.net', code: 'ABCD-EFGH-1234' };
  let pair = false;
  const secret = 'a'.repeat(64);
  const seen: (RequestRedirect | undefined)[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    seen.push(init.redirect);
    if (pair && init.method === 'POST') return Response.json({ token: secret, scope: 'admin' });
    throw Error(input.code + secret);
  });
  await assert.rejects(store.pairRemoteHost(input), { message: '配对或保存失败，请检查地址、密钥环与一次性配对码' });
  pair = true;
  const saved = await store.pairRemoteHost(input);
  assert.deepEqual(await store.testRemoteHost(saved.id), { ok: false, error: '主机连接失败' });
  assert.deepEqual(seen, ['error', 'error', 'error']);
});
