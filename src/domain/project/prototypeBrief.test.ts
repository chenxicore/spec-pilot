import { describe, expect, it } from "vitest";
import type { Project, PrototypeBrief, PrototypeGenerationContext } from "./types";
import { buildPrototypeBriefSnapshot, hasMultiStepCoreLoop, inferPrototypeMacrostructure, prototypeMacrostructureInstruction } from "./prototypeBrief";

describe("provider core-loop shapes", () => {
  it.each(["创建报修→列表查询→打开详情并更新处理状态→按状态筛选并核对结果", "browse -> book -> look up", "input => parse => result", "输入 ⇒ 校验 ⇒ 输出"])("requires journey coverage for a scalar flow: %s", (flow) => {
    const source = project("web-app");
    source.analysis.coreLoop = [flow];
    expect(hasMultiStepCoreLoop(source.analysis.coreLoop)).toBe(true);
    expect(buildPrototypeBriefSnapshot(source, brief("工作台"), undefined, undefined, hasMultiStepCoreLoop(source.analysis.coreLoop)).journeyCoverage).toBe("required");
  });
  it("keeps array journeys and does not invent steps for a single operation", () => {
    expect(hasMultiStepCoreLoop(["创建", "查询"])).toBe(true);
    expect(hasMultiStepCoreLoop(["复制当前结果"])).toBe(false);
    expect(hasMultiStepCoreLoop(["→ 输出"])).toBe(false);
    expect(hasMultiStepCoreLoop([])).toBe(false);
  });
  it("freezes the same ordered checkpoints for array and arrow-chain inputs including their terminal result", () => {
    const source = project("saas");
    const steps = ["创建记录", "查询记录", "更新状态", "按状态筛选核对结果"];
    source.analysis.coreLoop = steps;
    const array = buildPrototypeBriefSnapshot(source, brief("工作台"), undefined, "2026-10-31", true);
    source.analysis.coreLoop = [steps.join(" → ")];
    const scalar = buildPrototypeBriefSnapshot(source, brief("工作台"), undefined, "2026-10-31", true);
    expect(scalar.interactionRequirements).toEqual(array.interactionRequirements);
    expect(scalar.journeyRequirementIds).toEqual(["requirement-1", "requirement-2", "requirement-3", "requirement-4"]);
    expect(scalar.interactionRequirements.at(-1)?.label).toBe(steps.at(-1));
    expect(buildPrototypeBriefSnapshot(source, brief("工作台")).journeyRequirementIds).toBeUndefined();
  });
});

function project(kind: Project["analysis"]["projectKind"], overrides: Partial<Project> = {}): Project {
  return {
    id: `project-${kind}`,
    name: `${kind} fixture`,
    type: kind,
    summary: `完成 ${kind} 的核心任务`,
    scope: ["核心模块", "结果反馈"],
    missing: ["真实生产数据"],
    materials: [],
    analysis: {
      projectKind: kind,
      projectType: kind,
      summary: `完成 ${kind} 的核心任务`,
      coreLoop: ["进入主流程", "执行主要操作", "查看结果"],
      users: ["目标用户"],
      scope: ["核心模块", "结果反馈"],
      missing: ["真实生产数据"],
      questions: ["最终数据源是什么？"],
      confidence: 0.9,
      source: { providerId: "test", providerName: "Test", createdAt: "2026-09-10T00:00:00.000Z" }
    },
    createdAt: "2026-09-10T00:00:00.000Z",
    ...overrides
  };
}

function brief(productType: string, pages = [{ id: "main", title: "主界面", purpose: "完成核心任务", route: "index.html", primaryAction: "开始" }]): PrototypeBrief {
  return {
    version: 1,
    productType,
    audience: ["目标用户"],
    goal: "完成核心任务",
    pageMap: pages,
    states: [{ id: "initial", label: "初始", description: "等待操作", required: true }],
    visualDirection: { principles: ["任务优先"], palette: ["中性色"], typography: ["清晰易读"], layout: ["主流程优先"], components: ["主要操作"] },
    acceptanceCriteria: ["核心流程可完成"]
  };
}

