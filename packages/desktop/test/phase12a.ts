import { seedTeam } from './slash-team';
import { tool, tab, expectViewport } from './tabs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import assert from 'node:assert/strict';
import type { Page, ElectronApplication } from 'playwright';
import { zh } from '../../ui/src/i18n';
export async function phase12a(
  app: ElectronApplication,
  page: Page,
  f: { base: string; workingDir: string },
  port: number,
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
            '.center,.stream,.compose,.delegation,.workerTree,.workerPanel,.settingsContent,.settingsScroll,.groups,.advanced,.roleGrid,.memoryForm,.menu,header',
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
  const slash = async (command: string) => {
    await input.fill(command);
    await input.press('Enter');
  };
  const controls = compose.locator('.bar > button,.bar > .choice > button');
  await button('Agent').filter({ hasNotText: zh.noAgent }).waitFor();
  assert.equal(await controls.count(), 4);
  assert.equal(await button(zh.permission).innerText(), zh.defaultPermission);
  const enabled = await page.evaluate(async () =>
    (await (await fetch('/api/providers')).json())
      .filter(
        (p: { enabled: boolean; selectable: boolean; id: string }) =>
          p.enabled && p.selectable && !p.id.startsWith('local-'),
      )
      .map((p: { name: string }) => p.name),
  );
  assert.equal((await button('Agent').innerText()).trim(), enabled[0]);
  console.log({ enabled, defaultProvider: enabled[0] });
  assert.equal((await button(zh.isolation).innerText()).trim(), zh.direct);
  assert.ok(!(await compose.innerText()).includes(zh.auto));
  const attach = button(zh.attachFile);
  assert.equal(await attach.getAttribute('title'), zh.attachFile);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), attach.click()]);
  assert.ok(chooser.isMultiple());
  await chooser.setFiles([
    { name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('test') },
    {
      name: 'icon.png',
      mimeType: 'image/png',
      buffer: readFileSync(new URL('../assets/SpecPilot.png', import.meta.url)),
    },
  ]);
  assert.equal(await compose.locator('.menu').count(), 0);
  assert.equal(await attach.evaluate((el) => getComputedStyle(el).outlineStyle), 'none');
  await shot('attachments');
  await compose.getByText('note.txt ×', { exact: true }).click();
  await compose.getByText('icon.png ×', { exact: true }).click();
  await input.press('Tab');
  assert.ok(
    await attach.evaluate((el) => el.matches(':focus-visible') && getComputedStyle(el).outlineWidth === '1px'),
  );
  console.log({ directAttachment: ['text/plain', 'image/png'], keyboardFocus: true });
  const selectedItem = compose.locator('.slash [aria-selected=true]');
  const focused = () => input.evaluate((el) => el === document.activeElement);
  await input.fill('/');
  assert.equal(await selectedItem.locator('span').innerText(), '/review');
  await input.press('ArrowDown');
  assert.equal(await selectedItem.locator('span').innerText(), '/clear');
  await input.press('ArrowUp');
  assert.equal(await selectedItem.locator('span').innerText(), '/review');
  await page.keyboard.press('Tab');
  await page.getByText(zh.needsTurn, { exact: true }).waitFor();
  assert.equal(await input.inputValue(), '');
  assert.ok(await focused());
  await page.locator('footer [role=alert] button').click();
  await input.fill('@fixture-behavior.json');
  await selectedItem.waitFor();
  await page.keyboard.press('Tab');
  assert.ok(await focused());
  await compose.locator('.reference[title="fixture-behavior.json"]').click();
  for (const [suffix, dark, narrow] of [
    ['light', false, false],
    ['dark', true, false],
    ['narrow', false, true],
  ] as const) {
    await theme(dark);
    await size(narrow);
    for (const name of ['Agent', zh.isolation]) {
      await button(name).click();
      const selected = compose.locator(
        name === 'Agent' ? '.followDefault[aria-pressed=true]' : '[role=option][aria-selected=true]',
      );
      await selected.locator('svg').waitFor();
      await page.waitForTimeout(180);
      const colors = await selected.evaluate((el) => [
        getComputedStyle(el).backgroundColor,
        getComputedStyle(el).color,
      ]);
      for (const color of colors) {
        const rgb = color.match(/\d+/g)!.map(Number);
        assert.equal(rgb.length, 3);
        assert.equal(Math.max(...rgb) - Math.min(...rgb), 0);
      }
      if (name === 'Agent') {
        const menu = compose.locator('.turnPanel');
        assert(await menu.getByRole('button', { name: zh.agentsPage, exact: true }).isVisible());
        assert(await menu.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
        }));
        await shot('agent-' + suffix);
      }
      await page.keyboard.press('Escape');
    }
    await input.fill('/');
    assert.deepEqual((await compose.locator('.slash button span').allTextContents()).slice(0, 4), [
      '/review',
      '/clear',
      '/race',
      '/discuss',
    ]);
    assert.doesNotMatch(await compose.locator('.slash').innerText(), /orca-/);
    await shot('commands-' + suffix);
    await input.fill('');
  }
  await size();
  await button(zh.settings).click();
  await button('Skills').click();
  await button('design-brief').click();
  await button(zh.slashEnable).click();
  await button(zh.slashEnable).waitFor({ state: 'hidden' });
  await button(zh.backToApp).click();
  await input.fill('/');
  await compose.locator('.slash').getByText('design-brief', { exact: true }).waitFor();
  await shot('enabled-skills');
  await input.fill('/design-brief');
  await page.keyboard.press('Tab');
  assert.ok(await focused());
  await compose.getByText('/design-brief ×', { exact: true }).click();
  const menu = compose.locator('.slash');
  async function slashShots(active: boolean) {
    for (const [suffix, dark, narrow] of [
      ['light', false, false], ['dark', true, false], ['narrow', false, true],
    ] as const) {
      await theme(dark);
      await size(narrow);
      await page.mouse.move(1, 1);
      await input.fill('/');
      await menu.getByText('design-brief', { exact: true }).waitFor();
      assert.deepEqual(await menu.locator('.slashGroup').allTextContents(),
        [zh.commandGroup, zh.teamGroup, zh.enabledSkills]);
      assert.equal(await menu.getByText('/team', { exact: true }).count(), 0);
      assert.equal(await selectedItem.locator('span').innerText(), '/review');
      assert.equal(await selectedItem.locator('.lucide-check').count(), 0);
      assert.equal(await menu.locator('.lucide-check').count(), Number(active));
      if (active) {
        assert.equal(await menu.locator('button:has(.lucide-check) span').innerText(), '/dev-flow');
        assert.equal(await menu.getByText(zh.newBook, { exact: true }).count(), 0);
      } else {
        assert.equal(await menu.locator('button:has(.lucide-plus):has(.lucide-arrow-right) span').innerText(), zh.newBook);
      }
      assert(await menu.evaluate((el) => {
        const box = el.getBoundingClientRect();
        return box.left >= 0 && box.top >= 0 && box.bottom <= innerHeight && box.right <= innerWidth;
      }));
      await shot('slash-' + (active ? 'active-' : 'create-') + suffix);
      await input.fill('');
    }
    await size();
  }
  await slashShots(false);
  await input.fill('/');
  await menu.getByText(zh.newBook, { exact: true }).click();
  await page.getByText(zh.bookEmpty).waitFor();
  await button(zh.newBook).click();
  await page.locator('.bookEditor').waitFor();
  await button(zh.backToApp).click();
  assert.equal(await input.inputValue(), '');
  await seedTeam(page);
  await slash('/my-team');
  await compose.locator('.teamChip').getByText(/my-team/).waitFor();
  await slash('/dev-flow');
  await compose.locator('.teamChip').getByText(/dev-flow/).waitFor();
  const permission = button(zh.permission);
  const modes = compose.locator('.permissionChoice [role=option]');
  await permission.click();
  assert.equal(await modes.count(), 3);
  assert(await modes.last().isDisabled());
  await modes.filter({ hasText: zh.managedPermission }).click();
  assert.equal(await permission.innerText(), zh.managedPermission);
  await button(zh.teamOff).click();
  assert.equal(await permission.innerText(), zh.managedPermission);
  await permission.click();
  await modes.filter({ hasText: zh.defaultPermission }).click();
  assert.equal(await compose.locator('.teamChip').count(), 0);
  await slash('/dev-flow');
  await slashShots(true);
  await compose.locator('.teamChip button').first().click();
  assert.equal(await page.getByLabel(zh.bookSlug, { exact: true }).inputValue(), 'dev-flow');
  await button(zh.backToApp).click();
  await input.fill(
    '实现订单汇总，只统计已确认的订单。请 Codex 在隔离分支实现，AGY 并行分析边界条件，最后让 Codex 独立复核。',
  );
  await button(zh.send).click();
  await page
    .locator('.leadText.summary')
    .getByText(/独立复核通过/)
    .waitFor();
  // The final text can stream before the graph's terminal transaction.
  await button(zh.stop).waitFor({ state: 'detached' });
  const data = await state();
  assert.equal(data.graphs[0].status, 'done');
  const lead = page.locator('.stream .leadText.summary').filter({ hasText: '独立复核通过' });
  const rows = page.locator('.dispatchRow button.delegation');
  const panel = page.locator('.workerPanel:visible');
  assert.equal(await rows.count(), 4);
  await rows.first().click();
  await panel.locator('.workerSend').waitFor();
  await rows.last().click();
  await panel.getByText(zh.reviewOnce, { exact: true }).waitFor();
  assert.equal(await panel.locator('input').count(), 0);
  await page.locator('.workerTree button').first().click();
  assert.equal(await tab(page, 'worker').count(), 2);
  assert.ok(await lead.isVisible());
  await panel.locator('.workerFiles button').waitFor();
  await panel.locator('details summary').first().click();
  await shot('workers-light');
  await theme(true);
  await shot('workers-dark');
  await size(true);
  await shot('workers-narrow');
  await size();
  await tool(page, 'browser');
  await page.getByLabel(zh.localAddress).fill('127.0.0.1:' + port + '/phase7');
  await page.getByLabel(zh.localAddress).press('Enter');
  const visible = () =>
    app.evaluate(
      ({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].contentView.children.filter((v) => v.getVisible()).length,
    );
  const before = await expectViewport(app, page);
  assert.equal(await visible(), 1);
  await rows.first().click();
  await panel.locator('.workerSend').waitFor();
  await page.waitForTimeout(200);
  assert.equal(await visible(), 0);
  await tool(page, 'browser');
  assert.equal((await expectViewport(app, page)).id, before.id);
  await rows.last().click();
  await page.locator('.workspaceTab.selected .closeTab').click();
  assert.equal(await tab(page, 'worker').count(), 1);
  await rows.first().click();
  await input.fill('主控草稿');
  await panel.locator('.workerSend input').fill('再核对订单汇总');
  await panel.locator('.workerSend button').click();
  await panel.locator('.mailReceipt[data-state=handled]').waitFor();
  assert.equal(await input.inputValue(), '主控草稿');
  assert.ok(await lead.isVisible());
  console.log({ isolatedPreview: before.id, workerTabs: 2, receipt: 'handled', parentPreserved: true });
  await button(zh.stop).waitFor({ state: 'hidden' });
  const review = page.waitForResponse((r) => r.url().endsWith('/review') && r.request().method() === 'POST');
  await slash('/review');
  const response = await review;
  assert.ok(response.ok(), await response.text());
  const reviewed = await state();
  const node = reviewed.nodes.at(-1);
  assert.equal(node.roleId, 'review');
  assert.ok(!node.writeAccess);
  console.log({ slashReview: node.id, readOnly: true });
  const settings = async () => {
    await button(zh.settings).click();
    await button(zh.orchestration).click();
    await page.locator('.safetyCard').waitFor();
  };
  await theme(false);
  await settings();
  assert.equal(await page.locator('.groups button svg').count(), 8);
  assert.equal(await button(zh.saveSettings).count(), 0);
  const line = page.locator('.memoryCard>.memoryForm .memoryLine');
  const rule = '订单金额统一使用分';
  await line.locator('input').fill(rule);
  await line.locator('input').press('Enter');
  await page.locator('.memorySummary').getByText(rule, { exact: true }).waitFor();
  const extra = page.getByLabel(zh.additionalGlob, { exact: true });
  const posted = page.waitForResponse(
    (r) => r.url().includes('/api/settings/') && r.request().method() === 'POST',
  );
  await extra.fill('private/**');
  assert.ok((await posted).ok());
  await page.locator('.autoSave').filter({ hasText: zh.autoSaved }).waitFor();
  await page.reload();
  await page.locator('.thread').first().waitFor();
  await settings();
  assert.equal(await extra.inputValue(), 'private/**');
  const advanced = page.locator('.advanced');
  assert.equal(await advanced.getAttribute('open'), null);
  await advanced.locator('summary').click();
  for (const [suffix, dark, narrow] of [
    ['light', false, false],
    ['dark', true, false],
    ['narrow', false, true],
  ] as const) {
    await theme(dark);
    await size(narrow);
    await advanced.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    const fields = await advanced.locator('label:not(.switchRow)').evaluateAll((labels) =>
      labels.map((label) => {
        const rect = label.getBoundingClientRect(),
          field = label.querySelector('input,textarea,.choice')!.getBoundingClientRect();
        return field.width > 100 && Math.abs(field.width - rect.width) < 1 && Math.abs(field.x - rect.x) < 1;
      }),
    );
    assert.ok(fields.length >= 20 && fields.every(Boolean), JSON.stringify(fields));
    assert.ok(
      await line.evaluate(
        (el) =>
          el.clientWidth === el.parentElement!.clientWidth &&
          el.firstElementChild!.getBoundingClientRect().width > el.clientWidth * 0.65,
      ),
    );
    await shot('advanced-' + suffix);
    await line.evaluate((el) => (el.closest('.settingsScroll')!.scrollTop = 0));
    await shot('memory-' + suffix);
  }
  await button(zh.memoryRevoke).click();
  await button(zh.confirmRevoke).click();
  await button(zh.memoryRevoke).waitFor({ state: 'hidden' });
  const history = await page.evaluate(
    async (id) => (await fetch('/api/workspaces/' + id + '/decisions')).json(),
    data.workspaces[0].id,
  );
  assert.equal(history.decisions[0].status, 'revoked');
  console.log({ advanced: true, autosave: true, memory: 'revoked' });
  // Simulate no available agents in the renderer without changing provider preferences.
  await size();
  await page.route('**/api/providers', (route) => route.fulfill({ json: [] }));
  await page.reload();
  await page.locator('.thread').first().waitFor();
  await button(zh.newChat).click();
  for (const command of ['/dev-flow', '/race', '/discuss']) {
    await input.fill(command);
    await selectedItem.waitFor();
    assert.ok(await selectedItem.isDisabled());
    for (const key of ['Tab', 'Enter']) {
      await page.keyboard.press(key);
      assert.equal(await input.inputValue(), command);
      assert.ok(await focused());
      await selectedItem.waitFor();
    assert.ok(await selectedItem.isDisabled());
      assert.equal(await compose.locator('.teamChip,.racePicker,.discussPicker').count(), 0);
    }
  }
  console.log({ tabCompletion: ['highlighted /review', 'file', 'skill'], disabledKeys: ['Tab', 'Enter'] });
}
