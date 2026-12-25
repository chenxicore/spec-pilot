import { describe, expect, it } from "vitest";
import type { Project, PrototypeArtifact, PrototypeInteractionResult, PrototypeValidationChecks } from "./types";
import { buildPrototypeBriefSnapshot } from "./prototypeBrief";
import { buildPrototypeValidationCoverage, prototypeContractCoverageIssues, prototypeJourneyRepairTargets } from "./prototypeCoverage";

function artifact(kind: Project["analysis"]["projectKind"]): PrototypeArtifact {
  const project: Project = {
    id: `project-${kind}`, name: kind, type: kind, summary: "完成核心任务", scope: ["核心流程"], missing: [], materials: [], createdAt: "2026-09-10T00:00:00.000Z",
    analysis: { projectKind: kind, projectType: kind, summary: "完成核心任务", coreLoop: ["开始", "提交", "查看结果"], users: ["用户"], scope: ["核心流程"], missing: [], questions: [], confidence: 1, source: { providerId: "test", providerName: "Test", createdAt: "2026-09-10T00:00:00.000Z" } }
  };
  const brief = buildPrototypeBriefSnapshot(project, { version: 1, productType: kind, audience: ["用户"], goal: "完成核心任务", pageMap: [{ id: "main", title: "主界面", purpose: "完成核心任务", route: "index.html" }], states: [{ id: "initial", label: "初始", description: "等待", required: true }], visualDirection: { principles: ["任务优先"], palette: ["中性"], typography: ["易读"], layout: ["主任务"], components: ["按钮"] }, acceptanceCriteria: ["流程可用"] }, undefined, "2026-09-10T00:00:00.000Z");
  return {
    kind: "html", contractVersion: 1, entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<main></main>" }], brief, generatedAt: "2026-09-10T00:00:00.000Z",
    interactions: brief.interactionRequirements.map((requirement, index) => ({ id: `scenario-${index + 1}`, label: requirement.label, description: requirement.label, requirementIds: [requirement.id], ...(index === 0 ? { stateId: "initial" } : {}), moduleIds: [brief.modules[0].id], fileDependencies: ["index.html"], steps: index === 0 ? [] : [{ action: "click" as const, selector: "#start" }], expected: { selector: "#result", text: "完成" } }))
  };
}

function evidenceFor(artifact: PrototypeArtifact): PrototypeInteractionResult[] {
  return (artifact.interactions || []).flatMap((interaction) => (["desktop", "mobile"] as const).map((viewport) => ({ interactionId: interaction.id, viewport, status: "passed" as const, message: "交互和断言通过" })));
}

const cleanChecks: PrototypeValidationChecks = { viewports: [
  { viewport: "desktop", width: 1440, height: 900, overflow: false, brokenImages: 0 },
  { viewport: "mobile", width: 390, height: 844, overflow: false, brokenImages: 0 }
] };

function scopedJourneys(): PrototypeArtifact {
  const current = artifact("saas");
  if (current.brief?.version !== 2) throw new Error("Expected v2 Brief");
  const ids = current.brief.interactionRequirements.map(item => item.id);
  current.brief.journeyCoverage = "required";
  current.brief.journeyRequirementIds = ids;
  const primary = current.interactions![0];
  primary.requirementIds = [...ids];
  primary.steps = ids.map((id, index) => ({ action: "click", selector: `#action-${index}`, expected: { selector: "#result", text: id } }));
  primary.journey = { goal: "完成主任务", outcome: "找到最终结果", checkpoints: ids.map((id, index) => ({ requirementId: id, step: index + 1 })) };
  const subflow = structuredClone(primary);
  subflow.id = "subflow";
  subflow.label = "局部操作";
  delete subflow.stateId;
  subflow.requirementIds = ids.slice(0, 2);
  subflow.steps = subflow.steps.slice(0, 2);
  subflow.journey!.checkpoints = subflow.journey!.checkpoints!.slice(0, 2);
  current.interactions!.push(subflow);
  return current;
}


