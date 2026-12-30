import { signalTree, drainWindowsTree } from '../../../src/server/process/process-tree.mjs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { extname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { Browser } from 'playwright';
import { z } from 'zod';
import { redactAgentCallText } from '@specpilot/core-runtime';
import { browserTarget } from './browser-target';
import { prototypeFiles } from './inline-preview';
import { safe } from './files';
import type { Runner } from './runner';

// Keep Playwright out of the native desktop bundle. Load the host installation on demand.
const moduleName = 'playwright';
const playwright = (): Promise<typeof import('playwright')> => import(moduleName);
export async function checkHeadless() {
  const errors: string[] = [];
  try {
    accessSync((await playwright()).chromium.executablePath(), constants.X_OK);
  } catch {
    errors.push('缺少 Playwright Chromium，请在主机运行 corepack pnpm exec playwright install chromium');
  }
  if (process.platform === 'linux') {
    try {
      if (!execFileSync('fc-list', [':lang=zh', 'family'], { timeout: 2000 }).length) throw Error();
    } catch {
      errors.push('缺少中文字体或 fontconfig，请安装 fontconfig 和 fonts-noto-cjk');
    }
  }
  return { ok: !errors.length, errors };
}

const uuid = z.string().uuid();
const viewSchema = z.object({
  width: z.number(),
  height: z.number(),
  scrollWidth: z.number(),
  overflow: z.boolean(),
  nonempty: z.boolean(),
  errors: z.number(),
  warnings: z.number(),
  failed: z.array(z.string()),
  console: z.array(z.string()),
  passed: z.boolean(),
});
const proofSchema = z.object({
  id: uuid,
  nodeId: uuid,
  checkpoint: z.string().regex(/^[0-9a-f]{40,64}$/),
  at: z.number(),
  passed: z.boolean(),
  views: z.array(viewSchema).length(2),
});
export type HostProof = z.infer<typeof proofSchema>;

