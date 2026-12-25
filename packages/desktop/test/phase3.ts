import { tool, expectViewport } from './tabs';
import { statSync } from 'node:fs';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readPointer, pointerName } from '../../orchestrator/src/discovery';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { ElectronApplication, Page } from 'playwright';

export async function phase3(
  app: ElectronApplication,
  page: Page,
  f: { workingDir: string; base: string; root: string },
  pids: number[],
) {
  page.setDefaultTimeout(12000);
  page.on('response', (r) => {
    if (r.status() >= 400) console.error(r.status(), r.request().method(), new URL(r.url()).pathname);
  });
  const executable = fileURLToPath(new URL('../../cli/bin/specpilot.mjs', import.meta.url));
  const pointer = readPointer(f.root)!;
  assert.equal(statSync(join(f.root, pointerName)).mode & 0o777, 0o600);
  const run = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(executable, args, {
      cwd: f.workingDir,
      env: { ...process.env, SPECPILOT_DESKTOP_DATA_DIR: f.root },
      timeout: 10000,
    });
    assert.ok(!stdout.includes(pointer.token));
    return JSON.parse(stdout);
  };
  // Wait for the initial provider scan before testing CLI foreground activation.
  await page.locator('.turnPicker > button[title="Codex"]').waitFor();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
  assert.equal((await run('.')).path, f.workingDir);
  await page.locator('.folder').waitFor();
  assert.ok(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()));
  assert.equal((await run('status', '--json')).workspaces.length, 1);
  const text = page.getByLabel('消息');
  await text.fill('Generate local preview');
  await page.getByLabel('发送').click();
  await page.getByText('Ready turn1').waitFor();
  await page.locator('.canvas').waitFor();
  const context = await run('context', '--json');
  assert.equal(context.anchor.goal, 'Generate local preview');
  assert.equal(context.artifacts[0].path, 'index.html');
  const check = await run('verify', '--graph', context.graphId, '--json');
  assert.equal(check.passed, true);
  console.log({ cliFocus: true, pointerMode: '0600', check: check.check });
  await page.waitForTimeout(900);
  await expectViewport(app, page);
  await page.getByRole('button', { name: '点选元素', exact: true }).click();
  await page.getByRole('button', { name: '取消点选', exact: true }).waitFor();
  await page.waitForTimeout(180);
  const observed = await app.evaluate(async ({ BrowserWindow }) => {
    const view = BrowserWindow.getAllWindows()[0].contentView.children[0] as Electron.WebContentsView;
    const wc = view.webContents;
    const [x, y, w, isolated] = await wc.executeJavaScript(
      "(()=>{const b=document.querySelector('h1').getBoundingClientRect();return [b.left+32,b.top+12,innerWidth,!window.desktop&&!window.require]})()",
    );
    const scale = view.getBounds().width / w;
    const pos = { x: Math.round(x * scale), y: Math.round(y * scale) };
    wc.focus();
    wc.sendInputEvent({ type: 'mouseMove', ...pos });
    wc.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...pos });
    wc.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...pos });
    return { isolated, scale };
  });
  assert.ok(observed.isolated);
  assert.equal(observed.scale, 1);
  await page.getByText(/element.png/).waitFor();
  const picked = JSON.parse((await text.inputValue()).replace('元素引用 ', ''));
  assert.match(picked.dom, /<h1>Preview turn1/);
  assert.match(picked.selector, /h1/);
  assert.ok(picked.styles.display && picked.styles.color && picked.styles['font-size']);
  await page.getByRole('button', { name: '点选元素', exact: true }).waitFor();
  console.log({ observed, dom: picked.dom, selector: picked.selector, fontSize: picked.styles['font-size'] });
  await tool(page, 'diff');
  await page.locator('.diff button.add').first().click();
  await page.getByPlaceholder('添加批注').fill('标题改为深绿色');
  await page.getByText('发送到对话').click();
  await page.waitForFunction(() => document.querySelector('textarea')?.value.includes('标题改为深绿色'));
  const notes = JSON.parse((await text.inputValue()).split('\n').at(-1)!);
  assert.equal(notes[0].file, 'index.html');
  assert.equal(notes[0].line, 1);
  assert.match(notes[0].snippet, /^\+<!doctype/);
  const terminal = page.locator('.center > header').getByRole('button', { name: '终端', exact: true });
  for (const close of [true, false]) {
    const opened = page.waitForResponse(
      (r) => r.url().endsWith('/api/terminal') && r.request().method() === 'POST',
    );
    await terminal.click();
    if (await terminal.getAttribute('aria-haspopup'))
      await page.locator('.terminalMenu [role=menuitem]').first().click();
    const session = await (await opened).json();
    assert.ok(session.group > 1 && session.pid > 1, JSON.stringify(session));
    pids.push(session.pid, -session.group);
    const input = page.getByLabel('终端输入');
    await page.waitForFunction(() =>
      document.querySelector('.terminalPanel .xterm-rows')?.textContent?.includes('workspace'),
    );
    await input.focus();
    await page.keyboard.type('pwd; printf "PTY_%s\\n" READY; sleep 60');
    await input.press('Enter');
    await page.waitForFunction(() =>
      document.querySelector('.terminalPanel .xterm-rows')?.textContent?.includes('PTY_READY'),
    );
    assert.ok(
      (await page.locator('.terminalPanel .xterm-rows').innerText())
        .replace(/\r?\n/g, '')
        .includes(f.workingDir),
    );
    if (close) {
      await page.screenshot({ path: join(f.base, 'phase3.png') });
      await page.getByLabel('关闭终端').click();
      await page.getByRole('log').waitFor({ state: 'hidden' });
      for (const p of [session.pid, -session.group])
        assert.throws(() => process.kill(p, 0), { code: 'ESRCH' });
      const request = page.waitForRequest((r) => r.url().endsWith('/api/turns'));
      await page.getByLabel('发送').click();
      const body = (await request).postDataJSON();
      const bytes = Buffer.from(body.uploads[0].data, 'base64');
      assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.ok(bytes.length > 100 && bytes.length <= 2 ** 21);
      assert.ok(body.text.includes('标题改为深绿色'));
      console.log({ pngBytes: bytes.length, notes: notes.length, closedGroup: session.group });
      await page.getByText('允许一次').waitFor();
      assert.equal((await run('status')).pending[0].kind, 'approval');
      await page.getByText('允许一次').click();
      await page.getByText('Ready turn2').waitFor();
      // The streamed reply precedes the new artifact taking focus.
      await page.locator('.workspaceTab[data-kind=browser]').nth(1).waitFor();
      await tool(page, 'diff');
    } else console.log({ activeOnQuit: session.group });
  }
}