describe("frozen primary-journey proof", () => {
  function withProof() {
    const current = scopedJourneys();
    if (current.brief?.version !== 2) throw new Error("expected frozen v2");
    current.brief.interactionRequirements.push({ id: "whole-route", label: "跨视口的完整主路径", proof: "primary-journey" });
    current.interactions![0].requirementIds!.push("whole-route");
    return current;
  }
  it("proves a whole route with the same real ordered operations, not a fabricated extra click", () => {
    const current = withProof();
    expect(prototypeContractCoverageIssues(current)).toEqual([]);
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), cleanChecks)?.passed).toBe(true);
    const ids = current.brief!.version === 2 ? current.brief!.journeyRequirementIds! : [];
    const repair = prototypeJourneyRepairTargets(current.interactions![0], ids, ["whole-route"]);
    expect(repair.missingCheckpointRequirementIds).toEqual([]);
    expect(repair.primaryJourneyRequirementIds).toEqual(["whole-route"]);
    expect(repair.checkpoints.map(x=>x.requirementId)).toEqual(ids);
  });
  it.each(["standalone", "one-viewport", "checkpoint", "missing-operation", "legacy"])("blocks %s as a replacement for a frozen complete-route proof", mode => {
    const current = withProof();
    const primary = current.interactions![0];
    if (mode === "standalone" || mode === "one-viewport") {
      primary.requirementIds = primary.requirementIds!.filter(id=>id !== "whole-route");
      const extra = structuredClone(primary); extra.id = "proof-claim"; extra.requirementIds!.push("whole-route");
      if (mode === "standalone") { delete extra.journey; extra.steps = [{ action: "click", selector: "#start" }]; }
      else extra.viewports = ["desktop"];
      current.interactions!.push(extra);
    }
    if (mode === "checkpoint") primary.journey!.checkpoints!.push({ requirementId: "whole-route", step: primary.steps.length });
    if (mode === "missing-operation") primary.journey!.checkpoints!.pop();
    if (mode === "legacy" && current.brief?.version === 2) delete current.brief.interactionRequirements.at(-1)!.proof;
    expect(prototypeContractCoverageIssues(current).length).toBeGreaterThan(0);
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), cleanChecks)?.passed).toBe(false);
  });
  it("requires current mobile browser and layout evidence for the whole-route requirement", () => {
    const current = withProof();
    const evidence = evidenceFor(current).filter(x=>!(x.interactionId === current.interactions![0].id && x.viewport === "mobile"));
    const result = buildPrototypeValidationCoverage(current, evidence, cleanChecks)!;
    expect(result.requirements.find(x=>x.requirementId === "whole-route")?.passed).toBe(false);
    expect(result.passed).toBe(false);
    const missingLayout = { viewports: cleanChecks.viewports.filter(x=>x.viewport !== "mobile") };
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), missingLayout)?.passed).toBe(false);
  });

  it("keeps primary-journey proof out of the checkpoint order", () => {
    const current = withProof();
    if (current.brief?.version !== 2) throw new Error("expected frozen v2");
    current.brief.journeyRequirementIds!.push("whole-route");
    expect(prototypeContractCoverageIssues(current).join(" ")).toContain("primary-journey proof");
  });

  it("requires a proof label to be attached to a real multi-operation journey", () => {
    const current = withProof();
    const primary = current.interactions![0];
    primary.requirementIds = ["whole-route"];
    primary.journey!.checkpoints = [];
    expect(prototypeContractCoverageIssues(current).join(" ")).toContain("完整主流程");
  });

  it.each([{ order: [] }, { order: ["single-operation"] }])("rejects proof without a frozen multi-operation order: $order", ({ order }) => {
    const current = withProof();
    if (current.brief?.version !== 2) throw new Error("expected frozen v2");
    current.brief.journeyRequirementIds = order;
    delete current.brief.journeyCoverage;
    expect(prototypeContractCoverageIssues(current).join(" ")).toContain("至少两个 operation");
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), cleanChecks)?.passed).toBe(false);
  });
});

