import { describe, expect, it } from "vitest";
import type { Deliverable, PrototypeBrief, PrototypeVisualFinding } from "./types";
import { buildPrototypeRepairScope, normalizePrototypeVisualFindingReferences, prototypeVisualFindingHasBriefReference } from "./prototypeRepairScope";

function brief(productType: string): Extract<PrototypeBrief, { version: 2 }> {
  return {
    version: 2,
    snapshotId: `brief-${productType}`,
    createdAt: "2026-09-10T00:00:00.000Z",
    productType,
    audience: ["用户"],
    goal: "完成核心任务",
    pageMap: [
      { id: "home", title: "入口", purpose: "开始", route: "/", primaryAction: "开始" },
      { id: "detail", title: "详情", purpose: "完成", route: "/detail", primaryAction: "提交" }
    ],
    states: [],
    visualDirection: { principles: [], palette: [], typography: [], layout: [], components: [] },
    acceptanceCriteria: [],
    facts: [],
    assumptions: [],
    modules: [
      { id: "module-home", pageId: "home", title: "入口模块", purpose: "开始" },
      { id: "module-detail", pageId: "detail", title: "详情模块", purpose: "完成" }
    ],
    designSystem: { source: "project-derived", label: "项目生成", tokenFiles: [] },
    assetBindings: [],
    interactionRequirements: [
      { id: "requirement-start", label: "开始核心流程" },
      { id: "requirement-submit", label: "提交结果" }
    ],
    viewports: [
      { id: "desktop", width: 1440, height: 900, acceptanceCriteria: [] },
      { id: "mobile", width: 390, height: 844, acceptanceCriteria: [] }
    ]
  };
}

function finding(): PrototypeVisualFinding {
  return {
    id: "entry",
    severity: "high",
    category: "hierarchy",
    resolution: "code",
    viewport: "mobile",
    requirementIds: ["requirement-start"],
    moduleIds: ["module-home"],
    evidence: "入口不清晰",
    issue: "核心入口层级不足",
    recommendation: "提高入口层级"
  };
}

function deliverable(productType: string): Deliverable {
  const currentBrief = brief(productType);
  return {
    id: "prototype",
    title: productType,
    lines: [],
    version: 3,
    artifact: {
      kind: "html",
      contractVersion: 1,
      entryPath: "index.html",
      files: [],
      brief: currentBrief,
      interactions: [
        { id: "start", label: "开始", description: "开始", requirementIds: ["requirement-start"], steps: [], expected: { selector: "#start" } },
        { id: "submit", label: "提交", description: "提交", requirementIds: ["requirement-submit"], steps: [], expected: { selector: "#submit" } }
      ],
      generatedAt: "2026-09-10T00:00:00.000Z"
    },
    prototypeValidation: {
      version: 3,
      passed: true,
      checkedAt: "2026-09-10T00:01:00.000Z",
      results: [],
      evidence: [
        { interactionId: "start", viewport: "mobile", status: "passed", message: "通过" },
        { interactionId: "submit", viewport: "mobile", status: "passed", message: "通过" }
      ],
      checks: { viewports: [{ viewport: "mobile", width: 390, height: 844, overflow: false, brokenImages: 0 }] },
      coverage: {
        snapshotId: currentBrief.snapshotId,
        passed: true,
        requirements: currentBrief.interactionRequirements.map((item, index) => ({ requirementId: item.id, label: item.label, interactionIds: [index ? "submit" : "start"], passed: true, message: "通过" })),
        viewports: [{ viewport: "mobile", width: 390, height: 844, interactionIds: ["start", "submit"], passed: true, message: "通过" }]
      }
    }
  };
}

describe("prototype repair scope", () => {
  it.each(["website", "saas", "tool-app"])("includes module-only %s findings and their browser evidence", (productType) => {
    const current = deliverable(productType);
    current.artifact!.interactions![0].moduleIds = ["module-home"];
    current.artifact!.interactions![1].moduleIds = ["module-detail"];
    const scope = buildPrototypeRepairScope(current, [{ ...finding(), requirementIds: undefined }]);
    expect(scope.legacyUnscoped).toBe(false);
    expect(scope.interactions.map(item => item.id)).toEqual(["start"]);
    expect(scope.browserEvidence.evidence.map(item => item.interactionId)).toEqual(["start"]);
    expect(scope.brief).toMatchObject({ modules: [{ id: "module-home" }], pages: [{ id: "home" }] });
    expect(JSON.stringify(scope)).not.toContain("module-detail");
    expect(JSON.stringify(scope)).not.toContain("requirement-submit");
  });

  it("preserves legacy contracts while only including selected findings", () => {
    const current = deliverable("website");
    current.artifact!.brief = { version: 1, productType: "website", audience: [], goal: "Legacy", pageMap: [], states: [], visualDirection: { principles: [], palette: [], typography: [], layout: [], components: [] }, acceptanceCriteria: [] };
    const scope = buildPrototypeRepairScope(current, [finding()]);
    expect(scope.legacyUnscoped).toBe(true);
    expect(scope.interactions).toEqual(current.artifact!.interactions);
    expect(scope.findings).toEqual([finding()]);
    expect(scope.browserEvidence.evidence).toHaveLength(2);
  });

  it.each(["website", "saas", "tool-app"])("keeps only affected %s Brief context and browser evidence", (productType) => {
    const scope = buildPrototypeRepairScope(deliverable(productType), [finding()]);
    expect(scope.legacyUnscoped).toBe(false);
    expect(scope.brief).toMatchObject({ snapshotId: `brief-${productType}`, requirements: [{ id: "requirement-start" }], modules: [{ id: "module-home" }], pages: [{ id: "home" }] });
    expect(scope.interactions.map((item) => item.id)).toEqual(["start"]);
    expect(scope.browserEvidence.evidence.map((item) => item.interactionId)).toEqual(["start"]);
    expect(scope.browserEvidence.requirementCoverage.map((item) => item.requirementId)).toEqual(["requirement-start"]);
    expect(JSON.stringify(scope)).not.toContain("requirement-submit");
    expect(JSON.stringify(scope)).not.toContain("module-detail");
  });

  it("filters unknown references and detects a finding with no valid Brief scope", () => {
    const normalized = normalizePrototypeVisualFindingReferences({ ...finding(), requirementIds: ["requirement-start", "unknown"], moduleIds: ["unknown"] }, brief("website"));
    expect(normalized.requirementIds).toEqual(["requirement-start"]);
    expect(normalized.moduleIds).toBeUndefined();
    expect(prototypeVisualFindingHasBriefReference(normalized)).toBe(true);
    const unscoped = normalizePrototypeVisualFindingReferences({ ...finding(), requirementIds: ["unknown"], moduleIds: ["unknown"] }, brief("website"));
    expect(prototypeVisualFindingHasBriefReference(unscoped)).toBe(false);
  });
});
