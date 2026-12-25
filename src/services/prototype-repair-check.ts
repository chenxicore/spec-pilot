import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { inspectPrototypeRepairCandidate, prototypeRepairAssertionRequirements, prototypeStateScenarioContract, type PrototypeRepairStaticContext } from "./prototypeWorkspaceIO.js";

// This is an edit-time aid, not a promotion API. The host never consumes this
// report as acceptance evidence and revalidates its own in-memory context.
const inputPath = process.argv[2] ? resolve(process.argv[2]) : undefined;
let issues: string[] = [];
let code: string | undefined;
let runtimeSelectors: ReturnType<typeof inspectPrototypeRepairCandidate>["runtimeSelectors"] = [];
let stateScenarioProtocol: ReturnType<typeof prototypeStateScenarioContract> | undefined;
let assertionRequirements: ReturnType<typeof prototypeRepairAssertionRequirements> | undefined;
if (!inputPath) {
  issues = ["Missing repair context path"];
} else {
  try {
    const context = JSON.parse(readFileSync(inputPath, "utf8")) as PrototypeRepairStaticContext;
    stateScenarioProtocol = context.brief ? prototypeStateScenarioContract(context.brief) : undefined;
    assertionRequirements = prototypeRepairAssertionRequirements(context.frozenInteractions);
    const inspected = inspectPrototypeRepairCandidate(dirname(inputPath), context);
    issues = inspected.issues;
    runtimeSelectors = inspected.runtimeSelectors;
  } catch (error) {
    code = typeof error === "object" && error && "code" in error ? String(error.code) : undefined;
    issues = [error instanceof Error ? error.message : String(error)];
  }
}
const result = { scope: "static-only", passed: issues.length === 0, browserAcceptance: false, runtimeSelectors, code, issues, ...(stateScenarioProtocol ? { stateScenarioProtocol } : {}), ...(assertionRequirements?.length ? { assertionRequirements } : {}) };
if (inputPath) writeFileSync(join(dirname(inputPath), "QUALITY-REPAIR-CHECK-RESULT.json"), JSON.stringify(result, null, 2) + "\n", "utf8");
process.stdout.write(JSON.stringify(result) + "\n");
process.exitCode = result.passed ? 0 : 1;
