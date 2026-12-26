import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import dns from 'node:dns/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { chromium } from 'playwright';
import { fixture } from '../../core-runtime/test/fixture';
import { startBridge } from '../src/index';
import { checkHeadless } from '../src/headless-proof';
import { publicIP } from '../src/notify';
import { file, safe } from '../src/files';
import { database } from '../src/db';
import { repository, seed } from './repository';

test('v12 → v13 → v12 → v13: offline guard, cascade and preserved devices', () => {
  const f = repository();
  const down = readFileSync(new URL('phase-b-down.sql', import.meta.url), 'utf8');
  let db = f.db;
  db.exec("INSERT INTO devices VALUES('id','name','operator','hash',0,0,NULL)");
  for (let i = 0; i < 2; i++) {
    db.exec(readFileSync(new URL('phase-sidebar-down.sql', import.meta.url), 'utf8'));
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 13);
    db.exec(
      "INSERT INTO webhooks VALUES('id','test','generic',1,'[]','…',0,0); INSERT INTO webhook_private VALUES('id','{}')",
    );
    db.exec("UPDATE task_graphs SET status='waiting_approval'");
    assert.throws(() => db.exec(down), /CHECK/);
    db.exec("ROLLBACK;UPDATE task_graphs SET status='done'");
    assert(db.prepare('SELECT 1 FROM webhook_private').get());
    db.exec('DELETE FROM webhooks');
    assert(!db.prepare('SELECT 1 FROM webhook_private').get());
    db.exec(down);
    assert.throws(() => db.prepare('SELECT * FROM webhook_private'), /no such table/);
    for (const version of [12, 14]) {
      if (version === 14) {
        db.close();
        db = database(f.root);
      }
      assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, version);
      assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
      assert.equal(db.prepare('SELECT id FROM task_graphs').get()?.id, f.graphId);
      assert(db.prepare('SELECT 1 FROM devices').get());
    }
  }
  db.close();
});

async function setup(t: TestContext, testWebhookLoopback = false) {
  const f = fixture();
  seed(f.workingDir);
  const bridge = await startBridge({ directory: f.root, mode: 'remote', port: 0, testWebhookLoopback });
  t.after(() => bridge.close());
  const base = 'http://127.0.0.1:' + bridge.config.port;
  const workspaceId = String(bridge.addWorkspace(f.workingDir).id);
  const { runner } = bridge,
    { db } = runner;
  const graphId = randomUUID(),
    nodeId = randomUUID();
  db.prepare("INSERT INTO task_graphs(id,workspaceId,title,status) VALUES(?,?,'Test task','done')").run(
    graphId,
    workspaceId,
  );
  db.prepare("INSERT INTO task_nodes(id,graphId,status,checkpoint) VALUES(?,?,'done',?)").run(
    nodeId,
    graphId,
    'a'.repeat(40),
  );
  const device = async (scope: 'operator' | 'admin') => {
    const response = await fetch(base + '/api/pair/exchange', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: bridge.createPairingCode({ scope }).code,
        deviceName: scope,
        transport: 'bearer',
      }),
    });
    assert.equal(response.status, 200);
    return String((await response.json()).token);
  };
  const token = await device('operator');
  const client =
    (bearer: string) =>
    (path: string, body?: unknown, method = body ? 'POST' : 'GET') =>
      fetch(base + '/api/' + path, {
        method,
        headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(45000),
      });
  const insert = (html: string) => {
    db.prepare('DELETE FROM artifacts WHERE nodeId=?').run(nodeId);
    db.prepare("INSERT INTO artifacts(id,nodeId,path,kind,content) VALUES(?,?,'index.html','html',?)").run(
      randomUUID(),
      nodeId,
      Buffer.from(html),
    );
  };
  return {
    ...f,
    bridge,
    runner,
    db,
    graphId,
    nodeId,
    base,
    token,
    insert,
    op: client(token),
    admin: client(await device('admin')),
    ref: { workspaceId, graphId, nodeId },
  };
}

