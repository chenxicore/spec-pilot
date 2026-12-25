// @vitest-environment node
import { expect, it } from "vitest";
import { workspaceTurnContext } from "./native-workspace-turn";
import type { ProjectRevision } from "../domain/project/types";
const plan = { version: 3, scenarios: [{ name: "刷新保留", path: "index.html", steps: [{ action: "reload" as const }, { action: "text" as const, selector: "#result", value: "已保存" }] }] };
it("returns failed/unverified acceptance, confirmed steps and stale version without resurrecting reverted checks", () => {
  const row = (status: string, reverted = false) => ({ workspaceTurn: { reverted, acceptance: { version: 2, status, results: [{ name: "刷新保留", status: "failed", detail: "第 2 步", viewport: "mobile" }] } }, createdAt: "2026-12-03" }) as ProjectRevision;
  for (const status of ["failed", "unverified"]) {
    const context = workspaceTurnContext([row(status)], plan).join("\n");
    expect(context).toContain('"currentVersion":3'); expect(context).toContain('"version":2');
    expect(context).toContain("#result"); expect(context).toContain("第 2 步");
  }
  expect(workspaceTurnContext([row("failed", true)], plan).join("\n")).not.toContain("第 2 步");
});
