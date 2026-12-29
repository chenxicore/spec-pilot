// Isolated Electron desktop + separate mobile Chromium + local TLS reverse proxy.
// Both the Tailscale executable and HTTPS certificate live only in the fixture.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import { createServer as tlsServer } from 'node:https';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { chromium, type Page } from 'playwright';
import { fixture } from '../../core-runtime/test/fixture';
import { seed } from '../../orchestrator/test/repository';
import { launchPipe } from './pipe';

const f = fixture();
seed(f.workingDir);
const out = process.env.SPECPILOT_EVIDENCE || f.base;
const dns = 'box.ts.net';
const url = 'https://' + dns + '/pair';
async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  return addr.port;
}
const reserved = createServer();
const port = await listen(reserved);
const key = join(f.base, 'tls.key'),
  cert = join(f.base, 'tls.crt');
execFileSync(
  'openssl',
  [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-subj',
    '/CN=' + dns,
    '-days',
    '1',
    '-keyout',
    key,
    '-out',
    cert,
  ],
  { stdio: 'ignore' },
);
let streams = 0;
const proxy = tlsServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
  if (req.headers.host !== dns) {
    res.writeHead(403).end();
    return;
  }
  const upstream = request(
    {
      hostname: '127.0.0.1',
      port,
      path: req.url,
      method: req.method,
      headers: {
        ...req.headers,
        host: '127.0.0.1:' + port,
        'x-forwarded-host': dns,
        'x-forwarded-proto': 'https',
        'x-forwarded-for': '100.64.1.42',
      },
    },
    (response) => {
      if (req.url?.startsWith('/api/events') && response.statusCode === 200) streams++;
      res.writeHead(response.statusCode!, response.headers);
      res.flushHeaders();
      response.pipe(res);
    },
  );
  upstream.on('error', () => res.destroy());
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
});
unlinkSync(key);
const httpsPort = await listen(proxy);
writeFileSync(
  join(f.base, 'tailscale'),
  `#!/bin/sh
case "$*" in
'status --json') echo '{"Self":{"DNSName":"box.ts.net."}}';;
'serve status --json') echo '{"TCP":{"443":{"HTTPS":true}},"Web":{"box.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:${port}"}}}}}';;
*) exit 1;;
esac
`,
  { mode: 0o700 },
);
const app = await launchPipe(
  createRequire(import.meta.url)('electron'),
  { ...process.env, PATH: f.path, SPECPILOT_DESKTOP_DATA_DIR: f.root } as Record<string, string>,
  f.base,
);
const pids = new Set([app.process().pid!]);
function sample() {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,pgid='], { encoding: 'utf8' }).trim().split('\n');
  for (const row of rows) {
    const [pid, parent, group] = row.trim().split(/\s+/).map(Number);
    if (!pids.has(parent) && !pids.has(pid)) continue;
    pids.add(pid);
    if (group === pid) pids.add(-pid);
  }
}
const timer = setInterval(sample, 250);
const failures: string[] = [];
let revoked = false;
function observe(page: Page) {
  page.setDefaultTimeout(14000);
  page.on('pageerror', (e) => failures.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !(revoked && /Failed to load resource.*401/.test(m.text())))
      failures.push(m.text().slice(0, 130));
  });
}
let mobileServer: Awaited<ReturnType<typeof chromium.launchServer>> | undefined;
try {
  const page = await app.firstWindow();
  observe(page);
  await page.waitForLoadState('domcontentloaded');
  const config = await page.evaluate(() => window.desktop.getBridgeConfig());
  pids.add(config.pid);
  assert.equal(config.hostMode, 'local');
  await page.evaluate(
    (path) => window.dispatchEvent(new CustomEvent('workspace-drop', { detail: path })),
    f.workingDir,
  );
  await page.locator('.folder').waitFor();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
  await page.waitForFunction(() => innerWidth === 1440 && innerHeight === 900);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.locator('.utilities button').first().click();
  const general = page.locator('.settingsBody[data-group=general]');
  await general.waitFor();
  assert.deepEqual(
    await general.locator('.prefCard > label').evaluateAll((labels) => labels.map((l) => l.firstChild?.textContent)),
    ['主题', '语言', '默认外部编辑器', '发送快捷键', '关闭窗口时'],
  );
  assert.equal(await general.locator('.hookSettings').count(), 0);
  await page.screenshot({ path: join(out, 'settings-general.png'), scale: 'css' });
  await page.keyboard.press('ControlOrMeta+k');
  await page.locator('.palette input').fill('远程与主机');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: '远程与主机', exact: true, pressed: true }).waitFor();
  await page.getByRole('button', { name: '添加常驻主机' }).waitFor();
  const card = page.locator('.sharingSettings');
  const toggle = card.getByRole('switch', { name: '启用远程访问' });
  const host = card.locator('[name=allowedHost]');
  const button = (name: string) => card.getByRole('button', { name, exact: true });
  await card.getByText('已关闭').waitFor();
  assert.equal(await toggle.isChecked(), false);
  assert.equal(await page.locator('.settingsBody form').count(), 0);
  assert.equal(await page.getByText('Webhook 通知', { exact: true }).count(), 0);
  await page.screenshot({ path: join(out, 'settings-remote.png'), scale: 'css' });
  await toggle.click();
  await host.waitFor();
  assert.equal(await host.inputValue(), dns);
  assert.equal(await button('生成配对码').count(), 0);
  await card.locator('[name=port]').fill(String(port));
  await host.fill('');
  assert(await button('保存并启用').isDisabled());
  await button('填入检测到的 Tailscale 域名').click();
  await new Promise<void>((resolve) => reserved.close(() => resolve()));
  await button('保存并启用').click();
  await card.getByText('HTTPS 转发已就绪').waitFor();
  await page.getByText('Webhook 通知', { exact: true }).waitFor();
  await button('生成配对码').click();
  const qr = card.locator('.pairTicket > svg');
  await qr.waitFor();
  const code = await card.locator('.pairTicket code').innerText();
  assert(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){2}$/.test(code));
  assert.equal(await card.locator('.shareGuide code').first().innerText(), url);
  assert(!(await qr.evaluate((el) => el.outerHTML)).includes(code));
  mobileServer = await chromium.launchServer({
    args: ['--no-proxy-server', '--host-resolver-rules=MAP ' + dns + ' 127.0.0.1:' + httpsPort],
  });
  pids.add(mobileServer.process().pid!);
  const browser = await chromium.connect(mobileServer.wsEndpoint());
  const phone = await browser.newPage({
    ignoreHTTPSErrors: true,
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  });
  observe(phone);
  const shell = await phone.goto(url);
  assert(shell && shell.ok());
  assert.match(shell.headers()['content-security-policy'], /nonce-/);
  assert.equal(phone.url(), url);
  await phone.fill('[name=code]', code);
  await phone.fill('[name=deviceName]', 'iPhone · Safari');
  const sse = phone.waitForResponse((r) => r.url().includes('/api/events?') && r.status() === 200);
  await phone.locator('form button.primary').click();
  await sse;
  await phone.locator('.stageActions button').first().click();
  await phone.locator('.folder').waitFor();
  assert.equal(await phone.locator('.folder').getAttribute('title'), f.workingDir);
  assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  assert.equal(await phone.locator('.sharingSettings').count(), 0);
  await card.getByText('iPhone · Safari').waitFor();
  await phone.screenshot({ path: join(out, 'phone-connected.png') });
  assert(streams > 0);
  const cookies = await phone.context().cookies();
  assert(cookies.some((c) => c.name === 'sp_session' && c.httpOnly && c.secure));
  // The displayed code has already been consumed; screenshots never contain a usable credential.
  for (const [w, h, theme] of [
    [1440, 900, 'light'],
    [1440, 900, 'dark'],
    [390, 844, 'light'],
  ] as const) {
    await app.evaluate(
      ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
      [w, h],
    );
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [w, h]);
    await page.emulateMedia({ colorScheme: theme });
    await card.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(250);
    const metrics = await card.evaluate((el) => ({
      fields: Array.from(el.querySelectorAll('form input, form .choice'), (field) => {
        const r = field.getBoundingClientRect();
        return [r.left, r.right, r.height];
      }),
      overflow: Math.max(
        document.documentElement.scrollWidth - innerWidth,
        el.scrollWidth - el.clientWidth,
        ...Array.from(
          el.querySelectorAll('form,.pairTicket,.shareGuide,.hookRow'),
          (n) => n.scrollWidth - n.clientWidth,
        ),
      ),
    }));
    assert.equal(metrics.overflow, 0);
    assert.equal(metrics.fields.length, 3);
    assert(metrics.fields.every((r) => r[2] === 42 && String(r) === String(metrics.fields[0])));
    const name = 'remote-' + w + '-' + theme;
    console.log({ name, ...metrics });
    if (w === 390) await page.screenshot({ path: join(out, name + '-controls.png'), scale: 'css' });
    await card.locator('.hookRow').evaluate((el) => el.scrollIntoView({ block: 'nearest' }));
    await page.waitForTimeout(180);
    for (const el of [qr, card.locator('.hookRow')]) {
      const box = await el.boundingBox();
      assert(box && box.y >= 0 && box.y + box.height <= h + 1);
    }
    await page.screenshot({ path: join(out, name + '.png'), scale: 'css' });
    if (w === 1440 && theme === 'light') await qr.screenshot({ path: join(out, 'qr.png') });
  }
  revoked = true;
  const start = performance.now();
  await button('吊销').click();
  await phone.locator('input[name=code]').waitFor({ timeout: 3000 });
  const revokeMs = Math.round(performance.now() - start);
  assert(revokeMs < 1000);
  assert.equal(phone.url(), url);
  await card.getByText('暂无已配对设备').waitFor();
  await toggle.click();
  await card.getByText('已关闭').waitFor();
  assert.equal(await page.getByText('Webhook 通知', { exact: true }).count(), 0);
  assert.equal(await host.count(), 0);
  await assert.rejects(fetch('http://127.0.0.1:' + port + '/api/state'));
  assert(await page.evaluate(async () => (await fetch('/api/health')).ok));
  assert.deepEqual(failures, []);
  console.log({ revokeMs, streams, rendererErrors: 0, mobileOverflow: 0, closed: true });
} finally {
  clearInterval(timer);
  reserved.close();
  proxy.close();
  proxy.closeAllConnections();
  await mobileServer?.close();
  await app.close();
  assert(!existsSync(join(f.root, 'desktop-runtime.json')));
  await wait(500);
  for (const pid of pids) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  console.log({ confirmedESRCH: [...pids], residual: 0 });
}
