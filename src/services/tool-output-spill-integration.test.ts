// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { AgentProfile, AgentRunState, AgentTask, Project } from "../domain/project/types";
import { emptyState, StateStore } from "../server/stateStore";
import { ProjectService } from "./projectService";
import { ConversationRuns } from "../server/conversation-runs";
import { conversationIsTerminal } from "../server/conversation-run-store";
import { runEmbeddedModelAgent } from "./provider-agent-loop";
import { executeWithProvider } from "./provider-execution";
import { runPrototypeStudio } from "./provider-cli";
import * as readiness from "./provider-readiness";
import * as memory from "./provider-project-memory";
import { cleanToolOutput, createToolOutputSpill, spillIdentitySegment } from "./tool-output-spill";
import type { ModelMessage } from "./provider-model-client";
import { embeddedMcpTools } from "./provider-mcp-tools";
import { mcpConfigFingerprint } from "./mcpClient";

const roots: string[] = [], servers: Server[] = [], runs: ConversationRuns[] = [];
const secret = "test-configured-private-sentinel";
afterEach(async () => {
  for (const runner of runs.splice(0)) { runner.close(); }
  for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  vi.restoreAllMocks(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true }));
});
const rootDir = () => { const root = realpathSync(mkdtempSync(join(tmpdir(), "specpilot-1b-wire-"))); roots.push(root); return root; };
const invoke = (name: string, args: Record<string, unknown>, id: string = randomUUID()) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
async function until(check: () => boolean, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  while (!check()) { if (Date.now() >= deadline) throw new Error("Spill integration timed out"); await new Promise(resolve => setTimeout(resolve, 25)); }
}
async function modelHost(handler: (body: { messages: ModelMessage[]; tools: Array<{ function: { name: string } }> }) => Record<string, unknown>) {
  const errors: unknown[] = [], requests: Array<{ messages: ModelMessage[]; tools: Array<{ function: { name: string } }> }> = [];
  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")); requests.push(body);
      const message = handler(body); res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ choices: [{ message }] }));
    } catch (error) { errors.push(error); res.statusCode = 500; res.end('{"error":{"message":"fixture assertion failed"}}'); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve)); servers.push(server);
  const profile: AgentProfile = { id: "embedded", name: "Local HTTP fixture", kind: "model", enabled: true,
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, model: "fixture", capabilities: ["implementation"] };
  return { profile, requests, errors };
}
const toolsSinceAssistant = (messages: ModelMessage[]) => {
  let start = messages.length - 1; while (start >= 0 && messages[start].role === "tool") start--;
  return messages.slice(start + 1);
};
function pagingModel(first: ReturnType<typeof invoke>[]) {
  let started = false, initialInline = 0, pages = 0;
  const restored = new Map<string, string>(), initial = new Map<string, string>();
  const handler = (body: { messages: ModelMessage[]; tools: Array<{ function: { name: string } }> }) => {
    expect(body.tools.some(tool => tool.function.name === "read_tool_output")).toBe(true);
    if (!started) { started = true; return { tool_calls: first }; }
    const next: ReturnType<typeof invoke>[] = [];
    for (const message of toolsSinceAssistant(body.messages)) {
      const value = String(message.content);
      expect(value).not.toContain(secret);
      if (value.includes("受控句柄：")) {
        const handle = value.match(/spill_[a-f0-9]{32}/)![0];
        initial.set(message.tool_call_id!, value); initialInline += value.length;
        restored.set(handle, ""); next.push(invoke("read_tool_output", { handle, limit: 16000 }));
      } else {
        const page = JSON.parse(value); expect(page).not.toHaveProperty("error");
        expect(page.content).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u);
        expect(page.truncated).toBe(false); pages++;
        restored.set(page.handle, restored.get(page.handle)! + page.content);
        if (page.nextOffset !== null) next.push(invoke("read_tool_output", { handle: page.handle, offset: page.nextOffset, limit: 16000 }));
      }
    }
    return next.length ? { tool_calls: next } : { content: "完整分页核对通过" };
  };
  return { handler, restored, initial, metrics: () => ({ initialInline, pages }) };
}
function workspaceInputs(root: string, code = 0) {
  const workspace = join(root, "workspace"); mkdirSync(workspace);
  const fileText = "FILE_HEAD\n" + "文🙂".repeat(22000) + "\nFILE_MIDDLE\n" + secret + "\nFILE_TAIL";
  const stdout = "STDOUT_HEAD\n" + "stdout🙂".repeat(9500) + "\nSTDOUT_MIDDLE\n" + secret + "\nSTDOUT_TAIL";
  const stderr = "STDERR_HEAD\n" + "stderr".repeat(2200) + "\nSTDERR_TAIL";
  writeFileSync(join(workspace, "large.txt"), fileText);
  // Emit a configured credential in separate chunks, and both streams. The
  // subprocess count is observable without adding any model-side evidence tags.
  writeFileSync(join(workspace, "emit.cjs"), `const fs=require('fs');fs.appendFileSync('command-count.txt','1');process.stdout.write(${JSON.stringify(stdout.slice(0, stdout.indexOf(secret) + 6))});setTimeout(()=>{process.stdout.write(${JSON.stringify(stdout.slice(stdout.indexOf(secret) + 6))});process.stderr.write(${JSON.stringify(stderr)});process.exitCode=${code};},30);`);
  return { workspace, fileText, command: `退出码：${code}\nstdout:\n${stdout}\n\nstderr:\n${stderr}` };
}

