import { phase14 } from './phase14';
import { phase13b } from './phase13b';
import { phase13a } from './phase13a';
import { phase12f, preparePicker } from './phase12f';
import { phase12e } from './phase12e';
import { phase12d } from './phase12d';
import { phase12c } from './phase12c';
import { offlineCatalog } from '../../orchestrator/test/catalog-probe';
import { phase12b } from './phase12b';
import { phase12a } from './phase12a';
import { phase10b } from './phase10b';
import { phase10a, seedDelivery } from './phase10a';
import { phase9b } from './phase9b';
import { phase9a } from './phase9a';
import { phase8 } from './phase8';
import { phase7 } from './phase7';
import { phase6 } from './phase6';
import { phase5 } from './phase5';
import { phase4 } from './phase4';
import { phase3 } from './phase3';
import { phase2 } from './phase2';
import { seed } from '../../orchestrator/test/repository';
import { launchPipe } from './pipe';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { phase1 } from './phase1';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { findExecutable } from '../../core-runtime/src/providers';
import { fixture } from '../../core-runtime/test/fixture';
import type { Desktop } from '../src/index';
declare global {
  interface Window {
    desktop: Desktop;
  }
}
const f = fixture();
const memory = process.argv.includes('--phase10b');
const delivery = process.argv.includes('--phase10a');
if (delivery) seedDelivery(f.workingDir);
const dynamic = process.argv.includes('--phase9b');
const teams = process.argv.includes('--phase15');
const books = teams || process.argv.includes('--phase12b');
const catalog = process.argv.includes('--phase12c');
const race = process.argv.includes('--phase12d');
const models = process.argv.includes('--phase12e');
const picker = process.argv.includes('--phase12f');
const pi = process.argv.includes('--phase13b');
const custom = process.argv.includes('--phase13a');
const chat = process.argv.includes('--phase14');
const slim =
  chat || pi || custom || picker || models || race || catalog || books || process.argv.includes('--phase12a');
const ninth = slim || dynamic || process.argv.includes('--phase9a');
const eighth = process.argv.includes('--phase8');
const seventh = process.argv.includes('--phase7');
const sixth = process.argv.includes('--phase6');
const fifth = process.argv.includes('--phase5');
const fourth = process.argv.includes('--phase4');
const real = process.argv.includes('--live-agy');
const full = process.argv.includes('--phase1');
const third = process.argv.includes('--phase3');
const second = process.argv.includes('--phase2');
if (books) {
  // Offline picker only. Refuse any inference command.
  writeFileSync(join(f.base, 'agy'), `#!/bin/sh
if [ "$1" = --version ]; then echo "agy 1.0.0"; exit 0; fi
if [ "$1" = models ]; then
  for level in low medium high; do echo "gemini-4-neon-$level\tGemini 4 Neon ($level)"; done
  echo 'gemini-4-flash\tGemini 4 Flash'
  exit 0
fi
exit 1
`, { mode: 0o700 });
  writeFileSync(join(f.base, 'pi'), `#!/bin/sh
if [ "$1" = --version ]; then exec /bin/echo "pi 1.0.0"; fi
if [ "$1" = --offline ] && [ "$2" = --list-models ]; then echo "provider model"; echo "loop mock"; exit 0; fi
exit 1
`, { mode: 0o700 });
}
if (race || chat || books) {
  // Keep version probes independent of unrelated user-installed agents.
  symlinkSync(process.execPath, join(f.base, 'node'));
  f.path = [f.base, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':');
}
if (race) {
  const npm = findExecutable('npm');
  assert(npm);
  symlinkSync(npm, join(f.base, 'npm'));
  // The bundled ACP peer only speaks the session protocol. Expose it in the chat picker too.
  const agy = join(f.base, 'agy');
  writeFileSync(
    agy,
    `#!/bin/sh
if [ "$1" = --version ]; then exec /bin/echo "agy 1.0.0"; fi
if [ "$1" = models ]; then echo fixture-medium; exit 0; fi
` + readFileSync(agy, 'utf8'),
  );
  // Real supervised server; no installs or external requests.
  const script =
    "const html=require('fs').readFileSync('index.html','utf8');require('http').createServer((q,r)=>r.end(html.replace('<title>','<title>service-'))).listen(+process.env.PORT,'127.0.0.1')";
  writeFileSync(
    join(f.workingDir, 'package.json'),
    JSON.stringify({ private: true, scripts: { dev: 'node -e "' + script + '"' } }),
  );
  seed(f.workingDir, 'package.json');
} else if (memory || ninth || second || third) seed(f.workingDir);
if (memory || delivery || ninth || full || second || third || fourth || fifth || sixth || seventh)
  writeFileSync(
    join(f.base, 'codex'),
    '#!/bin/sh\n' +
      (chat || race || books ? 'if [ "$1" = --version ]; then echo "codex 1.0.0"; exit 0; fi\n' : '') +
      'exec "' +
      process.execPath +
      '" "' +
      fileURLToPath(new URL(memory || second || ninth ? './peer.mjs' : './provider.mjs', import.meta.url)) +
      '" "$@"\n',
  );
