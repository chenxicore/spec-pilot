import { en, zh } from '../../ui/src/i18n';
import { tool, tab, expectViewport } from './tabs';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { ElectronApplication, Page } from 'playwright';
export async function phase5(
  app: ElectronApplication,
  page: Page,
  f: { base: string; workingDir: string; root: string },
  pids: number[],
) {
  page.setDefaultTimeout(15000);
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  const key = (s: string) => page.keyboard.press(mod + '+' + s);
  const esc = () => page.keyboard.press('Escape');
  const skill = join(f.root, 'skills/spacing');
  mkdirSync(skill, { recursive: true });
  writeFileSync(
    join(skill, 'SKILL.md'),
    '---\nname: spacing\ndescription: Layout quality · 检查组件的间距、边距与对齐方式，标记偏离设计规范的位置。\n---\n# Rhythm\n\n**Baseline**',
  );
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
  await page.evaluate(
    (path) => window.dispatchEvent(new CustomEvent('workspace-drop', { detail: path })),
    f.workingDir,
  );
  await page.locator('.folder').waitFor();
  const btn = (name: string) => page.getByRole('button', { name, exact: true });
  const option = (name: string) => page.getByRole('option', { name, exact: true });
  assert.equal(await page.locator('.utilities button').count(), 1);
  assert.equal(await page.locator('.utilities button').getAttribute('aria-label'), '设置');
  assert.equal(await btn('设置').count(), 1);
  assert.equal(await page.locator('.center header [title*=设置]').count(), 0);
  const resize = async (width: number, height: number) => {
    await app.evaluate(
      ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
      [width, height],
    );
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
  };
  const preview = () =>
    app.evaluate(({ BrowserWindow }) => {
      const view = BrowserWindow.getAllWindows()[0].contentView.children[0] as Electron.WebContentsView;
      return view && { id: view.webContents.id, visible: view.getVisible(), bounds: view.getBounds() };
    });
  const fullSettings = async (width = 1440, height = 900) => {
    const sheet = page.locator('.sheet');
    await sheet.waitFor();
    assert.deepEqual(await sheet.boundingBox(), { x: 0, y: 0, width, height });
    assert.equal(await page.locator('.scrim,[aria-modal="true"],[role="dialog"]').count(), 0);
    assert.equal(await page.locator('main').isVisible(), false);
    const side = (await page.locator('.settingsSide').boundingBox())!;
    const body = (await page.locator('.settingsBody').boundingBox())!;
    if (width > 760) {
      assert.equal(side.width, 240);
      assert.deepEqual(body, { x: 240, y: 0, width: width - 240, height });
    } else {
      assert.equal(side.width, width);
      assert.equal(body.y + body.height, height);
    }
    assert.equal((await preview())?.visible ?? false, false);
  };
  const shot = async (name: string, width = 1440, height = 900) => {
    await page.waitForTimeout(250);
    if (name.startsWith('agents')) await fullSettings(width, height);
    const dims = await page.evaluate(() => [
      innerWidth,
      innerHeight,
      document.documentElement.scrollWidth - innerWidth,
      ...Array.from(document.querySelectorAll('.settingsScroll,.groups,.palette,.center')).map(
        (n) => n.scrollWidth - n.clientWidth,
      ),
    ]);
    assert.deepEqual(dims.slice(0, 2), [width, height]);
    assert.ok(
      dims.slice(2).every((v) => v === 0),
      String(dims),
    );
    const path = join(f.base, name + '.png');
    await page.screenshot({ path, scale: 'css' });
    console.log({ path, dims });
  };
  const command = async (text: string) => {
    await key('k');
    await page.locator('.palette input').fill(text);
    await page.keyboard.press('Enter');
    await page.locator('.palette').waitFor({ state: 'hidden' });
  };
  const checkTitle = async (title: string, _project?: boolean) => {
    const block = page.locator('.center > header .headerTitle');
    assert.deepEqual(await block.locator('span').allTextContents(), [title]);
    const metrics = await block.evaluate((el) => {
      const header = el.parentElement!;
      const label = el.querySelector('span')!;
      const style = getComputedStyle(label);
      return {
        height: header.offsetHeight,
        overflow: header.scrollWidth - header.clientWidth,
        text: [style.fontSize, style.fontWeight, style.whiteSpace, style.textOverflow],
      };
    });
    assert.equal(metrics.height, 50);
    assert.equal(metrics.overflow, 0);
    assert.deepEqual(metrics.text, ['14px', '500', 'nowrap', 'ellipsis']);
  };
  const sidebarHeader = page.locator('nav > header');
  const checkSidebar = async (inset: number) => {
    await page.waitForFunction(
      (px) => getComputedStyle(document.querySelector('nav > header')!).paddingLeft === px + 'px',
      inset,
    );
    assert.doesNotMatch(await sidebarHeader.innerText(), /SpecPilot/i);
    const pen = sidebarHeader.getByRole('button', { name: zh.newChat, exact: true });
    const bar = (await sidebarHeader.boundingBox())!,
      icon = (await pen.boundingBox())!;
    assert.ok(icon.x > bar.x + bar.width / 2);
    assert.ok(Math.abs(icon.y + icon.height / 2 - bar.y - bar.height / 2) <= 1);
    assert.equal(
      await sidebarHeader.evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region')),
      'drag',
    );
    assert.equal(
      await pen.evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region')),
      'no-drag',
    );
  };
  const windowInset = process.platform === 'darwin' ? 78 : 12;
  await checkSidebar(windowInset);
  await command('浅色');
  await page.waitForFunction(() => document.documentElement.style.colorScheme === 'light');
  await shot('sidebar-clean-light');
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.send('window-inset', 12),
  );
  await checkSidebar(12);
  await app.evaluate(
    ({ BrowserWindow }, px) => BrowserWindow.getAllWindows()[0].webContents.send('window-inset', px),
    windowInset,
  );
  await checkSidebar(windowInset);
  await checkTitle(zh.newChatLabel, true);
  await resize(390, 844);
  await page.locator('nav').waitFor({ state: 'hidden' });
  await checkTitle(zh.newChatLabel, true);
  await shot('header-narrow', 390, 844);
  await resize(1440, 900);
  await page.locator('nav').waitFor();
  await btn(zh.collapseSidebar).click();
  await page.locator('nav').waitFor({ state: 'hidden' });
  assert.equal(await btn(zh.expandSidebar).evaluate((el) => document.activeElement === el), false);
  await checkTitle(zh.newChatLabel, true);
  await shot('header-new');
  const expand = btn(zh.expandSidebar);
  const expectedInset = process.platform === 'darwin' ? 78 : 12;
  assert.equal((await expand.boundingBox())?.x, expectedInset);
  assert.ok((await btn(zh.newChat).boundingBox())!.x > expectedInset);
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.send('window-inset', 12),
  );
  await page.waitForFunction(
    () => getComputedStyle(document.documentElement).getPropertyValue('--inset').trim() === '12px',
  );
  assert.equal((await expand.boundingBox())?.x, 12);
  await app.evaluate(
    ({ BrowserWindow }, v) => BrowserWindow.getAllWindows()[0].webContents.send('window-inset', v),
    expectedInset,
  );
  await page.waitForFunction(
    (v) => getComputedStyle(document.documentElement).getPropertyValue('--inset').trim() === v + 'px',
    expectedInset,
  );
  await expand.focus();
  await page.keyboard.press('Tab');
  assert.ok(
    await btn(zh.newChat).evaluate(
      (el) => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none',
    ),
  );
  await key('b');
  await page.locator('nav').waitFor();
  await key('n');
  await key('j');
  await page.getByLabel('终端输入').waitFor();
  await page.waitForFunction(() => !document.querySelector<HTMLTextAreaElement>('.shell textarea')?.disabled);
  await key('j');
  assert.equal(await tab(page, 'terminal').count(), 1);
  await page.getByLabel('关闭终端').click();
  await page.locator('.shell').waitFor({ state: 'detached' });
  await command('深色');
  await page.waitForFunction(() => document.documentElement.style.colorScheme === 'dark');
  const input = page.getByLabel('消息');
  await input.fill('Generate local preview');
  await btn('Agent').click();
  await page.locator('.levelList [data-level=high]').click();
  await btn('发送').click();
  await page.getByText('Ready turn1').waitFor();
  const state = await page.evaluate(async () => await (await fetch('/api/state')).json());
  assert.equal(JSON.parse(state.nodes[0].detail).effort, 'high');
  pids.push(state.nodes[0].pid);
  await page.locator('.canvas').waitFor();
  const drag = async (i: number, delta: number) => {
    const sep = page.getByRole('separator').nth(i);
    const box = (await sep.boundingBox())!;
    const x = box.x + 2;
    await page.mouse.move(x, 250);
    await page.mouse.down();
    assert.equal(await sep.evaluate((el) => getComputedStyle(el, '::after').width), '2px');
    await page.mouse.move(x + delta, 250, { steps: 8 });
    await page.mouse.up();
    await page.mouse.move(400, 350);
    await page.waitForTimeout(300);
    assert.deepEqual(
      await sep.evaluate((el) => [
        el.matches(':focus'),
        getComputedStyle(el, '::after').width,
        getComputedStyle(el).backgroundColor,
      ]),
      [false, '1px', 'rgba(0, 0, 0, 0)'],
    );
    assert.ok(Math.abs((await sep.boundingBox())!.x - box.x - delta) < 5);
  };
  await drag(0, 36);
  const startPane = await expectViewport(app, page);
  await drag(1, -50);
  const endPane = await expectViewport(app, page);
  assert.equal(startPane.id, endPane.id);
  assert.ok(Math.abs(endPane.inner[0] - startPane.inner[0] - 50) <= 1);
  console.log({ startPane, endPane });
  await btn('1440').click();
  await expectViewport(app, page, 1440);
  await btn('auto').click();
  assert.deepEqual(await expectViewport(app, page), endPane);
  const { bounds } = endPane;
  const prefs = await page.evaluate(() => window.desktop.getBridgeConfig());
  assert.ok(prefs.leftWidth > 280 && prefs.rightWidth > 555);
  console.log({ bounds, widths: [prefs.leftWidth, prefs.rightWidth] });
  await input.fill('Draft');
  // Exercise non-zero conversation scroll with a single offline fixture turn.
  const stream = page.locator('.stream');
  const tall = await page.addStyleTag({ content: '.stream .turn { min-height: 1600px }' });
  await stream.evaluate((n) => {
    n.scrollTop = 137;
  });
  const selection = async () =>
    page.evaluate(() => ({
      workspace: document.querySelector('.folder[aria-pressed=true]')?.getAttribute('title'),
      thread: document.querySelector('.thread[aria-pressed=true]')?.getAttribute('title'),
      offset: document.querySelector('.stream')!.scrollTop,
    }));
  const before = await selection();
  assert.ok(before.workspace && before.thread && before.offset === 137);
  const original = await preview();
  assert.ok(original.visible);
  const restoredPreview = async () => {
    await page.locator('.sheet').waitFor({ state: 'detached' });
    await input.waitFor();
    for (let i = 0; i < 60 && !(await preview())?.visible; i++) await page.waitForTimeout(50);
    assert.deepEqual(await preview(), original);
    assert.deepEqual(await selection(), before);
    assert.equal(await input.inputValue(), 'Draft');
  };
  await btn('设置').click();
  await fullSettings();
  assert.equal((await preview()).visible, false);
  await btn('返回应用').click();
  await restoredPreview();
  await key(',');
  await fullSettings();
  await esc();
  await restoredPreview();
  await command(zh.agentsPage);
  await fullSettings();
  assert.equal((await preview()).visible, false);
  await btn('返回应用').click();
  await restoredPreview();
  console.log({ fullWindow: true, sameNativePreview: original.id, ...before });
  await tall.evaluate((el) => el.parentNode?.removeChild(el));
  await tool(page, 'diff');
  await shot('dark');
  await checkTitle(state.graphs[0].title, false);
  await key('b');
  await page.locator('nav').waitFor({ state: 'hidden' });
  await checkTitle(state.graphs[0].title, true);
  await shot('header-thread');
  await key('b');
  await page.locator('nav').waitFor();
  await key('k');
  await page.locator('.palette input').waitFor();
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.locator('[role=option][aria-selected=true]').getAttribute('id'), 'action-1');
  await page.keyboard.press('ArrowUp');
  await shot('palette');
  await esc();
  await key(',');
  await page.locator('.sheet').waitFor();
  assert.equal(await page.locator('.groups button').count(), 8);
  const checkPrefs = async (width: number, height: number) => {
    await fullSettings(width, height);
    const body = page.locator('.settingsBody');
    assert.equal(await body.locator('.settingsScroll').count(), 1);
    assert.equal(await body.locator('fieldset').count(), 0);
    if (width === 1440) assert.equal((await body.locator('.settingsContent').boundingBox())!.width, 780);
    const dims = await body.evaluate((el) => {
      const nodes = el.querySelectorAll(
        'header,.settingsScroll,.settingsContent,.prefCard,.roleGrid,.skillForm',
      );
      const fields = el.querySelectorAll(
        '.rolesForm label:not(.switchRow), .skillForm label:not(.switchRow)',
      );
      return {
        overflow: Math.max(
          document.documentElement.scrollWidth - innerWidth,
          ...Array.from(nodes, (n) => n.scrollWidth - n.clientWidth),
        ),
        misaligned: Array.from(fields).filter((label) => {
          const control = label.querySelector('input,textarea,.choice')!.getBoundingClientRect(),
            box = label.getBoundingClientRect();
          return (
            getComputedStyle(label).textAlign !== 'left' ||
            Math.abs(control.x - box.x) > 1 ||
            Math.abs(control.width - box.width) > 1
          );
        }).length,
        fields: fields.length,
      };
    });
    assert.equal(dims.overflow, 0);
    assert.equal(dims.misaligned, 0);
    assert.ok(dims.fields >= 5);
    console.log({ width, height, ...dims });
  };
  await btn('MCP').click();
  await btn(zh.addServer).click();
  await checkPrefs(1440, 900);
  assert.equal((await page.locator('.caps .skillForm').boundingBox())!.width, 620);
  assert.equal(await page.evaluate(() => document.documentElement.style.colorScheme), 'dark');
  await shot('mcp-dark-form');
  await key('k');
  await page.locator('.palette input').waitFor();
  await esc();
  await btn(zh.backToMcp).waitFor();
  await resize(390, 844);
  await checkPrefs(390, 844);
  await shot('mcp-narrow-form', 390, 844);
  await btn(zh.transport).click();
  await option('http').click();
  await page.getByLabel('URL', { exact: true }).waitFor();
  await page.getByLabel(zh.headersJSON).waitFor();
  await esc();
  await btn(zh.addServer).waitFor();
  await esc();
  await page.locator('.sheet').waitFor({ state: 'hidden' });
  await key(',');
  await btn(zh.orchestration).click();
  const rolesForm = page.locator('.rolesForm');
  await rolesForm.locator('.advanced>summary').click();
  await rolesForm.getByLabel(zh.readOnlyRoutingAdvisor, { exact: true }).waitFor();
  assert.equal(await rolesForm.locator('.limits input[type=number]').count(), 7);
  assert.equal(await rolesForm.getByLabel(zh.dispatchLimit, { exact: true }).inputValue(), '6');
  assert.equal(await rolesForm.getByLabel(zh.planLimit, { exact: true }).inputValue(), '6');
  assert.equal(await rolesForm.getByLabel(zh.nodeLimit, { exact: true }).inputValue(), '8');
  assert.equal(await rolesForm.locator('.roleSkills').count(), 3);
  await checkPrefs(390, 844);
  await shot('settings-narrow-mcp-roles', 390, 844);
  await resize(1440, 900);
  await checkPrefs(1440, 900);
  await btn(zh.removeAnchor).click();
  await btn(zh.confirmAnchor).waitFor();
  await rolesForm.getByRole('button', { name: zh.cancel, exact: true }).click();
  await btn(zh.removeAnchor).waitFor();
  const firstRole = rolesForm.locator('.roleSkills').first();
  await firstRole.getByRole('button', { name: zh.bindSkill }).click();
  await page.getByRole('option', { name: /^spacing ·/ }).click();
  const bound = firstRole.locator('button.skillBadge');
  assert.equal((await bound.innerText()).trim(), 'spacing');
  const gate = rolesForm.getByLabel(zh.readOnlyRoutingAdvisor, { exact: true });
  const switchBox = (await gate.boundingBox())!;
  assert.deepEqual([switchBox.width, switchBox.height], [30, 17]);
  await page.locator('.settingsScroll').evaluate((el) => (el.scrollTop = el.scrollHeight));
  await shot('roles-dark');
  await command('浅色');
  await page.waitForFunction(() => document.documentElement.style.colorScheme === 'light');
  await rolesForm.locator('h2').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await shot('roles-light');
  await bound.click();
  assert.equal(await bound.count(), 0);
  await command('深色');
  await page.waitForFunction(() => document.documentElement.style.colorScheme === 'dark');
  for (const name of ['通用', zh.remote, zh.orchestration, 'MCP', '快捷键', 'Skills']) {
    await btn(name).click();
    await page.locator('.sheet header strong').getByText(name, { exact: true }).waitFor();
  }
  const skillsPage = page.locator('.settingsBody[data-group=skills]');
  const library = skillsPage.locator('.library');
  const skillButton = (name: string) => skillsPage.getByRole('button', { name, exact: true });
  const checkGrid = async (columns: number) => {
    const grid = library.locator('[data-source="built-in"] .skillGrid');
    await grid.waitFor();
    const layout = await grid.evaluate((node) => {
      const [a, b] = Array.from(node.children, (child) => child.getBoundingClientRect());
      return {
        columns: getComputedStyle(node).gridTemplateColumns.split(' ').length,
        sameRow: a.top === b.top,
        gap: a.top === b.top ? b.left - a.right : b.top - a.bottom,
        width: node.clientWidth,
      };
    });
    assert.equal(layout.columns, columns);
    assert.equal(layout.sameRow, columns === 2);
    assert.equal(layout.gap, 12);
    assert.equal(await skillsPage.locator('header strong').count(), 1);
    assert.equal(await skillsPage.locator('.settingsScroll').count(), 1);
    assert.equal(await library.evaluate((el) => getComputedStyle(el).borderWidth), '0px');
    assert.equal(await library.locator('.skillDetail,.skillForm,[role=alert]').count(), 0);
    console.log({ skillGrid: layout });
  };
  assert.equal((await library.boundingBox())!.width, 780);
  await checkGrid(2);
  const spacingToggle = library.getByRole('checkbox', { name: 'spacing', exact: true });
  for (const checked of [false, true]) {
    const response = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/skills/global/personal:spacing'),
    );
    await spacingToggle.click();
    assert.equal((await response).status(), 200);
    await library
      .locator('.skillCard[data-enabled="' + checked + '"]')
      .filter({ has: btn('spacing') })
      .waitFor();
    assert.equal(await spacingToggle.isChecked(), checked);
    assert.equal(await library.locator('article').count(), 0);
  }
  // Click below the title, not the button text: the whole card should open details.
  const card = library.locator('.skillCard').filter({ has: btn('spacing') });
  await card.click({ position: { x: 18, y: 66 } });
  await library.locator('article strong').getByText('Baseline').waitFor();
  await key('k');
  await page.locator('.palette input').waitFor();
  await esc();
  await page.locator('.palette').waitFor({ state: 'hidden' });
  assert.equal(await library.locator('.skillDetail').count(), 1);
  await esc();
  await checkGrid(2);
  const tabs = library.getByRole('tab');
  assert.deepEqual(await tabs.locator('span').allTextContents(), ['全部', '内置', '自定义']);
  const shared = library.locator('.skillGroupHead.toggle');
  if (await shared.count()) {
    assert.equal(await shared.getAttribute('aria-expanded'), 'false');
    await shared.click();
    assert.equal(await shared.getAttribute('aria-expanded'), 'true');
    const sharedName = await library.locator('[data-source="user"] .skillPick').first().innerText();
    await shared.click();
    await library.getByRole('searchbox').fill(sharedName);
    const group = library.locator('.skillGroup').filter({ hasText: '~/.agents/skills' });
    const sharedCard = group.getByRole('button', { name: sharedName, exact: true }).first();
    await sharedCard.waitFor();
    await sharedCard.click();
    await skillsPage.locator('.skillReadonly').waitFor();
    assert.equal(await skillButton(zh.edit).count(), 0);
    await skillButton(zh.backToSkills).click();
    assert.equal(await library.getByRole('searchbox').inputValue(), sharedName);
    await library.getByRole('searchbox').clear();
    assert.equal(await shared.getAttribute('aria-expanded'), 'false');
    console.log({ sharedSearchExpanded: true, sharedReadOnly: true });
  }
  await tabs.nth(1).click();
  await skillButton('design-brief').click();
  await skillsPage.locator('.skillReadonly').waitFor();
  assert.equal(await tabs.count(), 0);
  assert.equal(await skillButton(zh.edit).count(), 0);
  assert.equal(await skillButton(zh.openFileEditor).count(), 0);
  assert.equal(await skillButton(zh.delete).count(), 0);
  await assert.rejects(page.evaluate(() => window.desktop.openSkillInEditor('built-in:design-brief')));
  await skillButton(zh.backToSkills).click();
  assert.equal(await tabs.nth(1).getAttribute('aria-selected'), 'true');
  await tabs.nth(2).click();
  if (await shared.count()) assert.equal(await shared.getAttribute('aria-expanded'), 'true');
  await skillButton('spacing').waitFor();
  assert.equal(await skillButton('design-brief').count(), 0);
  await tabs.first().click();
  const form = library.locator('.skillForm');
  const checkForm = async () => {
    await form.waitFor();
    assert.equal(await library.locator('.skillGrid,.skillDetail').count(), 0);
    assert.ok((await form.boundingBox())!.width <= 620);
    const fields = await form.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return Array.from(el.querySelectorAll('label'), (label) => ({
        align: getComputedStyle(label).alignItems,
        text: getComputedStyle(label).textAlign,
        left: label.querySelector('span')!.getBoundingClientRect().left - box.left,
        ratio: label.querySelector('input,textarea')!.getBoundingClientRect().width / box.width,
      }));
    });
    assert.equal(fields.length, 3);
    for (const field of fields) {
      assert.equal(field.align, 'stretch');
      assert.equal(field.text, 'left');
      assert.ok(
        Math.abs(field.left) <= 1 && field.ratio >= 0.95 && field.ratio <= 1.01,
        JSON.stringify(field),
      );
    }
    console.log({ skillFields: fields });
  };
  const skillShot = async (name: string, width = 1440, height = 900) => {
    await shot(name, width, height);
    if (name.endsWith('-list') || name.endsWith('-narrow')) {
      const light = name === 'skills-light-list';
      assert.deepEqual(
        await spacingToggle.evaluate((el) => {
          const { width, height } = el.getBoundingClientRect();
          return [width, height, getComputedStyle(el).backgroundColor];
        }),
        [30, 17, light ? 'rgb(24, 24, 27)' : 'rgb(229, 231, 235)'],
      );
      assert.equal(
        await skillButton(zh.newSkill).evaluate((el) => getComputedStyle(el).backgroundColor),
        light ? 'rgb(17, 24, 39)' : 'rgb(243, 244, 246)',
      );
      assert.equal(
        await library.getByRole('searchbox').evaluate((el) => el.getBoundingClientRect().width),
        width === 390 ? (await library.boundingBox())!.width : 220,
      );
    }
    const overflow = await skillsPage.evaluate((el) =>
      [
        el,
        ...el.querySelectorAll(
          '.skillHeader,.library,.skillGrid,.skillCard,.skillSegments,.skillGroup,.skillDetail,.skillActions,.skillForm,.skillControls',
        ),
      ].map((n) => n.scrollWidth - n.clientWidth),
    );
    assert.ok(
      overflow.every((v) => !v),
      String(overflow),
    );
  };
  await command('浅色');
  await page.waitForFunction(() => document.documentElement.style.colorScheme === 'light');
  await skillButton(zh.newSkill).click();
  await esc();
  await checkGrid(2);
  await skillButton(zh.newSkill).click();
  await skillButton(zh.cancel).click();
  await checkGrid(2);
  await skillButton(zh.newSkill).click();
  await checkForm();
  assert.match((await form.locator('textarea').getAttribute('placeholder'))!, /##/);
  await skillShot('skills-light-create');
  await form.getByLabel(zh.skillSlug).fill('layout-audit');
  await form.getByLabel(zh.skillDescription).fill('检查界面对齐、间距和响应式布局');
  await form.getByLabel(zh.skillBody).fill('## 检查范围\n\n- 对齐标题和操作区');
  await skillButton(zh.saveSkill).click();
  await library.locator('.skillDoc').getByText('对齐标题和操作区').waitFor();
  const skillFile = join(f.root, 'skills/layout-audit/SKILL.md');
  assert.match(readFileSync(skillFile, 'utf8'), /对齐标题和操作区/);
  await skillButton(zh.edit).click();
  await checkForm();
  assert.equal(await form.getByLabel(zh.skillSlug).isEditable(), false);
  assert.equal(await form.getByLabel(zh.skillDescription).inputValue(), '检查界面对齐、间距和响应式布局');
  assert.match(await form.getByLabel(zh.skillBody).inputValue(), /^## 检查范围/);
  await form.getByLabel(zh.skillDescription).fill('发布前检查桌面与移动端的布局一致性');
  await form
    .getByLabel(zh.skillBody)
    .fill(
      '## 检查步骤\n\n1. 核对标题、按钮与输入框的基线。\n2. 切换深浅主题，检查文字对比度。\n3. 缩窄窗口，确认没有横向溢出。\n\n## 验收\n\n保留两种视口的截图，标明需要调整的位置。',
    );
  await skillButton(zh.saveSkill).click();
  await library.locator('.skillDoc').getByText('检查步骤').waitFor();
  assert.match(readFileSync(skillFile, 'utf8'), /发布前检查/);
  await skillButton(zh.openFileEditor).waitFor();
  await skillButton(zh.edit).click();
  await form.waitFor();
  await esc();
  await checkGrid(2);
  await tabs.first().click();
  await page.mouse.move(2, 2);
  await skillShot('skills-light-list');
  await command('深色');
  await page.waitForFunction(() => document.documentElement.style.colorScheme === 'dark');
  await checkGrid(2);
  await skillShot('skills-dark-list');
  await skillButton('layout-audit').click();
  await library.locator('.skillDoc').getByText('检查步骤').waitFor();
  await skillShot('skills-dark-detail');
  await skillButton(zh.backToSkills).click();
  await resize(390, 844);
  await checkGrid(1);
  await skillShot('skills-narrow', 390, 844);
  await skillButton('layout-audit').click();
  await library.locator('.skillDoc').getByText('检查步骤').waitFor();
  await skillShot('skills-narrow-detail', 390, 844);
  await skillButton(zh.edit).click();
  await checkForm();
  await skillButton(zh.cancel).click();
  await library.locator('.skillDoc').getByText('检查步骤').waitFor();
  await resize(1440, 900);
  await skillButton(zh.delete).click();
  await skillButton(zh.confirmDelete).waitFor();
  assert.ok(existsSync(skillFile));
  await skillButton(zh.cancel).click();
  await skillButton(zh.delete).click();
  await skillButton(zh.confirmDelete).click();
  await checkGrid(2);
  await skillButton('layout-audit').waitFor({ state: 'detached' });
  await skillButton('spacing').click();
  await library.locator('article strong').getByText('Baseline').waitFor();
  await skillButton(zh.backToSkills).click();
  assert.equal(existsSync(skillFile), false);
  // Substitute only the native OS choice; exercise the actual IPC, Bridge and disk.
  const source = join(f.base, 'SKILL.md');
  writeFileSync(source, '---\nname: imported-check\ndescription: Import check\n---\n# Imported instructions');
  await app.evaluate(({ dialog }, path) => {
    if (process.platform !== 'darwin') {
      const originalChoice = dialog.showMessageBox;
      dialog.showMessageBox = async () => {
        dialog.showMessageBox = originalChoice;
        return { response: 1, checkboxChecked: false };
      };
    }
    const original = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = original;
      return { canceled: false, filePaths: [path] };
    };
  }, source);
  const imported = page.waitForResponse((r) => r.url().endsWith('/api/skills/import'));
  await skillButton(zh.importSkill).click();
  assert.equal((await imported).status(), 200);
  await library.locator('.skillDoc').getByText('Imported instructions').waitFor();
  assert.equal(
    readFileSync(join(f.root, 'skills/imported-check/SKILL.md'), 'utf8'),
    readFileSync(source, 'utf8'),
  );
  writeFileSync(
    join(f.root, 'skills/imported-check/SKILL.md'),
    readFileSync(source, 'utf8') + '\n\nEdited externally',
  );
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await library.locator('.skillDoc').getByText('Edited externally').waitFor();
  console.log({ skillCrud: true, importedViaIPC: true, externalRefresh: true, skillTabs: 3 });
  await btn(zh.agentsPage).click();
  // Switch from the offline conversation peer to CLI status/version only.
  for (const bin of ['codex', 'claude', 'agy']) renameSync(join(f.base, bin), join(f.base, bin + '.fixture'));
  const response = page.waitForResponse((r) => r.url().endsWith('/providers/probe'));
  await btn('重新探测').click();
  const rows = await (await response).json();
  assert.equal(rows.filter((a: any) => a.dual).length, 5);
  assert.ok(rows.length >= 19);
  console.log(rows.map(({ id, version, auth, available }: any) => ({ id, version, auth, available })));
  const chosen = rows.find((a: any) => a.selectable && a.version);
  assert.ok(chosen);
  await page
    .getByText('v' + chosen.version, { exact: true })
    .first()
    .waitFor();
  if (rows.find((a: any) => a.id === 'codex')?.auth === 'signedIn')
    await page.locator('[data-agent=codex]').getByText('已登录', { exact: true }).waitFor();
  assert.equal((await page.locator('.agentCard').first().boundingBox())!.width, 760);
  await shot('agents');
  await command('浅色');
  await page.waitForFunction(() => document.documentElement.style.colorScheme === 'light');
  await shot('agents-light');
  await resize(390, 844);
  await shot('agents-narrow', 390, 844);
  await resize(1440, 900);
  await command('深色');
  await page.waitForFunction(() => document.documentElement.style.colorScheme === 'dark');
  const toggle = page.locator('[data-agent="' + chosen.id + '"] input[type=checkbox]');
  const changed = page.waitForResponse((r) => r.url().endsWith('/providers/' + chosen.id));
  await toggle.click();
  assert.equal((await changed).status(), 200);
  await page.waitForFunction(
    (id) =>
      !document.querySelector<HTMLInputElement>('[data-agent="' + id + '"] input[type=checkbox]')?.checked,
    chosen.id,
  );
  await esc();
  assert.equal(await input.inputValue(), 'Draft');
  assert.equal(await tab(page, 'diff').getAttribute('aria-selected'), 'true');
  await key('Shift+m');
  await page.locator('.compose .menu').waitFor();
  assert.equal(
    await page
      .getByRole('tab', {
        exact: true,
        name: ({ codex: 'Codex', claude: 'Claude', antigravity: 'AGY' } as Record<string, string>)[chosen.id],
      })
      .count(),
    0,
  );
  await esc();
  await command('English');
  await page.getByLabel('Message', { exact: true }).waitFor();
  await command('Light');
  await page.waitForFunction(() => document.documentElement.style.colorScheme === 'light');
  await tool(page, 'diff');
  await shot('light');
  await page.reload();
  await page.locator('.thread').waitFor();
  const restored = await page.evaluate(() => window.desktop.getBridgeConfig());
  assert.equal(restored.leftWidth, prefs.leftWidth);
  assert.equal(restored.rightWidth, prefs.rightWidth);
  await page.locator('.thread').first().click();
  await command('New chat');
  await page.locator('.results').waitFor({ state: 'hidden' });
  await checkTitle(en.newChatLabel, true);
  await drag(0, 210 - restored.leftWidth);
  assert.equal((await page.locator('nav').boundingBox())!.width, 210);
  const confirmFits = async () => {
    const panel = page.locator('dialog.removeDialog:modal');
    await panel.locator('.confirmRow').waitFor();
    assert.ok(
      await panel.evaluate((el) => {
        const box = el.getBoundingClientRect();
        return (
          Math.abs(box.x + box.width / 2 - innerWidth / 2) <= 1 &&
          Math.abs(box.y + box.height / 2 - innerHeight / 2) <= 1 &&
          box.left >= 0 &&
          box.right <= innerWidth &&
          box.top >= 0 &&
          box.bottom <= innerHeight &&
          [el, ...el.querySelectorAll('button')].every((n) => n.scrollWidth <= n.clientWidth)
        );
      }),
    );
  };
  await page.locator('.thread').first().hover();
  await btn('Chat actions').click();
  await btn('Rename').click();
  await page.locator('.treeRow form input').fill('Review changes');
  await page.keyboard.press('Enter');
  await page.getByText('Review changes', { exact: true }).hover();
  await btn('Chat actions').click();
  await btn('Delete').click();
  await confirmFits();
  await page.locator('.confirmRow').getByRole('button', { name: 'Delete' }).click();
  await page.locator('.thread').waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(async () => (await (await fetch('/api/state')).json()).graphs.length), 0);
  assert.throws(() => process.kill(state.nodes[0].pid, 0), { code: 'ESRCH' });
  await page.locator('.folder').hover();
  await btn('Project actions').click();
  await btn('Remove project').click();
  await confirmFits();
  await btn('Cancel').click();
  assert.equal(await page.locator('.folder').count(), 1);
  await page.locator('.folder').hover();
  await btn('Project actions').click();
  await btn('Remove project').click();
  await btn('Remove').click();
  await page.locator('.folder').waitFor({ state: 'hidden' });
  await checkTitle(en.newChatLabel, false);
  await key(',');
  await btn('Skills').click();
  await skillButton('imported-check').click();
  await library.locator('.skillDoc').getByText('Imported instructions').waitFor();
  await esc();
  await checkGrid(2);
  assert.deepEqual(await tabs.locator('span').allTextContents(), ['All', 'Built-in', 'Custom']);
  await esc();
  await page.locator('.sheet').waitFor({ state: 'hidden' });
  console.log({
    confirmationFitsAt: 210,
    workspaceRemoved: true,
    keys: true,
    threadRemoval: true,
    draftPreserved: true,
    disabledAgent: chosen.id,
  });
}
