import { expect } from "playwright/test";
import type { PrototypeArtifact } from "../domain/project/types";
import { workspaceAcceptanceScenarios, type WorkspaceAcceptancePlan, type WorkspaceAcceptanceResult } from "../domain/project/workspace-acceptance";
import { isolatedPrototypeContext, withPrototypeBrowser } from "./prototype-browser-session";
import { frozenRunPreviewCsp } from "./local-request-boundary";

/** The host owns steps and assertions. Generated files never execute test code. */
export async function checkWorkspaceAcceptance(files: PrototypeArtifact["files"], plan: WorkspaceAcceptancePlan, signal?: AbortSignal): Promise<WorkspaceAcceptanceResult> {
  const result: WorkspaceAcceptanceResult = { version: plan.version, checkedAt: new Date().toISOString(), status: "unverified", results: [] };
  const parsed = workspaceAcceptanceScenarios.safeParse(plan.scenarios);
  if (!parsed.success || !parsed.data.length) return result;
  const scenarios = parsed.data;
  const viewports = [{ name: "desktop" as const, width: 1440, height: 900 }, { name: "mobile" as const, width: 390, height: 844 }];
  try {
    await withPrototypeBrowser({ files }, { signal, timeoutMs: 60000, documentCsp: frozenRunPreviewCsp(true) }, async session => {
      for (const scenario of scenarios) for (const viewport of viewports) {
        const issues: string[] = [];
        const context = await isolatedPrototypeContext(session, viewport, issues);
        let stepNumber = 0;
        let detail = "步骤与结果断言通过";
        let status: "passed" | "failed" = "passed";
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(Math.min(2500, session.remaining()));
          page.on("popup", () => issues.push("验收期间打开了额外窗口"));
          await page.goto(session.origin + "/" + scenario.path.split("/").map(encodeURIComponent).join("/"), { waitUntil: "load", timeout: Math.min(5000, session.remaining()) });
          for (const step of scenario.steps) {
            stepNumber++;
            session.remaining();
            if (step.action === "reload") { await page.reload({ waitUntil: "load", timeout: Math.min(5000, session.remaining()) }); continue; }
            const target = page.locator(step.selector);
            const timeout = Math.min(2500, session.remaining());
            await expect(target).toHaveCount(1, { timeout });
            if (step.action === "click") await target.click({ timeout });
            else if (step.action === "fill") await target.fill(step.value, { timeout });
            else if (step.action === "select") await target.selectOption(step.value, { timeout });
            else if (step.action === "text") { await expect(target).toBeVisible({ timeout }); await expect(target).toContainText(step.value, { timeout }); }
            else if (step.action === "value") await expect(target).toHaveValue(step.value, { timeout });
            else await expect(target).toBeVisible({ timeout });
          }
          if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)) issues.push("整页横向溢出");
          if (issues.length) throw new Error("page issues");
        } catch {
          signal?.throwIfAborted();
          status = "failed";
          // Never persist raw browser errors, DOM text or filled values.
          detail = issues.length ? "页面发生运行、资源或布局异常" : stepNumber ? "第 " + stepNumber + " 步操作或断言未通过" : "页面加载未完成";
        } finally { await context.close().catch(() => {}); }
        result.results.push({ name: scenario.name, path: scenario.path, viewport: viewport.name, status, detail });
      }
    });
  } catch { signal?.throwIfAborted(); }
  for (const scenario of scenarios) for (const viewport of viewports) {
    if (!result.results.some(row => row.name === scenario.name && row.path === scenario.path && row.viewport === viewport.name)) {
      result.results.push({ name: scenario.name, path: scenario.path, viewport: viewport.name, status: "failed", detail: "浏览器检查未完成或超时" });
    }
  }
  result.status = result.results.length === scenarios.length * 2 && result.results.every(row => row.status === "passed") ? "passed" : "failed";
  return result;
}
