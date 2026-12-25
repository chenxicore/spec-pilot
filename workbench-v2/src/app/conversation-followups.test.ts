import { describe, expect, it } from "vitest";
import { ConversationFollowups } from "./conversation-followups";

describe("conversation followup outbox", () => {
  it("serializes delivery, preserves repeated intentional messages and project isolation", () => {
    const queue = new ConversationFollowups();
    queue.enqueue("a", "继续"); queue.enqueue("a", "继续"); queue.enqueue("b", "另一项目");
    const first = queue.begin("a", { kind: "native", runId: "run-a" })!;
    expect(queue.begin("a", { kind: "replacement" })).toBeUndefined();
    expect(queue.get("a").items[1].id).not.toBe(first.id);
    queue.acknowledge("a", "late-other-id");
    expect(queue.get("a").items).toHaveLength(2);
    queue.acknowledge("a", first.id);
    expect(queue.begin("a", { kind: "native", runId: "run-a" })).toBeDefined();
    expect(queue.get("b").items[0].status).toBe("queued");
  });
  it("retains exact identity and original route after ambiguous ACK failure", () => {
    const queue = new ConversationFollowups(); queue.enqueue("a", "修正");
    const first = queue.begin("a", { kind: "replacement", runId: "old" })!;
    queue.fail("a", first.id, "connection lost");
    expect(queue.begin("a", { kind: "start" })).toBeUndefined();
    queue.resume("a");
    const retry = queue.begin("a", { kind: "start" })!;
    expect(retry.id).toBe(first.id); expect(retry.route).toEqual(first.route);
  });
  it("fences Stop even if later resumed; late ACK never drains a paused queue", () => {
    const queue = new ConversationFollowups(); queue.enqueue("a", "一"); queue.enqueue("a", "二");
    const first = queue.begin("a", { kind: "replacement", runId: "old" })!;
    queue.pause("a"); expect(queue.stopped("a", first)).toBe(true);
    queue.acknowledge("a", first.id);
    expect(queue.begin("a", { kind: "start" })).toBeUndefined();
    queue.resume("a"); expect(queue.stopped("a", first)).toBe(true);
    expect(queue.begin("a", { kind: "start" })?.message).toBe("二");
  });
  it("bounds memory, rejects empty/oversize messages and never removes an in-flight request", () => {
    const queue = new ConversationFollowups();
    expect(queue.enqueue("a", " ")).toBe(false); expect(queue.enqueue("a", "a".repeat(2001))).toBe(false);
    for (let i = 0; i < 20; i++) expect(queue.enqueue("a", `${i}`)).toBe(true);
    expect(queue.enqueue("a", "overflow")).toBe(false);
    const first = queue.begin("a", { kind: "start" })!;
    queue.remove("a", first.id); expect(queue.get("a").items).toHaveLength(20);
    queue.remove("a", queue.get("a").items[1].id); expect(queue.get("a").items).toHaveLength(19);
    queue.fail("a", first.id, "x".repeat(2000)); expect(queue.get("a").items[0].error).toHaveLength(1000);
  });
});
