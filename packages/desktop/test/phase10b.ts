import { join } from 'node:path';

import assert from 'node:assert/strict';
import type { Page, ElectronApplication } from 'playwright';
import { zh } from '../../ui/src/i18n';
export async function phase10b(
  app: ElectronApplication,
  page: Page,
  f: { base: string; workingDir: string },
) {
  page.setDefaultTimeout(20000);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const state = () => page.evaluate(async () => (await fetch('/api/state')).json());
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
            '.center,.stream,.compose,.memoryCard,.memoryForm,.memoryItem,.compose .menu,.settingsContent,header',
          ),
          (el) => el.scrollWidth - el.clientWidth,
        ),
      ),
    );
    const path = join(f.base, name + '.png');
    await page.screenshot({ path, scale: 'css' });
    console.log({ path, overflow });
    assert.equal(overflow, 0);
  }
  await size();
  await page.evaluate(
    (path) => window.dispatchEvent(new CustomEvent('workspace-drop', { detail: path })),
    f.workingDir,
  );
  await page.locator('.folder').waitFor();
  await theme(false);
  await button('Agent').click();
  await page.getByRole('tab', { name: 'Codex', exact: true }).click();
  await page.keyboard.press('Escape');
  const send = async (s: string) => {
    await page.getByLabel(zh.message, { exact: true }).fill(s);
    await button(zh.send).click();
  };
  const first = '订单金额统一使用分',
    second = '订单金额统一使用元';
  const run = async (text: string, expected: string) => {
    await send(text);
    // This Playwright version treats a Promise predicate as truthy, even
    // when it resolves to false. Poll the actual terminal snapshot instead.
    const deadline = Date.now() + 20000;
    let node;
    do {
      node = (await state()).nodes.find((n: any) => n.prompt === text);
      if (node?.status === 'done' && node.reply && node.sessionId) break;
      await page.waitForTimeout(100);
    } while (Date.now() < deadline);
    assert.equal(node?.status, 'done', text);
    await page
      .getByText('Decision: ' + expected, { exact: true })
      .last()
      .waitFor();
    assert.equal(node.reply, 'Decision: ' + expected);
    assert(node.sessionId);
    console.log(text, node.reply, node.sessionId);
    return node;
  };
  const a = await run('记忆探针：' + first, 'none');
  const bookmark = button(zh.bookmark);
  await page.locator('.user').hover();
  await bookmark.click();
  const form = page.locator('.memoryForm');
  await form.getByLabel(zh.memoryText).fill(first);
  await shot('inline');
  await form.getByRole('button', { name: zh.saveSkill, exact: true }).click();
  await form.waitFor({ state: 'hidden' });
  await button(zh.newChat).click();
  await button('Agent').click();
  await page.getByRole('tab', { name: 'Codex', exact: true }).click();
  await page.keyboard.press('Escape');
  const b = await run('记忆探针：检查格式', first);
  assert.notEqual(a.graphId, b.graphId);
  const manage = async () => {
    await button(zh.settings).click();
    await button(zh.orchestration).click();
    await page.locator('.memoryCard').waitFor();
  };
  await manage();
  await button(zh.memoryEdit).click();
  const replace = page.locator('.memoryItem .memoryForm');
  await replace.getByLabel(zh.memoryText).fill(second);
  await replace.getByRole('button', { name: zh.saveSkill, exact: true }).click();
  await page.locator('.memorySummary').filter({ hasText: second }).first().waitFor();
  await button(zh.backToApp).click();
  const c = await run('记忆探针：检查替代', second);
  assert.notEqual(b.sessionId, c.sessionId);
  await manage();
  // 12A retires the preset surface, not the v10 API or existing records.
  assert.equal(await page.getByText(zh.presetTitle).count(), 0);
  const endpoint = '/api/workspaces/' + (await state()).workspaces[0].id + '/presets';
  const config = {
    name: '接口协作',
    hint: '先核对字段类型',
    provider: 'codex',
    orchestrationMode: 'coordinated',
    isolation: 'worktree',
    skills: [],
  };
  const { id } = await page.evaluate(
    async ({ endpoint, config }) =>
      (
        await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(config),
        })
      ).json(),
    { endpoint, config },
  );
  assert.ok(id);
  await page
    .locator('.memoryCard')
    .first()
    .evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await shot('light');
  await button(zh.backToApp).click();
  await theme(true);
  await manage();
  await shot('dark');
  await size(true);
  await shot('narrow');
  await size();
  await button(zh.memoryRevoke).click();
  await button(zh.confirmRevoke).click();
  await button(zh.memoryRevoke).waitFor({ state: 'hidden' });
  await button(zh.backToApp).click();
  const d = await run('记忆探针：检查撤销', 'none');
  assert.notEqual(c.sessionId, d.sessionId);
  await manage();
  await page.locator('.memoryCard details').waitFor();
  assert.equal(await page.locator('.memoryCard > .memoryItem').count(), 0);
  await button(zh.backToApp).click();
  assert.equal(await page.locator('.compose .menu button').filter({ hasText: zh.memoryManage }).count(), 0);
  assert.equal(await page.getByLabel(zh.applyPreset).count(), 0);
  assert.equal(await page.locator('.teamChip,.chosenPreset').count(), 0);
  assert.deepEqual(await page.evaluate(async (path) => (await fetch(path)).json(), endpoint), [
    { id, ...config },
  ]);
  assert.ok(
    await page.evaluate(async (path) => (await fetch(path, { method: 'DELETE' })).ok, endpoint + '/' + id),
  );
}
