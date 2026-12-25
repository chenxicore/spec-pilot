import { writeFileSync } from 'node:fs';

import { join } from 'node:path';

import assert from 'node:assert/strict';
import type { Page, ElectronApplication } from 'playwright';
import { zh } from '../../ui/src/i18n';
export async function phase13a(
  app: ElectronApplication,
  page: Page,
  f: { base: string; workingDir: string },
  pids: number[],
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
            '.center,.settingsScroll,.settingsContent,.catalog,.catalogLine,.agentSheet,.installDrawer,.hostedCli,.localForm,.terminalMenu,header',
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
  const terminal = page.locator('.center > header').getByRole('button', { name: zh.terminal, exact: true });
  const pi = page.locator('[data-agent=pi]');
  const menuPi = page.locator('[data-cli=pi]');
  const local = page.locator('[data-agent^=cli-]');
  const escape = () => page.keyboard.press('Escape');
  async function series(name: string) {
    for (const style of ['light', 'dark', 'narrow']) {
      await theme(style === 'dark');
      await size(style === 'narrow');
      if (name === 'terminal') {
        await terminal.click();
        await menuPi.waitFor();
        await page.locator('[data-cli^=cli-]').waitFor();
      }
      if (name === 'agents') await pi.scrollIntoViewIfNeeded();
      await shot(name + '-' + style);
      if (name === 'terminal') await escape();
    }
    await size();
  }
  await button(zh.settings).click();
  await button(zh.agentsPage).click();
  await pi.waitFor();
  assert.equal(await page.locator('.catalog [data-agent]').count(), 33);
  assert.equal(await page.locator('.catalog').last().locator('[data-agent=zcode]').count(), 1);
  await pi.getByRole('button', { name: 'CLI', exact: true }).click();
  await pi.locator('.modeSwitch button[aria-pressed=true]').filter({ hasText: 'CLI' }).waitFor();
  await series('agents');
  const search = page.getByPlaceholder(zh.searchCatalog);
  await search.fill('Pi');
  await pi.locator('.agentDetail').click();
  await page.locator('.agentSheet').waitFor();
  await escape();
  await search.fill('');
  const probe = join(f.base, 'notebook');
  writeFileSync(probe, '#!' + process.execPath + '\nconsole.log("CUSTOM_READY");process.stdin.resume();', {
    mode: 0o700,
  });
  await button(zh.acpAdd).click();
  await button(zh.cliMode).click();
  await page.locator('[name=name]').fill('Notebook CLI');
  await page.locator('[name=command]').fill(probe);
  await page.locator('[name=argv]').fill('["--verbose"]');
  await page.locator('[name=trust]').check();
  await series('register');
  await button(zh.cliRegister).click();
  await local.getByText(zh.customCli).waitFor();
  await local.getByText(zh.cliEdit, { exact: true }).click();
  assert.equal(await page.locator('[name=trust]').isChecked(), false);
  await page.locator('[name=name]').fill('Notebook');
  await page.locator('[name=trust]').check();
  await button(zh.cliRegister).click();
  await local.getByText('Notebook', { exact: true }).waitFor();
  const launch = page.waitForResponse(
    (r) => r.url().endsWith('/api/terminal') && r.request().method() === 'POST',
  );
  await local.locator('.cliLaunch').click();
  const response = await launch;
  assert.equal(response.status(), 200);
  const session = await response.json();
  pids.push(session.pid, -session.pid, -session.group);
  await page.locator('.hostedCli .xterm-helper-textarea').waitFor({ state: 'attached' });
  await page.waitForFunction(
    async (id) => (await (await fetch('/api/terminal/' + id)).json()).text?.includes('CUSTOM_READY'),
    session.id,
  );
  await button(zh.backChat).click();
  await page.locator('.compose').waitFor();
  assert.throws(() => process.kill(-session.pid, 0), { code: 'ESRCH' });
  await button('Agent').click();
  await page.locator('.turnPanel').waitFor();
  assert.equal(
    await page.locator('.turnPanel [data-provider=pi],.turnPanel [data-provider^=cli-]').count(),
    0,
  );
  await escape();
  await button(zh.results).click();
  await series('terminal');
  await button(zh.settings).click();
  await button(zh.agentsPage).click();
  await local.getByText(zh.delete, { exact: true }).click();
  await button(zh.cliForget).click();
  await local.waitFor({ state: 'detached' });
  console.log({ catalog: 33, custom: session.pid, chatOnly: true, piMenu: true });
}
