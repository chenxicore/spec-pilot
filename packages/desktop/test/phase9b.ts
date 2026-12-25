import { seedTeam, selectTeam } from './slash-team';
import { join } from 'node:path';

import assert from 'node:assert/strict';
import type { Page, ElectronApplication } from 'playwright';
import { zh } from '../../ui/src/i18n';
export async function phase9b(app: ElectronApplication, page: Page, f: { base: string; workingDir: string }) {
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
  await button('Agent').click();
  await page.getByRole('tab', { name: 'Codex', exact: true }).click();
  await page.keyboard.press('Escape');
  const send = async (s: string) => {
    await page.getByLabel(zh.message, { exact: true }).fill(s);
    await button(zh.send).click();
  };
  assert.equal(await page.locator('.teamChip').count(), 0);
  await send('直连探针 并行然后审查');
  await page.getByText('直连完成。', { exact: true }).waitFor();
  const first = await state();
  assert.equal(first.nodes.length, 1);
  assert.equal(JSON.parse(first.nodes[0].detail).orchestrationMode, 'direct');
  await page.evaluate(async () => {
    const id = (await (await fetch('/api/state')).json()).workspaces[0].id;
    const res = await fetch('/api/settings/' + id, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ maxNodes: 16 }),
    });
    if (!res.ok) throw Error(await res.text());
  });
  await selectTeam(page);
  await page.locator('.teamChip').waitFor();
  await send('动态订单：请并行完成订单接口和展示，确认状态字段。');
  const frontend = page.locator('.workerTree button').filter({ hasText: '订单展示' });
  try {
    await page
      .locator('.mailQuestion')
      .getByText(/已答复/)
      .waitFor();
    await page.locator('.workerTree button[data-status="running"]').filter({ hasText: '订单展示' }).waitFor();
    await frontend.click();
    const panel = page.locator('.workerPanel:visible');
    await panel.locator('input').fill('请再核对一次状态显示');
    await panel.getByRole('button', { name: zh.send, exact: true }).click();
    await panel.locator('.mailReceipt[data-state="queued"]').waitFor();
    await shot('queued');
    await panel.locator('.mailReceipt[data-state="delivered"]').waitFor();
    await shot('delivered');
    await panel.locator('.mailReceipt[data-state="handled"]').waitFor();
    await page.locator('.workspaceTab.selected .closeTab').click();
    await page.getByText(/订单接口与展示已完成/).waitFor();
    await page.reload();
    await page
      .locator('.mailQuestion')
      .getByText(/已答复/)
      .waitFor();
    assert.equal(await page.locator('.workerTree button[data-status="idle"]').count(), 2);
    assert.equal(await page.locator('.mailQuestion').count(), 1);
    const s = await state();
    assert.equal(s.graphs[0].status, 'done');
    assert(s.messages.every((m: any) => m.status === 'handled'));
    await shot('light');
    await theme(true);
    await shot('dark');
    await size(true);
    await shot('narrow');
  } catch (error) {
    const s = await state();
    console.log(
      s.nodes.map((n: any) => [JSON.parse(n.detail).handle, n.status, n.error]),
      s.messages.map((m: any) => [m.kind, m.status]),
    );
    throw error;
  }
}
