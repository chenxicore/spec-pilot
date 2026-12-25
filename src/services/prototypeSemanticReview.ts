import { z } from "zod";
import { createHash } from "node:crypto";
import type { PrototypeArtifact, PrototypeRequirementAssessment, PrototypeVisualReview } from "../domain/project/types";

export const prototypeRequirementAssessmentsSchema = z.array(z.object({
  requirementId: z.string().trim().min(1).max(80),
  status: z.enum(["matched", "mismatched", "unverified"]),
  interactionIds: z.array(z.string().trim().min(1).max(80)).max(32),
  evidence: z.string().trim().min(1).max(1200),
  recommendation: z.string().trim().max(600).optional()
})).max(64);

type SemanticArtifact = Pick<PrototypeArtifact, "brief" | "interactions">;

/** Validates review coverage and references, not the truth of a model's semantic judgment. */
export function prototypeSemanticReviewIssues(artifact: SemanticArtifact, assessments?: PrototypeRequirementAssessment[]): string[] {
  if (artifact.brief?.version !== 2) return [];
  const requirements = artifact.brief.interactionRequirements;
  const ids = new Set(requirements.map(item => item.id));
  const seen = new Set<string>();
  const issues: string[] = [];
  for (const item of assessments || []) {
    if (!ids.has(item.requirementId)) issues.push(`未知需求 ${item.requirementId}`);
    if (seen.has(item.requirementId)) issues.push(`重复需求 ${item.requirementId}`);
    seen.add(item.requirementId);
    if (new Set(item.interactionIds).size !== item.interactionIds.length) issues.push(`重复交互 ${item.requirementId}`);
    for (const id of item.interactionIds) {
      const interaction = artifact.interactions?.find(scene => scene.id === id);
      if (!interaction) issues.push(`未知交互 ${id}`);
      else if (!interaction.requirementIds?.includes(item.requirementId) && !interaction.journey?.checkpoints?.some(step => step.requirementId === item.requirementId)) issues.push(`交互 ${id} 未关联需求 ${item.requirementId}`);
    }
    if (item.status === "matched" && !item.interactionIds.length) issues.push(`需求 ${item.requirementId} 缺少对应交互`);
    if (item.status === "mismatched" && !item.recommendation?.trim()) issues.push(`需求 ${item.requirementId} 缺少修复建议`);
  }
  for (const item of requirements) if (!seen.has(item.id)) issues.push(`遗漏需求 ${item.id}`);
  return issues;
}

/** Keep negative semantic dispositions blocking even if the reviewer labels its overall result passed. */
export function applyPrototypeSemanticReview<T extends Pick<PrototypeVisualReview, "overall" | "checks" | "findings" | "issues" | "recommendations">>(review: T, artifact: SemanticArtifact, assessments?: PrototypeRequirementAssessment[]): T & { requirementAssessments?: PrototypeRequirementAssessment[] } {
  if (artifact.brief?.version !== 2) return review;
  const negative = (assessments || []).filter(item => item.status !== "matched");
  if (!negative.length) return { ...review, requirementAssessments: assessments };
  const mismatch = negative.some(item => item.status === "mismatched");
  const status = mismatch || review.checks.completeness.status === "failed" ? "failed" as const : "attention" as const;
  const notes = negative.map(item => `${item.requirementId}：${item.evidence}`);
  const findings = [...(review.findings || [])];
  for (const item of negative.filter(item => item.status === "mismatched")) {
    // A resolved visual finding must never erase a current semantic failure.
    if (findings.some(finding => finding.category === "completeness" && finding.resolution === "code" && !finding.resolutionInferred && ["high", "blocker"].includes(finding.severity) && finding.requirementIds?.includes(item.requirementId))) continue;
    const id = `semantic-${item.requirementId.length <= 71 ? item.requirementId : createHash("sha256").update(item.requirementId).digest("hex")}`;
    const existing = findings.findIndex(finding => finding.id === id);
    const finding = {
      id, severity: "high" as const, category: "completeness" as const, resolution: "code" as const,
      requirementIds: [item.requirementId], target: (item.interactionIds.join(", ") || item.requirementId).slice(0, 300),
      evidence: item.evidence.slice(0, 600),
      issue: `需求行为不对应：${artifact.brief.interactionRequirements.find(req => req.id === item.requirementId)?.label || item.requirementId}`,
      recommendation: item.recommendation!
    };
    if (existing < 0) findings.push(finding); else findings[existing] = finding;
  }
  return {
    ...review, requirementAssessments: assessments, findings,
    overall: mismatch || review.overall === "failed" ? "failed" : "attention",
    checks: { ...review.checks, completeness: { ...review.checks.completeness, status, evidence: [...review.checks.completeness.evidence, ...notes], issues: [...review.checks.completeness.issues, ...notes] } },
    issues: [...new Set([...review.issues, ...notes])],
    recommendations: [...new Set([...review.recommendations, ...negative.map(item => item.recommendation || `补充 ${item.requirementId} 的实际行为证据后再评审`)])]
  };
}
