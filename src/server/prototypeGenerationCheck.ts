import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import type { PrototypeArtifact, PrototypeInteraction, PrototypeInteractionResult, PrototypeStateEvidence, PrototypeStateScreenshot } from "../domain/project/types";
import { withPrototypeBrowser, isolatedPrototypeContext, type PrototypeBrowserSession } from "./prototype-browser-session";
import { readPrototypeExpected } from "./prototypeText";
import { injectPrototypeRuntime } from "./prototypeRuntime";
import { isPublicWebsitePrototype, navigationTargetForInteraction } from "../services/prototypeQuality";

type Artifact = Pick<PrototypeArtifact, "entryPath" | "files" | "interactions" | "brief">;
type ViewportCheck = { viewport?: string; width: number; height: number; overflow: boolean; brokenImages: number; aboveFold?: { passed: boolean; titleVisible: boolean; actionVisible: boolean; target?: string; reason?: string } };
type Suite = { partial?: boolean; results: PrototypeInteractionResult[]; checks: { viewports: ViewportCheck[] } };

type StateScreenshotOptions = { signal?: AbortSignal; outputDirectory?: string; maxStates?: number; timeoutMs?: number; session?: PrototypeBrowserSession };

/** Apply the injected runner's attribute, visibility, text and value checks. */
async function assertPrototypeExpected(page: Page, expected: PrototypeInteraction["expected"]) {
  const locator = page.locator(expected.selector).first();
  const deadline = Date.now() + 5_000;
  let lastError: Error = new Error(`未找到元素：${expected.selector}`);
  while (Date.now() < deadline) {
    try {
      const actual = await locator.evaluate(readPrototypeExpected, expected, { timeout: 500 });
      if (expected.attribute && actual.attribute !== expected.attribute.value) throw new Error(`结果属性不等于：${expected.attribute.name}=${expected.attribute.value}`);
      if (expected.hidden === true) {
        if (actual.visible) throw new Error(`结果仍然显示：${expected.selector}`);
      }
      if (expected.hidden !== true && !actual.visible) throw new Error(`结果尚未显示：${expected.selector}`);
      if (expected.text !== undefined && !actual.textMatches) throw new Error(`结果文字不包含：${expected.text}`);
      if (expected.value !== undefined && actual.value !== expected.value) throw new Error(`结果值不等于：${expected.value}`);
      return;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error("状态断言失败");
      await page.waitForTimeout(50);
    }
  }
  throw lastError;
}

/**
 * Capture one screenshot per required Brief state and supported viewport by
 * replaying the same interaction contract used by the browser gate. This is
 * intentionally separate from the initial visual-review screenshots so the
 * reviewer UI can distinguish the entry surface from post-action evidence.
 */
