import type { ElectronApplication, Page } from 'playwright';
import assert from 'node:assert/strict';
import { tool, expectViewport } from './tabs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
export async function phase1(
  app: ElectronApplication,
  page: Page,
  f: { base: string; workingDir: string },
  pids: number[],
) {
  page.setDefaultTimeout(8000);
  await page.evaluate(
    (path) => window.dispatchEvent(new CustomEvent('workspace-drop', { detail: path })),
    f.workingDir,
  );
  const input = page.getByRole('textbox', { name: '消息' });
  const submit = async (text: string) => {
    await input.fill(text);
    await page.getByRole('button', { name: '发送' }).click();
  };
  const observe = async (title: string, width: number) => {
    await page.waitForFunction(() => document.querySelector('.canvas'));
    for (let n = 0; n < 80; n++) {
      const current = await app
        .evaluate(async ({ BrowserWindow }) => {
          const view = BrowserWindow.getAllWindows()[0].contentView.children.find((v) => v.getVisible()) as
            Electron.WebContentsView | undefined;
          if (view)
            return view.webContents.executeJavaScript(
              '[document.title,innerWidth,typeof window.desktop,location.hostname]',
            );
        })
        .catch(() => undefined);
      if (current?.[0] === title && current[1] === width) {
        assert.equal(current[2], 'undefined');
        assert.match(current[3], /\.preview\.localhost$/);
        return;
      }
      await page.waitForTimeout(100);
    }
    throw Error('预览超时 ' + (await page.locator('.canvas').innerText()));
  };
  const fit = async (w: number, h: number) => {
    await app.evaluate(
      ({ BrowserWindow }, { w, h }) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
      { w, h },
    );
    await page.waitForFunction((w) => innerWidth === w, w);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: join(f.base, w + '.png') });
  };
  let stateRequests = 0;
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/api/state') stateRequests++;
  });
  try {
    assert.equal(await page.locator('.results').count(), 0);
    await submit('  Hello 原话  ');
    await page.getByText('Ready turn1').waitFor();
    const auto = await expectViewport(app, page);
    await observe('SpecPilot artifact turn1', auto.bounds.width);
    await page.getByRole('button', { name: '1440' }).click();
    await expectViewport(app, page, 1440);
    await observe('SpecPilot artifact turn1', 1440);
    await page.getByRole('button', { name: '390' }).click();
    await observe('SpecPilot artifact turn1', 390);
    await tool(page, 'diff');
    await page.getByText(/\+<!doctype/).waitFor();
    await tool(page, 'files');
    await page.locator('.directory').getByTitle('index.html').click();
    await page
      .locator('.source')
      .getByText(/<!doctype/)
      .waitFor();
    await submit('continue');
    await page.getByText('允许一次').waitFor();
    assert.equal(stateRequests, 1, 'only first completed turn needs a snapshot');
    await page.getByText('允许一次').click();
    await page.getByText('Ready turn2').waitFor();
    await expectViewport(app, page);
    await page.getByRole('button', { name: '1440' }).click();
    await observe('SpecPilot artifact turn2', 1440);
    assert.equal(stateRequests, 2);
    console.log({ stateRequestsAfterTwoTerminals: stateRequests });
    const lines = readFileSync(join(f.base, 'wire'), 'utf8').trim().split('\n');
    assert.equal(lines.length, 3);
    assert.equal(lines[0], 'init');
    const [a, b] = lines.slice(1).map((line) => JSON.parse(line));
    assert.equal(a.prompt, '  Hello 原话  ');
    assert.equal(b.prompt, 'continue');
    assert.equal(a.pid, b.pid);
    pids.push(a.pid);
    console.log({
      unchangedPrompt: true,
      initializations: 1,
      providerPid: a.pid,
      reused: true,
      approvedOnce: true,
    });
    await tool(page, 'diff');
    await fit(1440, 900);
    await page.getByRole('button', { name: '关闭结果' }).click();
    await input.fill('draft');
    await page.getByRole('button', { name: '新建对话', exact: true }).click();
    assert.equal(await input.inputValue(), '');
    await page.locator('.thread').first().click();
    assert.equal(await input.inputValue(), 'draft');
    await fit(390, 844);
    await submit('pending on exit');
    await page.getByText('允许一次').waitFor();
  } catch (e) {
    console.error((await page.locator('body').innerText()).slice(-500));
    throw e;
  }
}