describe("primary journeys and scoped business paths", () => {
  it("indexes every declared checkpoint including auxiliary requirements and missing concrete results without editing the contract", () => {
    const current = scopedJourneys();
    const primary = current.interactions![0];
    const ordered = current.brief!.version === 2 ? current.brief!.journeyRequirementIds! : [];
    primary.requirementIds!.push("extra-result");
    primary.steps[0].expected = { selector: "#result", hidden: false };
    primary.journey!.checkpoints![1].step = primary.journey!.checkpoints![0].step;
    const before = structuredClone(primary);
    const target = prototypeJourneyRepairTargets(primary, ordered);
    expect(target.declaredRequirementIds).toEqual(primary.requirementIds);
    expect(target.frozenPrimaryOrder).toEqual(ordered);
    expect(target.missingCheckpointRequirementIds).toEqual(["extra-result"]);
    expect(target.checkpoints[0]).toMatchObject({ step: 1, sharedStep: true, concreteResultMissing: true, expectedPath: "steps[0].expected" });
    expect(target.checkpoints[1]).toMatchObject({ step: 1, orderInvalid: true });
    expect(target.checkpoints.at(-1)).toMatchObject({ requirementId: "extra-result", step: null, operationMissing: true, expectedPath: null });
    expect(primary).toEqual(before);
    expect(prototypeContractCoverageIssues(current).join(" ")).toContain("缺少有序主流程检查点");
  });

  it("keeps long setup operations and read-only assertions without weakening ordered business checkpoints", () => {
    const current = scopedJourneys();
    const primary = current.interactions![0];
    const prefix = Array.from({ length: 30 }, (_, index) => ({ action: "input" as const, selector: "#setup", value: String(index) }));
    primary.steps.unshift(...prefix);
    primary.journey!.checkpoints!.forEach(point => point.step += prefix.length);
    primary.steps.push({ action: "assert", selector: "#result", expected: primary.expected });
    expect(prototypeContractCoverageIssues(current)).toEqual([]);
    const checkpoints = primary.journey!.checkpoints!;
    checkpoints[1].step = checkpoints[0].step;
    expect(prototypeContractCoverageIssues(current).join(" ")).toContain("严格递增");
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), cleanChecks)?.passed).toBe(false);
  });

  it("accepts a complete primary journey with a legitimate subflow without rewriting frozen inputs", () => {
    const current = scopedJourneys();
    const frozen = structuredClone(current);
    expect(prototypeContractCoverageIssues(current)).toEqual([]);
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), cleanChecks)?.passed).toBe(true);
    expect(current).toEqual(frozen);
  });

  it("accepts a separate branch with its own requirements outside the global primary route", () => {
    const current = scopedJourneys();
    if (current.brief?.version !== 2) throw new Error("Expected v2 Brief");
    const branchIds = ["branch-input", "branch-output"];
    current.brief.interactionRequirements.push(...branchIds.map(id => ({ id, label: id })));
    const branch = current.interactions!.at(-1)!;
    branch.requirementIds = [...branchIds].reverse(); // Mappings are a set; checkpoints carry order.
    branch.journey!.checkpoints = branchIds.map((id, index) => ({ requirementId: id, step: index + 1 }));
    expect(prototypeContractCoverageIssues(current)).toEqual([]);
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), cleanChecks)?.passed).toBe(true);
  });

  it("allows extra mapped operations in a primary route while preserving the canonical projection", () => {
    const current = scopedJourneys();
    if (current.brief?.version !== 2) throw new Error("Expected v2 Brief");
    current.brief.interactionRequirements.push({ id: "auxiliary", label: "补充操作" });
    const primary = current.interactions![0];
    primary.requirementIds!.push("auxiliary");
    primary.steps.splice(1, 0, { action: "click", selector: "#auxiliary", expected: { selector: "#result", text: "补充完成" } });
    primary.journey!.checkpoints!.forEach(item => { if (item.step > 1) item.step++; });
    primary.journey!.checkpoints!.splice(1, 0, { requirementId: "auxiliary", step: 2 });
    expect(prototypeContractCoverageIssues(current)).toEqual([]);
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), cleanChecks)?.passed).toBe(true);
  });

  it.each([true, false])("requires the full primary route on mobile even when journeyCoverage is %s", explicit => {
    const current = scopedJourneys();
    if (current.brief?.version !== 2) throw new Error("Expected v2 Brief");
    if (!explicit) delete current.brief.journeyCoverage;
    current.interactions![0].viewports = ["desktop"];
    const issues = prototypeContractCoverageIssues(current).join(" ");
    expect(issues).toContain("mobile 缺少完整主流程");
    expect(issues).not.toContain("desktop 缺少完整主流程");
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), cleanChecks)?.passed).toBe(false);
  });

  it("does not pool separate fragments into a complete primary journey", () => {
    const current = scopedJourneys();
    const primary = current.interactions![0];
    primary.requirementIds = primary.requirementIds!.slice(1);
    primary.steps = primary.steps.slice(1);
    primary.journey!.checkpoints = primary.journey!.checkpoints!.slice(1).map(item => ({ ...item, step: item.step - 1 }));
    const issues = prototypeContractCoverageIssues(current).join(" ");
    expect(issues).toContain("desktop 缺少完整主流程");
    expect(issues).toContain("mobile 缺少完整主流程");
  });

  it("requires every local declaration to have its own checkpoint even if other scenarios cover it", () => {
    const current = scopedJourneys();
    const subflow = current.interactions!.at(-1)!;
    subflow.requirementIds!.push(current.interactions![0].requirementIds![2]);
    expect(prototypeContractCoverageIssues(current).join(" ")).toContain("缺少有序主流程检查点");
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), cleanChecks)?.passed).toBe(false);
  });

  it("names every missing, duplicate and undeclared checkpoint with frozen labels without changing the contract", () => {
    const current = scopedJourneys();
    if (current.brief?.version !== 2) throw new Error("Expected v2 Brief");
    current.brief.interactionRequirements.push({ id: "extra-viewport", label: "窄视口访问和提交表单" });
    const primary = current.interactions![0];
    primary.requirementIds!.push("extra-viewport");
    const first = primary.journey!.checkpoints![0];
    primary.journey!.checkpoints!.push({ ...first }, { requirementId: "undeclared-X", step: 1 });
    const before = structuredClone(current);
    const issue = prototypeContractCoverageIssues(current).find(issue => issue.includes("缺少有序主流程检查点"))!;
    expect(issue).toContain("缺少：extra-viewport（窄视口访问和提交表单）");
    expect(issue).toContain(`重复：${first.requirementId}（${current.brief.interactionRequirements.find(r => r.id === first.requirementId)!.label}）`);
    expect(issue).toContain("未声明：undeclared-X");
    expect(current).toEqual(before);
  });

  it.each(["duplicate", "unknown", "unmapped", "intermediate", "terminal", "order"] as const)("blocks %s checkpoint defects despite a valid primary journey", defect => {
    const current = scopedJourneys();
    const subflow = current.interactions!.at(-1)!;
    const points = subflow.journey!.checkpoints!;
    if (defect === "duplicate") points[1].requirementId = points[0].requirementId;
    if (defect === "unknown") { points[1].requirementId = "not-in-brief"; subflow.requirementIds![1] = "not-in-brief"; }
    if (defect === "unmapped") points[1].requirementId = current.interactions![0].requirementIds![2];
    if (defect === "intermediate") delete subflow.steps[0].expected;
    if (defect === "terminal") subflow.steps.push({ action: "click", selector: "#unverified-later-operation" });
    if (defect === "order") {
      // Once a scene declares the whole primary route, its projection must retain frozen order.
      subflow.requirementIds = [...current.interactions![0].requirementIds!];
      subflow.steps = structuredClone(current.interactions![0].steps);
      subflow.journey!.checkpoints = [...subflow.requirementIds].reverse().map((id, index) => ({ requirementId: id, step: index + 1 }));
    }
    const issues = prototypeContractCoverageIssues(current);
    expect(issues.length).toBeGreaterThan(0);
    if (defect === "intermediate") {
      const scopedIssue = issues.find(issue => issue.includes("可核对的业务结果"))!;
      expect(scopedIssue).toContain("本场景需求范围");
      expect(scopedIssue).not.toContain(current.interactions![0].requirementIds![2]);
    }
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), cleanChecks)?.passed).toBe(false);
  });

  it("still requires browser evidence for each subflow at each applicable viewport", () => {
    const current = scopedJourneys();
    expect(prototypeContractCoverageIssues(current)).toEqual([]);
    const evidence = evidenceFor(current).filter(item => !(item.interactionId === "subflow" && item.viewport === "mobile"));
    const coverage = buildPrototypeValidationCoverage(current, evidence, cleanChecks)!;
    expect(coverage.passed).toBe(false);
    expect(coverage.viewports[1].passed).toBe(false);
    expect(coverage.requirements[0].passed).toBe(false);
  });
});

