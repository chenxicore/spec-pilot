import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  distillRuleProposals,
  evolutionDirectoryPath,
  evolutionProposalsPath,
  evolutionSamplesPath,
  formatProposalsForSkillPrompt,
  formatProposalsForStarterPrompt,
  isHighCostSample,
  readEvolutionProposals,
  readEvolutionSamples,
  recordEvolutionSample,
  saveEvolutionProposals,
  setEvolutionProposalStatus,
  type EvolutionSample,
  type RuleDistillationProposal
} from "./evolutionDistillation";

describe("RSI L2 evolutionDistillation", () => {
  it("uses durable release data while preserving explicit roots and development defaults", () => {
    const data = mkdtempSync(join(tmpdir(), "specpilot-evolution-release-"));
    try {
      vi.stubEnv("SPECPILOT_DATA_DIR", "");
      expect(evolutionDirectoryPath()).toBe(join(".specpilot", "evolution"));
      vi.stubEnv("SPECPILOT_DATA_DIR", data);
      expect(evolutionDirectoryPath()).toBe(join(data, "evolution"));
      expect(evolutionDirectoryPath("explicit-root")).toBe(join("explicit-root", "evolution"));
      saveEvolutionProposals(evolutionProposalsPath(), []);
      expect(readEvolutionProposals(join(data, "evolution", "distillation-proposals.json"))).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      rmSync(data, { recursive: true, force: true });
    }
  });

  it("requires fresh approval when an experience expands to another product context", () => {
    const sample = (id: string, projectKind: string): EvolutionSample => ({ id, projectId: id, targetKind: "prototype", targetIdentifier: "index.html", source: "multi-attempt-repair", repairAttempts: 2, initialErrors: ["mobile overflow"], resolvedDiffSummary: ["styles.css"], context: { skillName: "interactive-prototype", projectKind, capabilities: ["ui"] }, capturedAt: "2026-10-30" });
    const first = distillRuleProposals([sample("a", "saas"), sample("b", "saas")])[0];
    const expanded = distillRuleProposals([sample("a", "saas"), sample("b", "saas"), sample("c", "website")])[0];
    expect(first.applicability?.projectKinds).toEqual(["saas"]);
    expect(expanded.applicability?.projectKinds).toEqual(["saas", "website"]);
    expect(expanded.id).not.toBe(first.id);
    expect(expanded.status).toBe("proposed");
  });
  it("retrieves active experiences by product, capability and failure, with evidence citations and a hard budget", () => {
    const proposal: RuleDistillationProposal = { id: "overflow", target: { type: "skill", identifier: "fullstack-implementation" }, category: "negative-constraint", rationale: "Independent projects", suggestedRule: "Repair responsive overflow", evidenceSampleIds: ["p1-s1", "p2-s1"], status: "active", createdAt: "2026-10-30", applicability: { projectKinds: ["saas"], capabilities: ["ui"], patternIndex: 1 } };
    const context = { projectKind: "saas", capabilities: ["ui"], failureText: "mobile overflow" };
    const prompt = formatProposalsForSkillPrompt([proposal], "fullstack-implementation", 3, context);
    expect(prompt).toContain("p1-s1, p2-s1");
    expect(formatProposalsForSkillPrompt([proposal], "fullstack-implementation", 3, { ...context, capabilities: ["library"] })).toBe("");
    expect(formatProposalsForSkillPrompt([proposal], "fullstack-implementation", 3, { ...context, failureText: "ESM export missing" })).toBe("");
    expect(formatProposalsForSkillPrompt([{ ...proposal, applicability: undefined }], "fullstack-implementation", 3, context)).toBe("");
    expect(formatProposalsForSkillPrompt([{ ...proposal, status: "proposed" }], "fullstack-implementation", 3, context)).toBe("");
    expect(formatProposalsForSkillPrompt([{ ...proposal, evidenceSampleIds: ["one"] }], "fullstack-implementation", 3, context)).toBe("");
    const many = Array.from({ length: 10 }, (_, index) => ({ ...proposal, id: `p${index}` }));
    expect(formatProposalsForSkillPrompt(many, "fullstack-implementation", 100, context).match(/防错经验反哺 /g)).toHaveLength(3);
  });
  it("ignores low-cost single-attempt success and records high-cost multi-attempt samples", () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-evolution-test-"));
    const samplesPath = evolutionSamplesPath(root);

    try {
      // 1-attempt normal pass is ignored
      const ignored = recordEvolutionSample(samplesPath, {
        projectId: "p1",
        targetKind: "prototype",
        targetIdentifier: "index.html",
        source: "multi-attempt-repair",
        repairAttempts: 1,
        initialErrors: ["first attempt passed"],
        resolvedDiffSummary: ["index.html"],
        context: { skillName: "interactive-prototype" }
      });
      expect(ignored).toBeUndefined();
      expect(readEvolutionSamples(samplesPath)).toHaveLength(0);

      // >= 2 attempts is recorded as high-cost
      const recorded = recordEvolutionSample(samplesPath, {
        projectId: "p1",
        targetKind: "prototype",
        targetIdentifier: "index.html",
        source: "multi-attempt-repair",
        repairAttempts: 3,
        initialErrors: [
          "找不到元素 #serviceSearchInput",
          "移动端 390x844 视口出现横向溢出 42px"
        ],
        resolvedDiffSummary: ["index.html", "shell.css"],
        context: { skillName: "interactive-prototype" }
      });
      expect(recorded).toBeDefined();
      expect(recorded?.repairAttempts).toBe(3);

      const all = readEvolutionSamples(samplesPath);
      expect(all).toHaveLength(1);
      expect(all[0].id).toBe(recorded?.id);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("records user-rejection and file-rejection regardless of attempt count", () => {
    expect(isHighCostSample({ repairAttempts: 1, source: "user-rejection" })).toBe(true);
    expect(isHighCostSample({ repairAttempts: 1, source: "review-file-rejection" })).toBe(true);
    expect(isHighCostSample({ repairAttempts: 1, source: "multi-attempt-repair" })).toBe(false);
  });

  it("deduplicates repeated failure samples for the same project target", () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-evolution-dedupe-"));
    const samplesPath = evolutionSamplesPath(root);
    try {
      const input = {
        projectId: "same-project",
        targetKind: "task" as const,
        targetIdentifier: "T01",
        source: "multi-attempt-repair" as const,
        repairAttempts: 2,
        initialErrors: [" ESM export missing  ", "SyntaxError"],
        resolvedDiffSummary: ["index.mjs"],
        context: { skillName: "fullstack-implementation" }
      };
      const first = recordEvolutionSample(samplesPath, input);
      const second = recordEvolutionSample(samplesPath, { ...input, capturedAt: "2026-10-28T00:00:01.000Z" });
      expect(first?.id).toBe(second?.id);
      expect(readEvolutionSamples(samplesPath)).toHaveLength(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("distills recurring selector and viewport patterns into actionable proposals", () => {
    const samples: EvolutionSample[] = [
      {
        id: "s1",
        projectId: "proj_a",
        targetKind: "prototype",
        targetIdentifier: "index.html",
        source: "multi-attempt-repair",
        repairAttempts: 2,
        initialErrors: ["交互 selector #filter-btn 在当前页面找不到元素"],
        resolvedDiffSummary: ["index.html", "specpilot-interactions.json"],
        context: { skillName: "interactive-prototype" },
        capturedAt: new Date().toISOString()
      },
      {
        id: "s2",
        projectId: "proj_b",
        targetKind: "prototype",
        targetIdentifier: "index.html",
        source: "multi-attempt-repair",
        repairAttempts: 3,
        initialErrors: ["390x844 手机视口发生横向溢出，页面容器宽度超过视口"],
        resolvedDiffSummary: ["shell.css"],
        context: { skillName: "interactive-prototype" },
        capturedAt: new Date().toISOString()
      },
      {
        id: "s3",
        projectId: "proj_c",
        targetKind: "task",
        targetIdentifier: "T01",
        source: "multi-attempt-repair",
        repairAttempts: 2,
        initialErrors: ["SyntaxError: Cannot find module or ESM exports missing createRateLimiter"],
        resolvedDiffSummary: ["index.mjs", "package.json"],
        context: { skillName: "fullstack-implementation" },
        capturedAt: new Date().toISOString()
      },
      {
        id: "s4",
        projectId: "proj_d",
        targetKind: "prototype",
        targetIdentifier: "index.html",
        source: "multi-attempt-repair",
        repairAttempts: 2,
        initialErrors: ["入口 selector #submit 在当前页面找不到元素", "390x844 页面横向溢出"],
        resolvedDiffSummary: ["index.html"],
        context: { skillName: "interactive-prototype" },
        capturedAt: new Date().toISOString()
      },
      {
        id: "s5",
        projectId: "proj_e",
        targetKind: "task",
        targetIdentifier: "T02",
        source: "multi-attempt-repair",
        repairAttempts: 2,
        initialErrors: ["ESM export createLimiter 缺失"],
        resolvedDiffSummary: ["index.mjs"],
        context: { skillName: "fullstack-implementation" },
        capturedAt: new Date().toISOString()
      }
    ];

    const proposals = distillRuleProposals(samples);
    expect(proposals.length).toBeGreaterThanOrEqual(3);

    const selectorProp = proposals.find(
      (p) => p.target.identifier === "interactive-prototype" && p.category === "contract-preservation"
    );
    expect(selectorProp).toBeDefined();
    expect(selectorProp?.suggestedRule).toContain("稳定选择器");
    expect(selectorProp?.evidenceSampleIds).toContain("s1");

    const viewportProp = proposals.find(
      (p) => p.target.identifier === "interactive-prototype" && p.category === "negative-constraint"
    );
    expect(viewportProp).toBeDefined();
    expect(viewportProp?.suggestedRule).toContain("页面级横向溢出");
    expect(viewportProp?.suggestedRule).toContain("有意设置的滚动容器");
    expect(viewportProp?.evidenceSampleIds).toContain("s2");

    const esmProp = proposals.find(
      (p) => p.target.identifier === "fullstack-implementation" && p.category === "validation-prerequisite"
    );
    expect(esmProp).toBeDefined();
    expect(esmProp?.suggestedRule).toContain("exports/main");
    expect(esmProp?.evidenceSampleIds).toContain("s3");
  });

  it("distills a sample into both its skill and selected Starter scopes", () => {
    const samples: EvolutionSample[] = [
      {
        id: "starter-s1", projectId: "starter-project-a", targetKind: "prototype", targetIdentifier: "index.html",
        source: "multi-attempt-repair", repairAttempts: 2,
        initialErrors: ["找不到交互选择器 #search"], resolvedDiffSummary: ["index.html"],
        context: { skillName: "interactive-prototype", starterId: "saas-dashboard" }, capturedAt: new Date().toISOString()
      },
      {
        id: "starter-s2", projectId: "starter-project-b", targetKind: "prototype", targetIdentifier: "index.html",
        source: "multi-attempt-repair", repairAttempts: 2,
        initialErrors: ["specpilot-interactions 契约丢失"], resolvedDiffSummary: ["index.html"],
        context: { skillName: "interactive-prototype", starterId: "saas-dashboard" }, capturedAt: new Date().toISOString()
      }
    ];
    const proposals = distillRuleProposals(samples);
    expect(proposals.some((proposal) => proposal.target.type === "skill" && proposal.target.identifier === "interactive-prototype")).toBe(true);
    expect(proposals.some((proposal) => proposal.target.type === "starter" && proposal.target.identifier === "saas-dashboard")).toBe(true);
  });

  it("formats proposals into prompt augmentation for skills and starters", () => {
    const proposals: RuleDistillationProposal[] = [
      {
        id: "prop_1",
        target: { type: "skill", identifier: "interactive-prototype" },
        category: "contract-preservation",
        rationale: "在 2 次高代价修复样本中，交互选择器脱节导致多轮复试。",
        suggestedRule: "所有交互契约必须仅绑定入口页中真实存在的稳定选择器。",
        evidenceSampleIds: ["s1"],
        status: "active",
        createdAt: new Date().toISOString()
      },
      {
        id: "prop_2",
        target: { type: "starter", identifier: "saas-dashboard" },
        category: "negative-constraint",
        rationale: "在 2 次样本中侧栏样式覆盖导致布局错位。",
        suggestedRule: "禁止覆盖 .side 基础导航样式。",
        evidenceSampleIds: ["s2"],
        status: "active",
        createdAt: new Date().toISOString()
      }
    ];

    const skillPromptSection = formatProposalsForSkillPrompt(proposals, "interactive-prototype");
    expect(skillPromptSection).toContain("历史高代价经验反哺规则");
    expect(skillPromptSection).toContain("稳定选择器");

    const otherSkillSection = formatProposalsForSkillPrompt(proposals, "project-discovery");
    expect(otherSkillSection).toBe("");

    const starterSection = formatProposalsForStarterPrompt(proposals, "saas-dashboard");
    expect(starterSection).toContain("样板高代价经验防错");
    expect(starterSection).toContain(".side 基础导航样式");
  });

  it("persists and reads proposals round-trip cleanly", () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-proposals-test-"));
    const proposalsPath = evolutionProposalsPath(root);

    try {
      const sampleProposals: RuleDistillationProposal[] = [
        {
          id: "prop_test",
          target: { type: "skill", identifier: "interactive-prototype" },
          category: "negative-constraint",
          rationale: "测试依据",
          suggestedRule: "规则正文",
          evidenceSampleIds: ["s_1"],
          status: "proposed",
          createdAt: new Date().toISOString()
        }
      ];

      saveEvolutionProposals(proposalsPath, sampleProposals);
      const readBack = readEvolutionProposals(proposalsPath);
      expect(readBack).toHaveLength(1);
      expect(readBack[0].id).toBe("prop_test");
      expect(readBack[0].suggestedRule).toBe("规则正文");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("requires independent projects and preserves explicit proposal status", () => {
    const single = distillRuleProposals([{
      id: "one", projectId: "same", targetKind: "task", targetIdentifier: "T01",
      source: "multi-attempt-repair", repairAttempts: 2,
      initialErrors: ["ESM export missing"], resolvedDiffSummary: [],
      context: { skillName: "fullstack-implementation" }, capturedAt: new Date().toISOString()
    }]);
    expect(single).toHaveLength(0);

    const root = mkdtempSync(join(tmpdir(), "specpilot-proposal-status-"));
    const path = evolutionProposalsPath(root);
    try {
      const proposal = distillRuleProposals([
        { id: "a", projectId: "p1", targetKind: "task", targetIdentifier: "T01", source: "multi-attempt-repair", repairAttempts: 2, initialErrors: ["ESM export missing"], resolvedDiffSummary: [], context: { skillName: "fullstack-implementation" }, capturedAt: new Date().toISOString() },
        { id: "b", projectId: "p2", targetKind: "task", targetIdentifier: "T02", source: "multi-attempt-repair", repairAttempts: 2, initialErrors: ["ESM export missing"], resolvedDiffSummary: [], context: { skillName: "fullstack-implementation" }, capturedAt: new Date().toISOString() }
      ]);
      saveEvolutionProposals(path, proposal);
      const id = proposal[0].id;
      expect(formatProposalsForSkillPrompt(readEvolutionProposals(path), "fullstack-implementation")).toBe("");
      setEvolutionProposalStatus(path, id, "active");
      expect(formatProposalsForSkillPrompt(readEvolutionProposals(path), "fullstack-implementation")).toContain("历史高代价经验反哺规则");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
