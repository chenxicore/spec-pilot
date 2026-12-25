import { describe, expect, it } from "vitest";
import { deliveryProfileCandidateSchema, deliveryProfileSchema, deliveryScopeInstruction, enforceExplicitDeliveryBoundary, headlessEvidenceMatrix, inferDeliveryProfile, profileExcludesUi, projectHasUi, projectNeedsImplementation, projectNeedsPrototype, projectOutcome, requiredProjectDeliverables } from "./delivery-profile";
import type { Project } from "./types";

const analysis = { projectKind: "other" as const };
describe("delivery profile", () => {
  it("infers a callable engine without adding a UI, HTTP service, or CLI", () => {
    const profile = inferDeliveryProfile({ idea: "做一个规则计算引擎，作为 TypeScript 核心库供其他程序调用，不需要页面", projectType: "auto", materials: [] }, analysis);
    expect(profile.capabilities).toEqual(["library"]);
    expect(profile.outOfScope).toContain("网页、页面和用户界面");
  });
  it("keeps a model from adding UI when the request explicitly excludes it", () => {
    const input = { idea: "写一个核心引擎库，不需要页面", projectType: "auto" as const, materials: [] };
    const profile = enforceExplicitDeliveryBoundary(input, { capabilities: ["ui"], outOfScope: [] }, analysis);
    expect(profile.capabilities).toEqual(["library"]);
  });
  it("does not let a plan-only narrative request become a library without explicit library evidence", () => {
    const input = { idea: "先给出多角色小说创作系统的方案，现有实现待核实", projectType: "auto" as const, materials: [] };
    expect(enforceExplicitDeliveryBoundary(input, { capabilities: ["library"], outOfScope: [], outcome: "plan" }, analysis)).toEqual({ capabilities: [], outOfScope: [], outcome: "plan", planningDepth: "proposal" });
  });
  it("retains an explicit UI exclusion without inventing a library", () => {
    const profile = inferDeliveryProfile({ idea: "做一个数据转换工具，不需要页面", projectType: "auto", materials: [] }, analysis);
    expect(profile).toEqual({ capabilities: [], outOfScope: ["网页、页面和用户界面"], outcome: "plan", planningDepth: "proposal" });
  });
  it("removes HTTP and CLI capabilities that the user explicitly excluded", () => {
    const input = { idea: "实现 TypeScript SDK，供其他程序 import 调用，明确不需要网页、HTTP 服务或命令行程序", projectType: "auto" as const, materials: [] };
    const profile = enforceExplicitDeliveryBoundary(input, { capabilities: ["library", "http-api", "cli"], outOfScope: [] }, analysis);
    expect(profile.capabilities).toEqual(["library"]);
  });
  it.each(["没有页面、原型、前端框架或HTTP服务", "无需页面、HTTP服务或命令行", "不涉及页面、HTTP服务及后台任务"])("honors a negated capability list: %s", (exclusion) => {
    const input = { idea: `Node.js ESM纯Library，${exclusion}。导出summarizeCsv函数。`, projectType: "auto" as const, materials: [] };
    expect(inferDeliveryProfile(input, analysis).capabilities).toEqual(["library"]);
    expect(enforceExplicitDeliveryBoundary(input, { capabilities: ["ui", "library", "http-api"], outOfScope: [] }, analysis).capabilities).toEqual(["library"]);
  });
  it("does not extend a negation into a separate positive capability request", () => {
    const input = { idea: "实现核心库，不需要页面但需要HTTP API和CLI", projectType: "auto" as const, materials: [] };
    expect(inferDeliveryProfile(input, analysis).capabilities).toEqual(["library", "http-api", "cli"]);
  });
  it("treats reference materials and inferred project kinds as suggestions, not capabilities", () => {
    const input = { idea: "先整理协作需求，参考 https://example.org 的配色", projectType: "auto" as const, materials: [
      { label: "管理界面参考", type: "prototype" as const, purpose: "reference" as const, content: "CLI + HTTP + 界面" },
      { label: "原型素材", type: "asset" as const, purpose: "asset" as const, content: "网页" }
    ] };
    const profile = enforceExplicitDeliveryBoundary(input, { capabilities: ["ui"], outOfScope: [], outcome: "delivery" }, { projectKind: "website" });
    expect(profile).toEqual({ capabilities: [], outOfScope: [], outcome: "plan", planningDepth: "proposal" });
    expect(deliveryScopeInstruction({ analysis: { ...analysis, deliveryProfile: profile } } as Project)).toContain("不代表项目无界面");
  });
  it("keeps alternatives mentioned in an undecided proposal unselected", () => {
    const input = { idea: "先写方案，页面和命令行哪种合适还没定", projectType: "auto" as const, materials: [] };
    const profile = enforceExplicitDeliveryBoundary(input, { capabilities: [], outOfScope: [], outcome: "plan" }, analysis);
    expect(profile.capabilities).toEqual([]);
  });
  it("only accepts an empty capability list for an explicitly selected plan", () => {
    for (const outcome of [undefined, "prototype", "delivery"]) expect(deliveryProfileSchema.safeParse({ capabilities: [], outOfScope: [], outcome }).success).toBe(false);
    expect(deliveryProfileSchema.safeParse({ capabilities: [], outOfScope: [], outcome: "plan" }).success).toBe(true);
    expect(deliveryProfileSchema.safeParse({ capabilities: ["cli"], outOfScope: [], outcome: "prototype" }).success).toBe(false);
    expect(deliveryProfileSchema.safeParse({ capabilities: ["ui"], outOfScope: [], outcome: "prototype" }).success).toBe(true);
    expect(deliveryProfileSchema.safeParse({ capabilities: ["cli", "cli"], outOfScope: [], outcome: "plan" }).success).toBe(false);
  });
  it("keeps user clarification outside provider analysis and validates the optional pair on confirmation", () => {
    const base = { outcome: "plan", capabilities: [], outOfScope: [] };
    const profile = { ...base, clarification: { question: "  哪一步？", answer: " 发布前 " } };
    expect(deliveryProfileCandidateSchema.safeParse(profile).success).toBe(false);
    expect(deliveryProfileSchema.parse(profile).clarification).toEqual({ question: "哪一步？", answer: "发布前" });
    for (const clarification of [{ question: "a", answer: "  " }, { question: "a".repeat(501), answer: "b" }, { question: "a", answer: "b".repeat(2001) }]) {
      expect(deliveryProfileSchema.safeParse({ ...base, clarification }).success).toBe(false);
    }
    expect(deliveryProfileSchema.parse(base)).not.toHaveProperty("clarification");
  });
  it("distinguishes a whole UI exclusion from a specific screen or UI feature", () => {
    for (const text of ["网页、页面和用户界面", "本次不做界面", "无界面", "不做登录系统；无用户界面", "No UI"]) expect(profileExcludesUi([text])).toBe(true);
    for (const text of ["不做登录页面", "无障碍界面优化", "用户界面配色", "界面动画", "删除某个页面"]) expect(profileExcludesUi([text])).toBe(false);
    const inferred = inferDeliveryProfile({ idea: "制作用户界面，不做登录页面", projectType: "auto", materials: [] }, analysis);
    expect(inferred).toEqual({ capabilities: ["ui"], outOfScope: [] });
    const base = { capabilities: ["ui"], outOfScope: ["本次不做界面"] };
    for (const outcome of [undefined, "prototype", "delivery"]) expect(deliveryProfileSchema.safeParse({ ...base, outcome }).success).toBe(false);
    expect(deliveryProfileSchema.safeParse({ ...base, outcome: "plan" }).success).toBe(true);
    expect(deliveryProfileSchema.safeParse({ ...base, outcome: "prototype", outOfScope: ["本轮不做登录页面"] }).success).toBe(true);
  });
  it("does not confuse skipping a prototype with excluding an implemented UI", () => {
    const input = { idea: "实现引擎与网页界面，但不需要原型", projectType: "auto" as const, materials: [] };
    expect(enforceExplicitDeliveryBoundary(input, { capabilities: ["ui", "library"], outOfScope: [], outcome: "delivery" }, analysis).capabilities).toEqual(["ui", "library"]);
  });
  it("supports a library with an explicitly requested management UI", () => {
    const profile = inferDeliveryProfile({ idea: "做一个图像处理引擎，并提供网页管理界面", projectType: "auto", materials: [] }, analysis);
    expect(profile.capabilities).toEqual(["ui", "library"]);
  });
  it("keeps HTTP and CLI as separately requested capabilities", () => {
    const profile = inferDeliveryProfile({ idea: "做一个可导入调用的引擎，并提供 HTTP API 服务和命令行工具", projectType: "auto", materials: [] }, analysis);
    expect(profile.capabilities).toEqual(["library", "http-api", "cli"]);
  });
  it("does not request page, browser, or database evidence for a pure library", () => {
    const project = { analysis: { ...analysis, deliveryProfile: { capabilities: ["library"], outOfScope: [] } } } as unknown as Project;
    expect(projectHasUi(project)).toBe(false);
    expect(requiredProjectDeliverables(project)).toEqual(["prd", "technical", "plan", "task"]);
    expect(headlessEvidenceMatrix(project, ["导出规则解析公共接口", "创建内存快照数据结构"]).map(({ evidenceKinds }) => evidenceKinds)).toEqual([["test"], ["test"]]);
    expect(deliveryScopeInstruction(project)).toContain("library 指由其他程序导入调用");
  });
  it("preserves the established UI flow for projects created before profiles existed", () => {
    expect(projectHasUi({ analysis } as Project)).toBe(true);
  });
  it("lets a UI project stop at a plan or a runnable prototype", () => {
    const plan = { analysis: { ...analysis, deliveryProfile: { capabilities: ["ui"], outOfScope: [], outcome: "plan" } } } as unknown as Project;
    const prototype = { analysis: { ...analysis, deliveryProfile: { capabilities: ["ui"], outOfScope: [], outcome: "prototype" } } } as unknown as Project;
    expect(projectOutcome(plan)).toBe("plan");
    expect(projectNeedsPrototype(plan)).toBe(false);
    expect(projectNeedsImplementation(plan)).toBe(false);
    expect(requiredProjectDeliverables(plan)).toEqual(["prd", "technical", "plan"]);
    expect(projectNeedsPrototype(prototype)).toBe(true);
    expect(projectNeedsImplementation(prototype)).toBe(false);
    expect(requiredProjectDeliverables(prototype)).toEqual(["prd", "prototype", "technical", "plan"]);
  });
  it("downgrades a headless prototype outcome to a plan", () => {
    const project = { analysis: { ...analysis, deliveryProfile: { capabilities: ["library"], outOfScope: [], outcome: "prototype" } } } as unknown as Project;
    expect(projectOutcome(project)).toBe("plan");
    expect(requiredProjectDeliverables(project)).toEqual(["prd", "technical", "plan"]);
  });
});


describe("proposal-first planning compatibility", () => {
  it("defaults newly analyzed plan-only requests to one proposal and preserves explicit detail", () => {
    const input = { idea: "先规划一个数据转换工具", projectType: "auto", materials: [] } as import("./types").ProjectInput;
    const profile = enforceExplicitDeliveryBoundary(input, { capabilities: ["ui"], outOfScope: [], outcome: "plan" }, { projectKind: "other" });
    const project = { analysis: { deliveryProfile: profile } } as Project;
    expect(profile.planningDepth).toBe("proposal");
    expect(requiredProjectDeliverables(project)).toEqual(["prd"]);
    expect(requiredProjectDeliverables({ analysis: { deliveryProfile: { ...profile, planningDepth: "detailed" } } } as unknown as Project)).toEqual(["prd", "technical", "plan"]);
    expect(requiredProjectDeliverables({ analysis: { deliveryProfile: { capabilities: ["ui"], outOfScope: [], outcome: "plan" } } } as unknown as Project)).toEqual(["prd", "technical", "plan"]);
  });
});
