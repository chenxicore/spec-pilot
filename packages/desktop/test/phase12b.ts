import { mkdirSync, readdirSync } from 'node:fs';
import { tab } from './tabs';
import { seed } from '../../orchestrator/test/repository';
import { join } from 'node:path';

import assert from 'node:assert/strict';
import type { Page, ElectronApplication } from 'playwright';
import { zh } from '../../ui/src/i18n';
export async function phase12b(
  app: ElectronApplication,
  page: Page,
  f: { base: string; workingDir: string },
  teams = false,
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
            '.center,.stream,.compose,.racePicker,.raceSeat,.discussCard,.discussAgain,.teamProgress,.delegation,.workerTree,.workerPanel,.settingsContent,.settingsScroll,.groups,.bookEditor,.bookRow,.bookRules,.bookOptions,.bookSegments,.bookKind,.bookPerson,.bookLinks,.bookTemplates,.bookGrid,.bookBasics,.bookSlugField,.bookHint,.bookAddRow,.bookLead,.turnPanel,.pickerBody,.bookMembers,.memberInfo,.bookHead,.menu,header',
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

  const other = join(f.base, 'project-b');
  mkdirSync(other);
  seed(other);
  const open = async (path: string) => {
    await page.evaluate((p) => window.dispatchEvent(new CustomEvent('workspace-drop', { detail: p })), path);
    await page.locator('.folder[aria-pressed=true][title="' + path + '"]').waitFor();
  };
  await open(other);
  await open(f.workingDir);
  const ready = (rows: { id: string; selectable: boolean }[]) =>
    ['codex', 'pi', 'antigravity'].every((id) => rows.some((a) => a.id === id && a.selectable));
  const settings = async () => {
    await button(zh.settings).click();
    // A cold launch may cache an incomplete offline catalog. Exercise the real refresh action once.
    if (!ready(await page.evaluate(async () => (await fetch('/api/providers')).json()))) {
      await page.locator('.groups').getByRole('button', { name: zh.agentsPage }).click();
      const refreshed = page.waitForResponse((r) => r.url().endsWith('/providers/probe'));
      await button(zh.probeAgain).click();
      assert(ready(await (await refreshed).json()), 'offline team agents not available');
      await button(zh.probeAgain).waitFor();
      console.log('refreshed offline catalog');
    }
    await button(zh.books).click();
    await page.locator('.bookTemplates button:enabled').first().waitFor();
    assert(await button(zh.newBook).isEnabled());
  };
  await settings();
  if (teams) {
    await page.getByText(zh.bookEmpty).waitFor();
    assert.equal(await page.locator('.bookTemplates button').count(), 3);
    await shot('empty-light');
    await button(zh.backToApp).click();
    await theme(true);
    await settings();
    await shot('empty-dark');
    await button(zh.backToApp).click();
    await theme(false);
    await settings();
  }
  await page.locator('.bookTemplates button').first().click();

  const editor = page.locator('.bookEditor');
  await editor.waitFor();
  await editor.getByLabel(zh.bookName, { exact: true }).fill('Release team');
  const pickerPanel = editor.locator('.turnPanel');
  const trigger = (label: string) =>
    editor.locator('.turnPicker > button').and(button(label));
  const rail = (agent: string) => pickerPanel.locator('[data-provider="' + agent + '"]');
  const level = (value: string) => pickerPanel.locator('[data-level="' + value + '"]');
  async function pick(label: string, agent: string, strength: string) {
    await trigger(label).click();
    await rail(agent).click();
    if (agent !== 'pi') assert.equal(await level('xhigh').count(), 0);
    await level(strength).click();
    await pickerPanel.waitFor({ state: 'hidden' });
  }
  async function pickerShot(name: string) {
    await trigger('架构调研').click();
    await pickerPanel.locator('.family[aria-pressed=true]').waitFor();
    assert.equal(await pickerPanel.getByRole('button', { name: zh.agentsPage, exact: true }).count(), 0);
    assert(await pickerPanel.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return getComputedStyle(el).position === 'fixed' && r.left >= 0 && r.right <= innerWidth &&
        r.top >= 0 && r.bottom <= innerHeight && ['.pickerRail', '.pickerBody', '.levelList'].every((s) => {
          const part = el.querySelector(s)!;
          const box = part.getBoundingClientRect();
          return (!box.width && innerWidth < 600) || part.contains(document.elementFromPoint(box.x + 5, box.y + 5));
        });
    }));
    await shot(name);
    await page.keyboard.press('Escape');
    await pickerPanel.waitFor({ state: 'detached' });
    assert(await trigger('架构调研').evaluate((el) => document.activeElement === el));
  }
  assert.equal(await editor.locator('.turnPicker').count(), 3);
  assert.equal(await button(zh.bookAdd).count(), 1);
  const drawer = editor.locator('.bookRules details');
  const advanced = drawer.locator('summary');
  const styleGroup = editor.getByRole('group', { name: zh.bookStyle });
  const limitGroup = editor.getByRole('group', { name: zh.bookRework });
  const roles = editor.locator('.member .bookKind');
  assert.deepEqual(await roles.evaluateAll((all) => all.map((el) => el.textContent)), [zh.bookMember, zh.bookAudit]);
  assert.equal(await drawer.getAttribute('open'), null);
  assert((await advanced.innerText()).includes(zh.pragmatic));
  await advanced.click();
  assert.equal(await styleGroup.locator('[aria-pressed=true]').innerText(), zh.pragmatic);
  assert.equal(await limitGroup.locator('[aria-pressed=true]').innerText(), '2');
  for (const label of [zh.customStyle, zh.balanced]) {
    await styleGroup.getByRole('button', { name: label }).click();
    assert.equal(await styleGroup.locator('[aria-pressed=true]').innerText(), label);
    assert((await advanced.innerText()).includes(label));
  }
  async function editorShots(suffix: string) {
    assert.equal(await drawer.getAttribute('open'), null);
    const scroller = page.locator('.settingsScroll:has(.bookEditor)');
    await scroller.evaluate((el) => { el.scrollTop = 0; });
    await page.mouse.move(10, 10);
    const grid = await editor.evaluate((el) => {
      const lead = el.querySelector('.bookLead .turnPicker > button')!.getBoundingClientRect();
      const slug = el.querySelector('.bookSlugField')!.getBoundingClientRect();
      const body = el.getBoundingClientRect();
      const rows = Array.from(el.querySelectorAll('.bookRow'));
      return {
        edges: ['.bookHead', '.bookBasics', '.bookMembers', '.bookRules', '.bookLinks'].every((sel) => {
          const rect = document.querySelector(sel)!.getBoundingClientRect();
          return Math.abs(rect.left - body.left) < 1 && Math.abs(rect.right - body.right) < 1;
        }),
        slug: Math.abs(slug.right - body.right) < 1 && slug.width < 130,
        rows: rows.every((row) => {
          const icon = row.querySelector('.bookAvatar')!.getBoundingClientRect();
          const model = row.querySelector('.turnPicker > button')!.getBoundingClientRect();
          const role = row.querySelector('.bookKind')!.getBoundingClientRect();
          return icon.width === 34 && icon.height === 34 && role.width === 82 &&
            model.left === lead.left &&
            model.width === lead.width &&
            (innerWidth < 660 ? model.top >= icon.bottom && model.width > 290 : model.width === 222);
        }),
      };
    });
    assert.deepEqual(grid, { edges: true, slug: true, rows: true });
    assert.equal(await editor.locator('.turnPicker > button svg:not(.lucide-chevron-down)').count(), 0);
    assert.equal(await editor.locator('.turnPicker > button small').count(), teams ? 4 : 3);
    await shot('playbooks-' + suffix);
    if (!teams) return;
    await advanced.click();
    await limitGroup.waitFor();
    if (suffix === 'narrow') await editor.locator('.bookLinks').scrollIntoViewIfNeeded();
    await shot('advanced-' + suffix);
    await advanced.click();
    await scroller.evaluate((el) => { el.scrollTop = 0; });
    await pickerShot('picker-' + suffix);
  }
  await pick(zh.bookLead, 'codex', 'high');
  await pick(zh.bookReview, 'pi', 'xhigh');
  const saved = async () => {
    await page.locator('.bookHead .autoSave').filter({ hasText: zh.autoSaved }).waitFor();
    return (await page.evaluate(async () => (await fetch('/api/playbooks')).json()))[0];
  };
  const piBook = await saved();
  assert.equal(piBook.style, 'balanced');
  assert.equal(piBook.members[1].effort, 'xhigh');
  await trigger(zh.bookReview).click();
  await rail('codex').click();
  assert.equal((await saved()).members[1].effort, undefined);
  assert.equal(await level('xhigh').count(), 0);
  await level('low').click();
  await styleGroup.getByRole('button', { name: zh.pragmatic }).click();
  await advanced.click();
  await trigger(zh.bookCode).click();
  await rail('codex').click();
  const custom = editor.getByLabel(zh.modelCustom, { exact: true });
  await custom.fill('fixture-model');
  await custom.press('Enter');
  await pick(zh.bookCode, 'codex', 'medium');
  if (teams) {
    await editor.getByLabel(zh.bookName, { exact: true }).fill('产品研发交付组');
    await button(zh.bookAdd).click();
    const members = editor.locator('.member');
    const rolePicker = roles.nth(2);
    const roleButton = rolePicker.locator('.choice > button');
    assert.equal((await saved()).members[2].kind, 'member');
    for (const kind of ['review', 'research', 'member']) {
      await roleButton.click();
      const options = rolePicker.getByRole('option');
      assert.equal(await options.count(), 3);
      const selected = rolePicker.locator('[role=option][aria-selected=true]');
      assert(await selected.evaluate((el) => getComputedStyle(el).outlineStyle === 'none' &&
        getComputedStyle(el).boxShadow === 'none'));
      await page.keyboard.press('ArrowDown');
      assert(await rolePicker.locator('[role=option]:focus').evaluate((el) =>
        el.matches(':focus-visible') && getComputedStyle(el).outlineWidth === '1px'));
      await page.keyboard.press('Enter');
      assert.equal(await roleButton.innerText(), kind === 'review' ? zh.bookAudit : kind === 'research' ? zh.bookResearch : zh.bookMember);
      assert.equal(await roleButton.locator('.lucide-shield-check').count(), Number(kind === 'review'));
      assert.equal((await saved()).members[2].kind, kind);
    }
    for (let i = 4; i <= 6; i++) await button(zh.bookAdd).click();
    assert.equal(await button(zh.bookAdd).count(), 1);
    assert(await button(zh.bookAdd).isDisabled());
    for (let i = 6; i >= 4; i--) await button(zh.bookDrop + ' ' + i).click();
    assert.equal(await members.count(), 3);
    for (const [i, name] of ['前端工程师', '安全审查', '架构调研'].entries()) {
      await members.nth(i).locator('.bookName > input').fill(name);
      await members
        .nth(i)
        .locator('.memberInfo > input')
        .fill([zh.bookFrontFocus, zh.bookAuditFocus, '调研现有实现，梳理依赖关系'][i]);
    }
    assert(
      await editor
        .locator('.bookBasics label')
        .last()
        .evaluate((el) => el.querySelector('input')!.clientWidth >= el.clientWidth - 3),
    );
    await trigger('架构调研').click();
    await rail('antigravity').click();
    const search = pickerPanel.getByLabel(zh.modelSearch);
    await search.fill('gemini-4-neon');
    await pickerPanel.locator('.family').waitFor();
    await search.press('Enter');
    await level('high').click();
    const agy = (await saved()).members[2];
    assert.equal(agy.model, 'gemini-4-neon-high');
    assert.equal(agy.effort, undefined);
    assert.equal(await trigger('架构调研').getAttribute('title'), 'AGY · Gemini 4 Neon · High');
    await advanced.click();
    for (const n of ['0', '1', '2', '3']) {
      await limitGroup.getByRole('button', { name: n, exact: true }).click();
      assert.equal(await limitGroup.locator('[aria-pressed=true]').innerText(), n);
      assert((await advanced.innerText()).includes(zh.bookLimit.replace('{n}', n)));
    }
    await advanced.click();
  }
  await page.locator('.bookHead .autoSave').filter({ hasText: zh.autoSaved }).waitFor();
  const link = page.locator('.bookLinks button[title="' + f.workingDir + '"]');
  await link.click();
  await page.locator('.bookLinks [aria-pressed=true]').waitFor();
  assert.equal(await link.getAttribute('aria-pressed'), 'true');
  assert(
    await editor
      .locator('.bookRow .choice > button span')
      .evaluateAll((els) => els.every((el) => el.scrollWidth <= el.clientWidth)),
  );
  const configured = await saved();
  assert.equal(configured.style, 'pragmatic');
  assert.equal(configured.lead.effort, 'high');
  assert.equal(configured.members[0].effort, 'medium');
  assert.equal(configured.members[1].effort, 'low');
  console.log('style, role efforts, Pi-only xhigh reset and autosave OK');
  await editorShots('light');
  if (teams) {
    await page.keyboard.press('Escape');
    await page.locator('.bookGrid').waitFor();
    await page.locator('.bookTemplates button').nth(1).click();
    await editor.waitFor();
    assert.equal(await editor.locator('.member').count(), 3);
    await button(zh.bookReturn).click();
    const cards = page.locator('.bookGrid button');
    await cards.nth(1).waitFor();
    const cols = () =>
      page.locator('.bookGrid').evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
    assert.equal(await cols(), 2);
    await shot('list-light');
    await size(true);
    assert.equal(await cols(), 1);
    await shot('list-narrow');
    await size();
    await button(zh.newBook).click();
    await editor.waitFor();
    assert.equal(await editor.locator('.member').count(), 0);
    await editor.getByText(zh.bookSolo).waitFor();
    assert.equal(await button(zh.bookAdd).count(), 1);
    assert.equal(await editor.locator('.bookAddRow button').count(), 1);
    assert.equal(
      await editor.locator('.bookLead strong').evaluate((el) => getComputedStyle(el).borderWidth),
      '0px',
    );
    assert.equal(await drawer.getAttribute('open'), null);
    assert.equal(await editor.locator('.bookRules textarea').evaluate((el) => getComputedStyle(el).resize), 'none');
    await advanced.click();
    assert.equal(await limitGroup.getByRole('button').count(), 4);
    assert.equal(await limitGroup.locator('[aria-pressed=true]').innerText(), '2');
    await advanced.click();
    await editor.getByPlaceholder(zh.bookSummaryHint).waitFor();
    await editor.getByPlaceholder(zh.bookRulesHint).waitFor();
    const slug = editor.getByPlaceholder('dev-flow');
    const name = editor.getByRole('textbox', { name: zh.bookName, exact: true });
    const writes: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'PUT' && r.url().includes('/api/playbooks/')) writes.push(r.postDataJSON().slug);
    });
    const pending = page.locator('.bookHead [role=status]').filter({ hasText: zh.bookPending });
    const focusStyle = (el: Element) => {
      const { borderColor, boxShadow, outlineStyle } = getComputedStyle(el);
      return { borderColor, boxShadow, outlineStyle };
    };
    await name.fill('  ');
    await editor.getByText(zh.bookNameHint).waitFor();
    await pending.waitFor();
    const focused = await name.evaluate(focusStyle);
    await name.fill('产品研发交付组');
    await editor.getByText(zh.bookNameTaken).waitFor();
    await slug.fill('dev-flow');
    await editor.getByText(zh.bookSlugTaken).waitFor();
    await name.fill(zh.bookBlank);
    for (const value of ['team', 'review', 'race', 'discuss', 'clear', 'Zed', 'a', '1x', 'bad_slug', '']) {
      await slug.fill(value);
      await pending.waitFor();
      assert.equal(await slug.getAttribute('aria-invalid'), 'true');
    }
    await editor.getByText(zh.bookSlugHint).waitFor();
    await editor.getByText(zh.bookGeneric).waitFor();
    for (const dark of [false, true]) {
      if (dark) await theme(true);
      await slug.focus();
      assert(
        await slug.evaluate((el) => {
          const css = getComputedStyle(el);
          return (
            el === document.activeElement &&
            css.borderWidth === '0px' &&
            css.outlineStyle === 'none' &&
            css.boxShadow === 'none'
          );
        }),
      );
      if (!dark) assert.deepEqual(await editor.locator('.bookSlugField').evaluate(focusStyle), focused);
      await shot(dark ? 'blank-focus-dark' : 'blank-focus-light');
    }
    assert.equal(await page.locator('.bookHead [role=alert]').count(), 0);
    assert.deepEqual(writes, []);
    await slug.fill('new-team');
    await page.locator('.bookHead .autoSave').filter({ hasText: zh.autoSaved }).waitFor();
    assert.deepEqual(writes, ['new-team']);
    await editor.getByText(zh.bookOnce.replace('{slug}', 'new-team')).waitFor();
    console.log({ invalidWrites: 0, correctedWrites: writes.length, emptyMembers: 0, unifiedFocus: true });
    await theme(false);
    await button(zh.bookRemove).click();
    await button(zh.bookDelete).click();
    await cards.first().waitFor();
    assert.equal(await cards.count(), 2);
    const [team] = await page.evaluate(async () => (await fetch('/api/playbooks')).json());
    assert.equal(team.maxRework, 3);
    assert.deepEqual(
      team.members.map((m: { kind: string }) => m.kind),
      ['member', 'review', 'member'],
    );
  }
  await button(zh.backToApp).click();
  const chip = compose.locator('.teamChip');
  await chip.getByText((teams ? '产品研发交付组' : 'Release team') + ' · /dev-flow').waitFor();
  for (const dark of [true, false]) {
    await theme(dark);
    await settings();
    await page.locator('.bookGrid button').first().click();
    await editor.waitFor();
    if (!dark) await size(true);
    await editorShots(dark ? 'dark' : 'narrow');
    if (teams && !dark) {
      await page.locator('.bookLinks').scrollIntoViewIfNeeded();
      await shot('editor-narrow-bottom');
    }
    await size();
    await button(zh.backToApp).click();
  }
  await open(other);
  await chip.waitFor({ state: 'hidden' });
  const invoke = async () => {
    await button(zh.stop).waitFor({ state: 'hidden' });
    await input.fill('/');
    await compose.locator('.slash').getByText('/dev-flow', { exact: true }).waitFor();
    assert.deepEqual((await compose.locator('.slash button span').allTextContents()).slice(0, 5), [
      '/review',
      '/clear',
      '/race',
      '/discuss',
      '/dev-flow',
    ]);
    await compose.locator('.slash').getByText('/dev-flow', { exact: true }).click();
    await chip.waitFor();
  };
  await invoke();
  await button(zh.teamOff).click();
  await chip.waitFor({ state: 'hidden' });
  await input.fill('直连探针');
  await button(zh.send).click();
  await page.locator('.stream').getByText('直连完成。', { exact: true }).first().waitFor();
  assert.equal(JSON.parse((await state()).nodes[0].detail).orchestrationMode, 'direct');
  await invoke();
  await button(zh.permission).click();
  await compose.locator('.permissionChoice [role=option]').last().click();
  assert.equal(await button(zh.permission).innerText(), zh.managedPermission);
  await input.fill('Implement Playbook check');
  await button(zh.send).click();
  await page.locator('.stream .leadText.summary').getByText('Delivery summary').waitFor();
  const progress = page.locator('.teamProgress');
  const toggle = progress.locator(':scope > button');
  assert.equal(await progress.count(), 1);
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await page.locator('.leadText.summary').getByText('Delivery summary').waitFor();
  await progress.getByText(zh.PASS, { exact: false }).waitFor({ state: 'hidden' });
  await progress.getByText(zh.CHANGES_REQUESTED, { exact: true }).first().waitFor();
  if (teams) await shot('team-folded');
  await toggle.click();
  await page.locator('.dispatchRow button.delegation').first().click();
  await page.locator('.workerPanel:visible').waitFor();
  await chip.getByText(/dev-flow/).waitFor();
  if (teams) {
    await page.locator('.dispatchRow button.delegation').getByText('前端工程师').first().waitFor();
    assert.match(await tab(page, 'worker').first().innerText(), /前端工程师/);
  }
  await shot('playbook-worker');
  const data = await state();
  assert(data.nodes.some((n: { detail: string }) => JSON.parse(n.detail).playbookId));
  assert(data.nodes.some((n: { detail: string }) => JSON.parse(n.detail).model === 'fixture-model'));
  assert.equal(data.graphs[0].status, 'done');
  const team = data.nodes.filter((n: { detail: string }) => JSON.parse(n.detail).kind);
  assert(team.some((n: { writeAccess: number }) => n.writeAccess));
  for (const n of team) assert.equal(JSON.parse(n.detail).permission, n.writeAccess ? 'managed' : 'read-only');
  await page.locator('.delegation').getByText(zh.CHANGES_REQUESTED, { exact: true }).first().waitFor();
  await page.locator('.delegation').getByText(zh.PASS, { exact: false }).first().waitFor();
  // The next turn must actually use the same team, not just display a stale chip.
  const sendDraft = async (text: string) => {
    await input.fill(text);
    const [request] = await Promise.all([
      page.waitForRequest((r) => r.url().endsWith('/turns') && r.method() === 'POST'),
      compose.getByRole('button', { name: zh.send, exact: true }).click(),
    ]);
    return request.postDataJSON();
  };
  const posted = await sendDraft('simple question?');
  assert.equal(posted.graphId, data.graphs[0].id);
  assert.equal(posted.playbookId, configured.id);
  assert.equal(posted.orchestrationMode, 'coordinated');
  await page.locator('.stream').getByText('Direct answer', { exact: true }).waitFor();
  await button(zh.stop).waitFor({ state: 'hidden' });
  await page.reload();
  await chip.getByText(/dev-flow/).waitFor();
  await open(f.workingDir);
  const direct = async () => {
    await chip.waitFor({ state: 'hidden' });
    const body = await sendDraft('直连探针');
    assert.equal(body.playbookId, null);
    assert.equal(body.orchestrationMode, 'direct');
    await page.locator('.stream').getByText('直连完成。', { exact: true }).first().waitFor();
    await button(zh.stop).waitFor({ state: 'hidden' });
    assert.equal(await chip.count(), 0);
  };
  await chip.getByText(/dev-flow/).waitFor();
  await button(zh.teamOff).click();
  await direct();
  await page.reload();
  await page.locator('.stream').getByText('直连完成。', { exact: true }).first().waitFor();
  await button('Agent').filter({ hasNotText: zh.noAgent }).waitFor();
  assert.equal(await chip.count(), 0);
  await button(zh.newChat).click();
  await chip.getByText(/dev-flow/).waitFor();
  await input.fill('/');
  await compose.locator('.slash button:has(.lucide-check)').getByText('/dev-flow', { exact: true }).click();
  await direct();
  console.log('default A, persistent team B, history reload, close via chip & menu, direct override, worker tab OK');
  if (!teams) {
    await input.fill('/discuss');
    await compose.locator('.slash').getByText('/discuss', { exact: true }).click();
    assert(await button(zh.permission).isDisabled());
    assert.equal(await button(zh.permission).innerText(), zh.readOnly);
    return;
  }
  const folder = join(f.base, 'web-performance');
  mkdirSync(folder);
  await open(folder);
  await theme(false);
  await input.fill('/discuss');
  await compose.locator('.slash').getByText('/discuss', { exact: true }).click();
  await button(zh.discussAdd).click();
  const model = async (label: string, name: string) => {
    await button(label).click();
    const field = page.getByLabel(zh.modelCustom, { exact: true });
    await field.fill(name);
    await field.press('Enter');
  };
  for (const letter of 'ABC') {
    await button(zh.discussPick + ' ' + letter).click();
    await compose.getByRole('option', { name: 'Codex', exact: true }).click();
    await model(zh.discussModel + ' ' + letter, 'fast-' + letter.toLowerCase());
  }
  assert.equal(await button(zh.isolation).count(), 0);
  assert(await button(zh.permission).isDisabled());
  assert((await button(zh.permission).innerText()).includes(zh.readOnly));
  await input.fill('如何优化首页加载速度？');
  await shot('discuss-picker');
  await size(true);
  await shot('discuss-picker-narrow');
  await size();
  await button(zh.send).click();
  const card = page.locator('.discussCard');
  await card.getByText('最终建议', { exact: true }).first().waitFor();
  await button(zh.discussAgain).waitFor();
  assert.equal(await card.locator('.raceRow').count(), 3);
  await button(zh.stop).waitFor({ state: 'detached' });
  assert.equal(await input.getAttribute('placeholder'), zh.messageOrDropFiles);
  await shot('discuss-light');
  await theme(true);
  await shot('discuss-dark');
  await theme(false);
  await size(true);
  await shot('discuss-narrow');
  await size();
  await card.locator('.discussionSources summary').click();
  await card.getByText('首屏请求应优先做缓存。', { exact: false }).waitFor();
  await card.locator('.raceOpen').first().click();
  const panel = page.locator('.workerPanel:visible');
  await panel.getByText('首屏资源应按路由拆分。').waitFor();
  assert.equal(await panel.locator('.raceTools,.raceChanges,iframe').count(), 0);
  await shot('discuss-panel');
  await model(zh.synthModel, 'second-judge');
  await button(zh.discussAgain).click();
  await card.locator('.discussionSummary').nth(1).getByText('最终建议', { exact: true }).waitFor();
  // Live markdown arrives before the host has reaped the process and committed the terminal row.
  await button(zh.stop).waitFor({ state: 'detached' });
  await button(zh.discussAgain).waitFor();
  const snapshot = await state();
  const lanes = snapshot.nodes.filter((n: { slot: string }) => n.slot?.startsWith('discuss-'));
  assert.equal(lanes.length, 5);
  assert(lanes.every((n: { writeAccess: number; worktreeId?: string; status: string }) =>
    n.writeAccess === 0 && !n.worktreeId && n.status === 'passed'));
  assert.equal(JSON.parse(lanes.at(-1).detail).model, 'second-judge');
  assert.deepEqual(readdirSync(folder), []);
  assert(await input.isEnabled());
  await input.fill('Follow16');
  await button(zh.send).click();
  await page.locator('.stream').getByText('fresh:latest', { exact: true }).first().waitFor();
  await button(zh.stop).waitFor({ state: 'detached' });
  assert.equal((await state()).nodes.at(-1).status, 'done');
  console.log('discussion non-Git, 3 readers, summary, resynthesis, answer panel, one-shot follow-up OK');
}
