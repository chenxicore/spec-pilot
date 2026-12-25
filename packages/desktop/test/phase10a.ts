import { join } from 'node:path';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { chromium, type Page, type ElectronApplication } from 'playwright';
import { pathToFileURL } from 'node:url';
import { git, ref } from '../../orchestrator/src/worktree/git';
import { seed } from '../../orchestrator/test/repository';
import { zh } from '../../ui/src/i18n';
import { tool } from './tabs';
export function seedDelivery(root: string) {
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({
      name: 'field-notes',
      version: '1.0.0',
      scripts: {
        dev: String.raw`node -e "require('http').createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.setHeader('Content-Security-Policy',\"default-src 'self'; script-src 'self' 'unsafe-inline'\");res.end(require('fs').readFileSync('index.html'))}).listen(+process.env.PORT,'127.0.0.1')"`,
      },
    }),
  );
  seed(root, 'package.json');
  git(root, ['config', 'user.name', 'Smoke']);
  git(root, ['config', 'user.email', 'smoke@localhost']);
  writeFileSync(join(root, 'notes.txt'), 'my unsaved notes');
}
async function business(root: string, tool: boolean) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ]) {
      const p = await browser.newPage({ viewport: { width, height } });
      p.setDefaultTimeout(3500);
      const url = pathToFileURL(join(root, 'index.html')).href;
      await p.route('**/*', (r) => (r.request().url() === url ? r.continue() : r.abort()));
      await p.goto(url);
      const errors: string[] = [];
      p.on('pageerror', (e) => errors.push(e.message));
      if (tool) {
        for (const n of [7, 4, -2]) {
          await p.getByRole('spinbutton').fill(String(n));
          await p.getByRole('button', { name: 'Add' }).click();
        }
      } else await p.getByRole('button', { name: 'Save trail' }).click();
      await p.reload();
      assert.equal(await p.locator('output').innerText(), tool ? '11' : 'Saved');
      assert.deepEqual(errors, []);
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await p.close();
      console.log('independent business PASS', tool ? 'budget' : 'trails', width, height);
    }
  } finally {
    await browser.close();
  }
}
export async function phase10a(
  app: ElectronApplication,
  page: Page,
  f: { root: string; base: string; workingDir: string },
) {
  console.log('evidence', f.base);
  page.setDefaultTimeout(15000);
  const btn = (name: string) => page.getByRole('button', { name, exact: true });
  const key = () => page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
  const theme = async (dark: boolean) => {
    await key();
    await page.locator('.palette input').fill(dark ? zh.dark : zh.light);
    await page.keyboard.press('Enter');
    await page.waitForFunction(
      (d) => document.documentElement.style.colorScheme === d,
      dark ? 'dark' : 'light',
    );
  };
  const shot = async (name: string, narrow = false) => {
    const [w, h] = narrow ? [390, 844] : [1440, 900];
    await app.evaluate(
      ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
      [w, h],
    );
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [w, h]);
    await page.waitForTimeout(220);
    const overflow = await page.evaluate(() =>
      Math.max(
        document.documentElement.scrollWidth - innerWidth,
        ...Array.from(
          document.querySelectorAll('.delivery,.proofResult,.gitDelivery,.palette,.results'),
          (e) => e.scrollWidth - e.clientWidth,
        ),
      ),
    );
    console.log({ name, w, h, overflow });
    await page.screenshot({ path: join(f.base, name + '.png') });
    assert.equal(overflow, 0);
  };
  const state = () => page.evaluate(async () => await (await fetch('/api/state')).json());
  const call = async (path: string, data: object) =>
    page.evaluate(
      async ([url, body]) => {
        const r = await fetch('/api/' + url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (!r.ok) throw Error(await r.text());
        return r.json();
      },
      [path, data] as const,
    );
  await page.evaluate(
    (path) => window.dispatchEvent(new CustomEvent('workspace-drop', { detail: path })),
    f.workingDir,
  );
  await page.locator('.folder').waitFor();
  await theme(false);
  const workspaceId = (await state()).workspaces[0].id;
  const run = async (text: string, graphId?: string, isolation = 'direct') => {
    const t = await call('turns', {
      id: randomUUID(),
      workspaceId,
      text,
      graphId,
      provider: 'codex',
      isolation,
    });
    for (let i = 0; i < 90; i++) {
      const n = (await state()).nodes.find((v: any) => v.id === t.id);
      if (n && !['pending', 'running', 'ready'].includes(n.status)) {
        assert.equal(n.status, 'done', JSON.stringify([n.error, n.status]));
        return n;
      }
      await page.waitForTimeout(200);
    }
    throw Error('turn timeout');
  };
  const verify = async (n: any, service = false) =>
    page.evaluate(
      async (ref) => {
        const result = await window.desktop.verifyBrowser(ref);
        return { ...result, views: result.views.map(({ thumbnail, ...v }) => v) };
      },
      { workspaceId, graphId: n.graphId, nodeId: n.id, worktreeId: service ? n.worktreeId : undefined },
    );
  const a = await run('TRAIL-BAD');
  const bad = await verify(a);
  assert.equal(bad.passed, false);
  assert.ok(bad.views.every((v) => v.overflow && v.errors && v.isolated));
  assert.ok(!JSON.stringify(bad).includes('example-private-token'));
  console.log('negative', bad);
  const b = await run('TRAIL-FIX', a.graphId);
  await business(f.workingDir, false);
  const good = await verify(b);
  console.log('positive', good);
  assert.ok(good.passed);
  assert.ok(good.views.every((v) => v.isolated && v.nonempty));
  for (const url of ['https://example.invalid', await page.evaluate(() => location.origin + '/api/state')])
    assert.equal(
      await page.evaluate(
        async (x) => {
          try {
            await window.desktop.verifyBrowser(x);
            return false;
          } catch {
            return true;
          }
        },
        { workspaceId, url },
      ),
      true,
    );
  const history = page.getByRole('searchbox', { name: zh.searchThreads });
  await history.fill('路线收藏');
  await page.locator('.historyHit mark').first().click();
  await page.locator('#turn-' + b.id).waitFor();
  await key();
  await page.locator('.palette input').fill('TrailNotebook');
  await page.locator('.palette mark').first().waitFor();
  await shot('search-light');
  await page.locator('.palette mark').first().click();
  await page.waitForTimeout(250);
  if (!(await page.locator('.tabBar').isVisible()))
    await page.locator('.turn').last().getByText('TrailNotebook', { exact: false }).click();
  await tool(page, 'diff');
  await btn(zh.runProof).click();
  await page.locator('.proofResult canvas').first().waitFor();
  await page.locator('.proofResult summary').filter({ hasText: zh.proofPass }).waitFor();
  await shot('proof-light');
  await theme(true);
  await shot('proof-dark');
  await shot('proof-narrow', true);
  await shot('proof-wide');
  await page.locator('.proofResult>summary').click();
  await page.locator('.gitDelivery>summary').click();
  const check = page.locator('.gitGroup label').filter({ hasText: 'index.html' }).locator('input');
  await check.check();
  await btn(zh.gitStage).click();
  await btn(zh.gitUnstage).waitFor();
  await page.getByLabel(zh.gitMessage).fill('Publish saved trails');
  await btn(zh.gitCommit).click();
  await shot('git-dark');
  await theme(false);
  await shot('git-light');
  await shot('git-narrow', true);
  await shot('git-review');
  const old = ref(f.workingDir);
  await btn(zh.gitConfirm).click();
  await page.locator('.gitEntry').filter({ hasText: 'Publish saved trails' }).waitFor();
  assert.notEqual(ref(f.workingDir), old);
  assert.equal(git(f.workingDir, ['diff', '--name-only', old, 'HEAD']).toString().trim(), 'index.html');
  assert.equal(readFileSync(join(f.workingDir, 'notes.txt'), 'utf8'), 'my unsaved notes');
  await shot('git-history');
  console.log('staged-only', ref(f.workingDir), 'notes untouched');
  const c = await run('BUDGET', a.graphId);
  await business(f.workingDir, true);
  assert.ok((await verify(c)).passed);
  await history.fill('BUDGET');
  await page.locator('.historyHit mark').first().click();
  await tool(page, 'diff');
  const revert = page.waitForResponse((r) => r.url().endsWith('/revert'));
  await page.locator('.delivery').getByText(zh.revertOnly, { exact: true }).click();
  assert.equal((await revert).status(), 200);
  const nodes = (await state()).nodes;
  assert.equal(nodes.length, 3);
  assert.equal(nodes.at(-1).status, 'cancelled');
  assert.match(readFileSync(join(f.workingDir, 'index.html'), 'utf8'), /Field Notes/);
  await call('settings/' + workspaceId, { preview: 'npm run dev', bootstrap: false });
  const branch = await run('BUDGET', undefined, 'worktree');
  const { url } = await call('tasks/' + branch.graphId + '/preview', {
    node: branch.id,
    tree: branch.worktreeId,
  });
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  await page.waitForTimeout(2200);
  const local = await verify(branch, true);
  assert.ok(local.passed);
  console.log('supervised', local);
  await page.waitForTimeout(400);
  assert.equal(await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().length), 1);
  assert.ok(existsSync(join(f.root, 'visual', b.id, good.id, 'evidence.json')));
}
