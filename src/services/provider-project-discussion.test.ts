// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationActivity } from "../domain/project/conversation-run";
import type { Project } from "../domain/project/types";
import { emptyState } from "../server/stateStore";
import * as readiness from "./provider-readiness";
import * as cli from "./provider-cli";
import * as model from "./provider-model-client";
import { discussProject } from "./provider-project-discussion";

const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });
describe("shared file inputs across discussion providers", () => {
  it.each(["codex", "antigravity", "model"] as const)("sends actual file content to %s and only metadata to public events", async id => {
    const root = mkdtempSync(join(tmpdir(), "discussion-payload-")); roots.push(root);
    const path = join(root, "README.md"); writeFileSync(path, "# Four roles\nPlanner / Writer / Editor / Arbiter\nCONFIGURED_SECRET");
    const settings = emptyState().settings; settings.workspacePath = root; settings.modelApiKey = "CONFIGURED_SECRET";
    vi.spyOn(readiness, "resolveProvider").mockResolvedValue({ id: id === "model" ? "embedded" : id, name: id, kind: id === "model" ? "model" : "cli", enabled: true, capabilities: ["analysis"], routeRole: "thinking", routeReason: "test", command: "fixture" });
    const cliCall = vi.spyOn(cli, "runCli").mockResolvedValue({ code: 0, stdout: "Read the source", stderr: "" });
    const modelCall = vi.spyOn(model, "requestModel").mockResolvedValue({ content: "Read the source", toolCalls: [] });
    const events: ConversationActivity[] = [];
    const project = { id: "fixture", name: "Test", workspacePath: root, materials: [], analysis: {}, sourceIdea: "Reference /tmp/not-requested.md" } as unknown as Project;
    await discussProject({ project, deliverables: [], history: [], message: `比较 ${path} 和 missing.md` }, settings, new AbortController().signal, undefined, event => events.push(event));
    const prompt = id === "model" ? modelCall.mock.calls[0][2][1].content : cliCall.mock.calls[0][2];
    expect(prompt).toContain("Planner / Writer / Editor / Arbiter");
    expect(prompt).not.toContain("CONFIGURED_SECRET");
    expect(prompt).toContain("文件不存在");
    expect(prompt).toContain("不先给出谁更合理的确定结论");
    const sources = events.filter(event => event.type === "file");
    expect(sources).toHaveLength(2);
    expect(sources[0]).toMatchObject({ type: "file", file: { status: "read", path } });
    expect(JSON.stringify(sources)).not.toContain("Planner / Writer");
    expect(JSON.stringify(sources)).not.toContain("not-requested");
    expect(id === "model" ? cliCall : modelCall).not.toHaveBeenCalled();
  });
});
