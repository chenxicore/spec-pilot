import { describe, expect, it } from "vitest";
import { prototypeApprovalReadiness, shouldReviewPrototype, visualReviewHasOnlyAssetFindings, visualReviewManualConfirmation } from "./prototypeReviewPolicy";
import type { Deliverable, PrototypeVisualReview } from "./types";

function fixture(): Deliverable {
  const check = { status: "passed" as const, evidence: ["Reviewed"], issues: [] };
  const visualReview: PrototypeVisualReview = {
    overall: "passed", checks: { hierarchy: { ...check }, productFit: { ...check }, completeness: { ...check }, responsive: { ...check } },
    evidence: ["Desktop and mobile inspected"], issues: [], recommendations: [], findings: [], screenshots: [],
    checkedAt: "2026-09-08T00:00:00Z", providerId: "embedded", providerName: "Test"
  };
  return {
    id: "prototype", title: "Prototype", lines: [], version: 2,
    prototypeValidation: { version: 2, passed: true, checkedAt: "2026-09-08T00:00:00Z", results: [] },
    artifact: { kind: "html", contractVersion: 1, entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<h1>Prototype</h1>" }], generatedAt: "2026-09-08T00:00:00Z", visualReview }
  };
}

describe("prototype implementation review policy", () => {
  it.each(["T01 原型契约与工程基线", "T01 运行基线与资料核对", "T01 engineering baseline audit"])("skips a read-only baseline review without certifying its acceptance: %s", title => {
    expect(shouldReviewPrototype({ title: `${title}｜上下文：原型与现有前端｜验收：记录差距`, changes: [{ path: "progress.md", type: "modified", binary: false, diff: "+ baseline findings" }] })).toBe(false);
  });

  it("reviews real UI changes even when the task title says baseline", () => {
    expect(shouldReviewPrototype({ title: "T01 原型契约与工程基线", changes: [{ path: "apps/web/src/main.tsx", type: "modified", binary: false, diff: "+<button>Save</button>" }] })).toBe(true);
    expect(shouldReviewPrototype({ title: "T01 运行基线", changes: [{ path: "app.js", type: "modified", binary: false, diff: "+button.disabled = false;" }] })).toBe(true);
  });

  it("retains explicitly requested visual review and implementation work under a baseline title", () => {
    expect(shouldReviewPrototype({ title: "T01 工程基线", acceptanceCriteria: ["完成原型一致性和视觉评审"] })).toBe(true);
    expect(shouldReviewPrototype({ title: "T01 基线与登录实现" })).toBe(true);
    expect(shouldReviewPrototype({ title: "T01 工程基线与导航接入" })).toBe(true);
    expect(shouldReviewPrototype({ title: "T01 工程基线与登录导航" })).toBe(true);
  });

  it("does not treat the ui letters inside build as an explicit UI scope", () => {
    expect(shouldReviewPrototype({
      title: "配置 npm scripts build、start、db:check、test，并补充 README。",
      changes: [
        { path: "package.json", type: "modified", binary: false, diff: "+scripts" },
        { path: "src/server.js", type: "modified", binary: false, diff: "+port" },
        { path: "test/config.test.js", type: "added", binary: false, diff: "+test" }
      ]
    })).toBe(false);
  });

  it("reviews explicit UI work and prototype-facing file changes", () => {
    expect(shouldReviewPrototype({ title: "实现 UI 响应式布局" })).toBe(true);
    expect(shouldReviewPrototype({
      title: "调整工作区实现",
      changes: [{ path: "public/styles.css", type: "modified", binary: false, diff: "+layout" }]
    })).toBe(true);
  });

  it("does not review the pre-implementation baseline task", () => {
    expect(shouldReviewPrototype({
      title: "T01 运行基线与资料",
      acceptanceCriteria: ["浏览器打开入口并记录初始状态"]
    })).toBe(false);
  });

  it("skips HTML changes that only update task evidence comments", () => {
    expect(shouldReviewPrototype({
      title: "实现 API 路由与错误处理",
      changes: [{
        path: "public/index.html",
        type: "modified",
        binary: false,
        diff: "-  <!-- Evidence: [task_1:AC-01] [task_1:AC-02] -->\n+  <!-- Evidence: [task_2:AC-01] [task_2:AC-02] -->"
      }]
    })).toBe(false);
  });

  it("reviews tasks whose acceptance criteria explicitly require visual evidence", () => {
    expect(shouldReviewPrototype({
      title: "完成交付检查",
      acceptanceCriteria: ["桌面和移动端截图证明设计一致性"]
    })).toBe(true);
  });
});

describe("prototype approval quality gate", () => {
  it("separates missing product assets from executable visual defects", () => {
    expect(visualReviewHasOnlyAssetFindings({ findings: [{ id: "photos", severity: "high", category: "productFit", resolution: "asset", issue: "real photos missing", evidence: "placeholder", recommendation: "provide photos" }] })).toBe(true);
    expect(visualReviewHasOnlyAssetFindings({ findings: [{ id: "photos", severity: "high", category: "productFit", resolution: "asset", issue: "real photos missing", evidence: "placeholder", recommendation: "provide photos" }, { id: "overflow", severity: "high", category: "responsive", resolution: "code", issue: "overflow", evidence: "scroll width", recommendation: "fix width" }] })).toBe(false);
    expect(visualReviewHasOnlyAssetFindings({ findings: [] })).toBe(false);
  });
  it("blocks pending review even with a previous passing review and interactions", () => {
    const prototype = fixture();
    prototype.artifact!.visualReviewPending = { requestedAt: "now", reason: "待复评" };
    expect(prototypeApprovalReadiness(prototype)).toMatchObject({ status: "not-ready", code: "PROTOTYPE_VISUAL_REVIEW_PENDING" });
  });
  it("requires a runnable artifact", () => {
    expect(prototypeApprovalReadiness()).toMatchObject({ status: "not-ready", code: "PROTOTYPE_ARTIFACT_REQUIRED" });
  });
  it("rejects validation from a previous version", () => {
    const prototype = fixture();
    prototype.prototypeValidation!.version = 1;
    expect(prototypeApprovalReadiness(prototype)).toMatchObject({ code: "PROTOTYPE_INTERACTION_VALIDATION_REQUIRED" });
  });
  it("does not exempt legacy artifacts from interaction validation", () => {
    const prototype = fixture();
    delete prototype.artifact!.contractVersion;
    delete prototype.prototypeValidation;
    expect(prototypeApprovalReadiness(prototype)).toMatchObject({ code: "PROTOTYPE_INTERACTION_VALIDATION_REQUIRED" });
  });
  it("requires visual review evidence", () => {
    const prototype = fixture();
    delete prototype.artifact!.visualReview;
    expect(prototypeApprovalReadiness(prototype)).toMatchObject({ code: "PROTOTYPE_VISUAL_REVIEW_REQUIRED" });
  });
  it("rejects a failed subcheck even when the overall review passes", () => {
    const prototype = fixture();
    prototype.artifact!.visualReview!.checks.responsive.status = "failed";
    expect(prototypeApprovalReadiness(prototype)).toMatchObject({ code: "PROTOTYPE_VISUAL_REVIEW_FAILED" });
  });
  it.each(["blocker", "high"] as const)("blocks unresolved %s findings", severity => {
    const prototype = fixture();
    prototype.artifact!.visualReview!.findings = [{ id: "overflow", severity, category: "responsive", issue: "Mobile overflow", evidence: "Content exceeds width", recommendation: "Constrain grid" }];
    expect(prototypeApprovalReadiness(prototype)).toMatchObject({ code: "PROTOTYPE_VISUAL_FINDINGS_BLOCK_APPROVAL" });
  });
  it("allows attention with visible notice and passes a clean review", () => {
    const prototype = fixture();
    expect(prototypeApprovalReadiness(prototype)).toEqual({ status: "ready" });
    prototype.artifact!.visualReview!.overall = "attention";
    prototype.artifact!.visualReview!.issues = ["Spacing needs refinement"];
    expect(prototypeApprovalReadiness(prototype)).toMatchObject({ status: "ready", notice: expect.stringContaining("1 个关注项") });
  });
  it("labels an unspecified attention check as manual confirmation, including saved legacy reviews", () => {
    const prototype = fixture();
    const review = prototype.artifact!.visualReview!;
    review.overall = "attention";
    review.checks.responsive = { status: "attention", evidence: ["手机截图已检查"], issues: [] };
    review.manualConfirmation = { checkIds: ["responsive"], reason: "评审没有具体问题" };
    expect(visualReviewManualConfirmation(review)?.checkIds).toEqual(["responsive"]);
    expect(prototypeApprovalReadiness(prototype)).toMatchObject({ status: "ready", notice: expect.stringContaining("待人工核对") });
    delete review.manualConfirmation;
    review.issues = ["视觉评审将 responsive 标记为需关注，但未返回具体问题；需要人工确认后再决定是否修复。"];
    expect(visualReviewManualConfirmation(review)?.checkIds).toEqual(["responsive"]);
    expect(prototypeApprovalReadiness(prototype)).toMatchObject({ status: "ready", notice: expect.stringContaining("待人工核对") });
  });
  it("shows incomplete state screenshots as an evidence gap rather than a code finding", () => {
    const prototype = fixture();
    prototype.artifact!.visualReview!.overall = "attention";
    prototype.artifact!.visualReview!.stateEvidence = { expectedCount: 4, capturedCount: 3, missing: [{ stateId: "error", label: "错误", viewport: "mobile", reason: "截图失败" }] };
    expect(prototypeApprovalReadiness(prototype)).toMatchObject({ status: "ready", notice: expect.stringContaining("3/4") });
  });
  it("requires matching Brief v2 coverage before approval", () => {
    const prototype = fixture();
    prototype.artifact!.brief = {
      version: 2, snapshotId: "brief-coverage", createdAt: "2026-09-08T00:00:00Z", productType: "tool", audience: ["用户"], goal: "完成任务",
      pageMap: [{ id: "main", title: "主界面", purpose: "完成任务", route: "index.html" }], states: [{ id: "initial", label: "初始", description: "等待", required: true }],
      visualDirection: { principles: ["任务优先"], palette: ["中性"], typography: ["易读"], layout: ["主任务"], components: ["按钮"] }, acceptanceCriteria: ["任务可完成"],
      facts: ["产品类型：工具"], assumptions: [], modules: [{ id: "module-main", pageId: "main", title: "主界面", purpose: "完成任务" }], designSystem: { source: "project-derived", label: "项目视觉体系", tokenFiles: [] }, assetBindings: [], interactionRequirements: [{ id: "requirement-1", label: "完成任务" }], viewports: [{ id: "desktop", width: 1440, height: 900, acceptanceCriteria: ["可操作"] }, { id: "mobile", width: 390, height: 844, acceptanceCriteria: ["可操作"] }]
    };
    expect(prototypeApprovalReadiness(prototype)).toMatchObject({ code: "PROTOTYPE_BRIEF_COVERAGE_REQUIRED" });
    prototype.prototypeValidation!.coverage = { snapshotId: "brief-coverage", passed: false, requirements: [{ requirementId: "requirement-1", label: "完成任务", interactionIds: [], passed: false, message: "缺少对应交互场景" }], viewports: [] };
    expect(prototypeApprovalReadiness(prototype)).toMatchObject({ code: "PROTOTYPE_BRIEF_COVERAGE_REQUIRED", reason: expect.stringContaining("缺少对应交互场景") });
    prototype.prototypeValidation!.coverage = { snapshotId: "brief-coverage", passed: true, requirements: [{ requirementId: "requirement-1", label: "完成任务", interactionIds: ["complete"], passed: true, message: "通过" }], viewports: [{ viewport: "desktop", width: 1440, height: 900, interactionIds: ["complete"], passed: true, message: "通过" }, { viewport: "mobile", width: 390, height: 844, interactionIds: ["complete"], passed: true, message: "通过" }] };
    expect(prototypeApprovalReadiness(prototype)).toEqual({ status: "ready" });
  });
  it("blocks direct v1 approval when static Floor CSS rules fail, while exempting untouched starter stylesheets", () => {
    const prototype = fixture();
    prototype.version = 1;
    prototype.prototypeValidation!.version = 1;
    prototype.artifact!.files = [
      { path: "index.html", mimeType: "text/html", content: "<style>.card { transition: all 0.2s ease; }</style><h1>Prototype</h1>" }
    ];
    expect(prototypeApprovalReadiness(prototype)).toMatchObject({
      status: "not-ready",
      code: "PROTOTYPE_STATIC_FLOOR_FAILED",
      reason: expect.stringContaining("transition: all")
    });

    const starterCss = ".btn { transition: all 0.15s ease; }";
    prototype.artifact!.files = [
      { path: "index.html", mimeType: "text/html", content: "<link rel='stylesheet' href='shell.css'><h1>Prototype</h1>" },
      { path: "shell.css", mimeType: "text/css", content: starterCss }
    ];
    prototype.artifact!.generationContext = {
      selectedAt: "2026-09-08T00:00:00Z",
      starter: {
        id: "starter-1",
        source: "official",
        kind: "starter",
        label: "Starter",
        description: "Official starter",
        version: "1",
        files: [{ path: "shell.css", label: "shell.css", mimeType: "text/css", role: "template", size: starterCss.length, content: starterCss }]
      },
      assetPacks: []
    };
    expect(prototypeApprovalReadiness(prototype)).toEqual({ status: "ready" });
  });
});
