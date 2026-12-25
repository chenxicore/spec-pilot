import { describe, expect, it } from "vitest";
import type { Project, PrototypeArtifact, PrototypeBrief, PrototypeRequirementAssessment, PrototypeVisualReview } from "../domain/project/types";
import { applyPrototypeSemanticReview, prototypeRequirementAssessmentsSchema, prototypeSemanticReviewIssues } from "./prototypeSemanticReview";
import { finalizePrototypeVisualReview, prototypeVisualRepairPrompt, prototypeVisualReviewPrompt, visualReviewNeedsAutomaticRepair } from "./providerRuntime";

function artifact(label = "提交采购记录"): PrototypeArtifact {
  return {
    kind: "html", contractVersion: 1, entryPath: "index.html", generatedAt: "now",
    brief: { version: 2, interactionRequirements: [{ id: "R1", label, proof: "operation" }], modules: [] } as unknown as PrototypeBrief,
    files: [{ path: "index.html", mimeType: "text/html", content: '<button id="open">查看旧记录</button>' }, { path: "app.js", mimeType: "text/javascript", content: 'open.onclick = () => { result.textContent = "existing"; };' }],
    interactions: [{ id: "open", label: "打开", description: "查看", requirementIds: ["R1"], steps: [{ action: "click", selector: "#open" }], expected: { selector: "#result", text: "existing" } }]
  };
}
const check = { status: "passed" as const, evidence: ["current screenshot"], issues: [] };
function review(): Pick<PrototypeVisualReview, "overall" | "checks" | "findings" | "issues" | "recommendations"> {
  return { overall: "passed", checks: { hierarchy: check, productFit: check, completeness: check, responsive: check }, findings: [], issues: [], recommendations: [] };
}
function assessment(status: PrototypeRequirementAssessment["status"] = "matched"): PrototypeRequirementAssessment {
  return { requirementId: "R1", status, interactionIds: ["open"], evidence: "app.js 的 open.onclick 只显示已有记录", ...(status === "mismatched" ? { recommendation: "实现表单校验与创建结果，再同步契约断言" } : {}) };
}

