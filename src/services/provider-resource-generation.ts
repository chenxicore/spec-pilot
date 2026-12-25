import type { AppSettings, Deliverable, Project } from "../domain/project/types";
import { runCliJson } from './provider-cli';
import { profileModel } from './provider-config';
import { callModelJson } from './provider-model-client';
import { designSystemPrompt, projectTemplatePrompt } from './provider-prompts';
import { designSystemSchema, projectTemplateSchema } from './provider-protocol';
import { resolveProvider } from './provider-readiness';
import { ProviderRuntimeError } from './provider-runtime-error';
import { requireGeneratedArtifactSecurity } from './generated-artifact-security';
import { secureCodingInstructions } from './secure-coding-policy';

export async function generateDesignSystemWithProvider(project: Project, settings: AppSettings) {
  const secureCoding = secureCodingInstructions();
  const prompt = designSystemPrompt(project);
  const provider = await resolveProvider(settings, "planning", "thinking");
  const result = provider.kind === "model"
    ? await callModelJson(provider, settings, prompt, undefined, [], undefined, secureCoding)
    : await runCliJson(provider, settings, [secureCoding, prompt].join("\n\n"), "read-only");
  const parsed = designSystemSchema.safeParse(result);
  if (!parsed.success) throw new ProviderRuntimeError("DESIGN_SYSTEM_INVALID", "Agent 返回的设计体系草稿不完整或格式不正确");
  requireGeneratedArtifactSecurity([
    { path: "preview.html", content: parsed.data.previewHtml },
    { path: "tokens.css", content: parsed.data.tokensCss }
  ]);
  return {
    ...parsed.data,
    source: { providerId: provider.id, providerName: provider.name, model: provider.model || (provider.kind === "model" ? profileModel(provider, settings) : undefined), role: provider.routeRole, routeReason: provider.routeReason }
  };
}

export async function generateProjectTemplateWithProvider(project: Project, deliverables: Deliverable[], settings: AppSettings) {
  const provider = await resolveProvider(settings, "planning", "thinking");
  const result = provider.kind === "model"
    ? await callModelJson(provider, settings, projectTemplatePrompt(project, deliverables))
    : await runCliJson(provider, settings, projectTemplatePrompt(project, deliverables), "read-only");
  const parsed = projectTemplateSchema.safeParse(result);
  if (!parsed.success) throw new ProviderRuntimeError("PROJECT_TEMPLATE_INVALID", "Agent 返回的项目模板草稿不完整或格式不正确");
  return { ...parsed.data, source: { providerId: provider.id, providerName: provider.name, model: provider.model || (provider.kind === "model" ? profileModel(provider, settings) : undefined), role: provider.routeRole, routeReason: provider.routeReason } };
}