const run = 'verify/browser/run';
test(
  'Chromium: two viewport files, single flight, private reads, overflow/errors, blocked network + ESRCH',
  { timeout: 90000 },
  async (t) => {
    assert.deepEqual(await checkHeadless(), { ok: true, errors: [] });
    const { root, op, ref, insert, nodeId, base, workingDir, token } = await setup(t);
    const path = 'verify/browser/proofs/' + nodeId;
    const pids = new Set<number>();
    const kill = process.kill.bind(process);
    t.mock.method(process, 'kill', (pid: number, signal: number) => {
      if (pid < 0 && signal === 0) pids.add(pid);
      return kill(pid, signal);
    });
    writeFileSync(join(workingDir, 'ok.js'), "document.body.innerText='ready'");
    insert('<body><script src="./ok.js"></script>');
    assert.equal((await op(run, { ...ref, url: base })).status, 400);
    const results = await Promise.all([op(run, ref), op(run, ref)]);
    const bodies = await Promise.all(results.map((r) => r.json()));
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409], JSON.stringify(bodies));
    const proof = bodies.find((r) => r.id);
    assert(proof.passed, JSON.stringify(proof));
    assert(!JSON.stringify(proof).includes(root));
    assert.deepEqual((await (await op(path)).json()).latest, proof);
    const dir = join(root, 'visual', nodeId, proof.id);
    for (const file of ['1440.png', '390.png', 'evidence.json'])
      assert.equal(statSync(join(dir, file)).mode & 0o777, 0o600);
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ]) {
      const res = await op(path + '/' + proof.id + '/' + width + '.png');
      assert.equal(res.headers.get('Content-Type'), 'image/png');
      assert.equal(res.headers.get('Cache-Control'), 'no-store');
      assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
      const bytes = Buffer.from(await res.arrayBuffer());
      assert.equal(bytes.readUInt32BE(16), width);
      assert.equal(bytes.readUInt32BE(20), height);
    }
    const shot = path + '/' + proof.id + '/390.png';
    unlinkSync(join(dir, '390.png'));
    symlinkSync('1440.png', join(dir, '390.png'));
    assert.equal((await op(shot)).status, 400);
    assert.equal((await op(shot.replace('390.png', '500.png'))).status, 403);
    assert.equal((await op(shot.replace(proof.id, 'bad'))).status, 400);
    insert(
      '<body style="width:2000px">Overflow<script>console.error("failure");' +
        "console.warn('" +
        token.slice(0, 32) +
        "'+'" +
        token.slice(32) +
        "');console.warn('/tmp/local');" +
        "fetch('/api/state').catch(()=>{});fetch('https://example.invalid/').catch(()=>{});" +
        "fetch('" +
        base +
        "/api/state').catch(()=>{});throw Error('page failure')</script>",
    );
    const bad = await (await op(run, ref)).json();
    assert.equal(bad.passed, false, JSON.stringify(bad));
    for (const v of bad.views) {
      assert(v.overflow && v.errors >= 2 && !v.passed);
      assert.equal(v.failed.filter((s: string) => s === 'fetch: blocked').length, 3);
    }
    assert(!JSON.stringify(bad).includes(token) && !JSON.stringify(bad).includes('/tmp/local'));
    assert(bad.views.every((v: { warnings: number }) => v.warnings >= 2));
    assert.equal(pids.size, 2);
    for (const pid of pids) assert.throws(() => kill(pid, 0), { code: 'ESRCH' });
    console.log('Chromium groups ESRCH', [...pids]);
  },
);

test(
  'Chromium: timeout discards partial evidence and drains the browser group',
  { timeout: 35000 },
  async (t) => {
    const { root, op, ref, insert, nodeId } = await setup(t);
    const kill = process.kill.bind(process);
    const groups = new Set<number>();
    t.mock.method(process, 'kill', (pid: number, signal: number) => {
      if (pid < 0 && signal === 0) groups.add(pid);
      return kill(pid, signal);
    });
    insert('<body>Block<script>while(true){}</script>');
    const start = Date.now();
    assert.equal((await op(run, ref)).status, 400);
    assert(Date.now() - start >= 15000 && Date.now() - start < 24000);
    assert.deepEqual(readdirSync(join(root, 'visual', nodeId)), []);
    assert.equal(groups.size, 1);
    for (const pid of groups) assert.throws(() => kill(pid, 0), { code: 'ESRCH' });
  },
);

