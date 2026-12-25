import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { defaultOfficialStarterResource, getOfficialMaterial } from "../domain/material/officialCatalog";
import type { AgentProfile, AgentRunState, AppSettings, Project } from "../domain/project/types";
import { prototypeStudioPrompt } from "./provider-prompts";
import { getDefaultProfiles, providerInvocation } from "./provider-adapters";
import { discussProject } from "./provider-project-discussion";
import { getRuntimeReadiness } from "./provider-readiness";
import { workbenchTurn } from "./provider-workbench-turn";
import { prototypeReviewPrompt, prototypeVisualRepairPrompt, PROTOTYPE_VISUAL_REPAIR_TIMEOUT_MS, PROTOTYPE_STUDIO_TIMEOUT_MS, applyPrototypeStateEvidence, buildHierarchicalNavigationHtml, cliArgs, createInitialAgentRunState, deliverablePlanPrompt, implementationPrompt, commandLookupShellArguments, detectDesignSurfaceDrift, finalizePrototypeVisualReview, finalizePrototypeWorkspace, formatPlanningValidationIssues, isTransientProviderFailure, MODEL_REQUEST_TIMEOUT_MS, normalizeAnalysisList, normalizeGeneratedAcceptanceEvidenceMatrix, normalizePlanningResult, normalizePrototypeBrief, normalizePrototypeBriefVisualDirection, normalizePrototypeExpectedAttribute, normalizePrototypeManifest, normalizePrototypeReviewNote, normalizePrototypeVisualFinding, normalizePrototypeVisualReview, parseJson, preparePrototypeWorkspace, prototypeCandidateChanged, prototypeVisualReviewDiagnostic, PROTOTYPE_VISUAL_REVIEW_TIMEOUT_MS, providerProcessFailure, ProviderRuntimeError, recoverPrototypeEditTimeout, renderSaaSArchetypePage, requestModel, resolveAgentWorkspace, resolveProvider, resolveSaaSPageArchetypeTemplate, resolveSaaSStarterSeed, runEmbeddedModelAgent, runProcess, sanitizeProviderDiagnostic, seedTargetedPrototypeCandidate, shouldPreservePrototypeAfterVisualRepairFailure, shouldRecoverPrototypeContract, syncPrototypeSharedStylesheets, taskPackageRebuildPrompt, visualReviewImproved, visualReviewNeedsAutomaticRepair } from "./providerRuntime";

describe("planning validation feedback", () => {
  it("keeps later orphan-task and source-assignment errors in the bounded correction feedback", () => {
    const issues = Array.from({ length: 8 }, (_, index) => ({ path: ["acceptancePlan"], message: `错误-${index + 1}` }));
    const detail = formatPlanningValidationIssues(issues);
    for (const issue of issues) expect(detail).toContain(issue.message);
    const complete = formatPlanningValidationIssues([...issues, { path: ["acceptancePlan"], message: "x".repeat(30_000) + "LAST_ERROR_END" }]);
    expect(complete).toContain("x".repeat(30_000) + "LAST_ERROR_END");
    expect(complete).not.toContain("已写入");
  });
});

