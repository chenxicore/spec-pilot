// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  extractMentionedSkillIds,
  findActiveSlashTrigger,
  insertSkillMention,
  planPerTurnSkillDispatch,
  sanitizeHistorySkillMentions,
  searchInvocableSkills,
  type InvocableSkillMeta,
} from "./skill-mention-dispatch";

const sampleSkills: InvocableSkillMeta[] = [
  { id: "interactive-prototype", description: "阶段技能", source: "built-in", kind: "stage", enabled: true },
  { id: "security-specialty-audit", description: "编码必用", source: "built-in", kind: "specialist", enabled: true, requiredForCoding: true },
  { id: "design-brief", description: "设计摘要", source: "built-in", kind: "specialist", enabled: true },
  { id: "frontend-design", description: "前端交互与模板继承", source: "built-in", kind: "specialist", enabled: true },
  { id: "engineering-reliability", description: "后端与可靠性", source: "built-in", kind: "specialist", enabled: true },
  ...Array.from({ length: 12 }, (_, index) => ({
    id: `custom-${String(index + 1).padStart(2, "0")}`,
    description: `自定义能力 ${index + 1}`,
    source: "user" as const,
    kind: "specialist" as const,
    enabled: index !== 10,
  })),
];

describe("skill-mention-dispatch", () => {
  it("searches the entire enabled catalog before applying display limits and excludes stage/disabled skills", () => {
    const initial = searchInvocableSkills(sampleSkills, "", 8);
    expect(initial.total).toBe(14);
    expect(initial.items).toHaveLength(8);
    expect(initial.items.some((item) => item.id === "interactive-prototype" || item.id === "security-specialty-audit" || item.id === "custom-11")).toBe(false);

    const lateHit = searchInvocableSkills(sampleSkills, "custom-12", 8);
    expect(lateHit.items.map((item) => item.id)).toEqual(["custom-12"]);

    const byDescription = searchInvocableSkills(sampleSkills, "模板继承", 8);
    expect(byDescription.items[0]?.id).toBe("frontend-design");
  });

  it("recognizes slash/dollar triggers at boundaries without misfiring on file paths or prices", () => {
    expect(findActiveSlashTrigger("/front", 6)).toEqual({ start: 0, end: 6, trigger: "/", query: "front" });
    expect(findActiveSlashTrigger("请用 $design", 10)).toEqual({ start: 3, end: 10, trigger: "$", query: "design" });
    expect(findActiveSlashTrigger("查看 src/app/App.tsx", 19)).toBeNull();
    expect(insertSkillMention("请用 /fro 根据模板生成", "frontend-design", findActiveSlashTrigger("请用 /fro 根据模板生成", 7))).toEqual({
      value: "请用 /frontend-design 根据模板生成",
      cursor: 20,
    });
  });

  it("dispatches only current-turn mentions and sanitizes historical mentions", () => {
    const staged = [
      { id: "frontend-design", description: "前端", path: "/skills/frontend-design/SKILL.md" },
      { id: "design-brief", description: "摘要", path: "/skills/design-brief/SKILL.md" },
    ];
    const known = staged.map((item) => item.id);
    expect(extractMentionedSkillIds("用 /frontend-design 做原型，顺便看下 /api/projects 与 $100", known)).toEqual(["frontend-design"]);
    expect(sanitizeHistorySkillMentions("上一轮用了 /frontend-design 和 $design-brief", known)).toBe(
      "上一轮用了 [历史提及技能: frontend-design] 和 [历史提及技能: design-brief]",
    );

    const claudePlan = planPerTurnSkillDispatch("/frontend-design 生成界面", staged, "claude");
    expect(claudePlan.invokedSkills.map((item) => item.id)).toEqual(["frontend-design"]);
    expect(claudePlan.userPromptText).toBe("「技能 frontend-design」 生成界面");

    const codexPlan = planPerTurnSkillDispatch("/frontend-design 生成界面", staged, "codex");
    expect(codexPlan.invokedSkills.map((item) => item.id)).toEqual(["frontend-design"]);
    expect(codexPlan.userPromptText).toBe("/frontend-design 生成界面");
  });
});
