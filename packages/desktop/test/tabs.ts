import assert from 'node:assert/strict';
import type { Viewport } from '../src/index';
import type { ElectronApplication, Page } from 'playwright';
export const tab = (page: Page, kind: string) =>
  page.locator(`.workspaceTab[data-kind="${kind}"] [role=tab]`);
export async function tool(page: Page, kind: 'diff' | 'files' | 'browser' | 'terminal') {
  await page.locator('.tabBar').waitFor();
  const existing = tab(page, kind).last();
  if (await existing.count()) await existing.click();
  else {
    if (!(await page.locator('.launchPane:visible').count())) await page.locator('.addTab').click();
    await page.locator(`.launchPane:visible [data-tool="${kind}"]`).click();
  }
  await page.locator(`.workspaceTab[data-kind="${kind}"] [aria-selected=true]`).waitFor();
}

// Measure the actual renderer and native surface, independently of production layout().
export async function expectViewport(app: ElectronApplication, page: Page, mode: Viewport = 'auto') {
  const panel = page.locator('.browserPanel:visible');
  await panel.locator('.viewportSwitch [aria-label="' + mode + '"][aria-pressed=true]').waitFor();
  const canvas = (await panel.locator('.canvas').boundingBox())!;
  const width = mode === 'auto' ? Math.round(canvas.width) : mode;
  const height = mode === 'auto' ? Math.round(canvas.height) : mode === 1440 ? 900 : 844;
  const scale = mode === 'auto' ? 1 : Math.min(1, canvas.width / width, canvas.height / height);
  const expected = {
    x: canvas.x + (canvas.width - width * scale) / 2,
    y: canvas.y + (canvas.height - height * scale) / 2,
    width: width * scale,
    height: height * scale,
  };
  let actual: unknown;
  for (let i = 0; i < 60; i++) {
    const views = await app.evaluate(async ({ BrowserWindow }) => {
      const visible = BrowserWindow.getAllWindows()[0].contentView.children.filter((v) => v.getVisible());
      return Promise.all(
        visible.map(async (v) => {
          const wc = (v as Electron.WebContentsView).webContents;
          const inner: number[] = await wc.executeJavaScript('[innerWidth,innerHeight]');
          return { id: wc.id, bounds: v.getBounds(), inner };
        }),
      );
    });
    assert.ok(views.length <= 1);
    const last = views[0];
    actual = last;
    if (
      last &&
      last.inner[0] === width &&
      last.inner[1] === height &&
      (Object.keys(expected) as (keyof typeof expected)[]).every(
        (k) => Math.abs(last.bounds[k] - expected[k]) <= 1,
      )
    ) {
      if (mode === 'auto') assert.deepEqual(last.inner, [last.bounds.width, last.bounds.height]);
      assert.ok(
        await panel
          .locator('.address')
          .evaluate((e) => e.clientHeight < 52 && e.scrollWidth === e.clientWidth),
      );
      return last;
    }
    await page.waitForTimeout(60);
  }
  throw Error(JSON.stringify({ mode, canvas, expected, actual }));
}
