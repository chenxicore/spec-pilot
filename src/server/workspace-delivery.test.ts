import * as draftProvider from "../services/provider-workspace-delivery-draft";
// @vitest-environment node
import express from "express";
import { createServer, type Server } from "node:http";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { StateStore, emptyState } from "./stateStore";
import { ProjectService } from "../services/projectService";
import { ConversationRuns } from "./conversation-runs";
import { captureWorkspaceTurn, recordWorkspaceBaseline } from "./workspace-turn-files";
import { registerWorkspaceDeliveryRoutes } from "./workspace-delivery-routes";
import { assertWorkspaceSourceRevision, readWorkspaceTaskSource } from "./workspace-task-source";
import { implementationPrompt } from "../services/provider-prompts";
import { implementationTaskContext, readTaskContextTool } from "../services/implementation-task-context";
import type { Project } from "../domain/project/types";
import type { WorkspaceAcceptanceScenario } from "../domain/project/workspace-acceptance";

const roots: string[] = [], servers: Server[] = [], coordinators: ConversationRuns[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  coordinators.splice(0).forEach(c => c.close());
  await Promise.all(servers.splice(0).map(s => new Promise<void>(resolve => { s.closeAllConnections(); s.close(() => resolve()); })));
  roots.splice(0).forEach(r => rmSync(r, { recursive: true, force: true }));
});
const html = `<!doctype html><meta name="viewport" content="width=device-width"><input id="name"><button id="save">保存</button><p id="result"></p>
<script>result.textContent=localStorage.getItem('saved')||'';save.onclick=()=>{localStorage.setItem('saved',document.querySelector('#name').value);result.textContent=document.querySelector('#name').value}</script>`;
const scenario: WorkspaceAcceptanceScenario = { name: "保存后刷新仍在", path: "index.html", steps: [
  { action: "fill", selector: "#name", value: "验收记录" }, { action: "click", selector: "#save" },
  { action: "text", selector: "#result", value: "验收记录" }, { action: "reload" },
  { action: "text", selector: "#result", value: "验收记录" }
]};
async function fixture(page = false, unrelated = 0) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "workspace-delivery-"))); roots.push(root);
  const ws = join(root, "workspace"); mkdirSync(ws);
  const state = emptyState();
  const project = { id: "p", name: "Fixture", type: "工具", summary: "", scope: [], missing: [], materials: [], createdAt: new Date().toISOString(),
    nativeWorkspace: true, workspacePath: ws, runtimeConfig: { workspacePath: ws, providerId: "codex", testCommand: "", buildCommand: "", typecheckCommand: "", lintCommand: "" },
    analysis: { deliveryProfile: { outcome: "plan", capabilities: [], outOfScope: ["支付接入"] }, projectKind: "other", summary: "", coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, projectType: "工具", source: { providerId: "fixture", providerName: "fixture", createdAt: new Date().toISOString() } } } as Project;
  state.projects = [project, { ...project, id: "other" }];
  const store = new StateStore(join(root, "state.json")); store.write(state);
  const service = new ProjectService(store), runs = new ConversationRuns(service); coordinators.push(runs);
  const run = runs.store.create({ projectId: "p", clientRequestId: randomUUID(), message: "生成", mode: "discussion", native: { root: ws, binding: "fixture" } });
  const directory = runs.store.directory(run.id);
  recordWorkspaceBaseline(directory, ws);
  writeFileSync(join(ws, page ? "index.html" : "plan.md"), page ? html : "# 冻结方案\n只修改 src");
  for (let i=0;i<unrelated;i++) writeFileSync(join(ws, `unused-${i}.js`), "// unrelated");
  const evidence = await captureWorkspaceTurn(directory, ws);
  const result = service.recoverDiscussion("p", { id: run.id, message: run.message, reply: "完成", source: { providerId: "fixture", providerName: "fixture", createdAt: run.createdAt }, run: { id: run.id, startedAt: Date.now(), tools: [] }, workspaceTurn: evidence });
  runs.store.commitResult(run.id, result);
  const app = express(); app.use(express.json());
  registerWorkspaceDeliveryRoutes(app, service, runs, () => false);
  const server = createServer(app); servers.push(server); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  const request = (body: unknown, suffix: string, id = "p") => fetch(base + "/api/projects/" + id + "/conversation/runs/" + run.id + "/" + suffix,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { root, ws, service, runs, directory, run, request };
}
it("freezes a selected source into the existing queue and rejects foreign, edited and reverted sources", async () => {
  const f = await fixture();
  const input = { path: "plan.md", title: "实现已确认方案", criteria: ["数据刷新后保留"], allowedPaths: ["src"], memoryVersion: 0 };
  expect((await f.request(input, "task", "other")).status).toBe(409);
  const response = await f.request(input, "task");
  expect(response.status).toBe(201);
  const first = await response.json();
  expect(await (await f.request(input, "task")).json()).toEqual(first);
  const task = f.service.agentStatus("p")!.tasks[0];
  expect(task.status).toBe("queued");
  expect(task.workspaceSource).toMatchObject({ runId: f.run.id, entry: "plan.md" });
  const files = readWorkspaceTaskSource(f.service.get("p")!, task, f.service.agentProcessRoot(), [], true);
  const context = implementationTaskContext(task, files);
  expect(JSON.parse(await readTaskContextTool(context.files).execute({ path: "workspace/plan.md" })).content).toBe("# 冻结方案\n只修改 src");
  writeFileSync(join(f.ws, "plan.md"), "外部修改");
  expect(() => readWorkspaceTaskSource(f.service.get("p")!, task, f.service.agentProcessRoot(), [], true)).toThrow("当前工作区不同");
  expect((await f.request(input, "task")).status).toBe(409);
  f.service.markWorkspaceTurnReverted("p", f.run.id);
  expect(() => assertWorkspaceSourceRevision(task, f.service.revisions("p"))).toThrow("已撤回");
  expect((await f.request(input, "task")).status).toBe(409);
});

