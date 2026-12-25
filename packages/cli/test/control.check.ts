import { changeDecision } from '../../orchestrator/src/memory';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, statSync, existsSync, chmodSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { execute } from '../src/index';
import { fixture } from '../../core-runtime/test/fixture';
import { seed } from '../../orchestrator/test/repository';
import { startBridge } from '../../orchestrator/src/index';
import { rules } from '../../orchestrator/src/policy';
import { publish, readPointer, pointerName } from '../../orchestrator/src/discovery';
import { bounded } from '../../orchestrator/src/control';
test('authenticated bin, workspace focus, context, configured verification and discovery bounds', async (c) => {
  const f = fixture(),
    old = process.env.SPECPILOT_DESKTOP_DATA_DIR;
  process.env.SPECPILOT_DESKTOP_DATA_DIR = f.root;
  seed(f.workingDir);
  const file = join(f.root, pointerName);
  let bridge: Awaited<ReturnType<typeof startBridge>> | undefined;
  let remove: (() => void) | undefined;
  c.after(async () => {
    remove?.();
    await bridge?.close();
    if (old === undefined) delete process.env.SPECPILOT_DESKTOP_DATA_DIR;
    else process.env.SPECPILOT_DESKTOP_DATA_DIR = old;
  });
  assert.deepEqual(await execute(['status', '--json']), { online: false });
  writeFileSync(file, JSON.stringify({ port: 50001, pid: 99999999, token: '0'.repeat(64) }), { mode: 0o600 });
  assert.deepEqual(await execute(['status']), { online: false });
  chmodSync(file, 0o644);
  assert.throws(() => readPointer(f.root));
  chmodSync(file, 0o600);
  mkdirSync(join(f.workingDir, '.specpilot'));
  await assert.rejects(execute(['open', join(f.workingDir, '.specpilot')]));
  let focus = '';
  const opened = await execute(['open', f.workingDir], async () => {
    const b = (bridge = await startBridge(f.root));
    b.runner.events.on('open', (p) => {
      focus = p;
    });
    remove = publish(f.root, b.config);
  });
  assert.equal(focus, f.workingDir);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const pointer = readPointer(f.root)!;
  const b = bridge!;
  const cli = fileURLToPath(new URL('../bin/specpilot.mjs', import.meta.url));
  const run = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(cli, args, { cwd: f.workingDir, timeout: 12000 });
    assert.ok(!stdout.includes(pointer.token) && !stdout.includes(b.config.token));
    return JSON.parse(stdout);
  };
  const graph = randomUUID();
  b.runner.db
    .prepare("INSERT INTO task_graphs(id,workspaceId,status) VALUES(?,?,'done')")
    .run(graph, opened.workspaceId);
  b.runner.memory.set(graph, {
    goal: 'Sample',
    lockedDecisions: 'Use TypeScript',
    outOfScope: '',
    exitCriteria: 'tests',
  });
  writeFileSync(join(f.workingDir, 'AGENTS.md'), 'Local convention');
  assert.equal((await run('.')).path, f.workingDir);
  assert.equal((await run('status', '--json')).workspaces.length, 1);
  b.runner.mail.send(graph, randomUUID(), 'user', 'direct', 'user_steer', 'not-for-cli');
  const mail = await run('mailbox', '--graph', graph, '--json');
  assert.equal(mail.messages[0].status, 'queued');
  assert(!JSON.stringify(mail).includes('not-for-cli'));
  await assert.rejects(execute(['mailbox', '--workspace', f.workingDir]));
  assert.equal(
    (await fetch('http://127.0.0.1:' + pointer.port + '/api/cli/mailbox', { method: 'POST' })).status,
    401,
  );
  await changeDecision(b.runner.db, b.runner.pool, b.config.token, opened.workspaceId, {
    text: 'Amounts in cents',
  });
  const context = await run('context', '--workspace', f.workingDir, '--graph', graph, '--json');
  assert.equal(context.memoryVersion, 1);
  assert.equal(context.decisions[0].text, 'Amounts in cents');
  await changeDecision(
    b.runner.db,
    b.runner.pool,
    b.config.token,
    opened.workspaceId,
    { op: 'revoke', targetId: context.decisions[0].id },
    true,
  );
  const cleared = await run('context', '--graph', graph, '--json');
  assert.equal(cleared.memoryVersion, 2);
  assert.deepEqual(cleared.decisions, []);
  assert.equal(context.anchor.goal, 'Sample');
  assert.equal(context.conventions[0].summary, 'Local convention');
  assert.equal((await run('verify', '--graph', graph)).passed, true);
  await assert.rejects(execute(['verify', '--command', 'anything']));
  const url = 'http://127.0.0.1:' + pointer.port + '/api/';
  assert.equal((await fetch(url + 'cli/status', { method: 'POST' })).status, 401);
  assert.equal(
    (await fetch(url + 'state', { headers: { Authorization: 'Bearer ' + pointer.token } })).status,
    401,
  );
  rules(b.runner.db, opened.workspaceId, { verify: 'node --test' }, b.config.token);
  writeFileSync(join(f.workingDir, 'bad.test.js'), "throw Error('failed')");
  assert.equal((await execute(['verify', '--graph', graph])).passed, false);
  b.runner.db.prepare("UPDATE task_graphs SET status='waiting_approval' WHERE id=?").run(graph);
  await assert.rejects(execute(['verify', '--graph', graph]));
  const sibling = randomUUID();
  b.runner.db
    .prepare("INSERT INTO task_graphs(id,workspaceId,status) VALUES(?,?,'done')")
    .run(sibling, opened.workspaceId);
  await assert.rejects(execute(['verify', '--graph', sibling]));
  writeFileSync(join(f.workingDir, 'AGENTS.md'), 'sk-' + 'a'.repeat(32));
  await assert.rejects(execute(['context', '--graph', graph]));
  assert.throws(() => bounded({ text: 'a'.repeat(2 ** 20) }, []));
  assert.throws(() => bounded({ text: pointer.token }, [pointer.token]));
  remove!();
  assert.equal(existsSync(file), false);
  symlinkSync(join(f.workingDir, 'AGENTS.md'), file);
  assert.throws(() => readPointer(f.root));
});

