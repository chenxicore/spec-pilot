import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import assert from 'node:assert/strict';
import type { Page, ElectronApplication } from 'playwright';
import { zh } from '../../ui/src/i18n';
export async function phase13b(
  app: ElectronApplication,
  page: Page,
  f: { base: string; workingDir: string },
) {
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
            '.center,.settingsScroll,.settingsContent,.catalog,.catalogLine,.agentSheet,.installDrawer,.hostedCli,.pickerRail,.pickerList,.turnPanel,.levelList,header',
          ),
          (el) => el.scrollWidth - el.clientWidth,
        ),
      ),
    );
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
  await page.evaluate(
    (path) => window.dispatchEvent(new CustomEvent('workspace-drop', { detail: path })),
    f.workingDir,
  );
  await page.locator('.folder').waitFor();
  const terminal = page.locator('.center > header').getByRole('button', { name: zh.terminal, exact: true });
  const pi = page.locator('[data-agent=pi]');
  const picker = button('Agent'),
    rail = page.locator('.turnPanel [data-provider=pi]');
  const esc = () => page.keyboard.press('Escape');
  const settings = async () => {
    await button(zh.settings).click();
    await button(zh.agentsPage).click();
    await pi.waitFor();
  };
  const mode = async (name: string) => {
    const patched = page.waitForResponse(
      (r) => r.url().endsWith('/providers/pi') && r.request().method() === 'PATCH',
    );
    const target = pi.getByRole('button', { name, exact: true });
    await target.click();
    assert((await patched).ok());
    await pi.locator('.modeSwitch button[aria-pressed=true]').filter({ hasText: name }).waitFor();
  };
  for (const style of ['light', 'dark', 'narrow']) {
    const narrow = style === 'narrow';
    await theme(style === 'dark');
    await settings();
    await size(narrow);
    assert.equal(await pi.locator('.modeSwitch button').count(), 2);
    assert.equal(await page.locator('[data-agent=copilot] .modeSwitch').count(), 0);
    assert.equal(
      await pi.getByRole('button', { name: zh.chatMode, exact: true }).getAttribute('aria-pressed'),
      'true',
    );
    await pi.scrollIntoViewIfNeeded();
    await shot('agents-' + style);
    await button(zh.backToApp).click();
    const listing = page.waitForResponse((r) => r.url().endsWith('/providers/pi/models'));
    await picker.click();
    await rail.click();
    assert.equal(await page.locator('[data-provider=copilot]').count(), 0);
    const list = await (await listing).json();
    assert.equal(list.source, 'agent');
    const rows = page.locator('.pickerList .family');
    await rows.first().waitFor();
    assert.equal(await rows.count(), list.models.length);
    const item = rows.first();
    const id = await item.getAttribute('title');
    assert(id?.includes('/'));
    if (!narrow) await item.click();
    await shot('pi-' + style);
    if (narrow) {
      await item.click();
      await page.locator('[data-level=xhigh]').waitFor();
      await shot('levels-narrow');
    }
    assert.deepEqual(
      await page
        .locator('.levelList button')
        .evaluateAll((items) => items.map((x) => x.getAttribute('data-level'))),
      ['default', 'low', 'medium', 'high', 'xhigh'],
    );
    await page.locator('[data-level=xhigh]').click();
    assert((await picker.innerText()).includes(zh.xhigh));
    console.log({ style, models: list.models.length, pi: true });
  }
  await size();
  await settings();
  await mode('CLI');
  await button(zh.backToApp).click();
  await picker.click();
  await page.locator('.turnPanel').waitFor();
  assert.equal(await rail.count(), 0);
  await esc();
  await terminal.click();
  await page.locator('[data-cli=pi]').waitFor();
  await esc();
  await settings();
  await mode(zh.chatMode);
  await button(zh.backToApp).click();
  await terminal.click();
  await page.locator('.terminalMenu').waitFor();
  assert.equal(await page.locator('[data-cli=pi]').count(), 0);
  await esc();
  await picker.click();
  await rail.waitFor();
  await esc();
  console.log({ piSwitch: true, copilotCliOnly: true });
}
