import { providerAdapter } from './provider-adapters';
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { AgentProfile, AgentRole, AppSettings, ProviderDiagnostic, RuntimeReadiness } from "../domain/project/types";
import { effectiveProfiles, profileConfigured, profileEndpoint, profileModel, type RoutedAgentProfile } from './provider-config';
import { ProviderRuntimeError } from './provider-runtime-error';

const execFileAsync = promisify(execFile);

export async function getRuntimeReadiness(settings: AppSettings): Promise<RuntimeReadiness> {
  const profiles = effectiveProfiles(settings);
  const statuses = await Promise.all(profiles.map(async (profile) => {
    if (!profile.enabled) {
      // Keep disabled CLI entries visible as detected tools, matching the
      // scan-first UX: discovery is separate from choosing a default Agent.
      if (profile.kind === "cli") {
        const connection = await cliConnection(profile);
        const detected = connection.diagnostics.some((item) => item.id === "command" && item.status === "passed");
        return { id: profile.id, name: profile.name, enabled: false, available: detected, ...(detected ? { reason: "已检测到，尚未启用" } : { reason: connection.reason || "未检测到命令" }), diagnostics: connection.diagnostics };
      }
      return { id: profile.id, name: profile.name, enabled: false, available: false, reason: "未启用", diagnostics: [{ id: "configuration", label: "配置", status: "pending", detail: "当前未启用" }] satisfies ProviderDiagnostic[] };
    }
    if (profile.kind === "model") {
      const endpoint = profileEndpoint(profile, settings).trim();
      const model = profileModel(profile, settings).trim();
      const diagnostics: ProviderDiagnostic[] = [
        { id: "configuration", label: "接口地址", status: endpoint ? "passed" : "failed", detail: endpoint || "未填写接口地址" },
        { id: "configuration", label: "模型名称", status: model ? "passed" : "failed", detail: model || "未填写模型名称" },
        { id: "request", label: "真实请求", status: "pending", detail: "尚未发送测试请求" }
      ];
      const available = Boolean(endpoint && model);
      return { id: profile.id, name: profile.name, enabled: true, available, ...(available ? {} : { reason: "模型配置不完整" }), diagnostics };
    }
    if (!profileConfigured(profile, settings)) return { id: profile.id, name: profile.name, enabled: true, available: false, reason: "命令路径未配置", diagnostics: [{ id: "configuration", label: "命令路径", status: "failed", detail: "未填写可执行文件名称或路径" }] satisfies ProviderDiagnostic[] };
    const connection = await cliConnection(profile);
    return { id: profile.id, name: profile.name, enabled: true, available: connection.available, ...(connection.reason ? { reason: connection.reason } : {}), diagnostics: connection.diagnostics };
  }));
  const preferred = settings.defaultProviderId ? statuses.find((status) => status.id === settings.defaultProviderId) : undefined;
  const active = preferred ? (preferred.enabled && preferred.available ? preferred : undefined) : statuses.find((status) => status.enabled && status.available);
  const thinking = settings.agentRouting?.thinking;
  const thinkingId = thinking?.providerId || active?.id || settings.defaultProviderId;
  const thinkingProfile = profiles.find((profile) => profile.id === thinkingId);
  const thinkingStatus = statuses.find((status) => status.id === thinkingId);
  const modelOverride = thinking?.providerId ? thinking.model?.trim() : undefined;
  const thinkingProvider = thinkingProfile ? {
    name: thinkingProfile.name,
    model: modelOverride || (thinkingProfile.kind === "model" ? profileModel(thinkingProfile, settings) : thinkingProfile.model),
    available: thinkingProfile.capabilities.includes("planning") && (thinking?.providerId
      ? roleProviderAvailable(thinkingProfile, settings, modelOverride, thinkingStatus?.available)
      : Boolean(active))
  } : undefined;
  return {
    status: active ? "ready" : preferred || statuses.some((status) => status.enabled) ? "provider-unavailable" : "no-provider",
    activeProviderId: active?.id,
    activeProviderName: active?.name,
    thinkingProvider,
    providers: statuses.map(status => ({ ...status, protocol: providerAdapter(status.id).capabilities.outputFormat }))
  };
}

