// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Project, ProjectRevision } from "../domain/project/types";
import { projectConversationContext } from "./project-conversation-context";
import { createReadonlyContextBundle } from "./readonly-context-bundle";

const project = { name: "测试", sourceIdea: "查看 /some/path", summary: "方案", analysis: {}, materials: [] } as unknown as Project;
describe("project conversation source coverage", () => {
  it("includes late document sections and actual material text, separating source paths from imported content", () => {
    const result = projectConversationContext({ project: { ...project, materials: [{ type: "code", label: "repo-context.txt", content: "真实文件" }] }, deliverables: [{ id: "technical", title: "方案", version: 2, lines: Array.from({ length: 20 }, (_, i) => `第${i+1}节：角色职责`) }], history: [], message: "有几个角色？" });
    expect(result.deliverables[0].content).toContain("第20节");
    expect(result.materials[0]).toMatchObject({ content: "真实文件", truncated: false });
    expect(result.coverage.directoryAccess).toContain("路径不代表已读取");
  });
  it("retains recent conversation order and reports truncation within explicit budgets", () => {
    const history = Array.from({ length: 30 }, (_, i) => ({ request: `问题${i}`, reply: "答".repeat(8000), kind: "discussion" })) as ProjectRevision[];
    const bundle = createReadonlyContextBundle();
    const result = projectConversationContext({ project, deliverables: [{ id: "prd", title: "需求", lines: ["长".repeat(80000)] }], history, message: "继续" }, bundle);
    expect(result.deliverables[0].content).toHaveLength(200);
    expect(result.deliverables[0].truncated).toBe(true);
    expect(result.deliverables[0].totalChars).toBe(80000);
    expect(bundle.files.get(result.deliverables[0].contextPath)?.content()).toBe("长".repeat(80000));
    expect(result.coverage).toMatchObject({ historyTotal: 30, historyIncluded: 20 });
    expect(result.history.at(-1)?.request.content).toBe("问题0");
    expect(JSON.stringify(result.history).length).toBeLessThan(22000);
  });
});
