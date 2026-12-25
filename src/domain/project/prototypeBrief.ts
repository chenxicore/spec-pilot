import { createHash } from "node:crypto";
import type { Project, PrototypeBrief, PrototypeGenerationContext, PrototypeMacrostructure } from "./types";

type PrototypeBriefV2 = Extract<PrototypeBrief, { version: 2 }>;

/** Providers may return a whole journey as one arrow-delimited list item. */
export function hasMultiStepCoreLoop(coreLoop: string[]) {
  return coreLoop.length > 1 || coreLoop.some((item) => item.split(/→|->|=>|⇒/).filter((step) => step.trim()).length > 1);
}

export const PROTOTYPE_MACROSTRUCTURES = [
  "workbench",
  "catalogue",
  "stat-led",
  "narrative-workflow",
  "canvas-loop",
  "split-inspector"
] as const satisfies readonly PrototypeMacrostructure[];

export function inferPrototypeMacrostructure(
  project: Pick<Project, "summary" | "scope" | "analysis">,
  brief?: Partial<Pick<PrototypeBrief, "macrostructure" | "productType" | "goal" | "pageMap">>
): PrototypeMacrostructure {
  if (brief?.macrostructure && (PROTOTYPE_MACROSTRUCTURES as readonly string[]).includes(brief.macrostructure)) {
    return brief.macrostructure;
  }
  const kind = project.analysis.projectKind;
  const text = [
    brief?.productType,
    brief?.goal,
    project.summary,
    project.analysis.projectType,
    ...(project.scope || []),
    ...(brief?.pageMap || []).map((page) => `${page.title} ${page.purpose}`)
  ].filter(Boolean).join(" ");

  if (kind === "game" || /(?:棋盘|关卡|画布|游戏|仿真|拓扑编辑|画板|canvas|game|play)/i.test(text)) {
    return "canvas-loop";
  }
  if (/(?:指标大盘|数据大屏|BI|态势感知|实时监控|趋势分析|遥测|telemetry|analytics|metrics|observability)/i.test(text) && !/(?:工单|审批|CRM|订单处理|权限管理)/i.test(text)) {
    return "stat-led";
  }
  if (/(?:作品集|画廊|摄影|图库|商品目录|展陈|选品|课程目录|应用市场|catalogue|gallery|portfolio|showcase|marketplace)/i.test(text)) {
    return "catalogue";
  }
  if (/(?:双栏|三栏|检视器|代码审查|对话工作台|Agent\s*工作台|提示词调试|文档编辑|IDE|inspector|playground|chat\s*studio)/i.test(text)) {
    return "split-inspector";
  }
  if (kind === "website" || /(?:官网|落地页|品牌站|营销页|预约转化|引导注册|landing|website)/i.test(text)) {
    return "narrative-workflow";
  }
  return "workbench";
}

export function prototypeMacrostructureInstruction(macrostructure: PrototypeMacrostructure): string {
  const prefix = `构图参考（Macrostructure: ${macrostructure}，不限定布局或组件）：`;
  switch (macrostructure) {
    case "workbench":
      return prefix + "优先让用户找到并完成高频操作，按任务数量与信息量决定工作区组织；单一任务可用一个工作面。";
    case "catalogue":
      return prefix + "让用户理解目录内容、快速找到目标，并按需求查看下一层信息。";
    case "stat-led":
      return prefix + "以用户需要判断的关键数据为重心，按实际信息决定是否需要趋势、对比或明细。";
    case "narrative-workflow":
      return prefix + "讲清主题、价值和下一步，按内容组织证据及段落。按需提供行动入口，不额外添加表单。";
    case "canvas-loop":
      return prefix + "突出直接操作的对象，并让反馈、关键状态和下一步紧随操作呈现。";
    case "split-inspector":
      return prefix + "保持主任务与相关详情之间的联系；是否并排展示取决于任务需要和可用宽度。";
  }
}

function unique(values: Array<string | undefined>, limit = 24, maxLength = 500) {
  return [...new Set(values.map((value) => value?.trim().slice(0, maxLength)).filter((value): value is string => Boolean(value)))].slice(0, limit);
}

function viewportCriteria(kind: Project["analysis"]["projectKind"]) {
  if (kind === "website") return {
    desktop: ["首屏明确呈现品牌或产品、核心价值和主要行动", "页面内容层级、证明信息和转化路径完整可扫描"],
    mobile: ["品牌、核心价值和主要行动在首屏完整可读", "导航、媒体和后续内容无横向溢出或遮挡"]
  };
  if (kind === "saas" || kind === "web-app") return {
    desktop: ["导航、主任务、数据状态和主要操作在工作区内清晰可扫描", "表格、表单或详情面板的信息密度符合重复操作场景"],
    mobile: ["核心任务和关键状态优先显示，次要信息按层级折叠", "表格、表单和操作控件无横向溢出或遮挡"]
  };
  return {
    desktop: ["核心工作流作为首要界面，可直接开始并获得状态反馈", "辅助区域不遮挡或削弱主任务"],
    mobile: ["核心操作、当前状态和结果在窄屏保持完整可用", "固定格式控件和内容区域无横向溢出或遮挡"]
  };
}

