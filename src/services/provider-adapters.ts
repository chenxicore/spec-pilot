import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { ANALYSIS_IMAGE_MAX_COUNT, ANALYSIS_IMAGE_MAX_BYTES, validateAnalysisImage } from "../domain/material/analysisImage";
import { workspaceAgentCapabilities } from "../domain/project/workspace-agent-capabilities";
import type { AgentTransport, AgentWireFormat } from '../server/process/agent-protocol.mjs';
import type { AgentProfile } from '../domain/project/types';

type CliInput = { workspace: string; prompt: string; mode: 'read-only' | 'workspace-write'; model?: string; reasoningEffort?: 'low' | 'medium' | 'high'; imagePaths: string[]; sessionId?: string; supportedFlags?: readonly string[]; claudeControl?: boolean };
export type ProviderCapabilities = {
  outputFormat: AgentWireFormat | 'text' | 'model';
  transport: 'model-api' | 'cli' | 'pi-rpc' | 'acp';
  promptInput: 'argv' | 'stdin' | 'file' | 'rpc' | 'messages';
  externalMcp: 'host-tools' | 'provider-config' | 'not-forwarded';
  imageInput: 'cli-paths' | 'stdin-content' | 'model-content' | 'unsupported';
  workspacePolicy: 'native-sandbox' | 'native-permission-mode' | 'post-validation';
  sessionIsolation: 'ephemeral' | 'no-persistence' | 'provider-default' | 'in-memory';
  cancellation: 'process-group' | 'abort-signal';
  resumableSession: boolean;
  readOnlyPolicy: 'native' | 'os-sandbox' | 'no-tools';
};
export type ProviderAdapter = { id: AgentProfile['id']; capabilities: ProviderCapabilities; args(input: CliInput): string[]; encodeStdinPrompt?(prompt: string, imagePaths: readonly string[]): string; env?: Record<string, string> };
const modelArgs = (input: CliInput) => input.model?.trim() && input.model.trim() !== 'default' ? ['--model', input.model.trim()] : [];
// AGY variants such as *-high already select effort; combining --effort medium
// is rejected by the CLI before a request reaches the model.
const antigravityEffortArgs = (input: CliInput) => input.reasoningEffort && !/(?:^|[-_])(?:low|medium|high|xhigh|max)$/i.test(input.model?.trim() || '') ? ['--effort', input.reasoningEffort] : [];
const base: ProviderCapabilities = { transport: 'cli', promptInput: 'argv', externalMcp: 'provider-config', outputFormat: 'text', imageInput: 'unsupported', workspacePolicy: 'post-validation', sessionIsolation: 'provider-default', cancellation: 'process-group', resumableSession: false, readOnlyPolicy: 'os-sandbox' };
function claudeUserMessage(prompt: string, imagePaths: readonly string[]) {
  if (imagePaths.length > ANALYSIS_IMAGE_MAX_COUNT) throw new Error("本轮图片数量超出上限");
  const images = imagePaths.map(path => {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > ANALYSIS_IMAGE_MAX_BYTES) throw new Error("图片文件无效或超过大小上限");
      const bytes = Buffer.alloc(stat.size);
      for (let offset = 0; offset < bytes.length;) {
        const count = readSync(fd, bytes, offset, bytes.length - offset, null);
        if (!count) throw new Error("图片读取中断");
        offset += count;
      }
      const image = validateAnalysisImage(path, undefined, bytes);
      if (!image) throw new Error("图片格式不匹配");
      return { type: "image", source: { type: "base64", media_type: image.mimeType, data: bytes.toString("base64") } };
    } finally { closeSync(fd); }
  });
  const content = images.length ? [{ type: "text", text: prompt }, ...images] : prompt;
  return JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n";
}
const adapters: Record<AgentProfile['id'], ProviderAdapter> = {
  embedded: { id: 'embedded', capabilities: { ...base, readOnlyPolicy: 'no-tools', transport: 'model-api', promptInput: 'messages', externalMcp: 'host-tools', outputFormat: 'model', imageInput: 'model-content', sessionIsolation: 'in-memory', cancellation: 'abort-signal' }, args: input => [input.prompt] },
  codex: { id: 'codex', capabilities: { ...base, promptInput: 'stdin', readOnlyPolicy: 'native', outputFormat: 'codex-jsonl', imageInput: 'cli-paths', workspacePolicy: 'native-sandbox', resumableSession: true },
    args: input => {
      const options = ['--json', '--skip-git-repo-check', ...modelArgs(input), ...(input.reasoningEffort ? ['-c', `model_reasoning_effort="${input.reasoningEffort}"`] : []), ...input.imagePaths.flatMap(path => ['--image', path])];
      const network = input.mode === 'workspace-write' ? [
        '-c', 'sandbox_workspace_write.network_access=false',
        '-c', 'sandbox_workspace_write.exclude_tmpdir_env_var=true',
        '-c', 'sandbox_workspace_write.exclude_slash_tmp=true'
      ] : [];
      // resume has a different argument grammar; cwd is also set by the host.
      return input.sessionId
        ? ['exec', 'resume', ...options, '-c', `sandbox_mode="${input.mode}"`, ...network, input.sessionId]
        : ['exec', ...options, '--sandbox', input.mode, ...network, '-C', input.workspace];
    } },
  claude: { id: 'claude', capabilities: { ...base, promptInput: 'stdin', readOnlyPolicy: 'native', outputFormat: 'claude-json', imageInput: 'stdin-content', workspacePolicy: 'native-permission-mode', resumableSession: true },
    encodeStdinPrompt: claudeUserMessage,
    args: input => ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', ...(input.supportedFlags?.includes('--include-partial-messages') ? ['--include-partial-messages'] : []), '--permission-mode', input.mode === 'workspace-write' ? (input.claudeControl ? 'manual' : 'bypassPermissions') : 'plan', ...(input.claudeControl && input.supportedFlags?.includes('--replay-user-messages') ? ['--replay-user-messages'] : []), ...(input.claudeControl ? ['--permission-prompt-tool', 'stdio', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'] : []), '--add-dir', input.workspace, ...(input.sessionId ? ['--resume', input.sessionId] : []), ...modelArgs(input)] },
  opencode: { id: 'opencode', capabilities: { ...base, promptInput: 'stdin', outputFormat: 'opencode-jsonl', resumableSession: true }, args: input => ['run', '--format', 'json', '--dir', input.workspace, ...(input.mode === 'workspace-write' && input.supportedFlags?.includes('--dangerously-skip-permissions') ? ['--dangerously-skip-permissions'] : []), ...(input.sessionId ? ['--session', input.sessionId] : []), ...modelArgs(input)] },
  grok: { id: 'grok', capabilities: { ...base, promptInput: 'file' }, args: input => ['--prompt-file', '__SPECPILOT_PRIVATE_PROMPT_FILE__', '--no-plan', ...(input.mode === 'workspace-write' ? ['--always-approve'] : []), ...modelArgs(input), ...(input.reasoningEffort && /reasoning/i.test(input.model || '') ? ['--effort', input.reasoningEffort] : [])] },
  copilot: { id: 'copilot', capabilities: { ...base, promptInput: 'stdin', outputFormat: 'copilot-jsonl' }, args: input => [...(input.mode === 'workspace-write' ? ['--allow-all-tools'] : []), '--output-format', 'json', '--add-dir', input.workspace, ...modelArgs(input)] },
  pi: { id: 'pi', capabilities: { ...base, readOnlyPolicy: 'native', transport: 'pi-rpc', promptInput: 'rpc', outputFormat: 'pi-rpc' },
    args: input => ['--mode', 'rpc', ...(input.mode === 'read-only' ? ['--no-session', '--no-extensions', '--no-mcp', '--tools', 'read,grep,find,ls'] : []), ...modelArgs(input), ...(input.reasoningEffort ? ['--thinking', input.reasoningEffort] : [])] },
  gemini: { id: 'gemini', capabilities: { ...base, readOnlyPolicy: 'native', promptInput: 'stdin', outputFormat: 'gemini-jsonl' },
    env: { GEMINI_CLI_TRUST_WORKSPACE: 'true' }, args: input => ['--output-format', 'stream-json', '--approval-mode', input.mode === 'read-only' ? 'plan' : 'yolo', ...modelArgs(input)] },
  antigravity: { id: 'antigravity', capabilities: { ...base, readOnlyPolicy: 'native', promptInput: 'stdin', outputFormat: 'antigravity-jsonl', workspacePolicy: 'native-permission-mode', resumableSession: true },
    encodeStdinPrompt: prompt => JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n',
    // Write runs use Open Design's capability-gated noninteractive policy.
    // Plan requests never inherit execution permission overrides.
    args: input => ['--input-format', 'stream-json', '--output-format', 'stream-json', ...(input.mode === 'read-only' ? ['--mode', 'plan', '--sandbox'] : input.supportedFlags?.includes('--dangerously-skip-permissions') ? ['--dangerously-skip-permissions'] : []), '--disable-slash-commands', ...(input.sessionId ? ['--conversation', input.sessionId] : ['--new-project']), ...(input.model?.trim() && input.model.trim() !== 'default' ? modelArgs(input) : []), ...antigravityEffortArgs(input)] },
  hermes: { id: 'hermes', capabilities: { ...base, readOnlyPolicy: 'native', transport: 'acp', promptInput: 'rpc', outputFormat: 'acp-jsonrpc', externalMcp: 'not-forwarded' }, args: input => ['acp', ...(input.mode === 'workspace-write' ? ['--accept-hooks'] : [])] },
  kimi: { id: 'kimi', capabilities: { ...base, readOnlyPolicy: 'native', transport: 'acp', promptInput: 'rpc', outputFormat: 'acp-jsonrpc', externalMcp: 'not-forwarded' }, args: () => ['acp'] }
};