describe("provider process output", () => {
  it("hands the reviewer current task scope while retaining the full frozen reference", () => {
    const project = { name: "后台", type: "SaaS", summary: "采购与登录", scope: ["登录", "采购"] } as any;
    const mappings = [{ interactionId: "login", acceptanceCriterionIds: ["AC-01"] }];
    const task = {
      id: "task-login", title: "T02 登录与导航", sourceDeliverableVersion: 7, sourcePrototypeVersion: 13,
      acceptanceCriteria: ["登录失败保留输入并可重试"], acceptanceEvidenceMatrix: [{ criterionId: "AC-01", requiredEvidenceKinds: ["test", "browser", "api"] }],
      requirementIds: ["auth"], prototypeAcceptanceMappings: mappings,
      prototypeArtifact: { contractVersion: 1, entryPath: "index.html", files: [{ path: "app.js", content: "login(); purchase();" }], interactions: [{ id: "login", steps: [] }, { id: "purchase", steps: [] }] }
    } as any;
    const frozen = JSON.stringify(task);
    const prompt = prototypeReviewPrompt(project, task);
    expect(prompt).toContain('"title":"T02 登录与导航"');
    expect(prompt).toContain('"sourceDeliverableVersion":7');
    expect(prompt).toContain(`"acceptanceCriteria":${JSON.stringify(task.acceptanceCriteria)}`);
    expect(prompt).toContain(`"acceptanceEvidenceMatrix":${JSON.stringify(task.acceptanceEvidenceMatrix)}`);
    expect(prompt).toContain(`"acceptanceMappings":${JSON.stringify(mappings)}`);
    expect(prompt).toContain(`"interactions":${JSON.stringify(task.prototypeArtifact.interactions)}`);
    expect(prompt).toContain(JSON.stringify(task.prototypeArtifact.files));
    expect(prompt).toContain("本轮变更造成的已观察回归");
    expect(prompt).toContain("真实浏览器/API/持久化通过仍需各自的运行证据");
    expect(JSON.stringify(task)).toBe(frozen);
  });

  it("keeps missing mappings explicit and preserves a final task's complete acceptance scope", () => {
    const project = { name: "交付", scope: [] } as any;
    const task = { id: "final", title: "最终业务验收", acceptanceCriteria: ["登录、采购、销售和库存的桌面手机流程全部通过"] } as any;
    const prompt = prototypeReviewPrompt(project, task);
    expect(prompt).toContain('"acceptanceMappings":[]');
    expect(prompt).toContain("空映射表示没有冻结交互映射");
    expect(prompt).toContain("必须逐项覆盖其全部要求");
    expect(prompt).toContain(JSON.stringify(task.acceptanceCriteria));
  });

  it("hands recorded implementation results to the reviewer with their acceptance bindings and failure states", () => {
    const validations = [
      { kind: "test", command: "node acceptance-browser.mjs", status: "passed", evidenceScope: "implementation", acceptanceCriterionIds: ["AC-01"], acceptanceEvidence: [{ criterionId: "AC-01", evidenceKinds: ["page", "browser", "api"] }], output: ["desktop + mobile login/session/logout passed"] },
      { kind: "build", command: "pnpm build", status: "passed", acceptanceCriterionIds: ["AC-02"], output: ["production bundle built"] },
      { kind: "lint", command: "pnpm lint", status: "failed", output: ["actual lint diagnostic"] },
      { kind: "typecheck", command: "", status: "skipped", output: [] }
    ];
    const task = { id: "task-evidence", title: "登录", validations } as any;
    const before = structuredClone(task);
    const prompt = prototypeReviewPrompt({ name: "工具", scope: [] } as any, task);
    expect(prompt).toContain(`"validationResults":${JSON.stringify(validations)}`);
    expect(prompt).toContain("不得将评审沙箱的 EPERM");
    expect(prompt).toContain("仅依据命令名称");
    expect(task).toEqual(before);
  });

  it("retains stale and prototype evidence boundaries while bounding diagnostic output", () => {
    const stale = { staleAt: "2026-01-01", reason: "版本变化", revisionId: "revision-new" };
    const task = { id: "task-stale", validations: [
      { kind: "test", command: "old-browser", status: "passed", stale, evidenceScope: "prototype", acceptanceCriterionIds: ["AC-01"], output: Array.from({ length: 35 }, (_, index) => `diagnostic-${index}`) }
    ] } as any;
    const before = structuredClone(task);
    const prompt = prototypeReviewPrompt({ name: "工具", scope: [] } as any, task);
    expect(prompt).toContain(JSON.stringify(stale));
    expect(prompt).toContain('"evidenceScope":"prototype"');
    expect(prompt).toContain('"outputTruncated":true');
    expect(prompt).not.toContain('"diagnostic-0"');
    expect(prompt).toContain('"diagnostic-34"');
    expect(prompt).toContain("过期记录、原型模拟");
    expect(task).toEqual(before);
  });

  it("explains effective criterion evidence without requiring test kinds in extra runtime markers", () => {
    const task = { id: "task-typed-evidence", acceptanceCriteria: ["完成核心操作", "完成独立操作"], validations: [
      { kind: "test", status: "passed", command: "node journey.mjs", acceptanceCriterionIds: ["AC-01"], acceptanceEvidence: [{ criterionId: "AC-01", evidenceKinds: ["page", "browser", "api"] }], output: ["current asserted journey"] },
      { kind: "test", status: "passed", command: "node old.mjs", acceptanceCriterionIds: ["AC-02"], stale: { reason: "old version" }, output: [] },
      { kind: "test", status: "passed", command: "node prototype.mjs", acceptanceCriterionIds: ["AC-02"], evidenceScope: "prototype", output: [] },
      { kind: "test", status: "failed", command: "node failed.mjs", acceptanceCriterionIds: ["AC-02"], output: [] },
      { kind: "build", status: "skipped", command: "", acceptanceCriterionIds: ["AC-02"], output: [] },
      { kind: "lint", status: "passed", command: "lint", output: [] }
    ] } as any;
    const before = structuredClone(task);
    const prompt = prototypeReviewPrompt({ name: "工具", scope: [] } as any, task);
    const scope = JSON.parse(prompt.split("当前任务：")[1].split("。必须先读取")[0]);
    expect(scope.verifiedEvidenceByCriterion).toEqual([
      { criterionId: "AC-01", evidenceKinds: ["api", "browser", "page", "test"] },
      { criterionId: "AC-02", evidenceKinds: [] }
    ]);
    expect(prompt).toContain("validation.kind");
    expect(prompt).toContain("同版本的新失败仍须记录");
    expect(task).toEqual(before);
  });

  it("bounds visual repairs and targets only reviewed files without rereading the whole prototype", () => {
    const review = { findings: [
      { id: "fix", severity: "medium", category: "hierarchy", resolution: "code", target: "main", viewport: "desktop", issue: "主区留白过大", evidence: "x".repeat(1000), recommendation: "调整顶部对齐", suggestedFilePaths: ["artifact/styles.css", "../../unrelated.md", "artifact/missing.css"] },
      { id: "asset", resolution: "asset", issue: "待提供图片", suggestedFilePaths: ["unrelated.js"] }
    ] } as any;
    const prompt = prototypeVisualRepairPrompt(review, { entryPath: "index.html", files: [{ path: "index.html", content: "page", mimeType: "text/html" }, { path: "styles.css", content: "css", mimeType: "text/css" }, { path: "unrelated.js", content: "script", mimeType: "application/javascript" }] });
    expect(PROTOTYPE_VISUAL_REPAIR_TIMEOUT_MS).toBe(150000);
    expect(PROTOTYPE_VISUAL_REPAIR_TIMEOUT_MS).toBeLessThan(PROTOTYPE_STUDIO_TIMEOUT_MS);
    expect(prompt).toContain("artifact/styles.css");
    expect(prompt).toContain("仅一次执行");
    expect(prompt).toContain("只改该视口的布局");
    expect(prompt).toContain("保持 mobile 的列表→详情流程");
    expect(prompt).not.toContain("待提供图片");
    expect(prompt).not.toContain("unrelated.js");
    expect(prompt).not.toContain("../../unrelated.md");
    expect(prompt).not.toContain("missing.css");
    expect(prompt).not.toContain("x".repeat(601));
  });

  it("detects whole-surface theme drift without flagging a dark sidebar", () => {
    const tokens = ":root{--bg:#fff;--surface:#f7f8fa;--text:#111}"
    expect(detectDesignSurfaceDrift(tokens, { body: "rgb(11, 15, 23)", main: "rgb(20, 25, 35)" })).toMatchObject({ expectedTheme: "light", actualTheme: "dark" });
    expect(detectDesignSurfaceDrift(tokens, { body: "rgb(11, 15, 23)", main: "rgb(255, 255, 255)" })).toBeUndefined();
    expect(detectDesignSurfaceDrift(":root{--bg:#0b0f17;--surface:#111827}", { body: "rgb(11, 15, 23)", main: "rgb(20, 25, 35)" })).toBeUndefined();
  });
  it("keeps adapted SaaS navigation and omits undeclared starter pages during sync", () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-adapted-navigation-"));
    try {
      mkdirSync(join(root, "design")); mkdirSync(join(root, "artifact"));
      writeFileSync(join(root, "prototype-brief.json"), JSON.stringify({ pageMap: [{ route: "index.html" }] }));
      writeFileSync(join(root, "design", "shell.css"), ":root{--bg:#fff}");
      writeFileSync(join(root, "design", "index.html"), '<html><body><aside><nav><a href="#old">旧模板</a></nav></aside><main>旧页面</main></body></html>');
      writeFileSync(join(root, "design", "login.html"), '<html><body><main>旧登录页</main></body></html>');
      const adapted = '<html><head><link rel="stylesheet" href="shell.css"><link rel="stylesheet" href="tokens.css"></head><body><aside><nav><a href="#customers">客户</a></nav></aside><main id="customers">客户工作台</main><script src="app.js"></script></body></html>';
      writeFileSync(join(root, "artifact", "index.html"), adapted);
      syncPrototypeSharedStylesheets(root);
      expect(readFileSync(join(root, "artifact", "index.html"), "utf8")).toBe(adapted);
      expect(existsSync(join(root, "artifact", "login.html"))).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("passes original examples into the real implementation prompt without requiring a prototype", () => {
    const sourceIdea = '输入 value=7\n返回 {"items":{"x":7},"total":7}；只修改 core.js';
    const project = { id: "source-input", name: "Library", type: "Library", sourceIdea, summary: "摘要未包含数值样例", scope: [], missing: [], materials: [], analysis: { projectKind: "other", coreLoop: [], deliveryProfile: { capabilities: ["library"], outOfScope: ["UI"] } } } as any;
    const task = { id: "task-source", title: "实现核心调用", acceptanceCriteria: ["返回正确结果"], allowedPaths: ["core.js"] } as any;
    const prompt = implementationPrompt(project, task);
    expect(prompt).toContain(JSON.stringify(sourceIdea));
    expect(prompt).toContain("已确认范围、当前冻结契约和后续明确修改优先");
    expect(prompt).toContain("core.js");
    expect(prompt).toContain("这是无页面项目");
  });

  it("hands off only mapped prototype interactions and a frozen source index", () => {
    const project = { id: "handoff", name: "后台", type: "SaaS", scope: [], materials: [], analysis: { projectKind: "saas-admin", coreLoop: [], deliveryProfile: { capabilities: ["ui"] } } } as any;
    const interaction = { id: "stock-disabled", label: "库存不足时禁用", description: "确认状态", viewports: ["mobile"], steps: [{ action: "input", selector: "#qty", value: "25" }], expected: { selector: "#confirm", attribute: { name: "disabled", value: "" } } };
    const mappings = [{ interactionId: interaction.id, acceptanceCriterionIds: ["AC-01"] }];
    const task = { id: "task-handoff", title: "核对工程基线", acceptanceCriteria: ["核对交互"], sourcePrototypeVersion: 13, prototypeAcceptanceMappings: mappings, prototypeArtifact: { entryPath: "index.html", contractVersion: 1, files: [{ path: "index.html", mimeType: "text/html", content: "<button id='confirm' disabled>确认</button>" }], interactions: [interaction, { ...interaction, id: "unmapped-flow" }] } } as any;
    const prompt = implementationPrompt(project, task);
    expect(prompt).toContain('"version":13');
    expect(prompt).toContain('"contractVersion":1');
    expect(prompt).toContain(`"interactions":${JSON.stringify([interaction])}`);
    expect(prompt).toContain(`"acceptanceMappings":${JSON.stringify(mappings)}`);
    expect(prompt).toContain("prototype/files/index.html");
    expect(prompt).not.toContain(task.prototypeArtifact.files[0].content);
    expect(prompt).not.toContain("unmapped-flow");
    expect(task.prototypeArtifact.interactions).toHaveLength(2);
  });

  it.each(["proposal", "detailed"])("keeps the choice of technology open when writing a %s plan", planningDepth => {
    const project = { id: "planning", name: "项目构想", type: "auto", summary: "协作流程", scope: [], missing: [], materials: [], analysis: { projectKind: "other", coreLoop: [], questions: [], deliveryProfile: { capabilities: [], outcome: "plan", outOfScope: [], planningDepth } } } as any;
    const prompt = deliverablePlanPrompt(project);
    if (planningDepth === "detailed") expect(prompt).toContain("技术形态待定");
    else {
      expect(prompt).toContain("完整项目方案 Markdown");
      expect(prompt).not.toMatch(/masterPlan|acceptancePlan|规定技术形态/u);
    }
    expect(prompt).not.toContain("这是无页面项目");
  });
  it.each(["plan", "prototype", "delivery"] as const)("uses the user's confirmation answer in a %s generation request", outcome => {
    const clarification = { question: "哪一步需要人工确认？", answer: "发布前由负责人确认。" };
    const createdAt = "2026-11-24T00:00:00Z";
    const project: Project = { id: "confirmation", name: "工作流程", type: "auto", summary: "发布流程", scope: [], missing: ["通知方式"], materials: [], createdAt,
      analysis: { projectKind: "other", projectType: "工具", summary: "发布流程", scope: [], missing: ["通知方式"], coreLoop: [], users: [], confidence: 1,
        source: { providerId: "test", providerName: "测试", createdAt }, questions: [clarification.question], deliveryProfile: {
        capabilities: outcome === "prototype" ? ["ui"] : outcome === "delivery" ? ["cli"] : [],
        outOfScope: [], outcome, planningDepth: "proposal", clarification
      } } };
    const prompts = [deliverablePlanPrompt(project)];
    if (outcome === "prototype") prompts.push(prototypeStudioPrompt(project));
    for (const prompt of prompts) {
      expect(prompt).toContain(JSON.stringify(clarification));
      if (outcome === "plan") expect(prompt).toContain("confirmedClarification");
      else {
        expect(prompt).toContain("作为对应问题的已确认需求");
        expect(prompt).toContain("保留为待确认");
      }
    }
    delete project.analysis.deliveryProfile!.clarification;
    const unanswered = deliverablePlanPrompt(project);
    if (outcome !== "plan") expect(unanswered).toContain("保留为待确认");
    expect(unanswered).not.toContain(clarification.answer);
  });

  it("plans a pure engine as a code library without a prototype or visual brief", () => {
    const project = { id: "engine", name: "Rules", type: "引擎", summary: "规则计算引擎", scope: ["解析", "执行"], missing: [], materials: [], analysis: { projectKind: "other", projectType: "引擎", summary: "规则引擎", coreLoop: ["导入规则", "调用执行", "读取结果"], users: ["集成方"], scope: ["解析", "执行"], missing: [], questions: [], confidence: 1, deliveryProfile: { capabilities: ["library"], outOfScope: ["页面", "HTTP", "CLI"] }, source: { providerId: "test", providerName: "test", createdAt: "2026-10-21" } } } as any;
    const prompt = deliverablePlanPrompt(project);
    expect(prompt).toContain("id 恰好为 prd、technical、plan、task");
    expect(prompt).toContain("省略 prototype 和 prototypeBrief");
    expect(prompt).toContain("由其他程序导入调用的引擎/SDK/核心库");
    expect(prompt).toContain("真实导入调用测试");
    expect(prompt).toContain("不设置固定任务数量");
    expect(prompt).toContain("canonical masterPlan");
    expect(prompt).toContain("failureRecovery");
    expect(prompt).not.toContain("task.lines 至少 4 条");
  });

  it("writes independent Markdown deliverables and separates inferred shape from confirmation", () => {
    const project = { id: "novel-plan", name: "小说系统", type: "小说", sourceIdea: "先给出多角色小说创作系统方案，设定和现有实现待核实", summary: "小说写作与审查闭环", scope: ["规划、正文、审稿"], missing: ["最终产品形态"], materials: [], analysis: { projectKind: "other", coreLoop: ["写作后复查"], questions: ["最终使用形式待确认"], deliveryProfile: { capabilities: ["ui"], outcome: "plan", outOfScope: [] } } } as any;
    const prompt = deliverablePlanPrompt(project);
    expect(prompt).toContain("分别作为独立的 .md 文档交付");
    expect(prompt).toContain("小节名称、数量和篇幅随项目决定");
    expect(prompt).not.toMatch(/每节至少24|【目标与边界】|全书\/卷\/章\/场景\/段落/u);
    expect(prompt).toContain("deliveryProfile 可能仍是自动推断值");
    expect(prompt).toContain("本阶段只出方案也不等于最终产品没有界面");
  });

  it("enforces universal engineering criteria across UI, SaaS, library and CLI projects without domain bias", () => {
    const shapes = [
      { id: "site", kind: "website", capabilities: ["ui"], outcome: "plan", planningDepth: "proposal" },
      { id: "saas", kind: "saas", capabilities: ["ui", "http-api"], outcome: "plan", planningDepth: "detailed" },
      { id: "sdk", kind: "other", capabilities: ["library"], outcome: "delivery" },
      { id: "cli", kind: "existing-project", capabilities: ["cli"], outcome: "plan", planningDepth: "proposal" }
    ] as const;
    for (const shape of shapes) {
      const prompt = deliverablePlanPrompt({
        id: shape.id,
        name: `项目-${shape.id}`,
        type: "auto",
        sourceIdea: `构建 ${shape.id} 工具解决核心交付效率问题`,
        summary: "提升交付稳定性",
        scope: ["核心处理闭环"],
        missing: [],
        materials: [],
        analysis: {
          projectKind: shape.kind,
          coreLoop: ["输入", "处理", "验证输出"],
          questions: [],
          deliveryProfile: { capabilities: [...shape.capabilities], outcome: shape.outcome, planningDepth: "planningDepth" in shape ? shape.planningDepth : undefined, outOfScope: [] }
        }
      } as any);
      expect(prompt).toContain("实施成本");
      if ("planningDepth" in shape && shape.planningDepth === "proposal") {
        expect(prompt).toContain("第一步怎样验证");
        expect(prompt).not.toContain("masterPlan");
      } else {
        expect(prompt).toContain("技术可行性");
        expect(prompt).toContain("风险控制");
        expect(prompt).toContain("长期可维护性");
      }
      expect(prompt).not.toMatch(/叙事任务|伏笔|人物已知/u);
    }
  });

  it("does not inject reference shell dependencies into an independent tool", () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-independent-tool-"));
    try {
      mkdirSync(join(root, "design")); mkdirSync(join(root, "artifact"));
      writeFileSync(join(root, "design/shell.css"), "body{padding:80px}");
      writeFileSync(join(root, "design/tokens.css"), ":root{--bg:#fff}");
      writeFileSync(join(root, "design/index.html"), "<html><main>参考工作台</main></html>");
      const tool = '<!doctype html><html><head><title>独立工具</title></head><body><main><h1>本地计算</h1><textarea id="input"></textarea><button>计算</button><output id="result"></output></main></body></html>';
      writeFileSync(join(root, "artifact/index.html"), tool);
      syncPrototypeSharedStylesheets(root);
      expect(readFileSync(join(root, "artifact/index.html"), "utf8")).toBe(tool);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("keeps a one-page web-app free from SaaS shell and undeclared login pages", () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-onepage-tool-"));
    try {
      const project = { id: "local-tool", name: "本地汇总", summary: "输入并汇总", scope: [], missing: [], materials: [], analysis: { projectKind: "web-app", users: ["使用者"], coreLoop: ["输入", "汇总"] } } as any;
      const brief = { version: 1, productType: "tool", audience: ["使用者"], goal: "本地汇总", pageMap: [{ id: "main", title: "汇总工具", purpose: "输入并计算", route: "index.html" }], states: [], visualDirection: {}, acceptanceCriteria: [] } as any;
      preparePrototypeWorkspace(root, project, [], undefined, undefined, brief);
      expect(existsSync(join(root, "artifact/login.html"))).toBe(false);
      expect(existsSync(join(root, "artifact/shell.css"))).toBe(false);
      expect(existsSync(join(root, "design/shell.css"))).toBe(false);
      expect(JSON.parse(readFileSync(join(root, "prototype-brief.json"), "utf8")).pageMap).toHaveLength(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("only seeds logout links when a real login page is declared", () => {
    const pages = [{ id: "main", title: "记录", route: "index.html" }];
    expect(renderSaaSArchetypePage("记录工具", pages[0], pages, 0)).not.toContain('data-action="logout"');
    const withLogin = [...pages, { id: "login", title: "登录", route: "login.html" }];
    expect(renderSaaSArchetypePage("记录工具", pages[0], withLogin, 0)).toContain('href="login.html" class="side-logout"');
  });

  it("keeps declared history routes as a reference without overlaying starter pages during repair", () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-document-routes-"));
    try {
      const project = { id: "workbench", name: "业务工作台", summary: "浏览业务数据与历史", scope: [], missing: [], materials: [], analysis: { projectKind: "saas", users: ["用户"], coreLoop: ["浏览", "查询历史"] } } as any;
      const brief = { pageMap: [{ route: "history.html?year=2026#records" }] } as any;
      const previous = { contractVersion: 1, entryPath: "index.html", files: [{ path: "history.html", mimeType: "text/html", content: "<main>已确认历史内容</main>" }], interactions: [], brief } as any;
      const starter = defaultOfficialStarterResource("saas")!;
      preparePrototypeWorkspace(root, project, [], { selectedAt: "2026-11-25T00:00:00.000Z", assetPacks: [], starter }, previous, brief, undefined, true);
      expect(existsSync(join(root, "artifact/index.html"))).toBe(false);
      expect(existsSync(join(root, "design/history.html"))).toBe(false);
      expect(readFileSync(join(root, "current-artifact/history.html"), "utf8")).toBe(previous.files[0].content);
      expect(JSON.parse(readFileSync(join(root, "manifest-template.json"), "utf8")).interactions).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it.each(["pages/history.html", "pages/history.html?year=2026#records"])("retains existing nested documents declared by %s during a targeted repair", (route) => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-nested-route-preservation-"));
    try {
      const project = { id: "workbench", name: "业务工作台", summary: "浏览历史", scope: [], missing: [], materials: [], analysis: { projectKind: "saas", users: ["用户"], coreLoop: ["查询历史"] } } as any;
      const brief = { version: 1, productType: "saas", audience: ["用户"], goal: "浏览历史", pageMap: [{ id: "main", title: "工作台", purpose: "浏览", route: "index.html" }, { id: "history", title: "历史", purpose: "历史", route }], states: [], visualDirection: {}, acceptanceCriteria: [] } as any;
      const previous = { contractVersion: 1, entryPath: "index.html", files: [{ path: "pages/history.html", mimeType: "text/html", content: "<main>已确认历史内容</main>" }], interactions: [], brief } as any;
      preparePrototypeWorkspace(root, project, [], undefined, previous, brief, undefined, true);
      expect(readFileSync(join(root, "current-artifact/pages/history.html"), "utf8")).toBe(previous.files[0].content);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("does not silently recolor generated or selected design-system HTML/CSS during sync", () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-brand-preservation-"));
    try {
      mkdirSync(join(root, "design")); mkdirSync(join(root, "artifact"));
      writeFileSync(join(root, "design/app.js"), "// keep generated branding intact\n");
      const html = '<!doctype html><html><head><link rel="stylesheet" href="shell.css"></head><body><main><h1 style="color:#6366f1">品牌工作台</h1><p style="color:rgb(99, 102, 241)">保持已选颜色</p></main></body></html>';
      const css = ':root{--brand:#7c3aed;--accent:#4f46e5}main{background:linear-gradient(135deg,#6366f1,#fff)}';
      writeFileSync(join(root, "design/index.html"), html);
      writeFileSync(join(root, "design/shell.css"), css);
      writeFileSync(join(root, "artifact/index.html"), html);
      writeFileSync(join(root, "artifact/shell.css"), css);
      syncPrototypeSharedStylesheets(root);
      expect(existsSync(join(root, "artifact/app.js"))).toBe(false);
      expect(readFileSync(join(root, "artifact/index.html"), "utf8")).toBe(html);
      expect(readFileSync(join(root, "artifact/shell.css"), "utf8")).toBe(css);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it.each([false, true])("preserves candidate authentication and navigation without post-generation injection (login=%s)", (withLogin) => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-navigation-auth-"));
    try {
      mkdirSync(join(root, "design")); mkdirSync(join(root, "artifact"));
      const pages = [{ id: "main", title: "记录", route: "index.html" }, ...(withLogin ? [{ id: "login", title: "登录", route: "login.html" }] : [])];
      writeFileSync(join(root, "prototype-brief.json"), JSON.stringify({ pageMap: pages }));
      writeFileSync(join(root, "design/shell.css"), "body{color:#111}");
      writeFileSync(join(root, "design/index.html"), '<html><body><main>参考工作台</main></body></html>');
      writeFileSync(join(root, "design/app.js"), "// reference navigation");
      const html = '<!doctype html><html><head><title>记录工具</title></head><body><aside class="side"><div class="side-user">当前用户</div></aside><main><h1>记录工作台</h1><button>保存</button></main></body></html>';
      writeFileSync(join(root, "artifact/index.html"), html);
      writeFileSync(join(root, "artifact/app.js"), "// candidate navigation");
      syncPrototypeSharedStylesheets(root);
      const runtime = readFileSync(join(root, "artifact/app.js"), "utf8");
      expect(runtime).toBe("// candidate navigation");
      expect(readFileSync(join(root, "artifact/index.html"), "utf8")).toBe(html);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  it("attaches analysis images to the Codex CLI prompt without changing other calls", () => {
    const input = { workspace: "/tmp/work", prompt: "--分析原型", mode: "read-only" as const, imagePaths: ["/tmp/screen.png"] };
    const profile = getDefaultProfiles().find(item => item.id === "codex")!;
    const { args, transport } = providerInvocation(profile, input);
    expect(args[args.indexOf("--image") + 1]).toBe("/tmp/screen.png");
    expect(args[args.indexOf("-C") + 1]).toBe(input.workspace);
    expect(transport?.stdin).toBe(input.prompt);
    expect(args).not.toContain(input.prompt);
    expect(cliArgs("codex", "/tmp/work", "分析原型", "read-only")).not.toContain("--image");
  });
  it("emits a persisted process lifecycle for detached execution", async () => {
    const lifecycle: Array<{ type: string; pid?: number }> = [];
    const result = await runProcess(process.execPath, ["-e", "console.log('done')"], process.cwd(), 5000, undefined, process.env, undefined, (event) => lifecycle.push(event));
    expect(result.code).toBe(0);
    expect(lifecycle[0]).toMatchObject({ type: "started", pid: expect.any(Number) });
    expect(lifecycle.at(-1)).toMatchObject({ type: "exited", pid: lifecycle[0].pid, code: 0 });
  });
  it("maps CLI nonzero output to a compact typed provider failure", () => {
    const error = providerProcessFailure("Codex", `2026-09-21 WARN codex_core_plugins::remote::sync: catalog sync failed error=auth\nERROR: repair process exited without a final response`);
    expect(error).toMatchObject({ code: "AGENT_EXECUTION_FAILED", message: "ERROR: repair process exited without a final response" });
    expect(providerProcessFailure("Codex", "ERROR: upstream request failed")).toMatchObject({ code: "AGENT_PROVIDER_UNAVAILABLE" });
    expect(providerProcessFailure("Codex", "ERROR: Selected model is at capacity. Please try a different model.")).toMatchObject({ code: "AGENT_PROVIDER_UNAVAILABLE", message: "Provider 当前容量已满，自动重试后仍未恢复" });
    expect(providerProcessFailure("Codex", "ERROR: Reconnecting... 5/5\nstream disconnected before completion: Our servers are currently overloaded.")).toMatchObject({ code: "AGENT_PROVIDER_UNAVAILABLE", diagnostic: expect.stringContaining("Our servers are currently overloaded") });
    expect(providerProcessFailure("Codex", "")).toMatchObject({ message: "Codex 执行失败" });
  });

  it("redacts credentials from persisted provider diagnostics", () => {
    const raw = "authorization: Bearer abc.def.ghi api_key=sk-test-secret-1234567890 cookie=specpilot-session password='secret-value' https://provider.test/run?token=query-secret client_secret=client-value";
    const sanitized = sanitizeProviderDiagnostic(raw);
    expect(sanitized).not.toContain("abc.def.ghi");
    expect(sanitized).not.toContain("sk-test-secret-1234567890");
    expect(sanitized).not.toContain("specpilot-session");
    expect(sanitized).not.toContain("secret-value");
    expect(sanitized).not.toContain("query-secret");
    expect(sanitized).not.toContain("client-value");
    expect(sanitized.match(/\[redacted\]/g)?.length).toBeGreaterThanOrEqual(6);
    expect(providerProcessFailure("Codex", raw).diagnostic).toBe(sanitized);
  });

  it("retains failed generation workspaces and removes successful full-generation workspaces", () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-generation-workspace-"));
    try {
      const failed = join(root, "failed"); mkdirSync(failed);
      finalizePrototypeWorkspace(failed, false, false);
      expect(existsSync(failed)).toBe(true);
      const completed = join(root, "completed"); mkdirSync(completed);
      finalizePrototypeWorkspace(completed, false, true);
      expect(existsSync(completed)).toBe(false);
      const repair = join(root, "repair"); mkdirSync(repair);
      finalizePrototypeWorkspace(repair, true, true);
      expect(existsSync(repair)).toBe(true);
      mkdirSync(join(completed, ".failed-visual-repair"), { recursive: true });
      writeFileSync(join(completed, ".failed-visual-repair", "partial.js"), "incomplete");
      finalizePrototypeWorkspace(completed, false, true);
      expect(readFileSync(join(completed, ".failed-visual-repair", "partial.js"), "utf8")).toBe("incomplete");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("normalizes Open Design planning envelopes and bare deliverable arrays", () => {
    const deliverables = [{ id: "prd", title: "需求", lines: ["范围"], acceptanceEvidenceMatrix: null }];
    expect(normalizePlanningResult(deliverables)).toEqual({ deliverables: [{ id: "prd", title: "需求", lines: ["范围"] }] });
    expect(normalizePlanningResult({ deliverables, prototypeBrief: { projectType: "tool" }, master_plan: { recommendation: "先验证核心流程" } })).toMatchObject({ deliverables: [{ id: "prd", title: "需求", lines: ["范围"] }], prototypeBrief: { projectType: "tool" }, masterPlan: { recommendation: "先验证核心流程" } });
  });

  it("normalizes nested provider planning envelopes and common field aliases", () => {
    const payload = {
      choices: [{ message: { content: JSON.stringify({
        items: [{ type: "prd", name: "需求文档", content: "明确范围与验收" }],
        prototype_brief: { projectType: "saas" }
      }) } }]
    };
    expect(normalizePlanningResult(payload)).toMatchObject({
      deliverables: [{ id: "prd", title: "需求文档", lines: ["明确范围与验收"] }],
      prototypeBrief: { projectType: "saas" }
    });
    expect(normalizePlanningResult("```json\n{" + '"deliverables":[{"id":"technical","title":"技术方案","lines":["接口边界"]}]}' + "\n```"))
      .toEqual({ deliverables: [{ id: "technical", title: "技术方案", lines: ["接口边界"] }], prototypeBrief: undefined });
  });

  it("preserves real Provider page, state and visual semantics without inventing page routes", () => {
    const rawBrief = {
      pageMap: [{ page: "首页与服务介绍", entry: "原型默认入口", actions: ["进入预约区域"] }, { page: "编号查询", entry: "同页查询区域" }],
      states: ["初始：首页展示服务价格", "错误：保留预约输入并说明原因"],
      visualDirection: "沿用产品介绍首屏的温暖留白"
    };
    const before = JSON.stringify(rawBrief);
    const { prototypeBrief } = normalizePlanningResult({ deliverables: [{ id: "prd", title: "需求", lines: ["服务预约"] }], prototypeBrief: rawBrief }) as any;
    expect(prototypeBrief.productType).toBe("项目界面");
    expect(prototypeBrief.pageMap[0]).toMatchObject({ title: "首页与服务介绍", purpose: "原型默认入口", primaryAction: "进入预约区域" });
    expect(prototypeBrief.pageMap.every((page: any) => page.route === undefined)).toBe(true);
    expect(prototypeBrief.states[1]).toEqual({ id: "state-2", label: "错误", description: "错误：保留预约输入并说明原因", required: true });
    expect(prototypeBrief.visualDirection.principles).toEqual([rawBrief.visualDirection]);
    expect(JSON.stringify(rawBrief)).toBe(before);
    const corrected = normalizePrototypeBrief({ ...rawBrief, pageMap: rawBrief.pageMap.map((page, index) => ({ ...page, route: index ? "index.html#query" : "index.html" })) }) as any;
    expect(corrected.pageMap.map((page: any) => page.route)).toEqual(["index.html", "index.html#query"]);
  });

  it("explains exact nested planning fields without forcing pages or authentication", () => {
    const prompt = deliverablePlanPrompt({ id: "tool", name: "工具", type: "auto", summary: "本地工具", scope: [], missing: [], materials: [], analysis: { projectKind: "web-app", coreLoop: ["解析", "筛选"], deliveryProfile: { capabilities: ["ui"] } } } as any);
    expect(prompt).toContain("pageMap:[{id,title,purpose,route,primaryAction?}]");
    expect(prompt).toContain("单工作面允许只有 index.html");
    expect(prompt).toContain("不凭空添加登录");
  });

  it("keeps task-only evidence within the selected capability boundary", () => {
    const prompt = taskPackageRebuildPrompt({
      id: "ui-only",
      name: "后台",
      type: "SaaS",
      summary: "可操作的管理工作台",
      scope: ["管理记录", "真实数据持久化"],
      missing: [],
      materials: [],
      analysis: { projectKind: "saas", coreLoop: ["创建记录 → 查看结果"], deliveryProfile: { capabilities: ["ui"], outOfScope: [], outcome: "delivery" } }
    } as any);
    expect(prompt).toContain("当前能力边界为 ui");
    expect(prompt).toContain("验收矩阵不得使用 api 证据类型");
    expect(prompt).toContain("criterion 必须逐字复制对应的 task.lines 原文");
    expect(prompt).toContain("每条 lines");
  });

  it("replays Open Design text-delta event envelopes", () => {
    const payload = {
      events: [
        { event: "start", data: { runId: "probe" } },
        { event: "agent", data: { type: "text_delta", delta: '{"deliverables":[{"id":"task","title":"Probe","lines":[' } },
        { event: "agent", data: { type: "text_delta", delta: '"验证本地 payload 解析" ]}]}' } },
        { event: "end", data: { status: "succeeded" } }
      ]
    };
    expect(normalizePlanningResult(payload)).toEqual({
      deliverables: [{ id: "task", title: "Probe", lines: ["验证本地 payload 解析"] }],
      prototypeBrief: undefined
    });
  });

  it("replays raw Open Design SSE text without treating run metadata as the result", () => {
    const sse = [
      'event: start\ndata: {"runId":"probe"}',
      'event: agent\ndata: {"type":"text_delta","delta":"{\\"deliverables\\":[{\\"id\\":\\"task\\",\\"title\\":\\"Probe\\",\\"lines\\":[\\"SSE\\"]}]}"}',
      'event: end\ndata: {"status":"succeeded"}'
    ].join("\n\n");
    expect(normalizePlanningResult(sse)).toEqual({
      deliverables: [{ id: "task", title: "Probe", lines: ["SSE"] }],
      prototypeBrief: undefined
    });
  });

  it("does not send an already-cancelled model request", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const controller = new AbortController(); controller.abort();
    try {
      await expect(requestModel({} as AgentProfile, {} as AppSettings, [], [], controller.signal)).rejects.toMatchObject({ code: "AGENT_CANCELLED" });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally { fetchMock.mockRestore(); }
  });

  it("aborts an in-flight model request with the caller's timeout reason", async () => {
    const controller = new AbortController();
    const reason = new ProviderRuntimeError("PROTOTYPE_GENERATION_TIMEOUT", "Generation timed out");
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      controller.abort(reason);
    }));
    try {
      await expect(requestModel({ kind: "model", model: "test", endpoint: "http://localhost/test" } as AgentProfile, {} as AppSettings, [], [], controller.signal)).rejects.toBe(reason);
      expect(fetchMock).toHaveBeenCalledOnce();
    } finally { fetchMock.mockRestore(); }
  });

  it("does not start a process when already cancelled", async () => {
    const controller = new AbortController(); controller.abort();
    await expect(runProcess("missing-command", [], process.cwd(), 1000, controller.signal)).rejects.toMatchObject({ code: "AGENT_CANCELLED" });
  });

  it("terminates an in-flight process on cancellation", async () => {
    const controller = new AbortController();
    const result = runProcess(process.execPath, ["-e", "console.log('ready'); setInterval(() => {}, 1000)"], process.cwd(), 10_000, controller.signal, process.env, (_stream, line) => {
      if (line === "ready") controller.abort();
    });
    await expect(result).rejects.toMatchObject({ code: "AGENT_CANCELLED" });
  });

  it("gives visual review enough time to finish beyond the generic request window", () => {
    expect(PROTOTYPE_VISUAL_REVIEW_TIMEOUT_MS).toBe(360_000);
    expect(PROTOTYPE_VISUAL_REVIEW_TIMEOUT_MS).toBeGreaterThan(MODEL_REQUEST_TIMEOUT_MS);
  });

  it("unwraps common visual review response envelopes", () => {
    const review = { overall: "attention", checks: { hierarchy: {} } };
    expect(normalizePrototypeVisualReview({ review })).toEqual(review);
    expect(normalizePrototypeVisualReview([review])).toEqual(review);
  });

  it("unwraps visual review when overall is an object with status and evidence", () => {
    const raw = {
      overall: { status: "attention", evidence: ["桌面首屏明确呈现网上问题主任务"] },
      checks: { hierarchy: { status: "passed", evidence: ["清晰分层"], issues: [] } }
    };
    expect(normalizePrototypeVisualReview(raw)).toEqual({
      overall: "attention",
      evidence: ["桌面首屏明确呈现网上问题主任务"],
      checks: { hierarchy: { status: "passed", evidence: ["清晰分层"], issues: [] } }
    });
  });

  it("unwraps provider-specific visual review envelopes without inventing fields", () => {
    const review = { status: "attention", checks: { hierarchy: {} }, issues: ["层级需要调整"] };
    expect(normalizePrototypeVisualReview({ response: { visual_review: review } })).toEqual({ ...review, overall: "attention" });
    expect(normalizePrototypeVisualReview({ overallStatus: "passed", checks: {} })).toEqual({ overallStatus: "passed", checks: {}, overall: "passed" });
    expect(normalizePrototypeVisualReview({ status: "passed" })).toEqual({ status: "passed" });
  });

  it("joins string-list evidence in finding assessments without accepting malformed values", () => {
    const normalized = normalizePrototypeVisualReview({
      overall: "passed",
      checks: { hierarchy: {}, productFit: {}, completeness: {}, responsive: {} },
      findingAssessments: [{ findingId: "visual-002", status: "resolved", evidence: ["桌面截图", "详情已关闭"], recommendation: ["保留当前筛选状态"] }]
    }) as any;
    expect(normalized.findingAssessments).toEqual([{ findingId: "visual-002", status: "resolved", evidence: "桌面截图；详情已关闭", recommendation: "保留当前筛选状态" }]);
    const malformed = normalizePrototypeVisualReview({
      overall: "passed",
      checks: { hierarchy: {}, productFit: {}, completeness: {}, responsive: {} },
      findingAssessments: [{ findingId: "visual-002", status: "resolved", evidence: ["桌面截图", { detail: "not text" }] }]
    }) as any;
    expect(malformed.findingAssessments[0].evidence).toEqual(["桌面截图", { detail: "not text" }]);
  });

  it("keeps malformed visual review diagnostics explicit", () => {
    expect(prototypeVisualReviewDiagnostic({ providerStatus: "ok" })).toContain("字段 providerStatus");
    expect(prototypeVisualReviewDiagnostic({})).toContain("（空对象）");
    expect(prototypeVisualReviewDiagnostic([])).toContain("返回数组（0 项）");
    expect(prototypeVisualReviewDiagnostic(undefined)).toBe("返回 undefined");
  });

  it("normalizes visual findings into code, asset and preference resolution types", () => {
    expect(normalizePrototypeVisualFinding({ issue: "手机端按钮被遮挡", category: "responsive", requirement_ids: "requirement-1, requirement-2", modules: ["module-home"] }, 0)).toEqual(expect.objectContaining({ resolution: "code", requirementIds: ["requirement-1", "requirement-2"], moduleIds: ["module-home"] }));
    expect(normalizePrototypeVisualFinding({ issue: "手机端按钮被遮挡", category: "responsive" })).toMatchObject({ resolution: "code", resolutionInferred: true });
    expect(normalizePrototypeVisualFinding({ issue: "手机端按钮被遮挡", category: "responsive", resolution: "code" })).not.toHaveProperty("resolutionInferred");
    expect(normalizePrototypeVisualFinding({ issue: "作品图片仍是占位图", category: "completeness" }, 1)).toEqual(expect.objectContaining({ resolution: "asset" }));
    expect(normalizePrototypeVisualFinding({ issue: "视觉调性属于审美偏好", category: "hierarchy" }, 2)).toEqual(expect.objectContaining({ resolution: "preference" }));
  });

  it("preserves actionable file and verification references from visual findings", () => {
    expect(normalizePrototypeVisualFinding({ issue: "移动端表格溢出", category: "responsive", suggested_file_paths: "styles.css, src/table.tsx", verification_commands: ["pnpm test", "浏览器：手机视口"] })).toEqual(expect.objectContaining({
      suggestedFilePaths: ["styles.css", "src/table.tsx"],
      verificationCommands: ["pnpm test", "浏览器：手机视口"]
    }));
  });

  it("makes visual review status consistent with actionable evidence", () => {
    const passedCheck = { status: "passed" as const, evidence: ["checked"], issues: [] };
    const base = { overall: "attention" as const, checks: { hierarchy: passedCheck, productFit: passedCheck, completeness: passedCheck, responsive: passedCheck }, evidence: [], issues: [], recommendations: [], findings: [] };
    expect(finalizePrototypeVisualReview(base).overall).toBe("passed");
    const unspecified = finalizePrototypeVisualReview({ ...base, checks: { ...base.checks, responsive: { status: "attention", evidence: ["checked"], issues: [] } } });
    expect(unspecified).toMatchObject({ overall: "attention", issues: [], recommendations: [], findings: [], manualConfirmation: { checkIds: ["responsive"] } });
    expect(visualReviewNeedsAutomaticRepair(unspecified)).toBe(false);
    expect(finalizePrototypeVisualReview({ ...base, overall: "passed", checks: { ...base.checks, responsive: { status: "attention", evidence: ["checked"], issues: [] } } })).toMatchObject({ overall: "attention", manualConfirmation: { checkIds: ["responsive"] } });
    const finding = { id: "overflow", severity: "high" as const, category: "responsive" as const, resolution: "code" as const, viewport: "mobile" as const, target: "main", evidence: "scrollWidth exceeds viewport", issue: "mobile overflow", recommendation: "constrain main width" };
    const normalized = finalizePrototypeVisualReview({ ...base, findings: [finding, { ...finding, id: "duplicate" }] });
    expect(normalized).toMatchObject({ overall: "attention", findings: [{ id: "overflow" }], issues: ["mobile overflow"], recommendations: ["constrain main width"] });
  });

  it("marks incomplete required-state screenshot coverage without inventing a code defect", () => {
    const check = { status: "passed" as const, evidence: ["检查完成"], issues: [] };
    const review = { overall: "passed" as const, checks: { hierarchy: check, productFit: check, completeness: check, responsive: check }, issues: [], findings: [] };
    const stateEvidence = { expectedCount: 4, capturedCount: 3, missing: [{ stateId: "error", label: "错误", viewport: "mobile" as const, interactionId: "show-error", reason: "结果文字不包含：错误" }] };
    const result = applyPrototypeStateEvidence(review, stateEvidence);
    expect(result).toMatchObject({ overall: "attention", checks: { completeness: { status: "attention" } }, stateEvidence });
    expect(result.issues).toEqual([]);
    expect(visualReviewNeedsAutomaticRepair(result)).toBe(false);
    expect(applyPrototypeStateEvidence(review, { expectedCount: 4, capturedCount: 4, missing: [] })).toMatchObject({ overall: "passed", checks: { completeness: { status: "passed" } } });
  });

  it("requires an explicit disposition for every repaired visual finding", () => {
    const passedCheck = { status: "passed" as const, evidence: ["checked"], issues: [] };
    const base = { overall: "passed" as const, checks: { hierarchy: passedCheck, productFit: passedCheck, completeness: passedCheck, responsive: passedCheck }, evidence: [], issues: [], recommendations: [], findings: [] };
    const heading = { id: "heading", severity: "medium" as const, category: "hierarchy" as const, resolution: "code" as const, viewport: "desktop" as const, target: "h1", evidence: "third line is isolated", issue: "heading has a lone line", recommendation: "keep the phrase together" };
    const order = { ...heading, id: "order", category: "responsive" as const, viewport: "mobile" as const, target: ".hero", issue: "supporting content precedes the main message" };
    expect(() => finalizePrototypeVisualReview(base, [heading])).toThrow(/遗漏 heading/);
    expect(() => finalizePrototypeVisualReview({ ...base, findingAssessments: [{ findingId: "heading", status: "resolved", evidence: "two semantic lines" }, { findingId: "heading", status: "resolved", evidence: "duplicate" }] }, [heading])).toThrow(/重复 heading/);
    expect(() => finalizePrototypeVisualReview({ ...base, findingAssessments: [{ findingId: "heading", status: "resolved", evidence: "two semantic lines" }, { findingId: "other", status: "resolved", evidence: "unknown" }] }, [heading])).toThrow(/未知 other/);
    expect(() => finalizePrototypeVisualReview({ ...base, findingAssessments: [{ findingId: "heading", status: "resolved", evidence: "two semantic lines" }] }, [heading, order])).toThrow(/遗漏 order/);
  });

  it("retains unresolved repaired findings even when the reviewer omits them from findings", () => {
    const passedCheck = { status: "passed" as const, evidence: ["checked"], issues: [] };
    const target = { id: "heading", severity: "medium" as const, category: "hierarchy" as const, resolution: "code" as const, viewport: "desktop" as const, target: "h1", evidence: "old evidence", issue: "heading has a lone line", recommendation: "keep the phrase together" };
    const review = finalizePrototypeVisualReview({
      overall: "passed", checks: { hierarchy: passedCheck, productFit: passedCheck, completeness: passedCheck, responsive: passedCheck }, evidence: [], issues: [], recommendations: [], findings: [],
      findingAssessments: [{ findingId: "heading", status: "unresolved", evidence: "current screenshot still has a lone third line", recommendation: "use a measured container breakpoint" }]
    }, [target]);
    expect(review).toMatchObject({ overall: "attention", findings: [{ id: "heading", evidence: "current screenshot still has a lone third line", recommendation: "use a measured container breakpoint" }], findingAssessments: [{ findingId: "heading", status: "unresolved" }] });
    expect(review.issues).toContain("heading has a lone line");
  });

  it("removes an explicitly resolved repair target while preserving unrelated findings", () => {
    const passedCheck = { status: "passed" as const, evidence: ["checked"], issues: [] };
    const target = { id: "heading", severity: "medium" as const, category: "hierarchy" as const, resolution: "code" as const, viewport: "desktop" as const, target: "h1", evidence: "old evidence", issue: "heading has a lone line", recommendation: "keep the phrase together" };
    const asset = { ...target, id: "photos", severity: "high" as const, category: "productFit" as const, resolution: "asset" as const, issue: "real photos are missing" };
    const review = finalizePrototypeVisualReview({
      overall: "attention", checks: { hierarchy: passedCheck, productFit: passedCheck, completeness: passedCheck, responsive: passedCheck }, evidence: [], issues: [], recommendations: [], findings: [target, asset],
      findingAssessments: [{ findingId: "heading", status: "resolved", evidence: "desktop screenshot shows two complete lines" }]
    }, [target]);
    expect(review.findings).toEqual([asset]);
    expect(review.overall).toBe("attention");
    expect(review.findingAssessments).toEqual([{ findingId: "heading", status: "resolved", evidence: "desktop screenshot shows two complete lines" }]);
  });

  it("repairs only code findings and stops when the same finding repeats", () => {
    const code = { id: "overflow", severity: "high" as const, category: "responsive" as const, resolution: "code" as const, viewport: "mobile" as const, target: "main", evidence: "overflow", issue: "mobile overflow", recommendation: "fix width" };
    const asset = { ...code, id: "photo", resolution: "asset" as const, issue: "missing photo" };
    expect(visualReviewNeedsAutomaticRepair({ overall: "attention", issues: [asset.issue], findings: [asset] })).toBe(false);
    expect(visualReviewNeedsAutomaticRepair({ overall: "attention", issues: [code.issue], findings: [code] })).toBe(true);
    expect(visualReviewImproved({ findings: [code], issues: [code.issue] }, { findings: [{ ...code, id: "same" }], issues: [code.issue] })).toBe(false);
    expect(visualReviewImproved({ findings: [code], issues: [code.issue] }, { findings: [{ ...code, severity: "low", issue: "minor spacing", id: "spacing" }], issues: ["minor spacing"] })).toBe(true);
    expect(visualReviewImproved({ findings: [], issues: ["主操作层级不足"] }, { findings: [], issues: ["主操作层级不足"] })).toBe(false);
    expect(visualReviewImproved({ findings: [], issues: ["主操作层级不足"] }, { findings: [], issues: [] })).toBe(true);
  });
  it("does not auto-repair text-only or unscoped reviews seen in saved fixtures", () => {
    // ERP v1: a concrete mobile complaint, but no target or structured finding.
    expect(visualReviewNeedsAutomaticRepair({ overall: "attention", issues: ["移动端订单表格依赖隐藏的横向滚动，关键金额和状态首屏不可见；应改为订单卡片。"], findings: [] })).toBe(false);
    // SaaS v5: attention without a defect; the legacy fallback is not a repair target.
    expect(visualReviewNeedsAutomaticRepair({ overall: "attention", issues: ["视觉评审将 responsive 标记为需关注，但未返回具体问题；需要人工确认后再决定是否修复。"], findings: [] })).toBe(false);
    // Tool v3: a positive verification note was historically stored as a code finding.
    const verificationNote = { id: "state-contract", severity: "medium" as const, category: "completeness" as const, target: "artifact/index.html", issue: "状态壳已结构化，可由脚本切换。", evidence: "入口声明状态", recommendation: "在浏览器取证中逐一验证互斥和可达性。" };
    expect(visualReviewNeedsAutomaticRepair({ overall: "attention", issues: [], findings: [verificationNote] })).toBe(false);
    // ERP v4: a scoped code finding still enters the bounded repair path.
    expect(visualReviewNeedsAutomaticRepair({ overall: "failed", issues: ["采购入库和库存联动不可执行"], findings: [{ ...verificationNote, id: "F-001", resolution: "code", target: "采购订单与入库及库存台账", issue: "采购入库和库存联动不可执行", recommendation: "补齐入库流转与库存变更" }] })).toBe(true);
    expect(visualReviewNeedsAutomaticRepair({ overall: "attention", issues: ["手机端按钮被遮挡"], findings: [{ ...verificationNote, resolution: "code", resolutionInferred: true, issue: "手机端按钮被遮挡" }] })).toBe(false);
  });
  it("resolves CLI commands without loading login shell startup files", () => {
    expect(commandLookupShellArguments("codex")).toEqual(["-c", "command -v -- 'codex'"]);
  });

  it("falls back to the app workspace when the configured Agent workspace no longer exists", () => {
    expect(resolveAgentWorkspace("/tmp/specpilot-missing-workspace")).toBe(process.cwd());
  });

  it("keeps grouped scope details when an Agent returns an object instead of a flat list", () => {
    expect(normalizeAnalysisList({ keyPages: ["经营概览", "库存管理"], goals: "真实持久化" })).toEqual([
      "keyPages: 经营概览",
      "keyPages: 库存管理",
      "goals: 真实持久化"
    ]);
  });

  it("normalizes generated task evidence by exact criterion text and falls back for missing entries", () => {
    expect(normalizeGeneratedAcceptanceEvidenceMatrix(
      ["实现首页交互", "实现订单 API"],
      [
        { criterion: "实现订单 API", evidenceKinds: ["test", "api", "database"] },
        { criterion: "不属于任务的标准", evidenceKinds: ["browser"] }
      ]
    )).toEqual([
      { criterion: "实现首页交互", evidenceKinds: ["test", "page", "browser"] },
      { criterion: "实现订单 API", evidenceKinds: ["test", "api", "database"] }
    ]);
  });

  it("recovers only timed-out prototypes that already contain a real entry page", () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-prototype-recovery-"));
    const artifact = join(root, "artifact");
    try {
      expect(shouldRecoverPrototypeContract(new ProviderRuntimeError("AGENT_TIMEOUT", "timeout"), root)).toBe(false);
      mkdirSync(artifact);
      writeFileSync(join(artifact, "index.html"), "<!doctype html>", "utf8");
      expect(shouldRecoverPrototypeContract(new ProviderRuntimeError("AGENT_TIMEOUT", "timeout"), root)).toBe(true);
      expect(shouldRecoverPrototypeContract(new ProviderRuntimeError("AGENT_EXECUTION_FAILED", "failed"), root)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("lets a timed-out scoped candidate enter the shared validator without another edit", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-targeted-timeout-"));
    const artifact = join(root, "artifact");
    try {
      mkdirSync(artifact);
      writeFileSync(join(artifact, "index.html"), "<!doctype html>", "utf8");
      const recoverContract = vi.fn(async () => {});
      await recoverPrototypeEditTimeout(new ProviderRuntimeError("AGENT_TIMEOUT", "timeout"), root, true, recoverContract);
      expect(recoverContract).not.toHaveBeenCalled();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("atomically seeds a scoped candidate from the formal snapshot and detects only content changes", () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-targeted-seed-"));
    try {
      mkdirSync(join(root, "current-artifact", "scripts"), { recursive: true });
      writeFileSync(join(root, "current-artifact/index.html"), "<!doctype html><script src='scripts/app.js'></script>", "utf8");
      writeFileSync(join(root, "current-artifact/scripts/app.js"), "const formal = true;", "utf8");
      writeFileSync(join(root, "current-artifact/specpilot-interactions.json"), "{\"contractVersion\":1}", "utf8");

      seedTargetedPrototypeCandidate(root);

      expect(readFileSync(join(root, "artifact/scripts/app.js"), "utf8")).toBe("const formal = true;");
      expect(prototypeCandidateChanged(root)).toBe(false);
      expect(existsSync(join(root, ".targeted-candidate-seed"))).toBe(false);
      writeFileSync(join(root, "artifact/scripts/app.js"), "const formal = false;", "utf8");
      expect(prototypeCandidateChanged(root)).toBe(true);
      expect(readFileSync(join(root, "current-artifact/scripts/app.js"), "utf8")).toBe("const formal = true;");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("classifies a scoped no-write timeout as unchanged without starting contract recovery", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-targeted-unchanged-"));
    try {
      mkdirSync(join(root, "current-artifact"), { recursive: true });
      writeFileSync(join(root, "current-artifact/index.html"), "<!doctype html>", "utf8");
      writeFileSync(join(root, "current-artifact/app.js"), "const formal = true;", "utf8");
      seedTargetedPrototypeCandidate(root);
      const recoverContract = vi.fn(async () => {});

      await expect(recoverPrototypeEditTimeout(new ProviderRuntimeError("AGENT_TIMEOUT", "timeout"), root, true, recoverContract)).rejects.toMatchObject({ code: "PROTOTYPE_REPAIR_UNCHANGED" });

      expect(recoverContract).not.toHaveBeenCalled();
      expect(readFileSync(join(root, "current-artifact/app.js"), "utf8")).toBe("const formal = true;");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("lets a scoped partial-write timeout continue without a contract-recovery Agent call", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-targeted-partial-"));
    try {
      mkdirSync(join(root, "current-artifact"), { recursive: true });
      writeFileSync(join(root, "current-artifact/index.html"), "<!doctype html>", "utf8");
      writeFileSync(join(root, "current-artifact/app.js"), "const formal = true;", "utf8");
      seedTargetedPrototypeCandidate(root);
      writeFileSync(join(root, "artifact/app.js"), "const partial = true;", "utf8");
      const recoverContract = vi.fn(async () => {});

      await recoverPrototypeEditTimeout(new ProviderRuntimeError("AGENT_TIMEOUT", "timeout"), root, true, recoverContract);

      expect(recoverContract).not.toHaveBeenCalled();
      expect(prototypeCandidateChanged(root)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps contract recovery for full generation timeouts", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-full-timeout-"));
    const artifact = join(root, "artifact");
    try {
      mkdirSync(artifact);
      writeFileSync(join(artifact, "index.html"), "<!doctype html>", "utf8");
      const recoverContract = vi.fn(async () => {});
      await recoverPrototypeEditTimeout(new ProviderRuntimeError("AGENT_TIMEOUT", "timeout"), root, false, recoverContract);
      expect(recoverContract).toHaveBeenCalledOnce();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    [new ProviderRuntimeError("AGENT_CANCELLED", "cancelled"), true],
    [new ProviderRuntimeError("AGENT_EXECUTION_FAILED", "failed"), true],
    [new ProviderRuntimeError("AGENT_TIMEOUT", "timeout"), false]
  ])("does not recover cancellation, ordinary failure, or a timeout without a candidate", async (error, withCandidate) => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-timeout-rejected-"));
    try {
      if (withCandidate) {
        mkdirSync(join(root, "artifact"));
        writeFileSync(join(root, "artifact/index.html"), "<!doctype html>", "utf8");
      }
      const recoverContract = vi.fn(async () => {});
      await expect(recoverPrototypeEditTimeout(error, root, true, recoverContract)).rejects.toBe(error);
      expect(recoverContract).not.toHaveBeenCalled();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("preserves handoff envelopes containing nested pages or tasks", () => {
    const brief = { goal: "审批", pages: [{ id: "home", title: "首页" }], states: [], checks: [], journey: [] };
    expect(parseJson(JSON.stringify(brief))).toEqual(brief);
    const plan = { tasks: [{ title: "核对", acceptance: "金额正确", verify: "pnpm test" }] };
    expect(parseJson(JSON.stringify(plan))).toEqual(plan);
  });

  it("ignores standalone primitive lines inside a multiline JSON response", () => {
    expect(parseJson('```json\n{\n  "contractVersion":\n  1,\n  "entryPath": "index.html"\n}\n```')).toEqual({ contractVersion: 1, entryPath: "index.html" });
  });

  it("extracts the final balanced object after provider diagnostics", () => {
    const output = [
      "diagnostic: {not-json}",
      "provider: reconnecting",
      "response:",
      JSON.stringify({ layout: { mobileRule: "标题与日期分离" }, acceptanceCriteria: ["通过移动端验收"] }, null, 2)
    ].join("\n");
    expect(parseJson(output)).toEqual({ layout: { mobileRule: "标题与日期分离" }, acceptanceCriteria: ["通过移动端验收"] });
  });

  it("extracts full deliverables object from markdown when nested lines contain valid JSON fragments", () => {
    const markdown = [
      "Here is the deliverable plan:",
      "```json",
      "{",
      '  "deliverables": [',
      '    { "id": "prd", "title": "PRD", "lines": ["a", "b", "c", "d"] }',
      "  ],",
      '  "prototypeBrief": { "version": 1 }',
      "}",
      "```",
      "Hope this helps!"
    ].join("\n");
    expect(parseJson(markdown)).toEqual({
      deliverables: [{ id: "prd", title: "PRD", lines: ["a", "b", "c", "d"] }],
      prototypeBrief: { version: 1 }
    });
  });

  it("preserves root deliverables object even when nested fields contain JSON strings or content", () => {
    const raw = JSON.stringify({
      deliverables: [{ id: "prd", title: "PRD", lines: ["a", "b", "c", "d"] }],
      prototypeBrief: {
        version: 1,
        pageMap: [{ id: "dash", title: "看板", purpose: "查看", route: "index.html", content: '{"widget": "chart"}' }]
      }
    });
    expect(parseJson(raw)).toEqual({
      deliverables: [{ id: "prd", title: "PRD", lines: ["a", "b", "c", "d"] }],
      prototypeBrief: {
        version: 1,
        pageMap: [{ id: "dash", title: "看板", purpose: "查看", route: "index.html", content: '{"widget": "chart"}' }]
      }
    });
  });

  it("repairs unclosed trailing braces when an Agent output drops closing brackets", () => {
    const raw = JSON.stringify({
      deliverables: [{ id: "prd", title: "PRD", lines: ["a", "b", "c", "d"] }],
      prototypeBrief: { version: 1, productType: "saas" }
    });
    // Drop the final "}" so it is unclosed
    const unclosed = raw.slice(0, -1);
    expect(parseJson(unclosed)).toEqual({
      deliverables: [{ id: "prd", title: "PRD", lines: ["a", "b", "c", "d"] }],
      prototypeBrief: { version: 1, productType: "saas" }
    });
  });

  it("normalizes compact prototype attribute assertions returned by an Agent", () => {
    expect(normalizePrototypeExpectedAttribute("aria-pressed=true")).toEqual({ name: "aria-pressed", value: "true" });
    expect(normalizePrototypeExpectedAttribute('{"name":"data-state","value":"done"}')).toEqual({ name: "data-state", value: "done" });
    expect(normalizePrototypeExpectedAttribute({ name: "disabled", value: "true" })).toEqual({ name: "disabled", value: "true" });
  });

  it("normalizes compact prototype interaction manifests returned by an Agent", () => {
    expect(normalizePrototypeManifest({ contractVersion: 1, entryPath: "index.html", interactions: [{ id: "filter", name: "筛选订单", action: "click", selector: "[data-action=filter]", expectedSelector: "#result", expectedText: "已筛选" }] })).toEqual({
      contractVersion: 1,
      entryPath: "index.html",
      interactions: [{ id: "filter", name: "筛选订单", label: "筛选订单", description: "筛选订单", action: "click", selector: "[data-action=filter]", expectedSelector: "#result", expectedText: "已筛选", steps: [{ action: "click", selector: "[data-action=filter]" }], expected: { selector: "#result", text: "已筛选" } }]
    });
  });

  it("normalizes a single audience string in the prototype brief", () => {
    expect(normalizePrototypeBrief({ audience: "企业管理员", goal: "统一管理库存" })).toEqual({ audience: ["企业管理员"], goal: "统一管理库存" });
  });

  it("normalizes structured prototype review notes returned by an Agent", () => {
    expect(normalizePrototypeReviewNote({ issue: "缺少加载状态", severity: "medium" })).toBe("缺少加载状态");
    expect(normalizePrototypeReviewNote({ recommendation: "补充错误反馈" })).toBe("补充错误反馈");
    expect(normalizePrototypeReviewNote("保持当前结构")).toBe("保持当前结构");
  });

  it("normalizes structured visual findings while marking inferred repair classification", () => {
    expect(normalizePrototypeVisualFinding({ id: "mobile-nav", severity: "critical", category: "responsive", viewport: "mobile", selector: ".nav", evidence: "导航被截断", issue: "手机端导航溢出", fix: "将导航折叠为横向滚动" })).toEqual({
      id: "mobile-nav", severity: "blocker", category: "responsive", resolution: "code", resolutionInferred: true, viewport: "mobile", target: ".nav", evidence: "导航被截断", issue: "手机端导航溢出", recommendation: "将导航折叠为横向滚动"
    });
    expect(normalizePrototypeVisualFinding("补充空状态")).toMatchObject({ severity: "medium", category: "completeness", issue: "补充空状态" });
  });

  it("classifies transient upstream failures for bounded retry", () => {
    expect(isTransientProviderFailure(new Error("unexpected status 503 Service Unavailable"))).toBe(true);
    expect(isTransientProviderFailure(new Error("server_overloaded"))).toBe(true);
    expect(isTransientProviderFailure(new Error("Selected model is at capacity. Please try a different model."))).toBe(true);
    expect(isTransientProviderFailure(providerProcessFailure("Codex", "ERROR: Selected model is at capacity. Please try a different model."))).toBe(true);
    expect(isTransientProviderFailure(new ProviderRuntimeError("AGENT_TIMEOUT", "codex 执行超时"))).toBe(false);
    expect(isTransientProviderFailure(new Error("ERROR: Reconnecting... 1/5"))).toBe(true);
    expect(isTransientProviderFailure(new Error("Our servers are currently overloaded. Please try again later."))).toBe(true);
    expect(isTransientProviderFailure(new Error("invalid prototype JSON"))).toBe(false);
  });

  it("preserves a reviewed prototype when visual repair infrastructure is unavailable", () => {
    expect(shouldPreservePrototypeAfterVisualRepairFailure(new Error("auth_unavailable: invalidated oauth token"))).toBe(true);
    expect(shouldPreservePrototypeAfterVisualRepairFailure(new ProviderRuntimeError("AGENT_TIMEOUT", "timeout"))).toBe(true);
    expect(shouldPreservePrototypeAfterVisualRepairFailure(new Error("implementation contract is invalid"))).toBe(false);
  });

  it("normalizes visual direction objects and strings into the brief list format", () => {
    expect(normalizePrototypeBriefVisualDirection({ palette: { primary: "#123456" }, typography: "清晰易读", layout: ["双栏"] })).toEqual({
      principles: undefined,
      palette: ["primary: #123456"],
      typography: ["清晰易读"],
      layout: ["双栏"],
      components: undefined
    });
  });

  it("bounds verbose brief direction entries before schema validation", () => {
    const normalized = normalizePrototypeBriefVisualDirection({ palette: ["x".repeat(400)], components: Array.from({ length: 20 }, (_, index) => `component-${index}`) }) as { palette: string[]; components: string[] };
    expect(normalized.palette).toEqual(["x".repeat(160)]);
    expect(normalized.components).toHaveLength(16);
  });

  it("streams complete lines and flushes a final partial line while preserving output", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-provider-output-"));
    const command = join(root, "fixture-output.sh");
    writeFileSync(command, "#!/bin/sh\nprintf 'first\\npart'; sleep 0.05; printf 'ial\\n'; printf 'warn\\n' >&2; printf 'tail'", "utf8");
    chmodSync(command, 0o755);
    try {
      const output: Array<[string, string]> = [];
      const result = await runProcess(command, [], root, 5000, undefined, process.env, (stream, line) => output.push([stream, line]));
      expect(result).toEqual(expect.objectContaining({ code: 0, stdout: "first\npartial\ntail", stderr: "warn\n" }));
      expect(output).toEqual([
        ["stdout", "first"],
        ["stdout", "partial"],
        ["stderr", "warn"],
        ["stdout", "tail"]
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("forwards structured Agent text deltas without exposing protocol envelopes", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-provider-delta-"));
    const command = join(root, "fixture-agent.sh");
    const events = [
      { type: "message", role: "assistant", content: "第一段" },
      { type: "message", role: "assistant", content: "第二段" },
      { type: "result", status: "success" }
    ].map((event) => JSON.stringify(event));
    writeFileSync(command, `#!${process.execPath}\nfor (const line of ${JSON.stringify(events)}) console.log(line);`, "utf8");
    chmodSync(command, 0o755);
    try {
      const deltas: string[] = [];
      const result = await runProcess(command, [], root, 5000, undefined, process.env, undefined, undefined, "gemini-jsonl", "off", undefined, undefined, text => deltas.push(text));
      expect(result.code).toBe(0);
      expect(deltas).toEqual(["第一段", "第二段"]);
      expect(result.stdout).toBe("第一段第二段");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("settles when a provider exits but a descendant keeps its output pipe open", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-provider-exit-"));
    const command = join(root, "fixture-exit.sh");
    writeFileSync(command, "#!/bin/sh\n(sleep 2) &\nprintf 'done\\n'\nexit 0\n", "utf8");
    chmodSync(command, 0o755);
    try {
      const startedAt = Date.now();
      const result = await runProcess(command, [], root, 5000);
      expect(result).toEqual(expect.objectContaining({ code: 0, stdout: "done\n" }));
      expect(Date.now() - startedAt).toBeLessThan(4500);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("kills a late-writing descendant before a timed-out provider settles", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-provider-late-write-"));
    const marker = join(root, "late-write");
    const descendant = `process.on('SIGTERM', () => {}); setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'late'), 2800); setInterval(() => {}, 100);`;
    const script = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}], {stdio:'ignore'}); console.log('ready'); setInterval(() => {}, 100);`;
    try {
      await expect(runProcess(process.execPath, ["-e", script], root, 200)).rejects.toMatchObject({ code: "AGENT_TIMEOUT" });
      await new Promise(resolve => setTimeout(resolve, 500));
      expect(existsSync(marker)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 6000);

  it("returns a distinct timeout when a model request never responds", async () => {
    const profile: AgentProfile = { id: "embedded", name: "SpecPilot 内置 Agent", kind: "model", enabled: true, endpoint: "http://model.test", model: "test-model", capabilities: ["analysis"] };
    const settings = { modelEndpoint: "", modelName: "", modelApiKey: "" } as AppSettings;
    vi.stubGlobal("fetch", vi.fn((_input: unknown, init?: { signal?: AbortSignal }) => new Promise<never>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("request aborted")), { once: true });
    })));
    try {
      await expect(requestModel(profile, settings, [{ role: "user", content: "ping" }], [], undefined, 10)).rejects.toMatchObject({ code: "MODEL_TIMEOUT" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("routes thinking and review stages through configured model roles", async () => {
    const settings = {
      modelEndpoint: "http://model.test",
      modelName: "default-model",
      modelApiKey: "",
      defaultProviderId: "",
      agentProfiles: [{ id: "embedded", name: "SpecPilot 内置 Agent", kind: "model", enabled: true, capabilities: ["analysis", "planning", "implementation", "testing"] }],
      agentRouting: { thinking: { providerId: "embedded", model: "reasoning-model" }, execution: { providerId: "embedded", model: "coding-model" }, review: { providerId: "" } },
      workspacePath: "/tmp",
      testCommand: "",
      buildCommand: "",
      lintCommand: "",
      typecheckCommand: ""
    } as AppSettings;

    const thinking = await resolveProvider(settings, "analysis", "thinking");
    expect(thinking).toEqual(expect.objectContaining({ id: "embedded", model: "reasoning-model", routeRole: "thinking" }));
    expect(thinking.routeReason).toContain("用户配置");

    const review = await resolveProvider(settings, "testing", "review");
    expect(review).toEqual(expect.objectContaining({ id: "embedded", model: "reasoning-model", routeRole: "review" }));
    expect(review.routeReason).toContain("复用");

    const cliSettings = {
      ...settings,
      defaultProviderId: "opencode",
      agentProfiles: [{ id: "opencode", name: "OpenCode", kind: "cli", enabled: true, command: "true", capabilities: ["analysis", "planning", "implementation", "testing"] }],
      agentRouting: { thinking: { providerId: "opencode", model: "reasoning-cli" }, execution: { providerId: "opencode", model: "coding-cli" }, review: { providerId: "opencode", model: "review-cli" } }
    } as AppSettings;
    const execution = await resolveProvider(cliSettings, "implementation", "execution");
    expect(execution).toEqual(expect.objectContaining({ id: "opencode", model: "coding-cli", routeRole: "execution" }));
  }, 15_000);

  it("passes a role model override to each supported CLI adapter", () => {
    expect(cliArgs("codex", "/workspace", "prompt", "workspace-write", "gpt-cheap")).toContainEqual("--model");
    expect(cliArgs("claude", "/workspace", "prompt", "read-only", "claude-haiku")).toContainEqual("--model");
    expect(cliArgs("opencode", "/workspace", "prompt", "read-only", "openai/gpt-4o-mini")).toContainEqual("--model");
    expect(cliArgs("codex", "/workspace", "prompt", "read-only")).not.toContain("--model");
  });

  it("uses the advertised thinking model for intake and project conversation even when the default Agent is down", async () => {
    const settings = {
      modelEndpoint: "http://model.test", modelName: "", modelApiKey: "",
      defaultProviderId: "codex",
      agentProfiles: getDefaultProfiles().map(profile => ({ ...profile, enabled: profile.id === "embedded" })),
      agentRouting: { thinking: { providerId: "embedded", model: "dialogue-model" }, execution: { providerId: "embedded", model: "coding-model" }, review: { providerId: "" } },
      workspacePath: "", testCommand: "", buildCommand: "", lintCommand: "", typecheckCommand: ""
    } satisfies AppSettings;
    const readiness = await getRuntimeReadiness(settings);
    expect(readiness).toMatchObject({ status: "provider-unavailable", thinkingProvider: { model: "dialogue-model", available: true } });
    const createdAt = "2026-11-27T00:00:00.000Z";
    const project: Project = {
      id: "routing-fixture", name: "样例项目", type: "web-app", summary: "借阅清单", scope: [], missing: [], materials: [],
      sourceIdea: "整理借阅清单", createdAt,
      analysis: { projectKind: "web-app", projectType: "web-app", summary: "借阅清单", coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, source: { providerId: "embedded", providerName: "SpecPilot 内置 Agent", createdAt } }
    };
    const signal = new AbortController().signal;
    const response = (content: string) => Response.json({ choices: [{ message: { content } }] });
    const model = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response('{"action":"reply","text":"首轮回复"}'))
      .mockResolvedValueOnce(response("项目对话回复"));
    vi.stubGlobal("fetch", model);
    try {
      const intake = await workbenchTurn(project, "先做什么？", [], [], undefined, settings, signal);
      const chat = await discussProject({ project, message: "再解释一下", history: [], deliverables: [] }, settings, signal);
      expect(intake.source).toMatchObject({ role: "thinking", model: "dialogue-model" });
      expect(chat.source).toMatchObject({ role: "thinking", model: "dialogue-model" });
      expect(model.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).model)).toEqual(["dialogue-model", "dialogue-model"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("maps SaaS pages to distinct Open Design master templates and renders unified shells", () => {
    const pages = [
      { id: "main", title: "网上问题主工作台", purpose: "全量网上问题台账", route: "index.html", primaryAction: "过滤" },
      { id: "dashboard", title: "个人看板", purpose: "我的待办与SLA预警", route: "dashboard.html", primaryAction: "催办" },
      { id: "responsibility", title: "责任界定与分派", purpose: "责任判定与跨产品协同", route: "responsibility.html", primaryAction: "确认" },
      { id: "poc", title: "POC 与定制风险管理", purpose: "POC定制风险看板", route: "poc-risk.html", primaryAction: "推进" },
      { id: "analytics", title: "分析统计大盘", purpose: "趋势与根因占比", route: "analytics.html", primaryAction: "导出" },
      { id: "admin", title: "系统配置与连接器", purpose: "外部连接器与权限矩阵", route: "system-admin.html", primaryAction: "同步" },
      { id: "auth", title: "账户与安全认证", purpose: "身份与会话管理", route: "auth.html", primaryAction: "登录" }
    ];
    expect(resolveSaaSPageArchetypeTemplate(pages[0], 0)).toBe("saas-dashboard");
    expect(resolveSaaSPageArchetypeTemplate(pages[1], 1)).toBe("okr-operations");
    expect(resolveSaaSPageArchetypeTemplate(pages[2], 2)).toBe("triage-workbench");
    expect(resolveSaaSPageArchetypeTemplate(pages[3], 3)).toBe("kanban-project");
    expect(resolveSaaSPageArchetypeTemplate(pages[4], 4)).toBe("analytics-bi");
    expect(resolveSaaSPageArchetypeTemplate(pages[5], 5)).toBe("admin-console");
    expect(resolveSaaSPageArchetypeTemplate(pages[6], 6)).toBe("auth-portal");

    for (let i = 0; i < pages.length; i += 1) {
      const html = renderSaaSArchetypePage("网上问题分析管理工作台", pages[i], pages, i);
      expect(html).toContain('<header class="topbar"');
      expect(html).toContain('class="side-user"');
      expect(html).toContain(`href="${pages[i].route}" class="nav-item active"`);
    }
  });

  it("uses the selected SaaS starter as the deterministic entry seed", () => {
    const context = {
      selectedAt: "2026-10-23T00:00:00.000Z",
      starter: {
        id: "official_template_od_ai_chat_agent",
        kind: "starter",
        source: "official",
        label: "AI 对话与 Agent 智能体工作台",
        description: "selected starter",
        files: [
          { path: "index.html", content: "<link rel=\"stylesheet\" href=\"styles.css\"><main data-starter-marker=\"STARTER_ENTRY_MARKER\"><h1>Starter</h1></main><script src=\"app.js\"></script>", mimeType: "text/html" },
          { path: "styles.css", content: ":root{--starter-marker:#123456}", mimeType: "text/css" },
          { path: "app.js", content: "window.STARTER_APP_MARKER = true", mimeType: "text/javascript" }
        ]
      },
      assetPacks: []
    } as any;
    expect(resolveSaaSStarterSeed(context)).toMatchObject({
      sourceId: "official_template_od_ai_chat_agent",
      html: "<link rel=\"stylesheet\" href=\"styles.css\"><main data-starter-marker=\"STARTER_ENTRY_MARKER\"><h1>Starter</h1></main><script src=\"app.js\"></script>",
      stylesheet: ":root{--starter-marker:#123456}",
      script: "window.STARTER_APP_MARKER = true"
    });
    const workspace = mkdtempSync(join(tmpdir(), "specpilot-saas-starter-seed-"));
    try {
      const project = {
        id: "saas-starter-seed",
        name: "Selected SaaS",
        summary: "验证选中 SaaS 样板会成为入口基座",
        scope: [],
        missing: [],
        materials: [],
        analysis: { projectKind: "saas", users: [], coreLoop: [] }
      } as any;
      preparePrototypeWorkspace(workspace, project, [] as any, context);
      expect(JSON.parse(readFileSync(join(workspace, "generation-context.json"), "utf8"))).toEqual(context);
      expect(readFileSync(join(workspace, "artifact", "index.html"), "utf8")).toContain("STARTER_ENTRY_MARKER");
      expect(readFileSync(join(workspace, "artifact", "styles.css"), "utf8")).toContain("--starter-marker");
      expect(readFileSync(join(workspace, "artifact", "app.js"), "utf8")).toContain("STARTER_APP_MARKER");
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
    const defaultWorkspace = mkdtempSync(join(tmpdir(), "specpilot-saas-default-seed-"));
    try {
      const project = {
        id: "saas-default-seed",
        name: "Default SaaS",
        summary: "验证未选样板时不写入平台默认母版",
        scope: [],
        missing: [],
        materials: [],
        analysis: { projectKind: "saas", users: [], coreLoop: [] }
      } as any;
      preparePrototypeWorkspace(defaultWorkspace, project, [] as any);
      expect(existsSync(join(defaultWorkspace, "artifact", "index.html"))).toBe(false);
      expect(existsSync(join(defaultWorkspace, "artifact", "shell.css"))).toBe(false);
    } finally {
      rmSync(defaultWorkspace, { recursive: true, force: true });
    }
  });

  it("seeds a new frozen brief instead of reusing a stale interaction contract", () => {
    const workspace = mkdtempSync(join(tmpdir(), "specpilot-brief-drift-seed-"));
    try {
      const project = {
        id: "brief-drift",
        name: "摄影官网",
        summary: "展示作品并完成预约",
        scope: [],
        missing: [],
        materials: [],
        analysis: { projectKind: "website", users: ["访客"], coreLoop: ["浏览作品", "提交预约"] }
      } as any;
      const briefV2 = (snapshotId: string) => ({
        version: 2,
        snapshotId,
        createdAt: "2026-10-23T00:00:00.000Z",
        productType: "website",
        audience: ["访客"],
        goal: "完成预约",
        facts: ["展示作品"],
        assumptions: [],
        modules: [{ id: "module-home", pageId: "home", title: "首页", purpose: "展示作品" }],
        pageMap: [{ id: "home", title: "首页", purpose: "展示作品", route: "index.html" }],
        states: [{ id: "initial", label: "初始", description: "等待操作", required: true }],
        visualDirection: { principles: ["清晰"], palette: ["暖色"], typography: ["易读"], layout: ["主流程优先"], components: ["按钮"] },
        designSystem: { source: "selected", label: "Editorial", tokenFiles: [] },
        assetBindings: [],
        interactionRequirements: [{ id: "requirement-1", label: "浏览作品" }],
        viewports: [{ id: "desktop", width: 1440, height: 900, acceptanceCriteria: ["首屏可见"] }, { id: "mobile", width: 390, height: 844, acceptanceCriteria: ["无溢出"] }],
        acceptanceCriteria: ["浏览作品"]
      });
      const previous = {
        contractVersion: 1,
        entryPath: "index.html",
        files: [{ path: "index.html", mimeType: "text/html", content: "<!doctype html><html><main>旧页面</main></html>" }],
        interactions: [{ id: "old-v1", label: "旧交互", description: "旧交互", steps: [{ action: "click", selector: "#old" }], expected: { selector: "#old" }, moduleIds: ["old-module"], requirementIds: ["old-requirement"], fileDependencies: ["index.html"] }],
        brief: briefV2("old-snapshot")
      };
      preparePrototypeWorkspace(workspace, project, [] as any, { assetPacks: [] } as any, previous as any, briefV2("new-snapshot") as any);
      const seededBrief = JSON.parse(readFileSync(join(workspace, "current-artifact/specpilot-brief.json"), "utf8"));
      const seededManifest = JSON.parse(readFileSync(join(workspace, "current-artifact/specpilot-interactions.json"), "utf8"));
      expect(seededBrief.snapshotId).toBe("new-snapshot");
      expect(seededManifest.interactions.map((item: { id: string }) => item.id)).not.toContain("old-v1");
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("builds hierarchical navigation with sections and submenus for multi-page SaaS prototypes", () => {
    const multiPages = [
      { id: "index", title: "设备管理工作台", purpose: "全局设备概况", route: "index.html" },
      { id: "analytics", title: "设备统计大盘", purpose: "大盘统计与趋势", route: "analytics.html" },
      { id: "catalog", title: "产品目录管理", purpose: "四级目录管理", route: "catalog.html" },
      { id: "versions", title: "版本与规则库管理", purpose: "规则库与升级包", route: "versions.html" },
      { id: "version-publish", title: "版本发布", purpose: "新建发布流程", route: "versions-new.html", parent: "versions" },
      { id: "version-detail", title: "版本详情", purpose: "版本详情与影响设备", route: "versions-versionId.html", parent: "versions" },
      { id: "devices", title: "设备列表", purpose: "设备资产台账", route: "devices.html" },
      { id: "device-detail", title: "设备详情", purpose: "组件版本与维保", route: "devices-deviceId.html", parent: "devices" },
      { id: "hw-sync", title: "HW 规则库同步", purpose: "外部同步任务", route: "hw-sync.html" },
      { id: "system-admin", title: "系统配置与权限管理", purpose: "RBAC与配置", route: "system-admin.html" },
      { id: "audit", title: "审计日志", purpose: "不可篡改审计", route: "audit.html" },
      { id: "auth", title: "账户与认证", purpose: "登录认证", route: "login.html" }
    ];

    // Check on root page
    const rootHtml = buildHierarchicalNavigationHtml(multiPages, multiPages[0], "在线设备升级管理平台");
    expect(rootHtml).toContain('<div class="side-section">工作台与监控</div>');
    expect(rootHtml).toContain('<div class="side-section">版本发布中心</div>');
    expect(rootHtml).toContain('<div class="side-section">设备资产与同步</div>');
    expect(rootHtml).toContain('<div class="side-section">系统运维与审计</div>');
    expect(rootHtml).toContain('href="index.html" class="nav-item active"');
    expect(rootHtml).toContain('href="versions.html" class="nav-item has-sub"');
    expect(rootHtml).toContain('href="versions-new.html" class="nav-item nav-sub-item"');
    // Standalone login page must not appear in sidebar navigation
    expect(rootHtml).not.toContain('href="login.html"');

    // Check on child page: versions-new.html
    const childHtml = buildHierarchicalNavigationHtml(multiPages, multiPages[4], "在线设备升级管理平台");
    expect(childHtml).toContain('class="nav-group expanded"');
    expect(childHtml).toContain('href="versions.html" class="nav-item has-sub parent-active"');
    expect(childHtml).toContain('href="versions-new.html" class="nav-item nav-sub-item active"');

    // Check full rendered HTML page contains the hierarchical nav, topbar, logout button, and no BUG-4688 leakage
    const fullHtml = renderSaaSArchetypePage("在线设备升级管理平台", multiPages[4], multiPages, 4);
    expect(fullHtml).toContain('<nav class="nav">');
    expect(fullHtml).toContain('<div class="side-section">版本发布中心</div>');
    expect(fullHtml).toContain('href="versions-new.html" class="nav-item nav-sub-item active"');
    expect(fullHtml).toContain('data-action="logout"');
    expect(fullHtml).not.toContain("BUG-4688");
    expect(fullHtml).not.toContain("存量待闭环问题");
    expect(fullHtml).not.toContain("RayScan");
    expect(fullHtml).not.toContain("禅道");
  });

  it("adapts navigation, interactions, and shell styles for emerald-slate-workbench and crud-workflow starters", () => {
    const workspaceEmerald = mkdtempSync(join(tmpdir(), "specpilot-emerald-seed-"));
    const workspaceCrud = mkdtempSync(join(tmpdir(), "specpilot-crud-seed-"));
    try {
      const project = {
        id: "starter-contract-check",
        name: "星云服务治理中台",
        summary: "多集群服务拓扑与资产全生命周期治理",
        scope: [],
        missing: [],
        materials: [],
        analysis: { projectKind: "saas", users: ["运维工程师"], coreLoop: ["检索服务", "下发配置"] }
      } as any;
      const brief = {
        version: 2 as const,
        snapshotId: "snap-starter-contract",
        createdAt: "2026-10-27T00:00:00.000Z",
        productType: "saas",
        audience: ["运维工程师"],
        goal: "统一治理微服务与基础设施资产",
        facts: ["支持多集群与台账管理"],
        assumptions: [],
        modules: [
          { id: "mod-mesh", pageId: "index", title: "服务网格总览", purpose: "监控集群与金丝雀流量" },
          { id: "mod-assets", pageId: "assets", title: "设备台账管理", purpose: "管理设备生命周期" }
        ],
        pageMap: [
          { id: "index", title: "服务网格总览", purpose: "监控集群与金丝雀流量", route: "index.html" },
          { id: "assets", title: "设备台账管理", purpose: "管理设备生命周期", route: "assets.html" }
        ],
        states: [{ id: "populated", label: "正常数据", description: "默认展示列表", required: true }],
        visualDirection: { principles: ["清晰"], palette: ["深岩翡翠"], typography: ["等宽数字"], layout: ["工作台"], components: ["表格"] },
        designSystem: { source: "selected" as const, label: "Dashboard", tokenFiles: [] },
        assetBindings: [],
        interactionRequirements: [
          { id: "req-1", label: "检索并调配服务" },
          { id: "req-2", label: "导出或发布验证" },
          { id: "req-3", label: "保存配置" }
        ],
        viewports: [{ id: "desktop" as const, width: 1440, height: 900, acceptanceCriteria: ["首屏可见"] }],
        acceptanceCriteria: ["核心交互可用"]
      };

      const emeraldStarter = getOfficialMaterial("official_template_emerald_slate_workbench")!;
      const crudStarter = getOfficialMaterial("official_template_crud_workflow")!;

      preparePrototypeWorkspace(
        workspaceEmerald,
        project,
        [] as any,
        {
          starter: {
            id: emeraldStarter.id,
            source: "official",
            kind: "starter",
            label: emeraldStarter.label,
            category: emeraldStarter.category,
            version: emeraldStarter.version,
            files: emeraldStarter.files
          },
          assetPacks: []
        } as any,
        undefined,
        brief as any
      );

      const emeraldIndex = readFileSync(join(workspaceEmerald, "artifact", "index.html"), "utf8");
      const emeraldManifest = JSON.parse(readFileSync(join(workspaceEmerald, "artifact", "specpilot-interactions.json"), "utf8"));
      expect(emeraldIndex).toEqual(emeraldStarter.files.find(file => file.path === "index.html")?.content);
      expect(existsSync(join(workspaceEmerald, "artifact/assets.html"))).toBe(false);
      expect(existsSync(join(workspaceEmerald, "artifact/shell.css"))).toBe(false);
      expect(emeraldManifest.interactions).toEqual([]);

      preparePrototypeWorkspace(
        workspaceCrud,
        project,
        [] as any,
        {
          starter: {
            id: crudStarter.id,
            source: "official",
            kind: "starter",
            label: crudStarter.label,
            category: crudStarter.category,
            version: crudStarter.version,
            files: crudStarter.files
          },
          assetPacks: []
        } as any,
        undefined,
        brief as any
      );

      const crudIndex = readFileSync(join(workspaceCrud, "artifact", "index.html"), "utf8");
      const crudManifest = JSON.parse(readFileSync(join(workspaceCrud, "artifact", "specpilot-interactions.json"), "utf8"));
      expect(crudIndex).toEqual(crudStarter.files.find(file => file.path === "index.html")?.content);
      expect(readFileSync(join(workspaceCrud, "artifact/styles.css"), "utf8")).toEqual(crudStarter.files.find(file => file.path === "styles.css")?.content);
      expect(existsSync(join(workspaceCrud, "artifact/shell.css"))).toBe(false);
      expect(existsSync(join(workspaceCrud, "artifact/create.html"))).toBe(false);
      expect(crudManifest.interactions).toEqual([]);
    } finally {
      rmSync(workspaceEmerald, { recursive: true, force: true });
      rmSync(workspaceCrud, { recursive: true, force: true });
    }
  });

  describe("AgentRunState & embedded model agent guardrails", () => {
    function toolCall(name: string, args: Record<string, unknown>, id = name) {
      return { id, function: { name, arguments: JSON.stringify(args) } };
    }

    function mockModelSequence(turns: Record<string, unknown>[], requests: Array<{ messages: Array<{ role: string; content: string }> }> = []) {
      let index = 0;
      return vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        requests.push(JSON.parse(String(init?.body)));
        const message = turns[index++] || { content: "done" };
        return new Response(JSON.stringify({ choices: [{ message }] }), { status: 200 });
      });
    }

    const modelProfile: AgentProfile = {
      id: "embedded",
      name: "Built-in Model",
      kind: "model",
      endpoint: "http://127.0.0.1:19999/v1",
      model: "test-model",
      apiKey: "test-key",
      enabled: true,
      capabilities: ["implementation"]
    };
    const modelSettings: AppSettings = {
      defaultProviderId: "embedded",
      workspacePath: "/tmp",
      modelEndpoint: "http://127.0.0.1:19999/v1",
      modelName: "test-model",
      modelApiKey: "test-key",
      testCommand: "",
      lintCommand: "",
      typecheckCommand: "",
      buildCommand: "",
      agentProfiles: [modelProfile],
      agentRouting: {
        thinking: { providerId: "embedded" },
        execution: { providerId: "embedded" },
        review: { providerId: "embedded" }
      }
    };

    it("retains and recovers Step 1 objective and completed step evidence at turn 7", async () => {
      const workspace = mkdtempSync(join(tmpdir(), "specpilot-runstate-turn7-"));
      writeFileSync(join(workspace, "src-a.ts"), "export const a = 1;\n", "utf8");
      writeFileSync(join(workspace, "src-b.ts"), "export const b = 2;\n", "utf8");
      const capturedSystemMessages: string[] = [];
      let callIndex = 0;
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        callIndex += 1;
        const body = JSON.parse(String(init?.body || "{}"));
        capturedSystemMessages.push(String(body.messages?.[0]?.content || ""));
        const turnActions: Record<number, unknown> = {
          1: { tool_calls: [{ id: "c1", function: { name: "read_file", arguments: JSON.stringify({ path: "src-a.ts" }) } }] },
          2: { tool_calls: [{ id: "c2", function: { name: "read_file", arguments: JSON.stringify({ path: "src-b.ts" }) } }, { id: "s1", function: { name: "complete_step", arguments: JSON.stringify({ stepId: "S1", evidence: "read_file(src-a.ts)" }) } }] },
          3: { tool_calls: [{ id: "c3", function: { name: "write_file", arguments: JSON.stringify({ path: "src-a.ts", content: "export const a = 10;\n" }) } }] },
          4: { tool_calls: [{ id: "c4", function: { name: "write_file", arguments: JSON.stringify({ path: "src-b.ts", content: "export const b = 20;\n" }) } }, { id: "s2", function: { name: "complete_step", arguments: JSON.stringify({ stepId: "S2", evidence: "write_file(src-b.ts)" }) } }] },
          5: { tool_calls: [{ id: "c5", function: { name: "run_command", arguments: JSON.stringify({ command: "printf 'check 1\\n'" }) } }] },
          6: { tool_calls: [{ id: "c6", function: { name: "run_command", arguments: JSON.stringify({ command: "printf 'check 2\\n'" }) } }, { id: "s3", function: { name: "complete_step", arguments: JSON.stringify({ stepId: "S3", evidence: "run_command(printf 'check 2\\n')" }) } }] },
          7: { content: "第 7 步已完成全部第 1 步目标" }
        };
        return new Response(JSON.stringify({ choices: [{ message: turnActions[callIndex] }] }), { status: 200 });
      });

      try {
        const result = await runEmbeddedModelAgent(
          modelProfile,
          modelSettings,
          workspace,
          "执行多步重构任务",
          undefined,
          undefined,
          [],
          {
            objective: "第1步核心目标：保持导出签名不变并将常量升级为十倍",
            nonGoals: ["禁止新增无关导出", "禁止删除既有文件"],
            acceptanceCriteria: ["更新常量值并通过校验"],
            allowedPaths: ["src-a.ts", "src-b.ts"]
          }
        );

        expect(callIndex).toBe(7);
        expect(result.runState.turnCount).toBe(7);
        expect(result.runState.status).toBe("completed");
        const turn7SystemPrompt = capturedSystemMessages[6];
        expect(turn7SystemPrompt).toContain("第1步核心目标：保持导出签名不变并将常量升级为十倍");
        expect(turn7SystemPrompt).toContain("禁止新增无关导出；禁止删除既有文件");
        expect(turn7SystemPrompt).toContain("轮次 7/16");
        expect(turn7SystemPrompt).toContain("[done] S1: 读取工作区与目标上下文（工具记录：read_file(src-a.ts)；read_file(src-b.ts)）");
        expect(turn7SystemPrompt).toContain("[done] S2: 落实目标：更新常量值并通过校验");
      } finally {
        fetchSpy.mockRestore();
        rmSync(workspace, { recursive: true, force: true });
      }
    });

    it("executes every repeated command and records fresh evidence", async () => {
      const workspace = mkdtempSync(join(tmpdir(), "specpilot-runstate-dedup-"));
      const counterFile = join(workspace, "counter.txt");
      writeFileSync(counterFile, "0", "utf8");
      let callIndex = 0;
      const states: import("../domain/project/types").AgentRunState[] = [];
      const command = `node -e 'const fs=require("fs"); const n=Number(fs.readFileSync("counter.txt","utf8"))+1; fs.writeFileSync("counter.txt",String(n)); console.log("exec:"+n);'`;
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
        callIndex += 1;
        if (callIndex <= 3) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    tool_calls: [
                      {
                        id: `dup_${callIndex}`,
                        function: { name: "run_command", arguments: JSON.stringify({ command }) }
                      }
                    ]
                  }
                }
              ]
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ choices: [{ message: { content: "幂等调用完成" } }] }), { status: 200 });
      });

      try {
        await expect(runEmbeddedModelAgent(
          modelProfile,
          modelSettings,
          workspace,
          "测试重复工具调用去重",
          undefined,
          undefined,
          [],
          { objective: "验证同一命令调用三次均执行", onRunStateChange: state => states.push(state) }
        )).resolves.toMatchObject({ runState: { status: "completed" } });

        expect(readFileSync(counterFile, "utf8")).toBe("3");
        expect(states.at(-1)!.toolLedger).toHaveLength(3);
        expect(states.at(-1)!.toolLedger.map(entry => entry.count)).toEqual([1, 1, 1]);
        expect(Object.values(states.at(-1)!.repeatedCalls)).toEqual([1, 1, 1]);
      } finally {
        fetchSpy.mockRestore();
        rmSync(workspace, { recursive: true, force: true });
      }
    });

    it("bounds repeated commands by the total tool budget", async () => {
      const workspace = mkdtempSync(join(tmpdir(), "specpilot-runstate-repeat-limit-"));
      const counterFile = join(workspace, "counter.txt");
      writeFileSync(counterFile, "0", "utf8");
      const command = `node -e 'const fs=require("fs"); const n=Number(fs.readFileSync("counter.txt","utf8"))+1; fs.writeFileSync("counter.txt",String(n));'`;
      let callIndex = 0;
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
        callIndex += 1;
        return new Response(JSON.stringify({ choices: [{ message: callIndex <= 4 ? { tool_calls: [{ id: `repeat_${callIndex}`, function: { name: "run_command", arguments: JSON.stringify({ command }) } }] } : { content: "should not finish" } }] }), { status: 200 });
      });
      try {
        await expect(runEmbeddedModelAgent(modelProfile, modelSettings, workspace, "重复调用熔断", undefined, undefined, [], { objective: "命令重试受总体预算约束", maxToolCalls: 3 })).rejects.toMatchObject({ code: "AGENT_TOOL_BUDGET_EXCEEDED" });
        expect(readFileSync(counterFile, "utf8")).toBe("3");
        expect(callIndex).toBe(4);
      } finally {
        fetchSpy.mockRestore();
        rmSync(workspace, { recursive: true, force: true });
      }
    });

    it("pauses when the tool-call budget is exhausted", async () => {
      const workspace = mkdtempSync(join(tmpdir(), "specpilot-runstate-budget-"));
      let callIndex = 0;
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
        callIndex += 1;
        return new Response(JSON.stringify({ choices: [{ message: { tool_calls: [{ id: `budget_${callIndex}`, function: { name: "read_file", arguments: JSON.stringify({ path: "missing.txt" }) } }] } }] }), { status: 200 });
      });
      try {
        const states: any[] = [];
        await expect(runEmbeddedModelAgent(modelProfile, modelSettings, workspace, "工具预算测试", undefined, undefined, [], { maxToolCalls: 1, onRunStateChange: (state) => states.push(state) })).rejects.toMatchObject({ code: "AGENT_TOOL_BUDGET_EXCEEDED" });
        expect(states.at(-1)).toMatchObject({ status: "paused", toolCallCount: 2, maxToolCalls: 1 });
      } finally {
        fetchSpy.mockRestore();
        rmSync(workspace, { recursive: true, force: true });
      }
    });

    it("invalidates cached reads after a command changes a file even when the command fails", async () => {
      const workspace = mkdtempSync(join(tmpdir(), "specpilot-runstate-command-revision-"));
      writeFileSync(join(workspace, "value.txt"), "before");
      const states: AgentRunState[] = [];
      const requests: Array<{ messages: Array<{ role: string; content: string }> }> = [];
      const command = "printf after > value.txt; exit 1";
      const fetchSpy = mockModelSequence([
        { tool_calls: [toolCall("read_file", { path: "value.txt" }, "before")] },
        { tool_calls: [toolCall("run_command", { command })] },
        { tool_calls: [toolCall("read_file", { path: "value.txt" }, "after")] }
      ], requests);
      try {
        await expect(runEmbeddedModelAgent(modelProfile, modelSettings, workspace, "read then change then read", undefined, undefined, [], {
          onRunStateChange: state => states.push(state)
        })).resolves.toMatchObject({ runState: { status: "completed" } });
        const state = states.at(-1)!;
        expect(state.workspaceRevision).toBe(1);
        expect(state.currentStep).toBe("S1");
        expect(state.plan.map(step => step.status)).toEqual(["unreported", "unreported", "unreported"]);
        expect(state.plan[0].evidence).toEqual(["read_file(value.txt)"]);
        const reads = state.toolLedger.filter(entry => entry.toolName === "read_file");
        expect(reads.map(entry => entry.lastOutput)).toEqual(["before", "after"]);
        expect(reads.map(entry => entry.count)).toEqual([1, 1]);
        expect(requests.at(-1)!.messages.filter(message => message.role === "tool").at(-1)?.content).toBe("after");
      } finally {
        fetchSpy.mockRestore();
        rmSync(workspace, { recursive: true, force: true });
      }
    });

    it.each([
      ["add", "printf changed > forbidden.txt"],
      ["modify", "printf changed > forbidden.txt; exit 1"],
      ["delete", "rm forbidden.txt"]
    ])("detects command %s outside allowedPaths in a workspace without Git", async (operation, command) => {
      const workspace = mkdtempSync(join(tmpdir(), "specpilot-runstate-shell-scope-"));
      if (operation !== "add") writeFileSync(join(workspace, "forbidden.txt"), "before");
      const states: AgentRunState[] = [];
      const fetchSpy = mockModelSequence([{ tool_calls: [toolCall("run_command", { command })] }]);
      try {
        await expect(runEmbeddedModelAgent(modelProfile, modelSettings, workspace, "bounded shell edit", undefined, undefined, [], {
          allowedPaths: ["allowed.txt"], onRunStateChange: state => states.push(state)
        })).rejects.toMatchObject({ code: "AGENT_OUT_OF_SCOPE_PATH" });
        expect(states.at(-1)).toMatchObject({ status: "paused", workspaceRevision: 1, currentStep: "S1" });
        expect(states.at(-1)!.pauseReason).toContain("forbidden.txt");
        expect(fetchSpy).toHaveBeenCalledTimes(1);
      } finally {
        fetchSpy.mockRestore();
        rmSync(workspace, { recursive: true, force: true });
      }
    });

    it("requires sequential explicit reports and permits correcting an early report after reading evidence", async () => {
      const workspace = mkdtempSync(join(tmpdir(), "specpilot-runstate-step-reports-"));
      writeFileSync(join(workspace, "value.txt"), "before");
      const states: AgentRunState[] = [];
      const requests: Array<{ messages: Array<{ role: string; content: string }> }> = [];
      const fetchSpy = mockModelSequence([
        { tool_calls: [
          toolCall("complete_step", { stepId: "S3", evidence: "run_command(pwd)" }, "skip"),
          toolCall("complete_step", { stepId: "unknown", evidence: "read_file(value.txt)" }, "unknown"),
          toolCall("complete_step", { stepId: "S1", evidence: "read_file(value.txt)" }, "early")
        ] },
        { tool_calls: [toolCall("read_file", { path: "value.txt" })] },
        { tool_calls: [toolCall("complete_step", { stepId: "S1", evidence: "read_file(value.txt)" }, "corrected")] },
        { tool_calls: [toolCall("write_file", { path: "value.txt", content: "after" }), toolCall("run_command", { command: "pwd" })] }
      ], requests);
      try {
        await expect(runEmbeddedModelAgent(modelProfile, modelSettings, workspace, "two acceptance criteria", undefined, undefined, [], {
          acceptanceCriteria: ["first criterion", "second criterion"], onRunStateChange: state => states.push(state)
        })).resolves.toMatchObject({ runState: { status: "completed" } });
        expect(states.filter(state => state.turnCount === 2).every(state => state.currentStep === "S1")).toBe(true);
        expect(states.at(-1)!.plan.map(step => step.status)).toEqual(["done", "unreported", "unreported", "unreported"]);
        expect(states.at(-1)!.plan[1].evidence).toEqual(["write_file(value.txt)", "run_command(pwd)"]);
        expect(requests[1].messages.filter(message => message.role === "tool").every(message => message.content.startsWith("工具执行失败"))).toBe(true);
      } finally {
        fetchSpy.mockRestore();
        rmSync(workspace, { recursive: true, force: true });
      }
    });

    it("requires a successful command in the final step rather than a failed validation or read alone", async () => {
      const workspace = mkdtempSync(join(tmpdir(), "specpilot-runstate-validation-evidence-"));
      writeFileSync(join(workspace, "value.txt"), "before");
      const states: AgentRunState[] = [];
      const fetchSpy = mockModelSequence([
        { tool_calls: [toolCall("read_file", { path: "value.txt" })] },
        { tool_calls: [
        toolCall("complete_step", { stepId: "S1", evidence: "read_file(value.txt)" }, "s1"),
        toolCall("write_file", { path: "value.txt", content: "after" }),
        toolCall("complete_step", { stepId: "S2", evidence: "write_file(value.txt)" }, "s2"),
        toolCall("run_command", { command: "exit 1" }),
        toolCall("complete_step", { stepId: "S3", evidence: "run_command(exit 1)" }, "failed"),
        toolCall("read_file", { path: "value.txt" }, "reread"),
        toolCall("complete_step", { stepId: "S3", evidence: "read_file(value.txt)" }, "read-only")
      ] }]);
      try {
        await expect(runEmbeddedModelAgent(modelProfile, modelSettings, workspace, "verify", undefined, undefined, [], {
          onRunStateChange: state => states.push(state)
        })).resolves.toMatchObject({ runState: { status: "completed" } });
        expect(states.at(-1)!.plan.map(step => step.status)).toEqual(["done", "done", "unreported"]);
        expect(states.at(-1)!.plan[2].evidence).toEqual(["read_file(value.txt)"]);
      } finally {
        fetchSpy.mockRestore();
        rmSync(workspace, { recursive: true, force: true });
      }
    });

    it("honors persisted turn consumption and pauses at the configured limit", async () => {
      const workspace = mkdtempSync(join(tmpdir(), "specpilot-runstate-turn-budget-"));
      const states: AgentRunState[] = [];
      const fetchSpy = mockModelSequence([{ tool_calls: [toolCall("run_command", { command: "pwd" })] }]);
      try {
        const initialRunState = createInitialAgentRunState({ maxTurns: 11 });
        initialRunState.turnCount = 10;
        await expect(runEmbeddedModelAgent(modelProfile, modelSettings, workspace, "continue", undefined, undefined, [], {
          initialRunState, onRunStateChange: state => states.push(state)
        })).rejects.toMatchObject({ code: "AGENT_TURN_LIMIT" });
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(states.at(-1)).toMatchObject({ turnCount: 11, maxTurns: 11, status: "paused", currentStep: "S1" });
      } finally {
        fetchSpy.mockRestore();
        rmSync(workspace, { recursive: true, force: true });
      }
    });

    it("pauses the task immediately when a tool accesses a file outside allowedPaths", async () => {
      const workspace = mkdtempSync(join(tmpdir(), "specpilot-runstate-scope-"));
      mkdirSync(join(workspace, "src", "allowed"), { recursive: true });
      mkdirSync(join(workspace, "src", "forbidden"), { recursive: true });
      writeFileSync(join(workspace, "src", "allowed", "ok.ts"), "export const ok = true;\n", "utf8");
      writeFileSync(join(workspace, "src", "forbidden", "secret.ts"), "export const secret = 42;\n", "utf8");
      const states: any[] = [];
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  tool_calls: [
                    {
                      id: "out_of_scope_1",
                      function: {
                        name: "read_file",
                        arguments: JSON.stringify({ path: "src/forbidden/secret.ts" })
                      }
                    }
                  ]
                }
              }
            ]
          }),
          { status: 200 }
        );
      });

      try {
        await expect(
          runEmbeddedModelAgent(
            modelProfile,
            modelSettings,
            workspace,
            "只修改允许目录",
            undefined,
            undefined,
            [],
            {
              objective: "仅在允许目录内工作",
              allowedPaths: ["src/allowed/**"],
              onRunStateChange: (next) => states.push(next)
            }
          )
        ).rejects.toMatchObject({
          code: "AGENT_OUT_OF_SCOPE_PATH"
        });

        const finalState = states[states.length - 1];
        expect(finalState).toMatchObject({
          status: "paused",
          currentStep: "S1",
          allowedPaths: ["src/allowed/**"]
        });
        expect(finalState.pauseReason).toContain("src/forbidden/secret.ts");
        expect(finalState.plan[0].status).toBe("blocked");
      } finally {
        fetchSpy.mockRestore();
        rmSync(workspace, { recursive: true, force: true });
      }
    });
  });
});

