import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { ElectronApplication, Page } from 'playwright';
import { zh } from '../../ui/src/i18n';
import { seed } from '../../orchestrator/test/repository';
import { tab, tool, expectViewport } from './tabs';

export async function phase7(
  app: ElectronApplication,
  page: Page,
  f: { workingDir: string; base: string },
  pids: number[],
  port: number,
) {
  page.setDefaultTimeout(12000);
  const key = (k: string) =>
    page.keyboard.press((process.platform === 'darwin' ? 'Meta' : 'Control') + '+' + k);
  const btn = (name: string) => page.getByRole('button', { name, exact: true });
  const search = page.getByRole('textbox', { name: zh.omniSearch });
  const add = async () => {
    await page.locator('.addTab').click();
    await search.waitFor();
  };
  const mode = async (value: 'light' | 'dark') => {
    await key('k');
    await page.locator('.palette input').fill(zh[value]);
    await page.keyboard.press('Enter');
    await page.waitForFunction((theme) => document.documentElement.style.colorScheme === theme, value);
  };
  const views = () =>
    app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]
        .contentView.children.filter((v) => v.getVisible())
        .map((v) => ({ id: (v as Electron.WebContentsView).webContents.id, bounds: v.getBounds() })),
    );
  const hidden = async () => {
    assert.deepEqual(await views(), []);
  };
  const align = () => expectViewport(app, page);
  async function shot(name: string, native = false) {
    await page.waitForTimeout(200);
    const dims = await page.evaluate(() => [
      innerWidth,
      innerHeight,
      document.documentElement.scrollWidth - innerWidth,
      ...Array.from(
        document.querySelectorAll(
          '.results,.center,.launcher,.launchPane,.source,.fileTools,.tabBar,.tabTrack,.diffPanel,.shell',
        ),
      ).map((n) => n.scrollWidth - n.clientWidth),
    ]);
    assert.deepEqual(dims.slice(0, 2), [1440, 900]);
    assert.ok(
      dims.slice(2).every((n) => n === 0),
      String(dims),
    );
    await capture(name, native, dims);
  }
  async function capture(name: string, native: boolean, dims: number[]) {
    const [width, height] = dims;
    const path = join(f.base, name + '.png');
    await page.screenshot({ path, scale: 'css' });
    const png = await app.evaluate(
      ({ nativeImage }, { path, width, height }) =>
        nativeImage
          .createFromPath(path)
          .resize({ width, height, quality: 'best' })
          .toPNG()
          .toString('base64'),
      { path, width, height },
    );
    // Chromium screenshots exclude sibling WebContentsViews. Capture both
    // actual surfaces, compositing the child at its measured window bounds.
    if (native) {
      const children = await app.evaluate(async ({ BrowserWindow }) => {
        const views = BrowserWindow.getAllWindows()[0].contentView.children.filter((v) => v.getVisible());
        return Promise.all(
          views.map(async (v) => {
            const pixels = await (v as Electron.WebContentsView).webContents.capturePage();
            if (pixels.isEmpty()) throw Error('empty native capture');
            return { bounds: v.getBounds(), pixels: pixels.toPNG().toString('base64') };
          }),
        );
      });
      const frame = await page.evaluate(
        async ({ png, children }) => {
          const canvas = document.createElement('canvas');
          canvas.width = innerWidth;
          canvas.height = innerHeight;
          const ctx = canvas.getContext('2d')!;
          for (const { pixels, bounds } of [
            { pixels: png, bounds: { x: 0, y: 0, width: innerWidth, height: innerHeight } },
            ...children,
          ]) {
            const image = await createImageBitmap(
              new Blob([Uint8Array.from(atob(pixels), (c) => c.charCodeAt(0))], { type: 'image/png' }),
            );
            ctx.drawImage(image, bounds.x, bounds.y, bounds.width, bounds.height);
          }
          return canvas.toDataURL().split(',')[1];
        },
        { png, children },
      );
      writeFileSync(path, Buffer.from(frame, 'base64'));
    } else writeFileSync(path, Buffer.from(png, 'base64'));
    console.log({ path, dims });
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
  const dir = join(f.workingDir, 'docs');
  mkdirSync(dir);
  const guide = [
    '# Workspace guide',
    '',
    'Use the local application for review.',
    '',
    '## Getting started',
    '',
    '1. Open the project directory.',
    '2. Start the development server.',
    '3. Preview changes in the browser.',
    '',
    '## Checks',
    '',
    '- Review the working tree',
    '- Confirm responsive layouts',
    '- Run the test suite',
    '',
  ].join('\n');
  writeFileSync(join(dir, 'Guide.md'), guide);
  writeFileSync(join(dir, 'Notes.md'), '# Release notes\n');
  const skill = join(f.workingDir, '.agents/skills/layout-check');
  mkdirSync(skill, { recursive: true });
  writeFileSync(
    join(skill, 'SKILL.md'),
    '---\nname: layout-check\ndescription: Check spacing\n---\nCheck spacing.',
  );
  seed(f.workingDir, 'docs');
  writeFileSync(join(dir, 'Guide.md'), guide + '- Confirm keyboard navigation\n');
  writeFileSync(join(dir, 'Notes.md'), '# Release notes\n\nReview pending.\n');
  await page.evaluate(
    (detail) => window.dispatchEvent(new CustomEvent('workspace-drop', { detail })),
    f.workingDir,
  );
  await mode('light');
  await btn(zh.results).click();
  await search.waitFor();
  const sep = (await page.getByRole('separator').last().boundingBox())!;
  await page.mouse.move(sep.x + 2, 300);
  await page.mouse.down();
  await page.mouse.move(654, 300, { steps: 6 });
  await page.mouse.up();
  await page.mouse.move(420, 150);
  await page.locator('.recommendations').getByText('docs/Guide.md').waitFor();
  assert.equal(await page.locator('.toolCards button').count(), 4);
  await shot('launcher-light');
  await search.fill('gdmd');
  await page.getByRole('option', { name: 'docs/Guide.md' }).waitFor();
  await search.fill('Guide.md');
  await page.getByRole('option', { name: 'docs/Guide.md' }).waitFor();
  await search.press('ArrowDown');
  await search.press('ArrowUp');
  await search.press('Enter');
  await page
    .locator('.source')
    .getByText(/Getting started/)
    .waitFor();
  await btn(zh.openTree).click();
  await page.locator('.directory').getByTitle('docs/Notes.md').click();
  await page
    .locator('.source:visible')
    .getByText(/Review pending/)
    .waitFor();
  await tool(page, 'files');
  await page.locator('.directory').getByTitle('docs/Guide.md').click();
  assert.equal(await tab(page, 'file').count(), 2);
  await tool(page, 'diff');
  await page.locator('.diff .added').first().waitFor();
  await add();
  for (const address of [
    'file:///tmp/not-allowed',
    'javascript:alert(1)',
    'chrome://settings',
    'https://example.invalid/?token=bad',
    'http://localhost:4317',
    'http://user@localhost:9999',
    await page.evaluate(() => location.origin),
  ]) {
    await search.fill(address);
    await search.press('Enter');
    await page.getByText(zh.invalidAddress).waitFor();
    await hidden();
  }
  await search.fill('example.com');
  await page.locator('.launchPane:visible .toolCards').waitFor();
  assert.equal(await page.getByRole('listbox').count(), 0);
  // External connectivity is an explicit, bounded check, not a CI prerequisite.
  if (process.env.SPECPILOT_SMOKE_WEB === '1') {
    await search.fill('example.com');
    await search.press('Enter');
    await page.getByRole('tab', { name: 'Example Domain', exact: true }).waitFor();
    assert.equal(await page.getByLabel(zh.localAddress).inputValue(), 'https://example.com/');
    const result = await app.evaluate(({ BrowserWindow }) => {
      const view = BrowserWindow.getAllWindows()[0].contentView.children[0] as Electron.WebContentsView;
      return view.webContents.executeJavaScript(
        '[location.protocol,document.title,typeof window.desktop,typeof require]',
      );
    });
    assert.deepEqual(result, ['https:', 'Example Domain', 'undefined', 'undefined']);
    console.log({ publicHttps: result, pane: await align() });
    await page.locator('[data-kind=browser] .closeTab').click();
    await add();
  }
  await search.fill('127.0.0.1:' + port + '/phase7');
  await search.press('Enter');
  const original = await align();
  const check = await app.evaluate(({ BrowserWindow }) =>
    (
      BrowserWindow.getAllWindows()[0].contentView.children.find((v) =>
        v.getVisible(),
      ) as Electron.WebContentsView
    ).webContents.executeJavaScript('[typeof window.desktop,typeof require,innerWidth,document.title]'),
  );
  assert.deepEqual(check, ['undefined', 'undefined', original.bounds.width, 'Isolated']);
  await page.getByRole('tab', { name: 'Isolated', exact: true }).waitFor();
  assert.equal(await page.getByLabel(zh.localAddress).inputValue(), 'http://127.0.0.1:' + port + '/phase7');
  const nav = page.locator('nav');
  const width = (await nav.boundingBox())!.width;
  const draft = page.getByLabel(zh.message, { exact: true });
  const inCapsule = (code: string) =>
    app.evaluate(({ BrowserWindow }, code) => {
      const view = BrowserWindow.getAllWindows()[0].contentView.children.at(-1) as Electron.WebContentsView;
      if (view.webContents.getURL() !== 'about:blank') throw Error('Missing trusted capsule');
      return view.webContents.executeJavaScript(code);
    }, code);
  const clickNative = (selector: string, guest = false) =>
    app.evaluate(
      async ({ BrowserWindow }, { selector, guest }) => {
        // The picker hides the native guest. Identify the trusted composer by its document, not z-order.
        const visible = BrowserWindow.getAllWindows()[0].contentView.children.filter((v) =>
          v.getVisible(),
        ) as Electron.WebContentsView[];
        const view = visible.find((v) => (v.webContents.getURL() === 'about:blank') !== guest);
        if (!view) throw Error('Missing native target: ' + selector);
        if (selector === '.menu .followDefault' && visible.length !== 1) throw Error('Guest overlaps picker');
        const wc = view.webContents;
        const point = await wc.executeJavaScript(`(async () => {
      for(let i=0;i<50;i++){
        await new Promise(resolve=>setTimeout(resolve,35));
        if (!${guest} && Math.abs(innerHeight-document.body.offsetHeight)>1) continue;
        if (!document.querySelector(${JSON.stringify(selector)})) continue;
      const el=document.querySelector(${JSON.stringify(selector)}), r=el.getBoundingClientRect();
      const x=Math.round(r.x+r.width/2), y=Math.round(r.y+r.height/2);
      if(el.contains(document.elementFromPoint(x,y))) return {x,y};
      }
      return null;
    })()`);
        if (!point) throw Error('Unreachable control: ' + selector);
        wc.focus();
        wc.sendInputEvent({ type: 'mouseMove', ...point });
        wc.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 });
        wc.sendInputEvent({ type: 'mouseUp', ...point, button: 'left', clickCount: 1 });
      },
      { selector, guest },
    );
  const typeCapsule = async (text: string) => {
    await clickNative('textarea');
    await app.evaluate(async ({ BrowserWindow }, text) => {
      const wc = (BrowserWindow.getAllWindows()[0].contentView.children.at(-1) as Electron.WebContentsView)
        .webContents;
      await wc.executeJavaScript("document.querySelector('textarea').select()");
      await wc.insertText(text);
    }, text);
    assert.equal(await inCapsule("document.querySelector('textarea').value"), text);
  };
  const checkFocus = async (w: number, h: number) => {
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [w, h]);
    await btn(zh.exitFocus).waitFor();
    await page.waitForTimeout(250);
    assert.equal(await nav.isVisible(), false);
    assert.equal(await page.locator('.dockFooter').count(), 0);
    assert.equal(
      await page.evaluate(() =>
        Math.max(
          ...Array.from(
            document.querySelectorAll('html,.tabBar,.address,.results'),
            (e) => e.scrollWidth - e.clientWidth,
          ),
        ),
      ),
      0,
    );
    const list = await views();
    assert.equal(list.length, 2);
    const [guest, composer] = list;
    assert.equal(guest.id, original.id);
    const canvas = (await page.locator('.canvas:visible').boundingBox())!;
    assert.deepEqual(guest.bounds, { x: 0, y: canvas.y, width: w, height: h - canvas.y });
    assert.equal(composer.bounds.y + composer.bounds.height, h);
    assert.ok(composer.bounds.height < 90);
    const metrics = await inCapsule(`(() => {
      const r = document.querySelector('.compose').getBoundingClientRect();
      return [r.width,r.height,innerHeight-r.bottom, document.documentElement.scrollWidth-innerWidth,
        typeof window.desktop, typeof require, !window.opener];
    })()`);
    assert.equal(metrics[0], Math.min(562, w - 42));
    assert.ok(metrics[1] >= 42 && metrics[1] <= 50);
    assert.deepEqual(metrics.slice(2), [16, 0, 'undefined', 'undefined', true]);
    console.log({ guest: guest.bounds, capsule: composer.bounds, metrics });
  };
  await btn(zh.focusView).click();
  await checkFocus(1440, 900);
  // Intercept only the native dialog in the trusted capsule, not the attachment button.
  await inCapsule(`document.querySelector('input[type=file]').addEventListener('click', e => {
    e.preventDefault();
    e.currentTarget.dataset.requested = 'true';
  }, { once: true })`);
  await clickNative('.attachFile');
  assert.equal(await inCapsule("document.querySelector('input[type=file]').dataset.requested"), 'true');
  assert.equal(await inCapsule("document.querySelector('.compose .menu')"), null);
  await shot('full-window', true);
  await btn(zh.toggleComposer).click();
  assert.deepEqual(
    (await views()).map((v) => v.id),
    [original.id],
  );
  await btn(zh.toggleComposer).click();
  await checkFocus(1440, 900);
  await btn(zh.viewportMenu).click();
  await btn('auto').click();
  await clickNative('.capsuleTune');
  await page.waitForTimeout(120);
  await clickNative('.choice button');
  await page.waitForTimeout(120);
  await clickNative('.menu .followDefault');
  await typeCapsule('Review @gdmd');
  for (let n = 0; n < 40 && !(await inCapsule('!!document.querySelector(".slash button")')); n++)
    await page.waitForTimeout(60);
  await page.waitForTimeout(120);
  await clickNative('.slash button');
  await page.waitForTimeout(120);
  assert.equal(await inCapsule('document.querySelector(".reference").title'), 'docs/Guide.md');
  await clickNative('.reference');
  await typeCapsule('Keep this draft');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(390, 844));
  await checkFocus(390, 844);
  await capture('full-narrow', true, [390, 844]);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
  await checkFocus(1440, 900);
  await btn(zh.exitFocus).click();
  assert.equal(await draft.inputValue(), 'Keep this draft');
  assert.deepEqual(await align(), original);
  await btn(zh.focusView).click();
  await checkFocus(1440, 900);
  await btn(zh.pickElement).click();
  await btn(zh.cancelSelection).waitFor();
  await page.waitForTimeout(200);
  await clickNative('h1', true);
  for (let n = 0; n < 50 && !(await inCapsule('document.body.innerText.includes("element.png")')); n++)
    await page.waitForTimeout(60);
  assert.match(await inCapsule('document.querySelector("textarea").value'), /Workspace guide/);
  await clickNative('.draftItems button');
  await app.evaluate(({ BrowserWindow }) => {
    const guest = BrowserWindow.getAllWindows()[0].contentView.children.find((v) =>
      v.getVisible(),
    ) as Electron.WebContentsView;
    guest.webContents.focus();
    guest.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  });
  await page.locator('.focusView').waitFor({ state: 'detached' });
  assert.deepEqual(await align(), original);
  await draft.fill('Review the workspace guide');
  const checkLayout = async (left: boolean, docked: boolean) => {
    const pane = await align();
    assert.equal(pane.id, original.id);
    const layout = await page.evaluate(() => {
      const [tab, strip, selected, header, footer, stage] = [
        '.tabBar',
        '.tabTrack',
        '.workspaceTab.selected',
        '.center > header',
        'footer',
        '.workspaceStage',
      ].map((s) => document.querySelector(s)!.getBoundingClientRect());
      return {
        header: header.height,
        titles: ['.center > header', '.tabBar']
          .map((s) => getComputedStyle(document.querySelector(s)!))
          .map((style) => [style.height, style.borderBottom, style.getPropertyValue('-webkit-app-region')]),
        padding: getComputedStyle(document.querySelector('.tabBar')!).paddingLeft,
        top: tab.top,
        height: tab.height,
        footer: footer.top,
        footerPosition: getComputedStyle(document.querySelector('footer')!).position,
        stage: stage.left,
        inset: selected.left - strip.left,
        overflow: Math.max(
          document.documentElement.scrollWidth - innerWidth,
          ...Array.from(
            document.querySelectorAll('main,.workspaceStage,.tabBar,.results,.compose,.dockFooter'),
            (el) => el.scrollWidth - el.clientWidth,
          ),
        ),
        outline: Array.from(document.querySelectorAll('header button:focus')).map(
          (b) => getComputedStyle(b).outlineStyle,
        ),
        width: innerWidth,
      };
    });
    assert.equal(layout.overflow, 0, JSON.stringify(layout));
    assert.equal(layout.top, 0);
    assert.equal(
      await page
        .locator('.tabBar .addTab')
        .evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region')),
      'no-drag',
    );
    assert.equal(layout.height, 50);
    assert.ok(layout.inset >= -1, JSON.stringify(layout));
    assert.ok(layout.outline.every((s) => s === 'none'));
    const expectedInset = process.platform === 'darwin' ? 78 : 12;
    assert.equal(layout.padding, docked && !left ? expectedInset + 'px' : '10px');
    assert.equal(await nav.isVisible(), left);
    if (left) assert.equal((await nav.boundingBox())!.width, width);
    else {
      assert.equal((await btn(zh.expandSidebar).boundingBox())!.x, expectedInset);
      assert.ok((await btn(zh.newChat).boundingBox())!.x > expectedInset);
    }
    if (docked) {
      assert.equal(layout.header, 0);
      assert.equal(await page.locator('.stream').isVisible(), false);
      assert.equal(layout.footerPosition, 'static');
      assert.ok((await draft.isEditable()) && (await draft.isVisible()));
      assert.ok(pane.bounds.y + pane.bounds.height <= layout.footer + 1);
      assert.equal(layout.stage, left ? width + 1 : 0);
      assert.equal(pane.bounds.x, layout.stage);
      assert.equal(pane.bounds.width + pane.bounds.x, layout.width);
    } else {
      assert.deepEqual(layout.titles[0], layout.titles[1]);
      assert.match(layout.titles[0][1], /^1px solid/);
      assert.equal(layout.titles[0][2], 'drag');
      assert.equal(layout.header, 50);
    }
    console.log({ left, docked, pane, footer: layout.footer, overflow: layout.overflow });
    return pane;
  };
  await btn(zh.collapseSidebar).click();
  await checkLayout(false, false);
  await shot('split-hidden', true);
  await btn(zh.expandSidebar).click();
  await checkLayout(true, false);
  await btn(zh.maximizePanel).click();
  const full = await checkLayout(true, true);
  await shot('dock-sidebar', true);
  await key('b');
  await checkLayout(false, true);
  await shot('dock-hidden', true);
  await btn(zh.expandSidebar).click();
  assert.deepEqual(await checkLayout(true, true), full);
  assert.equal(await draft.inputValue(), 'Review the workspace guide');
  for (const label of ['Agent', zh.isolation]) {
    await btn(label).click();
    await page.locator('.compose .menu').waitFor();
    await hidden();
    await page.keyboard.press('Escape');
    assert.deepEqual(await align(), full);
  }
  await draft.fill('/layout');
  const skillOption = page.getByRole('option', { name: /layout-check/ });
  await skillOption.waitFor();
  await hidden();
  await skillOption.click();
  await page.getByText('/layout-check ×').click();
  assert.deepEqual(await align(), full);
  await draft.fill('Review @gdmd');
  await page.locator('.slash button').waitFor();
  await hidden();
  await page.locator('.slash button').first().click();
  await page.locator('.dockFooter .reference').waitFor();
  const withChip = await checkLayout(true, true);
  assert.ok(withChip.bounds.height < full.bounds.height);
  await page.locator('.reference').click();
  await draft.fill('Review the workspace guide');
  await btn(zh.viewChat).click();
  assert.deepEqual(await align(), original);
  assert.equal(await draft.inputValue(), 'Review the workspace guide');
  await btn(zh.maximizePanel).click();
  assert.deepEqual(await align(), full);
  assert.equal(full.id, original.id);
  assert.ok(full.bounds.width > original.bounds.width);
  assert.ok(full.inner[0] > original.inner[0]);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(390, 844));
  await page.waitForFunction(() => innerWidth === 390 && innerHeight === 844);
  const narrow = await checkLayout(false, true);
  assert.equal(narrow.id, original.id);
  assert.equal(narrow.inner[0], 390);
  await btn(zh.expandSidebar).click();
  await nav.waitFor();
  await hidden();
  await page.keyboard.press('Escape');
  await nav.waitFor({ state: 'hidden' });
  assert.deepEqual(await align(), narrow);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
  await page.waitForFunction(() => innerWidth === 1440 && innerHeight === 900);
  await nav.waitFor(); // Measure the canvas after React restores the desktop sidebar.
  assert.deepEqual(await align(), full);
  await btn(zh.restorePanel).click();
  assert.deepEqual(await align(), original);
  await key(',');
  await page.locator('.sheet').waitFor();
  await hidden();
  await page.keyboard.press('Escape');
  assert.deepEqual(await align(), original);
  await key('\\');
  await page.locator('.results').waitFor({ state: 'hidden' });
  await hidden();
  await key('\\');
  assert.deepEqual(await align(), original);
  const opening = page.waitForResponse(
    (r) => r.url().endsWith('/api/terminal') && r.request().method() === 'POST',
  );
  await key('j');
  const session = await (await opening).json();
  assert.ok(session.pid > 1 && session.group > 1);
  pids.push(session.pid, -session.group);
  await hidden();
  const input = page.getByLabel(zh.terminalInput);
  await page.waitForFunction(() =>
    document.querySelector('.terminalPanel .xterm-rows')?.textContent?.includes('workspace'),
  );
  await input.focus();
  await page.keyboard.type('printf "TAB_%s\\n" READY; sleep 60');
  await input.press('Enter');
  await page.waitForFunction(() =>
    document.querySelector('.terminalPanel .xterm-rows')?.textContent?.includes('TAB_READY'),
  );
  await tool(page, 'browser');
  assert.deepEqual(await align(), original);
  await add();
  await hidden();
  assert.deepEqual(
    await page.locator('.workspaceTab').evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-kind'))),
    ['file', 'files', 'file', 'diff', 'browser', 'terminal', 'new'],
  );
  for (const kind of ['files', 'diff', 'terminal', 'new', 'file']) {
    await tab(page, 'browser').click();
    assert.deepEqual(await align(), original);
    await tab(page, kind).first().click();
    await hidden();
  }
  await page.locator('.filePane:visible .crumbs').filter({ hasText: 'docs / Guide.md' }).waitFor();
  for (const label of [zh.copyPath, zh.copyContent, zh.openFileEditor, zh.openTree])
    await btn(label).waitFor();
  await shot('file-light');
  await mode('dark');
  await tool(page, 'diff');
  await hidden();
  await shot('workspace-dark');
  await key('j');
  await input.waitFor();
  assert.equal(await tab(page, 'terminal').count(), 1);
  await btn(zh.closeTerminal).click();
  await tab(page, 'terminal').waitFor({ state: 'detached' });
  for (const pid of [session.pid, -session.group])
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  await tab(page, 'file').first().click({ button: 'middle' });
  assert.equal(await tab(page, 'file').count(), 1);
  await tab(page, 'browser').click();
  await align();
  await page.locator('[data-kind=browser] .closeTab').click();
  await hidden();
  for (let n = 0; n < 4; n++) await page.locator('.workspaceTab .closeTab').first().click();
  await search.waitFor();
  assert.equal(await page.locator('.workspaceTab').count(), 1);
  await tool(page, 'browser');
  await page.getByLabel(zh.localAddress).fill('127.0.0.1:' + port + '/phase7');
  await page.getByLabel(zh.localAddress).press('Enter');
  await page.getByRole('tab', { name: 'Isolated' }).waitFor();
  const prior = await align();
  await btn(zh.focusView).click();
  await btn(zh.exitFocus).waitFor();
  await page.waitForTimeout(250);
  await shot('full-dark', true);
  await typeCapsule('Generate local preview');
  await page.waitForTimeout(100);
  await clickNative('.primary');
  await page.getByText('Ready turn1').waitFor();
  assert.equal(await page.locator('.focusView').count(), 0);
  assert.equal(await tab(page, 'browser').count(), 2);
  await tab(page, 'browser').first().click();
  assert.deepEqual(await align(), prior);
  console.log({
    tabs: 7,
    original,
    full,
    narrow,
    check,
    coverage: 'new,file,files,diff,terminal,settings,collapse',
    closedGroup: session.group,
    residual: 0,
  });
}
