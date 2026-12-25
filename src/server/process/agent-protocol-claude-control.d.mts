import type { createAgentProtocol } from './agent-protocol.mjs';
export function claudeToolAllowed(name: string, input: unknown, cwd: string, readRoots?: string[]): boolean;
export function createClaudeControlProtocol(options?: Parameters<typeof createAgentProtocol>[1]): ReturnType<typeof createAgentProtocol>;