test('Chromium: only a supervised live worktree on its assigned port', { timeout: 60000 }, async (t) => {
  const { runner, workingDir, graphId, nodeId, db, op, ref } = await setup(t);
  const tree = await runner.trees.create(graphId, workingDir);
  const request = { ...ref, worktreeId: tree.id };
  db.prepare('UPDATE task_nodes SET worktreeId=?,checkpoint=? WHERE id=?').run(
    tree.id,
    runner.trees.fingerprint(tree.id),
    nodeId,
  );
  assert.equal((await op(run, request)).status, 400);
  await runner.trees.candidatePreview(tree.id, {
    command: process.execPath,
    args: [
      '-e',
      "require('http').createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end('<h1>live</h1>')}).listen(+process.env.PORT,'127.0.0.1')",
    ],
  });
  const proof = await (await op(run, request)).json();
  assert(proof.passed, JSON.stringify(proof));
  assert.deepEqual(
    proof.views.map((v: { width: number }) => v.width),
    [1440, 390],
  );
});

test('inline preview skips absolute, symlink, sensitive and oversized assets; validates workspace ownership', async (t) => {
  const { op, ref, insert, workingDir, token } = await setup(t);
  const path = 'projects/' + ref.workspaceId + '/conversation/runs/' + ref.nodeId + '/inline-preview';
  writeFileSync(join(workingDir, 'private.js'), token);
  writeFileSync(join(workingDir, 'big.png'), Buffer.alloc(1024 * 1024 + 1));
  symlinkSync('private.js', join(workingDir, 'alias.js'));
  insert(
    '<script src="private.js"></script><script src="alias.js"></script><img src="/x.png"><img src="//example.invalid/y.png"><img src="big.png">',
  );
  const res = await op(path);
  assert.equal(res.status, 200);
  const result = await res.json();
  assert.deepEqual(result.skippedAssets, [
    'private.js',
    'alias.js',
    '/x.png',
    '//example.invalid/y.png',
    'big.png',
  ]);
  assert(!result.html.includes(token) && !result.html.includes('example.invalid'));
  assert.equal((await op(path.replace(ref.workspaceId, randomUUID()))).status, 400);
});