export async function capturePrototypeStateScreenshots(artifact: Pick<PrototypeArtifact, "entryPath" | "files" | "interactions" | "brief">, options: StateScreenshotOptions = {}): Promise<{ screenshots: PrototypeStateScreenshot[]; evidence: PrototypeStateEvidence }> {
  options.signal?.throwIfAborted();
  const deadline = Date.now() + (options.timeoutMs ?? 60_000);
  const remaining = () => {
    const time = deadline - Date.now();
    if (time <= 0) throw new Error("状态截图采集预算已用尽，保留为缺失证据");
    return time;
  };
  const requiredStates = (artifact.brief?.states || []).filter((state) => state.required);
  const selectedStates = requiredStates.filter((state) => state.id !== "initial" || (artifact.interactions || []).some((item) => item.stateId === state.id)).slice(0, options.maxStates ?? 8);
  const targets = [
    { viewport: "desktop" as const, width: 1440, height: 900 },
    { viewport: "mobile" as const, width: 390, height: 844 }
  ];
  const missing: PrototypeStateEvidence["missing"] = [];
  let expectedCount = 0;
  const captures: Array<{ state: (typeof requiredStates)[number]; interaction: PrototypeInteraction; target: (typeof targets)[number] }> = [];
  for (const state of requiredStates) {
    const matching = (artifact.interactions || []).filter((item) => item.stateId === state.id);
    for (const target of targets) {
      const interaction = matching.find((item) => !item.viewports?.length || item.viewports.includes(target.viewport));
      if (!interaction && matching.length) continue; // Declared for the other viewport only.
      if (!interaction && state.id === "initial") continue; // Entry screenshots cover the untouched initial surface.
      expectedCount += 1;
      if (!interaction) missing.push({ stateId: state.id, label: state.label, viewport: target.viewport, reason: "必需状态没有可执行交互映射" });
      else if (!selectedStates.includes(state)) missing.push({ stateId: state.id, label: state.label, viewport: target.viewport, interactionId: interaction.id, reason: "超过本次状态截图采集上限" });
      else captures.push({ state, interaction, target });
    }
  }
  const evidence = (screenshots: PrototypeStateScreenshot[]): PrototypeStateEvidence => ({ expectedCount, capturedCount: screenshots.length, missing });
  if (Date.now() >= deadline) {
    for (const { state, interaction, target } of captures.splice(0)) missing.push({ stateId: state.id, label: state.label, viewport: target.viewport, interactionId: interaction.id, reason: "状态截图采集预算已用尽，保留为缺失证据" });
  }
  if (!captures.length) return { screenshots: [], evidence: evidence([]) };
  const capture = async (session: PrototypeBrowserSession) => {
    const { origin } = session;
    const outputDirectory = options.outputDirectory;
    if (outputDirectory) mkdirSync(outputDirectory, { recursive: true });
    const screenshotsByViewport = await Promise.all(targets.map(async target => {
      const screenshots: PrototypeStateScreenshot[] = [];
      for (const { state, interaction } of captures.filter((item) => item.target.viewport === target.viewport)) {
        options.signal?.throwIfAborted();
        if (Date.now() >= deadline) {
          missing.push({ stateId: state.id, label: state.label, viewport: target.viewport, interactionId: interaction.id, reason: "状态截图采集预算已用尽，保留为缺失证据" });
          continue;
        }
        const browserIssues: string[] = [];
        const context = await isolatedPrototypeContext(session, { width: target.width, height: target.height }, browserIssues);
        const page = await context.newPage();
        page.setDefaultTimeout(5_000);
        try {
          await page.goto(`${origin}/${artifact.entryPath}`, { waitUntil: "load", timeout: Math.min(15_000, remaining()) });
          for (const step of interaction.steps) {
            page.setDefaultTimeout(Math.min(5_000, remaining()));
            if (step.action === "assert") {
              if (!step.expected || step.value !== undefined) throw new Error("assert 必须提供 expected 且只读取状态");
              await assertPrototypeExpected(page, step.expected);
              continue;
            }
            if (step.action === "click" && step.value !== undefined) throw new Error("click 不接受 value");
            const locator = page.locator(step.selector).first();
            await locator.waitFor({ state: "visible", timeout: Math.min(5_000, remaining()) });
            await locator.scrollIntoViewIfNeeded();
            if (step.action === "click") await locator.click();
            else if (step.action === "input") await locator.fill(step.value || "");
            else if (step.action === "select") await locator.selectOption(step.value || "");
            else throw new Error("未知 action：" + step.action);
            if (step.expected) await assertPrototypeExpected(page, step.expected);
          }
          remaining();
          await assertPrototypeExpected(page, interaction.expected);
          const filename = `${target.viewport}-${state.id}-${interaction.id}.png`;
          const path = outputDirectory ? join(outputDirectory, filename) : undefined;
          const data = await page.screenshot({ fullPage: true, timeout: Math.min(10_000, remaining()) });
          if (browserIssues.length) throw new Error(browserIssues[0]);
          session.remaining();
          if (path) writeFileSync(path, data);
          screenshots.push({ viewport: target.viewport, width: target.width, height: target.height, mimeType: "image/png", dataUrl: `data:image/png;base64,${data.toString("base64")}`, interactionId: interaction.id, stateId: state.id, label: state.label });
        } catch (error) {
          options.signal?.throwIfAborted();
          session.signal.throwIfAborted();
          missing.push({ stateId: state.id, label: state.label, viewport: target.viewport, interactionId: interaction.id, reason: (error instanceof Error ? error.message.split("\n")[0] : "状态截图失败").slice(0, 240) });
        } finally { await context.close().catch(() => {}); }
      }
      return screenshots;
    }));
    const screenshots = screenshotsByViewport.flat();
    return { screenshots, evidence: evidence(screenshots) };
  };
  return options.session ? capture(options.session) : withPrototypeBrowser(artifact, { signal: options.signal, timeoutMs: options.timeoutMs ?? 60_000 }, capture);
}

