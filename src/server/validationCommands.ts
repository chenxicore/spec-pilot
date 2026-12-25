import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AcceptanceEvidenceKind, AppSettings, TaskVerificationRequirement, ValidationResult } from "../domain/project/types";
import type { VerificationImpactReport } from "../domain/project/verificationImpact";
import { parseVerificationInstruction, validationCommandEvidenceKinds } from "../domain/project/acceptanceCriteria";

type ValidationKind = Extract<ValidationResult["kind"], "test" | "lint" | "typecheck" | "build">;
type ValidationCommand = { kind: ValidationKind; command: string };
type ValidationSettings = Pick<AppSettings, "testCommand" | "lintCommand" | "typecheckCommand" | "buildCommand">;
type PackageManifest = { scripts?: Record<string, string> };

const kinds: ValidationKind[] = ["test", "lint", "typecheck", "build"];
const inheritedPlatformCommands = new Set(["pnpm test -- --run", "pnpm test", "pnpm run build"]);

export function validationCommands(settings: ValidationSettings, workspace?: string): ValidationCommand[] {
  const explicit = new Map<ValidationKind, string>([
    ["test", settings.testCommand],
    ["lint", settings.lintCommand],
    ["typecheck", settings.typecheckCommand],
    ["build", settings.buildCommand]
  ]);
  const manifest = workspace ? readPackageManifest(join(workspace, "package.json")) : undefined;
  const inferred = workspace ? inferNonNodeCommands(workspace) : new Map<ValidationKind, string>();
  const packageDefaults = new Map((manifest && workspace ? packageCommands(workspace, manifest) : []).map(({ kind, command }) => [kind, command]));
  return kinds.map((kind) => ({
    kind,
    command: selectedCommand(explicit.get(kind), packageDefaults.get(kind), inferred.get(kind))
  }));
}

/** Resolve task-local verification commands without overriding an explicit
 * project runtime configuration. A task package may carry a concrete command
 * while the project's configured defaults remain authoritative when present. */
export function validationCommandsForTask(settings: ValidationSettings, workspace: string | undefined, requirements?: TaskVerificationRequirement[]): ValidationCommand[] {
  const commands = validationCommands(settings, workspace);
  if (!requirements?.length) return commands;
  const taskCommands = requirements
    .filter((requirement) => requirement.status === "specified" && (requirement.command?.trim() || requirement.instruction?.trim()))
    // Older task packages persisted only the human-readable instruction. Re-
    // parse that field here so a parser improvement also repairs validation for
    // already approved tasks instead of leaving a stale evidence gap.
    .flatMap((requirement) => parseVerificationInstruction(requirement.command?.trim() || requirement.instruction || "").commands
      .filter((command) => !unboundNodeSyntaxCheck(command))
      .map((command) => ({ command, kind: verificationCommandKind(command, requirement.evidenceKinds) })));
  return commands.map((command) => {
    if (command.command.trim()) return command;
    const selected = [...new Set(taskCommands.filter((item) => item.kind === command.kind).map((item) => item.command))];
    return selected.length ? { ...command, command: selected.join(" && ") } : command;
  });
}

export type IncrementalValidationPlan = {
  runCommands: ValidationCommand[];
  reusedValidations: ValidationResult[];
};

export type IncrementalValidationPlanOptions = {
  verificationRequirements?: TaskVerificationRequirement[];
  workspace?: string;
};

