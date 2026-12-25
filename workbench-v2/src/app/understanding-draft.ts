import { deliveryCapabilities, projectDeliveryProfile, projectOutcomes, type DeliveryProfile } from "../../../src/domain/project/delivery-profile";
import type { Project } from "../../../src/domain/project/types";

const key = (id: string) => `specpilot:understanding-draft:${id}`;
const baseline = (project: Project) => JSON.stringify([project.analysis.source.createdAt, projectDeliveryProfile(project)]);

export function loadUnderstandingDraft(project: Project, locked: boolean): DeliveryProfile {
  if (!locked) try {
    const draft = JSON.parse(sessionStorage.getItem(key(project.id)) || "null");
    const p = draft?.profile;
    // Drafts may contain an empty capability list and unfinished lines. The normal
    // validation still applies when the user confirms.
    if (draft?.baseline === baseline(project) && p && Array.isArray(p.capabilities)
      && p.capabilities.every((item: typeof deliveryCapabilities[number]) => deliveryCapabilities.includes(item))
      && Array.isArray(p.outOfScope) && p.outOfScope.every((item: unknown) => typeof item === "string")
      && (p.outcome === undefined || projectOutcomes.includes(p.outcome))
      && (p.clarification === undefined || (typeof p.clarification?.question === "string" && p.clarification.question.length <= 500
        && typeof p.clarification?.answer === "string" && p.clarification.answer.length <= 2000))
      && (p.planningDepth === undefined || ["proposal", "detailed"].includes(p.planningDepth))) return p;
  } catch { /* Browser storage is optional. */ }
  return structuredClone(projectDeliveryProfile(project));
}

export function saveUnderstandingDraft(project: Project, profile: DeliveryProfile) {
  try {
    if (JSON.stringify(profile) === JSON.stringify(projectDeliveryProfile(project))) sessionStorage.removeItem(key(project.id));
    else sessionStorage.setItem(key(project.id), JSON.stringify({ baseline: baseline(project), profile }));
  } catch { /* The form remains editable if storage is unavailable. */ }
}