async function runNavigationInteraction(context: BrowserContext, origin: string, entryPath: string, interaction: PrototypeInteraction, targetHref: string, viewport: "desktop" | "mobile" | "tablet"): Promise<PrototypeInteractionResult> {
  const page = await context.newPage();
  try {
    await page.goto(`${origin}/${entryPath}`, { waitUntil: "load", timeout: 15_000 });
    for (const step of interaction.steps) {
      if (step.action === "assert") {
        if (!step.expected || step.value !== undefined) throw new Error("assert 必须提供 expected 且只读取状态");
        await assertPrototypeExpected(page, step.expected);
        continue;
      }
      if (step.action === "click" && step.value !== undefined) throw new Error("click 不接受 value");
      const locator = page.locator(step.selector).first();
      if (step.action === "click") await locator.click({ timeout: 10_000 });
      else if (step.action === "input") await locator.fill(step.value || "", { timeout: 10_000 });
      else if (step.action === "select") await locator.selectOption(step.value || "", { timeout: 10_000 });
      else throw new Error("未知 action：" + step.action);
      if (step.expected) await assertPrototypeExpected(page, step.expected);
    }
    const targetUrl = new URL(targetHref, `${origin}/${entryPath}`);
    await page.waitForURL(url => url.href === targetUrl.href, { timeout: 10_000 });
    await assertPrototypeExpected(page, interaction.expected);
    return { interactionId: interaction.id, status: "passed", message: "真实页面导航和结果断言通过", viewport, phase: "complete", resetState: "fresh-page" };
  } catch (error) {
    return { interactionId: interaction.id, status: "failed", message: error instanceof Error ? error.message.split("\n")[0] : "导航检查失败", viewport, phase: "assertion", resetState: "fresh-page", classification: "page" };
  } finally { await page.close().catch(() => {}); }
}

