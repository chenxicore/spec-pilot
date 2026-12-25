import { describe, expect, it } from "vitest";
import type { Deliverable } from "./types";
import { documentQualityIssues, documentSections, planningSemanticIssues, type PlanningMasterPlan } from "./documentQuality";

const detail = (module: string, index: number) => `${module}第 ${index} 项明确输入字段、角色权限、状态变化、错误反馈与可观察的验收结果。`;
const section = (title: string, count: number) => Array.from({ length: count }, (_, index) => `【${title}】${detail(title, index + 1)}`);
const taskLines = Array.from({ length: 4 }, (_, index) => `T0${index + 1} 模块${index + 1}｜上下文：读取项目需求、当前原型和待定位的工作区文件｜验收：完成该模块主流程并覆盖错误反馈｜验证：运行模块测试与浏览器交互检查｜回滚：失败时恢复本任务变更`);
const complete = [
  { id: "prd", lines: [...section("目标与边界", 2), ...section("用户与权限", 2), ...section("模块与字段", 3), ...section("流程与状态", 2), ...section("验收标准", 2), ...section("待确认", 1)] },
  { id: "technical", lines: [...section("架构与边界", 2), ...section("接口与数据", 3), ...section("权限与集成", 2), ...section("验证与风险", 2)] },
  { id: "plan", lines: [...section("阶段与依赖", 3), ...section("交付与验证", 2), ...section("风险与回滚", 2)] }
] satisfies Array<Pick<Deliverable, "id" | "lines">>;

const masterPlan: PlanningMasterPlan = {
  recommendation: "推荐先实现转换工作面，再接入持久化适配层",
  rationale: ["先验证核心输入输出，降低集成风险"],
  scope: { included: ["转换"], excluded: ["页面之外的运营后台"] },
  decisions: [{ area: "边界", choice: "核心模块保持纯函数", reason: "便于独立测试", alternatives: ["直接耦合数据库"] }],
  modules: [{ name: "转换器", responsibility: "校验并转换输入", inputs: ["原始文本"], outputs: ["转换结果"], boundary: "不负责存储" }],
  contracts: [{ name: "转换契约", input: "{input:string}", output: "{result:string}", errors: ["输入为空"] }],
  flow: [{ step: 1, actor: "调用方", action: "提交输入", result: "进入转换", failure: "输入错误时返回原因" }, { step: 2, actor: "转换器", action: "输出结果", result: "得到转换结果", failure: "保留输入并允许重试" }],
  failureRecovery: ["保留原始输入并允许修正后重试"],
  milestone: { goal: "完成转换工作面", proof: "输入样例得到结果", checks: ["正常输入", "非法输入"] },
  facts: ["项目需要转换"],
  assumptions: ["存储适配层待确认"]
};

