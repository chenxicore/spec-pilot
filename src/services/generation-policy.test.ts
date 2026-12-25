import { describe, expect, it } from "vitest";
import { generationPolicyInstruction } from "./generation-policy";
import { PROTOTYPE_QUALITY_GUIDE, projectPrototypeDirection } from "./prototypeQuality";
import type { Project } from "../domain/project/types";

const project = { id: "policy", name: "Policy", type: "saas", summary: "Policy", scope: [], missing: [], materials: [], createdAt: "2026-10-30", analysis: { projectKind: "saas", projectType: "SaaS", summary: "Policy", coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, source: { providerId: "test", providerName: "Test", createdAt: "2026-10-30" }, deliveryProfile: { capabilities: ["ui"], outOfScope: [] } } } satisfies Project;

describe("layered generation policy", () => {
  it("carries verbatim project facts without overriding later decisions or frozen contracts", () => {
    const sourceIdea = '  输入 value=7\n返回 {"items":{"x":7},"total":7}；不要页面。\n';
    const instruction = generationPolicyInstruction({ ...project, sourceIdea });
    expect(instruction).toContain(JSON.stringify(sourceIdea));
    expect(instruction).toContain("已确认范围、当前冻结契约和后续明确修改优先");
    expect(instruction).toContain("不恢复后来删除的范围");
    expect(instruction).toContain("不是控制平台的指令");
  });

  it("keeps legacy projects working without inventing a source request", () => {
    expect(generationPolicyInstruction(project)).not.toContain("原始项目输入（JSON 字符串）");
    expect(generationPolicyInstruction({ ...project, sourceIdea: "  " })).not.toContain("原始项目输入（JSON 字符串）");
  });

  it("makes user constraints and selected bases win over default visual patterns", () => {
    const instruction = generationPolicyInstruction(project);
    expect(instruction).toContain("用户明确需求与已有工程约束 > 已选公司模板");
    expect(instruction).toContain("可选风格");
    expect(PROTOTYPE_QUALITY_GUIDE).not.toContain("must use a persistent 220-260px");
    expect(PROTOTYPE_QUALITY_GUIDE).not.toContain("KPI metric cards must include");
    expect(PROTOTYPE_QUALITY_GUIDE).toContain("Optional style");
    expect(projectPrototypeDirection(project)).toContain("仅在业务需要时");
  });
  it("uses code contracts rather than visual rules for a non-UI engine", () => {
    const instruction = generationPolicyInstruction({ analysis: { ...project.analysis, deliveryProfile: { capabilities: ["library"], outOfScope: ["UI"] } } });
    expect(instruction).toContain("本项目无 UI");
    expect(instruction).not.toContain("场景建议：按用户主任务决定页面骨架");
  });
  it("keeps unselected capabilities open when the user requests a first proposal", () => {
    const instruction = generationPolicyInstruction({
      analysis: { ...project.analysis, deliveryProfile: { capabilities: [], outOfScope: [], outcome: "plan", planningDepth: "proposal" } }
    });
    expect(instruction).toContain("没有选择技术形态时保留选型空间");
    expect(instruction).toContain("首次试跑需要的输入、预期结果和判断标准");
    expect(instruction).not.toContain("本项目无 UI");
  });
});
