/** Per-message controls are snapshots, never global provider settings. */
export type ConversationAttachment =
  | { kind: 'material'; id: string; version?: number }
  | { kind: 'workspace'; path: string; startLine?: number; endLine?: number }
  | { kind: 'message'; runId: string }
  | { kind: 'snippet'; label: string; content: string };
export type ConversationInput = {
  delivery?: 'auto' | 'steer' | 'next' | 'restart';
  attachments?: ConversationAttachment[];
  providerId?: string;
  model?: string;
  effort?: 'low' | 'medium' | 'high';
  freshContext?: boolean;
  readOnly?: boolean;
  forkFromRunId?: string;
};
export type ConversationInboxItem = {
  id: string; projectId: string; message: string; input: ConversationInput;
  status: 'queued' | 'sending' | 'received' | 'read' | 'started' | 'failed' | 'canceled';
  prepared?: boolean;
  priority?: number;
  createdAt: string; revision: number; runId?: string; targetRunId?: string;
  error?: string; operation?: 'start' | 'steer' | 'restart';
};
export type ConversationInboxView = { items: ConversationInboxItem[]; paused: boolean; activeRunId?: string; latestRunId?: string };
