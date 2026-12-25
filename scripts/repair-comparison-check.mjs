import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const base = process.env.SPECPILOT_URL || 'http://127.0.0.1:5192';
const shots = [["desktop", 1440, 900, "game-v3-1440.png"], ["mobile", 390, 844, "game-v3-390.png"]].map(([viewport, width, height, file]) => ({ viewport, width, height, mimeType: 'image/png', dataUrl: `data:image/png;base64,${readFileSync(`reports/prototype-p0/${file}`).toString('base64')}` }));
const check = { status: 'passed', evidence: [], issues: [] };
const artifact = { id: 'prototype', title: 'Comparison fixture', version: 2, lines: [], artifact: { kind: 'html', entryPath: 'index.html', files: [], generatedAt: 'now', repair: { baseVersion: 1, reviewCheckedAt: 'now', findings: [], changedFiles: [`assets/${'long-file-name-'.repeat(12)}.css`] }, visualReview: { overall: 'passed', checks: { hierarchy: check, productFit: check, completeness: check, responsive: check }, evidence: [], issues: [], recommendations: [], findings: [], providerId: 'test', providerName: 'Test', checkedAt: 'now', screenshots: shots } } };
const previous = structuredClone(artifact); previous.version = 1; delete previous.artifact.repair;
const browser = await chromium.launch({ headless: true });
const result = { fixture: true, note: 'Same existing images on both sides test the viewer, not repair quality.', checks: [], errors: [] };
try {
  const page = await browser.newPage();
  page.on('pageerror', error => result.errors.push(String(error)));
  await page.route('**/api/projects/repair-comparison-fixture/deliverables/prototype/versions', route => route.fulfill({ json: { versions: [previous] } }));
  await page.goto(base);
  await page.evaluate(async artifact => {
    const { default: React } = await import('/node_modules/.vite/deps/react.js');
    const { default: ReactDOM } = await import('/node_modules/.vite/deps/react-dom_client.js');
    const { PrototypeRepairPanel } = await import('/src/app/PrototypeRepairPanel.tsx');
    document.getElementById('root').style.display = 'none';
    const host = document.createElement('main');
    host.style.cssText = 'max-width:1100px;margin:0 auto;padding:16px;box-sizing:border-box;';
    document.body.append(host);
    ReactDOM.createRoot(host).render(React.createElement(PrototypeRepairPanel, { projectId: 'repair-comparison-fixture', artifact, onUpdated: () => {} }));
  }, artifact);
  await page.getByAltText('修改前桌面截图').waitFor();
  for (const [width, height] of [[1440, 900], [390, 844], [320, 740]]) {
    await page.setViewportSize({ width, height });
    for (const mode of ['桌面', '手机']) {
      await page.getByRole('group', { name: '截图对比尺寸' }).getByRole('button', { name: mode, exact: true }).click();
      const images = page.locator('.prototype-repair-comparison img');
      await images.evaluateAll(images => Promise.all(images.map(image => image.decode())));
      const metrics = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth > innerWidth + 1, intact: [...document.querySelectorAll('.prototype-repair-comparison img')].every(image => {
        const box = image.getBoundingClientRect();
        return image.naturalWidth > 0 && Math.abs((box.width - 2) / (box.height - 2) - image.naturalWidth / image.naturalHeight) < 0.03;
      }) }));
      const passed = !metrics.overflow && metrics.intact && await images.count() === 2;
      result.checks.push({ width, mode, passed, ...metrics });
      if (!passed) throw Error(JSON.stringify(result.checks.at(-1)));
      await page.screenshot({ path: `reports/prototype-p0/repair-comparison-${width}-${mode === '桌面' ? 'desktop' : 'mobile'}.png`, fullPage: true });
    }
  }
  if (result.errors.length) throw Error(result.errors.join('\n'));
  writeFileSync('reports/prototype-p0/repair-comparison-results.json', JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
} finally { await browser.close(); }
