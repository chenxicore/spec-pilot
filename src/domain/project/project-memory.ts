import { z } from "zod";

export const memoryDeliverable = z.enum(["prd", "technical", "plan", "prototype", "task"]);
export const memoryScope = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("project") }),
  z.object({ kind: z.literal("deliverable"), id: memoryDeliverable, version: z.number().int().positive().optional(), page: z.string().trim().min(1).max(160).optional() })
]);
export type MemoryScope = z.infer<typeof memoryScope>;

export type ProjectDecision = {
  id: string;
  scope: MemoryScope;
  text: string;
  reason?: string;
  source: { id: string; quote: string };
  status: "active" | "superseded" | "revoked";
  invalidatedAt?: string;
  replacedBy?: string;
  revocationSource?: ProjectDecision["source"];
  createdAt: string;
};

export const memoryTarget = z.object({
  deliverableId: memoryDeliverable,
  version: z.number().int().positive().optional(),
  page: z.string().trim().min(1).max(160).optional()
}).strict();

export type MemoryMessage = {
  id: string;
  text: string;
  viewed?: z.infer<typeof memoryTarget>;
  previousReply?: string;
};

export type ProjectMemory = {
  version: number;
  decisions: ProjectDecision[];
  pending: Array<MemoryMessage & { attempts: number; retryAt?: number }>;
  failed?: number;
  acknowledgedFailures?: number;
  /** Replay boundary for text whose deleted decision is no longer available for filtering. */
  historyDeletedAt?: string;
  suppressSourceIdeaReplay?: boolean;
  processed?: string[];
};

const decisionFields = {
  scope: memoryScope,
  text: z.string().trim().min(1).max(300),
  reason: z.string().trim().min(1).max(220).optional(),
  quote: z.string().trim().min(1).max(500)
};
export const memoryChanges = z.object({
  operations: z.array(z.discriminatedUnion("op", [
    z.object({ op: z.literal("noop") }),
    z.object({ op: z.literal("add"), ...decisionFields }),
    z.object({ op: z.literal("supersede"), targetId: z.string(), ...decisionFields }),
    z.object({ op: z.literal("revoke"), targetId: z.string(), quote: decisionFields.quote })
  ])).max(8)
});
export type MemoryChanges = z.infer<typeof memoryChanges>;

export const activeProjectDecisions = (memory?: ProjectMemory) => memory?.decisions.filter(item => item.status === "active") ?? [];

function sameScope(left: MemoryScope, right: MemoryScope) {
  if (left.kind === "project" || right.kind === "project") return left.kind === right.kind;
  return left.id === right.id && left.version === right.version && left.page === right.page;
}

const temporaryRequest = /^(?:本轮|这次|这轮|本次|今天|先|for this turn\b|just this once\b)/iu;
const scopeCorrection = /只对|仅对|范围|适用|仅在|整个项目|全项目|生效|scope|appl(?:y|ies)/iu;

function requiredSourceText(message: string, quote: string) {
  const start = message.indexOf(quote);
  if (start < 0) return false;
  const prefix = message.slice(0, start);
  const preceding = prefix.split(/[。！？!?；;\n]/u).at(-1) ?? "";
  return !temporaryRequest.test((preceding + quote).trim()) && !/[？?]\s*$/u.test(quote);
}

export function applyMemoryChanges(memory: ProjectMemory, source: MemoryMessage, changes: MemoryChanges, newId: () => string) {
  const decisions = [...memory.decisions];
  const originalActive = new Set(activeProjectDecisions(memory).map(item => item.id));
  let reset = false;
  let changed = false;
  for (const operation of changes.operations) {
    if (operation.op === "noop" || !requiredSourceText(source.text, operation.quote)) continue;
    const targetIndex = "targetId" in operation ? decisions.findIndex(item => item.id === operation.targetId && originalActive.has(item.id) && item.status === "active") : -1;
    const target = decisions[targetIndex];
    if (operation.op !== "add" && !target) continue;
    if (operation.op !== "revoke") {
      // Scope-only edits can preserve the text of an existing user decision.
      // New decision text must itself be supported by the user's cited words.
      const preservesOldText = target?.text === operation.text && scopeCorrection.test(operation.quote);
      if (!operation.quote.includes(operation.text) && !preservesOldText) continue;
      if (operation.scope.kind === "deliverable" && operation.scope.page
          && !operation.quote.includes(operation.scope.page)) continue;
    }
    if (operation.op === "revoke") {
      decisions[targetIndex] = { ...target, status: "revoked", invalidatedAt: new Date().toISOString(), revocationSource: { id: source.id, quote: operation.quote } };
      changed = reset = true;
      continue;
    }
    const equivalent = decisions.find(item => item.status === "active" && sameScope(item.scope, operation.scope) && item.text === operation.text);
    if (equivalent && (!target || equivalent.id === target.id)) continue;
    const id = equivalent?.id ?? newId();
    if (target) {
      decisions[targetIndex] = { ...target, status: "superseded", invalidatedAt: new Date().toISOString(), replacedBy: id };
      reset = true;
    }
    if (!equivalent) decisions.push({ id, scope: operation.scope, text: operation.text, reason: operation.reason && source.text.includes(operation.reason) ? operation.reason : undefined, source: { id: source.id, quote: operation.quote }, status: "active", createdAt: new Date().toISOString() });
    changed = true;
  }
  return { decisions, changed, reset };
}

/** Skip clear continuations, standalone questions, and small one-off visual edits. */
export function shouldExtractProjectMemory(text: string) {
  const message = text.trim();
  if (/^[^。！？?!；;\n]+[？?]$/u.test(message)) return false;
  if (/^(?:继续(?:吧|做|执行|生成)?|接着做|下一步|停止(?:吧|执行)?|取消本轮|continue|go on|stop)[。！.!\s]*$/iu.test(message)) return false;
  if (/^(?:把|将)?(?:这个)?(?:按钮|文字|标题|背景|间距|字号|图标).{0,10}(?:一点|一些|些)[。！.!]?$/u.test(message)
      && !/[。！？?!；;，,\n]|以后|默认|始终|全局|统一|必须|规则|保留|只对/u.test(message.replace(/[。！.!]$/u, ""))) return false;
  return Boolean(message);
}
