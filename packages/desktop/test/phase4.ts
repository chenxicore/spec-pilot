import { tool } from './tabs';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { ElectronApplication, Page } from 'playwright';
export async function phase4(
  app: ElectronApplication,
  page: Page,
  f: { base: string; workingDir: string; root: string },
  pids: number[],
) {
  const skill = join(f.workingDir, '.agents/skills/layout-check');
  mkdirSync(skill, { recursive: true });
  writeFileSync(
    join(skill, 'SKILL.md'),
    '---\nname: layout-check\ndescription: Check interface spacing\n---\nPrivate skill instructions',
  );
  page.setDefaultTimeout(10000);
  await page.evaluate(
    (path) => window.dispatchEvent(new CustomEvent('workspace-drop', { detail: path })),
    f.workingDir,
  );
  await page.locator('.folder').waitFor();
  const composer = page.getByLabel('消息');
  await composer.fill('/layout');
  await page.getByRole('option', { name: /layout-check/ }).click();
  await page.getByText('/layout-check ×').waitFor();
  await composer.fill('Generate local preview');
  await page.getByLabel('发送').click();
  await page.getByText('Ready turn1').waitFor();
  const wire = readFileSync(join(f.base, 'wire'), 'utf8');
  assert.ok(wire.includes(join(skill, 'SKILL.md')) && !wire.includes('Private skill instructions'));
  await tool(page, 'diff');
  await page.locator('.diff .added').first().waitFor();
  async function shot(theme: string, width = 1440, height = 900) {
    await app.evaluate(
      ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size[0], size[1]),
      [width, height],
    );
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
    await page.waitForTimeout(350);
    const state = await page.evaluate(() => ({
      width: innerWidth,
      height: innerHeight,
      overflow: document.documentElement.scrollWidth - innerWidth,
      bg: getComputedStyle(document.documentElement).backgroundColor,
    }));
    assert.equal(state.overflow, 0);
    assert.equal(
      await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource),
      theme === 'dark' ? 'dark' : 'light',
    );
    assert.equal(state.bg, theme === 'dark' ? 'rgb(13, 15, 18)' : 'rgb(255, 255, 255)');
    const path = join(f.base, theme + '.png');
    await page.screenshot({ path, scale: 'css' });
    console.log({ path, ...state });
  }
  const choose = async (label: string, option: string) => {
    await page.locator('.utilities button').first().click();
    await page.getByRole('button', { name: label, exact: true }).click();
    await page.getByRole('option', { name: option, exact: true }).click();
    await page.locator('.backToApp').click();
  };
  await choose('主题', '深色');
  await page.waitForFunction(() => document.documentElement.style.colorScheme === 'dark');
  await shot('dark');
  await page.reload();
  await page.locator('.thread').first().click();
  assert.equal((await page.evaluate(() => window.desktop.getBridgeConfig())).theme, 'dark');
  await tool(page, 'diff');
  await choose('主题', '浅色');
  await page.waitForFunction(() => document.documentElement.style.colorScheme === 'light');
  await shot('light');
  await page.getByLabel('关闭结果').click();
  await shot('narrow', 390, 844);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
  await choose('语言', 'English');
  await page.getByLabel('Message', { exact: true }).waitFor();
  const tray = await page.evaluate(async () => (await window.desktop.getBridgeConfig()).trayText);
  assert.match(tray, /Running.*Pending/);
  await page.reload();
  await page.getByLabel('Message', { exact: true }).waitFor();
  await page.locator('.utilities button').first().click();
  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: 'layout-check', exact: true }).count(), 0);
  await page.getByRole('button', { name: 'design-brief', exact: true }).click();
  await page
    .locator('.skillDoc')
    .getByText(/Contextual design brief/)
    .waitFor();
  await page.locator('.skillReadonly').getByText('Read only', { exact: true }).waitFor();
  assert.equal(await page.locator('.skillGrid').count(), 0);
  await page.getByRole('button', { name: 'Back to Skills', exact: true }).click();
  await page.locator('.skillGrid').first().waitFor();
  assert.equal(await page.locator('.skillDetail').count(), 0);
  await page.getByRole('button', { name: 'MCP', exact: true }).click();
  const secret = 'fake-sensitive-value-731';
  const responses: Promise<string>[] = [];
  page.on('response', (r) => {
    if (r.url().includes('/api/mcp/')) responses.push(r.text());
  });
  await page.getByRole('button', { name: 'Add server', exact: true }).click();
  await page.getByLabel('Server name').fill('Local tools');
  await page.getByLabel('Command', { exact: true }).fill(process.execPath);
  await page
    .getByLabel('Arguments array')
    .fill(JSON.stringify([fileURLToPath(new URL('../../orchestrator/test/tools.mjs', import.meta.url))]));
  await page.getByLabel('Environment JSON').fill(JSON.stringify({ PRIVATE_FIELD: secret }));
  await page.getByLabel('Enable server').check();
  await page.getByText('Save server').click();
  const card = page.locator('.mcpCard');
  await card.getByText('PRIVATE_FIELD ••••', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('Server name').count(), 0);
  assert.ok(await page.getByLabel('Allow in this workspace').isDisabled());
  await page.getByText('Test connection').click();
  await card.getByText('lookup_local · read', { exact: true }).waitFor();
  await card.getByText('Connected', { exact: true }).waitFor();
  const granted = page.waitForResponse((r) => r.url().endsWith('/grant'));
  await page.getByLabel('Allow in this workspace').click();
  assert.equal((await granted).status(), 200);
  await page.waitForFunction(() =>
    document.querySelector('.mcpCard input[type=checkbox]:checked:not(:disabled)'),
  );
  assert.equal(await page.getByLabel('Allow in this workspace').isChecked(), true);
  await card.getByRole('button', { name: 'Delete', exact: true }).click();
  await card.getByRole('button', { name: 'Confirm deletion' }).waitFor();
  await card.getByRole('button', { name: 'Cancel' }).click();
  await page.screenshot({ path: join(f.base, 'mcp-light-list.png'), scale: 'css' });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(390, 844));
  await page.waitForFunction(() => innerWidth === 390 && innerHeight === 844);
  for (const node of [card, page.locator('.settingsScroll'), page.locator('.settingsBody header')]) {
    assert.equal(await node.evaluate((el) => el.scrollWidth - el.clientWidth), 0);
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
  await page.waitForFunction(() => innerWidth === 1440 && innerHeight === 900);
  await card.getByRole('button', { name: 'Edit', exact: true }).click();
  assert.equal(await page.getByLabel('Environment JSON').inputValue(), '');
  await page.getByRole('button', { name: 'Back to MCP' }).click();
  assert.ok(await page.getByLabel('Allow in this workspace').isChecked());
  const payload = (await Promise.all(responses)).join('');
  assert.ok(payload.includes('lookup_local') && !payload.includes(secret));
  assert.ok(!(await page.locator('body').innerText()).includes(secret));
  await page.getByRole('button', { name: 'Back to app', exact: true }).click();
  await choose('Language', '中文');
  await page.getByLabel('消息').waitFor();
  const zh = await page.evaluate(async () => (await window.desktop.getBridgeConfig()).trayText);
  assert.match(zh, /运行中.*待处理/);
  console.log({ tray, zh, skillPointer: true, tools: ['lookup_local'], masked: true });
}
