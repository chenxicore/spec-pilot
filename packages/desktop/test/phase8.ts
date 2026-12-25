import { join } from 'node:path';
import assert from 'node:assert/strict';
import type { Page, ElectronApplication } from 'playwright';
import { peer } from '../../core-runtime/test/acp-fixture';
import { zh } from '../../ui/src/i18n';
export async function phase8(app: ElectronApplication, page: Page, f: { base: string; workingDir: string }) {
  page.setDefaultTimeout(18000);
  const key = (s: string) =>
    page.keyboard.press((process.platform === 'darwin' ? 'Meta' : 'Control') + '+' + s);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  async function theme(dark: boolean) {
    await key('k');
    await page.locator('.palette input').fill(dark ? zh.dark : zh.light);
    await page.keyboard.press('Enter');
    await page.waitForFunction(
      (d) => document.documentElement.style.colorScheme === d,
      dark ? 'dark' : 'light',
    );
  }
  async function shot(name: string, narrow = false) {
    const [width, height] = narrow ? [390, 844] : [1440, 900];
    await app.evaluate(
      ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
      [width, height],
    );
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
    await page.waitForTimeout(180);
    const overflow = await page.evaluate(() =>
      Math.max(
        document.documentElement.scrollWidth - innerWidth,
        ...Array.from(
          document.querySelectorAll('.settingsScroll,.agentCard,.compose,.turnPanel,.skillForm'),
          (el) => el.scrollWidth - el.clientWidth,
        ),
      ),
    );
    const path = join(f.base, name + '.png');
    await page.screenshot({ path, scale: 'css' });
    console.log({ path, width, height, overflow });
    assert.equal(overflow, 0);
  }
  await page.evaluate(
    (path) => window.dispatchEvent(new CustomEvent('workspace-drop', { detail: path })),
    f.workingDir,
  );
  await page.locator('.folder').waitFor();
  await theme(false);
  await key(',');
  await button(zh.agentsPage).click();
  await button(zh.acpAdd).click();
  await page.getByLabel(zh.agentName).fill('Notebook ACP');
  await page.getByLabel(zh.acpPath).fill(peer(f.base));
  await page.getByLabel(zh.argumentsArray).fill('[]');
  await page.getByLabel(zh.environmentJSON).fill(JSON.stringify({ PRIVATE_FIELD: 'example-private-789' }));
  await page.getByLabel(zh.acpTrust).check();
  await shot('acp-light');
  await theme(true);
  await shot('acp-dark');
  await shot('acp-narrow', true);
  const response = page.waitForResponse((r) => r.url().endsWith('/api/local-agents'));
  await button(zh.acpTest).click();
  const result = await response;
  assert.equal(result.status(), 200);
  assert.ok(!(await result.text()).includes('example-private-789'));
  await page.getByText('Notebook ACP', { exact: true }).waitFor();
  assert.equal(await page.getByLabel(zh.acpWrite).isChecked(), false);
  await page.locator('[data-agent=opencode]').waitFor();
  await shot('agents-narrow', true);
  await shot('agents-dark');
  await theme(false);
  await shot('agents-light');
  await page.keyboard.press('Escape');
  await button('Agent').click();
  await page.getByRole('tab', { name: 'Notebook ACP' }).click();
  await page.locator('.family[title="local/tiny"]').click();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.teamChip').count(), 0);
  await page.getByLabel(zh.message, { exact: true }).fill('只读解释');
  const turn = page.waitForRequest((r) => r.url().endsWith('/api/turns'));
  await button(zh.send).click();
  const body = (await turn).postDataJSON();
  assert.equal(body.model, 'local/tiny');
  assert.equal(body.orchestrationMode, 'direct');
  assert.match(body.provider, /^local-/);
  await page.locator('.turn').getByText('read-only local/tiny fresh', { exact: true }).waitFor();
  await button('Agent').click();
  await button(zh.modelFollow).click();
  await page.getByText(zh.modelReset, { exact: true }).waitFor();
  await button('Agent').click();
  await page.locator('.turn .meta').getByText(new RegExp(zh.noUsage)).waitFor();
  await shot('composer-light');
  await theme(true);
  if (!(await page.locator('.turnPanel').isVisible())) await button('Agent').click();
  await shot('composer-dark');
  await shot('composer-narrow', true);
  const message = page.getByLabel(zh.message, { exact: true });
  await message.fill('/clear');
  await message.press('Enter');
  await page.getByText(zh.threadReset, { exact: true }).waitFor();
}