function resolvePackageScriptCommand(command: string, workspace?: string) {
  if (!workspace || !command) return "";
  const match = command.match(/^(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?([a-z0-9:_-]+)$/i);
  if (!match?.[1]) return "";
  return readPackageManifest(join(workspace, "package.json"))?.scripts?.[match[1]]?.trim() || "";
}

export function commandCoveredEvidenceKinds(
  entry: ValidationCommand,
  existingValidation?: ValidationResult,
  options?: IncrementalValidationPlanOptions
): AcceptanceEvidenceKind[] {
  const command = entry.command.trim();
  const resolvedCommand = [command, resolvePackageScriptCommand(command, options?.workspace)].filter(Boolean).join("\n");
  const covered = new Set<AcceptanceEvidenceKind>(
    validationCommandEvidenceKinds(entry.kind, resolvedCommand, existingValidation?.output)
  );
  for (const item of existingValidation?.acceptanceEvidence || []) {
    for (const kind of item.evidenceKinds || []) covered.add(kind);
  }
  for (const req of options?.verificationRequirements || []) {
    if (req.status !== "specified") continue;
    const reqText = req.command?.trim() || req.instruction || "";
    const parsedCommands = parseVerificationInstruction(reqText).commands.filter((item) => !unboundNodeSyntaxCheck(item));
    const matchesCommand =
      (command && req.command?.trim() === command) ||
      (command && parsedCommands.includes(command)) ||
      (parsedCommands.length > 0 && parsedCommands.every((item) => verificationCommandKind(item, req.evidenceKinds) === entry.kind));
    if (matchesCommand) {
      for (const kind of req.evidenceKinds || []) covered.add(kind);
    }
  }
  return [...covered];
}

/**
 * Selects only the validation commands needed by the change-impact report when
 * valid non-stale passing evidence already exists for untouched check and
 * evidence kinds.
 */
export function planIncrementalValidations(
  commands: ValidationCommand[],
  impact: Pick<VerificationImpactReport, "fullRevalidation" | "changedFiles" | "requiredChecks">,
  existingValidations: ValidationResult[] = [],
  options?: IncrementalValidationPlanOptions
): IncrementalValidationPlan {
  if (impact.fullRevalidation || impact.changedFiles.length === 0) {
    return { runCommands: commands, reusedValidations: [] };
  }
  const required = new Set<string>(impact.requiredChecks);
  const runCommands: ValidationCommand[] = [];
  const reusedValidations: ValidationResult[] = [];
  for (const entry of commands) {
    const command = entry.command.trim();
    const reusable = command
      ? existingValidations.find(
          (item) =>
            !item.stale &&
            item.kind === entry.kind &&
            item.status === "passed" &&
            item.command.trim() === command
        )
      : undefined;
    const coveredKinds = commandCoveredEvidenceKinds(entry, reusable, options);
    if (reusable && !coveredKinds.some((kind) => required.has(kind))) {
      reusedValidations.push(reusable);
    } else {
      runCommands.push(entry);
    }
  }
  return { runCommands, reusedValidations };
}

function verificationCommandKind(command: string, evidenceKinds: TaskVerificationRequirement["evidenceKinds"]): ValidationKind | undefined {
  if (/^node\s+--test\b|^(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?(?:test|check|spec)\b|^(?:npx\s+)?(?:pytest|jest|vitest)\b|^(?:cargo|go)\s+test\b/i.test(command)) return "test";
  if (/^node\s+(?:--check|-c)\b|^(?:npx\s+)?(?:tsc|mypy)\b|^(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?typecheck\b/i.test(command)) return "typecheck";
  if (/^(?:npx\s+)?(?:eslint|biome|clippy)\b|^(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?lint\b|^cargo\s+clippy\b/i.test(command)) return "lint";
  if (/^(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?build\b|^(?:cargo|go)\s+build\b/i.test(command)) return "build";
  return kinds.find((kind) => evidenceKinds.includes(kind));
}

function selectedCommand(configured: string | undefined, packageDefault: string | undefined, inferred: string | undefined) {
  const command = configured?.trim() || "";
  if (command && !inheritedPlatformCommands.has(command) && !unboundNodeSyntaxCheck(command)) return command;
  return packageDefault || inferred || "";
}

function unboundNodeSyntaxCheck(command: string) {
  return /^node\s+(?:--check|-c)(?:\s+(?:--|-))?\s*$/i.test(command.trim());
}

function readPackageManifest(path: string): PackageManifest | undefined {
  if (!existsSync(path)) return undefined;
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as PackageManifest;
    return value && typeof value === "object" && value.scripts && typeof value.scripts === "object" ? value : { scripts: {} };
  } catch { return { scripts: {} }; }
}

function packageCommands(workspace: string, manifest: PackageManifest) {
  const manager = existsSync(join(workspace, "pnpm-lock.yaml")) ? "pnpm"
    : existsSync(join(workspace, "yarn.lock")) ? "yarn"
      : existsSync(join(workspace, "bun.lock")) || existsSync(join(workspace, "bun.lockb")) ? "bun"
        : "npm";
  return kinds.map((kind) => {
    let scriptName: string = kind;
    // A dependency-free Library often calls its syntax script `check`.
    // Resolve it only when its commands actually inspect syntax; a bare
    // `node --check` reads empty stdin and proves nothing about project files.
    if (kind === "typecheck" && !manifest.scripts?.typecheck?.trim()) {
      const parsed = parseVerificationInstruction(manifest.scripts?.check || "");
      if (parsed.commands.length && !parsed.checks.length && parsed.commands.every(command => !unboundNodeSyntaxCheck(command) && verificationCommandKind(command, []) === "typecheck")) scriptName = "check";
    }
    const script = manifest.scripts?.[scriptName]?.trim();
    if (script) {
      if (unboundNodeSyntaxCheck(script)) return { kind, command: "" };
      return { kind, command: manager === "yarn" ? `yarn ${scriptName}` : `${manager} run ${scriptName}` };
    }
    return { kind, command: "" };
  });
}

function inferNonNodeCommands(workspace: string): Map<ValidationKind, string> {
  if (existsSync(join(workspace, "Cargo.toml"))) return new Map([["test", "cargo test"], ["build", "cargo build"]]);
  if (existsSync(join(workspace, "go.mod"))) return new Map([["test", "go test ./..."], ["build", "go build ./..."]]);

  if (existsSync(join(workspace, "pyproject.toml"))) {
    let config = "";
    try { config = readFileSync(join(workspace, "pyproject.toml"), "utf8"); } catch { /* missing/unreadable config yields no inferred command */ }
    const commands = new Map<ValidationKind, string>();
    if (existsSync(join(workspace, "tests")) || /\[tool\.pytest(?:\.ini_options)?\]/.test(config)) commands.set("test", "python -m pytest");
    if (/\[build-system\]/.test(config)) commands.set("build", "python -m build");
    return commands;
  }
  return new Map();
}
