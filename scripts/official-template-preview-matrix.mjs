import { chromium } from "playwright";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const bridgeUrl = process.env.SPECPILOT_BRIDGE_URL || "http://127.0.0.1:4317";
const clientUrl = process.env.SPECPILOT_CLIENT_URL || "http://127.0.0.1:5192";
const outputDir = process.env.SPECPILOT_MATRIX_DIR || "reports/template-preview-matrix";
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const viewports = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "tablet", width: 1024, height: 768 },
  { name: "mobile", width: 390, height: 844 }
];

function previewUrl(material) {
  return `${bridgeUrl}/api/official-materials/${encodeURIComponent(material.id)}/files/${material.previewPath.split("/").map(encodeURIComponent).join("/")}?inline=1`;
}

async function checkTemplate(browser, material, provenance) {
  const checks = [];
  const sourceFiles = material.files.map((file) => ({ path: file.path, sha256: sha256(file.content) })).sort((a, b) => a.path.localeCompare(b.path));
  const thumbnailResponse = material.thumbnailPath ? await fetch(`${clientUrl}/official-resources/${material.thumbnailPath.split("/").map(encodeURIComponent).join("/")}`) : null;
  const thumbnailBytes = thumbnailResponse?.ok ? Buffer.from(await thumbnailResponse.arrayBuffer()) : null;
  const versionCheck = {
    passed: Boolean(provenance && provenance.release === material.release && provenance.previewPath === material.previewPath && provenance.thumbnailPath === material.thumbnailPath && thumbnailBytes && provenance.thumbnailSha256 === sha256(thumbnailBytes) && JSON.stringify(provenance.sourceFiles) === JSON.stringify(sourceFiles)),
    release: material.release,
    thumbnailPath: material.thumbnailPath || null,
    thumbnailHttpStatus: thumbnailResponse?.status || null,
    sourceFileCount: sourceFiles.length,
    reason: !provenance ? "缺少封面来源记录" : !thumbnailResponse?.ok ? "封面 HTTP 加载失败" : !thumbnailBytes || provenance.thumbnailSha256 !== sha256(thumbnailBytes) ? "封面哈希与记录不符" : JSON.stringify(provenance.sourceFiles) !== JSON.stringify(sourceFiles) ? "模板源码已变更，封面需要重生成" : provenance.release !== material.release || provenance.previewPath !== material.previewPath ? "模板版本或入口与封面记录不符" : null
  };
  await mkdir(join(outputDir, material.id), { recursive: true });
  for (const viewport of viewports) {
    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
    const page = await context.newPage();
    const errors = [];
    const failedRequests = [];
    page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(`console: ${message.text()}`);
    });
    page.on("requestfailed", (request) => failedRequests.push(`${request.method()} ${request.url()} ${request.failure()?.errorText || "request failed"}`));
    const startedAt = Date.now();
    let navigationError = "";
    try {
      await page.goto(previewUrl(material), { waitUntil: "load", timeout: 15_000 });
      await page.waitForTimeout(150);
      const metrics = await page.evaluate(() => {
        const overflow = [...document.querySelectorAll("*")].some((node) => {
          const style = getComputedStyle(node);
          if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
          for (let parent = node; parent; parent = parent.parentElement) {
            const parentStyle = getComputedStyle(parent);
            const parentRect = parent.getBoundingClientRect();
            if (/^(absolute|fixed)$/.test(parentStyle.position) && (parentRect.right <= 0 || parentRect.left >= innerWidth)) return false;
            if (/(?:auto|scroll|hidden|clip)/.test(`${parentStyle.overflowX} ${parentStyle.overflow}`)) return false;
          }
          const rect = node.getBoundingClientRect();
          return rect.right > innerWidth + 1 || rect.left < -1;
        });
        const brokenImages = [...document.images].filter((image) => image.complete && image.naturalWidth === 0).length;
        return {
          overflow,
          brokenImages,
          title: document.title,
          bodyTextLength: document.body?.innerText.trim().length || 0,
          buttons: document.querySelectorAll("button").length,
          links: document.querySelectorAll("a").length
        };
      });
      await page.screenshot({ path: join(outputDir, material.id, `${viewport.name}.png`), fullPage: true });
      checks.push({
        viewport: viewport.name,
        width: viewport.width,
        height: viewport.height,
        passed: !navigationError && errors.length === 0 && failedRequests.length === 0 && !metrics.overflow && metrics.brokenImages === 0 && metrics.bodyTextLength > 0,
        durationMs: Date.now() - startedAt,
        errors,
        failedRequests,
        metrics
      });
    } catch (error) {
      navigationError = error instanceof Error ? error.message : String(error);
      checks.push({ viewport: viewport.name, width: viewport.width, height: viewport.height, passed: false, durationMs: Date.now() - startedAt, errors: [navigationError, ...errors], failedRequests, metrics: null });
    } finally {
      await context.close().catch(() => {});
    }
  }
  return { id: material.id, label: material.label, release: material.release, previewPath: material.previewPath, url: previewUrl(material), versionCheck, passed: versionCheck.passed && checks.every((check) => check.passed), checks };
}

