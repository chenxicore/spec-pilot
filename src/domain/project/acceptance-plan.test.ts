import { describe, expect, it } from "vitest";
import { acceptancePlanEvidenceMatrix, acceptancePlanIssues, deliveryRequirementSources, freezeAcceptancePlan, frozenAcceptancePlanIssues, plannedAcceptanceSchema, primaryJourneyOwnershipGaps, planningJourneyOwnershipGaps } from "./acceptance-plan";
import { buildPrototypeBriefSnapshot } from "./prototypeBrief";
import { buildPrototypeValidationCoverage, prototypeContractCoverageIssues } from "./prototypeCoverage";
import type { DeliveryAcceptancePlan, Project, PrototypeArtifact, PrototypeBrief } from "./types";

const project = {
  id: "ownership", name: "库存后台", type: "saas", summary: "采购处理与运行维护", scope: ["登录", "创建并查询采购记录", "持久化、备份恢复及健康检查", "out: 在线支付"], missing: ["生产恢复目标"], materials: [], createdAt: "2026-11-01",
  analysis: { projectKind: "saas", projectType: "后台", summary: "采购处理与运行维护", coreLoop: ["登录", "创建记录 → 查询结果", "备份恢复和健康检查"], users: ["操作员"], scope: [], missing: [], questions: [], confidence: 1, source: { providerId: "test", providerName: "Test", createdAt: "2026-11-01" }, deliveryProfile: { capabilities: ["ui", "http-api"], outcome: "delivery", outOfScope: ["在线支付"] } }
} satisfies Project;
const taskLines = [
  "T01 独立登录｜上下文：读取项目资料｜验收：登录反馈符合角色边界｜验证：pnpm test；浏览器登录验证｜回滚：保留旧版登录入口与验证记录",
  "T02 采购工作流｜上下文：读取项目资料｜验收：创建采购记录后可查询｜验证：pnpm test；浏览器新建并检索｜回滚：恢复原采购模块",
  "T03 运行维护｜上下文：读取项目资料｜验收：真实存储重启后保持且备份可恢复｜验证：pnpm test；API健康与数据库恢复检查｜回滚：保留恢复前数据库副本"
];
const brief: PrototypeBrief = { version: 1, productType: "后台", audience: ["操作员"], goal: "创建并查询采购", pageMap: [{ id: "main", title: "采购", purpose: "处理采购", route: "index.html" }], states: [{ id: "initial", label: "初始", description: "可开始", required: false }], visualDirection: { principles: ["任务优先"], palette: ["中性"], typography: ["可读"], layout: ["工作区"], components: ["表单"] }, acceptanceCriteria: ["采购可创建并查询"] };
function planFor(source: Project = project): DeliveryAcceptancePlan {
  return {
    sources: deliveryRequirementSources(source), taskBindings: taskLines.map((criterion, index) => ({ taskId: `T0${index + 1}`, criterion })),
    prototypeRequirements: [{ id: "login", label: "登录反馈" }, { id: "create", label: "创建记录" }, { id: "query", label: "查询记录" }], journeyRequirementIds: ["create", "query"],
    assignments: deliveryRequirementSources(source).filter(item => item.required).map(item => {
      const login = ["scope-1", "core-1-1"].includes(item.id);
      const operations = ["scope-3", "core-3-1"].includes(item.id);
      const ids = operations ? [] : login ? ["login"] : item.id === "core-2-1" ? ["create"] : item.id === "core-2-2" ? ["query"] : ["create", "query"];
      return { sourceId: item.id, prototypeRequirementIds: ids, ...(!ids.length ? { prototypeExclusionReason: "运行维护依赖真实服务和数据，不以模拟页面作为实现证据" } : {}), implementation: [{ taskId: operations ? "T03" : login ? "T01" : "T02", evidenceKinds: operations ? ["test", "api", "database"] : ["test", "browser"] }] };
    })
  };
}

