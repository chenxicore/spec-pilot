import type { AgentTransport } from './agent-protocol.mjs';
export function preparePromptFile(args: string[], transport?: AgentTransport): { args: string[]; cleanup(): void };
