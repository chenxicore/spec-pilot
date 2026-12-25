// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { emptyState } from "../server/stateStore";
import type { Project } from "../domain/project/types";
import * as readiness from "./provider-readiness";
import { draftWorkspaceDelivery } from "./provider-workspace-delivery-draft";
afterEach(() => vi.restoreAllMocks());
const project = { id: "a", name: "draft", materials: [] } as unknown as Project;
const task = { kind: "task", title: "实现保存", criteria: ["刷新后保留"], allowedPaths: ["src"] };
function prepare(value: unknown) {
  vi.spyOn(readiness, "resolveProvider").mockResolvedValue({ id: "embedded", name: "Fixture", kind: "model", enabled: true, model: "fixture", endpoint: "http://fixture.test/v1", capabilities: ["analysis"], routeRole: "thinking", routeReason: "fixture" });
  return vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] }));
}
const input = () => ({ project, settings: emptyState().settings, kind: "task" as const, path: "plan.md", files: [{ path: "plan.md", mimeType: "text/plain", content: Buffer.from("# 本次成果").toString("base64") }], signal: new AbortController().signal });
it("uses the selected source in a bounded no-tool model request and validates the draft", async () => {
  const fetch = prepare(task);
  expect(await draftWorkspaceDelivery(input())).toEqual(task);
  const body = JSON.parse(String(fetch.mock.calls[0][1]?.body));
  expect(body.tools ?? []).toEqual([]);
  expect(body.messages[1].content).toContain("# 本次成果");
  expect(body.messages[1].content).toContain("待分析资料");
});
it.each([{ ...task, allowedPaths: ["../outside"] }, { kind: "acceptance", scenarios: [] }, { ...task, title: "api_key=\"a-secret-for-test-1234567890\"" }])("rejects malformed, mismatched and sensitive output", async value => {
  prepare(value);
  await expect(draftWorkspaceDelivery(input())).rejects.toThrow();
});