describe("prototype Brief coverage", () => {
  it("keeps read-only assertion indices but requires real journey operations and terminal checkpoints", () => {
    const current = artifact("saas");
    if (current.brief?.version !== 2) throw new Error("Expected v2 Brief");
    current.brief.journeyCoverage = "required";
    const ids = current.brief.interactionRequirements.map(item => item.id);
    current.brief.journeyRequirementIds = ids;
    const scenario = current.interactions![0];
    scenario.requirementIds = ids;
    scenario.steps = ids.flatMap((id, index) => [
      { action: "click" as const, selector: `#action-${index}`, expected: { selector: "#result", text: id } },
      { action: "assert" as const, selector: "#result", expected: { selector: "#result", text: id } }
    ]);
    scenario.journey = { goal: "Create", outcome: "Find", checkpoints: ids.map((id, index) => ({ requirementId: id, step: index * 2 + 1 })) };
    expect(prototypeContractCoverageIssues(current)).toEqual([]);
    scenario.journey.checkpoints![ids.length - 1].step++;
    expect(prototypeContractCoverageIssues(current).join(" ")).toContain("绑定真实业务操作");
    delete current.brief.journeyRequirementIds;
    scenario.steps = [scenario.steps[0], scenario.steps[1]];
    expect(prototypeContractCoverageIssues(current).join(" ")).toContain("缺少中间步骤断言");
    scenario.steps = scenario.steps.filter(step => step.action === "assert");
    expect(prototypeContractCoverageIssues(current).join(" ")).toContain("缺少中间步骤断言");
  });

  it("rejects a journey that stops before the ordered terminal action even when isolated requirements pass", () => {
    const current = artifact("saas");
    if (current.brief?.version !== 2) throw new Error("Expected v2 Brief");
    current.brief.journeyCoverage = "required";
    current.brief.journeyRequirementIds = current.brief.interactionRequirements.map(item => item.id);
    const scenario = current.interactions![0];
    scenario.journey = { goal: "完整操作", outcome: "保存成功" };
    scenario.requirementIds = current.brief.journeyRequirementIds;
    scenario.steps = [{ action: "click", selector: "#start", expected: { selector: "#result", text: "输入" } }, { action: "click", selector: "#save" }];
    expect(prototypeContractCoverageIssues(current).join(" ")).toContain("缺少有序主流程检查点");
    scenario.journey.checkpoints = current.brief.journeyRequirementIds.map((id, index) => ({ requirementId: id, step: index + 1 }));
    expect(prototypeContractCoverageIssues(current).join(" ")).toContain("真实步骤序号");
    scenario.steps[1].expected = { selector: "#result", text: "已保存" };
    scenario.steps.push({ action: "input", selector: "#query", value: "查询实际记录" });
    expect(prototypeContractCoverageIssues(current)).toEqual([]);
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), cleanChecks)?.passed).toBe(true);
    scenario.steps.push({ action: "click", selector: "#close" });
    expect(prototypeContractCoverageIssues(current).join(" ")).toContain("主流程末端检查点");
    scenario.steps.pop();
    scenario.journey.checkpoints[1].step = 1;
    expect(prototypeContractCoverageIssues(current).join(" ")).toContain("严格递增");
    scenario.journey.checkpoints[1].step = 2;
    scenario.steps[1].expected = { selector: "#result" };
    expect(prototypeContractCoverageIssues(current).join(" ")).toContain("第 2 步缺少可核对的业务结果");
    // This new requirement does not retroactively rewrite older frozen Briefs.
    delete current.brief.journeyRequirementIds;
    expect(prototypeContractCoverageIssues(current)).toEqual([]);
  });
  it("requires a continuous, checkpointed journey at every required viewport for new snapshots", () => {
    const current = artifact("saas");
    if (current.brief?.version !== 2) throw new Error("Expected v2 Brief");
    current.brief.journeyCoverage = "required";
    expect(prototypeContractCoverageIssues(current).join(" ")).toContain("desktop 缺少完整主流程");
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), cleanChecks)?.passed).toBe(false);
    const scenario = current.interactions![0];
    scenario.journey = { goal: "创建后查询", outcome: "找到创建结果" };
    scenario.steps = [
      { action: "click", selector: "#start", expected: { selector: "#result", text: "创建" } },
      { action: "click", selector: "#find" }
    ];
    expect(prototypeContractCoverageIssues(current)).toEqual([]);
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), cleanChecks)?.passed).toBe(true);
    scenario.steps[0].expected = undefined;
    expect(prototypeContractCoverageIssues(current).join(" ")).toContain("缺少中间步骤断言");
    scenario.viewports = ["desktop"];
    expect(prototypeContractCoverageIssues(current).join(" ")).toContain("mobile 缺少完整主流程");
  });
  it("reports every computable checkpoint defect without changing acceptance or the frozen contract", () => {
    const current = artifact("saas");
    if (current.brief?.version !== 2) throw new Error("Expected v2 Brief");
    const ids = current.brief.interactionRequirements.map(item => item.id);
    current.brief.journeyRequirementIds = ids;
    const scenario = current.interactions![0];
    scenario.requirementIds = ids.slice(0, 2);
    scenario.journey = { goal: "执行到输出", outcome: "核对输出", checkpoints: ids.map((id, index) => ({ requirementId: id, step: index + 1 })) };
    scenario.steps = [{ action: "click", selector: "#prepare" }, { action: "click", selector: "#transform" }, { action: "assert", selector: "#result", expected: { selector: "#result", text: "旧状态" } }, { action: "click", selector: "#find" }];
    scenario.expected = { selector: "#result" };
    const before = structuredClone(current);
    const issues = prototypeContractCoverageIssues(current);
    expect(issues).toEqual(expect.arrayContaining([
      expect.stringContaining("绑定真实业务操作"),
      expect.stringContaining("第 1 步缺少可核对的业务结果"),
      expect.stringContaining("第 2 步缺少可核对的业务结果"),
      expect.stringContaining("最后一个实际操作"),
      expect.stringContaining(`缺少需求映射：${ids[2]}`),
      expect.stringContaining("末端缺少可核对的最终业务结果")
    ]));
    expect(current).toEqual(before);
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), cleanChecks)?.passed).toBe(false);
  });

  it.each([0, -1, 1.5, 99, NaN])("reports invalid checkpoint %s and independent missing outcomes without unsafe indexing", step => {
    const current = artifact("saas");
    if (current.brief?.version !== 2) throw new Error("Expected v2 Brief");
    const ids = current.brief.interactionRequirements.map(item => item.id);
    current.brief.journeyRequirementIds = ids;
    const scenario = current.interactions![0];
    scenario.requirementIds = ids;
    scenario.steps = [{ action: "click", selector: "#prepare" }, { action: "click", selector: "#transform" }, { action: "click", selector: "#find" }];
    scenario.journey = { goal: "执行", outcome: "核对输出", checkpoints: ids.map((id, index) => ({ requirementId: id, step: index ? index + 1 : step })) };
    expect(prototypeContractCoverageIssues(current)).toEqual(expect.arrayContaining([
      expect.stringContaining("真实步骤序号"), expect.stringContaining("第 2 步缺少可核对的业务结果")
    ]));
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), cleanChecks)?.passed).toBe(false);
  });

  it("replays the provider-shaped duplicate checkpoint and missing intermediate assertion together", () => {
    const current = artifact("saas");
    if (current.brief?.version !== 2) throw new Error("Expected v2 Brief");
    const ids = ["PR-01", "PR-02", "PR-03", "PR-05", "PR-06", "PR-08"];
    current.brief.interactionRequirements = ids.map(id => ({ id, label: id }));
    current.brief.journeyRequirementIds = ids;
    const scenario = current.interactions![0];
    scenario.requirementIds = ids;
    scenario.steps = ids.map((id, index) => ({ action: "click" as const, selector: `#step-${index}`, ...(index === 1 ? {} : { expected: { selector: "#result", text: id } }) }));
    scenario.journey = { goal: "采购入库并查询", outcome: "核对查询结果", checkpoints: ids.map((id, index) => ({ requirementId: id, step: index === 1 ? 1 : index === 2 ? 2 : index + 1 })) };
    const issues = prototypeContractCoverageIssues(current).join(" ");
    expect(issues).toContain("严格递增");
    expect(issues).toContain("第 2 步缺少可核对的业务结果");
    expect(prototypeContractCoverageIssues(current)).toEqual(expect.arrayContaining([
      expect.stringContaining("严格递增"),
      expect.stringContaining("第 2 步缺少可核对的业务结果")
    ]));
  });

  it("honors explicit ordered checkpoints without imposing a new journey on older Briefs", () => {
    const current = artifact("saas");
    if (current.brief?.version !== 2) throw new Error("Expected v2 Brief");
    delete current.brief.journeyCoverage;
    const ids = current.brief.interactionRequirements.map(item => item.id);
    current.brief.journeyRequirementIds = ids;
    const scenario = current.interactions![0];
    scenario.requirementIds = ids;
    scenario.steps = ids.map((id, index) => ({ action: "click", selector: `#action-${index}`, expected: { selector: "#result", text: id } }));
    scenario.journey = { goal: "完成操作", outcome: "找到结果", checkpoints: ids.map((id, index) => ({ requirementId: id, step: index + 1 })) };
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), cleanChecks)?.passed).toBe(true);
    scenario.journey.checkpoints![1].step = 1;
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), cleanChecks)?.passed).toBe(false);
    delete current.brief.journeyRequirementIds;
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), cleanChecks)?.passed).toBe(true);
  });

  it.each(["website", "saas", "existing-project"] as const)("proves all requirements and viewports for %s", (kind) => {
    const current = artifact(kind);
    expect(prototypeContractCoverageIssues(current)).toEqual([]);
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), cleanChecks)).toMatchObject({ passed: true, requirements: [{ passed: true }, { passed: true }, { passed: true }], viewports: [{ viewport: "desktop", passed: true }, { viewport: "mobile", passed: true }] });
  });

  it("reports missing requirement mappings before browser validation", () => {
    const current = artifact("saas");
    current.interactions![0].requirementIds = undefined;
    expect(prototypeContractCoverageIssues(current)).toEqual(expect.arrayContaining([expect.stringContaining("requirement-1"), expect.stringContaining("缺少有效的 Brief requirement 映射")]));
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), cleanChecks)?.requirements[0]).toMatchObject({ passed: false, interactionIds: [], message: "缺少对应交互场景" });
  });

  it("blocks a required state without its own executable scenario and requires per-viewport evidence", () => {
    const current = artifact("website");
    current.brief!.states.push({ id: "loading", label: "发送中", description: "显示进度", required: true });
    expect(prototypeContractCoverageIssues(current)).toEqual([expect.stringContaining("loading")]);
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), cleanChecks)).toMatchObject({ passed: false, states: [{ requirementId: "initial", passed: true }, { requirementId: "loading", passed: false }] });
    current.interactions!.push({ id: "loading-scenario", label: "发送中", description: "提交期间", requirementIds: ["requirement-2"], stateId: "loading", moduleIds: ["module-main"], fileDependencies: ["index.html"], steps: [{ action: "click", selector: "#submit" }], expected: { selector: "#sending", text: "正在发送" } });
    expect(prototypeContractCoverageIssues(current)).toEqual([]);
    const desktopOnly = [...evidenceFor(current).filter((item) => item.interactionId !== "loading-scenario"), { interactionId: "loading-scenario", viewport: "desktop" as const, status: "passed" as const, message: "通过" }];
    expect(buildPrototypeValidationCoverage(current, desktopOnly, cleanChecks)?.states?.[1]).toMatchObject({ passed: false, message: "状态场景缺少通过的逐视口证据" });
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), cleanChecks)?.states?.[1]).toMatchObject({ passed: true });
  });

  it("keeps legacy Brief snapshots readable but validates any explicit state ID", () => {
    const current = artifact("saas");
    delete (current.brief as Extract<PrototypeArtifact["brief"], { version: 2 }>).stateCoverage;
    current.interactions![0].stateId = undefined;
    current.interactions![0].steps = [{ action: "click", selector: "#start" }];
    expect(prototypeContractCoverageIssues(current)).toEqual([]);
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), cleanChecks)?.states).toBeUndefined();
    current.interactions![0].stateId = "unknown";
    expect(prototypeContractCoverageIssues(current)).toEqual(expect.arrayContaining([expect.stringContaining("unknown"), expect.stringContaining("initial")]));
    current.interactions![0].stateId = "initial";
    current.interactions![0].requirementIds = undefined;
    expect(prototypeContractCoverageIssues(current)).toEqual(expect.arrayContaining([expect.stringContaining("缺少有效的 Brief requirement 映射")]));
  });

  it("fails separately for missing mobile evidence and broken desktop layout", () => {
    const current = artifact("existing-project");
    const desktopOnly = evidenceFor(current).filter((result) => result.viewport === "desktop");
    const missingMobile = buildPrototypeValidationCoverage(current, desktopOnly, cleanChecks)!;
    expect(missingMobile.passed).toBe(false);
    expect(missingMobile.viewports.find((item) => item.viewport === "mobile")).toMatchObject({ passed: false, message: "缺少该视口的交互通过证据" });
    const overflow = buildPrototypeValidationCoverage(current, evidenceFor(current), { viewports: cleanChecks.viewports.map((item) => item.viewport === "desktop" ? { ...item, overflow: true } : item) })!;
    expect(overflow.viewports[0]).toMatchObject({ passed: false, message: "布局存在溢出或坏图" });
  });

  it("merges partial per-interaction layout evidence across records", () => {
    const current = artifact("saas");
    const ids = current.interactions!.map((interaction) => interaction.id);
    const partialChecks: PrototypeValidationChecks = { viewports: [
      { viewport: "desktop", width: 1440, height: 900, overflow: false, brokenImages: 0, interactionIds: ids.slice(0, 2) },
      { viewport: "desktop", width: 1440, height: 900, overflow: false, brokenImages: 0, interactionIds: ids.slice(2) },
      { viewport: "mobile", width: 390, height: 844, overflow: false, brokenImages: 0, interactionIds: ids.slice(0, 2) },
      { viewport: "mobile", width: 390, height: 844, overflow: false, brokenImages: 0, interactionIds: ids.slice(2) }
    ] };
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), partialChecks)).toMatchObject({ passed: true, viewports: [{ viewport: "desktop", passed: true }, { viewport: "mobile", passed: true }] });
    const missing = structuredClone(partialChecks);
    missing.viewports = missing.viewports.filter((viewport) => !(viewport.viewport === "mobile" && viewport.interactionIds?.includes(ids[2])));
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), missing)?.viewports.find((item) => item.viewport === "mobile")).toMatchObject({ passed: false, message: "布局检查未覆盖该视口的全部核心交互" });
    const overflow = structuredClone(partialChecks);
    overflow.viewports[0].overflow = true;
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), overflow)?.viewports.find((item) => item.viewport === "desktop")).toMatchObject({ passed: false, message: "布局存在溢出或坏图" });
  });

  it("does not treat an explicit empty interaction list as legacy full-layout evidence", () => {
    const current = artifact("saas");
    const checks: PrototypeValidationChecks = { viewports: [
      { viewport: "desktop", width: 1440, height: 900, overflow: false, brokenImages: 0, interactionIds: [] },
      { viewport: "mobile", width: 390, height: 844, overflow: false, brokenImages: 0 }
    ] };
    expect(buildPrototypeValidationCoverage(current, evidenceFor(current), checks)?.viewports[0]).toMatchObject({ passed: false, message: "布局检查未覆盖该视口的全部核心交互" });
  });
});
