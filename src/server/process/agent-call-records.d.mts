import type { AgentCallRecord, AgentCallStatus } from '../../domain/project/types';
export type AgentCallRecorderOptions = { root: string; id: string; projectId?: string; taskId?: string; providerId?: string; providerName?: string; model?: string; secrets?: string[] };
export type AgentCallRecorder = { begin(request: string, format?: 'text' | 'messages'): void; reply(text: string, replace?: boolean): void; tool(name: string, status?: string): void; finish(status: AgentCallStatus, detail?: string, preserveReply?: boolean): void };
export function createAgentCallRecorder(options: AgentCallRecorderOptions): AgentCallRecorder;
export function readAgentCallRecord(root: string, id: string): AgentCallRecord | undefined;
export function redactAgentCallText(text: string, secrets?: string[]): string;