describe("requirement-to-behavior review", () => {
  it("hands model reviewers full JS behavior and frozen interaction mappings without modifying inputs", () => {
    const candidate = artifact();
    candidate.interactions![0].journey = { goal: "提交", outcome: "结果", checkpoints: [{ requirementId: "R1", step: 1 }] };
    const before = JSON.stringify(candidate);
    const prompt = prototypeVisualReviewPrompt({ name: "后台" } as Project, candidate as any, []);
    expect(prompt).toContain(JSON.stringify(candidate.interactions));
    expect(prompt).toContain(JSON.stringify(candidate.files[1].content));
    expect(prompt).toContain('"interactionRequirements":[{"id":"R1","label":"提交采购记录"');
    expect(prompt).toContain("不要求真实后端、数据库或生产认证");
    expect(prompt).toContain("mismatched");
    expect(JSON.stringify(candidate)).toBe(before);
    const cliPrompt = prototypeVisualReviewPrompt({ name: "后台" } as Project, candidate as any, [], false);
    expect(cliPrompt).toContain(JSON.stringify(candidate.interactions));
    expect(cliPrompt).toContain("直接读取截图路径和 artifact/ 文件");
    expect(cliPrompt).not.toContain(JSON.stringify(candidate.files[1].content));
  });

  it.each([
    ["missing", undefined, "遗漏需求 R1"],
    ["duplicate", [assessment(), assessment()], "重复需求 R1"],
    ["unknown requirement", [{ ...assessment(), requirementId: "R2" }], "未知需求 R2"],
    ["unknown interaction", [{ ...assessment(), interactionIds: ["invented"] }], "未知交互 invented"],
    ["missing operation", [{ ...assessment(), interactionIds: [] }], "缺少对应交互"],
    ["missing repair", [{ ...assessment("mismatched"), recommendation: undefined }], "缺少修复建议"]
  ])("rejects %s review coverage", (_name, items, expected) => {
    expect(prototypeSemanticReviewIssues(artifact(), items as PrototypeRequirementAssessment[] | undefined).join("；")).toContain(expected);
  });

  it("rejects unrelated and duplicate interactions but accepts a real checkpoint binding", () => {
    const candidate = artifact(); candidate.interactions![0].requirementIds = ["R-other"];
    expect(prototypeSemanticReviewIssues(candidate, [assessment()]).join("；")).toContain("未关联需求 R1");
    candidate.interactions![0].journey = { goal: "开始", outcome: "完成", checkpoints: [{ requirementId: "R1", step: 1 }] };
    expect(prototypeSemanticReviewIssues(candidate, [assessment()])).toEqual([]);
    expect(prototypeSemanticReviewIssues(candidate, [{ ...assessment(), interactionIds: ["open", "open"] }]).join("；")).toContain("重复交互");
  });

  it("requires a separate semantic disposition for a whole-route proof", () => {
    const candidate = artifact();
    if (candidate.brief?.version !== 2) throw Error("fixture");
    candidate.brief.interactionRequirements.push({ id: "P", label: "连续完整路线", proof: "primary-journey" });
    expect(prototypeSemanticReviewIssues(candidate, [assessment()])).toContain("遗漏需求 P");
  });

  it.each(["提交采购记录", "将输入文本转换为摘要"])("blocks wrong behavior for %s and forwards executable repair context", label => {
    const candidate = artifact(label); const before = JSON.stringify(candidate);
    const items = [assessment("mismatched")];
    expect(prototypeSemanticReviewIssues(candidate, items)).toEqual([]);
    const result = applyPrototypeSemanticReview(review(), candidate, items);
    expect(result).toMatchObject({ overall: "failed", checks: { completeness: { status: "failed" } }, requirementAssessments: items, findings: [{ id: "semantic-R1", resolution: "code", requirementIds: ["R1"] }] });
    expect(visualReviewNeedsAutomaticRepair(result)).toBe(true);
    const repair = prototypeVisualRepairPrompt(result as PrototypeVisualReview, candidate);
    expect(repair).toContain('"requirementIds":["R1"]');
    expect(repair).toContain("只补齐该需求的真实行为");
    expect(JSON.stringify(candidate)).toBe(before);
  });

  it("keeps unverified evidence pending without inventing a code defect or auto repair", () => {
    const items = [{ ...assessment("unverified"), interactionIds: [] }];
    expect(prototypeSemanticReviewIssues(artifact(), items)).toEqual([]);
    const result = applyPrototypeSemanticReview(review(), artifact(), items);
    expect(result).toMatchObject({ overall: "attention", checks: { completeness: { status: "attention" } }, findings: [] });
    expect(result.recommendations.join()).toContain("补充 R1");
    expect(visualReviewNeedsAutomaticRepair(result)).toBe(false);
  });

  it("retains a current mismatch even when an old finding is marked resolved", () => {
    const negative = applyPrototypeSemanticReview(review(), artifact(), [assessment("mismatched")]);
    const finalized = finalizePrototypeVisualReview({ ...review(), evidence: [], findings: [], findingAssessments: [{ findingId: "semantic-R1", status: "resolved", evidence: "new label" }] }, negative.findings);
    expect(applyPrototypeSemanticReview(finalized, artifact(), [assessment("mismatched")]).overall).toBe("failed");
  });

  it("reuses an actionable completeness finding and bounds generated finding fields", () => {
    const candidate = artifact();
    const current = { ...review(), findings: [{ id: "provider-finding", severity: "high" as const, category: "completeness" as const, resolution: "code" as const, requirementIds: ["R1"], issue: "缺少创建行为", evidence: "app.js only opens existing", recommendation: "实现创建" }] };
    expect(applyPrototypeSemanticReview(current, candidate, [assessment("mismatched")]).findings).toEqual(current.findings);
    const items = [{ ...assessment("mismatched"), evidence: "x".repeat(1200) }];
    const result = applyPrototypeSemanticReview(review(), candidate, items);
    expect(result.findings![0].evidence).toHaveLength(600);
    expect(result.requirementAssessments![0].evidence).toHaveLength(1200);
  });

  it("preserves a complete matched review without weakening other failed checks", () => {
    const items = [assessment()];
    expect(applyPrototypeSemanticReview(review(), artifact(), items).overall).toBe("passed");
    const failed = { ...review(), overall: "failed" as const };
    expect(applyPrototypeSemanticReview(failed, artifact(), items).overall).toBe("failed");
  });

  it("keeps legacy reviews readable and rejects malformed assessments instead of inventing conclusions", () => {
    const candidate = artifact(); candidate.brief = undefined;
    expect(prototypeSemanticReviewIssues(candidate)).toEqual([]);
    expect(applyPrototypeSemanticReview(review(), candidate)).toEqual(review());
    expect(prototypeRequirementAssessmentsSchema.safeParse([{ ...assessment(), status: "passed" }]).success).toBe(false);
    expect(prototypeRequirementAssessmentsSchema.safeParse([{ ...assessment(), evidence: " " }]).success).toBe(false);
    expect(prototypeRequirementAssessmentsSchema.safeParse([assessment()]).success).toBe(true);
  });
});
