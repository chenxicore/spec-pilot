import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { applyMemoryChanges, memoryChanges, type MemoryMessage, type ProjectMemory } from "../domain/project/project-memory";
import type { Project } from "../domain/project/types";
import { ProjectServiceError } from "./projectServiceHelpers";

type Ports = {
  get: (id: string) => Project | undefined;
  persist: (id: string) => void;
  isCurrent: () => boolean;
  extract: (project: Project, input: MemoryMessage, signal: AbortSignal) => Promise<unknown>;
};

const PROCESSED_WINDOW = 400;
const RETRY_DELAY_MS = 1500;
const EARLIER_MEMORY_WAIT_MS = 1200;

const emptyMemory = (): ProjectMemory => ({ version: 0, decisions: [], pending: [] });

export class ProjectMemoryService {
  private readonly queued = new Set<string>();
  private readonly running = new Set<string>();
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly ports: Ports) {}

  view(id: string) {
    const project = this.ports.get(id);
    if (!project) return;
    const cursor = project.memory?.failed ?? 0;
    return {
      version: project.memory?.version ?? 0,
      decisions: project.memory?.decisions ?? [],
      pending: project.memory?.pending.length ?? 0,
      failed: Math.max(0, cursor - (project.memory?.acknowledgedFailures ?? 0)),
      failureCursor: cursor
    };
  }

  accept(id: string, message: MemoryMessage) {
    if (!this.ports.isCurrent()) return;
    const project = this.ports.get(id);
    if (!project || project.role === "acceptance-fixture") return;
    const memory = project.memory || emptyMemory();
    if (memory.processed?.includes(message.id) || memory.pending.some(item => item.id === message.id) || memory.decisions.some(item => item.source.id === message.id)) return;
    this.commit(project, { ...memory, pending: [...memory.pending, { ...message, attempts: 0 }] });
    this.schedule(id);
  }

  resume(projects: Pick<Project, "id" | "memory">[]) {
    for (const project of projects) if (project.memory?.pending.length) this.schedule(project.id);
  }

  waitForEarlier(id: string, currentMessageId: string, signal?: AbortSignal) {
    const pending = this.ports.get(id)?.memory?.pending ?? [];
    const current = pending.findIndex(item => item.id === currentMessageId);
    const earlier = new Set((current < 0 ? pending : pending.slice(0, current)).map(item => item.id));
    if (earlier.size) return this.waitForMessages(id, earlier, signal);
  }

  private async waitForMessages(id: string, ids: ReadonlySet<string>, signal?: AbortSignal) {
    const deadline = Date.now() + EARLIER_MEMORY_WAIT_MS;
    while (this.ports.isCurrent() && this.ports.get(id)?.memory?.pending.some(item => ids.has(item.id))) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await delay(Math.min(remaining, 40), undefined, { signal });
    }
  }

  dismissFailures(id: string, cursor: number) {
    const project = this.ports.get(id);
    if (!project) return;
    const memory = project.memory;
    if (memory) {
      const acknowledged = Math.min(cursor, memory.failed ?? 0);
      if (acknowledged > (memory.acknowledgedFailures ?? 0)) {
        this.commit(project, { ...memory, acknowledgedFailures: acknowledged });
      }
    }
    return this.view(id);
  }

  remove(id: string, decisionId: string, action: "revoke" | "delete", version: number) {
    const project = this.ports.get(id);
    if (!project?.memory) return;
    const memory = project.memory;
    const decision = memory.decisions.find(item => item.id === decisionId);
    if (!decision) return;
    if (memory.version !== version) throw new ProjectServiceError("MEMORY_CONFLICT", "项目记忆已更新，请核对后重试");
    if (action === "revoke" && decision.status !== "active") return this.view(id);
    const decisions = action === "delete" ? memory.decisions.filter(item => item.id !== decisionId)
      : memory.decisions.map(item => item.id === decisionId ? { ...item, status: "revoked" as const, invalidatedAt: new Date().toISOString() } : item);
    const deletionBoundary = action === "delete" ? {
      historyDeletedAt: new Date().toISOString(),
      suppressSourceIdeaReplay: memory.suppressSourceIdeaReplay || [decision.text, decision.source.quote, decision.reason]
        .some(text => Boolean(text && project.sourceIdea?.includes(text)))
    } : {};
    this.commit(project, { ...memory, version: version + 1, decisions, ...deletionBoundary }, true);
    return this.view(id);
  }

  private commit(project: Project, memory: ProjectMemory, reset = false) {
    const old = project.memory;
    const resetAt = project.nativeWorkspaceThreadResetAt;
    project.memory = memory;
    if (reset) project.nativeWorkspaceThreadResetAt = new Date().toISOString();
    try { this.ports.persist(project.id); }
    catch (error) {
      project.memory = old;
      project.nativeWorkspaceThreadResetAt = resetAt;
      throw error;
    }
  }

  private schedule(id: string) {
    this.queued.add(id);
    queueMicrotask(() => this.pump());
  }

  private pump() {
    if (!this.ports.isCurrent()) return;
    for (const id of this.queued) {
      if (this.running.size >= 2) return;
      if (this.running.has(id)) continue;
      this.queued.delete(id);
      const retryAt = this.ports.get(id)?.memory?.pending[0]?.retryAt ?? 0;
      const wait = retryAt - Date.now();
      if (wait > 0) {
        if (!this.retryTimers.has(id)) {
          const timer = setTimeout(() => {
            this.retryTimers.delete(id);
            this.schedule(id);
          }, wait);
          this.retryTimers.set(id, timer);
          timer.unref();
        }
        continue;
      }
      this.running.add(id);
      void this.extractNext(id).catch(() => {
        // The durable inbox remains available for recovery if persistence failed.
      }).finally(() => { this.running.delete(id); this.pump(); });
    }
  }

  private async extractNext(id: string) {
    const project = this.ports.get(id);
    const memory = project?.memory;
    const message = memory?.pending[0];
    if (!project || !memory || !message) return;
    if (message.attempts >= 2) {
      this.finish(project, memory, message.id);
      return;
    }

    const attempt = { ...message, retryAt: undefined, attempts: message.attempts + 1 };
    this.commit(project, { ...memory, pending: [attempt, ...memory.pending.slice(1)] });
    let changes;
    try {
      changes = memoryChanges.parse(await this.ports.extract(project, message, AbortSignal.timeout(45_000)));
    } catch {
      // The latest snapshot is read below, including changes made while extracting.
    }
    if (!this.ports.isCurrent()) return;
    const current = this.ports.get(id);
    const latest = current?.memory;
    if (!current || !latest || latest.pending[0]?.id !== message.id) return;

    // A foreground edit invalidates just the result that was computed against
    // the old version. Queued messages will read the new active decisions.
    if (latest.version !== memory.version) {
      this.finish(current, latest, message.id);
    } else if (changes) {
      this.finish(current, latest, message.id, applyMemoryChanges(latest, message, changes, randomUUID));
    } else if (attempt.attempts >= 2) {
      this.finish(current, latest, message.id);
    } else {
      const retryAt = Date.now() + RETRY_DELAY_MS;
      this.commit(current, { ...latest, pending: [{ ...attempt, retryAt }, ...latest.pending.slice(1)] });
      this.schedule(id);
    }
  }

  private finish(project: Project, memory: ProjectMemory, messageId: string, result?: ReturnType<typeof applyMemoryChanges>) {
    this.commit(project, {
      ...memory,
      pending: memory.pending.slice(1),
      failed: (memory.failed ?? 0) + Number(!result),
      processed: [...(memory.processed ?? []), messageId].slice(-PROCESSED_WINDOW),
      decisions: result?.decisions ?? memory.decisions,
      version: memory.version + Number(Boolean(result?.changed))
    }, result?.reset);
    if (memory.pending.length > 1) this.schedule(project.id);
  }
}
