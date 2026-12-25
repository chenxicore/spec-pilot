export type ProviderTokenUsage = { inputTokens: number; outputTokens: number; cachedInputTokens?: number; cacheWriteInputTokens?: number; contextWindow?: number };

/** Public tool metadata and bounded commentary; no arguments, raw tool output or private reasoning. */
export type ConversationTool = {
  name: string;
  status: "running" | "done" | "failed" | "observed";
  startedAt: number;
  finishedAt?: number;
};

export type ConversationFileSource = {
  path: string;
  origin: "explicit" | "workspace" | "followup";
  status: "read" | "skipped" | "failed";
  reason?: string;
  truncated?: boolean;
  characters?: number;
  sha256?: string;
  readAt: number;
};

export type ConversationStep = {
  kind: "status" | "progress";
  text: string;
  at: number;
};

export type ConversationRun = {
  id?: string;
  branchId?: string;
  usage?: ProviderTokenUsage;
  context?: { chars: number; bytes: number; estimatedTokens: number; budget: number };
  interruptedMessages?: string[];
  startedAt: number;
  finishedAt?: number;
  providerId?: string;
  providerName?: string;
  model?: string;
  agentStarted?: boolean;
  progress?: string;
  steps?: ConversationStep[];
  tools: ConversationTool[];
  files?: ConversationFileSource[];
  memory?: { version: number; decisions: Array<{ id: string; sourceId: string }> };
};

export type ConversationRecovery = {
  runId: string;
  message: string;
  status: "failed" | "canceled";
  createdAt: string;
  finishedAt?: string;
  error?: { code: string; message: string };
  reply: string;
  run: ConversationRun;
};

export type ConversationActivity =
  | ({ type: 'usage'; at: number } & ProviderTokenUsage)
  | { type: 'context'; chars: number; bytes: number; estimatedTokens: number; budget: number; at: number }
  | { type: "file"; file: ConversationFileSource }
  | { type: "step"; kind: "status" | "progress"; text: string; at: number; started?: boolean }
  | { type: "progress"; text: string; at: number }
  | { type: "provider"; providerId?: string; providerName: string; model?: string }
  | { type: "tool"; name: string; status: ConversationTool["status"]; at: number };

function appendConversationStep(steps: ConversationStep[] | undefined, next: ConversationStep): ConversationStep[] | undefined {
  const text = next.text.trim().slice(0, 400);
  if (!text) return steps;
  const list = (steps || []).slice();
  const last = list[list.length - 1];
  if (next.kind === "progress" && last?.kind === "progress" && (text.startsWith(last.text) || last.text.startsWith(text))) {
    list[list.length - 1] = { kind: "progress", text, at: next.at };
    return list;
  }
  if (last && last.kind === next.kind && last.text === text) return list;
  list.push({ kind: next.kind, text, at: next.at });
  return list.slice(-24);
}

export function applyConversationActivity(run: ConversationRun, event: ConversationActivity): ConversationRun {
  if (event.type === 'usage') return { ...run, usage: { inputTokens: event.inputTokens, outputTokens: event.outputTokens, contextWindow: event.contextWindow, cachedInputTokens: event.cachedInputTokens, cacheWriteInputTokens: event.cacheWriteInputTokens } };
  if (event.type === 'context') return { ...run, context: { chars: event.chars, bytes: event.bytes, estimatedTokens: event.estimatedTokens, budget: event.budget } };
  if (event.type === "file") return { ...run, files: [...(run.files || []).filter(file => file.path !== event.file.path), event.file].slice(-8) };
  if (event.type === "provider") return { ...run, ...(event.providerId ? { providerId: event.providerId } : {}), providerName: event.providerName, model: event.model };
  if (event.type === "step") {
    const started = run.agentStarted || event.kind === "progress" || Boolean(event.started) || /开始|处理|生成|执行|启动|完成/.test(event.text);
    return { ...run, ...(started ? { agentStarted: true } : {}), steps: appendConversationStep(run.steps, { kind: event.kind, text: event.text, at: event.at }) };
  }
  if (event.type === "progress") {
    const text = event.text.slice(0, 400);
    return { ...run, agentStarted: true, progress: text, steps: appendConversationStep(run.steps, { kind: "progress", text, at: event.at }) };
  }
  const tools = run.tools.slice();
  const index = tools.findIndex(tool => tool.name === event.name && tool.status === "running");
  if (index >= 0) tools[index] = { ...tools[index], status: event.status, ...(event.status !== "running" ? { finishedAt: event.at } : {}) };
  else if (tools.length < 40) tools.push({ name: event.name, status: event.status, startedAt: event.at, ...(event.status !== "running" ? { finishedAt: event.at } : {}) });
  return { ...run, agentStarted: true, tools };
}
