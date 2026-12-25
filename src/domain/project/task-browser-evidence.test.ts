import { describe, expect, it } from "vitest";
import { taskBrowserEvidenceCriterionIds, validationAcceptanceContext } from "./task-browser-evidence";
import type { AgentTask, ValidationResult } from "./types";

function fixture() {
  const task: AgentTask = { id: "task_specialist", title: "Permissions", agent: "Test", status: "done", progress: 100, detail: "Verified", sourcePrototypeVersion: 3, sourceDeliverableId: "task", sourceDeliverableVersion: 7, acceptanceCriteria: ["Save permissions", "Protect restricted routes"] };
  const validation: ValidationResult = { evidenceScope: "implementation", kind: "test", command: "node --test permissions.test.mjs", status: "passed", output: [], acceptanceCriterionIds: ["AC-01", "AC-02"], acceptanceEvidence: [{ criterionId: "AC-01", evidenceKinds: ["browser", "api"] }, { criterionId: "AC-02", evidenceKinds: ["browser"] }], acceptanceContext: validationAcceptanceContext("project_one", task) };
  task.validations = [validation];
  return { task, validation };
}

describe("host-bound task browser evidence", () => {
  it("retains explicit criteria without inventing interaction mappings", () => {
    const { task } = fixture();
    expect(taskBrowserEvidenceCriterionIds("project_one", task)).toEqual(["AC-01", "AC-02"]);
    expect(task.prototypeAcceptanceMappings).toBeUndefined();
  });

  const invalidCases: Array<[string, (task: AgentTask, validation: ValidationResult) => void]> = [
    ["legacy evidence without host provenance", (_, v) => { v.acceptanceContext = undefined; }],
    ["other project", (_, v) => { v.acceptanceContext!.projectId = "project_other"; }],
    ["other task", (_, v) => { v.acceptanceContext!.taskId = "task_other"; }],
    ["other prototype", (_, v) => { v.acceptanceContext!.sourcePrototypeVersion = 2; }],
    ["other deliverable", (_, v) => { v.acceptanceContext!.sourceDeliverableId = "prd"; }],
    ["other package", (_, v) => { v.acceptanceContext!.sourceDeliverableVersion = 6; }],
    ["missing frozen prototype", (_, v) => { delete v.acceptanceContext!.sourcePrototypeVersion; }],
    ["changed criterion text", (t) => { t.acceptanceCriteria = ["Changed", "Changed again"]; }],
    ["failed execution", (_, v) => { v.status = "failed"; }],
    ["skipped execution", (_, v) => { v.status = "skipped"; }],
    ["prototype simulation", (_, v) => { v.evidenceScope = "prototype"; }],
    ["missing implementation scope", (_, v) => { delete v.evidenceScope; }],
    ["stale validation", (_, v) => { v.stale = { staleAt: "now", reason: "changed", revisionId: "rev" }; }],
    ["stale task", (t) => { t.stale = { staleAt: "now", reason: "changed", revisionId: "rev" }; }],
    ["build output", (_, v) => { v.kind = "build"; }],
    ["unbound generic replay", (_, v) => { v.command = "specpilot browser-check task_specialist"; }],
    ["empty command", (_, v) => { v.command = " "; }],
    ["browser keywords without explicit typed evidence", (_, v) => { v.acceptanceEvidence = []; v.output = ["browser passed"]; }],
    ["missing criterion binding", (_, v) => { v.acceptanceCriterionIds = []; }]
  ];
  it.each(invalidCases)("excludes %s", (_, mutate) => {
    const { task, validation } = fixture();
    mutate(task, validation);
    expect(taskBrowserEvidenceCriterionIds("project_one", task)).toEqual([]);
  });

  it("counts only the exact typed criterion, not neighboring or unknown criteria", () => {
    const { task, validation } = fixture();
    validation.acceptanceEvidence = [{ criterionId: "AC-01", evidenceKinds: ["api"] }, { criterionId: "AC-02", evidenceKinds: ["browser"] }, { criterionId: "AC-99", evidenceKinds: ["browser"] }];
    validation.acceptanceCriterionIds!.push("AC-99");
    validation.acceptanceContext!.criterionFingerprints["AC-99"] = "12345678";
    expect(taskBrowserEvidenceCriterionIds("project_one", task)).toEqual(["AC-02"]);
  });

  it("captures criterion fingerprints independently of later task mutations", () => {
    const { task, validation } = fixture();
    const before = structuredClone(validation.acceptanceContext);
    task.acceptanceCriteria![0] = "New behavior";
    expect(validation.acceptanceContext).toEqual(before);
    expect(taskBrowserEvidenceCriterionIds("project_one", task)).toEqual(["AC-02"]);
  });
});
