// Run after the isolated desktop:build; never attach to an existing desktop profile.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, symlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { fixture } from '../../core-runtime/test/fixture';
import { database, dataRoot } from '../../orchestrator/src/db';
import { seed } from '../../orchestrator/test/repository';
import { launchPipe } from './pipe';

const f = fixture();
const out = process.env.SPECPILOT_EVIDENCE || f.base;
seed(f.workingDir);
const db = database(dataRoot(f.root));
const graph = crypto.randomUUID(),
  space = crypto.randomUUID(),
  node = crypto.randomUUID();
db.prepare('INSERT INTO workspaces(id,path) VALUES(?,?)').run(space, f.workingDir);
db.prepare(
  "INSERT INTO task_graphs(id,workspaceId,title,status,policy) VALUES(?,?,'Remote Demo','done','{}')",
).run(graph, space);
db.prepare(
  "INSERT INTO task_nodes(id,graphId,status,provider,detail,prompt,reply,checkpoint) VALUES(?,?,'done','codex','{}','测试','已完成',?)",
).run(node, graph, 'a'.repeat(40));
db.prepare(
  "INSERT INTO artifacts(id,nodeId,path,kind,content,diff) VALUES(?,?,'index.html','html',?,'')",
).run(
  crypto.randomUUID(),
  node,
  Buffer.from(
    '<!doctype html><h1>Demo</h1><script>document.querySelector("h1").textContent="Remote preview"</script>',
  ),
);
db.close();
symlinkSync(process.execPath, join(f.base, 'node'));
const env = {
  ...process.env,
  HOME: f.base,
  PATH: f.base + ':/usr/bin:/bin',
  SPECPILOT_DESKTOP_DATA_DIR: f.root,
};
const cli = (...args: string[]) =>
  JSON.parse(
    execFileSync(process.execPath, ['../cli/bin/specpilot.mjs', ...args], {
      env,
      timeout: 10000,
      encoding: 'utf8',
    }),
  );
