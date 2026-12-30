import { seedTeam, selectTeam } from './slash-team';
import { join } from 'node:path';

import assert from 'node:assert/strict';
import type { Page, ElectronApplication } from 'playwright';
import { zh } from '../../ui/src/i18n';
export async function phase12f(
  app: ElectronApplication,
  page: Page,
  f: { base: string; workingDir: string },
  pids: number[],
  port: number,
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
            '.center,.stream,.compose,.pickerList,.pickerBody,.levelList,.pickerRail,.modelCustom,.modelSearch,.racePicker,.settingsContent,.settingsScroll,.groups,.bookEditor,.bookRow,.bookRules,.bookLinks,.bookStrip,.menu,header',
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
  const terminal = page.locator('.center > header').getByRole('button', { name: zh.terminal, exact: true });
  const menu = page.getByRole('menu', { name: zh.terminal });
  const shellItem = menu.getByRole('menuitem').first();
  const shortcut = () => page.keyboard.press((process.platform === 'darwin' ? 'Meta' : 'Control') + '+j');
  async function bounds() {
    const bad = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll(
          '.turnPanel,.levelList>div,.levelList>div>*,.levelList button,.terminalMenu,.terminalMenu button',
        ),
      )
        .filter((el) => {
          const r = el.getBoundingClientRect();
          if (!r.width) return false;
          const top = document.elementFromPoint(r.right - 6, r.y + r.height / 2);
          return (
            r.left < 0 ||
            r.right > innerWidth ||
            el.scrollWidth > el.clientWidth ||
            (el.matches('button') && !el.contains(top))
          );
        })
        .map((el) => el.outerHTML.slice(0, 130)),
    );
    assert.deepEqual(bad, []);
  }
  await size();
  assert.equal(await terminal.getAttribute('aria-haspopup'), null);
  await page.evaluate(
    (path) => window.dispatchEvent(new CustomEvent('workspace-drop', { detail: path })),
    f.workingDir,
  );
  await page.locator('.folder').waitFor();
  await seedTeam(page);
  await theme(false);
  const compose = page.locator('.compose'),
    input = compose.locator('textarea');
  const trigger = button('Agent'),
    panel = page.locator('.turnPanel'),
    rail = (id: string) => panel.locator('[data-provider="' + id + '"]');
  const escape = () => page.keyboard.press('Escape'),
    rows = panel.locator('.family');
  const search = panel.locator('[aria-label="' + zh.modelSearch + '"]');
  const controls = compose.locator('.bar > button,.bar > .choice > button');
  assert.equal(await controls.count(), 4);
  await button(zh.permission).filter({ hasText: zh.managedPermission }).waitFor();
  assert.equal(await button(zh.permission).innerText(), zh.managedPermission);
  const listing = page.waitForResponse((r) => r.url().endsWith('/antigravity/models'));
  await trigger.click();
  assert.equal(await panel.locator('[data-provider=cli], [data-cli], .lucide-terminal').count(), 0);
  await rail('codex').click();
  await rows.first().waitFor();
  await rail('antigravity').waitFor();
  const [response] = await Promise.all([listing, rail('antigravity').click()]);
  const live = await response.json();
  assert.equal(live.source, 'agent');
  const neon = live.models.find((m: { id: string }) => m.id === 'gemini-4-neon-high');
  assert(neon);
  await rows.nth(7).waitFor();
  const familyCount = await rows.count();
  assert(familyCount >= 8 && familyCount < live.models.length);
  await search.fill('fixture-model');
  await panel.locator('[title=fixture-model]').waitFor();
  await search.fill('gemini-4-neon');
  assert.equal(await rows.count(), 1);
  await search.press('Enter');
  const levels = panel.locator('.levelList button');
  assert.deepEqual(await levels.allTextContents(), ['Low', 'Medium', 'High', 'Extra']);
  await panel.locator('[data-level=high]').click();
  assert.match((await trigger.getAttribute('title')) ?? '', /AGY · Gemini 4 Neon · High/);
  await trigger.click();
  for (const n of [8, 1]) {
    const label = await rows
      .nth(n - 1)
      .locator('span')
      .innerText();
    await page.keyboard.press((process.platform === 'darwin' ? 'Meta' : 'Control') + '+' + n);
    assert((await trigger.innerText()).includes(label));
  }
  await panel.locator('[data-level=high]').click();
  await trigger.click();
  const star = panel.locator('.pickerRow[data-selected=true] .starButton');
  await star.click();
  await page.waitForFunction(() =>
    localStorage.getItem('specpilot.modelFavorites.v1')?.includes('gemini-4-neon-high'),
  );
  await rail('stars').click();
  assert.equal(await rows.count(), 1);
  await rows.first().click();
  await trigger.click();
  await rail('claude').click();
  const custom = panel.locator('.modelCustom input');
  await custom.fill('vendor/user-defined');
  await custom.press('Enter');
  assert.match(await trigger.innerText(), /user-defined/);
  await trigger.click();
  await rail('stars').click();
  await rows.first().click();
  assert.match((await trigger.getAttribute('title')) ?? '', /Neon · High/);
  for (const [suffix, dark, narrow] of [
    ['light', false, false],
    ['dark', true, false],
    ['narrow', false, true],
  ] as const) {
    await theme(dark);
    await size(narrow);
    await trigger.click();
    assert.equal(await rows.count(), familyCount);
    assert.equal(await panel.getByText(zh.loading, { exact: true }).count(), 0);
    assert.equal(await rail('antigravity').getAttribute('aria-selected'), 'true');
    const indicator = await rail('antigravity').evaluate((el) => {
      const style = getComputedStyle(el, '::after');
      return [parseFloat(style.width), parseFloat(style.height)];
    });
    assert.deepEqual(indicator, narrow ? [19, 2] : [3, 21]);
    assert.equal(
      await panel
        .locator('.pickerRow[data-selected=true] .family')
        .evaluate((el) => getComputedStyle(el).outlineWidth),
      '0px',
    );
    await bounds();
    await shot('picker-' + suffix);
    if (suffix === 'light') {
      const refreshed = page.waitForResponse((r) => r.url().endsWith('/antigravity/models?refresh=1'));
      await button(zh.modelRefresh).click();
      assert.equal(await panel.locator('.pickerList').getAttribute('aria-busy'), 'true');
      assert.equal(await rows.count(), familyCount);
      assert(await rows.first().isEnabled());
      assert.equal(await panel.getByText(zh.loading, { exact: true }).count(), 0);
      assert.equal((await (await refreshed).json()).source, 'agent');
    }
    if (narrow) {
      await rows.first().click();
      await panel.locator('[data-level=high]').waitFor();
      await bounds();
      await shot('levels-narrow');
    }
    await rail('stars').click();
    await shot('stars-' + suffix);
    await escape();
    await terminal.click();
    await menu.getByText(zh.cliAgents).waitFor();
    assert.equal(await shellItem.textContent(), zh.toggleShell + '⌘J');
    for (const id of ['gemini', 'copilot', 'grok', 'trae']) {
      assert.equal(await menu.locator('[data-cli=' + id + '] small').textContent(), id);
    }
    await bounds();
    await shot('terminal-' + suffix);
    await escape();
    await menu.waitFor({ state: 'hidden' });
  }
  await size();
  await terminal.click();
  await input.focus();
  await menu.waitFor({ state: 'hidden' });
  await terminal.click();
  const ordinary = page.waitForResponse(
    (r) => r.url().endsWith('/terminal') && r.request().method() === 'POST',
  );
  await shellItem.click();
  const normal = await (await ordinary).json();
  assert(normal.pid > 1 && normal.group > 1);
  pids.push(normal.pid, -normal.group);
  const tab = page.locator('.workspaceTab[data-kind=terminal]');
  await tab.waitFor();
  await page.locator('.terminalPanel .xterm-helper-textarea').waitFor();
  await terminal.click();
  assert.equal(await shellItem.textContent(), zh.closeTerminal + '⌘J');
  await shellItem.click();
  await tab.waitFor({ state: 'detached' });
  assert.throws(() => process.kill(-normal.group, 0), { code: 'ESRCH' });
  await selectTeam(page);
  assert.equal(await terminal.getAttribute('aria-haspopup'), null);
  const direct = page.waitForResponse(
    (r) => r.url().endsWith('/terminal') && r.request().method() === 'POST',
  );
  await terminal.click();
  const directSession = await (await direct).json();
  assert(directSession.pid > 1 && directSession.group > 1);
  pids.push(directSession.pid, -directSession.group);
  await tab.waitFor();
  await page.locator('.terminalPanel .xterm-helper-textarea').waitFor();
  await shortcut();
  await tab.waitFor({ state: 'detached' });
  assert.throws(() => process.kill(-directSession.group, 0), { code: 'ESRCH' });
  await button(zh.teamOff).click();
  const submitted = page.waitForRequest((r) => r.url().endsWith('/turns') && r.method() === 'POST');
  await input.fill('Implement a local example');
  await button(zh.send).click();
  const body = (await submitted).postDataJSON();
  assert.equal(body.provider, 'antigravity');
  assert.equal(body.model, neon.id);
  assert(!('effort' in body));
  await page
    .locator('.turn')
    .getByText(/promptChars=/)
    .first()
    .waitFor();
  await button(zh.stop).waitFor({ state: 'detached' });
  const state = await page.evaluate(async () => (await fetch('/api/state')).json());
  assert.equal(state.nodes[0].status, 'done');
  assert.equal(JSON.parse(state.nodes[0].detail).model, neon.id);
  const wire = JSON.parse(readFileSync(join(f.workingDir, 'selection.json'), 'utf8'));
  assert.equal(wire.model, neon.id);
  assert.equal(wire.effort, false);
  if (!(await page.locator('.tabBar').isVisible())) await button(zh.results).click();
  await tool(page, 'browser');
  await page.getByLabel(zh.localAddress).fill('127.0.0.1:' + port + '/phase7');
  await page.getByLabel(zh.localAddress).press('Enter');
  const before = await expectViewport(app, page);
  for (const [entry, popup] of [
    [trigger, panel],
    [terminal, menu],
  ] as const) {
    await entry.click();
    await popup.waitFor();
    await page.waitForTimeout(250);
    await bounds();
    assert.equal(
      await app.evaluate(
        ({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0].contentView.children.filter((v) => v.getVisible()).length,
      ),
      0,
    );
    await escape();
    assert.equal((await expectViewport(app, page)).id, before.id);
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(960, 844));
  await page.waitForFunction(() => innerWidth === 960);
  await trigger.click();
  await panel.waitFor();
  await bounds();
  await escape();
  await size();
  await trigger.click();
  await panel.getByRole('button', { name: zh.agentsPage, exact: true }).click();
  await page.locator('.catalog').first().waitFor();
  await button(zh.backToApp).click();
  assert.equal((await page.evaluate(() => window.desktop.getBridgeConfig())).favorites?.[0].model, neon.id);
  await page.evaluate(() => localStorage.removeItem('specpilot.modelFavorites.v1'));
  await page.reload();
  await page.locator('.folder').first().waitFor();
  await trigger.click();
  await rail('stars').click();
  assert.equal(await rows.first().getAttribute('title'), neon.id);
  await panel.locator('.starButton[aria-pressed=true]').click();
  await rows.first().waitFor({ state: 'detached' });
  assert.equal(await rows.count(), 0);
  await escape();
  await terminal.click();
  const start = page.waitForResponse((r) => r.url().endsWith('/terminal') && r.request().method() === 'POST');
  await menu.locator('[data-cli=gemini]').click();
  const session = await (await start).json();
  assert(session.pid > 1);
  pids.push(session.pid, -session.pid, -session.group);
  await page.locator('.hostedCli .xterm-helper-textarea').waitFor();
  await page.waitForFunction(
    async (id) => (await (await fetch('/api/terminal/' + id)).json()).text?.includes('PICKER_PTY_OK'),
    session.id,
  );
  await button(zh.backChat).click();
  await page.locator('.hostedCli').waitFor({ state: 'hidden' });
  console.log({
    liveAGY: live.models.length,
    familyCount,
    wire,
    controls: 3,
    chatOnly: true,
    headerMenu: true,
    shellToggle: true,
    previewHidden: true,
    starsReload: true,
    pty: session.pid,
  });
}