if (picker) preparePicker(f.base);
const server = createServer((req, res) => {
  if (seventh && req.url === '/phase7') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><title>Isolated</title><style>
      body{background:#f5f7fb;color:#1c2b47;margin:0;font:16px/1.65 system-ui}
      article{max-width:660px;margin:auto;padding:8vh 7vw}small{color:#4468ba;font-weight:600}
      h1{font-size:clamp(28px,5vw,44px);margin:.3em 0}li{padding:14px 0;border-bottom:1px solid #dfe4ec}
      footer{position:fixed;inset:auto 0 0;padding:12px 7vw;background:#e8eef9;font-size:13px}
    </style><article><small>LOCAL PREVIEW / docs</small><h1>Workspace guide</h1>
    <p>Getting started</p><ol><li>Open the project directory.</li><li>Start the development server.</li>
    <li>Preview changes in the browser.</li></ol></article><footer>Local content · Guide.md</footer>`);
    return;
  }
  res.end('<!doctype html><title>Isolated</title><h1>Local content</h1>');
});
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
server.unref();
const address = server.address();
assert.ok(address && typeof address === 'object' && address.port !== 4317);
const binary = createRequire(import.meta.url)('electron');
const env = {
  ...process.env,
  PATH: catalog ? offlineCatalog(f.base) : real || models || custom || pi ? process.env.PATH : f.path,
  SPECPILOT_DESKTOP_DATA_DIR: f.root,
} as Record<string, string>;
delete env.ELECTRON_RUN_AS_NODE;
const started = performance.now();
const electron = await launchPipe(binary, env, f.base);
electron.process().stderr?.on('data', (data) => console.error(data.toString().slice(0, 400)));
const errors: string[] = [];
const pids: number[] = [];
try {
  const page = await electron.firstWindow({ timeout: 10000 });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.waitForLoadState('domcontentloaded');
  const config = await page.evaluate(() => window.desktop.getBridgeConfig());
  pids.push(config.pid);
  const startup = Math.round(performance.now() - started);
  console.log({ startupMs: startup, port: config.port, bridge: config.pid });
  assert.ok(startup <= 3000);
  assert.deepEqual(await page.evaluate(() => Object.keys(window.desktop).sort()), [
    'addHost',
    'checkAppUpdate',
    'getBridgeConfig',
    'hidePreview',
    'installAppUpdate',
    'listHosts',
    'openInEditor',
    'openInFinder',
    'openInTerminal',
    'openReleasePage',
    'openSkillInEditor',
    'pickSkillSource',
    'pickWorkspaceDirectory',
    'removeHost',
    'setPreviewTarget',
    'showNotification',
    'switchHost',
    'testHost',
    'verifyBrowser',
  ]);
  for (const size of [1440, 390] as const) {
    await page.evaluate(
      ({ port, size }) =>
        window.desktop.setPreviewTarget(
          'http://127.0.0.1:' + port + '/',
          { x: 10, y: 10, width: 330, height: 460 },
          size,
        ),
      { port: address.port, size },
    );
    const observed = await electron.evaluate(async ({ BrowserWindow }) => {
      const view = BrowserWindow.getAllWindows()[0].contentView.children[0] as Electron.WebContentsView;
      return view.webContents.executeJavaScript(
        '[innerWidth,innerHeight,document.title,typeof window.desktop,typeof require]',
      );
    });
    console.log({ observed });
    assert.deepEqual(observed, [size, size === 1440 ? 900 : 844, 'Isolated', 'undefined', 'undefined']);
  }
  await page.evaluate(() => window.desktop.hidePreview());
  if (real) {
    await page.evaluate(
      (path) => window.dispatchEvent(new CustomEvent('workspace-drop', { detail: path })),
      f.workingDir,
    );
    await page.getByLabel('Agent').click();
    await page.getByRole('tab', { name: 'AGY' }).click({ timeout: 12000 });
    await page.keyboard.press('Escape');
    for (let i = 1; i <= 2; i++) {
      await page.getByLabel('消息').fill('Do not use tools. Respond with just OK.');
      await page.getByLabel('发送').click();
      await page.waitForFunction(
        (i) =>
          document.querySelectorAll('.turn').length === i &&
          !!document.querySelector('.turn:last-child .meta small') &&
          document.querySelector('.turn:last-child .meta small')!.textContent !== '执行中',
        i,
        { timeout: 45000 },
      );
      const node = await page.evaluate(async () => (await (await fetch('/api/state')).json()).nodes.at(-1));
      console.log('AGY', i, { status: node.status, usage: node.usage, pid: node.pid, reused: node.reused });
      assert.equal(node.status, 'done');
      assert.equal(node.reply.trim(), 'OK');
      assert.ok(node.usage);
      if (i === 1) pids.push(node.pid);
      else assert.ok(node.pid === pids.at(-1) && node.reused === 1);
    }
  }
  if (second || dynamic || race || chat || books) {
    const info = await page.evaluate(async () =>
      (await (await fetch('/api/providers')).json())
        .filter((p: { dual: boolean }) => p.dual)
        .map(({ id, version, selectable, auth }: Record<string, unknown>) => ({
          id,
          version,
          selectable,
          auth,
        })),
    );
    console.log({ peerProbes: info });
  }
  if (delivery)
    try {
      await phase10a(electron, page, f);
    } catch (e) {
      await page.screenshot({ path: join(f.base, 'failed.png') });
      throw e;
    }
  if (memory) {
    try {
      await phase10b(electron, page, f);
      console.log({ rendererErrors: errors.length });
    } catch (error) {
      const path = join(f.base, 'failed.png');
      await page.screenshot({ path });
      console.log({ path, errors });
      throw error;
    }
  }
  if (slim) {
    const pid = electron.process().pid!;
    pids.push(pid);
    if (process.platform !== 'win32') pids.push(-pid);
    try {
      if (chat) await phase14(electron, page, f);
      else if (pi) await phase13b(electron, page, f);
      else if (custom) await phase13a(electron, page, f, pids);
      else if (picker) await phase12f(electron, page, f, pids, address.port);
      else if (models) await phase12e(electron, page, f);
      else if (race) await phase12d(electron, page, f);
      else if (catalog) await phase12c(electron, page, f, pids);
      else if (books) await phase12b(electron, page, f, teams);
      else await phase12a(electron, page, f, address.port);
      console.log({ rendererErrors: errors.length });
    } catch (e) {
      const path = join(f.base, 'failed.png');
      await page.screenshot({ path });
      console.log({ path, errors });
      throw e;
    }
  } else if (dynamic) await phase9b(electron, page, f);
  else if (ninth) await phase9a(electron, page, f);
  if (eighth) await phase8(electron, page, f);
  if (seventh) await phase7(electron, page, f, pids, address.port);
  if (sixth) await phase6(electron, page, f, pids);
  if (fifth) await phase5(electron, page, f, pids);
  if (fourth) await phase4(electron, page, f, pids);
  if (third) await phase3(electron, page, f, pids);
  if (second) await phase2(page, f, pids);
  if (full) await phase1(electron, page, f, pids);
  if ((ninth && !slim) || second) {
    console.log({ rendererErrors: errors.length });
    const pid = electron.process().pid!;
    pids.push(pid, -pid);
  }
  assert.deepEqual(errors, []);
} finally {
  server.close();
  await electron.close();
}
if (books || chat || pi || custom || picker || models || race || third || catalog)
  assert.equal(existsSync(join(f.root, 'desktop-runtime.json')), false);
for (const folder of custom
  ? ['terminals']
  : catalog
    ? ['terminals', 'installs']
    : race && existsSync(join(f.root, 'processes'))
      ? ['control', 'processes']
      : ['control'])
  for (const dir of readdirSync(join(f.root, folder), { withFileTypes: true }).filter(
    (d) => d.isDirectory() && d.name.length === 36,
  )) {
    const r = JSON.parse(readFileSync(join(f.root, folder, dir.name, 'record.json'), 'utf8'));
    if (r.pid) pids.push(r.pid);
    if (r.taskContextProcessGroup) pids.push(-r.taskContextProcessGroup);
  }
for (const pid of pids) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
console.log({ confirmedESRCH: pids, residual: 0, base: f.base });
