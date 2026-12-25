import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { AgentProcessHandle, ProjectRevision } from "../domain/project/types";
import { applyConversationActivity, type ConversationActivity, type ConversationRecovery, type ConversationRun } from "../domain/project/conversation-run";
import { createPublicEventJournal, createPublicEventReader } from "./process/public-event-journal.mjs";
import { publicWorkspaceRevision } from "../services/workspace-evidence-output";

export type ConversationRunStatus = "queued" | "running" | "canceling" | "completed" | "failed" | "canceled";
export type ConversationResult = { revision: ProjectRevision };
export type ConversationRunRecord = {
  id: string;
  clientRequestId: string;
  projectId: string;
  message: string;
  mode: "discussion";
  input?: import("../domain/project/conversation-input").ConversationInput;
  requestedInput?: import("../domain/project/conversation-input").ConversationInput;
  referenceRequestId?: string;
  branchId?: string;
  branchFromRunId?: string;
  memorySource?: boolean;
  memory?: ConversationRun["memory"];
  viewed?: import("../domain/project/project-memory").MemoryMessage["viewed"];
  status: ConversationRunStatus;
  createdAt: string;
  deadlineAt: string;
  finishedAt?: string;
  previousRunId?: string;
  acceptancePlan?: import("../domain/project/workspace-acceptance").WorkspaceAcceptancePlan;
  native?: { embedded?: boolean; steeringMessages?: Array<{ id: string; message: string; read?: boolean }>; root?: string; binding?: string; previous?: import("../domain/project/workspace-turn").WorkspaceThread; completed?: import("../domain/project/workspace-turn").WorkspaceThread;
    /** Prepared input, not delivery evidence. Never use this as a resume baseline. */
    pendingContext?: import("../domain/project/workspace-turn").WorkspaceContextBaseline };
  /** A steer replacement waits for this Run to reach a terminal state. */
  blockedByRunId?: string;
  replacesRunId?: string;
  retryOfRunId?: string;
  publicSnapshot?: { reply: string; run: ConversationRun };
  interruptedMessages?: string[];
  process?: AgentProcessHandle;
  provider?: Extract<ConversationActivity, { type: "provider" }>;
  error?: { code: string; message: string };
  result?: ConversationResult;
};
export type ConversationEventData =
  | { type: "status"; status: "sent" | "replying" | "canceling" }
  | ConversationActivity
  | { type: "delta"; text: string; replace?: boolean }
  | { type: "complete"; result: ConversationResult }
  | { type: "error"; code: string; message: string }
  | { type: "done" };
export type ConversationRunEvent = ConversationEventData & { sequence: number; at: number | string };
export const conversationIsTerminal = (status: ConversationRunStatus) => ["completed", "failed", "canceled"].includes(status);
const safeId = (value: string) => /^[a-f0-9-]{36}$/i.test(value);
function atomic(path: string, value: unknown) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
  renameSync(temporary, path);
}

