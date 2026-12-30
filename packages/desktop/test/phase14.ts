import { writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import assert from 'node:assert/strict';
import type { Page, ElectronApplication } from 'playwright';
import { zh } from '../../ui/src/i18n';
export async function phase14(app: ElectronApplication, page: Page, f: { base: string; workingDir: string }) {
  page.setDefaultTimeout(20000);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  async function theme(dark: boolean) {
    await page.keyboard.press((process.platform === 'darwin' ? 'Meta' : 'Control') + '+k');
    await page.locator('.palette input').fill(dark ? zh.dark : zh.light);
    await page.keyboard.press('Enter');
    await page.waitForFunction(
      (d) => document.documentElement.style.colorScheme === d,
      dark ? 'dark' : 'light',
    );
  }
  async function size(narrow = false) {
    const wh = narrow ? [390, 844] : [1440, 900];
    await app.evaluate(
      ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
      wh,
    );
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, wh);
  }
  async function shot(name: string) {
    await page.waitForTimeout(210);
    const overflow = await page.evaluate(() =>
      Math.max(
        document.documentElement.scrollWidth - innerWidth,
        ...Array.from(
          document.querySelectorAll(
            '.center,.empty,.stream,.streamInner,.turn,.stepLog,.compose,.turnQueue,.queueItem,.draftNotice,.replyFooter,.messageTools,.bar,.permissionChoice,.permissionChoice .menu,header',
          ),
          (el) => el.scrollWidth - el.clientWidth,
        ),
      ),
    );
    if (await page.locator('.headerProject').count()) {
      assert(await page.locator('.headerTitle').evaluate((el) => {
        const badge = el.querySelector('small')!.getBoundingClientRect();
        const actions = el.nextElementSibling!.getBoundingClientRect();
        return badge.width > 0 && badge.right <= el.getBoundingClientRect().right &&
          el.getBoundingClientRect().right <= actions.left && actions.right <= innerWidth;
      }));
    }
    const layout = await page.evaluate(() => {
      const [center, stream, inner, footer] = ['.center', '.stream', '.streamInner', '.center > footer'].map(
        (selector) => document.querySelector(selector)!.getBoundingClientRect(),
      );
      const empty = document.querySelector('.empty')?.getBoundingClientRect();
      const divider = document.querySelector('.center + .split')?.getBoundingClientRect();
      return {
        right: stream.right,
        divider: !!divider?.width,
        edge: divider?.width ? (divider.left + divider.right) / 2 : innerWidth,
        alignment: Math.max(
          Math.abs(stream.left - center.left),
          Math.abs(stream.right - center.right),
          Math.abs(inner.left - footer.left),
          Math.abs(inner.right - footer.right),
          Math.abs(inner.left + inner.right - center.left - center.right) / 2,
          empty ? Math.abs(empty.top + empty.bottom - stream.top - stream.bottom) / 2 : 0,
        ),
      };
    });
    console.log(name, layout);
    assert(layout.alignment < 1);
    assert(Math.abs(layout.right - layout.edge) <= 1);
    const path = join(f.base, name + '.png');
    const image = await app.evaluate(async ({ BrowserWindow }) => {
      const shot = await BrowserWindow.getAllWindows()[0].capturePage();
      if (shot.isEmpty()) throw Error('Missing capture');
      return shot.toPNG().toString('base64');
    });
    writeFileSync(path, Buffer.from(image, 'base64'));
    console.log({ path, overflow });
    assert.equal(overflow, 0);
  }
  await size();
  const icon = await app.evaluate(
    ({ app, nativeImage }, path) => {
      const image = nativeImage.createFromPath(path);
      return { name: app.getName(), empty: image.isEmpty(), ...image.getSize() };
    },
    fileURLToPath(new URL('../assets/SpecPilot.png', import.meta.url)),
  );
  console.log({ icon });
  assert.deepEqual(icon, { name: 'SpecPilot', empty: false, width: 512, height: 512 });
  await page.getByText(zh.openAWorkspace, { exact: true }).waitFor();
  const mark = page.locator('.empty img.welcomeMark');
  await mark.waitFor();
  assert.deepEqual(
    await mark.evaluate(async (img: HTMLImageElement) => {
      await img.decode();
      return [img.src.startsWith('data:image/svg+xml'), img.width, img.height];
    }),
    [true, 48, 48],
  );
  await theme(false);
  await shot('welcome-light');
  await theme(true);
  await shot('welcome-dark');
  await theme(false);
  await size(true);
  await shot('welcome-narrow');
  await size();
  await page.evaluate(
    (path) => window.dispatchEvent(new CustomEvent('workspace-drop', { detail: path })),
    f.workingDir,
  );
  await page.locator('.folder').waitFor();
  await button(zh.collapseSidebar).click();
  await page.locator('nav').waitFor({ state: 'hidden' });
  const project = page.locator('.headerProject');
  assert.equal(await project.innerText(), basename(f.workingDir));
  assert.equal(await project.getAttribute('title'), f.workingDir);
  await button(zh.expandSidebar).click();
  await mark.waitFor();
  const input = page.locator('.compose textarea'),
    end = page.locator('.compose .end button');
  const submit = button(zh.send),
    stop = button(zh.stop);
  const prompt = '了解一下当前项目';
  const revision = prompt + '，重点梳理前后端模块边界和启动入口';
  const send = async (text: string) => {
    await input.fill(text);
    await page.waitForFunction(() => document.querySelector('.compose .end button:enabled'));
    await input.press('Enter');
  };
  const expectFocus = async (text: string) =>
    page.waitForFunction((value) => {
      const textarea = document.querySelector<HTMLTextAreaElement>('.compose textarea')!;
      return textarea === document.activeElement && !textarea.disabled && textarea.value === value;
    }, text);
  const done = async (count: number) =>
    page.waitForFunction(
      (n) =>
        document.querySelectorAll('.turn').length === n &&
        document.querySelectorAll('.replyFooter').length === n - 1,
      count,
    );
  await submit.waitFor();
  assert(await submit.isDisabled());
  await button('Agent').click();
  await page.locator('.turnPanel [data-provider="codex"]').click();
  await page.keyboard.press('Escape');
  assert.match(await button('Agent').innerText(), /Codex/);
  const permissions = button(zh.permission);
  const modes = page.locator('.permissionChoice [role=option]');
  await permissions.filter({ hasText: zh.managedPermission }).waitFor();
  assert.equal(await permissions.innerText(), zh.managedPermission);
  await permissions.click();
  assert.equal(await modes.count(), 3);
  assert(await modes.last().isDisabled() && await modes.nth(1).isEnabled());
  await modes.nth(1).click();
  await input.fill('只读 auth');
  assert(await permissions.isEnabled());
  assert.equal(await permissions.innerText(), zh.managedPermission);
  await input.fill('');
  await permissions.click();
  await modes.first().click();
  assert.equal(await permissions.innerText(), zh.defaultPermission);
  await button(zh.isolation).click();
  await page.getByRole('option', { name: zh.isolated, exact: true }).click();
  await permissions.click();
  await modes.nth(1).click();
  assert.equal(await permissions.innerText(), zh.managedPermission);
  for (const [name, dark, narrow] of [
    ['permissions-light', false, false], ['permissions-dark', true, false], ['permissions-narrow', false, true],
  ] as const) {
    await theme(dark);
    await size(narrow);
    await permissions.click();
    await modes.last().waitFor();
    assert(await modes.last().isDisabled() && await modes.nth(1).isEnabled());
    assert(await page.locator('.permissionChoice .menu').evaluate((el) => {
      const box = el.getBoundingClientRect();
      return box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
    }));
    await shot(name);
    await page.keyboard.press('Escape');
  }
  await size();
  await button(zh.isolation).click();
  await page.getByRole('option', { name: zh.direct, exact: true }).click();
  assert.equal(await permissions.innerText(), zh.managedPermission);
  await permissions.click();
  await modes.first().click();
  await input.fill('只读分析');
  assert.equal(await permissions.innerText(), zh.defaultPermission);
  assert(await permissions.isEnabled());
  await send(prompt);
  const expand = button(zh.allSteps.replace('{n}', '6'));
  await expand.waitFor();
  assert.equal(await page.locator('.liveAgent strong').innerText(), 'Codex');
  const rows = page.locator('.stepRows > div');
  assert.equal(await rows.count(), 5);
  await expand.click();
  assert.equal(await rows.count(), 6);
  assert.equal(await rows.first().innerText(), '我会先检查项目结构');
  await button(zh.latestSteps).click();
  assert.equal(await rows.count(), 5);
  await stop.waitFor();
  assert.equal(await end.count(), 1);
  assert.equal(await page.locator('.rail').count(), 0);
  const visibleSteps = await rows.allInnerTexts();
  assert.equal(visibleSteps.filter((s) => s.includes('rg scripts package.json')).length, 1);
  assert.equal(visibleSteps.filter((s) => s.includes('docs/architecture.md')).length, 1);
  assert(!/commandExecution|fileChange|private-patch/.test(visibleSteps.join(' ')));
  assert(await permissions.isDisabled());
  await shot('running');
  await theme(true);
  await shot('tools-dark');
  await theme(false);
  await size(true);
  await shot('tools-narrow');
  await size();
  await input.fill('插话测试');
  assert.equal(await end.count(), 2);
  assert(await submit.isEnabled());
  const queue = page.locator('.turnQueue');
  const queued = queue.locator('.queueItem');
  const sent: string[] = [];
  page.on('request', (req) => {
    if (req.url().endsWith('/turns') && req.method() === 'POST') sent.push(req.postDataJSON().text);
  });
  await input.press('Enter');
  await queued.first().waitFor();
  await queued.first().getByText(zh.edit).click();
  await expectFocus('插话测试');
  await submit.click();
  await queued.first().getByText(zh.delete).click();
  assert.equal(await queued.count(), 0);
  await send('再梳理一下工作区与隔离分支的关系。');
  await send('最后列出启动开发环境的步骤。');
  assert.equal(await queued.count(), 2);
  await page.mouse.move(5, 5);
  await shot('queue-light');
  await theme(true);
  await shot('queue-dark');
  await theme(false);
  await size(true);
  await shot('queue-narrow');
  await size();
  assert.deepEqual(sent, []);
  await stop.click();
  await page.getByText(zh.restoreText).waitFor();
  await queue.getByText(zh.queuePaused, { exact: false }).waitFor();
  assert.equal(await queued.count(), 2);
  assert.deepEqual(sent, []);
  await expectFocus(prompt);
  await queue.getByText(zh.queueClear).click();
  await input.focus();
  await expectFocus(prompt);
  assert.equal(await end.count(), 1);
  assert.equal(await page.locator('.rail').count(), 0);
  const original = page.locator('.userMessage').first();
  await original.locator('.user').hover();
  await shot('restored');
  await send(revision);
  await done(2);
  assert.equal(await page.locator('.draftNotice').count(), 0);
  const reply = page.locator('.turn').last();
  assert.equal(await reply.locator('.codeTitle span').innerText(), 'bash');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].focus());
  await reply.locator('.codeTitle button').click();
  await reply.locator('.codeTitle').getByText(zh.copiedCommand).waitFor();
  assert.equal(
    await app.evaluate(({ clipboard }) => clipboard.readText()),
    'corepack pnpm run desktop:build',
  );
  await reply.locator('.replyFooter .copyText').click();
  await reply.locator('.replyFooter').getByText(zh.copiedCommand).waitFor();
  assert.match(await app.evaluate(({ clipboard }) => clipboard.readText()), /Monorepo/);
  await original.locator('.user').hover();
  await original.locator('.copyText').click();
  await original.getByText(zh.copiedCommand).waitFor();
  assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), prompt);
  await input.fill('Keep this draft');
  await original.locator('.user').hover();
  await original.getByText(zh.edit).click();
  const editor = original.locator('.inlineEdit textarea');
  assert.equal(await editor.inputValue(), prompt);
  assert.ok(await editor.evaluate((el: HTMLTextAreaElement) => el === document.activeElement && el.selectionStart === el.value.length));
  await editor.fill('Do not send');
  assert.equal(await page.locator('.draftNotice').count(), 0);
  await editor.press('Escape');
  await editor.waitFor({ state: 'detached' });
  assert.equal(await input.inputValue(), 'Keep this draft');
  assert.equal(await original.locator('.user').innerText(), prompt);
  await input.fill('');
  await reply.locator('summary').click();
  await reply.locator('.stepRows').waitFor();
  assert.equal(await reply.locator('.liveAgent strong').innerText(), 'Codex');
  assert.equal(await reply.locator('.stepRows > div').count(), 6);
  await reply.locator('summary').click();
  const retry = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/turns'));
  await page.locator('.replyFooter').getByText(zh.retry).click();
  assert.equal((await retry).postDataJSON().text, revision);
  await done(3);
  await page.mouse.move(10, 10);
  await page.locator('.replyFooter').getByText(zh.copiedCommand).waitFor({ state: 'detached' });
  await shot('complete');
  const panel = button(zh.results);
  if ((await panel.getAttribute('aria-pressed')) !== 'true') await panel.click();
  await page.locator('.center + .split').waitFor();
  await shot('scroll-panel');
  await panel.click();
  await page.locator('.center + .split').waitFor({ state: 'detached' });
  const stream = page.locator('.stream');
  const bounds = await stream.evaluate((el) => {
    el.scrollTop = 0;
    const { left, right, top, height } = el.getBoundingClientRect();
    const inner = el.querySelector('.streamInner')!.getBoundingClientRect();
    return { left: (left + inner.left) / 2, right: (inner.right + right) / 2, y: top + height / 2 };
  });
  await page.mouse.move(bounds.left, bounds.y);
  await page.mouse.wheel(0, 150);
  await page.waitForFunction(() => document.querySelector('.stream')!.scrollTop > 0);
  const scrolled = await stream.evaluate((el) => el.scrollTop);
  await page.mouse.move(bounds.right, bounds.y);
  await page.mouse.wheel(0, -60);
  await page.waitForFunction((y) => document.querySelector('.stream')!.scrollTop < y, scrolled);
  await shot('scroll-light');
  await size(true);
  await stream.evaluate((el) => (el.scrollTop = el.scrollHeight / 2));
  await shot('scroll-narrow');
  await size();
  await theme(true);
  await shot('dark');
  await size(true);
  await page.locator('.stream').evaluate((el) => (el.scrollTop = el.scrollHeight));
  await shot('narrow');
  await size();
  const resend = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/turns'));
  await page.locator('.stoppedTurn button').click();
  assert.equal((await resend).postDataJSON().text, prompt);
  await stop.waitFor();
  await input.fill('我的新草稿');
  await stop.click();
  await expectFocus('我的新草稿');
  await send(prompt + '，请先给一段摘要');
  await page.locator('.turn').last().getByText('部分正文', { exact: false }).waitFor();
  await stop.click();
  await expectFocus('');
  assert.equal(await page.locator('.draftNotice').count(), 0);
  assert.equal(await page.locator('.turn').last().locator('.stoppedTurn').count(), 0);
  console.log({ partialReplyRetained: true });
  await theme(false);
  await send('队列演示：按顺序执行');
  await stop.waitFor();
  await send('队列演示：第一项');
  await send('队列演示：第二项');
  assert.equal(await queued.count(), 2);
  await input.fill('未发送的下一条草稿');
  await queue.waitFor({ state: 'detached' });
  await stop.waitFor({ state: 'detached' });
  assert.deepEqual(sent.slice(-3), ['队列演示：按顺序执行', '队列演示：第一项', '队列演示：第二项']);
  assert.equal(await input.inputValue(), '未发送的下一条草稿');
  await send('队列演示失败');
  await stop.waitFor();
  await send('失败时留在队列');
  await queue.getByText(zh.queuePaused, { exact: false }).waitFor();
  assert.equal(sent.at(-1), '队列演示失败');
  await queue.getByText(zh.send, { exact: true }).click();
  await queue.waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.querySelector('.turn:last-child .replyFooter'));
  assert.equal(sent.at(-1), '失败时留在队列');
  await send('edit probe');
  await stop.waitFor();
  await send('审批时留在队列');
  await queue.getByText(zh.queuePaused, { exact: false }).waitFor();
  assert.equal(sent.at(-1), 'edit probe');
  await stop.click();
  await stop.waitFor({ state: 'detached' });
  await queue.getByText(zh.queueClear).click();
  await send(prompt);
  await stop.waitFor();
  await send('优先处理入口');
  const steer = page.waitForResponse((res) => res.url().endsWith('/steer'));
  await queued.getByText(zh.queueSteer).click();
  assert.equal((await steer).status(), 200);
  await queue.waitFor({ state: 'detached' });
  assert.equal(sent.at(-1), prompt);
  await stop.click();
  await stop.waitFor({ state: 'detached' });
  console.log({ fifo: true, pauseOnCancelFailureApproval: true, explicitSteer: true });
  console.log({ singleStop: true, restore: true, retry: true, copy: true, edit: true, draftPreserved: true });
}