import { tool, expectViewport } from './tabs';
import { readFileSync, writeFileSync } from 'node:fs';
import { findExecutable } from '../../core-runtime/src/providers';
// Only "models" reaches the installed AGY. Inspect session/set_model in the offline ACP peer.
export function preparePicker(base: string) {
  const binary = findExecutable('agy');
  assert(binary && /^[\w./ -]+$/.test(binary));
  const codex = join(base, 'codex');
  writeFileSync(
    codex,
    `#!/bin/sh
if [ "$1" = --version ]; then echo "codex 1.0.0"; exit 0; fi
if [ "$1" = login ]; then echo "Logged in"; exit 0; fi
` + readFileSync(codex, 'utf8'),
  );
  const file = join(base, 'agy');
  const observer = join(base, 'observe.mjs');
  writeFileSync(
    observer,
    `import {appendFileSync} from 'node:fs';
 import {createInterface} from 'node:readline';
 import '${new URL('../../../src/server/process/fixtures/antigravity.mjs', import.meta.url).href}';
 createInterface({input:process.stdin}).on('line',line=>{
 const msg=JSON.parse(line);
 if(msg.method==='session/set_model')appendFileSync('selection.json',JSON.stringify({model:msg.params.modelId,effort:process.argv.includes('--effort')}));
 });`,
  );
  writeFileSync(
    file,
    `#!/bin/sh
if [ "$1" = --version ]; then echo 1.0.0; exit 0; fi
if [ "$1" = models ]; then exec '${binary}' models; fi
exec "${process.execPath}" "${observer}" "$@"
`,
  );
  for (const id of ['gemini', 'copilot', 'grok', 'trae'])
    writeFileSync(
      join(base, id),
      '#!/bin/sh\nif [ "$1" = --version ]; then echo 1.0.0; exit 0; fi\necho PICKER_PTY_OK\nexec /bin/cat\n',
      { mode: 0o700 },
    );
}