export async function resolveCommandPath(command: string) {
  if (!command) return undefined;
  try {
    const result = await execFileAsync("sh", commandLookupShellArguments(command), { timeout: 5000 });
    return result.stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

export function commandLookupShellArguments(command: string) { return ["-c", `command -v -- ${quote(command)}`]; }

export async function cliConnection(profile: AgentProfile): Promise<{ available: boolean; reason?: string; diagnostics: ProviderDiagnostic[] }> {
  const command = profile.command || "";
  const resolvedCommand = await resolveCommandPath(command);
  if (!resolvedCommand) return { available: false, reason: `未找到命令：${command}`, diagnostics: [{ id: "command", label: "命令路径", status: "failed", detail: command || "未配置" }, { id: "version", label: "版本", status: "pending", detail: "等待命令可用" }, { id: "authentication", label: "登录状态", status: "pending", detail: "等待命令可用" }] };
  const diagnostics: ProviderDiagnostic[] = [{ id: "command", label: "命令路径", status: "passed", detail: resolvedCommand }];
  try {
    const result = await execFileAsync(command, ["--version"], { timeout: 10000 });
    diagnostics.push({ id: "version", label: "版本", status: "passed", detail: firstOutputLine(result.stdout || result.stderr) || "命令可执行" });
  } catch (error) {
    const detail = commandErrorDetail(error, "版本读取失败");
    diagnostics.push({ id: "version", label: "版本", status: "failed", detail });
    return { available: false, reason: detail, diagnostics };
  }
  try {
    if (profile.id === "antigravity") {
      const result = await execFileAsync(command, ["--help"], { timeout: 10000 });
      const help = result.stdout + result.stderr;
      if (!["--input-format", "--output-format", "stream-json", "--mode", "plan", "--sandbox", "--dangerously-skip-permissions", "--new-project", "--conversation", "--model", "--effort", "--disable-slash-commands"].every(flag => help.includes(flag))) {
        diagnostics.push({ id: "version", label: "后台协议", status: "failed", detail: "当前 agy 缺少后台执行参数，请运行 agy update" });
        return { available: false, reason: "请升级 Antigravity CLI 后重试", diagnostics };
      }
      diagnostics.push({ id: "authentication", label: "登录状态", status: "pending", detail: "后台协议可用；点击测试连接确认登录状态" });
      return { available: true, diagnostics };
    }
    if (profile.id === "codex") {
      await execFileAsync(command, ["login", "status"], { timeout: 10000 });
      diagnostics.push({ id: "authentication", label: "登录状态", status: "passed", detail: "Codex 登录状态可用" });
      return { available: true, diagnostics };
    }
    if (profile.id === "claude") {
      const result = await execFileAsync(command, ["auth", "status"], { timeout: 10000 });
      const status = JSON.parse(result.stdout) as { loggedIn?: boolean };
      diagnostics.push({ id: "authentication", label: "登录状态", status: status.loggedIn ? "passed" : "failed", detail: status.loggedIn ? "Claude Code 已登录" : "Claude Code 尚未登录" });
      return status.loggedIn ? { available: true, diagnostics } : { available: false, reason: "Claude Code 尚未登录", diagnostics };
    }
    if (profile.id === "opencode") {
      const result = await execFileAsync(command, ["auth", "list"], { timeout: 10000 });
      const available = !/\b0 credentials\b/i.test(result.stdout);
      diagnostics.push({ id: "authentication", label: "凭据状态", status: available ? "passed" : "failed", detail: available ? "OpenCode 已配置模型凭据" : "OpenCode 尚未配置模型凭据" });
      return available ? { available: true, diagnostics } : { available: false, reason: "OpenCode 尚未配置模型凭据", diagnostics };
    }
    // These CLIs expose their own login/config flows. Their executable and
    // version are still useful readiness signals; a provider-specific auth
    // probe is added only when the CLI has a stable machine-readable command.
    if (["grok", "copilot", "pi", "gemini", "hermes", "kimi"].includes(profile.id)) {
      diagnostics.push({ id: "authentication", label: "登录状态", status: "pending", detail: "由 CLI 首次请求确认登录状态" });
      return { available: true, diagnostics };
    }
    diagnostics.push({ id: "authentication", label: "登录状态", status: "passed", detail: "无需单独登录检查" });
    return { available: true, diagnostics };
  } catch (error) {
    const detail = commandErrorDetail(error, `${profile.name} 登录检查失败`);
    diagnostics.push({ id: "authentication", label: "登录状态", status: "failed", detail });
    return { available: false, reason: detail, diagnostics };
  }
}

export function quote(value: string) { return `'${value.replaceAll("'", "'\\''")}'`; }

export function firstOutputLine(value: string) { return value.split(/\r?\n/).map((line) => line.trim()).find(Boolean) || ""; }

export function commandErrorDetail(error: unknown, fallback: string) {
  if (!error || typeof error !== "object") return fallback;
  const value = error as { stderr?: string; stdout?: string; message?: string };
  const lines = (value.stderr || value.stdout || value.message || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines.find((line) => /^(error|fatal):/i.test(line)) || lines.find((line) => !line.startsWith("file://") && line !== "^") || fallback;
}

export function agentRoleLabel(role: AgentRole) {
  return role === "thinking" ? "思考" : role === "execution" ? "执行" : "审查";
}

function roleProviderAvailable(profile: AgentProfile, settings: AppSettings, modelOverride?: string, cliAvailable?: boolean) {
  return profile.enabled && (profile.kind === "model"
    ? Boolean(profileEndpoint(profile, settings) && (modelOverride || profileModel(profile, settings)))
    : Boolean(cliAvailable));
}

export async function resolveProvider(settings: AppSettings, capability: AgentProfile["capabilities"][number], role: AgentRole): Promise<RoutedAgentProfile> {
  const readiness = await getRuntimeReadiness(settings);
  const profiles = effectiveProfiles(settings);
  const configuredRole = settings.agentRouting?.[role];
  const inheritedReview = role === "review" && !configuredRole?.providerId ? settings.agentRouting?.thinking : undefined;
  const roleConfig = inheritedReview?.providerId ? inheritedReview : configuredRole;
  const isInheritedReview = Boolean(inheritedReview?.providerId);
  const selectedId = roleConfig?.providerId || readiness.activeProviderId || settings.defaultProviderId;
  const selected = profiles.find((profile) => profile.id === selectedId && profile.capabilities.includes(capability));
  if (!selected) throw new ProviderRuntimeError("AGENT_REQUIRED", "请先连接一个可用 Agent 或配置模型服务");
  const selectedStatus = readiness.providers.find((provider) => provider.id === selected.id);
  const modelOverride = roleConfig?.model?.trim();
  if (roleConfig?.providerId) {
    if (!selected.enabled) throw new ProviderRuntimeError("AGENT_ROLE_UNAVAILABLE", `${agentRoleLabel(role)}模型配置的 ${selected.name} 尚未启用`);
    if (!roleProviderAvailable(selected, settings, modelOverride, selectedStatus?.available)) {
      throw new ProviderRuntimeError("AGENT_ROLE_UNAVAILABLE", `${agentRoleLabel(role)}模型配置的 ${selected.name} 当前不可用`);
    }
  } else if (!readiness.activeProviderId) {
    throw new ProviderRuntimeError("AGENT_REQUIRED", "请先连接一个可用 Agent 或配置模型服务");
  }
  const routed = modelOverride ? { ...selected, model: modelOverride } : selected;
  return { ...routed, routeRole: role, routeReason: isInheritedReview ? "复用用户配置的思考模型作为审查模型" : roleConfig?.providerId ? `按用户配置使用${agentRoleLabel(role)}模型` : `使用默认 Agent 作为${agentRoleLabel(role)}模型` };
}
