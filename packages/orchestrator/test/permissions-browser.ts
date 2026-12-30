// After desktop:build. Only ephemeral Bridge and paired admin devices.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { chromium, webkit } from 'playwright';
import { fixture } from '../../core-runtime/test/fixture';
import { startBridge } from '../src/index';

const f = fixture();
const output = process.env.MOBILE_EVIDENCE || f.base;
mkdirSync(output, { recursive: true });
process.env.HOME = f.base;
process.env.PATH = f.path;
process.env.CODEX_HOME = join(f.base, 'config');
mkdirSync(process.env.CODEX_HOME);
const bridge = await startBridge({ mode: 'remote', directory: f.root, port: 0 });
try {
  bridge.addWorkspace(f.workingDir);
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch();
    try {
      for (const [width, height] of [[1440, 900], [390, 844], [320, 700]]) {
        const name = engine.name() + '-' + width;
        const touch = width < 500;
        const page = await browser.newPage({ viewport: { width, height }, hasTouch: touch, isMobile: touch, locale: 'zh-CN' });
        page.setDefaultTimeout(10000);
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.name));
        page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
        const tap = (selector: string) => touch ? page.locator(selector).tap() : page.locator(selector).click();
        await page.goto('http://127.0.0.1:' + bridge.config.port + '/pair');
        await page.locator('[name=code]').fill(bridge.createPairingCode({ scope: 'admin' }).code);
        await page.locator('[name=deviceName]').fill(name);
        const ready = page.waitForResponse(r => new URL(r.url()).pathname.startsWith('/api/settings/'));
        await tap('.pairPage .primary');
        assert((await ready).ok());
        const trigger = '.compose .permissionChoice > button';
        const options = '.compose .permissionChoice [role=option]';
        await page.locator(trigger).filter({ hasText: '帮我批准' }).waitFor();
        for (const [value, label] of [['managed', '帮我批准'], ['workspace-write', '请求批准']]) {
          await tap(trigger);
          const selected = page.locator(options + '[aria-selected=true]');
          await selected.waitFor();
          assert.equal(await selected.getAttribute('data-value'), value);
          assert((await selected.innerText()).includes(label));
          const rows = page.locator(options);
          assert.equal(await rows.count(), 3);
          assert((await rows.nth(0).innerText()).includes('编辑文件、执行命令和访问外部资源时始终询问'));
          assert((await rows.nth(1).innerText()).includes('仅对检测到的风险操作请求批准'));
          assert(await rows.nth(2).isDisabled());
          assert((await rows.nth(2).innerText()).includes('暂未启用'));
          const metrics = await rows.evaluateAll(items => ({
            overflow: document.documentElement.scrollWidth - innerWidth,
            color: getComputedStyle(items[2]).color,
            clipped: items.some(item => {
              const r = item.getBoundingClientRect();
              return r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight ||
                [item, ...item.querySelectorAll('span,small')].some(el => el.scrollWidth > el.clientWidth + 1 ||
                  el.scrollHeight > el.clientHeight + 1);
            }),
          }));
          console.log(name, value, metrics);
          await page.screenshot({ path: join(output, name + '-' + value + '.png') });
          assert.equal(metrics.overflow, 0);
          assert(!metrics.clipped);
          assert.match(metrics.color, /^rgb\((182, 64, 18|255, 150, 105)\)$/);
          await tap(options + '[data-value="' + (value === 'managed' ? 'workspace-write' : 'managed') + '"]');
          await page.locator(trigger + '[aria-expanded=false]').waitFor();
        }
        assert((await page.locator(trigger).innerText()).includes('帮我批准'));
        assert.deepEqual(errors, []);
        await page.close();
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  await bridge.close();
}
