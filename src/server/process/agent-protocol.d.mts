export type AgentWireFormat = 'codex-app-server' | 'codex-jsonl' | 'claude-json' | 'claude-control' | 'opencode-jsonl' | 'gemini-jsonl' | 'antigravity-jsonl' | 'antigravity-acp' | 'copilot-jsonl' | 'pi-rpc' | 'acp-jsonrpc';
export type AgentTransport = { format?: AgentWireFormat; promptFile?: string; prompt?: string; resumePrompt?: string; imagePaths?: string[]; sessionId?: string; previousTurnId?: string; reasoningEffort?: string; cwd?: string; model?: string; mode?: 'read-only' | 'workspace-write'; stdin?: string; readRoots?: string[] };
export function createAgentProtocol(format: AgentWireFormat, options?: {
  stdin?: string; readRoots?: string[]; secrets?: readonly string[];
  prompt?: string; resumePrompt?: string; imagePaths?: string[]; sessionId?: string; previousTurnId?: string; reasoningEffort?: string; cwd?: string; model?: string; mode?: 'read-only' | 'workspace-write';
  commentary?: (text: string, replace?: boolean, final?: boolean) => void;
  reply?: (text: string, replace?: boolean) => void; tool?: (name: string, status?: string) => void;
  pulse?: () => void;
  activity?: (summary: string) => void; send?: (value: object) => void;
  requestApproval?: (call: { title: string; rawInput?: object }, respond: (approved: boolean) => void) => boolean;
  requestQuestion?: (questions: import('../../domain/project/workspace-interaction').WorkspaceQuestion[], respond: (answers?: import('../../domain/project/workspace-interaction').WorkspaceAnswers) => void) => boolean;
  cancelInteraction?: () => void;
  steerRead?: (id: string) => void;
  usageBaseline?: import('./provider-token-usage.mjs').AntigravityCounters;
  usage?: (value: import('./provider-token-usage.mjs').ProviderTokenUsage) => void;
  complete?: () => void; failed?: () => void;
}): { start(): void; push(chunk: string): void; abort(): void; steer?(text: string, clientUserMessageId: string, callback: (accepted: boolean) => void): boolean; finish(): { stdout: string; pendingUserMessages?: boolean; protocolError?: string; protocolErrorCode?: string; sessionId?: string; turnId?: string; usageBaseline?: import('./provider-token-usage.mjs').AntigravityCounters } };
