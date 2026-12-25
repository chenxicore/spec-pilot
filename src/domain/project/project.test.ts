import { describe, expect, it } from "vitest";
import { createProjectFromAnalysis } from "./analyzeProject";

describe("project domain", () => {
  it("retains exact input examples even when the analysis summary omits them", () => {
    const idea = '  输入 value=7\n返回 {"items":{"x":7},"total":7}；只修改 core.js。\n';
    const project = createProjectFromAnalysis(
      { idea, projectType: "auto", materials: [] },
      { projectKind: "other", projectType: "Library", summary: "计算库", coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, source: { providerId: "test", providerName: "Test", createdAt: "now" } },
      { providerId: "", workspacePath: "/tmp/project", testCommand: "", lintCommand: "", typecheckCommand: "", buildCommand: "" }
    );
    expect(project.sourceIdea).toBe(idea);
    expect(project.summary).not.toContain('"total":7');
  });

  it("creates a project from a structured Agent analysis without applying a local type rule", () => {
    const project = createProjectFromAnalysis(
      { idea: "做一个益智小游戏", projectType: "auto", materials: [{ type: "idea", label: "一句话想法" }] },
      {
        projectKind: "game",
        projectName: "轻量益智闯关",
        projectType: "益智小游戏",
        summary: "围绕关卡、操作反馈和重玩循环构建的轻量游戏。",
        coreLoop: ["开始游戏", "完成关卡", "获得反馈", "进入下一关"],
        users: ["休闲玩家"],
        scope: ["核心玩法", "关卡流程", "操作反馈"],
        missing: ["具体玩法"],
        questions: ["目标平台是什么？"],
        confidence: 0.94,
        source: { providerId: "codex", providerName: "Codex", createdAt: new Date().toISOString() }
      },
      { providerId: "codex", workspacePath: "/tmp/project", testCommand: "pnpm test", lintCommand: "pnpm lint", typecheckCommand: "pnpm typecheck", buildCommand: "pnpm run build" }
    );
    expect(project.type).toBe("益智小游戏");
    expect(project.sourceIdea).toBe("做一个益智小游戏");
    expect(project.name).toBe("轻量益智闯关");
    expect(project.analysis.projectKind).toBe("game");
    expect(project.scope).toContain("核心玩法");
    expect(project.materials[0]).toEqual(expect.objectContaining({ purpose: "constraint", sourceKind: "note" }));
  });

  it("uses a compact compatibility name when an older Agent response has no projectName", () => {
    const project = createProjectFromAnalysis(
      { idea: "做一个益智小游戏：玩家通过观察和操作完成关卡，首版包含开始页、关卡选择、通关反馈和重玩入口。", projectType: "auto", materials: [] },
      { projectKind: "game", projectType: "桌面益智小游戏", summary: "益智小游戏", coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, source: { providerId: "test", providerName: "Test", createdAt: new Date().toISOString() } },
      { providerId: "", workspacePath: "/tmp/project", testCommand: "", lintCommand: "", typecheckCommand: "", buildCommand: "" }
    );
    expect(project.name).toBe("益智小游戏");
  });
});