it.each(["native", "implementation"] as const)("runs actual HTTP-model tools with full source capture and persistent paging: %s", async entry => {
  const root = rootDir(), input = workspaceInputs(root, entry === "implementation" ? 1 : 0);
  const paging = pagingModel([invoke("run_command", { command: "node emit.cjs" }, "command"), invoke("read_file", { path: "large.txt" }, "file")]);
  const host = await modelHost(paging.handler), settings = emptyState().settings;
  settings.agentProfiles = [host.profile]; settings.defaultProviderId = "embedded"; settings.modelApiKey = secret;
  const now = new Date().toISOString();
  const project = { id: "project_spill", name: "Spill", type: "library", summary: "分页核对", materials: [], scope: [], missing: [], createdAt: now,
    workspacePath: input.workspace, nativeWorkspace: true,
    analysis: { summary: "分页核对", coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, projectKind: "other", projectType: "library", source: { providerId: "fixture", providerName: "fixture", createdAt: now } } } as Project;
  let directory: string, states: AgentRunState[] = [];
  if (entry === "implementation") {
    const task = { id: "task_spill", title: "核对大输出", agent: "embedded", status: "running", detail: "", progress: 0, mode: "maintenance",
      allowedPaths: ["large.txt", "emit.cjs", "command-count.txt"], workflow: { workflowId: "frozen", workflowVersion: 1, stageId: "implementation", skillName: "test", skillVersion: 1, checksum: "frozen", capturedAt: now, instructions: "核对工具输出", references: [] } } as AgentTask;
    vi.spyOn(readiness, "resolveProvider").mockResolvedValue({ ...host.profile, routeRole: "execution", routeReason: "fixture" });
    await executeWithProvider(project, task, settings, undefined, undefined, undefined,
      { root: join(root, "processes"), onStart: () => {}, onProgress: () => {}, isCurrent: () => true }, state => states.push(state));
    directory = join(root, "processes", "task-spills", spillIdentitySegment(project.id), spillIdentitySegment(task.id));
    const ledger = states.at(-1)!.toolLedger;
    expect(ledger.find(row => row.toolName === "run_command")!.lastOutput).toMatch(/^退出码：1\n/);
    expect(ledger.some(row => row.toolName === "read_tool_output")).toBe(true);
    expect(ledger.filter(row => row.toolName !== "read_tool_output").every(row => row.lastOutput.length < 8000)).toBe(true);
    expect(JSON.stringify(states)).not.toContain(secret);
    expect(states.at(-1)!.plan.flatMap(step => step.evidence).some(evidence => evidence.startsWith("run_command"))).toBe(false);
  } else {
    const state = emptyState(); state.settings = settings; state.projects = [project];
    vi.spyOn(memory, "extractProjectDecisions").mockResolvedValue({ operations: [] });
    const store = new StateStore(join(root, "state.json")); store.write(state);
    const service = new ProjectService(store), runner = new ConversationRuns(service); runs.push(runner);
    const run = runner.start(project.id, { message: "核对命令与长文件", clientRequestId: randomUUID() });
    await until(() => conversationIsTerminal(runner.store.get(run.id)!.status));
    expect(runner.store.get(run.id), JSON.stringify(runner.store.get(run.id)?.error)).toMatchObject({ status: "completed" });
    directory = join(runner.store.directory(run.id), "spills");
    const processRecord = readFileSync(join(runner.store.get(run.id)!.process!.recordPath!, "record.json"), "utf8");
    expect(processRecord).not.toContain(secret); expect(processRecord).toContain("STDOUT_HEAD"); expect(processRecord).toContain("STDERR_TAIL");
  }
  expect(host.errors).toEqual([]); expect(paging.restored.size).toBe(2);
  const restored = [...paging.restored.values()];
  expect(restored).toContain(cleanToolOutput(input.fileText, [secret]).text);
  expect(restored).toContain(cleanToolOutput(input.command, [secret]).text);
  expect(readFileSync(join(input.workspace, "command-count.txt"), "utf8")).toBe("1");
  for (const file of readdirSync(directory)) expect(readFileSync(join(directory, file), "utf8")).not.toContain(secret);
  expect(readdirSync(input.workspace).sort()).toEqual(["command-count.txt", "emit.cjs", "large.txt"]);
  const metrics = { entry, sourceChars: input.command.length + input.fileText.length, ...paging.metrics(), artifacts: readdirSync(directory).length, commandExecutions: 1 };
  console.info("1B_WIRE_METRICS", JSON.stringify(metrics));
  if (process.env.SPECPILOT_1B_METRICS_DIR) writeFileSync(join(process.env.SPECPILOT_1B_METRICS_DIR, entry + ".json"), JSON.stringify(metrics, null, 2));
}, 60_000);

