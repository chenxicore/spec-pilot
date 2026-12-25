// @vitest-environment node
import type { AddressInfo } from "node:net";
import { createServer as createHttpServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { chromium, type Browser } from "playwright";
import { ConversationRuns } from "./conversation-runs";
import { createServer } from "./index";
import { ProjectService } from "../services/projectService";
import { StateStore } from "./stateStore";

const PREFIX = "/api/projects/canary/deliverables/prototype/artifact/files/";
let browser: Browser;
let bridge: Server;
let foreignServer: Server;
let base: string;
let foreignBase: string;
let settingsReads = 0;
let settingsWrites = 0;
let foreignHits = 0;
const previewRequests: Array<{ url: string; origin?: string; host?: string }> = [];

async function listening(server: Server) {
  await new Promise<void>(resolve => server.once("listening", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
async function close(server: Server) {
  server?.closeAllConnections();
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
}

beforeAll(async () => {
  const service = new ProjectService(new StateStore(null));
  vi.spyOn(service, "settings").mockImplementation(() => { settingsReads++; return { modelName: "canary" } as ReturnType<ProjectService["settings"]>; });
  vi.spyOn(service, "updateSettings").mockImplementation(() => { settingsWrites++; return { modelName: "canary" } as ReturnType<ProjectService["updateSettings"]>; });
  vi.spyOn(service, "downloadPrototypeArtifactFile").mockImplementation((_projectId, path) => {
    const html = `<!doctype html><html><head><link rel="stylesheet" href="./style.css"><script type="module" src="./app.js"></script></head><body><p id="status">Loading</p><a id="next" href="./other.html">Next page</a></body></html>`;
    const files: Record<string, [string, string]> = {
      "index.html": ["text/html", html], "other.html": ["text/html", html],
      "style.css": ["text/css", '@import "./nested/child.css"; body { --main-css: ready; }'],
      "nested/child.css": ["text/css", "body { --child-css: ready; }"],
      "nested/child.js": ["text/javascript", 'export const marker = "module-ready";'],
      "data.json": ["application/json", '{"marker":"data-ready"}'],
      "app.js": ["text/javascript", `import { marker } from './nested/child.js';
        const data = await (await fetch('./data.json')).json();
        let parentIsolated = false; try { void parent.document.body; } catch { parentIsolated = true; }
        let absoluteReadBlocked = false; try { await fetch('${base}/api/settings'); } catch { absoluteReadBlocked = true; }
        const sameHostRead = await fetch('/api/settings').then(r => r.status).catch(() => 'blocked');
        const crossBundle = await fetch('${PREFIX.replace('/canary/', '/other/')}index.html').then(r => r.status).catch(() => 'blocked');
        const egress = await fetch('${foreignBase}/preview-audit-mark').then(() => 'connected').catch(() => 'blocked');
        const write = await fetch('./data.json', { method: 'POST', body: 'canary' }).then(r => r.status).catch(() => 'blocked');
        const absoluteWrite = await fetch('${base}/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(r => r.status).catch(() => 'blocked');
        const uiStorage = localStorage.getItem('ui-only');
        const previous = localStorage.getItem('preview-only'); localStorage.setItem('preview-only', 'kept');
        document.body.dataset.result = JSON.stringify({ marker, data: data.marker, parentIsolated, absoluteReadBlocked, sameHostRead, crossBundle, write, absoluteWrite, uiStorage, previous, egress });
        document.querySelector('#status').textContent = 'Ready';`]
    };
    const file = files[path];
    return file && { name: path, mimeType: file[0], content: Buffer.from(file[1]) };
  });
  vi.spyOn(service, "downloadWorkspaceMaterial").mockReturnValue({ name: "single.html", mimeType: "text/html", content: Buffer.from(`<!doctype html><body><script>
    (async () => { let isolated=false; try { void parent.document.body; } catch { isolated=true; }
    const read=await fetch('/api/settings').then(()=>'read').catch(()=>'blocked');
    document.body.dataset.result=JSON.stringify({isolated,read}); })();
  </script></body>`) });
  vi.spyOn(service, "workspacePreview").mockReturnValue({ available: true, entryPath: "dist/index.html", reason: "Canary build" });
  vi.spyOn(service, "workspacePreviewFile").mockImplementation((_id, path) => {
    const files: Record<string, [string, string]> = {
      "dist/index.html": ["text/html", `<!doctype html><html><head><link rel="stylesheet" href="/assets/style.css"><script type="module" src="/assets/app.js"></script></head><body>Workspace canary</body></html>`],
      "dist/assets/style.css": ["text/css", "body { --workspace-style: ready; }"],
      "dist/assets/app.js": ["text/javascript", `document.body.dataset.ready='yes';`]
    };
    const file=files[path]; return file && { name: path, mimeType: file[0], content: Buffer.from(file[1]) };
  });
  vi.spyOn(ConversationRuns.prototype, "workspaceFile").mockImplementation((_projectId, _runId, path) => path !== "index.html" ? undefined : {
    bytes: Buffer.from('<form><button>保存</button></form><output></output><script>document.querySelector("output").textContent=localStorage.getItem("value");document.querySelector("form").onsubmit=e=>{e.preventDefault();localStorage.setItem("value","已保存")}</script>'),
    mime: "text/html"
  });
  const app = createServer(service);
  app.get("/", (_request, response) => response.type("html").send(`<a id="open" target="_blank" rel="noreferrer" href="${PREFIX}index.html">Open preview</a><div id="mount"></div>`));
  bridge = app.listen(0, "127.0.0.1");
  bridge.on("request", request => { if (request.url?.includes("/files/")) previewRequests.push({ url: request.url, origin: request.headers.origin, host: request.headers.host }); });
  base = await listening(bridge);
  foreignServer = createHttpServer((request, response) => { if (request.url === "/preview-audit-mark") foreignHits++; response.setHeader("Content-Type", "text/html"); response.end("<h1>Unrelated web page</h1>"); }).listen(0, "127.0.0.1");
  foreignBase = await listening(foreignServer);
  browser = await chromium.launch({ headless: true });
}, 30_000);

afterAll(async () => { await browser?.close(); await close(bridge); await close(foreignServer); vi.restoreAllMocks(); });

describe("real Chromium preview isolation", () => {
  it("keeps form edits on the signed frozen run across reloads and isolates another run", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const path = "/api/projects/p/conversation/runs/a/files/index.html";
    try {
      const headers = (await fetch(base + path)).headers;
      expect(headers.get("content-security-policy")).not.toContain("allow-same-origin");
      await page.goto(base);
      await page.evaluate(path => {
        const frame = document.createElement("iframe");
        frame.sandbox.add("allow-scripts", "allow-forms", "allow-same-origin");
        frame.src = path;
        document.body.append(frame);
      }, path);
      const frame = page.frames().find(f => f !== page.mainFrame())!;
      await frame.getByRole("button").click();
      const frozenUrl = frame.url();
      expect(new URL(frozenUrl).hostname).toMatch(/^[a-f0-9]{40}\.preview\.localhost$/);
      const frozen = await frame.goto(frozenUrl);
      expect(frozen!.headers()["content-security-policy"]).toContain("connect-src 'none'");
      expect(await frame.locator("output").innerText()).toBe("已保存");
      expect(await page.evaluate(() => localStorage.getItem("value"))).toBeNull();
      await page.evaluate(path => { document.querySelector("iframe")!.src = path; }, path.replace("/runs/a/", "/runs/b/"));
      await frame.waitForURL("**/runs/b/files/index.html");
      expect(new URL(frame.url()).origin).not.toBe(new URL(frozenUrl).origin);
      expect(await frame.locator("output").innerText()).toBe("");
    } finally { await context.close(); }
  });
  it.each([false, true])("loads modules, data, CSS and relative navigation in same-origin-enabled=%s iframe without control-plane access", async allowSameOrigin => {
    const before = { reads: settingsReads, writes: settingsWrites };
    const context = await browser.newContext(); const page = await context.newPage();
    try {
      await page.goto(base);
      await page.evaluate(({ prefix, allow }) => {
        localStorage.setItem('ui-only', 'private-ui-canary');
        const frame = document.createElement('iframe');
        frame.sandbox.add('allow-scripts', 'allow-forms', 'allow-popups');
        if (allow) frame.sandbox.add('allow-same-origin');
        frame.src = `${prefix}index.html`;
        document.querySelector('#mount')!.append(frame);
      }, { prefix: PREFIX, allow: allowSameOrigin });
      const frame = page.frames().find(frame => frame !== page.mainFrame())!;
      await frame.waitForFunction(() => Boolean(document.body?.dataset.result));
      expect(new URL(frame.url()).hostname).toMatch(/^[a-f0-9]{40}\.preview\.localhost$/);
      const result = await frame.evaluate(() => JSON.parse(document.body.dataset.result!));
      expect(result).toMatchObject({ marker: "module-ready", data: "data-ready", parentIsolated: true, absoluteReadBlocked: true, sameHostRead: allowSameOrigin ? 403 : "blocked", crossBundle: allowSameOrigin ? 403 : "blocked", write: allowSameOrigin ? 403 : "blocked", absoluteWrite: "blocked", uiStorage: null, egress: "blocked" });
      expect(foreignHits).toBe(0);
      expect(await frame.evaluate(() => getComputedStyle(document.body).getPropertyValue('--child-css').trim())).toBe("ready");
      await frame.locator('#next').click();
      await frame.waitForURL('**/other.html');
      await frame.waitForFunction(() => Boolean(document.body?.dataset.result));
      if (allowSameOrigin) expect(await frame.evaluate(() => JSON.parse(document.body.dataset.result!).previous)).toBe("kept");
      expect(settingsReads).toBe(before.reads); expect(settingsWrites).toBe(before.writes);
      expect(previewRequests.some(request => request.origin === "null" && request.url.endsWith("app.js"))).toBe(true);
    } finally { await context.close(); }
  }, 30_000);

  it("isolates direct new-window HTML and retains bundle-local storage without exposing the UI", async () => {
    const context = await browser.newContext(); const page = await context.newPage();
    const before = { reads: settingsReads, writes: settingsWrites };
    try {
      await page.goto(base);
      await page.evaluate(() => localStorage.setItem('ui-only', 'private-ui-canary'));
      const [popup] = await Promise.all([page.waitForEvent('popup'), page.locator('#open').click()]);
      await popup.waitForFunction(() => Boolean(document.body?.dataset.result));
      expect(new URL(popup.url()).hostname).toContain('.preview.localhost');
      const result = await popup.evaluate(() => JSON.parse(document.body.dataset.result!));
      expect(result.uiStorage).toBeNull(); expect(result.sameHostRead).toBe(403); expect(result.absoluteReadBlocked).toBe(true);
      await popup.locator('#next').click(); await popup.waitForURL('**/other.html');
      await popup.waitForFunction(() => Boolean(document.body?.dataset.result));
      expect(await popup.evaluate(() => JSON.parse(document.body.dataset.result!).previous)).toBe('kept');
      expect(settingsReads).toBe(before.reads); expect(settingsWrites).toBe(before.writes);
    } finally { await context.close(); }
  }, 30_000);

  it("applies opaque server sandbox to standalone API HTML even when its iframe requests same-origin", async () => {
    const context = await browser.newContext(); const page = await context.newPage();
    const before = settingsReads;
    try {
      await page.goto(base);
      await page.evaluate(() => { const frame=document.createElement('iframe'); frame.sandbox.add('allow-scripts','allow-same-origin'); frame.src='/api/materials/single/download?inline=1'; document.body.append(frame); });
      const frame=page.frames().find(frame=>frame!==page.mainFrame())!;
      await frame.waitForFunction(()=>Boolean(document.body?.dataset.result));
      expect(await frame.evaluate(()=>JSON.parse(document.body.dataset.result!))).toEqual({ isolated: true, read: 'blocked' });
      expect(settingsReads).toBe(before);
      const response=await fetch(`${base}/api/materials/single/download?inline=1`);
      expect(response.headers.get('content-security-policy')).not.toContain('allow-same-origin');
      expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    } finally { await context.close(); }
  }, 30_000);

  it("preserves root-relative workspace build modules/styles and the stricter existing workspace CSP", async () => {
    const context = await browser.newContext(); const page=await context.newPage();
    try {
      await page.goto(base);
      await page.evaluate(() => { const frame=document.createElement('iframe'); frame.sandbox.add('allow-scripts'); frame.src='/api/projects/canary/workspace-preview/files/dist/index.html'; document.body.append(frame); });
      const frame=page.frames().find(frame=>frame!==page.mainFrame())!;
      await frame.waitForFunction(()=>document.body?.dataset.ready==='yes');
      expect(new URL(frame.url()).hostname).toContain('.preview.localhost');
      expect(await frame.evaluate(()=>getComputedStyle(document.body).getPropertyValue('--workspace-style').trim())).toBe('ready');
      const response=await fetch(`${base}/api/projects/canary/workspace-preview/files/dist/index.html`);
      expect(response.headers.get('content-security-policy')).toContain("connect-src 'none'");
      expect(response.headers.get('content-security-policy')).toContain("form-action 'none'");
      expect(response.headers.get('content-security-policy')).not.toContain('allow-same-origin');
    } finally { await context.close(); }
  }, 30_000);

  it("blocks actual foreign-page reads, JSON preflights and simple no-cors writes before service calls", async () => {
    const context = await browser.newContext(); const page = await context.newPage();
    const before = { reads: settingsReads, writes: settingsWrites };
    try {
      await page.goto(foreignBase);
      const attempts = await page.evaluate(async api => {
        const read = await fetch(`${api}/api/settings`).then(() => 'read').catch(() => 'blocked');
        const put = await fetch(`${api}/api/settings`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(() => 'written').catch(() => 'blocked');
        await fetch(`${api}/api/settings`, { method: 'POST', mode: 'no-cors', body: new URLSearchParams({ canary: '1' }) }).catch(() => undefined);
        return { read, put };
      }, base);
      expect(attempts).toEqual({ read: 'blocked', put: 'blocked' });
      expect(settingsReads).toBe(before.reads); expect(settingsWrites).toBe(before.writes);
    } finally { await context.close(); }
  }, 30_000);
});