async function checkLibrary(browser, templates, viewport) {
  const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
  const page = await context.newPage();
  const results = [];
  let mobileFilterLayoutChecked = false;
  try {
    await page.goto(clientUrl, { waitUntil: "load" });
    await page.getByText("资源与工具").click();
    await page.getByRole("button", { name: "模板库", exact: true }).click();
    for (const material of templates) {
      const result = { id: material.id, release: material.release, passed: false, reason: null };
      try {
        if (viewport.name === "mobile" && !mobileFilterLayoutChecked) {
          const filterLayout = await page.evaluate(() => {
            const container = document.querySelector(".official-library-toolbar > div");
            const buttons = [...document.querySelectorAll(".official-library-toolbar > div button")].map((button) => {
              const rect = button.getBoundingClientRect();
              return { whiteSpace: getComputedStyle(button).whiteSpace, height: rect.height, scrollHeight: button.scrollHeight };
            });
            return { hasContainer: Boolean(container), clientWidth: container?.clientWidth || 0, scrollWidth: container?.scrollWidth || 0, buttons };
          });
          if (!filterLayout.hasContainer || !filterLayout.buttons.length || filterLayout.buttons.some((button) => button.whiteSpace !== "nowrap" || button.scrollHeight > button.height + 1)) {
            throw new Error("移动端模板分类按钮发生换行或不可滚动");
          }
          mobileFilterLayoutChecked = true;
        }
        const cardAction = page.getByRole("button", { name: `查看${material.label}`, exact: true });
        const card = cardAction.locator("xpath=ancestor::article");
        const image = card.locator("img.official-template-thumbnail");
        await image.waitFor({ state: "visible" });
        const imageOk = await image.evaluate((element) => element.complete && element.naturalWidth > 0);
        if (!imageOk || !(await image.getAttribute("src"))?.endsWith(material.thumbnailPath)) throw new Error("卡片封面未加载或路径不符");
        await cardAction.click();
        const dialog = page.getByRole("dialog", { name: `${material.label}详情` });
        if (viewport.name !== "desktop") await dialog.getByRole("group", { name: "模板预览设备" }).getByRole("button", { name: viewport.name === "tablet" ? "平板" : "手机" }).click();
        const frame = dialog.getByTitle(`${material.label}预览`);
        if (!(await frame.getAttribute("src"))?.includes(`/${material.id}/files/${material.previewPath}`)) throw new Error("详情入口与目录不符");
        if (await frame.getAttribute("width") !== String(viewport.width)) throw new Error("详情预览宽度与所选设备不符");
        await dialog.locator(".official-template-detail-frame.preview-ready").waitFor({ timeout: 15_000 });
        if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw new Error("模板库页面横向溢出");
        result.passed = true;
      } catch (error) {
        result.reason = error instanceof Error ? error.message : String(error);
      } finally {
        results.push(result);
        const close = page.getByRole("button", { name: "关闭详情" });
        if (await close.count()) await close.click();
      }
    }
  } finally {
    await context.close();
  }
  return { viewport: viewport.name, passed: results.every((result) => result.passed), results };
}

await mkdir(outputDir, { recursive: true });
const response = await fetch(`${bridgeUrl}/api/official-materials`);
if (!response.ok) throw new Error(`官方模板目录读取失败：HTTP ${response.status}`);
const payload = await response.json();
const templates = (payload.materials || []).filter((material) => material.category === "page-kit");
if (!templates.length) throw new Error("官方模板目录没有 page-kit");
const provenance = JSON.parse(await readFile("public/official-resources/template-thumbnails.json", "utf8"));

const browser = await chromium.launch({ headless: true });
let results;
let libraryChecks;
try {
  results = [];
  for (const material of templates) results.push(await checkTemplate(browser, material, provenance.entries[material.id]));
  libraryChecks = [];
  for (const viewport of viewports) libraryChecks.push(await checkLibrary(browser, templates, viewport));
} finally {
  await browser.close();
}

const report = {
  generatedAt: new Date().toISOString(),
  bridgeUrl,
  viewports,
  templateCount: templates.length,
  passed: results.every((result) => result.passed) && libraryChecks.every((check) => check.passed),
  summary: {
    templatesPassed: results.filter((result) => result.passed).length,
    templatesFailed: results.filter((result) => !result.passed).length,
    viewportChecks: results.reduce((sum, result) => sum + result.checks.length, 0),
    viewportFailures: results.reduce((sum, result) => sum + result.checks.filter((check) => !check.passed).length, 0),
    libraryChecks: libraryChecks.reduce((sum, check) => sum + check.results.length, 0),
    libraryFailures: libraryChecks.reduce((sum, check) => sum + check.results.filter((result) => !result.passed).length, 0)
  },
  results,
  libraryChecks
};
await writeFile(join(outputDir, "results.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ output: join(outputDir, "results.json"), passed: report.passed, summary: report.summary }, null, 2));
if (!report.passed) process.exitCode = 1;
