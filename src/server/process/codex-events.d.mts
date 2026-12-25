export type CodexEventResult = { stdout: string; sessionId?: string; protocolError?: string; protocolErrorCode?: string };
export function createCodexEventStream(onActivity?: (summary: string) => void, options?: { reply?: (text: string, replace?: boolean) => void; tool?: (name: string, status?: string) => void }): {
  push(chunk: string): void;
  finish(): CodexEventResult;
};