/** Capabilities describe implemented integration behavior, not vendor feature promises. */
export function providerAdapter(id: AgentProfile['id']) {
  const adapter = adapters[id];
  if (!adapter) throw new Error(`未知 Provider: ${id}`);
  return { ...adapter, capabilities: { ...adapter.capabilities, workspace: workspaceAgentCapabilities(id) }, ...(adapter.env ? { env: { ...adapter.env } } : {}) };
}

export function cliArgs(id: AgentProfile['id'], workspace: string, prompt: string, mode: CliInput['mode'], model?: string, reasoningEffort?: CliInput['reasoningEffort'], imagePaths: string[] = [], sessionId?: string, supportedFlags?: readonly string[]) {
  return providerAdapter(id).args({ workspace, prompt, mode, model, reasoningEffort, imagePaths, sessionId, supportedFlags });
}
const defaultProfiles: AgentProfile[] = [
  { id: "embedded", name: "SpecPilot 内置 Agent", kind: "model", enabled: false, capabilities: ["analysis", "planning", "implementation", "testing"] },
  { id: "codex", name: "Codex", kind: "cli", enabled: false, command: "codex", capabilities: ["analysis", "planning", "implementation", "testing"] },
  { id: "claude", name: "Claude Code", kind: "cli", enabled: false, command: "claude", capabilities: ["analysis", "planning", "implementation", "testing"] },
  { id: "opencode", name: "OpenCode", kind: "cli", enabled: false, command: "opencode", capabilities: ["analysis", "planning", "implementation", "testing"] }
  ,{ id: "grok", name: "Grok Build", kind: "cli", enabled: false, command: "grok", capabilities: ["analysis", "planning", "implementation", "testing"] }
  ,{ id: "copilot", name: "GitHub Copilot CLI", kind: "cli", enabled: false, command: "copilot", capabilities: ["analysis", "planning", "implementation", "testing"] }
  ,{ id: "gemini", name: "Gemini CLI", kind: "cli", enabled: false, command: "gemini", capabilities: ["analysis", "planning", "implementation", "testing"] }
  ,{ id: "hermes", name: "Hermes (ACP)", kind: "cli", enabled: false, command: "hermes", capabilities: ["analysis", "planning", "implementation", "testing"] }
  ,{ id: "kimi", name: "Kimi CLI (ACP)", kind: "cli", enabled: false, command: "kimi", capabilities: ["analysis", "planning", "implementation", "testing"] }
  ,{ id: "pi", name: "Pi", kind: "cli", enabled: false, command: "pi", capabilities: ["analysis", "planning", "implementation", "testing"] }
  ,{ id: "antigravity", name: "Antigravity CLI", kind: "cli", enabled: false, command: "agy", capabilities: ["analysis", "planning", "implementation", "testing"] }
];

