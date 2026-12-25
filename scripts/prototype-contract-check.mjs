import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const projectId = process.argv[2];
if (!projectId || !/^[a-zA-Z0-9_-]+$/.test(projectId)) throw Error('Provide a project ID');
const base = process.env.SPECPILOT_API || 'http://127.0.0.1:4317';
async function fetchWithRetry(url) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok || response.status < 500) return response;
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) { lastError = error; }
    if (attempt < 3) await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw lastError;
}
const response = await fetchWithRetry(`${base}/api/projects/${projectId}/deliverables`);
if (!response.ok) throw Error(`HTTP ${response.status}`);
const source = (await response.json()).deliverables.find(item => item.id === 'prototype');
const artifact = source?.artifact;
if (!artifact?.interactions?.length) throw Error('Missing interaction contract');
const output = `reports/prototype-p0/${projectId}-v${source.version}`;
mkdirSync(output, { recursive: true });
const evidence = { version: source.version, viewports: [], results: [] };
const url = `${base}/api/projects/${projectId}/deliverables/prototype/artifact/files/${artifact.entryPath}`;
const browser = await chromium.launch({ headless: true });
async function captureScreenshot(page, path) {
  let lastError;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      await page.screenshot({ path, fullPage: true, timeout: 10000 });
      return;
    } catch (error) {
      lastError = error;
      if (attempt < 2) await page.waitForTimeout(250);
    }
  }
  throw lastError;
}
try {
  const viewports = [[1440, 900], [390, 844]];
  if (artifact.interactions.some(interaction => interaction.viewports?.includes('tablet'))) viewports.push([768, 1024]);
  for (const [width, height] of viewports) {
    const context = await browser.newContext({ viewport: { width, height } });
    const page = await context.newPage();
    page.setDefaultTimeout(3000);
    await page.goto(url);
    await captureScreenshot(page, `${output}/${width}.png`);
    const suite = await page.evaluate(interactions => new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { window.removeEventListener('message', receive); reject(new Error('Runtime suite timed out')); }, 125000);
      const receive = event => {
        const message = event.data;
        if (event.source !== window || message?.source !== 'specpilot-runtime' || message.type !== 'suite-complete') return;
        clearTimeout(timeout); window.removeEventListener('message', receive); resolve(message);
      };
      window.addEventListener('message', receive);
      window.postMessage({ source: 'specpilot-host', type: 'run-suite', interactions }, '*');
    }), artifact.interactions);
    const viewport = width === 1440 ? 'desktop' : width === 390 ? 'mobile' : 'tablet';
    const quality = suite.checks?.viewports?.[0] || { width, height, viewport, overflow: false, brokenImages: 0 };
    evidence.viewports.push({ width: quality.width, height: quality.height, viewport: quality.viewport || viewport, overflow: quality.overflow, brokenImages: quality.brokenImages });
    evidence.results.push(...suite.results.map(result => ({ viewport, ...result })));
    await context.close();
  }
} finally { await browser.close(); }
writeFileSync(`${output}/interaction-results.json`, JSON.stringify(evidence, null, 2));
const layoutFailure = evidence.viewports.find(viewport => viewport.overflow || viewport.brokenImages > 0);
const results = artifact.interactions.map(interaction => {
  const checks = evidence.results.filter(result => result.interactionId === interaction.id);
  const failed = checks.find(check => check.status === 'failed');
  const covered = checks.some(check => check.status === 'passed');
  return { ...(failed || {}), interactionId: interaction.id, status: failed || layoutFailure || !covered ? 'failed' : 'passed', message: failed ? `${failed.viewport}: ${failed.message}` : layoutFailure ? `${layoutFailure.viewport}: ${layoutFailure.overflow ? '页面存在横向溢出' : `${layoutFailure.brokenImages} 张图片加载失败`}` : !covered ? 'No applicable viewport was verified' : 'Applicable viewport assertions passed' };
});
if (process.argv.includes('--record')) {
  const checks = { viewports: evidence.viewports };
  const evidenceList = evidence.results.map(item => ({ interactionId: item.interactionId, status: item.status, message: item.message || 'passed', viewport: item.viewport }));
  const saved = await fetch(`${base}/api/projects/${projectId}/deliverables/prototype/validate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: source.version, results, checks, evidence: evidenceList }) });
  if (!saved.ok) throw Error(`Recording rejected: ${saved.status} ${await saved.text()}`);
}
console.log(JSON.stringify({ version: source.version, checked: evidence.results.filter(item => item.status !== 'skipped').length, skipped: evidence.results.filter(item => item.status === 'skipped').length, passed: evidence.results.filter(item => item.status === 'passed').length, layout: evidence.viewports, failures: results.filter(item => item.status === 'failed') }));