describe("project document quality", () => {
  it("accepts module typography differences without rewriting documents or joining separate lines", () => {
    const canonical = { ...masterPlan, modules: [{ ...masterPlan.modules[0], name: "CSV 转换器" }] };
    const issue = "masterPlan 模块「CSV 转换器」未在 PRD 或 technical 中落地";
    for (const name of ["CSV转换器", "CSV　转换器", "CSV \t转换器"]) {
      const docs = [{ id: "technical" as const, lines: [`【架构与边界】建议采用${name}处理输入。转换契约。`] }];
      const before = structuredClone(docs);
      expect(planningSemanticIssues(docs, canonical)).not.toContain(issue);
      expect(docs).toEqual(before);
    }
    for (const name of ["CSV校验器", "CSV\n转换器", "通用转换功能"]) {
      expect(planningSemanticIssues([{ id: "technical", lines: [`【架构与边界】建议采用${name}。转换契约。`] }], canonical)).toContain(issue);
    }
  });

  it("still requires exact contract identifiers when module spacing is normalized", () => {
    const canonical = { ...masterPlan, contracts: [{ ...masterPlan.contracts[0], name: "ConvertText" }] };
    expect(planningSemanticIssues([{ id: "technical", lines: ["【架构与边界】建议转换器使用 Convert Text 契约。"] }], canonical))
      .toContain("masterPlan 契约「ConvertText」未在 technical 或 task 中落地");
  });

  it("accepts substantive legacy sections with project-specific names and reports empty legacy content", () => {
    const lines = ["【输入样例】文件行数和输入顺序随源文件保留。", "【联调预算】用五条样本测量处理耗时。"];
    expect(documentQualityIssues([{ id: "technical", lines }])).toEqual([]);
    expect(documentSections(lines)?.at(-1)?.title).toBe("联调预算");
    expect(documentQualityIssues([{ id: "technical", lines: [...lines, "【异常样例】待确认"] }])).toContain("technical「异常样例」缺少具体方案");
  });

  it("groups detailed document lines into readable sections", () => {
    expect(documentSections(complete[0].lines)).toHaveLength(6);
    expect(documentSections(complete[0].lines)?.slice(0, 2)).toMatchObject([{ title: "目标与边界", items: expect.any(Array) }, { title: "用户与权限", items: expect.any(Array) }]);
    expect(documentSections(["旧版摘要", "另一条摘要"])).toBeUndefined();
  });

  it("accepts documents with required depth while preserving the task contract", () => {
    expect(documentQualityIssues([...complete, { id: "task", lines: taskLines }])).toEqual([]);
  });

  it("accepts one substantive Markdown block per section without a line quota", () => {
    const concise = complete.map(item => ({ ...item, lines: documentSections(item.lines)!.map(section => `【${section.title}】推荐先实现该模块的最小运行路径，然后验证输入输出和错误分支。\n\n| 输入 | 输出 |\n| --- | --- |\n| 用户请求 | 明确结果 |`) }));
    expect(concise[0].lines).toHaveLength(6);
    expect(documentQualityIssues(concise)).toEqual([]);
  });

  it("lets a first proposal use the form its content needs", () => {
    const table = "| 谁交接 | 交付给谁 |\n| --- | --- |\n| 作者提交定稿 | 编辑记录版本 |";
    for (const lines of [
      ["保留原始 CSV，按日期分组并导出。"],
      [table],
      ["### 试跑", "- 提交一条有效输入，核对返回结果。", "- 格式错误时显示行号，保留输入。"],
      ["【建议方案】本地处理 CSV。", "【为什么这样做】离线也能工作。"]
    ]) {
      const docs = [{ id: "prd" as const, lines }];
      expect(documentQualityIssues(docs, "proposal")).toEqual([]);
    }
  });

  it("rejects an empty proposal or an outline of headings and placeholders", () => {
    for (const lines of [
      [], ["   "], ["### 试跑\n\n## 建议"], ["【试跑】待确认。", "- **待补充**"],
      ["### 角色\n\n| 参与者 | 交付 |\n| --- | --- |\n| TBD | TODO |"]
    ]) expect(documentQualityIssues([{ id: "prd", lines }], "proposal")).toContain("prd 主方案缺少可供审阅的正文");
  });

  it("accepts a bounded single task without replacing executable quality with a task-count quota", () => {
    expect(documentQualityIssues([...complete, { id: "task", lines: [taskLines[0]] }])).toEqual([]);
    expect(documentQualityIssues([{ id: "task", lines: [] }])).toContain("task 至少需要一个有界可执行任务");
    expect(documentQualityIssues([{ id: "task", lines: [taskLines[0], taskLines[0]] }])).toContain("task 缺少唯一的 T01 等任务编号");
  });

  it("rejects an outline of headings, placeholders or task filler, regardless of document type", () => {
    for (const id of ["prd", "technical", "plan"] as const) {
      for (const lines of [["尚未展开的章节"], ["# 标题", "## 范围", "- 待补充"], ["# 标题", "| 列一 | 列二 |", "| --- | --- |"]]) {
        expect(documentQualityIssues([{ id, lines }])).toContain(`${id} 缺少 Markdown 文档标题或可供审阅的正文`);
      }
      expect(documentQualityIssues([{ id, lines: ["# 试跑办法\n\n本地读入两行，按首次出现顺序合并相同记录。"] }])).toEqual([]);
    }
    expect(documentQualityIssues([{ id: "task", lines: ["实现入口"] }])).toContain("task「实现入口」缺少可执行上下文、验收、验证或回滚信息");
  });

  it("checks that a canonical decision record is reflected by the documents", () => {
    const docs = [
      { id: "prd", lines: ["【目标与边界】推荐先实现转换工作面，取舍理由是先验证核心输入输出。", "【流程与状态】提交输入后输出转换结果，失败保留输入。"] },
      { id: "technical", lines: ["【架构与边界】建议采用转换器模块，理由是便于独立测试。", "【接口与数据】转换契约：输入 {input:string}，输出 {result:string}。"] },
      { id: "plan", lines: ["【阶段与依赖】首个可验证里程碑是完成转换工作面。", "【交付与验证】运行正常输入和非法输入检查。", "【风险与回滚】失败时保留原始输入并回滚本轮文件。"] },
      { id: "task", lines: [taskLines[0]] }
    ] as Array<Pick<Deliverable, "id" | "lines">>;
    expect(planningSemanticIssues(docs, masterPlan)).toEqual([]);
    expect(planningSemanticIssues(docs.map(item => item.id === "technical" ? { ...item, lines: ["【架构与边界】待确认"] } : item), masterPlan)).toContain("technical 未说明推荐架构及选型理由");
  });

  it("checks actual decisions inside free Markdown without imposing a domain template", () => {
    const docs = [
      { id: "prd", lines: ["# 功能试跑\n\n推荐本地运行。调用方提交输入，转换器输出结果。"] },
      { id: "technical", lines: ["# 技术说明\n\n| 模块 | 接口 |\n| --- | --- |\n| 转换器 | 转换契约 |\n\n选用纯函数以便独立测试。"] },
      { id: "plan", lines: ["# 合作步骤\n\n1. 完成转换工作面。\n2. 测试一对输入和输出。"] }
    ] satisfies Array<Pick<Deliverable, "id" | "lines">>;
    const context = { sourceIdea: "转换一本小说的排版", questions: ["最终产品使用形式待确认"] };
    expect(planningSemanticIssues(docs, masterPlan, context)).toEqual([]);
    docs[1].lines.push("已经确定核心库形态。");
    expect(planningSemanticIssues(docs, masterPlan, context)).toContain("文档把仍待确认的产品形态写成已确认；请放入 assumptions 并改成建议或候选");
    docs[0].lines = ["# 工作流程\n\n建议由运营人员提交采购简报。"];
    expect(planningSemanticIssues(docs, masterPlan, context)).toContain("masterPlan 核心流程没有在 PRD 中出现具体步骤");
  });

  it.each([
    ["提交客户订单并返回订单编号。", "核对库存余额，保存扣减记录。", "首个可验证结果是一份客户订单与库存扣减的联合验证记录。", "客户提交订单后取得编号，再核对余额并保存库存扣减记录。", "首个里程碑：完成订单与库存扣减的联合验证记录。"],
    ["读取 CSV 输入，校验列名及数据类型。", "按类别汇总金额，输出累计结果。", "首个可验证结果是 CSV 类别累计金额的输入输出验证。", "先校验 CSV 列名和数据类型，再将金额按类别汇总并输出累计值。", "第一步里程碑是验证 CSV 输入与类别累计金额输出。"],
    ["确认样章目标、可用材料和大纲，生成首个 WritingBrief。", "按视角、时间和揭示规则构建 ContextPack，校验并冻结角色配置。", "首个可验证结果是一份经作者确认的、基于授权样章材料的单场景纸面闭环记录，至少覆盖连续两段的规划、审查、裁决、修改与复核。", "作者核对可用材料与大纲并批准章纲，规划角色明确目标与视角，账本依时间和揭示规则构建 ContextPack，角色配置经过校验后冻结。", "首个可验证里程碑是一份经作者确认的授权样章单场景纸面闭环记录，至少包含连续两段的规划、审查、裁决、修改与复核。"]
  ])("accepts rephrased flow and milestone, but not missing coverage: %s", (first, second, goal, flow, milestone) => {
    const canonical = { ...masterPlan, flow: [{ step: 1, actor: "用户", action: first, result: "完成", failure: "暂停" }, { step: 2, actor: "系统", action: second, result: "完成", failure: "暂停" }], milestone: { ...masterPlan.milestone, goal } };
    const docs: Array<Pick<Deliverable, "id" | "lines">> = [
      { id: "prd", lines: [`【目标与边界】建议转换器，转换契约。`, `【流程与状态】${flow}`] },
      { id: "technical", lines: ["【架构与边界】建议转换器与转换契约。"] },
      { id: "plan", lines: [`【阶段与依赖】${milestone}`] }
    ];
    expect(planningSemanticIssues(docs, canonical)).toEqual([]);
    const missing = docs.map(item => item.id === "prd" ? { ...item, lines: [item.lines[0] + flow, "【流程与状态】后续补充流程。"] } : item.id === "plan" ? { ...item, lines: ["【阶段与依赖】首个里程碑：先完成团队培训与项目汇报。"] } : item);
    expect(planningSemanticIssues(missing, canonical)).toEqual(expect.arrayContaining(["masterPlan 核心流程没有在 PRD 中出现具体步骤", "plan 未复用 masterPlan 的首个里程碑目标"]));
  });

  it("does not impose narrative requirements on admin roles or task-only responses", () => {
    expect(planningSemanticIssues([{ id: "task", lines: ["转换器 转换契约"] }], masterPlan, { sourceIdea: "小说写作系统" })).toEqual([]);
  });
});
