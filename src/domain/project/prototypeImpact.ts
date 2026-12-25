import type { PrototypeArtifact, PrototypeRepairValidationImpact, PrototypeVisualFinding } from "./types";

type ImpactArtifact = Pick<PrototypeArtifact, "entryPath" | "files" | "interactions" | "brief">;

function stable(value: unknown) {
  return JSON.stringify(value);
}

function unique(values: string[]) {
  return [...new Set(values)].sort();
}

export function prototypeDependencyIssues(artifact: Pick<PrototypeArtifact, "entryPath" | "files" | "interactions" | "brief">) {
  if (artifact.brief?.version !== 2 || artifact.brief.hostChecks) return [];
  const paths = new Set(artifact.files.map((file) => file.path));
  const moduleIds = new Set(artifact.brief.modules.map((module) => module.id));
  const issues: string[] = [];
  for (const interaction of artifact.interactions || []) {
    if (!interaction.moduleIds?.length) issues.push(`交互“${interaction.label}”缺少 moduleIds 依赖`);
    if (!interaction.fileDependencies?.length) issues.push(`交互“${interaction.label}”缺少 fileDependencies 依赖`);
    const unknownModules = (interaction.moduleIds || []).filter((id) => !moduleIds.has(id));
    const unknownFiles = (interaction.fileDependencies || []).filter((path) => !paths.has(path) && !isSpaRoutePlaceholder(path, artifact));
    if (unknownModules.length) issues.push(`交互“${interaction.label}”引用了不存在的 Brief module：${unknownModules.join("、")}`);
    if (unknownFiles.length) issues.push(`交互“${interaction.label}”引用了不存在的原型文件：${unknownFiles.join("、")}`);
    if (interaction.fileDependencies?.length && !interaction.fileDependencies.includes(artifact.entryPath)) issues.push(`交互“${interaction.label}”的 fileDependencies 必须包含入口文件 ${artifact.entryPath}`);
  }
  const mappedFiles = new Set((artifact.interactions || []).flatMap((interaction) => interaction.fileDependencies || []));
  const unmappedCodeFiles = artifact.files.filter((file) => /^(text\/(html|css)|application\/javascript)$/.test(file.mimeType) && !mappedFiles.has(file.path));
  if (unmappedCodeFiles.length) issues.push(`原型代码文件未映射到 interaction.fileDependencies：${unmappedCodeFiles.map((file) => file.path).join("、")}`);
  return issues;
}

/** A route such as /customers/:id is a view, not an artifact file dependency. */
function isSpaRoutePlaceholder(path: string, artifact: Pick<PrototypeArtifact, "entryPath" | "files" | "brief">) {
  const source = artifact.files.map((file) => file.content).join("\n");
  if (!/location\.pathname|history\.(?:pushState|replaceState)|popstate/i.test(source)) return false;
  return artifact.brief?.pageMap.some((page) => {
    const route = page.route.replace(/^\//, "");
    if (!route.includes(":")) return false;
    const fileCandidate = `${route.replace(/:([\w-]+)/g, "$1")}.html`;
    const staticPrefix = route.slice(0, route.indexOf(":"));
    return path === fileCandidate && !!staticPrefix && source.includes(staticPrefix.replace(/\/$/, ""));
  }) || false;
}

export function buildPrototypeRepairValidationImpact(before: ImpactArtifact, after: ImpactArtifact, changedFiles: string[], findings: PrototypeVisualFinding[]): PrototypeRepairValidationImpact {
  const interactions = after.interactions || [];
  const allIds = interactions.map((item) => item.id);
  const reasons: string[] = [];
  const beforeById = new Map((before.interactions || []).map((item) => [item.id, item]));
  const dependenciesValid = !(after.brief?.version === 2 && after.brief.hostChecks) && interactions.length > 0 && prototypeDependencyIssues(after).length === 0;
  if (!dependenciesValid) reasons.push("交互依赖图缺失或无效，使用完整重验");
  if (before.brief?.version !== 2 || after.brief?.version !== 2 || before.brief.snapshotId !== after.brief.snapshotId) reasons.push("Prototype Brief 快照变化，使用完整重验");
  const forceFull = reasons.length > 0;
  if (forceFull) return { fullRevalidation: true, affectedInteractionIds: unique(allIds), preservedInteractionIds: [], reasons };

  const affected = new Set<string>();
  for (const interaction of interactions) {
    if (stable(beforeById.get(interaction.id)) !== stable(interaction)) {
      affected.add(interaction.id);
      reasons.push(`交互契约已变化：${interaction.id}`);
    }
  }
  const findingRequirements = new Set(findings.flatMap((finding) => finding.requirementIds || []));
  const findingModules = new Set(findings.flatMap((finding) => finding.moduleIds || []));
  for (const interaction of interactions) {
    if (interaction.requirementIds?.some((id) => findingRequirements.has(id)) || interaction.moduleIds?.some((id) => findingModules.has(id))) affected.add(interaction.id);
  }
  for (const path of changedFiles) {
    const dependants = interactions.filter((interaction) => interaction.fileDependencies?.includes(path));
    if (!dependants.length) {
      reasons.push(`变化文件未映射到交互：${path}`);
      return { fullRevalidation: true, affectedInteractionIds: unique(allIds), preservedInteractionIds: [], reasons };
    }
    dependants.forEach((interaction) => affected.add(interaction.id));
    reasons.push(`${dependants.length > 1 ? "共享" : "模块"}文件变化：${path}`);
  }
  const affectedInteractionIds = unique([...affected]);
  const preservedInteractionIds = unique(allIds.filter((id) => !affected.has(id)));
  return { fullRevalidation: affectedInteractionIds.length === allIds.length, affectedInteractionIds, preservedInteractionIds, reasons: unique(reasons) };
}