function directory(root: string, node: string, create = false) {
  let path = root;
  for (const part of ['visual', uuid.parse(node)]) {
    path = join(path, part);
    if (create) mkdirSync(path, { recursive: true, mode: 0o700 });
    if (realpathSync(path) !== path) throw Error('验收目录无效');
  }
  return path;
}
function evidence(dir: string, id: string, file: string) {
  const folder = join(dir, uuid.parse(id));
  if (realpathSync(folder) !== folder) throw Error('验收目录无效');
  const fd = openSync(join(folder, file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.size > (file.endsWith('.png') ? 12 * 1024 * 1024 : 128 * 1024)
    )
      throw Error('验收文件无效');
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}
export function screenshot(root: string, node: string, id: string, width: string) {
  const file = z.enum(['1440', '390']).parse(width) + '.png';
  const bytes = evidence(directory(root, node), id, file);
  if (!bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) throw Error('截图格式无效');
  return bytes;
}
export function latestProof(root: string, node: string) {
  let dir: string;
  try {
    dir = directory(root, node);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  let latest: HostProof | null = null;
  for (const id of readdirSync(dir)) {
    if (!uuid.safeParse(id).success) continue;
    const proof = proofSchema.parse(JSON.parse(evidence(dir, id, 'evidence.json').toString()));
    if (proof.id === id && proof.nodeId === node && (!latest || latest.at < proof.at)) latest = proof;
  }
  return latest;
}

async function drained(pid: number) {
  if (process.platform === 'win32') return drainWindowsTree(pid);
  for (let i = 0; i < 100; i++) {
    try {
      signalTree(pid, i === 40 ? 'SIGKILL' : 0);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ESRCH') return;
      throw e;
    }
    await wait(25);
  }
  throw Error('Chromium 进程组未退出');
}

const types: Record<string, string> = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

async function capture(
  browser: Browser,
  runner: Runner,
  target: ReturnType<typeof browserTarget>,
  width: number,
  signal: AbortSignal,
) {
  const height = width === 1440 ? 900 : 844;
  const files = 'path' in target ? prototypeFiles(runner, target.workspaceId, target.nodeId) : null;
  const origin = 'port' in target ? 'http://127.0.0.1:' + target.port : 'https://prototype.invalid';
  const entry = origin + '/' + (files ? files.path.split('/').map(encodeURIComponent).join('/') : '');
  const context = await browser.newContext({
    viewport: { width, height },
    serviceWorkers: 'block',
    acceptDownloads: false,
  });
  const failed: string[] = [],
    lines: string[] = [];
  let errors = 0,
    warnings = 0,
    requests = 0,
    bytes = 0;
  const fail = (message: string) => {
    if (failed.length < 30) failed.push(message);
  };
  try {
    await context.routeWebSocket('**/*', (socket) => {
      fail('websocket: blocked');
      void socket.close();
    });
    await context.route('**/*', async (route) => {
      const req = route.request();
      try {
        const url = new URL(req.url());
        const path = decodeURIComponent(url.pathname);
        if (
          !/^https?:$/.test(url.protocol) ||
          signal.aborted ||
          ++requests > 256 ||
          req.method() !== 'GET' ||
          url.origin !== origin ||
          url.username ||
          url.password ||
          /[\\%\x00-\x1f]/.test(path) ||
          /(?:^|\/)(?:api(?:\/|$)|\.\.?(?:\/|$))/i.test(path) ||
          (req.isNavigationRequest() && (req.url() !== entry || req.frame().parentFrame()))
        )
          throw Error();
        // Never continue a browser request. Serve checked bytes, without cookies, redirects or ambient headers.
        let body: Buffer, contentType: string;
        if (files) {
          const name = path.slice(1);
          contentType = name === files.path ? 'text/html; charset=utf-8' : types[extname(name).toLowerCase()];
          if (!contentType) throw Error();
          body = files.read(name);
        } else {
          if (!('worktreeId' in target) || !runner.trees.supervised(target.worktreeId)) throw Error();
          const response = await fetch(url, { redirect: 'error', signal });
          if (!response.ok || !response.body) {
            await response.body?.cancel();
            throw Error();
          }
          contentType = response.headers.get('content-type') ?? 'application/octet-stream';
          const parts: Uint8Array[] = [];
          let size = 0;
          const reader = response.body.getReader();
          while (true) {
            const { done, value: chunk } = await reader.read();
            if (done) break;
            if ((size += chunk.length) > 4 * 1024 * 1024) {
              await reader.cancel();
              throw Error();
            }
            parts.push(chunk);
          }
          body = Buffer.concat(parts);
        }
        if ((bytes += body.length) > 16 * 1024 * 1024 || !safe(body, runner.redactions)) throw Error();
        await route.fulfill({
          contentType,
          body,
          headers: {
            'Content-Security-Policy':
              "object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'",
            'X-DNS-Prefetch-Control': 'off',
          },
        });
      } catch {
        fail(req.resourceType() + ': blocked');
        await route.abort().catch(() => {});
      }
    });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Page.enable');
    const log = (kind: string, text: string) => {
      if (kind === 'error') errors++;
      else warnings++;
      if (lines.length >= 24) return;
      const clean = redactAgentCallText(text.length > 3500 ? '[omitted]' : text, runner.redactions);
      lines.push(
        kind +
          ': ' +
          (/\/|[a-z]:\\/i.test(clean) || !safe(Buffer.from(clean), runner.redactions)
            ? '[redacted]'
            : clean.slice(0, 220)),
      );
    };
    page.on('console', (msg) => {
      if (['error', 'warning'].includes(msg.type())) log(msg.type(), msg.text());
    });
    page.on('pageerror', (err) => log('error', err.message));
    page.on('requestfailed', (req) => fail(req.resourceType() + ': failed'));
    await page.goto(entry);
    await wait(400);
    const { frameTree } = await cdp.send('Page.getFrameTree');
    const { executionContextId } = await cdp.send('Page.createIsolatedWorld', {
      frameId: frameTree.frame.id,
    });
    const { result } = await cdp.send('Runtime.evaluate', {
      contextId: executionContextId,
      returnByValue: true,
      expression:
        "({width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth,nonempty:!!(document.body?.innerText.trim()||document.querySelector('img,svg,canvas,video'))})",
    });
    const png = await page.screenshot({ type: 'png' });
    const m = result.value;
    const overflow = m.scrollWidth > m.width;
    const passed =
      m.width === width &&
      m.height === height &&
      !overflow &&
      m.nonempty &&
      !errors &&
      !warnings &&
      !failed.length;
    return {
      png,
      view: viewSchema.parse({ ...m, overflow, errors, warnings, failed, console: lines, passed }),
    };
  } finally {
    await context.close();
  }
}

export function headlessVerifier(runner: Runner, root: string) {
  let flight: Promise<HostProof> | undefined;
  let closed = false;
  async function run(body: unknown, port: number) {
    const target = browserTarget(runner, body);
    if (('port' in target && target.port === port) || !/^[a-f0-9]{40,64}$/.test(target.checkpoint))
      throw Error('验收目标无效');
    const check = await checkHeadless();
    if (!check.ok) throw Error(check.errors.join('；'));
    const dir = directory(root, target.nodeId, true);
    const proof: HostProof = {
      id: randomUUID(),
      nodeId: target.nodeId,
      checkpoint: target.checkpoint,
      at: Date.now(),
      views: [],
      passed: true,
    };
    const tmp = join(dir, '.' + proof.id);
    mkdirSync(tmp, { mode: 0o700 });
    try {
      const { chromium } = await playwright();
      const browser = await chromium.launch({
        headless: true,
        executablePath: chromium.executablePath(),
        timeout: 15000,
        chromiumSandbox: process.platform === 'linux',
        handleSIGINT: false,
        handleSIGTERM: false,
        args: [
          '--host-resolver-rules=MAP * ~NOTFOUND',
          '--proxy-server=http://127.0.0.1:1',
          '--proxy-bypass-list=<-loopback>',
          '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        ],
      });
      let pid: number | undefined;
      try {
        const session = await browser.newBrowserCDPSession();
        pid = (await session.send('SystemInfo.getProcessInfo')).processInfo.find(
          (p) => p.type === 'browser',
        )?.id;
        if (!pid) throw Error('Chromium 未启动');
        signalTree(pid, 0);
        for (const width of [1440, 390]) {
          if (closed) throw Error();
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 15000);
          try {
            const { view, png } = await Promise.race([
              capture(browser, runner, target, width, controller.signal),
              new Promise<never>((_, reject) =>
                controller.signal.addEventListener('abort', () => reject(Error())),
              ),
            ]);
            if (JSON.stringify(browserTarget(runner, body)) !== JSON.stringify(target)) throw Error();
            writeFileSync(join(tmp, width + '.png'), png, { mode: 0o600, flag: 'wx' });
            proof.views.push(view);
            proof.passed &&= view.passed;
          } finally {
            clearTimeout(timer);
            controller.abort();
          }
        }
      } finally {
        try {
          await browser.close();
        } finally {
          if (pid) await drained(pid);
        }
      }
      writeFileSync(join(tmp, 'evidence.json'), JSON.stringify(proof), { mode: 0o600, flag: 'wx' });
      renameSync(tmp, join(dir, proof.id));
      return proof;
    } catch (error) {
      rmSync(tmp, { recursive: true, force: true });
      const raw = error instanceof Error ? error.message : String(error);
      if (process.platform === 'linux' && /no usable sandbox|user namespace|apparmor|sigabrt/i.test(raw)) {
        throw Error(
          'Linux Chromium 沙箱被系统限制（常见于 Ubuntu 24.04 AppArmor userns 限制），请为 Chromium 配置 AppArmor profile；SpecPilot 不会关闭浏览器沙箱',
        );
      }
      throw Error('浏览器验收失败，请检查目标、Chromium 运行环境与进程退出状态');
    }
  }
  return {
    start(body: unknown, port: number) {
      if (flight || closed) return;
      flight = run(body, port).finally(() => {
        flight = undefined;
      });
      return flight;
    },
    async close() {
      closed = true;
      await flight?.catch(() => {});
    },
  };
}