export function getDefaultProfiles() {
  return defaultProfiles.map((profile) => ({ ...profile, capabilities: [...profile.capabilities] }));
}

export function supportsCliImages(id: AgentProfile["id"]) {
  const input = adapters[id].capabilities.imageInput;
  return input === "cli-paths" || input === "stdin-content";
}

/** One invocation plan for foreground and durable runners. */
export function providerInvocation(profile: AgentProfile, input: CliInput) {
  const adapter = providerAdapter(profile.id);
  if (input.imagePaths.length && !supportsCliImages(profile.id)) throw new Error(`${profile.name} 当前适配尚未接入图片传输`);
  const output = adapter.capabilities.outputFormat;
  const outputFormat = profile.id === 'claude' && input.claudeControl ? 'claude-control' : output === 'text' || output === 'model' ? undefined : output;
  const promptInput = adapter.capabilities.promptInput;
  const transport: AgentTransport | undefined = outputFormat && (promptInput === 'rpc' || promptInput === 'stdin')
    ? { format: outputFormat, prompt: input.prompt, cwd: input.workspace, mode: input.mode, model: input.model?.trim() === 'default' ? undefined : input.model, ...(input.sessionId ? { sessionId: input.sessionId } : {}), ...(promptInput === 'stdin' ? { stdin: adapter.encodeStdinPrompt?.(input.prompt, input.imagePaths) ?? input.prompt } : {}) } : promptInput === 'file' ? { promptFile: input.prompt } : undefined;
  return { args: adapter.args(input), outputFormat, transport, env: adapter.env };
}
