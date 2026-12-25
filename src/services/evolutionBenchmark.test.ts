import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildTaskBenchmarkRun,
  compareRsiCohorts,
  extractTaskBenchmarkRuns,
  freezeTaskControlBaseline,
  mergeBenchmarkRuns,
  runRsiBenchmark,
  summarizeProviderPerformance,
  taskControlFingerprints,
  type BenchmarkRunRecord
} from "./evolutionBenchmark";
import { createWorkspaceCheckpoint, workspaceManifest } from "../server/workspaceCheckpoint";
import type { AgentTask, Project } from "../domain/project/types";

const controlA = {
  inputFingerprint: "in-aaa",
  codeBaseline: "base-v1",
  acceptanceFingerprint: "ac-v1"
};

describe("evolutionBenchmark", () => {
  it("computes deltas only on matched control variables and distinguishes paired-low-sample vs sufficient", () => {
    const runs: BenchmarkRunRecord[] = [
      { sampleId: "website-1", ...controlA, projectKind: "website", providerId: "codex", model: "gpt-5", cohort: "baseline", success: true, firstPass: false, regressed: false, repairAttempts: 2, durationMs: 4000, verificationPassed: true },
      { sampleId: "saas-1", ...controlA, projectKind: "saas", providerId: "codex", model: "gpt-5", cohort: "baseline", success: false, firstPass: false, regressed: true, repairAttempts: 3, durationMs: 6000, verificationPassed: false },
      { sampleId: "website-1", ...controlA, projectKind: "website", providerId: "codex", model: "gpt-5", cohort: "rsi", appliedRuleIds: ["prop_1"], appliedRuleVersions: ["prop_1@abc123"], success: true, firstPass: true, regressed: false, repairAttempts: 0, durationMs: 2500, verificationPassed: true },
      // Different provider/model for saas-1 must NOT be paired with codex/gpt-5 baseline!
      { sampleId: "saas-1", ...controlA, projectKind: "saas", providerId: "embedded", model: "model-x", cohort: "rsi", appliedRuleIds: ["prop_1"], appliedRuleVersions: ["prop_1@abc123"], success: true, firstPass: false, regressed: false, repairAttempts: 1, durationMs: 3500, verificationPassed: true }
    ];

    const lowSample = compareRsiCohorts(runs);
    expect(lowSample.comparisonStatus).toBe("paired-low-sample");
    expect(lowSample.matchedPairCount).toBe(1);
    expect(lowSample.matchedSampleIds).toEqual(["website-1"]);
    expect(lowSample.uncontrolledSampleIds).toEqual(["saas-1"]);
    expect(lowSample.rejectedMismatches).toEqual([
      { sampleId: "saas-1", mismatches: ["model", "providerId"] }
    ]);
    expect(lowSample.baseline).toMatchObject({ runCount: 1, successRate: 1, firstPassRate: 0, regressionRate: 0, avgRepairAttempts: 2, avgDurationMs: 4000 });
    expect(lowSample.rsi).toMatchObject({ runCount: 1, successRate: 1, firstPassRate: 1, regressionRate: 0, avgRepairAttempts: 0, avgDurationMs: 2500 });
    expect(lowSample.deltas).toEqual({
      successRateDelta: 0,
      firstPassRateDelta: 1,
      regressionRateDelta: 0,
      avgRepairAttemptsDelta: -2,
      avgDurationMsDelta: -1500
    });

    const customThreshold = compareRsiCohorts(runs, { minMatchedPairs: 1 });
    expect(customThreshold.comparisonStatus).toBe("sufficient");

    const providers = summarizeProviderPerformance(runs);
    expect(providers).toEqual([
      expect.objectContaining({ providerId: "codex", model: "gpt-5", runCount: 3, successRate: 0.6667 }),
      expect.objectContaining({ providerId: "embedded", model: "model-x", runCount: 1, successRate: 1 })
    ]);
  });

  it("rejects mismatched code baselines and acceptance criteria even for the same sampleId and model", () => {
    const mismatched: BenchmarkRunRecord[] = [
      { sampleId: "s1", inputFingerprint: "in-1", codeBaseline: "base-v1", acceptanceFingerprint: "ac-1", projectKind: "website", providerId: "codex", model: "gpt-5", cohort: "baseline", success: false, firstPass: false, regressed: true, repairAttempts: 2, durationMs: 3000, verificationPassed: false },
      { sampleId: "s1", inputFingerprint: "in-1", codeBaseline: "base-v2", acceptanceFingerprint: "ac-2", projectKind: "website", providerId: "codex", model: "gpt-5", cohort: "rsi", appliedRuleIds: ["r1"], success: true, firstPass: true, regressed: false, repairAttempts: 0, durationMs: 1200, verificationPassed: true }
    ];
    const report = runRsiBenchmark(mismatched);
    expect(report.fixedMechanisms.passedCount).toBe(report.fixedMechanisms.totalCount);
    expect(report.cohortComparison.comparisonStatus).toBe("insufficient-matched-samples");
    expect(report.cohortComparison.matchedSampleIds).toEqual([]);
    expect(report.cohortComparison.rejectedMismatches).toEqual([
      { sampleId: "s1", mismatches: ["acceptanceFingerprint", "codeBaseline"] }
    ]);
  });

  it("classifies tasks strictly by recorded appliedEvolutionRules rather than skill selection reason strings", () => {
    const runs = extractTaskBenchmarkRuns({
      projects: [{
        id: "p1",
        name: "Demo",
        type: "saas",
        summary: "Demo",
        scope: ["登录"],
        missing: [],
        analysis: { projectKind: "saas", projectType: "SaaS", summary: "", coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, source: { providerId: "codex", providerName: "Codex", createdAt: "2026-11-10T00:00:00.000Z" } },
        materials: [],
        createdAt: "2026-11-10T00:00:00.000Z"
      }],
      agents: {
        p1: {
          projectId: "p1",
          tasks: [
            {
              id: "t1",
              title: "T01 登录｜说明",
              agent: "Codex",
              providerId: "codex",
              model: "gpt-5",
              status: "done",
              verificationStatus: "passed",
              progress: 100,
              detail: "ok",
              durationMs: 2200,
              workflow: {
                workflowId: "wf-impl",
                workflowVersion: 1,
                stageId: "implementation",
                skillName: "implementation",
                skillVersion: 1,
                checksum: "x",
                instructions: "",
                references: [],
                capturedAt: "2026-11-10T00:00:00.000Z",
                selectedSkills: [{ id: "fullstack-implementation", version: 1, checksum: "x", reason: "implementation · ui" }]
              },
              appliedEvolutionRules: [
                {
                  id: "prop_ui_1",
                  targetType: "skill",
                  targetId: "fullstack-implementation",
                  category: "negative-constraint",
                  ruleVersion: "v1234567890ab",
                  appliedAt: "2026-11-10T00:00:00.000Z"
                }
              ]
            },
            {
              id: "t2",
              title: "T02 基线｜说明",
              agent: "Codex",
              providerId: "codex",
              model: "gpt-5",
              status: "done",
              verificationStatus: "passed",
              progress: 100,
              detail: "ok",
              durationMs: 3100,
              appliedEvolutionRules: []
            },
            { id: "t3", title: "T03 队列", agent: "Codex", status: "queued", progress: 0, detail: "queued" }
          ],
          timeline: [],
          logs: [],
          tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 },
          validations: [],
          changes: [],
          rollback: { version: "", checkedAt: "", canRollback: false }
        }
      }
    });

    expect(runs).toEqual([
      expect.objectContaining({
        taskId: "t1",
        sampleId: "p1:T01 登录",
        cohort: "rsi",
        appliedRuleIds: ["prop_ui_1"],
        appliedRuleVersions: ["prop_ui_1@v1234567890ab"],
        inputFingerprint: expect.any(String),
        acceptanceFingerprint: expect.any(String)
      }),
      expect.objectContaining({
        taskId: "t2",
        sampleId: "p1:T02 基线",
        cohort: "baseline"
      })
    ]);
    expect(runs[0].codeBaseline).toBeUndefined();

    const merged = mergeBenchmarkRuns(
      [{ ...runs[0], durationMs: 2100 }],
      runs
    );
    expect(merged.find((item) => item.taskId === "t1")?.durationMs).toBe(2100);
  });

  it("never pairs runs with missing control variables even when 5 or more pairs omit them", () => {
    const incompleteRuns: BenchmarkRunRecord[] = [1, 2, 3, 4, 5].flatMap((index) => [
      {
        sampleId: `sample-${index}`,
        projectKind: "website",
        providerId: "codex",
        cohort: "baseline" as const,
        success: false,
        firstPass: false,
        regressed: false,
        repairAttempts: 1,
        durationMs: 2000,
        verificationPassed: false
      },
      {
        sampleId: `sample-${index}`,
        projectKind: "website",
        providerId: "codex",
        cohort: "rsi" as const,
        appliedRuleIds: ["r1"],
        success: true,
        firstPass: true,
        regressed: false,
        repairAttempts: 0,
        durationMs: 1200,
        verificationPassed: true
      }
    ]);
    const comparison = compareRsiCohorts(incompleteRuns);
    expect(comparison.comparisonStatus).toBe("insufficient-matched-samples");
    expect(comparison.matchedPairCount).toBe(0);
    expect(comparison.matchedSampleIds).toEqual([]);
    expect(comparison.uncontrolledSampleIds).toEqual(["sample-1", "sample-2", "sample-3", "sample-4", "sample-5"]);
    expect(comparison.rejectedMismatches[0]).toEqual({
      sampleId: "sample-1",
      mismatches: ["missing:acceptanceFingerprint", "missing:codeBaseline", "missing:inputFingerprint", "missing:model"]
    });
  });

  it("freezes pre-execution workspace file digests and material snapshot content hashes", () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-bench-baseline-"));
    const workspace = join(root, "workspace");
    const checkpointDir = join(root, "checkpoints");
    const previousCheckpointDir = process.env.SPECPILOT_CHECKPOINT_DIR;
    process.env.SPECPILOT_CHECKPOINT_DIR = checkpointDir;
    mkdirSync(join(workspace, "src"), { recursive: true });
    writeFileSync(join(workspace, "src", "app.ts"), "export const version = 1;\n");
    try {
      const baseProject: Project = {
        id: "proj_bench_1",
        name: "Bench",
        type: "cli",
        summary: "Bench CLI",
        scope: ["核心命令"],
        missing: [],
        materials: [{ id: "mat-1", type: "document", label: "Spec", content: "v1 spec content", version: 1 }],
        analysis: { projectKind: "other", projectType: "CLI", summary: "", coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, source: { providerId: "codex", providerName: "Codex", createdAt: "2026-11-10T00:00:00.000Z" } },
        createdAt: "2026-11-10T00:00:00.000Z"
      };
      const baseTask: AgentTask = {
        id: "task_1",
        title: "T01 核心",
        agent: "Codex",
        providerId: "codex",
        model: "gpt-5",
        status: "done",
        verificationStatus: "passed",
        progress: 100,
        detail: "ok",
        materialIds: ["mat-1"],
        materialSnapshots: [{ materialId: "mat-1", version: 1, type: "document", label: "Spec", content: "v1 spec content", capturedAt: "2026-11-10T00:00:00.000Z" }],
        acceptanceCriteria: ["核心测试通过"]
      };

      const cp1 = createWorkspaceCheckpoint(baseProject.id, workspace);
      const frozen = freezeTaskControlBaseline(baseProject, { ...baseTask, checkpointId: cp1.id }, workspaceManifest(workspace), cp1.id);
      const run1 = buildTaskBenchmarkRun(baseProject, { ...baseTask, checkpointId: cp1.id, controlBaseline: frozen });
      expect(run1.codeBaseline).toBe(frozen.codeBaseline);

      // Post-execution workspace mutation does NOT alter an already-frozen pre-execution controlBaseline.
      writeFileSync(join(workspace, "src", "app.ts"), "export const version = 2;\n");
      const stillFrozen = buildTaskBenchmarkRun(baseProject, { ...baseTask, checkpointId: cp1.id, controlBaseline: frozen });
      expect(stillFrozen.codeBaseline).toBe(run1.codeBaseline);

      // Changing workspace files BEFORE a new checkpoint changes codeBaseline!
      const cp2 = createWorkspaceCheckpoint(baseProject.id, workspace);
      const changedCodeFp = taskControlFingerprints(baseProject, { ...baseTask, checkpointId: cp2.id });
      expect(changedCodeFp.codeBaseline).toBeDefined();
      expect(changedCodeFp.codeBaseline).not.toBe(frozen.codeBaseline);

      // Changing material snapshot content changes inputFingerprint!
      const changedMatTask: AgentTask = {
        ...baseTask,
        materialSnapshots: [{ materialId: "mat-1", version: 2, type: "document", label: "Spec", content: "v2 spec content", capturedAt: "2026-11-10T00:05:00.000Z" }]
      };
      const changedMatFp = taskControlFingerprints(baseProject, changedMatTask, { workspaceManifest: workspaceManifest(workspace) });
      expect(changedMatFp.inputFingerprint).not.toBe(frozen.inputFingerprint);

      // Changing task detail after `｜` (e.g. password login -> enterprise SSO) MUST change inputFingerprint!
      const manifestNow = workspaceManifest(workspace);
      const authTask: AgentTask = {
        ...baseTask,
        title: "T01 登录｜账号密码登录",
        verificationRequirements: [
          { taskIndex: 0, instruction: "node --test tests/password-auth.test.mjs", command: "node --test tests/password-auth.test.mjs", evidenceKinds: ["test"], status: "specified" }
        ]
      };
      const authFp = taskControlFingerprints(baseProject, authTask, { workspaceManifest: manifestNow });
      const ssoTask: AgentTask = {
        ...baseTask,
        title: "T01 登录｜企业单点登录",
        verificationRequirements: [
          { taskIndex: 0, instruction: "node --test tests/sso-auth.test.mjs", command: "node --test tests/sso-auth.test.mjs", evidenceKinds: ["test"], status: "specified" }
        ]
      };
      const ssoFp = taskControlFingerprints(baseProject, ssoTask, { workspaceManifest: manifestNow });
      expect(ssoFp.inputFingerprint).not.toBe(authFp.inputFingerprint);
      expect(ssoFp.acceptanceFingerprint).not.toBe(authFp.acceptanceFingerprint);

      // Changing effective runtime test command MUST also change acceptanceFingerprint!
      const customProject: Project = {
        ...baseProject,
        runtimeConfig: {
          providerId: "codex",
          workspacePath: workspace,
          testCommand: "node --test tests/custom-a.test.mjs",
          lintCommand: "",
          typecheckCommand: "",
          buildCommand: ""
        }
      };
      const customA = taskControlFingerprints(customProject, authTask, { workspaceManifest: manifestNow });
      const customB = taskControlFingerprints(
        { ...customProject, runtimeConfig: { ...customProject.runtimeConfig!, testCommand: "node --test tests/custom-b.test.mjs" } },
        authTask,
        { workspaceManifest: manifestNow }
      );
      expect(customB.acceptanceFingerprint).not.toBe(customA.acceptanceFingerprint);
    } finally {
      if (previousCheckpointDir === undefined) delete process.env.SPECPILOT_CHECKPOINT_DIR;
      else process.env.SPECPILOT_CHECKPOINT_DIR = previousCheckpointDir;
      rmSync(root, { recursive: true, force: true });
    }
  });
});
