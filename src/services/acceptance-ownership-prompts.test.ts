import { describe, expect, it } from "vitest";
import { prototypeStudioPrompt } from "./providerRuntime";
import { prototypeProjectDocument } from "./prototypeWorkspaceIO";
import { buildPrototypeBriefSnapshot } from "../domain/project/prototypeBrief";
import type { Project, PrototypeBrief } from "../domain/project/types";

const project: Project = { id: "independent-tools", name: "工具集", type: "工具", summary: "独立哈希和编码操作", scope: ["哈希", "编码"], missing: [], materials: [], createdAt: "2026-11-01", analysis: { projectKind: "web-app", projectType: "工具", summary: "工具", users: ["使用者"], coreLoop: ["执行哈希", "执行编码"], scope: ["哈希", "编码"], missing: [], questions: [], confidence: 1, source: { providerId: "test", providerName: "test", createdAt: "2026-11-01" } } };
const brief: PrototypeBrief = { version: 1, productType: "工具", macrostructure: "split-inspector", audience: ["使用者"], goal: "操作工具", pageMap: [{ id: "main", title: "工具", purpose: "操作工具", route: "index.html" }], states: [{ id: "initial", label: "初始", description: "待开始", required: false }], visualDirection: { principles: ["任务优先"], palette: ["中性"], typography: ["可读"], layout: ["分栏"], components: ["操作"] }, acceptanceCriteria: ["操作有结果"] };

describe("frozen ownership in generation instructions", () => {
  it("does not reintroduce a journey from the original mixed coreLoop after freezing independent UI requirements", () => {
    const snapshot = buildPrototypeBriefSnapshot(project, brief);
    expect(project.analysis.coreLoop).toHaveLength(2);
    const prompt = prototypeStudioPrompt(project, undefined, undefined, { brief: snapshot });
    expect(prompt).not.toContain("完整主流程的字段协议");
    const projectDocument = prototypeProjectDocument(project, [], undefined, snapshot);
    expect(projectDocument).toContain("Macrostructure: split-inspector，不限定布局或组件");
    expect(projectDocument).not.toContain("Macrostructure: workbench");
    expect(prompt).not.toContain("Macrostructure:");
    expect(prompt).toContain("点击后需核对控件值时放在 expected.value");
    expect(prompt).toContain("click 携带 value 会被契约拒绝");
    expect(prompt).toContain('attribute:{name:"属性名",value:"属性值"}');
    expect(prompt).toContain('"attribute":{"name":"data-state","value":"ready"}');
  });
  it("keeps ordered journey instructions when the frozen Brief actually requires them", () => {
    const snapshot = buildPrototypeBriefSnapshot(project, brief, undefined, undefined, true);
    const prompt = prototypeStudioPrompt(project, undefined, undefined, { brief: snapshot });
    expect(prompt).toContain("完整主流程的字段协议");
    expect(prompt).toContain("journey.checkpoints");
    expect(prompt).not.toContain("QUALITY-REPAIR-FOCUS.json");
    expect(prompt).toContain("先读取 prototype-brief.json");
    expect(prompt).toContain("只有 input 和 select 可以携带 value");
    expect(prompt).toContain("每个 Brief 目标视口");
    expect(prompt).toContain("逐项覆盖本场景 requirementIds");
    expect(prompt).toContain("全局主流程之外的有效 Brief 需求");
    expect(prompt).not.toContain("必须是 Brief journeyRequirementIds 的严格有序子序列");
  });

  it("constrains prototype file writes to complete, executable commands", () => {
    const prompt = prototypeStudioPrompt(project, undefined, undefined, { brief });

    expect(prompt).toContain("每条 shell 命令必须是完整、可执行且返回 0 的命令");
    expect(prompt).toContain("不要运行带占位内容、空 hunk 或 `EOF` 残片的 apply_patch");
    expect(prompt).toContain("新增整文件优先使用一次性 heredoc/python 写入");
    expect(prompt).toContain("修改已有文件时再使用包含真实 hunk 的 apply_patch");
    expect(prompt).toContain("写入后立即检查文件存在与语法");
    expect(prompt).toContain("不要把失败命令留到最终验收");
  });
});