it("keeps temporary prototype execution bounded and redacted without creating a Spill directory", async () => {
  const root = rootDir(), input = workspaceInputs(root);
  let step = 0;
  const host = await modelHost(body => {
    expect(body.tools.some(tool => tool.function.name === "read_tool_output")).toBe(false);
    if (step++ === 0) return { tool_calls: [invoke("read_file", { path: "large.txt" })] };
    const value = String(body.messages.at(-1)!.content);
    expect(value).toContain("SPILL_NOT_CONFIGURED"); expect(value).not.toContain(secret); expect(value.length).toBeLessThan(8000);
    return { content: "完成" };
  });
  const settings = emptyState().settings; settings.modelApiKey = secret;
  await runPrototypeStudio(host.profile, settings, input.workspace, "核对", 10_000, 1);
  expect(host.errors).toEqual([]); expect(readdirSync(input.workspace).sort()).toEqual(["emit.cjs", "large.txt"]);
}, 20_000);

it("spills large directory and MCP results through the same projection without truncating MCP JSON first", async () => {
  const root = rootDir(), workspace = join(root, "workspace"); mkdirSync(workspace);
  for (let i = 0; i < 520; i++) writeFileSync(join(workspace, `file-${String(i).padStart(4, "0")}-long-name.txt`), "");
  const settings = emptyState().settings;
  const server = { id: "fixture", label: "fixture", transport: "stdio", enabled: true, command: "fixture", test: { status: "passed", configFingerprint: "", tools: [{ name: "lookup", inputSchema: { type: "object" } }] } } as NonNullable<typeof settings.mcpServers>[number];
  server.test!.configFingerprint = mcpConfigFingerprint(server); settings.mcpServers = [server];
  const text = "MCP_HEAD" + "data🙂".repeat(9000) + "MCP_TAIL";
  const execute = vi.fn().mockResolvedValue({ result: { text }, evidence: { id: "e", status: "passed", serverId: "fixture", toolName: "lookup" } });
  const mcp = { execute }, name = embeddedMcpTools(settings, mcp)[0].definition.function.name;
  const paging = pagingModel([invoke("list_files", {}), invoke(name, {})]);
  const host = await modelHost(paging.handler);
  const store = createToolOutputSpill({ directory: join(root, "spills"), workspace, projectId: "p", runId: "r" });
  const result = await runEmbeddedModelAgent(host.profile, settings, workspace, "查输出", undefined, undefined, [], { mode: "workspace-conversation", outputSpill: store, mcp, maxTurns: 32 });
  expect(host.errors).toEqual([]); expect(execute).toHaveBeenCalledTimes(1);
  const contents = [...paging.restored.values()];
  expect(contents.some(content => content.includes("file-0519-long-name.txt"))).toBe(true);
  expect(contents.some(content => JSON.parse(content.startsWith("{") ? content : "null")?.result?.text === text)).toBe(true);
  expect(result.runState.toolLedger.filter(row => row.toolName !== "read_tool_output").every(row => row.lastOutput.length < 8000)).toBe(true);
}, 30_000);

