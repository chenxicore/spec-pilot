import { createServer as createHttpServer } from "node:http";
// Host-owned browser acceptance for the workspace-to-task workflow.
// Runs an isolated Bridge, deterministic HTTP model fixture and real Chromium; no commercial model or real project writes.
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { StateStore, emptyState } from "../src/server/stateStore";
import { ProjectService } from "../src/services/projectService";
import { ConversationRunStore } from "../src/server/conversation-run-store";
import { captureWorkspaceTurn, recordWorkspaceBaseline } from "../src/server/workspace-turn-files";
import { createServer } from "../src/server/index";
import type { Project } from "../src/domain/project/types";

const root = realpathSync(mkdtempSync(join(tmpdir(), "specpilot-delivery-ui-")));
const workspace = join(root, "workspace"); mkdirSync(workspace);
const state = emptyState();
state.projects = [{ id: "delivery-fixture", name: "工作区交接验收", type: "工具", summary: "独立验收", scope: [], missing: [], materials: [], createdAt: new Date().toISOString(),
  nativeWorkspace: true, workspacePath: workspace,
  runtimeConfig: { workspacePath: workspace, providerId: "codex", testCommand: "", buildCommand: "", lintCommand: "", typecheckCommand: "" },
  workspaceAcceptance: { version: 0, scenarios: [{ name: "保存并刷新回读", path: "index.html", steps: [
    { action: "fill", label: "名称输入框", selector: "#name", value: "验收记录" }, { action: "click", label: "保存按钮", selector: "#save" },
    { action: "text", label: "保存结果", selector: "#result", value: "验收记录" }, { action: "reload" }, { action: "text", label: "保存结果", selector: "#result", value: "验收记录" }
  ] }] },
  analysis: { projectKind: "other", projectType: "工具", summary: "", coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, source: { providerId: "fixture", providerName: "fixture", createdAt: "" } }
} as Project];
const scenarios = structuredClone(state.projects[0].workspaceAcceptance!.scenarios);
state.projects[0].workspaceAcceptance = undefined;
let draftCalls = 0;
const model = createHttpServer(async (req, res) => {
  let body = ""; for await (const chunk of req) body += chunk;
  const payload = JSON.parse(body), prompt = payload.messages.map((m: { content: unknown }) => String(m.content)).join("\n");
  const isDraft = prompt.includes("起草待用户确认的交接 JSON");
  const tool = payload.tools?.find((t: { function: { name: string } }) => t.function.name.startsWith("mcp_"));
  let message: unknown;
  if (isDraft) {
    draftCalls++;
    message = { content: JSON.stringify(prompt.includes('"kind":"task"') ? { kind: "task", title: "接通记录持久化", criteria: ["保存后刷新仍可读取", "空名称不保存"], allowedPaths: ["src", "tests"] } : { kind: "acceptance", scenarios }) };
  } else if (prompt.includes("只提取本条项目用户消息")) message = { content: '{"operations":[]}' };
  else message = tool && !payload.messages.some((m: { role: string }) => m.role === "tool")
    ? { tool_calls: [{ id: "browser-mcp", function: { name: tool.function.name, arguments: '{"key":"browser-exact-args"}' } }] }
    : { content: "外部工具查询已完成" };
  res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ choices: [{ message }] }));
}).listen(0, "127.0.0.1");
await new Promise<void>(resolve => model.once("listening", resolve));
state.settings.defaultProviderId = "embedded";
state.settings.agentProfiles = [{ id: "embedded", name: "HTTP Fixture", kind: "model", enabled: true, endpoint: "http://127.0.0.1:" + (model.address() as { port: number }).port + "/v1", model: "fixture", capabilities: ["analysis", "planning", "implementation"] }];
state.settings.agentRouting = { thinking: { providerId: "embedded" }, execution: { providerId: "embedded" }, review: { providerId: "embedded" } };
state.projects[0].runtimeConfig!.providerId = "embedded";
const trace = join(root, "mcp-trace.jsonl"), mcpScript = join(root, "mcp.cjs");
writeFileSync(mcpScript, `const fs=require('node:fs');require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const r=JSON.parse(line);fs.appendFileSync(process.argv[2],line+'\\n');if(r.id===undefined)return;const result=r.method==='initialize'?{protocolVersion:'2025-06-18'}:r.method==='tools/list'?{tools:[{name:'lookup',inputSchema:{type:'object',properties:{key:{type:'string'}},required:['key']}}]}:{content:[{type:'text',text:'confirmed result'}]};process.stdout.write(JSON.stringify({id:r.id,result})+'\\n');});`);
state.settings.mcpServers = [{ id: "fixture", label: "Fixture lookup", transport: "stdio", enabled: true, command: process.execPath, args: [mcpScript, trace] }];
state.projects[0].mcpAllowedServerIds = ["fixture"];
const store = new StateStore(join(root, "state.json")); store.write(state);
const service = new ProjectService(store);
assert.equal((await service.testMcpServer("fixture"))?.test?.status, "passed");
const runs = new ConversationRunStore(join(service.agentProcessRoot(), "conversations"));
const run = runs.create({ projectId: "delivery-fixture", clientRequestId: randomUUID(), message: "生成记录表单", mode: "discussion", native: { root: workspace, binding: "fixture" } });
recordWorkspaceBaseline(runs.directory(run.id), workspace);
writeFileSync(join(workspace, "index.html"), `<!doctype html><html lang="zh"><meta name="viewport" content="width=device-width"><title>记录表单</title><style>body{font:16px sans-serif;margin:24px}input,button{padding:12px;max-width:100%;box-sizing:border-box}main{max-width:600px;margin:auto}</style><main><h1>记录表单</h1><label>名称 <input id="name"></label><button id="save">保存</button><p id="result"></p></main><script>result.textContent=localStorage.getItem('saved')||'';save.onclick=()=>{localStorage.setItem('saved',document.querySelector('#name').value);result.textContent=document.querySelector('#name').value}</script></html>`);
const evidence = await captureWorkspaceTurn(runs.directory(run.id), workspace);
const result = service.recoverDiscussion("delivery-fixture", { id: run.id, message: run.message, reply: "记录表单已生成。", source: { providerId: "fixture", providerName: "fixture", createdAt: run.createdAt }, run: { id: run.id, startedAt: Date.now(), tools: [] }, workspaceTurn: evidence });
runs.commitResult(run.id, result);
process.env.NODE_ENV = "production";
const server = createServer(service).listen(0, "127.0.0.1");
await new Promise<void>(resolve => server.once("listening", resolve));
const url = "http://127.0.0.1:" + (server.address() as { port: number }).port;
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(10000);
  await page.goto(url + "/#/project?project=delivery-fixture&stage=delivery&tab=overview");
  await page.getByRole("button", { name: "业务验收", exact: true }).click();
  await page.getByLabel("验收目标", { exact: true }).waitFor();
  await page.waitForFunction(() => (document.querySelector('input[id$="name"]') as HTMLInputElement)?.value === "保存并刷新回读");
  assert.equal(service.get("delivery-fixture")!.workspaceAcceptance, undefined);
  await page.getByRole("button", { name: "保存并验收", exact: true }).click();
  await page.getByText("业务验收 · 通过", { exact: true }).waitFor({ timeout: 30000 });
  await page.reload();
  await page.getByText("业务验收 · 通过", { exact: true }).waitFor();
  await page.getByRole("button", { name: "交接为开发任务", exact: true }).click();
  await page.waitForFunction(() => (document.querySelector('input[id$="title"]') as HTMLInputElement)?.value === "接通记录持久化");
  assert.equal(service.agentStatus("delivery-fixture")?.tasks.length ?? 0, 0);
  await page.getByLabel("要实现什么", { exact: true }).fill("接通记录持久化");
  await page.getByLabel("验收标准（每行一条）", { exact: true }).fill("保存后刷新仍可读取\n空名称不保存");
  await page.getByLabel("允许修改的相对路径（每行一个文件或目录）", { exact: true }).fill("src\ntests");
  await page.getByRole("button", { name: "创建任务", exact: true }).click();
  await page.getByText("已创建任务：接通记录持久化", { exact: true }).waitFor();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.screenshot({ path: join(root, "workspace-delivery.png"), fullPage: true });
  const tasks = service.agentStatus("delivery-fixture")!.tasks;
  assert.equal(tasks.length, 1); assert.equal(tasks[0].status, "queued");
  assert.equal(tasks[0].workspaceSource?.runId, run.id);
  assert.equal(service.get("delivery-fixture")!.workspaceAcceptance?.version, 1);
  await page.getByRole("button", { name: "查看任务", exact: true }).click();
  await page.getByText("接通记录持久化", { exact: true }).first().waitFor();
  assert.equal(draftCalls, 2);
  await page.goto(url + "/#/project?project=delivery-fixture&stage=delivery&tab=overview");
  await page.getByLabel("继续修改项目", { exact: true }).fill("请调用外部工具查询");
  await page.getByRole("button", { name: "发送项目消息", exact: true }).click();
  await page.getByLabel("Agent 工具调用确认").waitFor({ timeout: 15000 });
  assert(!readFileSync(trace, "utf8").includes("tools/call"));
  assert(await page.getByText(/browser-exact-args/).isVisible());
  await page.screenshot({ path: join(root, "native-mcp-confirmation.png"), fullPage: true });
  await page.getByRole("button", { name: "确认 Agent 调用", exact: true }).click();
  if (await page.getByRole("button", { name: "再次确认 Agent 调用", exact: true }).count()) await page.getByRole("button", { name: "再次确认 Agent 调用", exact: true }).click();
  await page.getByText("外部工具查询已完成", { exact: true }).waitFor({ timeout: 15000 });
  assert.equal(readFileSync(trace, "utf8").match(/tools\/call/g)?.length, 1);
  console.log("PASS Agent drafts without saving, reviewed checks, reload persistence, frozen task queue, task navigation, native MCP visible approval and exactly-once real stdio execution");
  console.log("Evidence", root);
} catch (error) {
  const page = browser.contexts()[0]?.pages()[0];
  if (page) { await page.screenshot({ path: join(root, "failure.png"), fullPage: true }); console.log((await page.locator("body").innerText()).slice(-2500)); }
  throw error;
} finally {
  await browser.close(); server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve()));
}
