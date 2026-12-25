import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type Browser, type BrowserContext } from "playwright";
import type { PrototypeArtifact } from "../domain/project/types";

export type PrototypeBrowserSession = {
  browser: Browser;
  origin: string;
  signal: AbortSignal;
  remaining(): number;
};

/** One frozen artifact HTTP origin and browser, never a workspace or Bridge API. */
export async function withPrototypeBrowser<T>(artifact: Pick<PrototypeArtifact, "files">, options: { signal?: AbortSignal; timeoutMs?: number; documentCsp?: string }, run: (session: PrototypeBrowserSession) => Promise<T>): Promise<T> {
  options.signal?.throwIfAborted();
  const controller = new AbortController();
  const deadline = Date.now() + (options.timeoutMs ?? 90_000);
  const files = new Map(artifact.files.map(file => ["/" + file.path, { ...file }]));
  const server = createServer((request, response) => {
    let path: string;
    try { path = decodeURIComponent(new URL(request.url || "/", "http://localhost").pathname); }
    catch { response.writeHead(400).end(); return; }
    const file = files.get(path);
    if (!file || request.method !== "GET") { response.writeHead(404).end(); return; }
    const mime = file.mimeType || (path.endsWith(".html") ? "text/html" : /\.m?js$/.test(path) ? "application/javascript" : path.endsWith(".css") ? "text/css" : "application/octet-stream");
    response.writeHead(200, { "Content-Type": `${mime}${/^(text\/)|javascript/.test(mime) ? "; charset=utf-8" : ""}`, "Cache-Control": "no-store", ...(options.documentCsp ? { "Content-Security-Policy": options.documentCsp } : {}) });
    response.end(Buffer.from(file.content, file.encoding || "utf8"));
  });
  let browser: Browser | undefined;
  const abort = () => controller.abort(options.signal?.reason);
  const closeBrowser = () => { void browser?.close().catch(() => {}); };
  controller.signal.addEventListener("abort", closeBrowser, { once: true });
  options.signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error("原型浏览器采集预算已用尽")), Math.max(0, deadline - Date.now()));
  const remaining = () => {
    controller.signal.throwIfAborted();
    if (Date.now() >= deadline) {
      controller.abort(new Error("原型浏览器采集预算已用尽"));
      controller.signal.throwIfAborted();
    }
    return deadline - Date.now();
  };
  try {
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    remaining();
    browser = await chromium.launch({ headless: true, timeout: Math.min(15_000, remaining()) });
    remaining();
    return await run({ browser, origin: "http://127.0.0.1:" + (server.address() as AddressInfo).port, signal: controller.signal, remaining });
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
    controller.signal.removeEventListener("abort", closeBrowser);
    await browser?.close().catch(() => {});
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

/** Every capture has fresh DOM/storage; reject unprovided/external dependencies. */
export async function isolatedPrototypeContext(session: PrototypeBrowserSession, viewport: { width: number; height: number }, issues: string[]): Promise<BrowserContext> {
  session.remaining();
  const context = await session.browser.newContext({ viewport, serviceWorkers: "block" });
  try {
    await context.route("**/*", async route => {
      if (new URL(route.request().url()).origin === session.origin) return route.continue();
      issues.push("原型依赖外部网络：" + route.request().url().split("?")[0]);
      await route.abort();
    });
    context.on("page", page => {
      page.on("pageerror", error => issues.push("JavaScript: " + error.message));
      page.on("response", response => {
        if (response.status() >= 400 && new URL(response.url()).origin === session.origin) issues.push("原型依赖未提供的资源或 API：" + response.request().method() + " " + new URL(response.url()).pathname);
      });
    });
    return context;
  } catch (error) { await context.close().catch(() => {}); throw error; }
}
