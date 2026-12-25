// @vitest-environment node

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { commandCoveredEvidenceKinds, planIncrementalValidations, validationCommands, validationCommandsForTask } from "./validationCommands";
import { parseTaskVerificationRequirements } from "../domain/project/acceptanceCriteria";
import { analyzeVerificationImpact } from "../domain/project/verificationImpact";
import type { ProjectTraceability } from "../domain/project/types";

const directories: string[] = [];
afterEach(() => directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true })));

function workspace() {
  const path = mkdtempSync(join(tmpdir(), "specpilot-validation-"));
  directories.push(path);
  return path;
}

const emptySettings = { testCommand: "", lintCommand: "", typecheckCommand: "", buildCommand: "" };

describe("project-local validation command selection", () => {
  it("runs a Library check script against real files instead of accepting a bare stdin check", () => {
    const root = workspace();
    writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { check: "node --check source.js" } }));
    writeFileSync(join(root, "source.js"), "const value = ;");
    const requirements = [{ taskIndex: 0, instruction: "node --check", command: "node --check", evidenceKinds: ["typecheck"] as const, status: "specified" as const }];
    const commands = validationCommandsForTask(emptySettings, root, requirements.map(item => ({ ...item, evidenceKinds: [...item.evidenceKinds] })));
    const syntax = commands.find(item => item.kind === "typecheck")!;
    expect(syntax.command).toBe("npm run check");
    expect(() => execFileSync("sh", ["-c", syntax.command], { cwd: root, stdio: "pipe" })).toThrow();
    writeFileSync(join(root, "source.js"), "const value = 1;");
    expect(() => execFileSync("sh", ["-c", syntax.command], { cwd: root, stdio: "pipe" })).not.toThrow();
  });

  it.each(["node --check", "node -c", "node --check -", "node --check --"])("leaves an unbound syntax check as a gap: %s", command => {
    const root = workspace();
    writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { check: command, typecheck: command } }));
    const requirements = [{ taskIndex: 0, instruction: command, command, evidenceKinds: ["typecheck" as const], status: "specified" as const }];
    expect(validationCommandsForTask({ ...emptySettings, typecheckCommand: command }, root, requirements).find(item => item.kind === "typecheck")?.command).toBe("");
  });

  it("does not classify a generic or mixed check script as syntax evidence", () => {
    const root = workspace();
    for (const check of ["node --test", "node --check src.js && node --test", "eslint ."]) {
      writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { check } }));
      expect(validationCommands(emptySettings, root).find(item => item.kind === "typecheck")?.command).toBe("");
    }
  });

  it("runs every Chinese-listed syntax check with real Node and preserves failure of the later command", () => {
    const root = workspace();
    writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(join(root, "good.js"), "export const value = 7;");
    writeFileSync(join(root, "bad.js"), "export const value = ;");
    const line = "T01 Library｜验证：node --check good.js、node --check bad.js";
    const requirements = parseTaskVerificationRequirements([line], [{ criterion: line, evidenceKinds: ["test"] }], ["library"]);
    const commands = validationCommandsForTask(emptySettings, root, requirements);
    const syntax = commands.find((item) => item.kind === "typecheck")!;
    expect(syntax.command).toBe("node --check good.js && node --check bad.js");
    expect(() => execFileSync("sh", ["-c", syntax.command], { cwd: root, stdio: "pipe" })).toThrow();
    writeFileSync(join(root, "bad.js"), "export const value = 8;");
    expect(() => execFileSync("sh", ["-c", syntax.command], { cwd: root, stdio: "pipe" })).not.toThrow();
  });

  it("uses command semantics before the mixed task evidence matrix and supports stored Chinese command strings", () => {
    const commands = validationCommandsForTask(emptySettings, workspace(), [{ taskIndex: 0, instruction: "node --test及node --check index.js", command: "node --test及node --check index.js", evidenceKinds: ["test", "build"], status: "specified" }]);
    expect(commands).toEqual([
      { kind: "test", command: "node --test" }, { kind: "lint", command: "" }, { kind: "typecheck", command: "node --check index.js" }, { kind: "build", command: "" }
    ]);
  });

  it("does not inherit platform pnpm commands when the target workspace has no manifest", () => {
    const root = workspace();
    expect(validationCommands({ ...emptySettings, testCommand: "pnpm test -- --run", buildCommand: "pnpm run build" }, root))
      .toEqual([{ kind: "test", command: "" }, { kind: "lint", command: "" }, { kind: "typecheck", command: "" }, { kind: "build", command: "" }]);
  });

  it("uses the target package scripts and its local package manager", () => {
    const root = workspace();
    writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "vitest run", build: "tsc -p tsconfig.json" } }));
    writeFileSync(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    expect(validationCommands(emptySettings, root)).toEqual([
      { kind: "test", command: "pnpm run test" },
      { kind: "lint", command: "" },
      { kind: "typecheck", command: "" },
      { kind: "build", command: "pnpm run build" }
    ]);
  });

  it("does not execute a configured package-manager script absent from the target package", () => {
    const root = workspace();
    writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { build: "tsc" } }));
    expect(validationCommands({ ...emptySettings, testCommand: "pnpm test", buildCommand: "pnpm run build" }, root))
      .toEqual([{ kind: "test", command: "" }, { kind: "lint", command: "" }, { kind: "typecheck", command: "" }, { kind: "build", command: "npm run build" }]);
  });

  it("discovers Rust and Go test/build entry points from the target workspace", () => {
    const rust = workspace();
    const go = workspace();
    writeFileSync(join(rust, "Cargo.toml"), "[package]\nname='sample'\n");
    writeFileSync(join(go, "go.mod"), "module example.test/sample\n");
    expect(validationCommands(emptySettings, rust).filter((item) => item.command)).toEqual([{ kind: "test", command: "cargo test" }, { kind: "build", command: "cargo build" }]);
    expect(validationCommands(emptySettings, go).filter((item) => item.command)).toEqual([{ kind: "test", command: "go test ./..." }, { kind: "build", command: "go build ./..." }]);
  });

  it("keeps explicitly configured project commands ahead of inferred defaults", () => {
    const root = workspace();
    writeFileSync(join(root, "Cargo.toml"), "[package]\nname='sample'\n");
    expect(validationCommands({ ...emptySettings, testCommand: "cargo test --workspace --all-features" }, root))
      .toEqual([{ kind: "test", command: "cargo test --workspace --all-features" }, { kind: "lint", command: "" }, { kind: "typecheck", command: "" }, { kind: "build", command: "cargo build" }]);
  });

  it("uses inferred commands for non-Node manifests alongside package.json", () => {
    const root = workspace();
    writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "vitest run" } }));
    writeFileSync(join(root, "go.mod"), "module example.test/sample\n");
    expect(validationCommands(emptySettings, root)).toEqual([
      { kind: "test", command: "npm run test" },
      { kind: "lint", command: "" },
      { kind: "typecheck", command: "" },
      { kind: "build", command: "go build ./..." }
    ]);
  });

  it("uses a concrete task-package command only when the project has no command for that kind", () => {
    const root = workspace();
    expect(validationCommandsForTask(emptySettings, root, [{ taskIndex: 0, instruction: "pnpm test --filter search", command: "pnpm test --filter search", evidenceKinds: ["test"], status: "specified" }])).toEqual([
      { kind: "test", command: "pnpm test --filter search" }, { kind: "lint", command: "" }, { kind: "typecheck", command: "" }, { kind: "build", command: "" }
    ]);
    expect(validationCommandsForTask({ ...emptySettings, testCommand: "npm test" }, root, [{ taskIndex: 0, instruction: "pnpm test", command: "pnpm test", evidenceKinds: ["test"], status: "specified" }])[0]).toEqual({ kind: "test", command: "npm test" });
  });

  it("re-parses legacy task instructions that predate embedded-command extraction", () => {
    const root = workspace();
    const requirements = [{ taskIndex: 0, instruction: "执行 node --test 与 node --check index.js", evidenceKinds: ["test", "typecheck"] as Array<"test" | "typecheck">, status: "specified" as const }];
    expect(validationCommandsForTask(emptySettings, root, requirements)).toEqual([
      { kind: "test", command: "node --test" }, { kind: "lint", command: "" }, { kind: "typecheck", command: "node --check index.js" }, { kind: "build", command: "" }
    ]);
  });

  it("integrates analyzeVerificationImpact and planIncrementalValidations to reuse untouched checks on CSS-only edits", () => {
    const commands = [
      { kind: "test" as const, command: "pnpm test" },
      { kind: "lint" as const, command: "pnpm run lint" },
      { kind: "typecheck" as const, command: "pnpm exec tsc --noEmit" },
      { kind: "build" as const, command: "pnpm run build" }
    ];
    const existingValidations = commands.map((item) => ({ ...item, status: "passed" as const, output: [] }));
    const traceability: ProjectTraceability = {
      version: 1,
      updatedAt: "2026-11-13T00:00:00.000Z",
      requirements: [
        {
          id: "req-style",
          label: "样式主题",
          source: "project-scope",
          tasks: [
            {
              id: "task-style",
              title: "T01 样式文件",
              status: "done",
              files: ["src/styles.css", "src/App.tsx"],
              validations: existingValidations.map((item) => ({ kind: item.kind, status: item.status, command: item.command })),
              acceptanceCriteria: [
                {
                  id: "AC-01",
                  label: "主题样式正确",
                  category: "requirement",
                  status: "passed",
                  requiredEvidenceKinds: ["test", "browser"],
                  evidenceKinds: ["test", "browser"],
                  validationKinds: ["test"]
                }
              ]
            }
          ]
        },
        {
          id: "req-other",
          label: "独立模块",
          source: "project-scope",
          tasks: [
            {
              id: "task-other",
              title: "T02 核心逻辑",
              status: "done",
              files: ["src/core.ts"],
              validations: [{ kind: "test", status: "passed", command: "pnpm test" }],
              acceptanceCriteria: []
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
        validationCount: 5,
        staleObjectCount: 0
      }
    };

    const impact = analyzeVerificationImpact({
      changedFiles: ["src/styles.css"],
      traceability,
      capabilities: ["ui"]
    });
    expect(impact.fullRevalidation).toBe(false);
    expect(impact.requiredChecks).toEqual(["browser", "build", "page"]);

    const plan = planIncrementalValidations(commands, impact, existingValidations);
    expect(plan.runCommands.map((item) => item.kind)).toEqual(["build"]);
    expect(plan.reusedValidations.map((item) => item.kind)).toEqual(["test", "lint", "typecheck"]);

    const fullPlan = planIncrementalValidations(
      commands,
      analyzeVerificationImpact({ changedFiles: ["package.json"], traceability, capabilities: ["ui"] }),
      existingValidations
    );
    expect(fullPlan.runCommands).toEqual(commands);
    expect(fullPlan.reusedValidations).toEqual([]);
  });

  it("never reuses test commands whose covered evidence intersects impacted browser/page checks", () => {
    const root = workspace();
    writeFileSync(join(root, "package.json"), JSON.stringify({
      scripts: { test: "node --test tests/browser.test.mjs", lint: "eslint .", typecheck: "tsc --noEmit", build: "vite build" }
    }));
    const cssImpact = {
      fullRevalidation: false,
      changedFiles: ["src/styles.css"],
      requiredChecks: ["browser", "build", "page"] as Array<"browser" | "build" | "page">
    };

    const directBrowserCommands = [
      { kind: "test" as const, command: "node --test tests/browser.test.mjs" },
      { kind: "lint" as const, command: "pnpm lint" },
      { kind: "typecheck" as const, command: "pnpm typecheck" },
      { kind: "build" as const, command: "pnpm build" }
    ];
    const directPlan = planIncrementalValidations(
      directBrowserCommands,
      cssImpact,
      directBrowserCommands.map((item) => ({ ...item, status: "passed" as const, output: [] }))
    );
    expect(directPlan.runCommands.map((item) => item.kind)).toEqual(["test", "build"]);
    expect(directPlan.reusedValidations.map((item) => item.kind)).toEqual(["lint", "typecheck"]);

    const npmScriptCommands = [
      { kind: "test" as const, command: "npm run test" },
      { kind: "lint" as const, command: "npm run lint" },
      { kind: "typecheck" as const, command: "npm run typecheck" },
      { kind: "build" as const, command: "npm run build" }
    ];
    const npmScriptExisting = npmScriptCommands.map((item) => ({ ...item, status: "passed" as const, output: [] }));
    expect(commandCoveredEvidenceKinds(npmScriptCommands[0], npmScriptExisting[0], { workspace: root })).toEqual(
      expect.arrayContaining(["test", "browser"])
    );
    const scriptPlan = planIncrementalValidations(npmScriptCommands, cssImpact, npmScriptExisting, { workspace: root });
    expect(scriptPlan.runCommands.map((item) => item.kind)).toEqual(["test", "build"]);
    expect(scriptPlan.reusedValidations.map((item) => item.kind)).toEqual(["lint", "typecheck"]);

    const evidenceRecordedPlan = planIncrementalValidations(
      [{ kind: "test", command: "pnpm verify:ui" }, { kind: "typecheck", command: "pnpm typecheck" }],
      cssImpact,
      [
        {
          kind: "test",
          command: "pnpm verify:ui",
          status: "passed",
          output: [],
          acceptanceEvidence: [{ criterionId: "AC-01", evidenceKinds: ["browser"] }]
        },
        { kind: "typecheck", command: "pnpm typecheck", status: "passed", output: [] }
      ]
    );
    expect(evidenceRecordedPlan.runCommands.map((item) => item.kind)).toEqual(["test"]);
    expect(evidenceRecordedPlan.reusedValidations.map((item) => item.kind)).toEqual(["typecheck"]);
  });
});
