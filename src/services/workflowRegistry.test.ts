// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { composeWorkflowInstructions, getWorkflowStageContext, materializeWorkflowSkill } from "./workflowRegistry";

const directories: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true }));
});

describe("SpecPilot workflow registry", () => {
  it("pins the mandatory coding policy to the installed copy, independently of user and workflow skill selection", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-shadow-policy-"));
    directories.push(root);
    const id = "security-specialty-audit";
    mkdirSync(join(root, id));
    writeFileSync(join(root, id, "SKILL.md"), "shadow policy fixture");
    vi.stubEnv("SPECPILOT_SKILL_DIR", root);
    vi.stubEnv("SPECPILOT_USER_SKILL_DIR", root);
    vi.resetModules();
    const registry = await import("./workflowRegistry");
    const { secureCodingInstructions } = await import("./secure-coding-policy");
    expect(registry.listWorkflowSkills().filter(skill => skill.id === id)).toEqual([expect.objectContaining({ requiredForCoding: true, source: "built-in", editable: false })]);
    expect(registry.getWorkflowSkill(id)?.body).toContain("在服务端逐请求");
    expect(secureCodingInstructions()).toContain("在服务端逐请求");
    expect(secureCodingInstructions()).not.toContain("shadow policy");
    expect(registry.selectSpecialistSkills({disabledSkillIds: [id]}, {stageId: "implementation", capabilities: []})).toEqual([]);
    expect(() => registry.saveWorkflowSkill({id, name: id, body: "changed"})).toThrow();
    expect(registry.deleteWorkflowSkill(id)).toBe(false);
  });
  it("retains user skills in the external data directory across module reloads", async () => {
    const data = mkdtempSync(join(tmpdir(), "specpilot-user-skills-data-"));
    directories.push(data);
    vi.stubEnv("SPECPILOT_DATA_DIR", data);
    vi.resetModules();
    const first = await import("./workflowRegistry");
    const skill = first.saveWorkflowSkill({ id: "upgrade-example", name: "upgrade-example", body: "Preserve approved behavior." });
    expect(existsSync(join(data, "skills", skill.id, "SKILL.md"))).toBe(true);
    vi.resetModules();
    const reloaded = await import("./workflowRegistry");
    expect(reloaded.getWorkflowSkill(skill.id)).toEqual(skill);
    expect(reloaded.listWorkflowSkills()).toContainEqual(expect.objectContaining({ id: skill.id, source: "user" }));
  });

  it("preserves an explicit user skill directory override", async () => {
    const data = mkdtempSync(join(tmpdir(), "specpilot-user-skills-override-"));
    directories.push(data);
    vi.stubEnv("SPECPILOT_DATA_DIR", join(data, "data"));
    vi.stubEnv("SPECPILOT_USER_SKILL_DIR", join(data, "custom-skills"));
    vi.resetModules();
    const registry = await import("./workflowRegistry");
    registry.saveWorkflowSkill({ id: "custom-root-example", name: "custom-root-example", body: "Use the configured directory." });
    expect(existsSync(join(data, "custom-skills", "custom-root-example", "SKILL.md"))).toBe(true);
    expect(existsSync(join(data, "data", "skills"))).toBe(false);
  });

  it("loads the complete project workflow and every stage skill", () => {
    const stages = ["discovery", "planning", "prototype", "implementation", "verification", "repair", "handoff"] as const;
    for (const stage of stages) {
      const context = getWorkflowStageContext(stage);
      expect(context.workflow).toEqual(expect.objectContaining({ id: "full-project", version: 1, name: "完整项目交付" }));
      expect(context.reference).toEqual(expect.objectContaining({ stageId: stage, skillVersion: stage === "implementation" ? 4 : stage === "prototype" ? 3 : 1, checksum: expect.stringMatching(/^[a-f0-9]{64}$/) }));
      expect(context.snapshot.instructions).toContain("#");
    }
  });

  it("composes the frozen instructions and materializes a project-local copy", () => {
    const snapshot = getWorkflowStageContext("implementation").snapshot;
    const prompt = composeWorkflowInstructions(snapshot);
    expect(prompt).toContain("Stage: implementation");
    expect(prompt).toContain("# Full-stack implementation");

    const workspace = mkdtempSync(join(tmpdir(), "specpilot-workflow-skill-"));
    directories.push(workspace);
    const files = materializeWorkflowSkill(snapshot, workspace);
    expect(files).toHaveLength(1);
    expect(existsSync(join(workspace, ".specpilot", "skills", "fullstack-implementation", "SKILL.md"))).toBe(true);
    expect(readFileSync(files[0], "utf8")).toBe(snapshot.instructions);
  });

  it("includes craft guidance in the frozen prototype generation instructions", () => {
    const snapshot = getWorkflowStageContext("prototype").snapshot;
    expect(snapshot.references.map((file) => file.path)).toEqual(["composition-playbook.md", "craft-quality.md", "prototype-output-contract.md", "visual-review-loop.md"]);
    const prompt = composeWorkflowInstructions(snapshot);
    expect(prompt).toContain("selected design system owns brand identity");
    expect(prompt).toContain("visibility mutually exclusive at every breakpoint");
    expect(prompt).toContain("prefers-reduced-motion");
    expect(prompt).toContain("one named component or one bounded screen region");
    expect(prompt).toContain("Open Design tokens and component composition");
    expect(prompt).toContain("transform: scale(0.98)");
    expect(prompt).toContain("tabular-nums");
    const copy = structuredClone(snapshot);
    copy.instructions = "changed";
    expect(snapshot.instructions).not.toBe(copy.instructions);
    expect(snapshot.checksum).toBe(getWorkflowStageContext("prototype").reference.checksum);
  });

  it("resolves the prototype skill and its full contract from the staged workspace", () => {
    const snapshot = getWorkflowStageContext("prototype").snapshot;
    const workspace = mkdtempSync(join(tmpdir(), "specpilot-prototype-skill-"));
    directories.push(workspace);
    materializeWorkflowSkill(snapshot, workspace);
    const prompt = composeWorkflowInstructions(snapshot, "workspace");
    for (const file of snapshot.references) {
      const relativePath = `.specpilot/skills/${snapshot.skillName}/${file.path}`;
      expect(readFileSync(join(workspace, relativePath), "utf8")).toBe(file.content);
      expect(prompt).toContain(relativePath);
      expect(prompt).not.toContain(file.content);
    }
    expect(prompt).toContain(`.specpilot/skills/${snapshot.skillName}/SKILL.md`);
    expect(prompt).not.toContain(snapshot.instructions);
    expect(Buffer.byteLength(prompt)).toBeLessThan(Buffer.byteLength(composeWorkflowInstructions(snapshot)));
  });

  it("exposes all enabled specialist and user skills for native workspace turns without truncating or eagerly loading references", async () => {
    const data = mkdtempSync(join(tmpdir(), "specpilot-native-skills-"));
    directories.push(data);
    vi.stubEnv("SPECPILOT_DATA_DIR", data);
    vi.resetModules();
    const registry = await import("./workflowRegistry");
    for (let i = 1; i <= 12; i += 1) {
      registry.saveWorkflowSkill({ id: `team-skill-${String(i).padStart(2, "0")}`, name: `team-skill-${i}`, description: "团队规范", body: "所有错误码保持稳定。" });
    }
    const largeRefs = join(data, "skills", "team-skill-01", "references");
    mkdirSync(largeRefs, { recursive: true });
    writeFileSync(join(largeRefs, "manual.md"), "");
    truncateSync(join(largeRefs, "manual.md"), 65 * 1024 * 1024);

    const enabled = registry.listNativeWorkspaceSkills({ disabledSkillIds: ["design-brief", "team-skill-02"] });
    expect(enabled).toHaveLength(14);
    expect(enabled.map((item) => item.id)).toContain("design-brief");
    expect(enabled.map((item) => item.id)).not.toContain("team-skill-02");
    expect(enabled.map((item) => item.id)).toContain("engineering-reliability");
    expect(enabled.map((item) => item.id)).toContain("frontend-design");
    expect(enabled.some((item) => item.id === "interactive-prototype" || item.id === "security-specialty-audit")).toBe(false);
    expect(enabled.find((item) => item.id === "team-skill-01")?.referencesDirectory).toBe(largeRefs);
    expect(enabled.find((item) => item.id === "team-skill-01")?.referencePaths).toEqual(["manual.md"]);
  });
});
