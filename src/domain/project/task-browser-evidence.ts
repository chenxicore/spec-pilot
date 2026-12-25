import { acceptanceCriterionFingerprint, acceptanceCriterionId } from "./acceptanceCriteria";
import type { AgentTask, ValidationResult } from "./types";

type TaskContext = Pick<AgentTask, "id" | "sourcePrototypeVersion" | "sourceDeliverableId" | "sourceDeliverableVersion" | "acceptanceCriteria">;

export function validationAcceptanceContext(projectId: string, task: TaskContext): NonNullable<ValidationResult["acceptanceContext"]> {
  return {
    projectId,
    taskId: task.id,
    sourcePrototypeVersion: task.sourcePrototypeVersion,
    sourceDeliverableId: task.sourceDeliverableId,
    sourceDeliverableVersion: task.sourceDeliverableVersion,
    criterionFingerprints: Object.fromEntries((task.acceptanceCriteria || []).map((criterion, index) => [acceptanceCriterionId(index), acceptanceCriterionFingerprint(criterion)]))
  };
}

/** Dedicated implementation tests are a separate route from prototype replay.
 * Legacy command-name/console keywords alone never establish this route. */
export function taskBrowserEvidenceCriterionIds(projectId: string, task: TaskContext & Pick<AgentTask, "validations" | "stale">): string[] {
  if (task.stale) return [];
  const expected = validationAcceptanceContext(projectId, task);
  return [...new Set((task.validations || []).flatMap(validation => {
    const context = validation.acceptanceContext;
    if (validation.kind !== "test" || validation.status !== "passed" || validation.stale
      || validation.evidenceScope !== "implementation" || !validation.command.trim()
      || /^specpilot browser-check\b/i.test(validation.command.trim()) || !context
      || context.projectId !== expected.projectId || context.taskId !== expected.taskId
      || context.sourcePrototypeVersion !== expected.sourcePrototypeVersion
      || context.sourceDeliverableId !== expected.sourceDeliverableId
      || context.sourceDeliverableVersion !== expected.sourceDeliverableVersion) return [];
    return (validation.acceptanceEvidence || []).flatMap(evidence => {
      const id = evidence.criterionId;
      return evidence.evidenceKinds.includes("browser") && validation.acceptanceCriterionIds?.includes(id)
        && Object.hasOwn(expected.criterionFingerprints, id)
        && context.criterionFingerprints?.[id] === expected.criterionFingerprints[id] ? [id] : [];
    });
  }))].sort();
}