it("hands HTML to implementation without plan-only or headless restrictions and retains browser criteria", async () => {
  const f = await fixture(true);
  const response = await f.request({ path: "index.html", title: "实现页面保存", criteria: ["浏览器验证保存后刷新仍可读取"], allowedPaths: ["src"], memoryVersion: 0 }, "task");
  expect(response.status).toBe(201);
  const task = f.service.agentStatus("p")!.tasks[0];
  expect(task.acceptanceEvidenceMatrix?.some(item => item.requiredEvidenceKinds.includes("browser"))).toBe(true);
  const files = readWorkspaceTaskSource(f.service.get("p")!, task, f.service.agentProcessRoot(), []);
  const prompt = implementationPrompt(f.service.get("p")!, task, undefined, implementationTaskContext(task, files).index);
  expect(prompt).toContain("workspace/index.html");
  expect(prompt).toContain("支付接入");
  expect(prompt).toContain("本轮用户已将所选工作区成果交接为开发任务");
  expect(prompt).not.toContain("这是无页面项目");
  expect(prompt).not.toContain("不创建实施任务");
  expect(prompt).not.toContain("本项目无 UI");
});

it("runs confirmed persistence checks in both viewports and reuses them on a later broken snapshot", async () => {
  const f = await fixture(true);
  const response = await f.request({ version: 0, scenarios: [scenario] }, "acceptance");
  const result = await response.json();
  expect(response.status).toBe(200);
  expect(result.revision.workspaceTurn.acceptance).toMatchObject({ version: 1, status: "passed", results: [{ viewport: "desktop", status: "passed" }, { viewport: "mobile", status: "passed" }] });
  expect((await f.request({ version: 0, scenarios: [scenario] }, "acceptance")).status).toBe(409);
  const next = join(f.root, "next"); recordWorkspaceBaseline(next, f.ws);
  writeFileSync(join(f.ws, "index.html"), html.replace("localStorage.setItem('saved',document.querySelector('#name').value);", ""));
  const evidence = await captureWorkspaceTurn(next, f.ws, undefined, false, [], f.service.get("p")!.workspaceAcceptance);
  expect(evidence.acceptance?.status).toBe("failed");
  expect(evidence.acceptance?.results.every(r => r.detail.includes("第 5 步"))).toBe(true);
  expect(evidence.previews.every(r => r.status === "passed")).toBe(true);
}, 30000);

it("rejects unsafe paths, missing assertions and credentials without saving an acceptance plan", async () => {
  const f = await fixture();
  for (const s of [{ ...scenario, path: "../index.html" }, { ...scenario, steps: [{ action: "click", selector: "#save" }] }]) {
    expect((await f.request({ version: 0, scenarios: [s] }, "acceptance")).status).toBe(400);
  }
  expect((await f.request({ path: "plan.md", title: "实现", criteria: ["test"], allowedPaths: ["../outside"], memoryVersion: 0 }, "task")).status).toBe(400);
  expect(f.service.get("p")!.workspaceAcceptance).toBeUndefined();
});

it("hands off one HTML with 210 unrelated assets without freezing the whole repository", async () => {
  const f = await fixture(true, 210);
  const response = await f.request({ path: "index.html", title: "实现保存", criteria: ["刷新后保留"], allowedPaths: ["index.html"], memoryVersion: 0 }, "task");
  expect(response.status).toBe(201);
  expect(f.service.agentStatus("p")!.tasks[0].workspaceSource?.paths).toEqual(["index.html"]);
});
it("drafts selected source without saving and rejects foreign or changed context", async () => {
  const f = await fixture();
  const draft = { kind: "task" as const, title: "实现", criteria: ["可验证结果"], allowedPaths: ["src"] };
  const generate = vi.spyOn(draftProvider, "draftWorkspaceDelivery").mockResolvedValue(draft);
  expect((await f.request({ kind: "task", path: "plan.md" }, "delivery-draft", "other")).status).toBe(409);
  expect(generate).not.toHaveBeenCalled();
  const response = await f.request({ kind: "task", path: "plan.md", goal: "只实现文档要求" }, "delivery-draft");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ draft, memoryVersion: 0, acceptanceVersion: 0 });
  expect(f.service.agentStatus("p")?.tasks ?? []).toEqual([]);
  expect(f.service.get("p")?.workspaceAcceptance).toBeUndefined();
  expect(generate.mock.calls[0][0].files.map(f => f.path)).toEqual(["plan.md"]);
  generate.mockImplementationOnce(async () => {
    f.service.saveWorkspaceAcceptance("p", 0, [scenario]);
    return draft;
  });
  expect((await f.request({ kind: "task", path: "plan.md" }, "delivery-draft")).status).toBe(409);
});
