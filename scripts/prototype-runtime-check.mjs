import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { injectPrototypeRuntime } from "../src/server/prototypeRuntime.ts";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const html = injectPrototypeRuntime(`<!doctype html><html><head><meta name="viewport" content="width=device-width"><script>let count = Number(localStorage.getItem('count') || 0);</script><style>body{margin:0}button{margin:20px}#mobile{display:none}@media(max-width:600px){#mobile{display:block}}</style></head><body><button id="add">Add</button><button id="mobile">Menu</button><output id="result">Ready</output><script>
document.querySelector('#add').onclick = () => {
  count++;
  localStorage.setItem('count', String(Number(localStorage.getItem('count') || 0) + 1));
  sessionStorage.setItem('count', String(Number(sessionStorage.getItem('count') || 0) + 1));
  document.querySelector('#result').textContent = count + ':' + localStorage.getItem('count') + ':' + sessionStorage.getItem('count');
};
document.querySelector('#mobile').onclick = () => document.querySelector('#result').textContent = 'Menu open';
</script></body></html>`);
const server = createServer((request, response) => {
  response.setHeader("Content-Type", "text/html");
  response.end(request.url === "/host" ? '<iframe title="Preview" src="/" sandbox="allow-scripts allow-forms allow-modals" style="border:0;width:100%;height:800px"></iframe>' : html);
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({ headless: true });
const add = { id: "add", steps: [{ action: "click", selector: "#add" }], expected: { selector: "#result", text: "1:1:1" } };
const interactions = [add, { ...add, id: "repeat" }, { id: "mobile", viewports: ["mobile"], steps: [{ action: "click", selector: "#mobile" }], expected: { selector: "#result", text: "Menu open" } }];
try {
  for (const width of [1440, 390]) {
    for (const embedded of [false, true]) {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      try {
        const page = await context.newPage();
        await page.goto(`http://127.0.0.1:${server.address().port}/${embedded ? 'host' : ''}`);
        const preview = embedded ? page.frameLocator('iframe').locator('body') : page.locator('body');
        await preview.locator("#add").click();
        const suite = await page.evaluate(({ interactions, embedded }) => new Promise((resolve, reject) => {
          const target = embedded ? document.querySelector('iframe').contentWindow : window;
          const timeout = setTimeout(() => { window.removeEventListener('message', receive); reject(new Error("Browser runtime check timed out")); }, 20000);
          const receive = (event) => {
            if (event.source !== target || event.data?.source !== "specpilot-runtime" || event.data.type !== "suite-complete") return;
            clearTimeout(timeout); window.removeEventListener("message", receive); resolve(event.data);
          };
          window.addEventListener("message", receive);
          target.postMessage({ source: "specpilot-host", type: "run-suite", interactions, allViewports: true }, "*");
        }), { interactions, embedded });
        assert.equal(suite.results.length, 3);
        assert.ok(suite.results.every(result => result.status === "passed"), JSON.stringify(suite));
        assert.equal(suite.evidence.filter(result => result.status === "skipped").length, 1);
        assert.deepEqual(suite.checks.viewports.map(item => item.width), [1440, 390]);
        assert.ok(suite.checks.viewports.every(item => !item.overflow && !item.brokenImages));
        assert.equal(await preview.locator("#result").textContent(), "1:1:1");
        assert.equal(page.frames().length, embedded ? 2 : 1);
        console.log(JSON.stringify({ hostWidth: width, embedded, checks: 5, skipped: 1, statePreserved: true }));
      } finally { await context.close(); }
    }
  }
} finally {
  await browser.close();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