it("does not publish a late canceled or superseded tool result into Spill or the ledger", async () => {
  for (const kind of ["cancel", "owner"] as const) {
    const root = rootDir(), workspace = join(root, "workspace"); mkdirSync(workspace);
    const directory = join(root, "spills"), outputSpill = createToolOutputSpill({ directory, workspace, projectId: "p", runId: "r" });
    const controller = new AbortController(); let current = true;
    const host = await modelHost(() => ({ tool_calls: [invoke("run_command", { command: "pwd" })] }));
    const snapshots: AgentRunState[] = [];
    await expect(runEmbeddedModelAgent(host.profile, emptyState().settings, workspace, "核对", controller.signal, undefined, [], {
      outputSpill, isCurrent: () => current, onRunStateChange: state => snapshots.push(state),
      commandRunner: async () => { if (kind === "cancel") controller.abort(); else current = false; return { code: 0, stdout: "x".repeat(50000), stderr: "" }; }
    })).rejects.toMatchObject({ code: kind === "cancel" ? "AGENT_CANCELLED" : "AGENT_OWNER_CHANGED" });
    expect(existsSync(directory)).toBe(false); expect(snapshots.every(state => state.toolLedger.length === 0)).toBe(true);
  }
}, 20_000);

it("reports the physical file limit and rechecks expiry instead of replaying cached pages", async () => {
  const root = rootDir(), workspace = join(root, "workspace"); mkdirSync(workspace);
  writeFileSync(join(workspace, "oversized.txt"), Buffer.alloc(8 * 1024 * 1024 + 1));
  let now = Date.now();
  const outputSpill = createToolOutputSpill({ directory: join(root, "spills"), workspace, projectId: "p", runId: "r", ttlMs: 10, now: () => now });
  const handle = outputSpill.project("read_file", "x".repeat(16000)).match(/spill_[a-f0-9]{32}/)![0];
  let step = 0;
  const host = await modelHost(body => {
    if (step++ === 0) return { tool_calls: [invoke("read_file", { path: "oversized.txt" }), invoke("read_tool_output", { handle })] };
    if (step === 2) {
      const returned = toolsSinceAssistant(body.messages);
      expect(returned[0].content).toContain("8 MiB 物理读取上限"); expect(JSON.parse(String(returned[1].content))).not.toHaveProperty("error");
      now += 20; return { tool_calls: [invoke("read_tool_output", { handle })] };
    }
    expect(JSON.parse(String(body.messages.at(-1)!.content))).toMatchObject({ error: "SPILL_EXPIRED" });
    return { content: "核对通过" };
  });
  await runEmbeddedModelAgent(host.profile, emptyState().settings, workspace, "核对", undefined, undefined, [], { outputSpill });
  expect(host.errors).toEqual([]); expect(readdirSync(join(root, "spills"))).toHaveLength(1);
}, 20_000);
