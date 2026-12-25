// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentTask, Project } from "../domain/project/types";
import { emptyState } from "../server/stateStore";
import { createInitialAgentRunState } from "./provider-agent-state";
import { executeWithProvider } from "./provider-execution";
import * as readiness from "./provider-readiness";
import { secureCodingInstructions } from "./secure-coding-policy";

afterEach(() => vi.restoreAllMocks());

it.each(["maintenance", "repair-retry"] as const)("sends the policy on every embedded model turn for %s with a frozen workflow", async (scenario) => {
  const workspace = mkdtempSync(join(tmpdir(), "specpilot-policy-turns-"));
  const settings = emptyState().settings;
  const now = new Date().toISOString();
  const project: Project = { id: "policy", name: "工具", type: "library", summary: "格式化文本", scope: [], missing: [], materials: [], createdAt: now, workspacePath: workspace,
    analysis: { projectKind: "other", projectType: "library", coreLoop: [], summary: "格式化文本", users: [], scope: [], missing: [], questions: [], confidence: 1, source: { providerId: "test", providerName: "test", createdAt: now } } };
  const task: AgentTask = { id: "task", title: "修正输出", agent: "model", status: "running", detail: "", progress: 0,
    mode: "maintenance", runtimeRepair: scenario === "repair-retry",
    ...(scenario === "repair-retry" ? { runState: createInitialAgentRunState(), resumeFrom: "implementation" } : {}),
    workflow: { workflowId: "old", workflowVersion: 1, stageId: scenario === "repair-retry" ? "repair" : "implementation", skillName: "old-skill", skillVersion: 1, checksum: "frozen", capturedAt: now, instructions: "既有任务冻结说明", references: [] } };
  vi.spyOn(readiness, "resolveProvider").mockResolvedValue({ id: "embedded", name: "test", kind: "model", enabled: true, endpoint: "http://fixture.test/v1", model: "local", capabilities: ["implementation"], routeRole: "execution", routeReason: "test" });
  const fetch = vi.spyOn(globalThis, "fetch");
  fetch.mockResolvedValueOnce(Response.json({ choices: [{ message: { tool_calls: [{ id: "list", function: { name: "list_files", arguments: "{}" } }] } }] }));
  fetch.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "done" } }] }));
  try {
    // The fixture deliberately stops after reading. Capturing the next request checks
    // that the regenerated system message and tool history still carry the rules.
    await expect(executeWithProvider(project, task, settings)).resolves.toMatchObject({ runState: { status: "completed" } });
    expect(fetch).toHaveBeenCalledTimes(2);
    const policy = secureCodingInstructions();
    for (const [, init] of fetch.mock.calls) {
      const body = JSON.parse(String(init?.body)) as { messages: { role: string; content?: string }[] };
      const prompt = body.messages.find(message => message.role === "user")!.content!;
      expect(body.messages[0].role).toBe("system");
      expect(body.messages[0].content).toContain(policy);
      expect(body.messages.map(message => message.content).join("\n").split(policy)).toHaveLength(2);
      expect(prompt).toContain(task.workflow!.instructions);
    }
  } finally { rmSync(workspace, { recursive: true, force: true }); }
});
