import { readFileSync, existsSync, mkdirSync } from 'node:fs';

import { join } from 'node:path';

import assert from 'node:assert/strict';
import type { Page, ElectronApplication } from 'playwright';
import { zh } from '../../ui/src/i18n';
export async function phase12c(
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
            '.center,.settingsScroll,.settingsContent,.catalog,.catalogLine,.agentSheet,.installDrawer,.hostedCli,header',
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
  async function shots(name: string) {
    await theme(false);
    await shot(name + '-light');
    await theme(true);
    await shot(name + '-dark');
    if (name === 'hosted') await button(zh.results).click();
    await size(true);
    if (name === 'install') await page.locator('.installDrawer').scrollIntoViewIfNeeded();
    if (name === 'hosted') {
      const bounds = await page.locator('.hostedCli').boundingBox();
      assert(bounds && bounds.width >= 320 && bounds.x >= 0 && bounds.x + bounds.width <= 390);
    }
    await shot(name + '-narrow');
    await size();
  }
  await button(zh.settings).click();
  await button(zh.agentsPage).click();
  const codex = page.locator('[data-agent=codex]'),
    gemini = page.locator('[data-agent=gemini]');
  await codex.waitFor();
  assert.equal(await page.locator('.catalog [data-agent]').count(), 33);
  assert.equal(await page.locator('.catalog').count(), 2);
  await shots('catalog');
  const change = async (name: string) => {
    const updated = page.waitForResponse((r) => r.url().endsWith('/providers/codex'));
    await codex.getByRole('button', { name, exact: true }).click();
    assert.equal((await updated).status(), 200);
    assert.equal(await codex.locator('.modeSwitch [aria-pressed=true]').innerText(), name);
  };
  await change('CLI');
  await change(zh.chatMode);
  await codex.locator('.agentDetail').click();
  const fields = page.locator('.agentSheet .defaultModel .choice,.agentSheet label input');
  await fields.first().waitFor();
  for (const field of await fields.all())
    assert(await field.evaluate((el) => el.clientWidth >= el.parentElement!.clientWidth - 4));
  const save = page.waitForResponse((r) => r.url().endsWith('/providers/codex'));
  await fields.last().fill('--verbose');
  assert.equal((await save).status(), 200);
  await shots('detail');
  await page.keyboard.press('Escape');
  await codex.waitFor();
  const search = page.getByPlaceholder(zh.searchCatalog);
  await search.fill('gemini');
  assert.equal(await page.locator('.catalog').last().locator('[data-agent]').count(), 1);
  await gemini.locator('.catalogAction').click();
  const drawer = gemini.locator('.installDrawer');
  assert.equal(await drawer.locator('code').innerText(), 'npm install -g @google/gemini-cli');
  await drawer.getByText(zh.cancel, { exact: true }).click();
  assert(!existsSync(join(f.base, 'gemini')));
  await gemini.locator('.catalogAction').click();
  await shots('install');
  await button(zh.confirmInstall).click();
  await page.locator('.catalog').first().locator('[data-agent=gemini] .agentDetail').waitFor();
  assert.match(await drawer.innerText(), /OFFLINE/);
  assert.doesNotMatch(await drawer.innerText(), /sk-a/);
  await page.keyboard.press('Escape');
  await button(zh.isolation).click();
  await page.getByRole('option', { name: zh.isolated }).click();
  await page.locator('.center > header').getByRole('button', { name: zh.terminal, exact: true }).click();
  await page.getByRole('menu', { name: zh.terminal }).getByText(zh.cliAgents).waitFor();
  const launch = () =>
    page
      .waitForResponse((r) => r.url().endsWith('/api/terminal') && r.request().method() === 'POST')
      .then((r) => r.json());
  const started = launch();
  await page.locator('[data-cli=gemini]').click();
  const first = await started;
  assert(first.treeId && first.pid > 1);
  pids.push(first.pid, -first.pid, -first.group);
  assert.notEqual(first.cwd, f.workingDir);
  const input = page.locator('.hostedCli .xterm-helper-textarea');
  async function output(expected: string) {
    for (let i = 0; i < 120; i++) {
      const text = await page.evaluate(
        async (id) => (await (await fetch('/api/terminal/' + id)).json()).text,
        first.id,
      );
      if (text?.includes(expected)) return;
      await page.waitForTimeout(50);
    }
    assert.fail('PTY output: ' + expected);
  }
  await output('HOSTED_READY');
  await input.focus();
  await page.keyboard.type('write');
  await page.keyboard.press('Enter');
  await output('PTY_WRITE_OK');
  await page
    .getByText(/hosted.txt/)
    .first()
    .waitFor();
  assert.equal(readFileSync(join(first.cwd, 'hosted.txt'), 'utf8'), 'PTY_FILE_OK');
  assert(!existsSync(join(f.workingDir, 'hosted.txt')));
  await shots('hosted');
  const again = launch();
  await button(zh.cliRestart).click();
  const second = await again;
  assert.equal(second.cwd, first.cwd);
  pids.push(second.pid, -second.pid, -second.group);
  for (const p of [first.pid, -first.pid, -first.group])
    assert.throws(() => process.kill(p, 0), { code: 'ESRCH' });
  await button(zh.backChat).click();
  await page.locator('.compose').waitFor();
  assert.throws(() => process.kill(-second.pid, 0), { code: 'ESRCH' });
  const switchProject = launch();
  await button(zh.isolation).click();
  await page.getByRole('option', { name: zh.direct }).click();
  await page.locator('.center > header').getByRole('button', { name: zh.terminal, exact: true }).click();
  await page.getByRole('menu', { name: zh.terminal }).getByText(zh.cliAgents).waitFor();
  await page.locator('[data-cli=gemini]').click();
  const third = await switchProject;
  assert.equal(third.cwd, f.workingDir);
  pids.push(third.pid, -third.pid, -third.group);
  const other = join(f.base, 'other');
  mkdirSync(other);
  await page.evaluate(
    (path) => window.dispatchEvent(new CustomEvent('workspace-drop', { detail: path })),
    other,
  );
  await page.locator('.folder[aria-pressed=true][title="' + other + '"]').waitFor();
  await page.locator('.hostedCli').waitFor({ state: 'hidden' });
  const fourthStart = launch();
  await page.locator('.center > header').getByRole('button', { name: zh.terminal, exact: true }).click();
  await page.getByRole('menu', { name: zh.terminal }).getByText(zh.cliAgents).waitFor();
  await page.locator('[data-cli=gemini]').click();
  const last = await fourthStart;
  assert.equal(last.cwd, other);
  pids.push(last.pid, -last.pid, -last.group);
  await page.waitForTimeout(900);
  assert.throws(() => process.kill(-third.pid, 0), { code: 'ESRCH' });
  // Leave the last terminal open: App shutdown must drain it.

  console.log({ catalog: 33, offlineInstall: true, worktree: first.branch, restart: true, liveDiff: true });
}
