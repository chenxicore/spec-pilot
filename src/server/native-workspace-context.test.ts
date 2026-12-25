// @vitest-environment node
import { afterEach, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareWorkspaceContext, workspaceContextDigest as digest, validWorkspaceContextBaseline } from "./native-workspace-context";
import { ConversationRunStore } from "./conversation-run-store";

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));
const image = { id: digest("material-a"), digest: digest("image-a"), path: "/run/references/a.png", names: ["a.png", "设计图"] };
const input = { sections: [{ id: "rules", text: "规则" }, { id: "checks", text: "npm test" }], images: [image], message: "继续", supportsImages: true };

it("initializes fully, deduplicates only complete compatible baselines and explicitly clears a segment", () => {
  const first = prepareWorkspaceContext(input);
  expect(first.prompt).toContain("规则"); expect(first.imagePaths).toEqual([image.path]);
  const next = prepareWorkspaceContext({ ...input, previous: first.baseline });
  expect(next.prompt).toBe(""); expect(next.imagePaths).toEqual([]);
  expect(next.baseline).toEqual(first.baseline);
  const cleared = prepareWorkspaceContext({ ...input, previous: first.baseline, sections: [{ id: "rules", text: "规则" }, { id: "checks", text: "" }] });
  expect(cleared.prompt).toContain("本段已清空"); expect(cleared.prompt).not.toContain("npm test");
  for (const previous of [undefined, { version: 0 }, { ...first.baseline, images: null }, { ...first.baseline, sections: {} }]) {
    const result = prepareWorkspaceContext({ ...input, previous: previous as typeof first.baseline });
    expect(result.prompt).toBe(first.prompt); expect(result.imagePaths).toEqual(first.imagePaths);
  }
  expect(validWorkspaceContextBaseline({ ...first.baseline, images: { path: "raw-content" } })).toBe(false);
});

it("selects changed, added or named images and retains only current delivery identities", () => {
  const first = prepareWorkspaceContext(input);
  const run = (message: string, images = [image]) => prepareWorkspaceContext({ ...input, previous: first.baseline, message, images });
  expect(run("看看 A.PNG").imagePaths).toEqual([image.path]);
  expect(run("调整设计图").imagePaths).toEqual([image.path]);
  expect(run("继续", [{ ...image, path: "/new-run/references/a.png" }]).imagePaths).toEqual([]);
  expect(run("继续", [{ ...image, digest: digest("changed") }]).imagePaths).toEqual([image.path]);
  expect(run("继续", [image, { ...image, id: digest("b"), path: "/run/b.png" }]).imagePaths).toEqual(["/run/b.png"]);
  expect(run("继续", []).baseline.images).toEqual({});
  const unsupported = prepareWorkspaceContext({ ...input, supportsImages: false });
  expect(unsupported.imagePaths).toEqual([]); expect(unsupported.baseline.images).toEqual({});
});

it("promotes prepared delivery only in the completed atomic record and preserves it after reopen", () => {
  const root = mkdtempSync(join(tmpdir(), "specpilot-1a-store-")); roots.push(root);
  const store = new ConversationRunStore(root);
  const baseline = prepareWorkspaceContext(input).baseline;
  const create = () => store.create({ projectId: "p", clientRequestId: crypto.randomUUID(), message: "run", mode: "discussion", native: {} });
  const pending = { binding: "b", pendingContext: baseline, completed: { binding: "b", threadId: "t" } };
  const run = create(); store.update(run.id, { status: "running", native: pending });
  expect(store.get(run.id)?.native?.completed?.contextBaseline).toBeUndefined();
  const result = { revision: { id: "conversation_" + run.id, projectId: "p", createdAt: run.createdAt, request: "run", affectedDeliverables: [] } };
  const reopened = new ConversationRunStore(root);
  reopened.commitResult(run.id, result);
  expect(new ConversationRunStore(root).get(run.id)).toMatchObject({ status: "completed", native: { completed: { contextBaseline: baseline } } });
  expect(reopened.get(run.id)?.native?.pendingContext).toBeUndefined();
  for (const status of ["failed", "canceled", "canceling"] as const) {
    const failed = create(); store.update(failed.id, { status, native: pending });
    expect(new ConversationRunStore(root).get(failed.id)?.native?.completed?.contextBaseline).toBeUndefined();
    if (status !== "failed") {
      store.commitResult(failed.id, result);
      expect(store.get(failed.id)?.status).toBe(status);
    }
  }
});
