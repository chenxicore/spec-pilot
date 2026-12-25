import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const base = process.env.SPECPILOT_URL || 'http://127.0.0.1:5192';
const output = 'reports/prototype-p0';
mkdirSync(output, { recursive: true });
const artifact = { id: 'prototype', title: 'Review fixture', version: 4, lines: [], artifact: { kind: 'html', entryPath: 'index.html', files: [], generatedAt: 'now', visualReviewPending: { requestedAt: 'now', reason: '文件已保存，待独立视觉复评' } } };
const browser = await chromium.launch({ headless: true });
const results = { fixture: true, errors: [], viewports: [], reviewRequests: 0, repairRequests: 0 };
try {
  for (const [width, height] of [[1440, 900], [390, 844], [320, 740]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    page.on('pageerror', error => results.errors.push(String(error)));
    let jobs = [];
    await page.route('**/api/projects/review-only-fixture/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/repair/jobs')) return route.fulfill({ json: { jobs } });
      if (path.endsWith('/review/async')) {
        results.reviewRequests += 1;
        if (route.request().postDataJSON().version !== 4) throw Error('Wrong version');
        jobs = [{ id: 'review-1', kind: 'visual-review', projectId: 'review-only-fixture', baseVersion: 4, status: 'failed', phase: 'reviewing', startedAt: new Date().toISOString(), error: { code: 'AGENT_TIMEOUT', message: '评审超时，原型文件已保留' } }];
        return route.fulfill({ status: 202, json: { job: { ...jobs[0], status: 'running' } } });
      }
      if (path.endsWith('/repair/async')) results.repairRequests += 1;
      return route.fulfill({ status: 404, json: {} });
    });
    await page.goto(base);
    await page.evaluate(async artifact => {
      const { default: React } = await import('/node_modules/.vite/deps/react.js');
      const { default: ReactDOM } = await import('/node_modules/.vite/deps/react-dom_client.js');
      const { PrototypeRepairPanel } = await import('/src/app/PrototypeRepairPanel.tsx');
      document.getElementById('root').style.display = 'none';
      const host = document.createElement('main');
      host.style.cssText = 'max-width:1100px;margin:auto;padding:16px;box-sizing:border-box';
      document.body.append(host);
      ReactDOM.createRoot(host).render(React.createElement(PrototypeRepairPanel, { projectId: 'review-only-fixture', artifact, onUpdated: () => {} }));
    }, artifact);
    const button = page.getByRole('button', { name: '复评当前版本' });
    await button.click();
    await page.getByText(/AGENT_TIMEOUT/).waitFor();
    const metrics = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth > innerWidth + 1, oldScreenshots: document.querySelectorAll('.prototype-repair-panel img').length }));
    if (metrics.overflow || metrics.oldScreenshots) throw Error(JSON.stringify(metrics));
    await page.screenshot({ path: `${output}/review-only-${width}.png`, fullPage: true });
    results.viewports.push({ width, passed: true, ...metrics });
    await page.close();
  }
  if (results.errors.length || results.repairRequests || results.reviewRequests !== 3) throw Error(JSON.stringify(results));
  writeFileSync(`${output}/review-only-results.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results));
} finally { await browser.close(); }
