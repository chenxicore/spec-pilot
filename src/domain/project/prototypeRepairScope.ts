import type { Deliverable, PrototypeBrief, PrototypeVisualFinding } from "./types";

function uniqueIds(values?: string[]) {
  return [...new Set((values || []).map((value) => value.trim()).filter(Boolean))];
}

export function normalizePrototypeVisualFindingReferences<T extends PrototypeVisualFinding>(finding: T, brief?: PrototypeBrief): T {
  const requirementIds = uniqueIds(finding.requirementIds);
  const moduleIds = uniqueIds(finding.moduleIds);
  if (brief?.version !== 2) return {
    ...finding,
    ...(requirementIds.length ? { requirementIds } : {}),
    ...(moduleIds.length ? { moduleIds } : {})
  } as T;
  const validRequirements = new Set(brief.interactionRequirements.map((item) => item.id));
  const validModules = new Set(brief.modules.map((item) => item.id));
  const filteredRequirements = requirementIds.filter((id) => validRequirements.has(id));
  const filteredModules = moduleIds.filter((id) => validModules.has(id));
  const { requirementIds: _requirements, moduleIds: _modules, ...rest } = finding;
  return {
    ...rest,
    ...(filteredRequirements.length ? { requirementIds: filteredRequirements } : {}),
    ...(filteredModules.length ? { moduleIds: filteredModules } : {})
  } as T;
}

export function prototypeVisualFindingHasBriefReference(finding: PrototypeVisualFinding) {
  return Boolean(finding.requirementIds?.length || finding.moduleIds?.length);
}

export function buildPrototypeRepairScope(current: Deliverable, findings: PrototypeVisualFinding[]) {
  const artifact = current.artifact;
  const brief = artifact?.brief;
  const hasStructuredScope = brief?.version === 2 && findings.length > 0 && findings.every(prototypeVisualFindingHasBriefReference);
  const requirementIds = new Set(hasStructuredScope ? findings.flatMap((finding) => finding.requirementIds || []) : brief?.version === 2 ? brief.interactionRequirements.map((item) => item.id) : []);
  const moduleIds = new Set(hasStructuredScope ? findings.flatMap((finding) => finding.moduleIds || []) : brief?.version === 2 ? brief.modules.map((item) => item.id) : []);
  const requirements = brief?.version === 2 ? brief.interactionRequirements.filter((item) => requirementIds.has(item.id)) : [];
  const modules = brief?.version === 2 ? brief.modules.filter((item) => moduleIds.has(item.id)) : [];
  const pageIds = new Set(modules.map((item) => item.pageId));
  const pages = brief?.version === 2 ? brief.pageMap.filter((item) => pageIds.has(item.id)) : [];
  const interactions = (artifact?.interactions || []).filter((interaction) => !hasStructuredScope || interaction.requirementIds?.some((id) => requirementIds.has(id)) || interaction.moduleIds?.some((id) => moduleIds.has(id)));
  const interactionIds = new Set(interactions.map((item) => item.id));
  const requestedViewports = new Set(findings.flatMap((finding) => finding.viewport === "both" || !finding.viewport ? ["desktop", "mobile"] : [finding.viewport]));
  const validation = current.prototypeValidation;
  const evidence = (validation?.evidence || validation?.results || []).filter((item) => interactionIds.has(item.interactionId) && (!item.viewport || requestedViewports.has(item.viewport)));
  const requirementCoverage = validation?.coverage?.requirements.filter((item) => requirementIds.has(item.requirementId)) || [];
  const viewportCoverage = validation?.coverage?.viewports.filter((item) => requestedViewports.has(item.viewport) && item.interactionIds.some((id) => interactionIds.has(id))) || [];
  const viewportChecks = validation?.checks?.viewports.filter((item) => requestedViewports.has(item.viewport)) || [];
  return {
    brief: brief?.version === 2 ? { version: 2 as const, snapshotId: brief.snapshotId, requirements, modules, pages } : { version: brief?.version || 1 },
    legacyUnscoped: !hasStructuredScope,
    findings,
    interactions,
    browserEvidence: { evidence, requirementCoverage, viewportCoverage, viewportChecks }
  };
}
