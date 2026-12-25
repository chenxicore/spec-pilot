import { describe, expect, it, vi } from "vitest";
import { AgentTaskDetailCache } from "./agentTaskDetailCache";

describe("AgentTaskDetailCache", () => {
  it("deduplicates concurrent loads and reuses a fresh task version", async () => {
    const cache = new AgentTaskDetailCache<{ value: number }>(30_000);
    let resolve!: (value: { value: number }) => void;
    const loader = vi.fn(() => new Promise<{ value: number }>((done) => { resolve = done; }));
    const first = cache.get("task:running:40", loader);
    const second = cache.get("task:running:40", loader);
    expect(second).toBe(first);
    expect(loader).toHaveBeenCalledTimes(1);
    resolve({ value: 1 });
    await expect(first).resolves.toEqual({ value: 1 });
    await expect(cache.get("task:running:40", loader)).resolves.toEqual({ value: 1 });
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("separates task versions and invalidates all versions after a mutation", async () => {
    const cache = new AgentTaskDetailCache<number>();
    await cache.get("task:running:40", async () => 40);
    await cache.get("task:running:50", async () => 50);
    expect(cache.peek("task:running:40")).toBe(40);
    expect(cache.peek("task:running:50")).toBe(50);
    cache.invalidateTask("task");
    expect(cache.peek("task:running:40")).toBeUndefined();
    expect(cache.peek("task:running:50")).toBeUndefined();
  });

  it("does not let an invalidated request repopulate the cache", async () => {
    const cache = new AgentTaskDetailCache<number>();
    let resolve!: (value: number) => void;
    const first = cache.get("task:running:40", () => new Promise<number>((done) => { resolve = done; }));
    cache.invalidateTask("task");
    const second = cache.get("task:running:40", async () => 2);
    await expect(second).resolves.toBe(2);
    resolve(1);
    await expect(first).resolves.toBe(1);
    expect(cache.peek("task:running:40")).toBe(2);
  });

  it("does not let clear allow an old request to repopulate the cache", async () => {
    const cache = new AgentTaskDetailCache<number>();
    let resolve!: (value: number) => void;
    const first = cache.get("task:running:40", () => new Promise<number>((done) => { resolve = done; }));
    cache.clear();
    resolve(1);
    await expect(first).resolves.toBe(1);
    expect(cache.peek("task:running:40")).toBeUndefined();
  });
});
