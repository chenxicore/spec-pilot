import { readFileSync, existsSync } from 'node:fs';
import { basename, join } from 'node:path';

import assert from 'node:assert/strict';
import type { Page, ElectronApplication } from 'playwright';
import { zh } from '../../ui/src/i18n';
export async function phase12d(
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
  async function size(narrow = false, width = 1440) {
    const wh = narrow ? [390, 844] : [width, 900];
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
            '.center,.stream,.compose,.raceCard,.raceAnswer,.raceReport,.racePicker,.raceToolbar,.raceSeat,.raceRow,.raceTools,.raceActions,.workerTree,.workerPanel,.raceConversation,.stepRows,.settingsContent,.settingsScroll,.groups,.bookEditor,.bookRow,.bookRules,.bookLinks,.bookStrip,.menu,header',
          ),
          (el) => el.scrollWidth - el.clientWidth,
        ),
      ),
    );
    const clipped = await page.locator('.raceCard').evaluateAll((cards) =>
      cards.flatMap((el) => {
        const stream = el.closest('.stream')!.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        const bad = [];
        if (box.left < Math.max(0, stream.left) || box.right > Math.min(innerWidth, stream.right))
          bad.push('card');
        for (const part of el.querySelectorAll('.raceHeading,.raceOpen,.raceActions,.raceAnswer,.raceReport')) {
          const range = document.createRange();
          range.selectNodeContents(part);
          const bounds = part.getBoundingClientRect();
          const left = Math.max(box.left, bounds.left);
          const right = Math.min(box.right, bounds.right);
          for (const rect of Array.from(range.getClientRects()))
            if (rect.width && (rect.left < left - 1 || rect.right > right + 1))
              bad.push([part.className, left, rect.left, right, rect.right]);
        }
        return bad;
      }),
    );
    const path = join(f.base, name + '.png');
    await page.screenshot({ path, scale: 'css' });
    console.log({ path, overflow, clipped });
    assert.deepEqual(clipped, []);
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
  const picker = compose.locator('.racePicker');
  const card = page.locator('.raceCard').last();
  const panel = page.locator('.workerPanel:visible');
  const tabs = page.locator('.workspaceTab[data-kind=worker] [role=tab]');
  const view = async (expected: string) => {
    let seen: string[] = [];
    for (let i = 0; i < 60; i++) {
      await page.waitForTimeout(75);
      seen = await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]
          .contentView.children.filter((v) => v.getVisible())
          .map((v) => (v as Electron.WebContentsView).webContents.getTitle()),
      );
      if (expected ? seen.length === 1 && seen[0] === expected : !seen.length) break;
    }
    assert.deepEqual(seen, expected ? [expected] : []);
  };
  async function openRace() {
    await input.fill('/race');
    await compose.locator('.slash').getByText('/race', { exact: true }).click();
    await picker.waitFor();
  }
  async function pick(models: string[]) {
    await openRace();
    await button(zh.raceThird).click();
    assert.equal(await picker.locator('.raceSeat').count(), 3);
    await button(zh.delete + ' C').click();
    assert.equal(await picker.locator('.raceSeat').count(), 2);
    if (models.length === 3) await button(zh.raceThird).click();
    for (const [i, value] of models.entries()) {
      const letter = 'ABC'[i];
      const seat = button(zh.racePick + ' ' + letter);
      await seat.click();
      await picker.getByRole('option', { name: /Codex/ }).click();
      await button(zh.raceModel + ' ' + letter).click();
      const custom = picker.getByLabel(zh.modelCustom, { exact: true });
      await custom.fill(value);
      await custom.press('Enter');
    }
  }
  const label = (text: string, name = 'AGY') => text.replace('{name}', name);
  const judgeToggle = button(zh.raceChooseJudge);
  const judgeMenu = card.locator('.judgeSplit .menu');
  const selectedJudge = judgeMenu.locator('[aria-selected=true]');
  const requests: (string | undefined)[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/compareReview'))
      requests.push(request.postDataJSON().provider);
  });
  async function inspectMenu(name: string) {
    await judgeToggle.click();
    await judgeMenu.getByText(zh.raceChooseJudge, { exact: true }).waitFor();
    assert.equal(await selectedJudge.innerText(), 'AGY\n' + zh.raceRecommended);
    assert.equal(await selectedJudge.locator('svg').count(), 2);
    assert(await judgeMenu.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return rect.top >= 0 && rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
    }));
    assert(await card.locator('.raceActions').evaluate((row) =>
      Array.from(row.querySelectorAll(':scope > button, .judgeRun, .choice > button')).every(
        (el) => el.getBoundingClientRect().height === 34 && el.scrollWidth <= el.clientWidth,
      )));
    await page.mouse.move(10, 10);
    await shot(name);
    await page.keyboard.press('ArrowUp');
    assert.match(await judgeMenu.locator(':focus').innerText(), /Codex/);
    await page.keyboard.press('ArrowDown');
    assert.match(await judgeMenu.locator(':focus').innerText(), /AGY/);
    await page.keyboard.press('Escape');
    await judgeMenu.waitFor({ state: 'hidden' });
    assert(await judgeToggle.evaluate((el) => document.activeElement === el));
  }
  async function switchJudge(text: string) {
    const count = requests.length;
    await judgeToggle.click();
    await judgeMenu.getByRole('option', { name: /Codex/ }).click();
    await judgeMenu.waitFor({ state: 'hidden' });
    assert.equal(await card.locator('.judgeRun').innerText(), label(text, 'Codex'));
    assert.equal(requests.length, count);
    await button(label(text, 'Codex')).click();
  }
  async function submit(action: string = label(zh.raceCompare), prompt = 'Race fixture · Compare two dashboard layouts') {
    await input.fill(prompt);
    await button(zh.send).click();
    await picker.waitFor({ state: 'hidden' });
    await page
      .locator('.raceCard')
      .last()
      .getByRole('button', { name: action })
      .and(page.locator(':enabled'))
      .waitFor();
  }
  await input.fill('/review');
  await input.press('Enter');
  const banner = page.locator('footer > [role=alert]');
  await banner.getByText(zh.needsTurn).waitFor();
  assert.ok(await banner.evaluate((el) => {
    const [message, close] = Array.from(el.children, (child) => child.getBoundingClientRect());
    return message.right <= close.left && Math.abs(message.top + message.bottom - close.top - close.bottom) < 2;
  }));
  await banner.locator('button').click();
  await button(zh.permission).click();
  await compose.locator('.permissionChoice [data-value=managed]').click();
  await openRace();
  assert.equal(await button(zh.permission).innerText(), zh.managedPermission);
  await picker.getByText('2/3').waitFor();
  await button(zh.raceExit).click();
  await picker.waitFor({ state: 'detached' });
  await pick(['first', 'race-fail']);
  assert.equal(await button(zh.permission).innerText(), zh.managedPermission);
  await submit();
  assert((await state()).nodes.every((n: { detail: string }) => JSON.parse(n.detail).permission === 'managed'));
  assert.deepEqual((await state()).nodes.map((n: { status: string }) => n.status).sort(), [
    'failed',
    'passed',
  ]);
  await input.fill('保留我的代码对比草稿');
  await input.press('Enter');
  await banner.getByText(zh.racePending).waitFor();
  assert.equal(await input.inputValue(), '保留我的代码对比草稿');
  assert.equal((await state()).trees.length, 2);
  await input.fill('');
  await banner.locator('button').click();
  await button(zh.raceDiscard).click();
  await button(zh.raceConfirm).click();
  await card.getByText(zh.raceLost, { exact: true }).first().waitFor();
  assert.equal((await state()).trees.length, 0);
  assert(!existsSync(join(f.workingDir, 'index.html')));
  await button(zh.newChat).click();
  await pick(['race-fail', 'race-fail']);
  await submit(zh.raceCleanup);
  const failed = await state();
  const failedNodes = failed.nodes.filter((n: { graphId: string }) => n.graphId === failed.trees[0].graphId);
  assert.deepEqual(failedNodes.map((n: { status: string }) => n.status), ['failed', 'failed']);
  assert.equal(await card.locator('.raceActions .choice').count(), 0);
  assert.equal(await card.locator('.judgeSplit').count(), 0);
  assert.equal(await card.locator('.raceActions button').count(), 1);
  assert(await input.isEnabled());
  if (await panel.isVisible()) await button(zh.closeResults).click();
  await size(true);
  await shot('failed-narrow');
  await button(zh.raceCleanup).click();
  await card.getByText(zh.raceEnded, { exact: true }).waitFor();
  await compose.locator('textarea:enabled').waitFor();
  assert.equal((await state()).trees.length, 0);
  await size();
  await button(zh.newChat).click();
  await button('Agent').click();
  await page.locator('.turnPanel [data-provider="antigravity"]').click();
  await page.keyboard.press('Escape');
  assert.match(await button('Agent').innerText(), /AGY/);
  await pick(['plan-cache', 'plan-fresh', 'plan-guard']);
  await button(zh.permission).click();
  const modes = compose.locator('.permissionChoice [role=option]');
  assert.equal(await modes.count(), 3);
  await modes.filter({ hasText: zh.managedPermission }).click();
  assert.equal(await button(zh.permission).innerText(), zh.managedPermission);
  const restrict = async (readOnly: boolean) => {
    await button(zh.settings).click();
    await button(zh.orchestration).click();
    await page.locator('details.advanced summary').click();
    const saved = page.waitForResponse(r => r.url().includes('/api/settings/') && r.request().method() === 'POST');
    await page.locator('.roleColumns input[type=checkbox]').setChecked(readOnly);
    assert((await saved).ok());
    await button(zh.backToApp).click();
    await button(zh.permission).filter({ hasText: readOnly ? zh.readOnly : zh.managedPermission }).waitFor();
  };
  await restrict(true);
  assert(await button(zh.permission).isDisabled());
  assert.equal(await button(zh.permission).innerText(), zh.readOnly);
  assert.equal(await compose.locator('.raceLead').innerText(), 'AGY');
  await submit(label(zh.raceSynthesize), '如何兼顾查询速度与数据时效？请只给方案，不修改文件。');
  const answers = await card.locator('.raceAnswer').allInnerTexts();
  assert.equal(new Set(answers).size, 3);
  assert(!await card.locator('.adopt').count());
  assert(!await card.getByText(zh.raceNote).count());
  const before = await state();
  assert.equal(before.trees.length, 3);
  const graph = before.trees[0].graphId;
  const lanesOnly = before.nodes.filter((n: { graphId: string }) => n.graphId === graph);
  assert.equal(lanesOnly.length, 3);
  assert(lanesOnly.every((n: { detail: string; writeAccess: number }) =>
    JSON.parse(n.detail).files === 0 && JSON.parse(n.detail).permission === 'read-only' && n.writeAccess === 0));
  const lead = (snapshot: typeof before) => snapshot.graphs.find((g: { id: string }) => g.id === graph).lead;
  assert.equal(lead(before), 'antigravity');
  assert.match(await button('Agent').innerText(), /AGY/);
  assert.equal(await card.locator('.raceOpen em').count(), 0);
  assert.equal(await card.locator('.judgeRun').innerText(), label(zh.raceSynthesize));
  assert(await card.locator('.userMessage').evaluate((wrap) =>
    Math.abs(wrap.getBoundingClientRect().right - wrap.querySelector('.user')!.getBoundingClientRect().right) < 1,
  ));
  await card.locator('.raceOpen').first().click();
  await panel.locator('.liveAgent').waitFor();
  assert.match(await panel.locator('.liveAgent').innerText(), /Codex.*plan-cache/s);
  assert.equal(await panel.locator('.raceTools').count(), 0);
  assert.equal(await panel.getByText(zh.unreviewed).count(), 0);
  await view('');
  await page.mouse.move(10, 10);
  await shot('session-light');
  await theme(true);
  await shot('session-dark');
  await size(true);
  await shot('session-narrow');
  await size();
  await theme(false);
  if (await panel.isVisible()) await button(zh.closeResults).click();
  await inspectMenu('judge-light');
  await theme(true);
  await inspectMenu('judge-dark');
  await theme(false);
  await size(true);
  await inspectMenu('judge-narrow');
  await size();
  assert.equal(requests.length, 0);
  await card.locator('.raceOpen').first().click();
  await panel.waitFor();
  assert.equal(await tabs.count(), 3);
  await switchJudge(zh.raceSynthesize);
  const report = card.locator('.raceReport');
  await report.getByText('综合最优结论', { exact: true }).waitFor();
  await card.getByText(zh.raceEnded, { exact: true }).waitFor();
  await tabs.first().waitFor({ state: 'detached' });
  await page.locator('.center + .split').waitFor({ state: 'hidden' });
  assert.equal(await card.locator('.raceActions').count(), 0);
  const closed = await state();
  assert.equal(closed.trees.length, 0);
  assert.equal(closed.graphs.find((g: { id: string }) => g.id === graph).status, 'done');
  assert(JSON.parse(closed.nodes.at(-1).detail).autoClosed);
  assert(lanesOnly.every((n: { workingDir: string }) => n.workingDir && !existsSync(n.workingDir)));
  assert.deepEqual(requests, ['codex']);
  assert.equal((await state()).nodes.at(-1).provider, 'codex');
  const conclusion = await report.innerText();
  await page.mouse.move(10, 10);
  assert.equal(await input.getAttribute('placeholder'), zh.messageOrDropFiles);
  await input.fill('P0 那个怎么改？');
  await shot('synthesis-light');
  await theme(true);
  await shot('synthesis-dark');
  await theme(false);
  await size(true);
  await report.scrollIntoViewIfNeeded();
  await shot('synthesis-narrow');
  const follow = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/turns'));
  await input.press('Enter');
  assert.equal((await follow).postDataJSON().graphId, graph);
  await page.locator('.streamInner .turn').last().locator('.replyFooter').waitFor();
  await compose.locator('.stopTurn').waitFor({ state: 'hidden' });
  const next = await state();
  assert.equal(next.nodes.at(-1).prompt, 'P0 那个怎么改？');
  assert.equal(next.nodes.at(-1).status, 'done');
  assert.equal(next.graphs.find((g: { id: string }) => g.id === graph).status, 'done');
  await card.getByText(zh.raceEnded, { exact: true }).waitFor();
  await compose.locator('textarea:enabled').waitFor();
  assert.equal((await state()).trees.length, 0);
  assert(lanesOnly.every((n: { workingDir: string }) => n.workingDir && !existsSync(n.workingDir)));
  assert.deepEqual(await card.locator('.raceAnswer').allInnerTexts(), answers);
  assert.equal(await report.innerText(), conclusion);
  assert.equal(lead(await state()), 'antigravity');
  assert.match(await button('Agent').innerText(), /AGY/);
  await input.fill('继续讨论');
  assert.equal(await input.inputValue(), '继续讨论');
  await input.fill('');
  await size();
  console.log({ answerCount: answers.length, synthesisRetained: true, emptyTrees: 0, unlocked: true });
  await button(zh.newChat).click();
  await pick(['plan-cache', 'plan-fresh']);
  assert(await button(zh.permission).isDisabled());
  assert.equal(await button(zh.permission).innerText(), zh.readOnly);
  await input.fill('如何兼顾查询速度与数据时效？os-proof');
  await input.press('Enter');
  await compose.locator('.stopTurn').waitFor();
  await button(zh.newTab).click();
  await page.locator('.toolCards [data-tool=files]').click();
  const filesTab = page.locator('.workspaceTab[data-kind=files] [aria-selected=true]');
  await filesTab.waitFor();
  await input.fill('排队继续完善方案');
  await input.press('Enter');
  await page.locator('.queueItem').waitFor();
  assert.equal(await page.locator('.queueItem').getByText(zh.queueSteer).count(), 0);
  await page.locator('.queueItem').waitFor({ state: 'detached' });
  await page.locator('.streamInner .turn').last().locator('.replyFooter').waitFor();
  await compose.locator('.stopTurn').waitFor({ state: 'hidden' });
  const queued = await state();
  assert.equal(queued.trees.length, 0);
  assert.equal(queued.nodes.at(-1).prompt, '排队继续完善方案');
  assert.equal(queued.nodes.at(-1).status, 'done');
  assert.equal(queued.nodes.at(-1).reply, '已结合两份方案继续。');
  await tabs.first().waitFor({ state: 'detached' });
  assert(await filesTab.isVisible(), 'race cleanup must preserve the active file panel');
  console.log({ queuedRace: true, filesTabRetained: true });
  if (await panel.isVisible()) await button(zh.closeResults).click();
  await restrict(false);
  await button(zh.newChat).click();
  await page.evaluate(async () => {
    const id = (await (await fetch('/api/state')).json()).workspaces[0].id;
    const response = await fetch('/api/settings/' + id, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ preview: 'npm run dev' }),
    });
    if (!response.ok) throw Error(await response.text());
  });
  const models = ['gpt-5.4', 'gpt-5.3-codex', 'gpt-5.4'];
  await pick(models);
  await picker.getByText('3/3').waitFor();
  assert.equal(await button(zh.raceThird).count(), 0);
  assert.equal(await page.locator('.empty h2').innerText(), zh.raceTitle);
  assert.equal(await page.locator('.empty span').innerText(), zh.raceHint);
  assert.equal(await page.locator('.empty .racePath').innerText(), f.workingDir);
  await button(zh.collapseSidebar).click();
  await page.locator('nav').waitFor({ state: 'hidden' });
  const project = page.locator('.headerTitle .headerProject');
  assert.equal(await project.innerText(), basename(f.workingDir));
  assert.equal(await project.getAttribute('title'), f.workingDir);
  assert(await project.evaluate((el) => el.clientWidth >= el.scrollWidth));
  await page.mouse.move(10, 10);
  for (const [suffix, dark, narrow] of [
    ['light', false, false],
    ['dark', true, false],
    ['narrow', false, true],
  ] as const) {
    await theme(dark);
    await size(narrow);
    await shot('picker-' + suffix);
    const rows = await picker.locator('.raceSeat').evaluateAll((seats) =>
      seats.map((row) =>
        Array.from(row.querySelectorAll('.choice > button'), (el) => {
          const { x, y, width } = el.getBoundingClientRect();
          return { x, y, width };
        }),
      ),
    );
    assert.equal(rows.length, 3);
    for (const row of rows) {
      assert.equal(row.length, 2);
      assert.equal(row[0].y, row[1].y);
      assert.deepEqual(row.map(({ x, width }) => [x, width]), rows[0].map(({ x, width }) => [x, width]));
    }
  }
  await size();
  await theme(false);
  await submit();
  const success = await state();
  assert.equal(success.trees.length, 3);
  assert.equal(new Set(success.trees.map((t: { port: number }) => t.port)).size, 3);
  const lanes = success.nodes.filter((n: { graphId: string }) => n.graphId === success.trees[0].graphId);
  assert.equal(lanes.length, 3);
  const samples: string[] = [];
  for (const [i, n] of lanes.entries()) {
    assert.equal(n.slot, 'race-' + 'abc'[i]);
    assert.equal(n.status, 'passed');
    assert.equal(n.provider, 'codex');
    assert.equal(JSON.parse(n.detail).model, models[i]);
    assert(n.sessionId && success.trees.some((tree: { id: string }) => tree.id === n.worktreeId));
    samples.push(readFileSync(join(n.workingDir, 'index.html'), 'utf8'));
  }
  for (const key of ['worktreeId', 'sessionId', 'workingDir'])
    assert.equal(new Set(lanes.map((n: Record<string, string>) => n[key])).size, 3);
  assert.notEqual(samples[0], samples[2]);
  assert(!existsSync(join(f.workingDir, 'index.html')));
  await card.locator('.raceOpen').first().click();
  await view(models[0]);
  assert.equal(await tabs.count(), 3);
  assert.deepEqual(await panel.locator('.raceTools > div button').allInnerTexts(), [
    zh.raceSession, zh.changes + ' (1)', zh.preview,
  ]);
  assert.equal(await card.locator('.raceOpen em').count(), 3);
  assert.equal(await card.locator('.raceOpen').filter({ hasText: zh.racePort }).count(), 0);
  await tabs.nth(1).click();
  await view(models[1]);
  await panel.locator('.raceTools button').nth(1).click();
  await panel.locator('pre').filter({ hasText: models[1] }).waitFor();
  await view('');
  await panel.getByText(zh.raceSession, { exact: true }).click();
  await panel.getByText('Created ' + models[1], { exact: true }).waitFor();
  await view('');
  await panel.getByText(zh.preview, { exact: true }).click();
  await view(models[1]);
  await tabs.first().click();
  await view(models[0]);
  await button(label(zh.raceCompare)).click();
  await card
    .locator('.raceReport')
    .getByText(/promptChars=/)
    .waitFor();
  await card.locator('.raceRow .adopt:enabled').first().waitFor();
  const judged = await state();
  const judge = judged.nodes.find((n: { graphId: string; slot: string }) =>
    n.graphId === success.trees[0].graphId && n.slot === 'race-judge');
  assert.deepEqual(requests, ['codex', undefined]);
  assert.equal(judge.provider, 'antigravity');
  assert.equal(judge.writeAccess, 0);
  assert(judge.sessionId);
  assert(
    !judged.nodes.some(
      (n: { slot: string; sessionId: string }) => n.slot !== 'race-judge' && n.sessionId === judge.sessionId,
    ),
  );
  assert.equal(judged.trees.length, 3);
  await judgeToggle.click();
  await view('');
  await page.keyboard.press('Escape');
  await view(models[0]);
  await switchJudge(zh.raceCompare);
  await card
    .locator('.raceReport')
    .getByText(/92\/100/)
    .waitFor();
  await card.locator('.raceRow .adopt:enabled').first().waitFor();
  assert.equal((await state()).trees.length, 3);
  assert.deepEqual(requests, ['codex', undefined, 'codex']);
  assert.equal((await state()).nodes.at(-1).provider, 'codex');
  console.log({ judgeRequests: requests, keyboard: true, selectionOnly: true });
  await panel.locator('.raceTools button').nth(1).click();
  await view('');
  await panel.locator('pre').filter({ hasText: models[0] }).waitFor();
  await shot('compare-light');
  await size(false, 960);
  await page.locator('.center + .split').waitFor();
  await shot('compare-split');
  await size();
  await theme(true);
  await shot('compare-dark');
  await size(true);
  await shot('compare-narrow');
  await button(zh.closeResults).click();
  await shot('candidates-narrow');
  await card.locator('.raceOpen').first().click();
  await size();
  await theme(false);
  await panel.getByText(zh.preview, { exact: true }).click();
  await view(models[0]);
  await tabs.nth(1).click();
  await view(models[1]);
  await panel.getByRole('button', { name: zh.raceService }).click();
  await view('service-' + models[1]);
  const live = await state();
  assert.equal(live.trees.filter((t: { previewRunning: number }) => t.previewRunning).length, 1);
  assert.equal(await card.locator('.raceOpen').filter({ hasText: zh.racePort }).count(), 1);
  console.log({ supervisedPort: live.trees.find((t: { previewRunning: number }) => t.previewRunning).port });
  await tabs.last().click();
  await view(models[2]);
  await panel.locator('.adopt:enabled').click();
  await card.getByText(zh.raceWinner, { exact: true }).waitFor();
  await view('');
  assert.equal((await state()).trees.length, 0);
  assert.equal(readFileSync(join(f.workingDir, 'index.html'), 'utf8'), samples[2]);
  assert(lanes.every((n: { workingDir: string }) => !existsSync(n.workingDir)));
  console.log({
    isolatedFailure: true,
    discarded: true,
    previews: 3,
    models,
    judge: judge.provider,
    readOnly: true,
    adopted: 'C',
    remainingTrees: 0,
  });
}
