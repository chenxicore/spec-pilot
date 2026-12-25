import type { AgentProfile, AppSettings, ProviderDiagnostic, ProviderTestResult } from "../domain/project/types";
import { runCli } from './provider-cli';
import { effectiveProfiles, profileConfigured, profileEndpoint, profileModel, resolveAgentWorkspace } from './provider-config';
import { requestModel } from './provider-model-client';
import { cliConnection } from './provider-readiness';
import { ProviderRuntimeError } from './provider-runtime-error';

export async function testProviderConnection(settings: AppSettings, providerId: AgentProfile["id"]): Promise<ProviderTestResult> {
  const startedAt = Date.now();
  const profile = effectiveProfiles(settings).find((item) => item.id === providerId);
  if (!profile) throw new ProviderRuntimeError("PROVIDER_NOT_FOUND", "Agent 配置不存在");
  if (!profile.enabled) throw new ProviderRuntimeError("PROVIDER_DISABLED", `请先启用 ${profile.name}`);
  if (!profileConfigured(profile, settings)) throw new ProviderRuntimeError("PROVIDER_NOT_CONFIGURED", `${profile.name} 配置不完整`);

  if (profile.kind === "model") {
    const result = await requestModel(profile, settings, [{ role: "system", content: "你是连接测试助手。收到请求后简短回复即可，不要调用工具。" }, { role: "user", content: "这是 SpecPilot 连通测试，请只回复 SPECPILOT_OK。" }]);
    if (!result.content.trim()) throw new ProviderRuntimeError("MODEL_EMPTY", "模型请求已完成，但没有返回内容");
    return providerTestResult(profile, startedAt, `模型已响应 · ${profileModel(profile, settings)}`, profileModel(profile, settings), [
      { id: "configuration", label: "接口地址", status: "passed", detail: profileEndpoint(profile, settings) },
      { id: "configuration", label: "模型名称", status: "passed", detail: profileModel(profile, settings) },
      { id: "request", label: "真实请求", status: "passed", detail: "模型已返回内容" }
    ]);
  }

  const connection = await cliConnection(profile);
  if (!connection.available) throw new ProviderRuntimeError("PROVIDER_UNAVAILABLE", connection.reason || `${profile.name} 连接检查失败`);
  const configuredWorkspace = settings.workspacePath;
  const workspace = resolveAgentWorkspace(configuredWorkspace);
  const result = await runCli(profile, workspace, "这是 SpecPilot 连通测试。不要修改文件，只回复 SPECPILOT_OK。", "read-only", 120000);
  if (result.code !== 0) throw new ProviderRuntimeError("PROVIDER_TEST_FAILED", result.stderr || `${profile.name} 测试请求失败`);
  if (!/^SPECPILOT_OK[.!。！]?$/m.test(result.stdout.trim())) throw new ProviderRuntimeError("PROVIDER_TEST_INVALID", `${profile.name} 未返回连接测试确认，启动命令不等于完成 Agent 请求`);
  return providerTestResult(profile, startedAt, `${profile.name} 已完成真实请求`, undefined, [...connection.diagnostics, { id: "request", label: "真实请求", status: "passed", detail: "Agent 已返回内容" }]);
}

export function providerTestResult(profile: AgentProfile, startedAt: number, message: string, model?: string, diagnostics: ProviderDiagnostic[] = []): ProviderTestResult {
  return { providerId: profile.id, providerName: profile.name, ok: true, message, latencyMs: Date.now() - startedAt, model, testedAt: new Date().toISOString(), diagnostics };
}
