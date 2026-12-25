import { statSync } from "node:fs";
import type { AgentProfile, AgentRole, AppSettings } from "../domain/project/types";
import { getDefaultProfiles } from './provider-adapters';

export const MODEL_REQUEST_TIMEOUT_MS = 120_000;

export const PROTOTYPE_VISUAL_REVIEW_TIMEOUT_MS = 6 * 60 * 1000;

export const PROTOTYPE_STUDIO_TIMEOUT_MS = 18 * 60 * 1000;

export const PROTOTYPE_CONTRACT_RECOVERY_TIMEOUT_MS = 3 * 60 * 1000;

// Quality repair often updates both the manifest and shared shell after
// browser diagnostics. Keep the retry bounded while allowing one complete
// repair pass to finish before the Agent is interrupted.
export const PROTOTYPE_QUALITY_REPAIR_TIMEOUT_MS = 300_000;

export const PROTOTYPE_VISUAL_REPAIR_TIMEOUT_MS = 150_000;

export const IMPLEMENTATION_CLI_TIMEOUT_MS = 30 * 60 * 1000;

export function effectiveProfiles(settings: AppSettings): AgentProfile[] {
  const configured = new Map((settings.agentProfiles || []).map((profile) => [profile.id, profile]));
  return getDefaultProfiles().map((profile) => ({ ...profile, ...configured.get(profile.id), capabilities: configured.get(profile.id)?.capabilities || profile.capabilities }));
}

export function selectedThinkingProvider(settings: AppSettings) {
  return settings.agentRouting?.thinking?.providerId || settings.defaultProviderId;
}

export function profileConfigured(profile: AgentProfile, settings: AppSettings) {
  if (!profile.enabled) return false;
  if (profile.kind === "model") return Boolean(profile.endpoint || settings.modelEndpoint) && Boolean(profile.model || settings.modelName);
  return Boolean(profile.command?.trim());
}

export function profileEndpoint(profile: AgentProfile, settings: AppSettings) { return profile.endpoint || settings.modelEndpoint; }

/** Model endpoints are intentionally limited to network HTTP(S) URLs. Credentials
 * belong in the API key field, never in the URL itself. Loopback is allowed for
 * local model servers; redirects are rejected at the fetch boundary. */
export function isValidModelEndpoint(value: string | undefined): boolean {
  if (!value?.trim()) return true;
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password;
  } catch { return false; }
}

export function profileModel(profile: AgentProfile, settings: AppSettings) { return profile.model || settings.modelName; }

export function profileApiKey(profile: AgentProfile, settings: AppSettings) { return profile.apiKey || settings.modelApiKey; }

export function resolveAgentWorkspace(workspacePath?: string) {
  if (!workspacePath?.trim()) return process.cwd();
  try {
    return statSync(workspacePath).isDirectory() ? workspacePath : process.cwd();
  } catch {
    return process.cwd();
  }
}

export type RoutedAgentProfile = AgentProfile & { routeRole: AgentRole; routeReason: string };

export function providerSource(provider: RoutedAgentProfile, settings: AppSettings) {
  return { providerId: provider.id, providerName: provider.name, model: provider.model || (provider.kind === "model" ? profileModel(provider, settings) : undefined), role: provider.routeRole, routeReason: provider.routeReason };
}
