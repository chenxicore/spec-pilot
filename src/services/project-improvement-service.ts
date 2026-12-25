import { randomUUID } from "node:crypto";
import { prototypeApprovalReadiness } from "../domain/project/prototypeReviewPolicy";
import type { ImprovementRun, ImprovementRunTrigger } from "../domain/project/types";
import { type Deliverable } from "../domain/project/types";
import { type PersistedState } from "../server/stateStore";
import { uniquePaths } from './project-prototype-policy';
import type { ProjectOperations } from './project-service-ports';
import { isPublicWebsitePrototype, prototypeQualityReport } from "./prototypeQuality";

export type ProjectImprovementServiceState = Pick<PersistedState, "improvementRuns" | "deliverableHistory">;
export type ProjectImprovementServicePorts = Pick<ProjectOperations, "get">;

export class ProjectImprovementService {
  constructor(private readonly state: ProjectImprovementServiceState, private readonly ports: ProjectImprovementServicePorts) {}

  improvementRuns(projectId: string) {
    return structuredClone(this.state.improvementRuns[projectId] || []);
  }

  improvementRun(projectId: string, runId: string) {
    const run = this.state.improvementRuns[projectId]?.find(item => item.id === runId);
    return run ? structuredClone(run) : undefined;
  }

  createImprovementRun(input: {
    projectId: string;
    baseVersion: number;
    candidateVersion?: number;
    trigger: ImprovementRunTrigger;
    findingIds: string[];
    allowedFiles: string[];
    acceptanceChecks: string[];
    jobId?: string;
    timeoutMs?: number;
  }) {
    const now = new Date().toISOString();
    const run: ImprovementRun = {
      id: randomUUID(),
      projectId: input.projectId,
      baseVersion: input.baseVersion,
      ...(input.candidateVersion !== undefined ? { candidateVersion: input.candidateVersion } : {}),
      trigger: input.trigger,
      findingIds: [...input.findingIds],
      allowedFiles: uniquePaths(input.allowedFiles),
      acceptanceChecks: [...input.acceptanceChecks],
      maxAttempts: 1,
      timeoutMs: input.timeoutMs ?? 10 * 60 * 1000,
      status: "running",
      evidence: { before: [`prototype:v${input.baseVersion}`] },
      startedAt: now,
      updatedAt: now,
      ...(input.jobId ? { jobId: input.jobId } : {})
    };
    this.state.improvementRuns[input.projectId] = [run, ...(this.state.improvementRuns[input.projectId] || [])].slice(0, 40);
    return run;
  }

  updateImprovementRun(projectId: string, runId: string | undefined, patch: Partial<ImprovementRun>) {
    if (!runId) return;
    const run = this.state.improvementRuns[projectId]?.find(item => item.id === runId);
    if (!run) return;
    Object.assign(run, patch, { updatedAt: new Date().toISOString() });
  }

  /** Saving an unapproved candidate is not promotion. Only current evidence
   * makes it validated; the existing explicit approval action promotes it. */
  refreshPrototypeImprovement(projectId: string, candidate: Deliverable) {
    const run = this.state.improvementRuns[projectId]?.find(item => item.candidateVersion === (candidate.version || 1));
    if (!run || run.status === "promoted" || run.status === "failed" || run.status === "interrupted") return run;
    const artifact = candidate.artifact;
    const project = this.ports.get(projectId);
    const quality = artifact && project ? prototypeQualityReport(artifact, artifact.generationContext, project.analysis.projectKind) : undefined;
    const review = artifact?.visualReview;
    const browser = candidate.prototypeValidation;
    const website = project ? isPublicWebsitePrototype(artifact?.brief?.productType, project.analysis.projectKind) : false;
    const baseline = this.state.deliverableHistory[projectId]?.prototype?.find(item => item.version === run.baseVersion);
    const regressions: string[] = [];
    if (review && !artifact?.visualReviewPending) {
      const rank = { passed: 0, attention: 1, failed: 2 };
      for (const key of ["hierarchy", "productFit", "completeness", "responsive"] as const) {
        const before = baseline?.artifact?.visualReview?.checks[key];
        if (before && rank[review.checks[key].status] > rank[before.status]) regressions.push(`visual:${key}`);
      }
    }
    const hasViewports = (["desktop", "mobile"] as const).every(viewport =>
      review?.screenshots.some(shot => shot.viewport === viewport)
      && browser?.checks?.viewports.some(check => check.viewport === viewport && !check.overflow && check.brokenImages === 0 && (!website || check.aboveFold?.passed === true)));
    const findingResolved = run.findingIds.every(id => review?.findingAssessments?.some(assessment => assessment.findingId === id && assessment.status === "resolved")
      && !review?.findings?.some(finding => finding.id === id));
    const ready = (quality?.passed ?? true) && prototypeApprovalReadiness(candidate).status === "ready" && hasViewports && findingResolved
      && !review?.stateEvidence?.missing.length && regressions.length === 0;
    const after = [`prototype:v${candidate.version || 1}`, ...(artifact?.repair?.changedFiles || [])];
    if (quality) after.push(`quality:v${candidate.version || 1}:floor=${quality.summary.floorFails}:reflex=${quality.summary.reflexFindings}`);
    if (browser && browser.version === (candidate.version || 1)) after.push(`browser:v${browser.version}:${browser.passed ? "passed" : "failed"}:${browser.checkedAt}`);
    if (review && !artifact?.visualReviewPending) after.push(`visual:v${candidate.version || 1}:${review.overall}:${review.checkedAt}`);
    this.updateImprovementRun(projectId, run.id, {
      status: ready ? "validated" : "awaiting-validation",
      evidence: { before: run.evidence.before, after, regressions, ...(quality ? { quality } : {}), ...(artifact?.repair?.wiring ? { wiring: artifact.repair.wiring } : {}) }
    });
    return run;
  }
}
