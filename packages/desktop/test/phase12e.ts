import { join } from 'node:path';

import assert from 'node:assert/strict';
import type { Page, ElectronApplication } from 'playwright';
import { zh } from '../../ui/src/i18n';
export async function phase12e(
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
            '.center,.stream,.compose,.modelRows,.modelCustom,.modelSearch,.racePicker,.settingsContent,.settingsScroll,.groups,.bookEditor,.bookRow,.bookRules,.bookLinks,.bookStrip,.menu,header',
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
  const compose = page.locator('.compose'),
    input = compose.locator('textarea');
  const agent = button('Agent'),
    model = agent;
  const options = page.locator('.modelRows [role=option][title],.pickerList .family');
  const search = page.getByLabel(zh.modelSearch, { exact: true });
  const custom = page.getByLabel(zh.modelCustom, { exact: true });
  async function chooseCodex(name: string) {
    await button(name).click();
    if (name === 'Agent') {
      await page.getByRole('tab', { name: 'Codex', exact: true }).click();
      await page.keyboard.press('Escape');
    } else await page.getByRole('option', { name: /Codex/ }).click();
  }
  async function chooseModel(name: string) {
    const trigger = button(name);
    await trigger.click();
    const option = options.first();
    await option.waitFor();
    const id = (await option.getAttribute('title'))!;
    await option.click();
    assert.equal(await trigger.innerText(), id.split('/').at(-1));
    return id;
  }
  async function wholeRows(selector: string) {
    assert(
      await page.locator(selector).evaluate((el) => {
        const bottom = el.getBoundingClientRect().top + el.clientTop + el.clientHeight;
        return Array.from(el.querySelectorAll('button')).every((btn) => {
          const rect = btn.getBoundingClientRect();
          return rect.top >= bottom - 0.5 || rect.bottom <= bottom + 0.5;
        });
      }),
      selector,
    );
  }
  await chooseCodex('Agent');
  for (const [suffix, dark, narrow] of [
    ['light', false, false],
    ['dark', true, false],
    ['narrow', false, true],
  ] as const) {
    await theme(dark);
    await size(narrow);
    await agent.click();
    const menu = page.locator('.turnPanel');
    const active = menu.locator('.pickerRail [aria-selected=true]');
    await active.locator('svg').waitFor();
    assert.equal(await active.evaluate((el) => getComputedStyle(el).outlineWidth), '0px');
    assert.equal(await menu.locator('.pickerRail input').count(), 0);
    await options.first().waitFor();
    assert(await search.evaluate((el) => el === document.activeElement));
    await shot('agent-' + suffix);
    await wholeRows('.pickerList');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('End');
    assert(
      await menu.evaluate((el) => {
        const focus = document.activeElement!;
        return (
          el.contains(focus) &&
          parseFloat(getComputedStyle(focus).outlineWidth) <= 1 &&
          focus.getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom
        );
      }),
    );
    await shot('models-' + suffix);
    const before = await custom.boundingBox();
    assert(before && before.y + before.height < (narrow ? 844 : 900));
    assert(
      await page.locator('.pickerList').evaluate((el) => {
        el.scrollTop = el.scrollHeight;
        const last = el.lastElementChild!.getBoundingClientRect(),
          box = el.getBoundingClientRect();
        return last.top >= box.top && last.bottom <= box.bottom - 5;
      }),
    );
    assert.deepEqual(await custom.boundingBox(), before);
    await page.keyboard.press('Escape');
  }
  await size();
  await model.click();
  await options.first().waitFor();
  const refreshed = page.waitForResponse((r) => r.url().endsWith('/providers/codex/models?refresh=1'));
  await button(zh.modelRefresh).click();
  const catalog = await (await refreshed).json();
  assert.equal(catalog.source, 'agent');
  assert(catalog.models.length > 0);
  await options.first().waitFor();
  assert.equal(await options.count(), catalog.models.length);
  await search.fill('definitely-no-model-match');
  assert.equal(await options.count(), 0);
  const id = catalog.models[0].id;
  await search.fill(id.toUpperCase());
  await options.first().click();
  assert.equal(await page.locator('.family[aria-pressed=true]').getAttribute('title'), id);
  await page.locator('.family[aria-pressed=true] svg').last().waitFor();
  await custom.fill('custom;bad');
  assert(await button(zh.modelApply).isDisabled());
  await custom.fill('custom/compact-v2');
  await custom.press('Enter');
  assert.match(await model.innerText(), /compact-v2/);
  await agent.click();
  await page.getByRole('tab', { name: 'Claude', exact: true }).click();
  assert.equal(await model.innerText(), 'Claude');
  await options.first().waitFor();
  assert.deepEqual(await options.allTextContents(), ['sonnet', 'opus', 'haiku']);
  await options.first().click();
  await button(zh.modelFollow).click();
  assert.equal(await model.innerText(), 'Claude');
  await chooseCodex('Agent');
  await input.fill('/race');
  await compose.locator('.slash').getByText('/race', { exact: true }).click();
  await chooseCodex(zh.racePick + ' B');
  const race = await chooseModel(zh.raceModel + ' B');
  await button(zh.settings).click();
  await button(zh.books).click();
  await page.locator('.bookTemplates button').first().click();
  const roles = [];
  for (const name of [zh.bookLead, zh.bookCode, zh.bookReview]) {
    await chooseCodex(name);
    roles.push(await chooseModel(name + ' · ' + zh.model));
  }
  await page.locator('.bookHead .autoSave').filter({ hasText: zh.autoSaved }).waitFor();
  await button(zh.agentsPage).click();
  await page.locator('[data-agent=codex] .agentDetail').click();
  const saved = page.waitForResponse((r) => r.url().endsWith('/providers/codex'));
  const detail = await chooseModel(zh.defaultModel);
  assert.equal((await saved).status(), 200);
  assert.equal(detail, race);
  assert.deepEqual(roles, [detail, detail, detail]);
  console.log({
    codex: catalog.models.length,
    race,
    roles,
    detail,
    search: true,
    refresh: true,
    custom: true,
  });
}