describe("prototype brief snapshot", () => {
  it("creates a stable website contract without dashboard assumptions", () => {
    const source = project("website");
    const first = buildPrototypeBriefSnapshot(source, brief("品牌官网"), undefined, "2026-09-10T01:00:00.000Z");
    const second = buildPrototypeBriefSnapshot(source, brief("品牌官网"), undefined, "2026-09-10T02:00:00.000Z");
    expect(first.snapshotId).toBe(second.snapshotId);
    expect(first.viewports[0].acceptanceCriteria.join(" ")).toContain("品牌或产品");
    expect(first.viewports.flatMap((viewport) => viewport.acceptanceCriteria).join(" ")).not.toContain("表格");
    expect(first.assumptions).toEqual(["缺失输入：真实生产数据", "待确认：最终数据源是什么？"]);
    expect(first.facts.join(" ")).not.toContain("最终数据源");
  });

  it("creates a SaaS workbench contract without marketing-page rules", () => {
    const snapshot = buildPrototypeBriefSnapshot(project("saas"), brief("SaaS 后台", [
      { id: "orders", title: "订单工作台", purpose: "筛选和处理订单", route: "index.html", primaryAction: "处理订单" },
      { id: "detail", title: "订单详情", purpose: "核对并更新状态", route: "detail.html", primaryAction: "保存状态" }
    ]), undefined, "2026-09-10T01:00:00.000Z");
    expect(snapshot.modules).toEqual([
      { id: "module-orders", pageId: "orders", title: "订单工作台", purpose: "筛选和处理订单" },
      { id: "module-detail", pageId: "detail", title: "订单详情", purpose: "核对并更新状态" }
    ]);
    expect(snapshot.viewports[0].acceptanceCriteria.join(" ")).toContain("信息密度");
    expect(snapshot.viewports.flatMap((viewport) => viewport.acceptanceCriteria).join(" ")).not.toContain("品牌或产品");
  });

  it("freezes the starter as the visual system when no theme was selected", () => {
    const starter = { id: "dark-starter", source: "official" as const, kind: "starter" as const, label: "Dark workbench", description: "", version: "1", files: [] };
    const snapshot = buildPrototypeBriefSnapshot(project("saas"), brief("SaaS 后台"), { selectedAt: "2026-09-10T01:00:00.000Z", starter, assetPacks: [] });
    expect(snapshot.designSystem).toMatchObject({ source: "starter", resourceId: "dark-starter" });
  });

  it("binds tool inputs, design tokens and assets without changing identity across variants", () => {
    const file = (path: string, role: "tokens" | "asset") => ({ path, label: path, mimeType: role === "tokens" ? "text/css" : "image/png", role, size: 10, content: "fixture" });
    const context: PrototypeGenerationContext = {
      selectedAt: "2026-09-10T01:00:00.000Z",
      visualMode: "product",
      variantCount: 2,
      designSystem: { id: "system-1", source: "design-system", kind: "design-system", label: "Ops UI", description: "Dense workbench", version: 3, files: [file("tokens.css", "tokens")] },
      assetPacks: [{ id: "pack-1", source: "official", kind: "asset-pack", label: "Product images", description: "Selected assets", version: 2, files: [file("products/item.png", "asset")] }]
    };
    const source = project("existing-project", { materials: [{ id: "upload-1", type: "asset", purpose: "asset", label: "diagram.png", name: "diagram.png" }] });
    const product = buildPrototypeBriefSnapshot(source, brief("本地工作流工具"), context);
    const editorial = buildPrototypeBriefSnapshot(source, brief("本地工作流工具"), { ...context, visualMode: "editorial" });
    expect(product.snapshotId).toBe(editorial.snapshotId);
    expect(product.designSystem).toEqual({ source: "selected", resourceId: "system-1", label: "Ops UI", version: 3, tokenFiles: ["tokens.css"] });
    expect(product.assetBindings).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceId: "pack-1", files: ["products/item.png"], required: true }),
      expect.objectContaining({ sourceId: "upload-1", files: ["diagram.png"], required: true })
    ]));
    expect(product.interactionRequirements).toEqual([
      { id: "requirement-1", label: "进入主流程" },
      { id: "requirement-2", label: "执行主要操作" },
      { id: "requirement-3", label: "查看结果" }
    ]);
    expect(product.viewports[0].acceptanceCriteria.join(" ")).toContain("核心工作流");
    expect(product.viewports[0].acceptanceCriteria.join(" ")).not.toContain("品牌或产品");
  });

  it("infers and freezes domain macrostructure orthogonal to visualMode and designSystem", () => {
    const saas = buildPrototypeBriefSnapshot(project("saas"), brief("SaaS 后台"));
    expect(saas.macrostructure).toBe("workbench");

    const website = buildPrototypeBriefSnapshot(project("website"), brief("品牌官网"));
    expect(website.macrostructure).toBe("narrative-workflow");

    const gallery = buildPrototypeBriefSnapshot(project("website", { summary: "见山摄影作品集与画廊展陈" }), brief("摄影作品集"));
    expect(gallery.macrostructure).toBe("catalogue");

    const bi = buildPrototypeBriefSnapshot(project("web-app", { summary: "实时监控与指标大盘遥测分析" }), brief("BI 数据大屏"));
    expect(bi.macrostructure).toBe("stat-led");

    const game = buildPrototypeBriefSnapshot(project("game"), brief("滑块闯关游戏"));
    expect(game.macrostructure).toBe("canvas-loop");

    const inspector = buildPrototypeBriefSnapshot(project("web-app", { summary: "双栏 Agent 工作台与提示词调试检视器" }), brief("开发者检视器"));
    expect(inspector.macrostructure).toBe("split-inspector");

    const explicit = inferPrototypeMacrostructure(project("saas"), { ...brief("SaaS"), macrostructure: "split-inspector" });
    expect(explicit).toBe("split-inspector");
    expect(prototypeMacrostructureInstruction("catalogue")).toContain("Macrostructure: catalogue");
  });
});
