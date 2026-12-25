import { useState, useSyncExternalStore } from "react";

export type FollowupRoute = { kind: "native" | "replacement" | "start"; runId?: string };
export type ConversationFollowup = {
  id: string; message: string; status: "queued" | "sending" | "failed";
  route?: FollowupRoute; epoch?: number; error?: string;
};
type ProjectQueue = { items: ConversationFollowup[]; paused: boolean; epoch: number };
const empty: ProjectQueue = { items: [], paused: false, epoch: 0 };

/** Page-local outbox, not another inference scheduler. Only one unacknowledged
 * delivery per project; retries keep the exact identity AND original target.
 * Durable accepted runs remain owned by the existing server coordinator. */
export class ConversationFollowups {
  private state: Record<string, ProjectQueue> = {};
  private listeners = new Set<() => void>();
  snapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  get(projectId: string) { return this.state[projectId] || empty; }
  private update(projectId: string, value: ProjectQueue) {
    this.state = { ...this.state, [projectId]: value };
    this.listeners.forEach(listener => listener());
  }
  enqueue(projectId: string, message: string) {
    const current = this.get(projectId);
    if (!message.trim() || message.length > 2000 || current.items.length >= 20) return false;
    this.update(projectId, { ...current, items: [...current.items, { id: crypto.randomUUID(), message: message.trim(), status: "queued" }] });
    return true;
  }
  begin(projectId: string, route: FollowupRoute) {
    const current = this.get(projectId), head = current.items[0];
    if (current.paused || head?.status !== "queued") return;
    const item: ConversationFollowup = { ...head, route: head.route || route, epoch: current.epoch, status: "sending" };
    this.update(projectId, { ...current, items: [item, ...current.items.slice(1)] });
    return item;
  }
  stopped(projectId: string, item: ConversationFollowup) { return this.get(projectId).epoch !== item.epoch; }
  acknowledge(projectId: string, id: string) {
    const current = this.get(projectId);
    if (current.items[0]?.id !== id) return;
    this.update(projectId, { ...current, items: current.items.slice(1) });
  }
  fail(projectId: string, id: string, error: string) {
    const current = this.get(projectId);
    if (current.items[0]?.id !== id) return;
    this.update(projectId, { ...current, paused: true, items: [{ ...current.items[0], status: "failed", error: error.slice(0, 1000) }, ...current.items.slice(1)] });
  }
  pause(projectId: string) {
    const current = this.get(projectId);
    this.update(projectId, { ...current, paused: true, epoch: current.epoch + 1 });
  }
  resume(projectId: string) {
    const current = this.get(projectId);
    this.update(projectId, { ...current, paused: false, items: current.items.map(item => item.status === "failed" ? { ...item, status: "queued", error: undefined } : item) });
  }
  remove(projectId: string, id: string) {
    const current = this.get(projectId);
    this.update(projectId, { ...current, items: current.items.filter(item => item.id !== id || item.status === "sending") });
  }
}

export function useConversationFollowups() {
  const [outbox] = useState(() => new ConversationFollowups());
  const queues = useSyncExternalStore(outbox.subscribe, outbox.snapshot);
  return { outbox, queues };
}