/** The journal stores metadata; bounded, redacted public content is separate. */
export class ConversationRunStore {
  private readonly journals = new Map<string, ReturnType<typeof createPublicEventJournal>>();
  // Build lightweight indexes once. Full records and replay evidence stay on disk;
  // no automatic deletion: request deduplication must survive process restarts.
  private readonly readers = new Map<string, ReturnType<typeof createPublicEventReader>>();
  private reader(id: string) {
    let reader = this.readers.get(id);
    if (!reader) reader = createPublicEventReader(this.directory(id));
    this.readers.delete(id); this.readers.set(id, reader);
    if (this.readers.size > 16) this.readers.delete(this.readers.keys().next().value!);
    return reader;
  }
  private readonly projects = new Map<string, Set<string>>();
  private readonly requests = new Map<string, Map<string, string>>();
  private readonly latest = new Map<string, { id: string; createdAt: string }>();
  private readonly pending = new Map<string, string>();
  private readonly replacements = new Map<string, string>();
  private readonly retries = new Map<string, string>();
  private readonly activeProjects = new Map<string, string>();
  constructor(private readonly root: string, private readonly secrets: (id: string) => string[] = () => []) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    for (const id of readdirSync(root).filter(safeId)) { const record = this.get(id); if (record) this.index(record); }
  }
  private index(record: ConversationRunRecord) {
    if (record.replacesRunId) this.replacements.set(record.replacesRunId, record.id);
    if (record.retryOfRunId) this.retries.set(record.retryOfRunId, record.id);
    const ids = this.projects.get(record.projectId) || new Set<string>();
    ids.add(record.id); this.projects.set(record.projectId, ids);
    const requests = this.requests.get(record.projectId) || new Map<string, string>();
    requests.set(record.clientRequestId, record.id); this.requests.set(record.projectId, requests);
    const latest = this.latest.get(record.projectId);
    if (!latest || record.createdAt > latest.createdAt) this.latest.set(record.projectId, { id: record.id, createdAt: record.createdAt });
    if (!conversationIsTerminal(record.status)) {
      this.pending.set(record.id, record.projectId);
      const activeId = this.activeProjects.get(record.projectId);
      const active = activeId ? this.get(activeId) : undefined;
      if (!active || active.id === record.id || record.createdAt >= active.createdAt) this.activeProjects.set(record.projectId, record.id);
    }
    else {
      this.pending.delete(record.id);
      if (this.activeProjects.get(record.projectId) === record.id) {
        this.activeProjects.delete(record.projectId);
        const next = [...this.pending].filter(([, projectId]) => projectId === record.projectId).map(([id]) => this.get(id)!).filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
        if (next) this.activeProjects.set(record.projectId, next.id);
      }
    }
  }
  replacementForRun(id: string) { const next = this.replacements.get(id); return next ? this.get(next) : undefined; }
  retryForRun(id: string) { const next = this.retries.get(id); return next ? this.get(next) : undefined; }
  findRequest(projectId: string, clientRequestId: string) {
    const id = this.requests.get(projectId)?.get(clientRequestId); return id ? this.get(id) : undefined;
  }
  activeForProject(projectId: string) {
    const id = this.activeProjects.get(projectId); return id ? this.get(id) : undefined;
  }
  latestForProject(projectId: string) { const id = this.latest.get(projectId)?.id; return id ? this.get(id) : undefined; }
  pendingRuns() { return [...this.pending.keys()].flatMap(id => { const run = this.get(id); return run ? [run] : []; }); }
  listProject(projectId: string) { return [...(this.projects.get(projectId) || [])].flatMap(id => { const run = this.get(id); return run ? [run] : []; }); }
  directory(id: string) { if (!safeId(id)) throw new Error("Invalid conversation run identity"); return join(this.root, id); }
  get(id: string): ConversationRunRecord | undefined {
    if (!safeId(id)) return undefined;
    try {
      const value = JSON.parse(readFileSync(join(this.directory(id), "record.json"), "utf8")) as ConversationRunRecord;
      return value.id === id && typeof value.projectId === "string" && typeof value.message === "string" && typeof value.clientRequestId === "string" && Number.isFinite(Date.parse(value.createdAt)) && ["queued", "running", "canceling", "completed", "failed", "canceled"].includes(value.status) ? value : undefined;
    } catch { return undefined; }
  }
  list() { return [...this.projects.keys()].flatMap(id => this.listProject(id)); }
  create(input: Pick<ConversationRunRecord, "clientRequestId" | "projectId" | "message" | "mode" | "viewed" | "memorySource" | "acceptancePlan"> & { input?: ConversationRunRecord["input"]; requestedInput?: ConversationRunRecord["input"]; referenceRequestId?: string; branchId?: string; branchFromRunId?: string; native?: ConversationRunRecord["native"]; previousRunId?: string; blockedByRunId?: string; replacesRunId?: string; retryOfRunId?: string; interruptedMessages?: string[] }) {
    const id = randomUUID();
    mkdirSync(this.directory(id), { mode: 0o700 });
    const previousAt = Date.parse(this.latest.get(input.projectId)?.createdAt || "") || 0;
    const record: ConversationRunRecord = { ...input, id, status: "queued", createdAt: new Date(Math.max(Date.now(), previousAt + 1)).toISOString(), deadlineAt: new Date(Date.now() + (input.native ? 12 * 60_000 : 120_000)).toISOString() };
    atomic(join(this.directory(id), "record.json"), record);
    this.index(record);
    this.latest.set(record.projectId, { id: record.id, createdAt: record.createdAt });
    return record;
  }
  update(id: string, patch: Partial<Omit<ConversationRunRecord, "id" | "projectId" | "clientRequestId">>) {
    const current = this.get(id);
    if (!current || conversationIsTerminal(current.status)) return current;
    const next = { ...current, ...patch };
    atomic(join(this.directory(id), "record.json"), next);
    this.index(next);
    return next;
  }
  commitResult(id: string, result: ConversationResult) {
    const current = this.get(id);
    if (!current || current.status === "canceled" || current.status === "canceling") return current;
    const native = current.native && { ...current.native };
    if (native) {
      if (native.completed && native.pendingContext) native.completed = { ...native.completed, contextBaseline: native.pendingContext };
      delete native.pendingContext;
    }
    const next: ConversationRunRecord = { ...current, ...(native ? { native } : {}), status: "completed", result, error: undefined, finishedAt: current.finishedAt || new Date().toISOString() };
    atomic(join(this.directory(id), "record.json"), next); this.index(next); return next;
  }
  append(id: string, event: ConversationEventData) {
    let journal = this.journals.get(id);
    if (!journal) { journal = createPublicEventJournal(this.directory(id), this.secrets(id)); this.journals.set(id, journal); }
    return journal.append(event) as ConversationRunEvent;
  }
  release(id: string) { this.journals.delete(id); }
  publicSnapshot(record: ConversationRunRecord) {
    let reply = "";
    let run: ConversationRun = { id: record.id, interruptedMessages: record.interruptedMessages, startedAt: Date.parse(record.createdAt), finishedAt: record.finishedAt ? Date.parse(record.finishedAt) : undefined, tools: [], ...(record.memory ? { memory: record.memory } : {}) };
    if (record.provider) run = applyConversationActivity(run, record.provider);
    // Only the bounded, redacted public journal is replayed, never raw process output.
    try {
      for (const event of this.readEvents(record.id, 0, true)) {
        if (event.type === "delta") reply = (event.replace ? event.text : reply + event.text).slice(0, 8000);
        if (event.type === "usage" || event.type === "context" || event.type === "file" || event.type === "provider" || event.type === "step" || event.type === "progress" || event.type === "tool") run = applyConversationActivity(run, event);
      }
    } catch { /* A damaged journal must not hide the durable terminal outcome. */ }
    return { reply, run };
  }
  recoveryHistory(projectId: string, before?: string) {
    const cursor = before ? this.get(before) : undefined;
    const records = this.listProject(projectId).filter(run => (run.status === "failed" || run.status === "canceled") && !this.replacementForRun(run.id) && !this.retryForRun(run.id))
      .filter(run => !before || cursor?.projectId === projectId && run.createdAt < cursor.createdAt)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const page = records.slice(0, 20);
    const items: ConversationRecovery[] = page.map(record => ({ runId: record.id, message: record.message, status: record.status as "failed" | "canceled", createdAt: record.createdAt, finishedAt: record.finishedAt, error: record.error, ...(record.publicSnapshot || this.publicSnapshot(record)) }));
    return { items, nextCursor: page.length < records.length ? page.at(-1)?.id : undefined };
  }
  readEvents(id: string, after = 0, compact = false) {
    if (!safeId(id) || !existsSync(this.directory(id))) return [];
    const record = this.get(id);
    let events: ConversationRunEvent[] = [], hasComplete = false, hasError = false, hasDone = false;
    try {
      const reader = this.reader(id);
      events = reader.read<ConversationRunEvent>(after, { compact });
      hasComplete = reader.has("complete"); hasError = reader.has("error"); hasDone = reader.has("done");
    }
    catch (error) { if (!record || !conversationIsTerminal(record.status) || !record.error && !record.result) throw error; }
    const redactEvidence = (values: ConversationRunEvent[]) => {
      if (!values.some(event => event.type === "complete" && event.result.revision.workspaceTurn)) return values;
      const secrets = this.secrets(id);
      return values.map(event => event.type === "complete"
        ? { ...event, result: { ...event.result, revision: publicWorkspaceRevision(event.result.revision.workspaceTurn && record?.result?.revision.id === event.result.revision.id
            ? { ...event.result.revision, workspaceTurn: { ...event.result.revision.workspaceTurn!, acceptance: record.result.revision.workspaceTurn?.acceptance } }
            : event.result.revision, secrets) } }
        : event);
    };
    if (!record || !conversationIsTerminal(record.status)) return redactEvidence(events);
    // Terminal record and result are authoritative even if the journal is valid
    // but stops before complete/error/done (crash or failed append).
    const at = record.finishedAt || record.createdAt;
    const terminal: ConversationRunEvent[] = [];
    if (record.result) events = events.filter(event => event.type !== "error");
    const hasOutcome = record.status === "completed" ? hasComplete : hasError;
    if (record.result && !hasComplete) terminal.push({ type: "complete", result: record.result, sequence: Number.MAX_SAFE_INTEGER - 1, at });
    else if (record.error && !hasError) terminal.push({ type: "error", ...record.error, sequence: Number.MAX_SAFE_INTEGER - 1, at });
    if (!hasDone || !hasOutcome) terminal.push({ type: "done", sequence: Number.MAX_SAFE_INTEGER, at });
    // A cursor after the stored terminal event must not produce a second copy.
    // Inspect terminal presence independently from the requested replay slice.
    if (hasDone && hasOutcome) return redactEvidence(events);
    if (!hasOutcome) events = events.filter(event => event.type !== "done");
    return redactEvidence([...events, ...terminal.filter(event => event.sequence > after)]);
  }
}
