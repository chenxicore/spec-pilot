// After desktop:build: node --import tsx test/mobile.ts (from packages/orchestrator).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:https';
import { join } from 'node:path';
import { chromium, devices, webkit } from 'playwright';
import { fixture } from '../../core-runtime/test/fixture';
import { startBridge } from '../src/index';
import { SESSION_COOKIE_NAME } from '../src/remote-boundary';
import { seed } from './repository';

const f = fixture();
const output = process.env.MOBILE_EVIDENCE || f.base;
mkdirSync(output, { recursive: true });
const key = join(f.base, 'key.pem'), cert = join(f.base, 'cert.pem');
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert,
  '-subj', '/CN=127.0.0.1', '-days', '1'], { stdio: 'ignore' });
process.env.HOME = f.base;
process.env.PATH = f.base + ':/usr/bin:/bin';
process.env.CODEX_HOME = join(f.base, 'codex-config');
mkdirSync(process.env.CODEX_HOME);
const bridge = await startBridge({ mode: 'remote', directory: f.root, port: 0, trustedProxies: ['127.0.0.1'] });
const host = '127.0.0.1', port = bridge.config.port;
const proxy = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
  const upstream = request({ host, port, method: req.method, path: req.url,
    headers: { ...req.headers, 'x-forwarded-proto': 'https', 'x-forwarded-for': '192.0.2.1' },
  }, response => {
    res.writeHead(response.statusCode!, response.headers);
    if (response.headers['content-type'] === 'text/event-stream') res.flushHeaders();
    response.pipe(res);
  });
  upstream.on('error', () => res.destroy());
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
});
try {
  proxy.listen(0, host);
  await once(proxy, 'listening');
  const address = proxy.address();
  assert(address && typeof address !== 'string');
  for (const name of ['alpha', 'beta']) {
    const dir = join(f.base, name);
    mkdirSync(dir);
    mkdirSync(join(dir, '.mock'));
    writeFileSync(join(dir, 'fixture-behavior.json'), JSON.stringify({ interaction: 'command', dataDirectory: '.mock' }));
    seed(dir, 'fixture-behavior.json');
    writeFileSync(join(dir, '.git/info/exclude'), '.mock/\n');
    bridge.addWorkspace(dir);
  }
  for (const name of ['iphone-http', 'iphone-https', 'pixel', 'compact']) {
    const iphone = name.startsWith('iphone'), tls = name.endsWith('https');
    const browser = await (iphone ? webkit : chromium).launch();
    try {
      const page = await browser.newPage({
        ...devices[iphone ? 'iPhone 15 Pro' : 'Pixel 7'],
        ...(name === 'compact' ? { viewport: { width: 320, height: 700 } } : {}),
        ignoreHTTPSErrors: tls, locale: 'zh-CN',
      });
      page.setDefaultTimeout(10000);
      const errors: string[] = [];
      page.on('pageerror', e => errors.push(e.name));
      page.on('console', message => {
        if (message.type() === 'error') errors.push('console.error');
      });
      const find = (selector: string) => page.locator(selector);
      const tap = (selector: string) => find(selector).tap();
      const shot = (step: string) => page.screenshot({ path: join(output, name + '-' + step + '.png') });
      const drawer = 'main > nav', results = '.results:not([hidden])';
      const menu = '.center .stageActions button:first-child';
      const check = async (step: string, targets?: string) => {
        const metrics = await page.evaluate(() => ({
          width: innerWidth,
          overflow: document.documentElement.scrollWidth - innerWidth,
          small: [...document.querySelectorAll('input,textarea,select,[contenteditable=true]')]
            .filter(el => el.getClientRects().length && parseFloat(getComputedStyle(el).fontSize) < 16).length,
          overlap: !!document.querySelector('main > nav') && !!document.querySelector('.results:not([hidden])'),
        }));
        console.log(name, step, JSON.stringify(metrics));
        assert.equal(metrics.overflow, 0);
        assert.equal(metrics.small, 0);
        assert(!metrics.overlap);
        if (targets) {
          const heights = await find(targets).evaluateAll(items => items.filter(el => el.getClientRects().length)
            .map(el => el.getBoundingClientRect().height));
          console.log(name, step, 'min height', Math.min(...heights));
          assert(heights.length && Math.min(...heights) >= 32, step + ': ' + heights);
        }
      };
      try {
        await page.goto((tls ? 'https://' + host + ':' + address.port : 'http://' + host + ':' + port) + '/pair');
        await find('[name=code]').waitFor();
        await check('pair');
        await page.getByText(/设置 → 远程与主机/).waitFor();
        await find('[name=code]').fill(bridge.createPairingCode({ scope: 'admin' }).code);
        await find('[name=deviceName]').fill(name);
        // Wait for workspace hydration before exercising a full WebKit reload.
        const ready = ['settings/', 'skills/'].map(path =>
          page.waitForResponse(r => new URL(r.url()).pathname.startsWith('/api/' + path)));
        await tap('.pairPage .primary');
        await find(menu).waitFor();
        const session = async () => (await page.context().cookies()).find(c => c.name === SESSION_COOKIE_NAME);
        const cookie = await session();
        assert(cookie?.httpOnly && cookie.secure === tls && cookie.sameSite === 'Lax');
        await find('.compose .turnPicker > button > span').filter({ hasText: 'Codex' }).waitFor();
        for (const response of await Promise.all(ready)) {
          assert(response.ok());
          await response.finished();
        }
        await page.reload();
        await find(menu).waitFor();
        assert((await session())?.value === cookie.value);
        await tap(menu);
        assert(!await find('nav .utilities kbd').isVisible());
        await check('drawer');
        await shot('drawer');
        await tap('nav .utilities button:first-child');
        await find('.backToApp').waitFor();
        assert.equal(await find(drawer).count(), 0);
        await find('.settingsBody[data-group=general]').waitFor();
        assert.equal(await find('.hookSettings').count(), 0);
        await tap('.groups [data-group=remote]');
        await page.getByText('Webhook 通知', { exact: true }).waitFor();
        assert.equal(await find('.hostManager, .sharingSettings').count(), 0);
        await check('remote');
        for (const [tab, buttons] of [['agents', '.catalogTools button, .catalogTools input'], ['skills', '.skillPick, .skillSwitch']]) {
          await tap('.groups [data-group=' + tab + ']');
          await find(buttons).first().waitFor();
          await check(tab, buttons);
        }
        await tap('.groups [data-group=playbooks]');
        if (name === 'iphone-http') {
          await find('.bookAside').waitFor();
          assert.equal(await find('.bookAside').evaluate(el => getComputedStyle(el).textWrap), 'balance');
          await find('.bookAside').scrollIntoViewIfNeeded();
          await shot('teams');
          await find('.bookTemplates button').first().tap();
          const role = find('.member .bookKind').first();
          await role.locator('[aria-haspopup]').tap();
          const choices = role.getByRole('option');
          await choices.first().waitFor();
          assert.equal(await choices.count(), 3);
          await choices.filter({ hasText: '仅调研' }).tap();
          await find('.member .bookKind[data-kind="research"]').waitFor();
          assert.equal(await find('.bookPolicies [role=switch]').count(), 2);
          await tap('.bookHead > button:first-child');
        }
        await find('.bookGrid button[aria-label^="配置 · "]').first().waitFor();
        await check('teams');
        await tap('.backToApp');
        await find(menu).waitFor();
        assert.equal(await find(drawer).count(), 0);
        await tap(menu);
        await tap('nav header button:first-child');
        await tap(menu);
        await page.touchscreen.tap(page.viewportSize()!.width - 12, 160);
        await find(drawer).waitFor({ state: 'detached' });
        await tap(menu);
        const next = find('nav .folder[aria-pressed=false]').first();
        const workspace = (await next.innerText()).trim();
        await next.tap();
        await find(drawer).waitFor({ state: 'detached' });
        await tap(menu);
        assert.equal((await find('nav .folder[aria-pressed=true]').innerText()).trim(), workspace);
        await tap('nav header .end');
        await find(drawer).waitFor({ state: 'detached' });
        const label = find('.compose .turnPicker > button > span').filter({ hasText: 'Codex' });
        await label.waitFor();
        const gap = await label.evaluate(span => {
          const icon = span.previousElementSibling!.getBoundingClientRect();
          const box = span.getBoundingClientRect();
          return { gap: box.left - icon.right, width: box.width, text: span.scrollWidth };
        });
        console.log(name, gap);
        await shot('chat');
        assert(gap.gap >= 0 && gap.gap <= 8 && gap.width + 1 >= gap.text);
        const send = await find('.compose .bar > .end').boundingBox();
        const picker = await label.boundingBox();
        assert(send && picker && Math.abs(send.y - picker.y) < 16, 'toolbar wrapped');
        await check('chat');

        assert(['alpha', 'beta'].includes(workspace));
        const file = join(f.base, workspace, 'controlled.txt');
        const composer = find('.compose textarea');
        const approval = find('.decision .primary');
        const start = async (prompt: string) => {
          await composer.fill(prompt);
          await tap('.compose [aria-label="发送"]');
          await approval.waitFor();
          assert(!await find(results).count());
        };
        const chat = async (step: string) => {
          const turn = find('.turn').last();
          await turn.locator('.replyFooter').waitFor();
          const reply = turn.locator('.prose').filter({ hasText: 'DECISION_accept' });
          await reply.waitFor();
          assert.equal(readFileSync(file, 'utf8'), 'approved');
          assert(!await find(results).count() && !await find(drawer).count());
          for (const el of [reply, composer]) {
            assert(await el.evaluate(node => {
              const box = node.getBoundingClientRect();
              return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
            }), step + ': chat covered');
          }
          await check(step);
        };
        writeFileSync(file, 'before');
        await start('Approve a file change');
        await page.reload();
        await approval.waitFor();
        await check('approval-reconnect');
        assert(!await find(results).count());
        await shot('approval');
        await approval.tap();
        await chat('reply');
        await shot('reply');
        await page.reload();
        await chat('reply-reconnect');
        if (name === 'pixel') {
          const viewport = page.viewportSize()!;
          await page.setViewportSize({ ...viewport, width: 821 });
          await find(results).waitFor();
          await page.setViewportSize({ ...viewport, width: 820 });
          await find(results).waitFor({ state: 'hidden' });
          await page.setViewportSize(viewport);
        }
        const tab = async (title: string) => {
          const selected = find('.workspaceTab.selected [role=tab]');
          const label = selected.locator('span');
          await label.waitFor();
          assert.equal(await label.innerText(), title);
          const size = await label.evaluate(el => [el.clientWidth, el.scrollWidth]);
          console.log(name, title, size);
          assert(size[0] > 0 && size[0] >= size[1], title + ' truncated');
          await check(title, '.tabBar button');
        };
        await tap('.center [aria-label="结果"]');
        await find('.workspaceTab.selected .changeCount').waitFor();
        assert.equal(await find('.workspaceTab.selected .changeCount').innerText(), '1');
        await tab('变更');
        const add = find('.diff .add').first();
        await add.waitFor();
        assert.equal(await add.getAttribute('aria-label'), '批注第 1 行');
        assert(await add.evaluate(el => Number(getComputedStyle(el).opacity) > 0));
        await shot('diff');
        await add.tap();
        await find('.diff input').fill('说明');
        await check('comment', '.tabBar button');
        await tap('.tabBar .addTab');
        await tap('[data-tool=files]');
        await tab('文件');
        await shot('files');
        await tap('.tabBar .end button:first-child');
        await tap('.tabBar .stageActions button:first-child');
        await find(drawer).waitFor();
        assert(!await find(results).count());
        // The backdrop blocks pointer events to the underlying header.
        await page.keyboard.press('Control+Backslash');
        await find(results).waitFor();
        assert(!await find(drawer).count());
        await tap('.tabBar .end button:last-child');
        writeFileSync(file, 'another edit');
        await start('Change the file again');
        await approval.tap();
        await chat('reply-after-close');
        await start('Stop before approval');
        await tap('.compose .stopTurn');
        await find('.stoppedTurn').waitFor();
        assert(!await approval.count() && !await find(results).count());
        await check('stopped');
        await shot('stopped');
        await tap(menu);
        await tap('nav .utilities button:last-child');
        await find('[name=code]').waitFor();
        assert(!await session());
        assert.deepEqual(errors, []);
        console.log(name, 'PASS');
      } catch (error) {
        console.log(name, 'errors', errors);
        await shot('failed');
        throw error;
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  const closed = once(proxy, 'close');
  proxy.close();
  proxy.closeAllConnections();
  await Promise.all([closed, bridge.close()]);
}
