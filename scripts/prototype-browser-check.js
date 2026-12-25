// Run with playwright-cli run-code --filename=scripts/prototype-browser-check.js
// after opening the persisted prototype artifact URL in an isolated session.
async (page) => {
  const url = await page.evaluate(() => ({ origin: location.origin, pathname: location.pathname }));
  const match = url.pathname.match(/^\/api\/projects\/([^/]+)\/deliverables\/prototype\/artifact\/files\//);
  if (!match) throw new Error("Open a persisted prototype artifact URL first");
  const response = await page.request.get(`${url.origin}/api/projects/${match[1]}/deliverables`);
  if (!response.ok()) throw new Error(`Deliverables request failed: ${response.status()}`);
  const data = await response.json();
  const deliverable = data.deliverables.find((item) => item.id === "prototype");
  const artifact = deliverable?.artifact;
  if (!artifact) throw new Error("No prototype artifact in this project");
  const entryUrl = `${url.origin}/api/projects/${match[1]}/deliverables/prototype/artifact/files/${artifact.entryPath.split("/").map(encodeURIComponent).join("/")}`;
  const report = { projectId: decodeURIComponent(match[1]), version: deliverable.version, checkedAt: new Date().toISOString(), assertionTimeoutMs: 3000, viewports: [] };
  for (const [viewport, width, height] of [["desktop", 1440, 900], ["mobile", 390, 844]]) {
    const context = await page.context().browser().newContext({ viewport: { width, height } });
    const target = await context.newPage();
    const errors = [];
    target.on("pageerror", (error) => errors.push(error.message));
    try {
      await target.goto(entryUrl);
      await target.waitForLoadState("networkidle");
      const layout = await target.evaluate(() => ({
        width: innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        states: Array.from(document.querySelectorAll("[data-prototype-state]")).map((element) => ({ state: element.getAttribute("data-prototype-state"), visible: !!(element.getBoundingClientRect().width && element.getBoundingClientRect().height) })),
        brokenImages: Array.from(document.images).filter((image) => !image.complete || image.naturalWidth === 0).map((image) => image.getAttribute("src"))
      }));
      const prefix = `reports/prototype-p0/${report.projectId}-v${report.version}-${viewport}`;
      await target.screenshot({ path: `${prefix}-initial.png` });
      const results = [];
      // Match the host's ordered suite while starting each viewport with fresh storage.
      for (const interaction of artifact.interactions || []) {
        try {
          if (!interaction.steps.length) throw new Error("Interaction has no action steps");
          for (const step of interaction.steps) {
            const control = target.locator(step.selector).first();
            if (step.action === "input") await control.fill(step.value || "", { timeout: 3000 });
            else if (step.action === "select") await control.selectOption(step.value || "", { timeout: 3000 });
            else if (step.action === "click") await control.click({ timeout: 3000 });
            else throw new Error(`Unsupported action: ${step.action}`);
          }
          await target.waitForFunction((expected) => {
            const element = document.querySelector(expected.selector);
            if (!element || !element.getClientRects().length) return false;
            const style = getComputedStyle(element);
            if (style.visibility === "hidden" || style.opacity === "0") return false;
            return (expected.text === undefined || element.textContent.includes(expected.text))
              && (expected.value === undefined || element.value === expected.value)
              && (!expected.attribute || element.getAttribute(expected.attribute.name) === expected.attribute.value);
          }, interaction.expected, { timeout: 3000 });
          results.push({ id: interaction.id, status: "passed" });
        } catch (error) {
          results.push({ id: interaction.id, status: "failed", message: String(error).slice(0, 1000) });
        }
      }
      await target.screenshot({ path: `${prefix}-after-suite.png` });
      report.viewports.push({ viewport, width, height, layout, errors, results, screenshots: [`${prefix}-initial.png`, `${prefix}-after-suite.png`] });
    } finally {
      await context.close();
    }
  }
  return report;
}