// Serve only this artifact, never the Bridge API or the user's workspace.
export async function checkGeneratedPrototype(artifact: Artifact, options: { signal?: AbortSignal; evidenceDirectory?: string; timeoutMs?: number; diagnostic?: boolean } = {}) {
  options.signal?.throwIfAborted();
  if (!artifact.interactions?.length) throw new Error("原型运行检查缺少交互契约");
  const files = new Map(artifact.files.map(file => ["/" + file.path, file]));
  const issues = new Set<string>();
  const suites: Array<{ viewport: string; suite: Suite }> = [];
  const server = createServer((request, response) => {
    let path: string;
    try { path = decodeURIComponent(new URL(request.url || "/", "http://localhost").pathname); }
    catch { response.writeHead(400).end(); return; }
    const file = files.get(path);
    if (!file || request.method !== "GET") {
      issues.add("原型依赖未提供的资源或 API：" + request.method + " " + path);
      response.writeHead(404, { "Access-Control-Allow-Origin": "*" }).end();
      return;
    }
    const mimeType = file.mimeType || (path.endsWith(".html") ? "text/html" : path.endsWith(".css") ? "text/css" : path.endsWith(".js") ? "application/javascript" : path.endsWith(".json") ? "application/json" : path.endsWith(".svg") ? "image/svg+xml" : "text/plain");
    const contentType = mimeType.startsWith("text/") || /javascript|json|svg/.test(mimeType)
      ? mimeType + "; charset=utf-8" : mimeType;
    response.writeHead(200, { "Content-Type": contentType, "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" });
    response.end(mimeType === "text/html" ? injectPrototypeRuntime(file.content) : Buffer.from(file.content, file.encoding || "utf8"));
  });
  let browser: Browser | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let aborted = false;
  const stop = () => { aborted = true; void browser?.close().catch(() => {}); };
  options.signal?.addEventListener("abort", stop, { once: true });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    browser = await chromium.launch({ headless: true, timeout: 15_000 });
    options.signal?.throwIfAborted();
    if (aborted) throw new Error("原型运行检查已中止");
    timer = setTimeout(stop, options.timeoutMs ?? 120_000);
    const targets = [
      { viewport: "desktop", width: 1440, height: 900 },
      { viewport: "mobile", width: 390, height: 844 },
      ...(artifact.interactions.some(item => item.viewports?.includes("tablet")) ? [{ viewport: "tablet", width: 768, height: 1024 }] : [])
    ];
    // A diagnostic is repair feedback, not acceptance: inspect the narrow
    // viewport first and stop at a concrete failure before exhausting its budget.
    if (options.diagnostic) targets.sort((a, b) => Number(b.viewport === "mobile") - Number(a.viewport === "mobile"));
    for (const target of targets) {
      const context = await browser.newContext({ viewport: target });
      try {
        await context.route("**/*", async route => {
          if (new URL(route.request().url()).origin === origin) return route.continue();
          issues.add("原型依赖外部网络：" + route.request().url().split("?")[0]);
          await route.abort();
        });
        const page = await context.newPage();
        page.on("pageerror", error => issues.add(target.viewport + ": JavaScript: " + error.message));
        await page.goto(origin + "/" + artifact.entryPath, { waitUntil: "load", timeout: 15_000 });
        if (options.evidenceDirectory) {
          mkdirSync(options.evidenceDirectory, { recursive: true });
          await page.screenshot({ path: join(options.evidenceDirectory, target.viewport + ".png"), timeout: 10_000 });
        }
        const initial = await page.evaluate(() => ({
          overflow: [...document.querySelectorAll("*")].some((node) => {
            const style = getComputedStyle(node);
            if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
            for (let parent: Element | null = node; parent; parent = parent.parentElement) {
              const parentStyle = getComputedStyle(parent);
              const parentRect = parent.getBoundingClientRect();
              if (/^(absolute|fixed)$/.test(parentStyle.position) && (parentRect.right <= 0 || parentRect.left >= innerWidth)) return false;
              if (/(?:auto|scroll|hidden|clip)/.test(`${parentStyle.overflowX} ${parentStyle.overflow}`)) return false;
            }
            const rect = node.getBoundingClientRect();
            return rect.right > innerWidth + 1 || rect.left < -1;
          })
        }));
        if (initial.overflow) issues.add(target.viewport + ": 页面横向溢出");
        const aboveFold = isPublicWebsitePrototype(artifact.brief?.productType) ? await page.evaluate(() => {
          const visible = (element: Element | null) => {
            if (!element) return false;
            const rect = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            return rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight && style.display !== "none" && style.visibility !== "hidden";
          };
          const title = document.querySelector("[data-primary-title], h1");
          const action = document.querySelector("[data-primary-action], main button, main a[href], button[type=submit]");
          const titleVisible = visible(title);
          const actionVisible = visible(action);
          return { passed: titleVisible && actionVisible, titleVisible, actionVisible, target: action?.id || action?.getAttribute("href") || undefined, reason: !titleVisible ? "首屏缺少可见主标题" : !actionVisible ? "首屏缺少可见主行动" : undefined };
        }) : undefined;
        if (aboveFold && !aboveFold.passed) issues.add(`${target.viewport}: 首屏主标题或主行动不可见（${aboveFold.reason}）`);
        if (target.viewport === "desktop") {
          const otherHtmlFiles = artifact.files.filter(f => f.path.endsWith(".html") && f.path !== artifact.entryPath);
          if (otherHtmlFiles.length > 0) {
            const entryMetrics = await page.evaluate(() => {
              const side = document.querySelector(".side") || document.querySelector("aside");
              return {
                hasSide: Boolean(side),
                shellKey: side?.classList.contains("side") ? "side" : side?.classList.contains("sidebar") ? "sidebar" : side ? "aside" : null,
                sidebarBg: side ? window.getComputedStyle(side).backgroundColor : null,
                fontSize: window.getComputedStyle(document.body).fontSize
              };
            });
            for (const other of otherHtmlFiles) {
              try {
                const otherPage = await context.newPage();
                await otherPage.goto(origin + "/" + other.path, { waitUntil: "load", timeout: 10_000 });
                const otherMetrics = await otherPage.evaluate(() => {
                  const side = document.querySelector(".side") || document.querySelector("aside");
                  return {
                    hasSide: Boolean(side),
                    shellKey: side?.classList.contains("side") ? "side" : side?.classList.contains("sidebar") ? "sidebar" : side ? "aside" : null,
                    sidebarBg: side ? window.getComputedStyle(side).backgroundColor : null,
                    fontSize: window.getComputedStyle(document.body).fontSize
                  };
                });
                if (entryMetrics.hasSide && otherMetrics.hasSide && entryMetrics.shellKey === otherMetrics.shellKey && entryMetrics.sidebarBg && otherMetrics.sidebarBg && entryMetrics.sidebarBg !== otherMetrics.sidebarBg) {
                  issues.add(`跨页面样式漂移：${other.path} 侧边栏背景色 (${otherMetrics.sidebarBg}) 与首页 (${entryMetrics.sidebarBg}) 不一致`);
                }
                if (entryMetrics.fontSize && otherMetrics.fontSize && entryMetrics.fontSize !== otherMetrics.fontSize) {
                  issues.add(`跨页面样式漂移：${other.path} 基础字号 (${otherMetrics.fontSize}) 与首页 (${entryMetrics.fontSize}) 不一致`);
                }
                await otherPage.close().catch(() => {});
              } catch {
                issues.add(`子页面加载异常：${other.path}`);
              }
            }
          }
        }

        // A source string avoids tsx/esbuild helper references inside browser code.
        const navigations = artifact.interactions.flatMap((interaction) => {
          const target = navigationTargetForInteraction(interaction, artifact.files);
          return target ? [{ interaction, target }] : [];
        });
        const runtimeInteractions = artifact.interactions.filter((interaction) => !navigations.some((item) => item.interaction.id === interaction.id));
        const suite = await page.evaluate(`new Promise((resolve, reject) => {
          const interactions = ${JSON.stringify(runtimeInteractions)};
          const diagnostic = ${Boolean(options.diagnostic)};
          const partial = [];
          const timeout = setTimeout(() => { window.removeEventListener("message", receive); reject(new Error("原型场景检查超时")); }, 125_000);
          const receive = (event) => {
            if (event.source !== window || event.data?.source !== "specpilot-runtime") return;
            if (diagnostic && event.data.type === "interaction-result") {
              partial.push(event.data.result);
              if (event.data.result.status !== "failed") return;
              clearTimeout(timeout);
              window.removeEventListener("message", receive);
              resolve({ partial: true, results: partial, evidence: partial, checks: { viewports: [] } });
              return;
            }
            if (event.data.type !== "suite-complete") return;
            clearTimeout(timeout);
            window.removeEventListener("message", receive);
            resolve(event.data);
          };
          window.addEventListener("message", receive);
          window.postMessage({ source: "specpilot-host", type: "run-suite", interactions }, "*");
        })`) as Suite;
        if (aboveFold) suite.checks.viewports = suite.checks.viewports.map(check => ({ ...check, aboveFold }));
        for (const navigation of (suite.partial ? [] : navigations)) {
          if (navigation.interaction.viewports?.length && !navigation.interaction.viewports.includes(target.viewport as "desktop" | "mobile" | "tablet")) {
            suite.results.push({ interactionId: navigation.interaction.id, status: "skipped", message: "当前视口不适用", viewport: target.viewport as "desktop" | "mobile" | "tablet", phase: "applicability", resetState: "not-run" });
          } else suite.results.push(await runNavigationInteraction(context, origin, artifact.entryPath, navigation.interaction, navigation.target.href, target.viewport as "desktop" | "mobile" | "tablet"));
        }
        suites.push({ viewport: target.viewport, suite });
        for (const result of suite.results) if (result.status === "failed") {
          issues.add(target.viewport + " " + result.interactionId + " [" + result.phase + "]: " + result.message);
          if (result.diagnostic) issues.add(`${target.viewport} ${result.interactionId} 执行现场（${result.diagnostic.step ? `第 ${result.diagnostic.step} 步` : "最终断言"}）：${JSON.stringify(result.diagnostic).slice(0, 2400)}`);
        }
        if (!suite.partial && !suite.checks?.viewports?.length && suite.results.some(result => result.status !== "skipped")) issues.add(target.viewport + ": 缺少页面布局检查");
        for (const check of suite.checks?.viewports || []) {
          if (check.overflow) issues.add(target.viewport + ": 页面横向溢出");
          if (check.brokenImages) issues.add(target.viewport + ": 图片加载失败 " + check.brokenImages);
          if (check.aboveFold && !check.aboveFold.passed) issues.add(`${target.viewport}: 首屏主标题或主行动不可见（${check.aboveFold.reason}）`);
        }
      } finally { await context.close().catch(() => {}); }
      if (options.diagnostic && issues.size) {
        issues.add("有界诊断在首个失败视口结束；未执行的场景和视口仍须正式验收，不计为通过");
        break;
      }
    }
    for (const interaction of options.diagnostic ? [] : artifact.interactions) {
      if (!suites.some(({ suite }) => suite.results.some(result => result.interactionId === interaction.id && result.status === "passed"))) {
        issues.add(interaction.id + ": 没有通过的适用视口");
      }
    }
    options.signal?.throwIfAborted();
    if (aborted) throw new Error("原型运行检查超时");
    const result = { passed: issues.size === 0, issues: [...issues], suites, ...(options.diagnostic ? { diagnosticOnly: true } : {}) };
    if (options.evidenceDirectory) writeFileSync(join(options.evidenceDirectory, "results.json"), JSON.stringify(result, null, 2));
    return result;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", stop);
    await browser?.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}
