// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createWorkspaceCheckpoint } from "./workspaceCheckpoint";
import { reviewWorkspaceSecurity } from "./code-security-review";
import { tryRepairSecurityCandidate } from "./security-candidate-repair";

const roots: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });
function setup() {
  const workspace = mkdtempSync(join(tmpdir(), "sp-dom-review-"));
  const store = mkdtempSync(join(tmpdir(), "sp-dom-checkpoint-"));
  roots.push(workspace, store);
  vi.stubEnv("SPECPILOT_CHECKPOINT_DIR", store);
  const { id } = createWorkspaceCheckpoint("p", workspace);
  const path = join(workspace, "preview.js");
  const source = "preview.innerHTML = input.value;\r\n";
  writeFileSync(path, source);
  const review = reviewWorkspaceSecurity("p", id, workspace);
  expect(review.status).toBe("failed");
  return { path, source, workspace, id, review };
}
it("repairs only the identified assignment and a new review checks the bytes on disk", () => {
  const f = setup();
  expect(tryRepairSecurityCandidate("p", f.id, f.workspace, f.review, ["preview.js"], undefined, ["备注按纯文本显示"])).toBe(true);
  expect(readFileSync(f.path, "utf8")).toBe("preview.textContent = input.value;\r\n");
  expect(reviewWorkspaceSecurity("p", f.id, f.workspace).status).toBe("passed");
});
it("preserves rich text, out-of-scope changes, cancelled tasks and newer user edits", () => {
  const f = setup();
  for (const intent of ["显示备注", "兼容纯文本和富文本", "不要按纯文本显示"]) {
    expect(tryRepairSecurityCandidate("p", f.id, f.workspace, f.review, [], undefined, [intent])).toBe(false);
  }
  expect(tryRepairSecurityCandidate("p", f.id, f.workspace, f.review, ["other.js"], undefined, ["纯文本"])).toBe(false);
  expect(tryRepairSecurityCandidate("p", f.id, f.workspace, f.review, [], AbortSignal.abort(), ["纯文本"])).toBe(false);
  expect(readFileSync(f.path, "utf8")).toBe(f.source);
  writeFileSync(f.path, f.source + "// saved concurrently\n");
  expect(tryRepairSecurityCandidate("p", f.id, f.workspace, f.review, [], undefined, ["纯文本"])).toBe(false);
  expect(readFileSync(f.path, "utf8")).toContain("saved concurrently");
});
