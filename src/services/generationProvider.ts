import type { AppSettings, Deliverable, Project, PrototypeGenerationContext } from "../domain/project/types";
import type { PlanningUpdate } from "../domain/project/planning-progress";
import { generateWithProvider, revisePrototypeDeliverableWithProvider } from "./providerRuntime";
export { reviseDocumentWithProvider as reviseProjectDocumentOnly } from "./provider-document-revision";

export type GenerateProjectDeliverablesOptions = {
  handoffTarget?: "prototype" | "task";
  taskOnly?: boolean;
  deadlineAt?: number;
  revisionTarget?: { deliverableId: Deliverable["id"]; title?: string; version?: number };
  onProgress?: (progress: { phase: "planning" | "prototype" | "review"; workspace?: string }) => void;
  onPlanningProgress?: (update: PlanningUpdate) => void;
};

export function generateProjectDeliverables(project: Project, settings: AppSettings, revision?: string, generationContext?: PrototypeGenerationContext, previousDeliverables?: Deliverable[], signal?: AbortSignal, options?: GenerateProjectDeliverablesOptions): Promise<Deliverable[]> {
  return generateWithProvider(project, settings, revision, generationContext, previousDeliverables, signal, options);
}

export function revisePrototypeDeliverableOnly(project: Project, settings: AppSettings, deliverables: Deliverable[], request: string, baseVersion?: number, signal?: AbortSignal): Promise<Deliverable> {
  return revisePrototypeDeliverableWithProvider(project, settings, deliverables, request, baseVersion, undefined, signal);
}