test('CLI loopback rejects redirects and oversized streamed responses', async (c) => {
  const { root } = fixture();
  mkdirSync(root, { mode: 0o700 });
  const previous = process.env.SPECPILOT_DESKTOP_DATA_DIR;
  process.env.SPECPILOT_DESKTOP_DATA_DIR = root;
  let calls = 0;
  const server = createServer((req, res) => {
    calls++;
    if (calls === 1) res.writeHead(307, { Location: '/unexpected' }).end();
    else {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.write('{"large":"');
      res.end('a'.repeat(1024 * 1024) + '"}');
    }
  });
  c.after(() => {
    server.close();
    if (previous === undefined) delete process.env.SPECPILOT_DESKTOP_DATA_DIR;
    else process.env.SPECPILOT_DESKTOP_DATA_DIR = previous;
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string' && address.port !== 4317);
  const remove = publish(root, { pid: process.pid, port: address.port, token: randomUUID() });
  c.after(remove);
  await assert.rejects(execute(['status']), /Bridge/);
  assert.equal(calls, 1);
  await assert.rejects(execute(['status']), /1 MiB/);
  assert.equal(calls, 2);
});

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { hostPointerName } from '../../orchestrator/src/discovery';
import { database } from '../../orchestrator/src/db';
import { exchangePairingCode } from '../../orchestrator/src/remote-boundary';

test('offline host management: opt-in admin, validated workspace, list and revoke', async () => {
  const f = fixture();
  const run = (...args: string[]) => execute([...args, '--data-dir', f.root]);
  await assert.rejects(run('workspace', 'add', f.root));
  await assert.rejects(run('pair', '--ttl', '4'));
  await assert.rejects(run('pair', '--scope', 'root'));
  const w = await run('workspace', 'add', f.workingDir);
  assert.equal((await run('workspace', 'add', f.workingDir)).workspaceId, w.workspaceId);
  const paired = await run('pair', '--scope', 'admin', '--ttl', '60');
  const db = database(f.root);
  const result = exchangePairingCode(db, { code: paired.code, transport: 'bearer', deviceName: 'offline' }, () => '');
  db.close();
  assert(result.ok);
  const list = (await run('devices', 'list')).devices;
  assert.equal(list[0].scope, 'admin');
  assert(!JSON.stringify(list).includes(result.rawToken));
  assert((await run('devices', 'revoke', result.deviceId)).revoked);
  assert((await run('devices', 'list')).devices[0].revokedAt);
});

test('serve bin: online CLI revoke drains SSE <1s; SIGTERM drains live PTY and removes only host pointer', { timeout: 30000 }, async t => {
  const f = fixture();
  const bin = fileURLToPath(new URL('../bin/specpilot.mjs', import.meta.url));
  const child = spawn(bin, ['serve', '--remote', '--port', '0', '--data-dir', f.root], {
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PATH: f.path },
  });
  const exit = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) child.kill('SIGTERM');
    await exit;
  });
  let log = '';
  child.stderr.on('data', b => log += b);
  child.stdout.on('data', b => log += b);
  const ready = await Promise.race([once(createInterface({ input: child.stdout }), 'line'),
    exit.then(() => { throw Error('host failed before readiness: ' + log); })]);
  const { port, pid } = JSON.parse(ready[0]);
  const pointer = readPointer(f.root, hostPointerName)!;
  assert.equal(pointer.pid, pid);
  assert.equal(pointer.port, port);
  assert(!readPointer(f.root));
  const run = (...args: string[]) => execute([...args, '--data-dir', f.root]);
  const w = await run('workspace', 'add', f.workingDir);
  const base = 'http://127.0.0.1:' + port + '/api/';
  const code = (await run('pair', '--scope', 'admin')).code;
  const pair = await fetch(base + 'pair/exchange', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, transport: 'cookie', deviceName: 'CLI test' }) });
  assert.equal(pair.status, 200);
  const { deviceId, csrfToken } = await pair.json();
  const cookie = pair.headers.get('set-cookie')!.split(';')[0];
  const headers = { cookie, origin: new URL(base).origin, 'sec-fetch-site': 'same-origin',
    'x-specpilot-csrf': csrfToken, 'content-type': 'application/json' };
  assert.equal((await run('devices', 'list')).devices[0].id, deviceId);
  const term = await fetch(base + 'terminal', { method: 'POST', headers, body: JSON.stringify({ workspaceId: w.workspaceId }) });
  assert.equal(term.status, 200, term.status === 200 ? '' : await term.text());
  const session = await term.json();
  const pids = [session.pid, -session.pid, -session.group];
  for (const id of pids) process.kill(id, 0);
  const streams = await Promise.all(['events', 'terminal/' + session.id + '/stream'].map(async path => {
    const res = await fetch(base + path, { headers, signal: AbortSignal.timeout(5000) });
    assert.equal(res.status, 200);
    return res.body!.getReader();
  }));
  const start = performance.now();
  assert((await run('devices', 'revoke', deviceId)).revoked);
  await Promise.all(streams.map(async reader => {
    try { while (!(await reader.read()).done) { /* drain */ } }
    catch (error) { assert.match(String(error), /terminated|socket/); }
  }));
  assert(performance.now() - start < 1000);
  assert.equal((await fetch(base + 'state', { headers })).status, 401);
  child.kill('SIGTERM');
  assert.deepEqual(await exit, [0, null]);
  assert(!existsSync(join(f.root, hostPointerName)));
  for (const id of [pid, ...pids]) assert.throws(() => process.kill(id, 0), { code: 'ESRCH' });
  assert.equal(log.split('\n').filter(line => line.startsWith('{')).length, 1);
  for (const secret of [code, cookie.split('=')[1], csrfToken, pointer.token]) assert(!log.includes(secret));
  console.log('daemon / PTY ESRCH', pid, ...pids);
});

test('host Webhook CLI manages private endpoints online and lists/removes offline', async t => {
  const f = fixture();
  const bridge = await startBridge({ mode: 'remote', directory: f.root, port: 0, testWebhookLoopback: true });
  const clear = publish(f.root, bridge.config, hostPointerName);
  const server = createServer((_, res) => res.end());
  t.after(() => { server.close(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const run = (...args: string[]) => execute(['webhooks', ...args, '--data-dir', f.root]);
  let id: string;
  try {
    const add = () => run('add', '--name', 'test', '--kind', 'generic', '--url',
      'http://127.0.0.1:' + addr.port + '/private-token');
    id = (await add()).id;
    assert((await run('test', id)).ok);
    assert((await run('remove', (await add()).id)).removed);
    assert(!JSON.stringify(await run('list')).includes('private-token'));
  } finally {
    clear();
    await bridge.close();
  }
  assert.equal((await run('list')).webhooks[0].id, id);
  await assert.rejects(run('test', id));
  await assert.rejects(run('add'));
  assert((await run('remove', id)).removed);
  assert.deepEqual((await run('list')).webhooks, []);
});