describe("explicit delivery acceptance ownership", () => {
  function journeyProofPlan() {
    const plan = planFor();
    plan.prototypeRequirements.push({ id: "complete-route", label: "桌面手机完整录入查询", proof: "primary-journey" });
    plan.assignments.find(item => item.sourceId === "scope-2")!.prototypeRequirementIds.push("complete-route");
    return plan;
  }

  it("parses and freezes explicit primary-journey proof without altering legacy requirements", () => {
    const plan = journeyProofPlan();
    const { sources: _sources, taskBindings: _bindings, ...draft } = plan;
    expect(plannedAcceptanceSchema.safeParse(draft).success).toBe(true);
    expect(acceptancePlanIssues(project, plan, taskLines)).toEqual([]);
    const frozen = freezeAcceptancePlan(project, plan, taskLines);
    const next = buildPrototypeBriefSnapshot(project, { ...brief, acceptancePlan: frozen });
    expect(next.interactionRequirements.at(-1)?.proof).toBe("primary-journey");
    expect(next.interactionRequirements[0]).not.toHaveProperty("proof");
    const legacy = buildPrototypeBriefSnapshot(project, { ...brief, acceptancePlan: planFor() });
    expect(next.snapshotId).not.toBe(legacy.snapshotId);
    expect(planFor().prototypeRequirements.every(item => item.proof === undefined)).toBe(true);
  });

  it.each(["no-route", "proof-in-route", "proof-only-source", "partial-route-source", "second-unbound-source"])("blocks invalid primary-journey intent: %s", mode => {
    const plan = journeyProofPlan();
    if (mode === "no-route") { plan.journeyRequirementIds = []; plan.journeyExclusionReason = "单个独立功能，无连续业务路径"; }
    if (mode === "proof-in-route") plan.journeyRequirementIds.push("complete-route");
    if (mode === "proof-only-source") plan.assignments.find(item => item.sourceId === "scope-2")!.prototypeRequirementIds = ["complete-route"];
    if (mode === "partial-route-source") plan.assignments.find(item => item.sourceId === "scope-2")!.prototypeRequirementIds = ["complete-route", "create"];
    if (mode === "second-unbound-source") plan.assignments.find(item => item.sourceId === "scope-1")!.prototypeRequirementIds.push("complete-route");
    expect(acceptancePlanIssues(project, plan, taskLines).join(" ")).toContain("流程级证明");
    expect(() => freezeAcceptancePlan(project, plan, taskLines)).toThrow(/流程级证明/);
  });

  it("identifies each incomplete owner and its exact missing operations without changing the plan", () => {
    const plan = journeyProofPlan();
    plan.assignments.find(item => item.sourceId === "scope-2")!.prototypeRequirementIds = ["complete-route", "create"];
    plan.assignments.find(item => item.sourceId === "scope-1")!.prototypeRequirementIds.push("complete-route");
    const before = structuredClone(plan);
    expect(primaryJourneyOwnershipGaps(plan)).toEqual([
      { proofId: "complete-route", sourceId: "scope-1", currentRequirementIds: ["login", "complete-route"], orderedOperationIds: ["create", "query"], missingOperationIds: ["create", "query"] },
      { proofId: "complete-route", sourceId: "scope-2", currentRequirementIds: ["complete-route", "create"], orderedOperationIds: ["create", "query"], missingOperationIds: ["query"] }
    ]);
    const detail = acceptancePlanIssues(project, plan, taskLines).join("；");
    expect(detail).toContain('scope-2「创建并查询采购记录」');
    expect(detail).toContain("缺少操作=[query]");
    expect(plan).toEqual(before);
    delete (plan.assignments[0] as Partial<typeof plan.assignments[number]>).implementation;
    expect(planningJourneyOwnershipGaps({ acceptancePlan: plan })).toHaveLength(2);
    expect(planningJourneyOwnershipGaps({ acceptancePlan: { prototypeRequirements: "malformed" } })).toEqual([]);
    expect(planningJourneyOwnershipGaps(null)).toEqual([]);
  });

  it("keeps every source and boundary, including repeated scope labels and arrow steps", () => {
    const source = structuredClone(project); source.scope.push(source.scope[0]);
    const sources = deliveryRequirementSources(source);
    expect(sources).toHaveLength(9);
    expect(sources.filter(item => item.label === "登录")).toHaveLength(3);
    expect(sources.find(item => item.id === "scope-4")).toMatchObject({ label: "out: 在线支付", required: false });
    expect(sources.find(item => item.id === "core-2-2")?.label).toBe("查询结果");
    expect(deliveryRequirementSources({ ...source, scope: Array(520).fill("同一需求") })).toHaveLength(524);
  });
  it("freezes all SaaS scope without forcing login and real operations into the procurement journey", () => {
    const plan = planFor();
    expect(acceptancePlanIssues(project, plan, taskLines)).toEqual([]);
    const snapshot = buildPrototypeBriefSnapshot(project, { ...brief, acceptancePlan: plan }, undefined, "2026-11-01T00:00:00.000Z", true);
    expect(snapshot.interactionRequirements).toEqual(plan.prototypeRequirements);
    expect(snapshot.journeyRequirementIds).toEqual(["create", "query"]);
    expect(snapshot.acceptancePlan).toEqual(plan);
    expect(snapshot.acceptancePlan?.assignments.find(item => item.sourceId === "scope-3")?.implementation).toEqual([{ taskId: "T03", evidenceKinds: ["test", "api", "database"] }]);
  });
  it.each([
    ["missing source", (plan: DeliveryAcceptancePlan) => { plan.assignments.pop(); }, "缺少验收归属"],
    ["duplicate source", (plan: DeliveryAcceptancePlan) => { plan.assignments.push(plan.assignments[0]); }, "重复源需求"],
    ["unknown source", (plan: DeliveryAcceptancePlan) => { plan.assignments[0].sourceId = "missing"; }, "未知"],
    ["excluded scope", (plan: DeliveryAcceptancePlan) => { plan.assignments[0].sourceId = "scope-4"; }, "排除范围"],
    ["unknown UI", (plan: DeliveryAcceptancePlan) => { plan.assignments[0].prototypeRequirementIds = ["missing"]; }, "原型映射"],
    ["missing reason", (plan: DeliveryAcceptancePlan) => { delete plan.assignments[2].prototypeExclusionReason; }, "不适用原因"],
    ["missing implementation", (plan: DeliveryAcceptancePlan) => { plan.assignments[2].implementation = []; }, "须有任务"],
    ["unknown task", (plan: DeliveryAcceptancePlan) => { plan.assignments[2].implementation[0].taskId = "T99"; }, "不存在的实施任务"],
    ["screenshot only", (plan: DeliveryAcceptancePlan) => { plan.assignments[2].implementation[0].evidenceKinds = ["page"]; }, "包含test"],
    ["fake journey", (plan: DeliveryAcceptancePlan) => { plan.journeyRequirementIds = ["create", "operations"]; }, "主流程包含"],
    ["erased journey", (plan: DeliveryAcceptancePlan) => { plan.journeyRequirementIds = []; }, "有序主流程"],
    ["orphaned requirement", (plan: DeliveryAcceptancePlan) => { plan.prototypeRequirements.push({ id: "orphan", label: "无来源" }); }, "没有源需求"]
  ] as const)("blocks %s", (_label, change, issue) => {
    const plan = planFor(); change(plan);
    expect(acceptancePlanIssues(project, plan, taskLines).join("；")).toContain(issue);
  });
  it("adds real data/API obligations to the existing matrix instead of letting test/build alone satisfy them", () => {
    const matrix = acceptancePlanEvidenceMatrix(planFor(), taskLines, [{ criterion: taskLines[2], evidenceKinds: ["test", "build"] }]);
    expect(matrix[2].evidenceKinds).toEqual(["test", "build", "api", "database"]);
    expect(matrix[0].evidenceKinds).toEqual(["test", "browser"]);
  });
  it("detects changed sources, reordered tasks and edited T01 meaning without rewriting the frozen plan", () => {
    const plan = freezeAcceptancePlan(project, planFor(), taskLines);
    const before = structuredClone(plan);
    expect(frozenAcceptancePlanIssues(project, plan)).toEqual([]);
    expect(frozenAcceptancePlanIssues({ ...project, scope: [...project.scope, "新增范围"] }, plan).join()).toContain("源需求已变化");
    expect(frozenAcceptancePlanIssues(project, plan, [taskLines[1], taskLines[0], taskLines[2]]).join()).toContain("任务正文已变化");
    expect(frozenAcceptancePlanIssues(project, plan, [taskLines[0].replace("登录反馈", "删除账户"), ...taskLines.slice(1)]).join()).toContain("任务正文已变化");
    expect(plan).toEqual(before);
  });
  it("allows a single-step tool and keeps implementation deferred for prototype-only goals", () => {
    const source = structuredClone(project) as Project; source.scope = ["复制转换结果"]; source.analysis.coreLoop = ["复制结果"]; source.analysis.deliveryProfile = { capabilities: ["ui"], outcome: "prototype", outOfScope: [] };
    const plan: DeliveryAcceptancePlan = { sources: deliveryRequirementSources(source), taskBindings: [], prototypeRequirements: [{ id: "copy", label: "复制转换结果" }], journeyRequirementIds: [], assignments: deliveryRequirementSources(source).map(item => ({ sourceId: item.id, prototypeRequirementIds: ["copy"], implementation: [], implementationDeferredReason: "本轮只验收原型的约定模拟行为，后续实现单独立项" })) };
    expect(acceptancePlanIssues(source, plan, [])).toEqual([]);
    const snapshot = buildPrototypeBriefSnapshot(source, { ...brief, acceptancePlan: plan }, undefined, undefined, true);
    expect(snapshot.journeyCoverage).toBeUndefined();
    expect(snapshot.interactionRequirements).toEqual(plan.prototypeRequirements);
  });
  it("keeps a backend project free of page contracts while requiring real implementation evidence for every source", () => {
    const source = structuredClone(project) as Project; source.scope = ["记录存储", "备份恢复", "out: UI"]; source.analysis.coreLoop = ["写入→重启读取"]; source.analysis.deliveryProfile = { capabilities: ["library"], outcome: "delivery", outOfScope: ["UI"] };
    const plan: DeliveryAcceptancePlan = { sources: deliveryRequirementSources(source), taskBindings: [{ taskId: "T03", criterion: taskLines[2] }], prototypeRequirements: [], journeyRequirementIds: [], assignments: deliveryRequirementSources(source).filter(item => item.required).map(item => ({ sourceId: item.id, prototypeRequirementIds: [], prototypeExclusionReason: "无页面项目，通过真实模块调用和存储测试验收", implementation: [{ taskId: "T03", evidenceKinds: ["test", "database"] }] })) };
    expect(acceptancePlanIssues(source, plan, [taskLines[2]])).toEqual([]);
    plan.assignments[0].implementation[0].evidenceKinds.push("browser");
    expect(acceptancePlanIssues(source, plan, [taskLines[2]]).join()).toContain("与项目能力冲突");
  });
  it("requires independent UI requirements even when the selected main journey is covered", () => {
    const plan = planFor();
    const snapshot = buildPrototypeBriefSnapshot(project, { ...brief, acceptancePlan: plan });
    const artifact: PrototypeArtifact = { kind: "html", entryPath: "index.html", generatedAt: "2026-11-01", brief: snapshot, files: [{ path: "index.html", mimeType: "text/html", content: "<button id='create'>创建</button><button id='query'>查询</button>" }], interactions: [{ id: "flow", label: "采购主流程", description: "新建并检索", requirementIds: ["create", "query"], fileDependencies: ["index.html"], journey: { goal: "采购", outcome: "可检索", checkpoints: [{ requirementId: "create", step: 1 }, { requirementId: "query", step: 2 }] }, steps: [{ action: "click", selector: "#create", expected: { selector: "#result", text: "已保存" } }, { action: "click", selector: "#query" }], expected: { selector: "#result", text: "找到记录" } }] };
    const issues = prototypeContractCoverageIssues(artifact);
    expect(issues.join()).toContain("登录反馈");
    expect(issues.join()).not.toContain("有序主流程检查点");
    delete snapshot.journeyCoverage;
    expect(prototypeContractCoverageIssues(artifact).join()).toContain("主流程门禁与验收归属不一致");
    snapshot.journeyRequirementIds = ["login", "create", "query"];
    expect(prototypeContractCoverageIssues(artifact).join()).toContain("验收归属不一致");
  });
  it("does not glue independent one-step tools into a fake journey, but keeps every tool independently required", () => {
    const source = structuredClone(project) as Project;
    source.scope = ["哈希工具", "编码工具"]; source.analysis.coreLoop = ["执行哈希", "执行编码"]; source.analysis.deliveryProfile = { capabilities: ["ui"], outcome: "prototype", outOfScope: [] };
    const draft = { prototypeRequirements: [{ id: "hash", label: "计算哈希" }, { id: "encode", label: "编码文本" }], journeyRequirementIds: [], journeyExclusionReason: "两个工具是相互独立的单步操作，没有连续业务路径", assignments: deliveryRequirementSources(source).map(item => ({ sourceId: item.id, prototypeRequirementIds: [item.id === "scope-1" || item.id === "core-1-1" ? "hash" : "encode"], implementation: [], implementationDeferredReason: "本轮只验证约定的原型行为，真实实现另行规划" })) };
    expect(acceptancePlanIssues(source, draft, [])).toEqual([]);
    const snapshot = buildPrototypeBriefSnapshot(source, { ...brief, acceptancePlan: freezeAcceptancePlan(source, draft, []) }, undefined, undefined, true);
    expect(snapshot.journeyCoverage).toBeUndefined(); expect(snapshot.interactionRequirements).toEqual(draft.prototypeRequirements);
    expect(acceptancePlanIssues(source, { ...draft, journeyRequirementIds: ["hash", "encode"] }, []).join()).toContain("互斥");
    const current: PrototypeArtifact = { kind: "html", entryPath: "index.html", generatedAt: "2026-11-01", brief: snapshot, files: [{ path: "index.html", mimeType: "text/html", content: "<main>两个独立工具</main>" }], interactions: draft.prototypeRequirements.map(item => ({ id: item.id, label: item.label, description: item.label, requirementIds: [item.id], moduleIds: ["module-main"], fileDependencies: ["index.html"], steps: [{ action: "click" as const, selector: `#${item.id}` }], expected: { selector: `#${item.id}-result`, text: "计算结果" } })) };
    expect(prototypeContractCoverageIssues(current)).toEqual([]);
    current.interactions!.pop();
    expect(prototypeContractCoverageIssues(current).join()).toContain("编码文本");
  });

  it("checks frozen ownership even for a one-operation prototype with passing browser results", () => {
    const source = structuredClone(project) as Project; source.scope = ["复制结果"]; source.analysis.coreLoop = ["复制结果"]; source.analysis.deliveryProfile = { capabilities: ["ui"], outcome: "prototype", outOfScope: [] };
    const plan = freezeAcceptancePlan(source, { prototypeRequirements: [{ id: "copy", label: "复制结果" }], journeyRequirementIds: [], assignments: deliveryRequirementSources(source).map(item => ({ sourceId: item.id, prototypeRequirementIds: ["copy"], implementation: [], implementationDeferredReason: "本轮只验证原型，真实实现后续单独规划" })) }, []);
    const snapshot = buildPrototypeBriefSnapshot(source, { ...brief, acceptancePlan: plan });
    const current: PrototypeArtifact = { kind: "html", entryPath: "index.html", generatedAt: "2026-11-01", brief: snapshot, files: [{ path: "index.html", mimeType: "text/html", content: "<button id='copy'>复制</button>" }], interactions: [{ id: "copy", label: "复制", description: "复制结果", requirementIds: ["copy"], moduleIds: ["module-main"], fileDependencies: ["index.html"], steps: [{ action: "click", selector: "#copy" }], expected: { selector: "#copy", text: "已复制" } }] };
    const evidence = (["desktop", "mobile"] as const).map(viewport => ({ interactionId: "copy", viewport, status: "passed" as const, message: "通过" }));
    const checks = { viewports: snapshot.viewports.map(viewport => ({ viewport: viewport.id, width: viewport.width, height: viewport.height, overflow: false, brokenImages: 0 })) };
    expect(buildPrototypeValidationCoverage(current, evidence, checks)?.passed).toBe(true);
    snapshot.interactionRequirements[0].label = "改成另一操作";
    expect(buildPrototypeValidationCoverage(current, evidence, checks)?.passed).toBe(false);
    expect(prototypeContractCoverageIssues({ ...current, brief: { ...brief, acceptancePlan: plan } }).join()).toContain("验收归属不一致");
  });

  it("rejects unknown ownership fields instead of silently stripping them", () => {
    const plan = planFor(); const { sources: _sources, taskBindings: _tasks, ...draft } = plan;
    expect(plannedAcceptanceSchema.safeParse({ ...draft, hiddenScope: [] }).success).toBe(false);
  });
});