test('real srcdoc sandbox: style, script and SVG, parent/cookie/fetch denied, closing tags and secrets', async (t) => {
  const { op, ref, insert, base, workingDir, token } = await setup(t);
  const path = 'projects/' + ref.workspaceId + '/conversation/runs/' + ref.nodeId + '/inline-preview';
  writeFileSync(
    join(workingDir, 'style.css'),
    'h1{color:rgb(10,20,30)}/*</style><script>window.escapeTest=1</script>*/',
  );
  writeFileSync(
    join(workingDir, 'image.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="32"></svg>',
  );
  writeFileSync(
    join(workingDir, 'script.js'),
    [
      'const trap="</script><script>window.escapeTest=1</script>";',
      'document.querySelector("h1").textContent="ready";window.denied=[];',
      'try {document.cookie} catch {denied.push("cookie")}',
      'try {parent.document.body} catch {denied.push("parent")}',
      'fetch("/api/state").catch(()=>denied.push("fetch"));',
    ].join('\n'),
  );
  insert(
    '<link rel="stylesheet" href="style.css"><h1>before</h1><img src="./image.svg">' +
      '<script src="script.js"></script><img src="../secret"><script src="https://example.invalid/x"></script>',
  );
  const result = await (await op(path)).json();
  assert.deepEqual(result.skippedAssets, ['../secret', 'https://example.invalid/x'], JSON.stringify(result));
  assert.match(result.html, /<head><meta http-equiv="Content-Security-Policy"/);
  assert(!result.html.includes('../secret') && !result.html.includes('example.invalid'));
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/assets/**', (r) => r.abort());
  await page.goto(base + '/pair');
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await page.evaluate((html) => {
    const frame = document.createElement('iframe');
    frame.sandbox.add('allow-scripts', 'allow-forms');
    frame.referrerPolicy = 'no-referrer';
    frame.srcdoc = html.replaceAll('SPECPILOT_PREVIEW_NONCE', document.querySelector('script')!.nonce);
    document.body.appendChild(frame);
  }, result.html);
  const frame = page.frameLocator('iframe');
  await frame.getByText('ready').waitFor({ timeout: 5000 });
  const child = page.frames()[1];
  await child.waitForFunction('window.denied.length===3 && document.images[0].naturalWidth===24', undefined, {
    timeout: 3000,
  });
  assert.deepEqual(
    await child.evaluate(
      '[window.denied,!!window.escapeTest,getComputedStyle(document.querySelector("h1")).color]',
    ),
    [['cookie', 'parent', 'fetch'], false, 'rgb(10, 20, 30)'],
  );
  assert.deepEqual(requests, []);
  const violation = page.evaluate(
    () =>
      new Promise((resolve) => {
        document.addEventListener('securitypolicyviolation', (e) => resolve(e.effectiveDirective), {
          once: true,
        });
        const other = document.createElement('iframe');
        other.src = 'https://example.invalid/blocked';
        document.body.appendChild(other);
      }),
  );
  assert.equal(await violation, 'frame-src');
  assert.deepEqual(requests, []);
  for (const value of [token, 'password=abcdefghij1234567890']) {
    insert('<p>' + value + '</p>');
    const res = await op(path);
    assert.equal(res.status, 400);
    assert(!(await res.text()).includes(value));
  }
});

test('webhooks: route names and short chat IDs stay readable without exposing credentials', async (t) => {
  const { admin, db, runner, workingDir } = await setup(t);
  const token = 'M8vqz2rBc6AX73Ns';
  const query = 'RS9twgaU64PQr187';
  const url = 'https://example.invalid/notifications/webhook-events/' + token +
    '?topic=specpilot-alerts&key=' + query;
  const secret = 'SigKey88';
  const hook = { name: '提醒', kind: 'telegram', url, chatId: '1234567', publicBaseUrl: 'https://box.ts.net' };
  assert.equal((await admin('webhooks', { ...hook, secret: '1234567' })).status, 400);
  const created = await admin('webhooks', { ...hook, secret });
  assert.equal(created.status, 200);
  const { id } = await created.json();
  const stored = db.prepare('SELECT valuesJson FROM webhook_private WHERE id=?').get(id)!;
  assert.deepEqual(JSON.parse(String(stored.valuesJson)).tokens, [token, query]);
  const name = 'notifications.ts';
  const normal = Buffer.from("const notifications = ['webhook-events', 'specpilot-alerts', 1234567];");
  writeFileSync(join(workingDir, name), normal);
  const check = () => {
    const values = runner.redactions;
    assert(!values.includes(hook.publicBaseUrl));
    assert(safe(normal, values));
    assert.deepEqual(file(workingDir, name, values), normal);
    for (const credential of [url, secret, token, query]) {
      assert(values.includes(credential));
      assert(!safe(Buffer.from(credential), values));
      writeFileSync(join(workingDir, 'private.txt'), credential);
      assert.throws(() => file(workingDir, 'private.txt', values));
    }
  };
  check();
  // Simulate an existing v13 row from before the tighter extraction rule.
  db.prepare('UPDATE webhook_private SET valuesJson=? WHERE id=?').run(
    JSON.stringify({ ...hook, secret, tokens: ['notifications', 'webhook-events', 'specpilot-alerts', token, query] }), id,
  );
  check();
  db.prepare("UPDATE webhook_private SET valuesJson=json_set(valuesJson,'$.chatId','12345678') WHERE id=?").run(id);
  assert(runner.redactions.includes('12345678'));
});

test('webhooks: administrator only; reject private and metadata IPv4, IPv6, mapped and insecure URLs', async (t) => {
  const { op, admin } = await setup(t);
  for (const path of ['webhooks', 'webhooks/id/test', 'cli/webhooks/list', 'cli/webhooks/add'])
    for (const method of ['GET', 'POST', 'DELETE'])
      assert.equal((await op(path, undefined, method)).status, 403);
  assert.equal((await op('webhooks/id', undefined, 'DELETE')).status, 403);
  assert.equal((await admin('cli/webhooks/list', {})).status, 403);
  for (const address of [
    '169.254.169.254',
    '127.0.0.1',
    '10.0.0.1',
    '172.31.0.1',
    '192.168.0.1',
    '100.100.100.200',
    '::1',
    '::ffff:127.0.0.1',
    'fc00::1',
    'fe80::1',
    '64:ff9b::a00:1',
  ]) {
    assert(!publicIP(address));
    for (const scheme of ['http', 'https']) {
      const url = scheme + '://' + (address.includes(':') ? '[' + address + ']' : address) + '/api';
      assert.equal((await admin('webhooks', { url, name: 'Denied', kind: 'generic' })).status, 400, url);
    }
  }
  assert(publicIP('8.8.8.8') && publicIP('2606:4700:4700::1111'));
  assert.deepEqual((await (await admin('webhooks')).json()).webhooks, []);
  const created = await admin('webhooks', {
    kind: 'generic',
    name: 'Mixed',
    url: 'https://receiver.invalid/hook',
  });
  assert.equal(created.status, 200);
  const { id } = await created.json();
  const resolver = t.mock.method(dns, 'lookup', async () => [
    { address: '8.8.8.8', family: 4 },
    { address: '169.254.169.254', family: 4 },
  ]);
  assert.equal((await admin('webhooks/' + id + '/test', {})).status, 400);
  assert.equal(resolver.mock.callCount(), 1);
});

test(
  'webhooks: signed local delivery, deduplication, minimal payload, redirect denial and deadline',
  { timeout: 16000 },
  async (t) => {
    const { admin, runner, db, graphId, token } = await setup(t, true);
    const received: { path: string; raw: string }[] = [];
    const server = createServer(async (req, res) => {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      received.push({ path: req.url!, raw });
      if (req.url === '/redirect') res.writeHead(302, { Location: '/private' });
      if (req.url !== '/timeout') res.end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const addr = server.address();
    assert(addr && typeof addr === 'object');
    const base = 'http://127.0.0.1:' + addr.port;
    const secret = 'signingValue987654';
    const logs: string[] = [];
    t.mock.method(console, 'warn', (...args: unknown[]) => logs.push(JSON.stringify(args)));
    const add = async (kind: string, path: string) => {
      const res = await admin('webhooks', {
        name: kind,
        kind,
        url: base + path,
        ...(kind === 'feishu' ? { secret } : {}),
        ...(kind === 'telegram' ? { chatId: '123456789' } : {}),
        publicBaseUrl: 'https://box.ts.net',
      });
      assert.equal(res.status, 200);
      return String((await res.json()).id);
    };
    const generic = await add('generic', '/private-path-987654');
    const signed = await add('feishu', '/signed');
    assert(runner.redactions.includes(secret) && runner.redactions.includes(base + '/signed'));
    const listed = await (await admin('webhooks')).text();
    assert(!listed.includes(secret) && !listed.includes(base) && !listed.includes('private-path-987654'));
    db.prepare('UPDATE task_graphs SET title=?').run(secret);
    for (const [seq, type] of [
      'running',
      'waiting_approval',
      'delta',
      'done',
      'failed',
      'cancelled',
    ].entries()) {
      const frame = JSON.stringify({
        type,
        graphId,
        source: 'SOURCE',
        text: 'DIFF',
        tools: 'TOOL',
        stack: 'STACK',
        token,
      });
      for (let i = 0; i < 2; i++) runner.events.emit('frame', seq, frame);
    }
    for (let i = 0; i < 100 && received.length < 6; i++) await wait(15);
    assert.equal(received.length, 6);
    const seen: string[] = [];
    for (const { path, raw } of received) {
      for (const value of ['SOURCE', 'TOOL', 'STACK', 'DIFF', secret, token]) assert(!raw.includes(value));
      const data = JSON.parse(raw);
      if (path === '/signed') {
        assert.equal(data.sign, createHmac('sha256', data.timestamp + '\n' + secret).digest('base64'));
        assert.equal(data.msg_type, 'text');
      } else {
        assert.deepEqual(Object.keys(data).sort(), [
          'event',
          'link',
          'summary',
          'taskTitle',
          'workspaceName',
        ]);
        assert.equal(data.link, 'https://box.ts.net#' + graphId);
        seen.push(data.event);
      }
    }
    assert.deepEqual(seen.sort(), ['done', 'failed', 'waiting_approval']);
    for (const kind of ['bark', 'telegram', 'ntfy']) {
      const id = await add(kind, '/' + kind);
      assert.equal((await admin('webhooks/' + id + '/test', {})).status, 200);
      const raw = received.at(-1)!.raw;
      if (kind === 'telegram') assert.equal(JSON.parse(raw).chat_id, '123456789');
      else if (kind === 'bark') assert.match(JSON.parse(raw).body, /测试通知/);
      else assert.match(raw, /测试通知/);
    }
    for (const path of ['/redirect', '/timeout']) {
      const id = await add('generic', path);
      const start = Date.now();
      const res = await admin('webhooks/' + id + '/test', {});
      assert.equal(res.status, 400);
      if (path === '/timeout') assert(Date.now() - start < 6000);
      const output = (await res.text()) + logs.join('');
      assert(!output.includes(secret) && !output.includes(base));
    }
    assert(!received.some((r) => r.path === '/private'));
    for (const id of [generic, signed])
      assert.equal((await admin('webhooks/' + id, undefined, 'DELETE')).status, 200);
    assert(!runner.redactions.includes(secret));
  },
);
