import { describe, expect, it } from "vitest";
import type { Project, PrototypeArtifact, PrototypeVisualFinding } from "./types";
import { buildPrototypeBriefSnapshot } from "./prototypeBrief";
import { buildPrototypeRepairValidationImpact, prototypeDependencyIssues } from "./prototypeImpact";

function artifact(kind: Project["analysis"]["projectKind"]): PrototypeArtifact {
  const project: Project = {
    id: kind, name: kind, type: kind, summary: "完成核心任务", scope: ["入口", "详情"], missing: [], materials: [], createdAt: "now",
    analysis: { projectKind: kind, projectType: kind, summary: "完成核心任务", coreLoop: ["进入首页", "处理详情"], users: ["用户"], scope: ["入口", "详情"], missing: [], questions: [], confidence: 1, source: { providerId: "test", providerName: "Test", createdAt: "now" } }
  };
  const brief = buildPrototypeBriefSnapshot(project, {
    version: 1, productType: kind, audience: ["用户"], goal: "完成核心任务",
    pageMap: [{ id: "home", title: "入口", purpose: "进入", route: "index.html" }, { id: "detail", title: "详情", purpose: "处理", route: "detail.html" }],
    states: [{ id: "ready", label: "就绪", description: "可操作", required: true }],
    visualDirection: { principles: ["任务优先"], palette: ["中性"], typography: ["易读"], layout: ["清晰"], components: ["按钮"] }, acceptanceCriteria: ["流程可用"]
  }, undefined, "2026-09-10T00:00:00.000Z");
  return {
    kind: "html", contractVersion: 1, entryPath: "index.html", generatedAt: "now", brief,
    files: [
      { path: "index.html", mimeType: "text/html", content: "<main>入口</main>" },
      { path: "home.css", mimeType: "text/css", content: ".home{}" },
      { path: "detail.html", mimeType: "text/html", content: "<main>详情</main>" },
      { path: "detail.css", mimeType: "text/css", content: ".detail{}" },
      { path: "shared.js", mimeType: "application/javascript", content: "window.shared=true" }
    ],
    interactions: [
      { id: "home", label: "进入", description: "进入", requirementIds: [brief.interactionRequirements[0].id], moduleIds: [brief.modules[0].id], fileDependencies: ["index.html", "home.css", "shared.js"], steps: [{ action: "click", selector: "#home" }], expected: { selector: "#home" } },
      { id: "detail", label: "处理", description: "处理", requirementIds: [brief.interactionRequirements[1].id], moduleIds: [brief.modules[1].id], fileDependencies: ["index.html", "detail.html", "detail.css", "shared.js"], steps: [{ action: "click", selector: "#detail" }], expected: { selector: "#detail" } }
    ]
  };
}

function finding(current: PrototypeArtifact): PrototypeVisualFinding {
  const brief = current.brief as Extract<NonNullable<PrototypeArtifact["brief"]>, { version: 2 }>;
  return { id: "detail", severity: "high", category: "hierarchy", resolution: "code", requirementIds: [brief.interactionRequirements[1].id], moduleIds: [brief.modules[1].id], evidence: "详情层级不足", issue: "详情层级不足", recommendation: "调整详情" };
}

describe("prototype repair validation impact", () => {
  it("treats a parameterized in-app route as a view rather than a missing file dependency", () => {
    const current = artifact("saas");
    const brief = current.brief as Extract<NonNullable<PrototypeArtifact["brief"]>, { version: 2 }>;
    brief.pageMap[1].route = "/customers/:id";
    current.files = current.files.filter((file) => !["detail.html", "detail.css"].includes(file.path));
    current.files.find((file) => file.path === "index.html")!.content = `<main>入口</main><script>history.pushState({}, '', '/customers/'+id); window.addEventListener('popstate',()=>location.pathname)</script>`;
    current.interactions![1].fileDependencies = ["index.html", "home.css", "shared.js", "customers/id.html"];
    expect(prototypeDependencyIssues(current)).toEqual([]);
  });

  it.each(["website", "saas", "existing-project"] as const)("preserves unrelated %s interaction evidence for an isolated module file", (kind) => {
    const before = artifact(kind);
    const after = structuredClone(before);
    after.files.find((file) => file.path === "detail.css")!.content = ".detail{display:grid}";
    expect(prototypeDependencyIssues(after)).toEqual([]);
    expect(buildPrototypeRepairValidationImpact(before, after, ["detail.css"], [finding(after)])).toMatchObject({
      fullRevalidation: false,
      affectedInteractionIds: ["detail"],
      preservedInteractionIds: ["home"]
    });
  });

  it("expands revalidation for a shared file", () => {
    const before = artifact("saas");
    const after = structuredClone(before);
    after.files.find((file) => file.path === "shared.js")!.content = "window.shared=false";
    expect(buildPrototypeRepairValidationImpact(before, after, ["shared.js"], [finding(after)])).toMatchObject({ fullRevalidation: true, affectedInteractionIds: ["detail", "home"], preservedInteractionIds: [] });
  });

  it("falls back to full revalidation for an unmapped file or legacy dependency graph", () => {
    const before = artifact("website");
    const after = structuredClone(before);
    expect(buildPrototypeRepairValidationImpact(before, after, ["unmapped.css"], [finding(after)])).toMatchObject({ fullRevalidation: true, affectedInteractionIds: ["detail", "home"] });
    after.interactions![0].fileDependencies = undefined;
    expect(buildPrototypeRepairValidationImpact(before, after, ["detail.css"], [finding(after)])).toMatchObject({ fullRevalidation: true, preservedInteractionIds: [] });
  });
});
