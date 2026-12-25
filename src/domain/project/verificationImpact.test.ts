import { describe, expect, it } from "vitest";
import type { AgentTask, ProjectTraceability } from "./types";
import { analyzeVerificationImpact } from "./verificationImpact";

function makeTraceability(): ProjectTraceability {
  return {
    version: 1,
    updatedAt: "2026-11-13T00:00:00.000Z",
    requirements: [
      {
        id: "req-auth",
        label: "用户登录与鉴权",
        source: "project-scope",
        tasks: [
          {
            id: "task-auth",
            title: "T01 登录接口与页面",
            status: "done",
            files: ["src/server/auth.ts", "src/app/Login.tsx"],
            validations: [
              { kind: "test", status: "passed", command: "pnpm test auth" },
              { kind: "build", status: "passed", command: "pnpm run build" }
            ],
            acceptanceCriteria: [
              {
                id: "AC-01",
                label: "支持登录与失败提示",
                category: "requirement",
                status: "passed",
                requiredEvidenceKinds: ["test", "api", "browser"],
                evidenceKinds: ["test", "api", "browser"],
                validationKinds: ["test"]
              }
            ]
          }
        ]
      },
      {
        id: "req-report",
        label: "导出报表统计",
        source: "project-scope",
        tasks: [
          {
            id: "task-report",
            title: "T02 报表统计模块",
            status: "done",
            files: ["src/domain/report.ts"],
            validations: [
              { kind: "test", status: "passed", command: "pnpm test report" },
              { kind: "typecheck", status: "passed", command: "pnpm exec tsc --noEmit" }
            ],
            acceptanceCriteria: [
              {
                id: "AC-02",
                label: "生成统计汇总",
                category: "requirement",
                status: "passed",
                requiredEvidenceKinds: ["test"],
                evidenceKinds: ["test"],
                validationKinds: ["test"]
              }
            ]
          }
        ]
      }
    ],
    unlinkedTasks: [],
    summary: {
      requirementCount: 2,
      linkedRequirementCount: 2,
      verifiedRequirementCount: 2,
      taskCount: 2,
      fileCount: 3,
      validationCount: 4,
      staleObjectCount: 0
    }
  };
}

describe("analyzeVerificationImpact", () => {
  it("scopes affected requirements and preserves unaffected evidence for mapped file changes", () => {
    const impact = analyzeVerificationImpact({
      changedFiles: ["./src/domain/report.ts"],
      traceability: makeTraceability(),
      capabilities: ["library"]
    });

    expect(impact.fullRevalidation).toBe(false);
    expect(impact.affectedTaskIds).toEqual(["task-report"]);
    expect(impact.preservedTaskIds).toEqual(["task-auth"]);
    expect(impact.affectedRequirementIds).toEqual(["req-report"]);
    expect(impact.preservedRequirementIds).toEqual(["req-auth"]);
    expect(impact.requiredChecks).toEqual(["build", "lint", "test", "typecheck"]);
    expect(impact.preservedEvidence).toEqual([
      { taskId: "task-auth", taskTitle: "T01 登录接口与页面", kind: "test", command: "pnpm test auth", status: "passed" },
      { taskId: "task-auth", taskTitle: "T01 登录接口与页面", kind: "build", command: "pnpm run build", status: "passed" }
    ]);
  });

  it("forces full revalidation when shared config files or unmapped files change", () => {
    const traceability = makeTraceability();

    const configImpact = analyzeVerificationImpact({
      changedFiles: ["package.json"],
      traceability,
      capabilities: ["ui", "http-api"]
    });
    expect(configImpact.fullRevalidation).toBe(true);
    expect(configImpact.affectedTaskIds).toEqual(["task-auth", "task-report"]);
    expect(configImpact.preservedTaskIds).toEqual([]);

    const unmappedImpact = analyzeVerificationImpact({
      changedFiles: ["src/new-shared.ts"],
      traceability,
      capabilities: ["ui", "http-api"]
    });
    expect(unmappedImpact.fullRevalidation).toBe(true);
    expect(unmappedImpact.reasons.some((reason) => reason.includes("未映射"))).toBe(true);
  });

  it("propagates impact to downstream dependent tasks", () => {
    const traceability = makeTraceability();
    const tasks: AgentTask[] = [
      { id: "task-auth", title: "T01", agent: "test", status: "done", progress: 100, detail: "" },
      { id: "task-report", title: "T02", agent: "test", status: "done", progress: 100, detail: "", dependsOnTaskIds: ["task-auth"] }
    ];

    const impact = analyzeVerificationImpact({
      changedFiles: ["src/server/auth.ts"],
      traceability,
      tasks,
      capabilities: ["ui", "http-api"]
    });

    expect(impact.affectedTaskIds).toEqual(["task-auth", "task-report"]);
    expect(impact.affectedRequirementIds).toEqual(["req-auth", "req-report"]);
    expect(impact.fullRevalidation).toBe(true);
  });

  it("preserves all current passing evidence when no files changed", () => {
    const impact = analyzeVerificationImpact({
      changedFiles: [],
      traceability: makeTraceability()
    });

    expect(impact.fullRevalidation).toBe(false);
    expect(impact.affectedTaskIds).toEqual([]);
    expect(impact.requiredChecks).toEqual([]);
    expect(impact.preservedTaskIds).toEqual(["task-auth", "task-report"]);
    expect(impact.preservedRequirementIds).toEqual(["req-auth", "req-report"]);
    expect(impact.preservedEvidence).toHaveLength(4);
  });

  it("limits required checks by changed file dependency instead of copying all task validations", () => {
    const traceability = makeTraceability();
    const uiTask = traceability.requirements[0].tasks[0];
    uiTask.files = ["src/app/Login.css", "src/app/Login.tsx"];
    uiTask.validations = [
      { kind: "test", status: "passed", command: "pnpm test" },
      { kind: "lint", status: "passed", command: "pnpm run lint" },
      { kind: "typecheck", status: "passed", command: "pnpm exec tsc --noEmit" },
      { kind: "build", status: "passed", command: "pnpm run build" }
    ];

    const cssOnly = analyzeVerificationImpact({
      changedFiles: ["src/app/Login.css"],
      traceability,
      capabilities: ["ui", "http-api"]
    });
    expect(cssOnly.fullRevalidation).toBe(false);
    expect(cssOnly.affectedTaskIds).toEqual(["task-auth"]);
    expect(cssOnly.requiredChecks).toEqual(["browser", "build", "page"]);

    const testOnlyTraceability = makeTraceability();
    testOnlyTraceability.requirements[1].tasks[0].files = ["src/domain/report.ts", "src/domain/report.test.ts"];
    testOnlyTraceability.requirements[1].tasks[0].validations = uiTask.validations;
    const testOnly = analyzeVerificationImpact({
      changedFiles: ["src/domain/report.test.ts"],
      traceability: testOnlyTraceability,
      capabilities: ["library"]
    });
    expect(testOnly.requiredChecks).toEqual(["lint", "test", "typecheck"]);
  });
});