const remote = spawn(process.execPath, ['../orchestrator/dist/main.mjs', '--serve', '--port', '0'], {
  env,
  detached: true,
  stdio: ['ignore', 'pipe', 'inherit'],
});
const exited = once(remote, 'exit');
const pids = new Set([remote.pid!, -remote.pid!]);
let chromium = false;
function sample() {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,pgid=,comm='], { encoding: 'utf8' })
    .trim()
    .split('\n');
  for (const line of rows) {
    const [pid, parent, group] = line.trim().split(/\s+/).slice(0, 3).map(Number);
    if (!pids.has(parent) && !pids.has(pid)) continue;
    if (/(chromium|headless_shell|chrome-headless-shell)/i.test(line)) chromium = true;
    pids.add(pid);
    if (pid === group) pids.add(-group);
  }
}
const timer = setInterval(sample, 200);
try {
  const { port } = JSON.parse(
    (await Promise.race([once(createInterface({ input: remote.stdout }), 'line'), exited]))[0],
  );
  const origin = 'http://127.0.0.1:' + port;
  // Give the remote tray an unambiguous, non-zero snapshot after recovery.
  const live = database(f.root);
  const running = crypto.randomUUID();
  live
    .prepare("INSERT INTO task_graphs(id,workspaceId,title,status,policy) VALUES(?,?,'Tray','running','{}')")
    .run(running, space);
  live
    .prepare(
      "INSERT INTO task_nodes(id,graphId,status,provider,detail,prompt) VALUES(?,?,'running','codex','{}','托盘检查')",
    )
    .run(crypto.randomUUID(), running);
  live.close();
  for (const thin of [false, true]) {
    const profile = fixture();
    const electron = await launchPipe(
      createRequire(import.meta.url)('electron'),
      {
        ...process.env,
        PATH: profile.path,
        SPECPILOT_DESKTOP_DATA_DIR: profile.root,
      } as Record<string, string>,
      profile.base,
      thin ? ['--thin'] : [],
    );
    pids.add(electron.process().pid!);
    const page = await electron.firstWindow();
    const errors: string[] = [];
    let revoking = false;
    let expected401 = 0;
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      if (revoking && /Failed to load resource.*401/.test(m.text())) expected401++;
      else errors.push(m.text().slice(0, 150));
    });
    page.setDefaultTimeout(15000);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    try {
      await page.waitForLoadState('domcontentloaded');
      const config = await page.evaluate(() => window.desktop.getBridgeConfig());
      assert.equal(config.hostMode, thin ? 'picker' : 'local');
      assert(!config.token);
      const home = new URL(page.url()).origin;
      // Compare headers inside the main process. Never export a header through the test pipe.
      await electron.evaluate(
        ({ session }, { home, origin, thin }) => {
          const seen = new Map<string, string>();
          const audit = { valid: true, remote: false, home: false };
          Object.assign(globalThis, { audit });
          session.defaultSession.webRequest.onSendHeaders((d) => {
            const key = new URL(d.url).origin;
            const header = d.requestHeaders.Authorization || '';
            if (key !== home && key !== origin) audit.valid = false;
            if (key === home && thin) {
              if (header) audit.valid = false;
              return;
            }
            if (
              !/^Bearer [a-f0-9]{64}$/.test(header) ||
              (seen.has(key) && seen.get(key) !== header) ||
              seen.get(key === home ? origin : home) === header
            )
              audit.valid = false;
            seen.set(key, header);
            if (key === origin) audit.remote = true;
            if (key === home) audit.home = true;
          });
        },
        { home, origin, thin },
      );
      if (thin) {
        assert(
          !config.pid &&
            !existsSync(join(profile.root, 'desktop-runtime.json')) &&
            !existsSync(join(profile.root, 'specpilot.db')),
        );
        assert.equal((await fetch(home + '/api/state')).status, 404);
      } else {
        pids.add(config.pid);
        assert(await page.evaluate(async () => (await fetch('/api/state')).ok));
        await page.locator('.utilities button').first().click();
        await page.locator('.groups [data-group=remote]').click();
        const add = button('添加常驻主机');
        await add.waitFor();
        assert.equal(await page.locator('.hostManager form').count(), 0);
        await add.click();
        await page.locator('.hostManager').getByRole('button', { name: '取消' }).click();
        await add.click();
      }
      await page.locator('.hostManager input[name=name]').waitFor();
      for (const [w, h] of [
        [390, 844],
        [1440, 900],
      ]) {
        await electron.evaluate(
          ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
          [w, h],
        );
        await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [w, h]);
        if (!thin && w === 390) {
          const nav = await page.locator('.groups').evaluate((el) => {
            const strip = el.querySelector('.groupStrip')!;
            strip.scrollLeft = strip.scrollWidth;
            const last = Array.from(strip.querySelectorAll('button'))
              .filter((b) => b.offsetWidth)
              .at(-1)!;
            const reachable = last.getBoundingClientRect().right <= el.getBoundingClientRect().right;
            const scrolled = strip.scrollLeft > 0;
            strip.scrollLeft = 0;
            return { reachable, scrolled, overflow: el.scrollWidth - el.clientWidth };
          });
          assert.deepEqual(nav, { reachable: true, scrolled: true, overflow: 0 });
          console.log({ nav });
        }
        for (const theme of ['dark', 'light'] as const) {
          await page.emulateMedia({ colorScheme: theme });
          await page.waitForFunction(
            (theme) => matchMedia('(prefers-color-scheme: ' + theme + ')').matches,
            theme,
          );
          await page.waitForTimeout(250);
          const metrics = await page.evaluate(() => ({
            overflow: document.documentElement.scrollWidth - innerWidth,
            fields: Array.from(document.querySelectorAll('.hostManager input'), (i) => {
              const r = i.getBoundingClientRect();
              return [r.left, r.right, r.height];
            }),
          }));
          assert.equal(metrics.overflow, 0);
          assert.equal(metrics.fields.length, 3);
          assert(metrics.fields.every((r) => r[2] === 42 && String(r) === String(metrics.fields[0])));
          const path = join(out, (thin ? 'thin' : 'hosts') + '-' + w + '-' + theme + '.png');
          await page.screenshot({ path, scale: 'css' });
          console.log(path, metrics);
        }
      }
      await page.fill('.hostManager input[name=name]', thin ? 'WSL2' : '远程开发机');
      await page.fill('.hostManager input[name=baseUrl]', origin);
      await page.fill(
        '.hostManager input[name=code]',
        cli('pair', '--scope', thin ? 'admin' : 'operator').code,
      );
      await button('添加主机').click();
      await button('测试').click();
      assert.equal(await page.locator('.hostManager form').count(), 0);
      await page.getByText(/已连接 ·/).waitFor();
      const [{ storage }] = JSON.parse(readFileSync(join(profile.root, 'hosts.json'), 'utf8'));
      console.log({ storage, thin });
      await page.screenshot({ path: join(out, (thin ? 'picker' : 'switcher') + '-saved.png'), scale: 'css' });
      await button('连接').click();
      await page.waitForURL(origin + '/');
      await page.locator('.workspaceStage').waitFor();
      const auth = await page.evaluate(async () => (await fetch('/api/auth/me')).json());
      await page.waitForFunction(async () => (await window.desktop.getBridgeConfig()).trayText.includes('1'));
      assert.equal(auth.mode, 'remote');
      assert.equal(auth.scope, thin ? 'admin' : 'operator');
      assert.equal(auth.csrfToken, null);
      const device = cli('devices', 'list').devices.find((d: { id: string }) => d.id === auth.deviceId);
      assert(device);
      assert.equal((await page.evaluate(() => window.desktop.getBridgeConfig())).token, '');
      await page.locator('.hostSwitch').waitFor();
      assert.equal(await page.locator('.utilities button').count(), thin ? 1 : 0);
      const denied = await page.evaluate(async () =>
        Promise.allSettled([
          window.desktop.openInFinder(''),
          window.desktop.pickWorkspaceDirectory(),
          window.desktop.setPreviewTarget('', { x: 0, y: 0, width: 1, height: 1 }, 390),
          window.desktop.openInEditor(''),
          window.desktop.openInTerminal(''),
          window.desktop.pickSkillSource(),
          window.desktop.openSkillInEditor(''),
          window.desktop.verifyBrowser({ workspaceId: '' }),
        ]).then((results) =>
          results.every((r) => r.status === 'rejected' && String(r.reason).includes('仅本机可用')),
        ),
      );
      assert(denied);
      const blocked = await electron.evaluate(async ({ session }, url) => {
        try {
          await session.defaultSession.fetch(url);
          return false;
        } catch (e) {
          return String(e).includes('ERR_BLOCKED_BY_CLIENT');
        }
      }, home + '/');
      assert(blocked);
      await page.evaluate((id) => (location.hash = id), graph);
      await button('安全预览').click();
      const frame = page.frameLocator('.hostDelivery iframe');
      await frame.getByText('Remote preview').waitFor();
      assert.equal(await frame.locator('body').evaluate(() => typeof window.desktop), 'undefined');
      assert.equal(
        await page.locator('.hostDelivery iframe').getAttribute('sandbox'),
        'allow-scripts allow-forms',
      );
      if (!thin) {
        const proof = page.waitForResponse((r) => r.url().endsWith('/api/verify/browser/run'));
        await button('浏览器验收').click();
        assert((await (await proof).json()).passed);
        for (const [w, h, name] of [
          [1440, 900, '桌面'],
          [390, 844, '手机'],
        ] as const) {
          await button(name + ' ' + w + '×' + h).click();
          const img = page.locator('.hostDelivery img');
          await img.evaluate((i) => (i as HTMLImageElement).decode());
          assert.deepEqual(
            await img.evaluate((i) => [
              (i as HTMLImageElement).naturalWidth,
              (i as HTMLImageElement).naturalHeight,
            ]),
            [w, h],
          );
          await page.screenshot({ path: join(out, 'proof-' + w + '.png'), scale: 'css' });
        }
      }
      if (thin) {
        await page.locator('.utilities button').first().click();
        await page.locator('.groups [data-group=remote]').click();
        await page.locator('.hookSettings:not(.hostManager)').waitFor();
        assert.equal(await page.locator('.sharingSettings').count(), 0);
        await page.locator('.backToApp').click();
      }
      await button('切换主机').click();
      await page.locator('.hostDialog').waitFor();
      for (const theme of ['dark', 'light'] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await page.waitForTimeout(150);
        await page.screenshot({
          path: join(out, (thin ? 'admin' : 'operator') + '-switch-' + theme + '.png'),
          scale: 'css',
        });
      }
      await page.keyboard.press('Escape');
      revoking = true;
      assert(cli('devices', 'revoke', device.id).revoked);
      await page.getByText('设备已吊销，请重新配对').waitFor();
      await button(thin ? '返回主机选择' : '切回本机').click();
      await page.waitForURL(home + '/');
      await page.locator(thin ? '.hostPicker' : '.workspaceStage').waitFor();
      const after = await page.evaluate(() => window.desktop.getBridgeConfig());
      assert.equal(after.hostMode, config.hostMode);
      assert.equal(after.trayText, config.trayText);
      if (!thin)
        assert.equal(
          await page.evaluate(async () => (await (await fetch('/api/state')).json()).workspaces.length),
          0,
        );
      if (!thin) await button('切换主机').click();
      await page.locator('.hostManager .removeHost').click();
      await page.locator('.hostManager .removeHost').waitFor({ state: 'detached' });
      assert.equal(await page.evaluate(async () => (await window.desktop.listHosts()).hosts.length), 0);
      const headers = await electron.evaluate(
        () => (globalThis as typeof globalThis & { audit: unknown }).audit,
      );
      assert.deepEqual(headers, { valid: true, remote: true, home: !thin });
      assert.deepEqual(errors, []);
      console.log({
        thin,
        blocked,
        denied,
        restored: after.hostMode,
        tray: after.trayText,
        rendererErrors: errors.length,
        expected401,
        headers,
      });
    } catch (e) {
      console.log({ errors, url: page.url(), text: (await page.locator('body').innerText()).slice(0, 360) });
      await page.screenshot({ path: join(out, 'failed.png') });
      throw e;
    } finally {
      await electron.close();
    }
  }
} finally {
  clearInterval(timer);
  remote.kill('SIGTERM');
  assert.deepEqual(await exited, [0, null]);
  await wait(500);
  for (const pid of pids) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  console.log({ confirmedESRCH: [...pids], residual: 0, chromium });
}
assert(chromium);
