import { tool, expectViewport } from './tabs';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createVite } from 'vite';
import type { ElectronApplication, Page } from 'playwright';
import { seed } from '../../orchestrator/test/repository';
import { zh } from '../../ui/src/i18n';
export async function phase6(
  app: ElectronApplication,
  page: Page,
  f: { workingDir: string; root: string; base: string },
  pids: number[],
) {
  page.setDefaultTimeout(12000);
  const key = (s: string) =>
    page.keyboard.press((process.platform === 'darwin' ? 'Meta' : 'Control') + '+' + s);
  const btn = (name: string) => page.getByRole('button', { name, exact: true });
  const command = async (name: string) => {
    await key('k');
    await page.locator('.palette input').fill(name);
    await page.keyboard.press('Enter');
    await page.locator('.palette').waitFor({ state: 'hidden' });
  };
  const shot = async (name: string) => {
    await page.waitForTimeout(250);
    const dims = await page.evaluate(() => [
      innerWidth,
      innerHeight,
      document.documentElement.scrollWidth - innerWidth,
      ...Array.from(
        document.querySelectorAll(
          '.center,.results,.compose,.settingsScroll,.address,.paths,.utilities,.rowPopup,.confirmRow,.browserHome,.folders',
        ),
      ).map((n) => n.scrollWidth - n.clientWidth),
    ]);
    assert.deepEqual(dims.slice(0, 2), [1440, 900]);
    assert.ok(
      dims.slice(2).every((v) => v === 0),
      String(dims),
    );
    const path = join(f.base, name + '.png');
    await page.screenshot({ path, scale: 'css' });
    console.log({ path, dims });
  };
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
  await btn(zh.openFolder).waitFor();
  assert.equal(await btn(zh.openFolder).evaluate((e) => e.matches(':focus')), false);
  assert.equal(await page.locator('.utilities button').count(), 1);
  assert.equal(await page.locator('.utilities kbd').evaluate((e) => getComputedStyle(e).borderWidth), '0px');
  const path = 'docs/Guide.md';
  mkdirSync(join(f.workingDir, 'docs'));
  writeFileSync(join(f.workingDir, path), '# Local notes\nPRIVATE_BODY_ONLY\n');
  seed(f.workingDir, 'docs');
  await page.evaluate(
    (detail) => window.dispatchEvent(new CustomEvent('workspace-drop', { detail })),
    f.workingDir,
  );
  const draft = page.getByLabel(zh.message, { exact: true });
  await draft.fill('unsent');
  await page.locator('.folder').hover();
  await btn(zh.projectMenu).click();
  await btn(zh.newWorktreeChat).click();
  assert.equal(await draft.inputValue(), '');
  assert.equal(await btn(zh.isolation).innerText(), zh.isolated);
  await draft.fill('isolated draft');
  await page.locator('.folder').hover();
  await btn(zh.newProjectChat).click();
  assert.equal(await draft.inputValue(), '');
  assert.equal(await btn(zh.isolation).innerText(), zh.direct);
  assert.equal(await page.locator('.folder[aria-pressed=true]').getAttribute('title'), f.workingDir);
  await btn(zh.results).click();
  await tool(page, 'files');
  await page.locator('.paths').waitFor();
  await key('\\');
  await page.locator('.results').waitFor({ state: 'hidden' });
  await key('\\');
  await page.getByTitle(path).click();
  await page
    .locator('article')
    .getByText(/PRIVATE_BODY_ONLY/)
    .waitFor();
  writeFileSync(join(f.workingDir, path), '# Edited notes\nPRIVATE_BODY_ONLY\n');
  await page
    .locator('article')
    .getByText(/Edited notes/)
    .waitFor();
  await tool(page, 'diff');
  await page.getByText('-# Local notes', { exact: true }).waitFor();
  const composer = await draft.elementHandle();
  await btn(zh.maximizePanel).click();
  await page.locator('.dockFooter textarea').waitFor();
  await draft.fill('Before note');
  await page.locator('.diff button.add').first().click();
  await page.getByPlaceholder(zh.addAComment).fill('Review title');
  await btn(zh.sendToChat).click();
  const input = page.getByLabel(zh.message, { exact: true });
  await page.waitForFunction(() =>
    document.querySelector<HTMLTextAreaElement>('.compose textarea')?.value.includes('Review title'),
  );
  assert.match(await input.inputValue(), /^Before note\n/);
  const note = await input.inputValue();
  await btn(zh.viewChat).click();
  await page.locator('.stream').waitFor();
  assert.equal(await input.inputValue(), note);
  assert.ok(await input.evaluate((el, original) => el === original, composer));
  await input.fill('');
  const methods: string[] = [],
    blocked: string[] = [];
  const bridge = await page.evaluate(() => location.origin);
  const api = createServer();
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  const endpoint = api.address();
  assert.ok(endpoint && typeof endpoint === 'object' && endpoint.port !== 4317);
  const other = 'http://127.0.0.1:' + endpoint.port;
  const root = join(f.base, 'hmr');
  mkdirSync(root);
  writeFileSync(
    join(root, 'index.html'),
    `<!doctype html><title>Vite fixture</title><body>Dev server<script type="module">
      import.meta.hot.on('fixture:update', () => { document.body.dataset.updated = 'yes' });
      document.body.dataset.ready = 'yes';
    </script></body>`,
  );
  const vite = await createVite({
    root,
    configFile: false,
    envFile: false,
    logLevel: 'silent',
    server: { middlewareMode: true, hmr: { server: api, clientPort: endpoint.port } },
  });
  let authSeen = false;
  let viteProtocol = false;
  api.on('upgrade', (req) => {
    viteProtocol ||= req.headers['sec-websocket-protocol'] === 'vite-hmr';
    authSeen ||= !!req.headers.authorization;
  });
  api.on('request', (req, res) => {
    authSeen ||= !!req.headers.authorization;
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.url === '/api') return res.end('cross-port-ok');
    if (req.url === '/asset.js') return res.end('window.loadedAsset = true;');
    vite.middlewares(req, res);
  });
  const server = createServer((req, res) => {
    authSeen ||= !!req.headers.authorization;
    if (req.url === '/redirect' || req.url === '/to-bridge') {
      res.writeHead(302, { location: req.url === '/redirect' ? other + '/' : bridge + '/blocked' });
      return res.end();
    }
    methods.push(req.method!);
    if (req.url === '/blocked') blocked.push(req.url);
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><title>Local test</title><a href="/next">next</a>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object' && addr.port !== 4317);
  const base = 'http://127.0.0.1:' + addr.port;
  const inspect = (code: string) =>
    app.evaluate(({ BrowserWindow }, code) => {
      const children = BrowserWindow.getAllWindows()[0].contentView.children;
      const view = (children.find((v) => v.getVisible()) ?? children[0]) as
        Electron.WebContentsView | undefined;
      return view?.webContents.executeJavaScript(code, true);
    }, code);
  const wait = async (code: string) => {
    for (let i = 0; i < 60; i++) {
      if (await inspect(code)) return;
      await page.waitForTimeout(80);
    }
    throw Error(
      code +
        ': ' +
        JSON.stringify(
          await inspect(
            '[location.href,document.title,innerWidth,innerHeight,window.blockedTypes,window.frameDenied]',
          ),
        ),
    );
  };
  try {
    await tool(page, 'browser');
    const field = page.getByLabel(zh.localAddress);
    const go = async (value: string) => {
      await field.fill(value);
      await field.press('Enter');
    };
    await command(zh.dark);
    await page.waitForFunction(() => document.documentElement.style.colorScheme === 'dark');
    await go('   ');
    await field.fill('');
    await field.press('Enter');
    await page.getByTitle(zh.reloadPage).click();
    assert.equal(await page.locator('.addressHint').count(), 0);
    assert.equal(await page.locator('.browserHome button').count(), 3);
    assert.equal(await inspect('true'), undefined);
    assert.deepEqual(
      await page
        .locator('.workspaceTab [role=tab]')
        .allTextContents()
        .then((t) => t.map((s) => s.replace(/\d+\+?$/, ''))),
      [zh.files, 'Guide.md', zh.changes, zh.localBrowser],
    );
    assert.ok(
      await page
        .locator('.address')
        .evaluate(
          (el) =>
            el.clientHeight < 52 &&
            Array.from(el.children).every(
              (child) =>
                Math.abs(
                  child.getBoundingClientRect().top +
                    child.clientHeight / 2 -
                    el.getBoundingClientRect().top -
                    el.clientHeight / 2,
                ) < 3,
            ),
        ),
    );
    await shot('ui-dark');
    for (const url of [
      'http://127.0.0.1:4317/',
      'file:///tmp/not-allowed',
      'javascript:alert(1)',
      'chrome://settings',
      'https://example.org/?access_token=bad',
      'http://localhost:4317/',
      bridge + '/api/state',
      'http://x@localhost:3333/',
    ]) {
      await go(url);
      await page.getByText(zh.invalidAddress).waitFor();
      assert.equal(await inspect('true'), undefined);
    }
    await go('');
    assert.equal(await page.locator('.addressHint').count(), 0);
    await go('127.0.0.1:' + addr.port + '/start');
    await wait('document.title==="Local test"');
    const initial = await expectViewport(app, page);
    assert.equal(await btn('auto').getAttribute('title'), zh.autoViewport);
    assert.deepEqual(await inspect('[typeof window.desktop,typeof require]'), ['undefined', 'undefined']);
    await page.getByRole('tab', { name: 'Local test', exact: true }).waitFor();
    assert.equal(await field.inputValue(), base + '/start');
    assert.equal(await inspect(`fetch('${other}/api').then(r=>r.text())`), 'cross-port-ok');
    await inspect(
      `const script = document.createElement('script');script.src='${other}/asset.js';document.head.append(script)`,
    );
    await wait('window.loadedAsset === true');
    await inspect(
      `Promise.all(['GET','HEAD','POST','PATCH','PUT','DELETE'].map(method=>fetch('/submit',{method}).then(r=>r.ok)))`,
    );
    for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'])
      assert.ok(methods.includes(method));
    await inspect('document.querySelector("a").click()');
    await wait('location.pathname==="/next"');
    console.log(
      await app.evaluate(({ BrowserWindow }) =>
        (
          BrowserWindow.getAllWindows()[0].contentView.children[0] as Electron.WebContentsView
        ).webContents.navigationHistory
          .getAllEntries()
          .map((e) => e.url),
      ),
    );
    await page.getByTitle(zh.previousPage).click();
    await wait('location.pathname==="/start"');
    await page.getByTitle(zh.nextPage).click();
    await wait('location.pathname==="/next"');
    await go(base + '/typed');
    await wait('location.pathname==="/typed"');
    for (const mode of [1440, 390, 'auto'] as const) {
      await btn(String(mode)).click();
      const view = await expectViewport(app, page, mode);
      if (mode === 'auto') assert.deepEqual(view, initial);
      const started = await inspect('performance.timeOrigin');
      await page.getByTitle(zh.reloadPage).click();
      await wait(
        'performance.timeOrigin !== ' +
          started +
          ' && document.readyState==="complete" && document.title==="Local test"',
      );
      assert.deepEqual(await expectViewport(app, page, mode), view);
      console.log({ mode, reloaded: view });
    }
    // Record network-layer denial of fetch, redirects and embedded frames.
    await app.evaluate(({ BrowserWindow }) => {
      const wc = (BrowserWindow.getAllWindows()[0].contentView.children[0] as Electron.WebContentsView)
        .webContents;
      wc.on('will-frame-navigate', (e) => {
        if (!e.isMainFrame && e.defaultPrevented)
          void wc.executeJavaScript('window.frameDenied = true').catch(() => {});
      });
      wc.session.webRequest.onErrorOccurred((d) => {
        if (d.error.includes('BLOCKED_BY_CLIENT'))
          void wc
            .executeJavaScript(
              'window.blockedTypes = [...(window.blockedTypes || []),' + JSON.stringify(d.resourceType) + ']',
            )
            .catch(() => {});
      });
    });
    assert.equal(
      await inspect(`fetch('${bridge}/blocked',{mode:'no-cors'}).then(()=>true,()=>false)`),
      false,
    );
    assert.equal(await inspect(`fetch('/to-bridge',{mode:'no-cors'}).then(()=>true,()=>false)`), false);
    await inspect(
      `const iframe=document.createElement('iframe');iframe.src='${bridge}/blocked';document.body.append(iframe)`,
    );
    await wait(
      'window.blockedTypes?.includes("xhr") && (window.frameDenied || window.blockedTypes.includes("subFrame"))',
    );
    await inspect(`location.href='${bridge}/blocked'`);
    await page.waitForTimeout(200);
    assert.equal(await inspect('location.href'), base + '/typed');
    await inspect(`window.open('/redirect','_blank');void 0`);
    await page.getByRole('tab', { name: 'Vite fixture', exact: true }).waitFor();
    await wait(
      'location.href==="' +
        other +
        '/" && typeof require==="undefined" && typeof window.desktop==="undefined"',
    );
    for (let n = 0; n < 60 && !vite.ws.clients.size; n++) await page.waitForTimeout(80);
    assert.equal(vite.ws.clients.size, 1, 'real Vite HMR WebSocket');
    assert.ok(viteProtocol);
    await wait('document.body.dataset.ready==="yes"');
    vite.ws.send({ type: 'custom', event: 'fixture:update', data: {} });
    await wait('document.body.dataset.updated==="yes"');
    assert.equal(await field.inputValue(), other + '/');
    await inspect(`history.pushState({},'', '/app');document.title='Updated title'`);
    await page.getByRole('tab', { name: 'Updated title', exact: true }).waitFor();
    assert.equal(await field.inputValue(), other + '/app');
    await go('localhost:' + addr.port + '/local');
    await wait('location.hostname==="localhost" && location.pathname==="/local"');
    await page.getByTitle(zh.previousPage).click();
    await wait('location.pathname==="/app"');
    await page.getByTitle(zh.nextPage).click();
    await wait('location.pathname==="/local"');
    assert.equal(authSeen, false);
    console.log({
      methods,
      blockedBridge: true,
      crossPort: true,
      viteHmr: true,
      titleSync: true,
      isolated: true,
      dualViewport: true,
      authSeen,
    });
    await tool(page, 'files');
    await command(zh.dark);
    await page.waitForFunction(() => document.documentElement.style.colorScheme === 'dark');
    await btn(zh.isolation).click();
    await page.getByRole('option', { name: 'Worktree' }).click();
    await input.fill('Summarize @gdmd');
    await page.locator('.slash button').waitFor();
    await input.press('ArrowDown');
    await input.press('ArrowUp');
    await input.press('Enter');
    await page.locator('.reference').waitFor();
    await shot('phase6-dark');
    const beforeSend = await page
      .locator('.workspaceTab')
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-kind')));
    await btn(zh.maximizePanel).click();
    await page.locator('.dockFooter .reference').waitFor();
    const post = page.waitForRequest((r) => r.url().endsWith('/api/turns'));
    await btn(zh.send).click();
    const payload = (await post).postDataJSON();
    assert.equal(payload.isolation, 'worktree');
    assert.deepEqual(payload.references, [path]);
    assert.ok(!JSON.stringify(payload).includes('PRIVATE_BODY_ONLY'));
    await page.getByText('Ready turn1').waitFor();
    await page.locator('.thread .lucide-git-branch').waitFor();
    await page.locator('.branch summary').getByText(/\+1/).waitFor();
    const wire = JSON.parse(
      readFileSync(join(f.root, 'trees', 'wire'), 'utf8')
        .trim()
        .split('\n')
        .at(-1)!,
    );
    assert.equal(wire.prompt, 'Summarize \n\n附件 "docs/Guide.md"');
    pids.push(wire.pid);
    console.log({ pointer: wire.prompt, worktree: true });
    await page.locator('.center > header').waitFor();
    assert.equal(await page.locator('.dockFooter').count(), 0);
    assert.deepEqual(
      await page
        .locator('.workspaceTab')
        .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-kind'))),
      [...beforeSend, 'browser'],
    );
    assert.ok(
      await app.evaluate(
        ({ BrowserWindow }, id) =>
          BrowserWindow.getAllWindows()[0].contentView.children.some(
            (v) => !v.getVisible() && (v as Electron.WebContentsView).webContents.id === id,
          ),
        initial.id,
      ),
    );
    await page.locator('.browserPanel:visible').getByRole('button', { name: zh.selectArtifact }).click();
    await page.getByRole('option', { name: zh.browserHome }).click();
    await page.locator('.browserHome').getByText('index.html', { exact: true }).click();
    await wait('location.hostname.endsWith(".preview.localhost") && typeof window.desktop==="undefined"');
    assert.equal(await inspect(`fetch('${base}/blocked',{mode:'no-cors'}).then(()=>true,()=>false)`), false);
    await inspect(`window.open('${base}/blocked');location.href='${base}/blocked';void 0`);
    await page.waitForTimeout(200);
    assert.equal(await inspect('location.hostname.endsWith(".preview.localhost")'), true);
    assert.deepEqual(blocked, []);
    console.log({ signedOutboundBlocked: true });
    await tool(page, 'diff');
    await tool(page, 'files');
    await page.locator('.directory').getByTitle(path).click();
    await page
      .locator('article')
      .getByText(/# Local notes/)
      .waitFor();
    await command(zh.light);
    await page.waitForFunction(() => document.documentElement.style.colorScheme === 'light');
    await shot('phase6-light');
    await page.locator('.changeCount').filter({ hasText: /^1$/ }).waitFor();
    await page.locator('.folder').hover();
    await btn(zh.projectMenu).click();
    await btn(zh.newWorktreeChat).waitFor();
    await page.locator('.rowPopup').getByRole('button', { name: zh.showInFinder }).waitFor();
    await shot('ui-light');
    await btn(zh.removeSpace).click();
    await btn(zh.cancel).click();
    assert.equal(await page.locator('.folder').count(), 1);
    await page.evaluate(() => {
      const actual = window.fetch;
      window.fetch = async (url, init) => {
        if (url !== '/api/providers/updates') return actual(url, init);
        if (init?.method !== 'POST') throw Error('Wrong method');
        performance.mark('updates');
        return Response.json([
          {
            id: 'codex',
            status: 'available',
            currentVersion: '1.0.0',
            latestVersion: '2.0.0',
            updateAvailable: true,
            upgradeCommand: 'npm install -g @openai/codex@latest',
          },
          { id: 'antigravity', status: 'manual' },
          { id: 'claude', status: 'offline' },
        ]);
      };
    });
    const requests = () => page.evaluate(() => performance.getEntriesByName('updates').length);
    await command(zh.agentsPage);
    await btn(zh.checkUpdates).waitFor();
    assert.equal(await requests(), 0);
    await btn(zh.checkUpdates).click();
    await page.getByText(zh.availableUpdate + '2.0.0').waitFor();
    await page.getByText(zh.manualCheck).waitFor();
    await page.getByText(zh.offlineCheck).waitFor();
    assert.equal(await requests(), 1);
    await page.locator('[data-agent=codex] .catalogAction').click();
    await btn(zh.confirmUpgrade).waitFor();
    await page.getByText('npm install -g @openai/codex@latest').waitFor();
    await btn(zh.openUpgrade).waitFor();
    await btn(zh.copyUpgrade).waitFor();
    await shot('phase6-agents');
  } finally {
    await vite.close();
    api.closeAllConnections();
    api.close();
    server.closeAllConnections();
    server.close();
  }
}
