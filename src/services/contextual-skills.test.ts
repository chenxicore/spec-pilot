// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "specpilot-context-skills-")); vi.stubEnv("SPECPILOT_USER_SKILL_DIR", root); vi.resetModules(); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

describe("contextual specialist selection", () => {
  it("keeps stage skills distinct and excludes visual skills from headless work", async () => {
    const registry = await import("./workflowRegistry");
    expect(registry.listWorkflowSkills().filter((skill) => skill.kind === "stage")).toHaveLength(7);
    expect(registry.selectSpecialistSkills({}, { stageId: "prototype", capabilities: ["ui"] }).map((item) => item.id)).toEqual(["design-brief", "frontend-design"]);
    expect(registry.selectSpecialistSkills({}, { stageId: "implementation", capabilities: ["http-api"] }).map((item) => item.id)).toEqual(["engineering-reliability"]);
    expect(registry.selectSpecialistSkills({}, { stageId: "verification", capabilities: ["cli"] }).map((item) => item.id)).toEqual(["engineering-reliability"]);
    expect(registry.selectSpecialistSkills({}, { stageId: "implementation", capabilities: ["library"] })).toEqual([]);
    expect(registry.selectSpecialistSkills({ disabledSkillIds: ["frontend-design"] }, { stageId: "implementation", capabilities: ["ui"] }).map((item) => item.id)).toEqual(["frontend-design"]);
    registry.saveWorkflowSkill({ name: "custom-ui", body: "Extra UI rule", applicability: { stages: ["implementation"], capabilities: ["ui"] } });
    expect(registry.selectSpecialistSkills({}, { stageId: "implementation", capabilities: ["ui"] }).map((item) => item.id)).toEqual(["custom-ui", "frontend-design"]);
    expect(registry.selectSpecialistSkills({ disabledSkillIds: ["custom-ui"] }, { stageId: "implementation", capabilities: ["ui"] }).map((item) => item.id)).toEqual(["frontend-design"]);
  });

  it("matches stages, capabilities, product types and keywords instead of broadcasting custom skills", async () => {
    const registry = await import("./workflowRegistry");
    registry.saveWorkflowSkill({ name: "legacy", body: "Legacy visual advice" });
    registry.saveWorkflowSkill({ name: "engine-contract", body: "Verify exported engine calls", applicability: { stages: ["implementation"], capabilities: ["library"], projectKinds: ["other"], keywords: ["engine"] } });
    const context = { stageId: "implementation" as const, capabilities: ["library"], projectKind: "other", text: "Build an ENGINE" };
    expect(registry.selectSpecialistSkills({}, context).map((item) => item.id)).toEqual(["engine-contract"]);
    expect(registry.selectSpecialistSkills({}, { ...context, text: "Unrelated" })).toEqual([]);
    expect(registry.selectSpecialistSkills({}, { ...context, stageId: "planning" })).toEqual([]);
    expect(registry.composeEnabledUserSkillInstructions({})).toBe("");
    expect(registry.getWorkflowSkill("legacy")?.body).toContain("Legacy visual advice");
  });

  it("bounds selection and freezes version, instructions and checksums for reproducible execution", async () => {
    const registry = await import("./workflowRegistry");
    for (let index = 0; index < 5; index += 1) registry.saveWorkflowSkill({ name: `engine-${index}`, body: `instruction ${index}`, applicability: { stages: ["implementation"], capabilities: ["library"] } });
    const context = { stageId: "implementation" as const, capabilities: ["library"] };
    const snapshot = registry.getWorkflowStageContext("implementation", context).snapshot;
    expect(snapshot.specialistSkills).toHaveLength(3);
    expect(snapshot.selectedSkills?.[0]).toMatchObject({ id: "engine-0", version: 1, reason: "implementation · library", checksum: expect.stringMatching(/^[a-f0-9]{64}$/) });
    registry.saveWorkflowSkill({ name: "engine-0", body: "new instructions" });
    expect(registry.composeWorkflowInstructions(snapshot)).toContain("instruction 0");
    expect(registry.composeWorkflowInstructions(snapshot)).not.toContain("new instructions");
    expect(registry.getWorkflowStageContext("implementation", context).snapshot.checksum).not.toBe(snapshot.checksum);
    expect(registry.getWorkflowSkill("engine-0")?.version).toBe(2);
    const files = registry.materializeWorkflowSkill(snapshot, join(root, "workspace"));
    expect(files.some((path) => path.endsWith("specialists.md"))).toBe(true);
  });

  it("retains applicability when cloning and prevents overriding an official ID", async () => {
    const registry = await import("./workflowRegistry");
    expect(registry.cloneWorkflowSkill("frontend-design").applicability).toMatchObject({ stages: ["prototype", "implementation", "repair"], capabilities: ["ui"] });
    expect(() => registry.saveWorkflowSkill({ name: "frontend-design", body: "overwrite" })).toThrow("独立 ID");
  });
});
