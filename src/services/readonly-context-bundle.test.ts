// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { createReadonlyContextBundle, requestReadonlyModel } from "./readonly-context-bundle";
import * as model from "./provider-model-client";
import { emptyState } from "../server/stateStore";
import type { AgentProfile } from "../domain/project/types";
const profile: AgentProfile = { id: "embedded", name: "fixture", kind: "model", enabled: true, capabilities: ["analysis"] };
afterEach(() => vi.restoreAllMocks());
it("retains short source text and freezes full large text with exact-key Unicode paging", async () => {
  const bundle = createReadonlyContextBundle(), short = bundle.entry("local", "Four roles");
  expect(short).toMatchObject({ content: "Four roles", truncated: false });
  const source = "HEAD" + "文🙂".repeat(16000) + "TAIL_FACT";
  const entry = bundle.entry("materials", source);
  expect(entry.content.length).toBeLessThanOrEqual(200); expect(entry.truncated).toBe(true); expect(entry.totalChars).toBe(source.length);
  let restored = "", offset: number | null = 0;
  while (offset !== null) {
    const page = JSON.parse(await bundle.tool.execute({ path: entry.contextPath, offset, limit: 7999 }));
    expect(page).not.toHaveProperty("error"); expect(page.content).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u);
    restored += page.content; offset = page.nextOffset;
  }
  expect(restored).toBe(source); expect(bundle.files.get(entry.contextPath)!.content()).toBe(source);
  const lots = createReadonlyContextBundle();
  const items = Array.from({ length: 40 }, () => lots.entry("materials", "x".repeat(1500)));
  expect(items.reduce((n, item) => n + item.content.length, 0)).toBeLessThanOrEqual(10_000);
  expect(items.at(-1)?.totalChars).toBe(1500);
});
it("rejects non-index paths, malformed pages and cross-bundle keys", async () => {
  const bundle = createReadonlyContextBundle(), item = bundle.entry("local", "🙂abc");
  for (const path of ["../local/1.txt", "/etc/passwd", "local/../local/1.txt", "materials/other.txt"]) {
    expect(JSON.parse(await bundle.tool.execute({ path }))).toHaveProperty("error");
  }
  for (const args of [{ offset: -1 }, { offset: 1 }, { offset: 999 }, { offset: 0.5 }, { limit: 0 }, { limit: 16001 }, { projectId: "other" }]) {
    expect(JSON.parse(await bundle.tool.execute({ path: item.contextPath, ...args }))).toHaveProperty("error");
  }
  expect(JSON.parse(await createReadonlyContextBundle().tool.execute({ path: item.contextPath }))).toHaveProperty("error");
  expect(() => bundle.entry("../workspace", "x")).toThrow();
  expect(() => bundle.entry("local", "x".repeat(2 * 1024 * 1024 + 1))).toThrow();
});
it("uses shared credential filtering for snapshots, previews, metadata and pages", async () => {
  const secret = "configured-private-sentinel", token = "sk-" + "a".repeat(40);
  const bundle = createReadonlyContextBundle([secret]);
  const source = "x".repeat(10000) + secret + "\n" + token + "\n-----BEGIN PRIVATE KEY-----\nprivate-body\n-----END PRIVATE KEY-----";
  const entry = bundle.entry("skills", source);
  const surfaces = [JSON.stringify(entry), bundle.files.get(entry.contextPath)!.content(), await bundle.tool.execute({ path: entry.contextPath, limit: 16000 }), JSON.stringify(bundle.sanitize({ name: secret, reason: token }))];
  for (const surface of surfaces) for (const value of [secret, token, "private-body", "BEGIN PRIVATE KEY"]) expect(surface).not.toContain(value);
});
it("allows exactly one read-only tool, reads before answering, and avoids an extra request for a direct answer", async () => {
  const bundle = createReadonlyContextBundle(), entry = bundle.entry("local", "x".repeat(22000) + "TAIL");
  const calls = vi.spyOn(model, "requestModel").mockResolvedValueOnce({ content: "", toolCalls: [{ id: "read", name: "read_context", arguments: JSON.stringify({ path: entry.contextPath, offset: 16000 }) }] }).mockResolvedValueOnce({ content: "TAIL", toolCalls: [] });
  const result = await requestReadonlyModel({ profile, settings: emptyState().settings, prompt: "inspect", bundle });
  expect(result).toBe("TAIL"); expect(calls).toHaveBeenCalledTimes(2);
  expect(calls.mock.calls[0][3]?.map(tool => tool.function.name)).toEqual(["read_context"]);
  expect(JSON.stringify(calls.mock.calls[1][2])).toContain("TAIL");
  calls.mockResolvedValueOnce({ content: '{"action":"reply","text":"direct"}', toolCalls: [] });
  const count = calls.mock.calls.length;
  await requestReadonlyModel({ profile, settings: emptyState().settings, prompt: "short", bundle, json: true, images: ["data:image/png;base64,eA=="] });
  expect(calls.mock.calls.length - count).toBe(1); expect(calls.mock.calls.at(-1)![2][1].content).toEqual(expect.arrayContaining([{ type: "image_url", image_url: { url: "data:image/png;base64,eA==" } }]));
});
it("bounds tool rounds and rejects write/command calls without executing them", async () => {
  const bundle = createReadonlyContextBundle(), entry = bundle.entry("local", "source");
  const call = vi.spyOn(model, "requestModel").mockResolvedValue({ content: "", toolCalls: [{ id: "read", name: "read_context", arguments: JSON.stringify({ path: entry.contextPath }) }] });
  await expect(requestReadonlyModel({ profile, settings: emptyState().settings, prompt: "read", bundle })).rejects.toMatchObject({ code: "READONLY_TOOL_LIMIT" });
  expect(call).toHaveBeenCalledTimes(9);
  call.mockResolvedValue({ content: "", toolCalls: [{ id: "write", name: "write_file", arguments: "{}" }] });
  await expect(requestReadonlyModel({ profile, settings: emptyState().settings, prompt: "read", bundle })).rejects.toMatchObject({ code: "READONLY_TOOL_FORBIDDEN" });
});
it("honors caller cancellation and a single deadline without publishing late output", async () => {
  const bundle = createReadonlyContextBundle(), controller = new AbortController(), delta = vi.fn();
  const calls = vi.spyOn(model, "requestModel").mockImplementation(async (_p, _s, _m, _t, signal) => {
    await new Promise<void>(resolve => signal!.addEventListener("abort", () => resolve(), { once: true }));
    return { content: "late", toolCalls: [] };
  });
  const pending = requestReadonlyModel({ profile, settings: emptyState().settings, prompt: "read", bundle, signal: controller.signal, onDelta: delta });
  controller.abort(); await expect(pending).rejects.toMatchObject({ code: "AGENT_CANCELLED" });
  await expect(requestReadonlyModel({ profile, settings: emptyState().settings, prompt: "read", bundle, timeoutMs: 10, onDelta: delta })).rejects.toMatchObject({ code: "MODEL_TIMEOUT" });
  expect(delta).not.toHaveBeenCalled(); expect(calls).toHaveBeenCalledTimes(2);
});
