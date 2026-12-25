import { isDeepStrictEqual } from "node:util";
import { buildPrototypeRepairScope } from "../domain/project/prototypeRepairScope";
import type { ImprovementRunTrigger, PrototypeArtifact, PrototypeFunctionalRepair, PrototypeWiringComparison } from "../domain/project/types";
import { type Deliverable, type Project } from "../domain/project/types";
import { ProjectServiceError } from "./projectServiceHelpers";
import { comparePrototypeWiring, prototypeWiringSnapshot } from "./prototypeQuality";

export type RepairArtifact = Pick<PrototypeArtifact, "files" | "interactions" | "brief" | "entryPath" | "contractVersion">;

export const PROTOTYPE_INTERACTION_CONTRACT_PATH = "specpilot-interactions.json";

export function changedPrototypeFiles(before: RepairArtifact, after: RepairArtifact) {
  const oldFiles = new Map(before.files.map(file => [file.path, file]));
  const newFiles = new Map(after.files.map(file => [file.path, file]));
  return [...new Set([...oldFiles.keys(), ...newFiles.keys()])].filter(path => !isDeepStrictEqual(oldFiles.get(path), newFiles.get(path))).sort();
}

export function assertFunctionalRepairScope(before: RepairArtifact, after: RepairArtifact, scope?: PrototypeFunctionalRepair) {
  if (!scope) return;
  const changed = changedPrototypeFiles(before, after);
  const changedOutsideScope = changed.filter(path => !scope.filePaths.includes(path));
  const oldInteractions = new Map((before.interactions || []).map(item => [item.id, item]));
  const newInteractions = new Map((after.interactions || []).map(item => [item.id, item]));
  const changedInteractions = [...new Set([...oldInteractions.keys(), ...newInteractions.keys()])].filter(id => !isDeepStrictEqual(oldInteractions.get(id), newInteractions.get(id)));
  if (changedOutsideScope.length || changedInteractions.some(id => !scope.interactionIds.includes(id)) || before.entryPath !== after.entryPath || before.contractVersion !== after.contractVersion || !isDeepStrictEqual(before.brief, after.brief) || before.files.some(file => !after.files.some(next => next.path === file.path))) {
    throw new ProjectServiceError("PROTOTYPE_REPAIR_SCOPE_EXCEEDED", "候选修改超出指定文件、交互或冻结 Brief 范围，当前版本已保留");
  }
}

export function assertRequestedRepairInteractions(artifact: RepairArtifact, scope?: PrototypeFunctionalRepair) {
  if (!scope) return;
  const available = new Set((artifact.interactions || []).map((interaction) => interaction.id));
  const missing = scope.interactionIds.filter((id) => !available.has(id));
  if (missing.length) {
    throw new ProjectServiceError("PROTOTYPE_REPAIR_CONTRACT_INCOMPLETE", `修复结果未创建或保留指定验收场景：${missing.join("、")}；原版本已保留`);
  }
}

export function improvementAcceptanceChecks(trigger: ImprovementRunTrigger, functional: boolean) {
  if (trigger === "visual") return ["prototype-files", "interaction-contract-preserved", "desktop-screenshot", "mobile-screenshot", "visual-review"];
  if (functional) return ["prototype-files", "interaction-contract-preserved", "requested-interactions", "browser-validation", "visual-review-pending"];
  return ["prototype-files", "interaction-contract-preserved", "browser-validation"];
}

export function uniquePaths(values: string[]) {
  return [...new Set(values.map(value => value.trim()).filter(Boolean))].sort();
}

export function allowedFilesForRepair(current: Deliverable, functionalRepair: PrototypeFunctionalRepair | undefined, repairScope: ReturnType<typeof buildPrototypeRepairScope>) {
  if (functionalRepair && current.artifact?.brief?.version === 2 && current.artifact.brief.hostChecks) return uniquePaths(functionalRepair.filePaths);
  if (functionalRepair) return uniquePaths([...functionalRepair.filePaths, PROTOTYPE_INTERACTION_CONTRACT_PATH]);
  const scopedDependencies = repairScope.interactions.flatMap(interaction => interaction.fileDependencies || []);
  // Legacy/under-specified findings have no reliable file dependency. Keep
  // them repairable, but make the fallback explicit in the persisted run.
  // Visual findings are presentation defects: their repair must not rewrite
  // the interaction contract. Contract-only changes belong to a functional
  // repair with explicit interactionIds and browser acceptance evidence.
  return uniquePaths(scopedDependencies.length ? scopedDependencies : (current.artifact?.files || []).map(file => file.path))
    .filter(path => path !== PROTOTYPE_INTERACTION_CONTRACT_PATH);
}

export function assertAllowedPrototypeFiles(changedFiles: string[], allowedFiles: string[]) {
  const allowed = new Set(allowedFiles);
  const outside = changedFiles.filter(file => !allowed.has(file));
  if (outside.length) throw new ProjectServiceError("PROTOTYPE_REPAIR_SCOPE_EXCEEDED", `候选修改超出允许文件范围：${outside.join("、")}；当前版本已保留`);
}

export function existingProjectWiringComparison(project: Project, before: RepairArtifact, after: RepairArtifact): PrototypeWiringComparison | undefined {
  if (project.analysis.projectKind !== "existing-project" && project.type !== "existing") return undefined;
  return comparePrototypeWiring(prototypeWiringSnapshot(before), prototypeWiringSnapshot(after));
}
