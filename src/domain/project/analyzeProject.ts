import type { Project, ProjectAnalysis, ProjectInput, ProjectRuntimeConfig } from "./types";

function makeId() {
  return `project_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function createProjectFromAnalysis(input: ProjectInput, analysis: ProjectAnalysis, runtimeConfig: ProjectRuntimeConfig): Project {
  const createdAt = new Date().toISOString();
  return {
    id: makeId(),
    name: analysis.projectName?.trim() || compactProjectName(input.idea, analysis.projectType),
    sourceIdea: input.idea,
    type: analysis.projectType,
    summary: analysis.summary,
    scope: analysis.scope,
    missing: analysis.missing,
    materials: input.materials.map(({ contentBase64: _contentBase64, ...material }) => ({ ...material, purpose: material.purpose || "constraint", sourceKind: material.sourceKind || (material.type === "idea" ? "note" : material.type === "code" ? "repository" : material.type === "prototype" ? "prototype" : material.type === "asset" ? "asset" : "document") })),
    analysis,
    createdAt,
    updatedAt: createdAt,
    workspacePath: runtimeConfig.workspacePath,
    runtimeConfig
  };
}

export function compactProjectName(value: string, fallback = "未命名项目") {
  const firstPhrase = value.trim().split(/[：:\n。！？!?]/, 1)[0]
    .replace(/^(?:我想(?:要)?|请帮我|帮我|请|希望)/, "")
    .replace(/^(?:做|创建|开发|制作|搭建)(?:一个|一款|一套)?/, "")
    .trim();
  const candidate = firstPhrase.length >= 2 ? firstPhrase : fallback.trim();
  return candidate.slice(0, 40) || "未命名项目";
}