function designSystemSnapshot(context?: PrototypeGenerationContext): PrototypeBriefV2["designSystem"] {
  const selected = context?.designSystem;
  if (selected) return {
    source: "selected",
    resourceId: selected.id,
    label: selected.label,
    version: selected.version,
    tokenFiles: unique(selected.files.filter((file) => file.role === "tokens").map((file) => file.path), 24, 240)
  };
  const starter = context?.starter;
  if (starter) return {
    source: "starter",
    resourceId: starter.id,
    label: starter.label,
    version: starter.version,
    tokenFiles: unique(starter.files.filter((file) => file.role === "tokens").map((file) => file.path), 24, 240)
  };
  return { source: "project-derived", label: "依据项目事实生成", tokenFiles: [] };
}

function assetBindings(project: Project, context?: PrototypeGenerationContext): PrototypeBriefV2["assetBindings"] {
  const selected = (context?.assetPacks || []).map((pack) => ({
    source: "selected-pack" as const,
    sourceId: pack.id,
    label: pack.label,
    files: unique(pack.files.filter((file) => file.role === "asset").map((file) => file.path), 80, 240),
    required: true
  }));
  const projectAssets = project.materials.filter((material) => material.type === "asset" || material.purpose === "asset").map((material, index) => ({
    source: "project-material" as const,
    sourceId: material.id || material.storageKey || `material-${index + 1}`,
    label: material.label,
    files: unique(material.officialFiles?.filter((file) => file.role === "asset").map((file) => file.path) || [material.name || material.storageKey || material.label], 80, 240),
    required: material.purpose === "asset"
  }));
  return [...selected, ...projectAssets].slice(0, 24);
}

export function buildPrototypeBriefSnapshot(project: Project, plannedBrief: PrototypeBrief, generationContext?: PrototypeGenerationContext, createdAt = generationContext?.selectedAt || new Date().toISOString(), requireJourney = false): PrototypeBriefV2 {
  const plan = plannedBrief.acceptancePlan;
  const ordered = plan?.journeyRequirementIds ?? (plannedBrief.version === 2 ? plannedBrief.journeyRequirementIds : undefined);
  const strictJourney = plan ? ordered!.length > 1 : requireJourney || plannedBrief.version === 2 && plannedBrief.journeyCoverage === "required";
  const coreLoop = project.analysis.coreLoop.flatMap(item => item.split(/→|->|=>|⇒/).map(step => step.trim()).filter(Boolean));
  const interactionRequirements = plan ? structuredClone(plan.prototypeRequirements)
    : plannedBrief.version === 2 ? structuredClone(plannedBrief.interactionRequirements)
    : unique(coreLoop.length ? coreLoop : [plannedBrief.pageMap[0]?.primaryAction || plannedBrief.goal], 16, 300)
      .map((label, index) => ({ id: `requirement-${index + 1}`, label }));
  const facts = unique([
    `产品类型：${project.analysis.projectKind}`,
    `项目目标：${project.summary}`,
    ...project.analysis.users.map((item) => `目标用户：${item}`),
    ...project.scope.map((item) => `范围：${item}`),
    ...project.analysis.coreLoop.map((item) => `核心流程：${item}`),
    generationContext?.request ? `本次补充要求：${generationContext.request}` : undefined
  ]);
  const assumptions = unique([
    ...project.missing.map((item) => `缺失输入：${item}`),
    ...project.analysis.questions.map((item) => `待确认：${item}`)
  ]);
  const criteria = viewportCriteria(project.analysis.projectKind);
  const contract = {
    version: 2 as const,
    ...(plannedBrief.version === 2 && plannedBrief.hostChecks ? { hostChecks: structuredClone(plannedBrief.hostChecks), stateCoverage: "required" as const } : {}),
    ...(strictJourney ? { journeyCoverage: "required" as const, journeyRequirementIds: structuredClone(ordered || interactionRequirements.map(item => item.id)) } : {}),
    ...(plan ? { acceptancePlan: structuredClone(plan) } : {}),
    productType: plannedBrief.productType,
    macrostructure: inferPrototypeMacrostructure(project, plannedBrief),
    audience: unique(plannedBrief.audience, 12, 160),
    goal: plannedBrief.goal,
    pageMap: plannedBrief.pageMap,
    states: plannedBrief.states,
    visualDirection: plannedBrief.visualDirection,
    acceptanceCriteria: unique(plannedBrief.acceptanceCriteria, 16, 300),
    facts,
    assumptions,
    modules: plannedBrief.pageMap.map((page) => ({ id: `module-${page.id}`, pageId: page.id, title: page.title, purpose: page.purpose })),
    designSystem: designSystemSnapshot(generationContext),
    assetBindings: assetBindings(project, generationContext),
    interactionRequirements,
    viewports: [
      { id: "desktop" as const, width: 1440, height: 900, acceptanceCriteria: criteria.desktop },
      { id: "mobile" as const, width: 390, height: 844, acceptanceCriteria: criteria.mobile }
    ]
  };
  const snapshotId = `brief-${createHash("sha256").update(JSON.stringify(contract)).digest("hex").slice(0, 16)}`;
  return { ...contract, snapshotId, createdAt };
}
