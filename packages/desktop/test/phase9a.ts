import { seedTeam, selectTeam } from './slash-team';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import type { Page, ElectronApplication } from 'playwright';
import { zh } from '../../ui/src/i18n';
export async function phase9a(app: ElectronApplication, page: Page, f: { base: string; workingDir: string }) {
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
          document.querySelectorAll('.center,.stream,.compose,.delegation,.workerTree,header'),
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
  await seedTeam(page);
  await theme(false);
  await selectTeam(page);
  assert.equal(await button('Agent').innerText(), 'Codex');
  await page
    .getByLabel(zh.message, { exact: true })
    .fill(
      '实现订单汇总，只统计已确认的订单。请 Codex 在隔离分支实现，AGY 并行分析边界条件，最后让 Codex 独立复核。',
    );
  await button(zh.send).click();
  try {
    await page
      .locator('.leadText.summary')
      .getByText(/独立复核通过/)
      .waitFor();
  } catch (e) {
    console.error((await state()).nodes.map((n: any) => [n.roleId, n.status, n.error]));
    throw e;
  }
  // The final text can stream before the graph's terminal transaction.
  await button(zh.stop).waitFor({ state: 'detached' });
  const s = await state();
  assert.equal(s.graphs[0].lead, 'codex');
  assert.equal(s.graphs[0].status, 'done');
  const [plan, writer, analyst, other, wake, review, summary] = s.nodes;
  assert.equal(wake.slot, 'lead');
  const meta = (n: any) => JSON.parse(n.detail);
  assert.equal(meta(writer).evidence, 'reviewed');
  assert.ok(meta(writer).started < meta(analyst).ended && meta(analyst).started < meta(writer).ended);
  assert.notEqual(plan.sessionId, other.sessionId);
  assert.equal(summary.provider, plan.provider);
  assert.ok(meta(summary).started >= Math.max(...s.nodes.slice(1, -1).map((n: any) => meta(n).ended)));
  assert.equal(review.status, 'passed');
  assert.equal(await page.locator('.delegation').count(), 4);
  assert.equal(await page.locator('.workerTree button').count(), 4);
  assert.equal(await page.locator('.leadText.summary button,.stream .decision').count(), 0);
  assert.equal((await page.locator('.delegation').first().boundingBox())!.height, 38);
  await shot('main-light');
  await page.locator('.delegation').first().click();
  await page
    .locator('.brief')
    .getByText(/委派任务/)
    .waitFor();
  await page.locator('.workerFiles button').waitFor();
  await shot('worker-light');
  await page.locator('.workerFiles button').click();
  await page
    .locator('.diffPanel:not([hidden])')
    .getByText(/confirmed/)
    .first()
    .waitFor();
  await button(zh.results).click();
  assert.equal(await page.locator('.stream button.delegation').count(), 4);
  await theme(true);
  await shot('main-dark');
  await page.locator('.workerTree button').first().click();
  await shot('worker-dark');
  await page.locator('.thread').click();
  await page.reload();
  await page.locator('.delegation').first().waitFor();
  assert.equal(await page.locator('.workerTree button').count(), 4);
  await size(true);
  await shot('narrow');
  await size();
  await page.locator('.branch summary').click();
  await button(zh.mergeToMain).click();
  await page.locator('.branch').waitFor({ state: 'detached' });
  assert.match(readFileSync(join(f.workingDir, 'orders.mjs'), 'utf8'), /confirmed/);
  console.log({ lead: s.graphs[0].lead, workers: 4, parallel: true, merged: true });
}
