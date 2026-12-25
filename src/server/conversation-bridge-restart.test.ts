// @vitest-environment node
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import type { Project } from "../domain/project/types";
import { getDefaultProfiles } from "../services/provider-adapters";
import { emptyState, StateStore } from "./stateStore";

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check: () => boolean, timeout = 12_000) { const end = Date.now() + timeout; while (!check()) { if (Date.now() >= end) throw new Error("runtime condition timed out"); await wait(25); } }

it.each(["exec", "app-server"])("continues %s across a real SIGKILL of the Bridge and cancels another Run over HTTP", async transport => {
  const root = mkdtempSync(join(tmpdir(), "specpilot-bridge-restart-"));
  const children: ChildProcess[] = [];
  const command = join(root, "fixture-agent");
  writeFileSync(command, `#!${process.execPath}\nif(process.argv[2]==='app-server'){process.stderr.write('unrecognized subcommand app-server');process.exit(2);}
if(!process.argv.includes('--json')){console.log('fixture');process.exit(0)}
    const fs=require('fs');
    const input=fs.readFileSync(0,'utf8');
    if(input.includes('只提取本条项目用户消息')){console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'{"operations":[]}'}}));process.exit(0);}
    fs.appendFileSync(${JSON.stringify(join(root, "invocations"))},'run\\n');fs.writeFileSync(${JSON.stringify(join(root, "provider-pid"))},String(process.pid));
    const emit=e=>console.log(JSON.stringify(e));emit({type:'turn.started'});
    emit({type:'item.started',item:{type:'mcp_tool_call',server:'docs',tool:'inspect',arguments:{secret:'PRIVATE_ARGS'}}});
    setTimeout(()=>{emit({type:'item.completed',item:{type:'agent_message',text:'跨 Bridge 重启完成'}});emit({type:'turn.completed'});},5000);`);
  if (transport === "app-server") {
    writeFileSync(command, `#!${process.execPath}\nimport(${JSON.stringify(resolve('src/server/process/fixtures/codex-app-server.mjs'))});`);
    writeFileSync(join(root, "fixture-behavior.json"), JSON.stringify({ delay: 5000, text: "跨 Bridge 重启完成" }));
  }
  chmodSync(command, 0o700);
  const project = { id: "project_restart", name: "运行恢复夹具", type: "工具", summary: "隔离夹具", materials: [], scope: [], missing: [], createdAt: new Date().toISOString(), workspacePath: root, runtimeConfig: { providerId: "codex", workspacePath: root, testCommand: "", buildCommand: "", lintCommand: "", typecheckCommand: "" }, analysis: { summary: "隔离夹具", users: [], coreLoop: [], scope: [], missing: [], questions: [], confidence: 1, projectKind: "web-app", projectType: "工具", source: { providerId: "test", providerName: "Fixture", createdAt: new Date().toISOString() } } } as Project;
  const state = emptyState(); state.projects = [project]; state.settings.defaultProviderId = "codex"; state.settings.workspacePath = root;
  state.settings.agentProfiles = getDefaultProfiles().map(profile => ({ ...profile, enabled: profile.id === "codex", command }));
  const statePath = join(root, "state.json"); new StateStore(statePath).write(state);
  const worker = join(root, "bridge.mts");
  writeFileSync(worker, `import {createServer} from ${JSON.stringify(resolve("src/server/index.ts"))};import {ProjectService} from ${JSON.stringify(resolve("src/services/projectService.ts"))};import {StateStore} from ${JSON.stringify(resolve("src/server/stateStore.ts"))};const app=createServer(new ProjectService(new StateStore(${JSON.stringify(statePath)})));const server=app.listen(0,'127.0.0.1',()=>process.send?.({port:server.address().port}));`);
  async function bridge() {
    const child = spawn(process.execPath, ["--import", "tsx", worker], { cwd: process.cwd(), env: { ...process.env, NODE_ENV: "test" }, stdio: ["ignore", "pipe", "pipe", "ipc"] });
    children.push(child);
    let diagnostic = ""; child.stderr!.on("data", value => { diagnostic += value.toString(); });
    const port = await new Promise<number>((resolvePort, reject) => {
      const timer = setTimeout(() => reject(new Error("Bridge start timeout: " + diagnostic.slice(-500))), 10_000);
      child.once("message", value => { clearTimeout(timer); resolvePort((value as { port: number }).port); });
      child.once("exit", () => { clearTimeout(timer); reject(new Error("Bridge exited: " + diagnostic.slice(-500))); });
    });
    return { child, url: `http://127.0.0.1:${port}` };
  }
  const post = async (url: string, path: string, input = {}) => fetch(url + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
  let currentUrl: string | undefined, currentRun: string | undefined;
  try {
    const first = await bridge();
    const started = await post(first.url, "/api/projects/project_restart/conversation/runs", { message: "继续", clientRequestId: "runtime-bridge-kill" });
    expect(started.status).toBe(202); currentRun = (await started.json() as { runId: string }).runId;
    await until(() => existsSync(join(root, transport === "exec" ? "invocations" : "inferences.ndjson")));
    const subscription = await fetch(`${first.url}/api/conversation/runs/${currentRun}/events?after=0`);
    const reader = subscription.body!.getReader();
    const initial = new TextDecoder().decode((await reader.read()).value);
    const cursor = Math.max(...[...initial.matchAll(/^id: (\d+)$/gm)].map(match => Number(match[1])));
    await reader.cancel();
    first.child.kill("SIGKILL"); await new Promise(resolveExit => first.child.once("exit", resolveExit));
    const next = await bridge(); currentUrl = next.url;
    const remaining = await (await fetch(`${next.url}/api/conversation/runs/${currentRun}/events?after=${cursor}`)).text();
    expect(remaining).toContain("跨 Bridge 重启完成"); expect(remaining).not.toContain("PRIVATE_ARGS");
    expect(readFileSync(join(root, transport === "exec" ? "invocations" : "inferences.ndjson"), "utf8").trim().split("\n")).toHaveLength(1);
    const revisionResponse = await fetch(`${next.url}/api/projects/project_restart/revisions`);
    const revisions = (await revisionResponse.json() as { revisions: Array<{ reply: string }> }).revisions;
    expect(revisions).toHaveLength(1); expect(revisions[0].reply).toBe("跨 Bridge 重启完成");
    const second = await post(next.url, "/api/projects/project_restart/conversation/runs", { message: "停止", clientRequestId: "runtime-bridge-stop" });
    currentRun = (await second.json() as { runId: string }).runId;
    await until(() => readFileSync(join(root, transport === "exec" ? "invocations" : "inferences.ndjson"), "utf8").trim().split("\n").length === 2);
    expect((await post(next.url, `/api/conversation/runs/${currentRun}/cancel`)).status).toBe(200);
    const canceled = await (await fetch(`${next.url}/api/conversation/runs/${currentRun}/events?after=0`)).text();
    expect(canceled).toContain('"code":"AGENT_CANCELLED"');
    const providerPid = Number(readFileSync(join(root, "provider-pid"), "utf8"));
    expect(() => process.kill(providerPid, 0)).toThrow();
    const final = await (await fetch(`${next.url}/api/projects/project_restart/revisions`)).json() as { revisions: unknown[] };
    expect(final.revisions).toHaveLength(1);
    // A persisted steer must survive a real Bridge kill during the handoff.
    const third = await post(next.url, "/api/projects/project_restart/conversation/runs", { message: "被引导的问题", clientRequestId: "runtime-steer-old" });
    const oldRunId = (await third.json() as {runId:string}).runId;
    currentRun = oldRunId;
    await until(() => readFileSync(join(root, transport === "exec" ? "invocations" : "inferences.ndjson"), "utf8").trim().split("\n").length === 3);
    const steerInput = {message:"切换到新的方向",clientRequestId:"runtime-steer-new"};
    const steer = await post(next.url, `/api/conversation/runs/${oldRunId}/steer`, steerInput);
    expect(steer.status).toBe(202);
    const replacement = await steer.json() as {runId:string};
    currentRun = replacement.runId;
    next.child.kill("SIGKILL"); await new Promise(resolveExit=>next.child.once("exit",resolveExit));
    const recovered = await bridge(); currentUrl = recovered.url;
    const duplicate = await post(recovered.url, `/api/conversation/runs/${oldRunId}/steer`, steerInput);
    expect(duplicate.status).toBe(202); expect(await duplicate.json()).toMatchObject({runId:replacement.runId});
    const steeredEvents = await (await fetch(`${recovered.url}/api/conversation/runs/${replacement.runId}/events?after=0`)).text();
    expect(steeredEvents).toContain('"type":"complete"');
    expect(readFileSync(join(root, transport === "exec" ? "invocations" : "inferences.ndjson"), "utf8").trim().split("\n")).toHaveLength(4);
    const afterSteer = await (await fetch(`${recovered.url}/api/projects/project_restart/revisions`)).json() as {revisions:Array<{request:string}>};
    expect(afterSteer.revisions).toHaveLength(2);
    expect(afterSteer.revisions[0].request).toBe(steerInput.message);
    const oldRecord=JSON.parse(readFileSync(join(root,'agent-processes','conversations',oldRunId,'record.json'),'utf8'));
    const newRecord=JSON.parse(readFileSync(join(root,'agent-processes','conversations',replacement.runId,'record.json'),'utf8'));
    const oldProcess=JSON.parse(readFileSync(join(oldRecord.process.recordPath,'record.json'),'utf8'));
    const newProcess=JSON.parse(readFileSync(join(newRecord.process.recordPath,'record.json'),'utf8'));
    expect(oldRecord.status).toBe('canceled'); expect(oldProcess.status).toBe('exited');
    expect(Date.parse(newProcess.startedAt)).toBeGreaterThanOrEqual(Date.parse(oldProcess.finishedAt));
    currentRun = undefined;
  } finally {
    if (currentUrl && currentRun) await post(currentUrl, `/api/conversation/runs/${currentRun}/cancel`).catch(() => undefined);
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await wait(300);
    // Detached supervisors are bounded by their own deadline; request cleanup even after a failed assertion.
    const processDirectory = join(root, "agent-processes");
    if (existsSync(processDirectory)) {
      const { readdirSync } = await import("node:fs");
      for (const name of readdirSync(processDirectory).filter(value => /^[a-f0-9-]{36}$/.test(value))) writeFileSync(join(processDirectory, name, "cancel"), name);
    }
    await wait(2200); rmSync(root, { recursive: true, force: true });
  }
}, 45_000);

it("marks an HTTP-model turn interrupted after Bridge SIGKILL and reaps its durable tool before preserving files", async () => {
  const { createServer: httpServer } = await import("node:http");
  const { mkdirSync, realpathSync } = await import("node:fs");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "specpilot-model-restart-")));
  const workspace = join(root, "workspace"); mkdirSync(workspace);
  const children: ChildProcess[] = [];
  let modelCalls = 0;
  const model = httpServer(async (req, res) => {
    let body = ""; for await (const data of req) body += data;
    const input = JSON.parse(body);
    if (input.tools?.length) modelCalls++;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ choices: [{ message: input.tools?.length ? { tool_calls: [{ id: "command-1", type: "function", function: {
      name: "run_command", arguments: JSON.stringify({ command: 'node -e "require(\'fs\').writeFileSync(\'partial.txt\',\'partial\');require(\'fs\').writeFileSync(\'child.pid\',String(process.pid));setInterval(()=>{},1000)"' })
    } }] } : { content: '{"operations":[]}' } }] }));
  });
  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
  const state = emptyState();
  state.projects = [{ id: "model", name: "Model", type: "工具", summary: "", materials: [], scope: [], missing: [], createdAt: new Date().toISOString(), nativeWorkspace: true,
    workspacePath: workspace, runtimeConfig: { workspacePath: workspace, providerId: "embedded", testCommand: "", buildCommand: "", lintCommand: "", typecheckCommand: "" },
    analysis: { projectKind: "other", projectType: "工具", summary: "", coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, source: { providerId: "fixture", providerName: "fixture", createdAt: "" } }
  } as Project];
  state.settings.defaultProviderId = "embedded";
  state.settings.agentProfiles = [{ id: "embedded", name: "Local fixture", enabled: true, kind: "model", endpoint: "http://127.0.0.1:" + (model.address() as { port: number }).port + "/v1", model: "fixture", capabilities: ["analysis"] }];
  const statePath = join(root, "state.json"); new StateStore(statePath).write(state);
  const worker = join(root, "bridge.mts");
  writeFileSync(worker, `import {createServer} from ${JSON.stringify(resolve("src/server/index.ts"))};import {ProjectService} from ${JSON.stringify(resolve("src/services/projectService.ts"))};import {StateStore} from ${JSON.stringify(resolve("src/server/stateStore.ts"))};const app=createServer(new ProjectService(new StateStore(${JSON.stringify(statePath)})));const server=app.listen(0,'127.0.0.1',()=>process.send?.({port:server.address().port}));`);
  async function bridge() {
    const child = spawn(process.execPath, ["--import", "tsx", worker], { cwd: process.cwd(), env: { ...process.env, NODE_ENV: "test" }, stdio: ["ignore", "pipe", "pipe", "ipc"] });
    children.push(child);
    let diagnostic = ""; child.stderr!.on("data", chunk => diagnostic += String(chunk));
    const port = await new Promise<number>((resolvePort, reject) => {
      const timer = setTimeout(() => reject(new Error("Bridge timeout " + diagnostic.slice(-500))), 12000);
      child.once("message", data => { clearTimeout(timer); resolvePort((data as { port: number }).port); });
      child.once("exit", () => { clearTimeout(timer); reject(new Error(diagnostic.slice(-500))); });
    });
    return { child, url: "http://127.0.0.1:" + port };
  }
  try {
    const first = await bridge();
    const response = await fetch(first.url + "/api/projects/model/conversation/runs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: "请执行工作区测试命令，可以吗？", clientRequestId: "model-crash-request" }) });
    expect(response.status).toBe(202);
    const started = await response.json();
    await until(() => existsSync(join(workspace, "child.pid")), 12000);
    const pid = Number(readFileSync(join(workspace, "child.pid"), "utf8"));
    first.child.kill("SIGKILL");
    await new Promise<void>(done => first.child.once("exit", () => done()));
    const next = await bridge();
    let final: { status?: string; error?: { code: string } } = {};
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const data = await (await fetch(next.url + "/api/conversation/runs/" + started.runId)).json();
      final = data;
      if (["failed", "canceled"].includes(final.status || "")) break;
      await wait(100);
    }
    expect(final).toMatchObject({ status: "failed", error: { code: "DISCUSSION_INTERRUPTED" } });
    expect(() => process.kill(pid, 0)).toThrow();
    expect(modelCalls).toBe(1);
    const revisions = await (await fetch(next.url + "/api/projects/model/revisions")).json();
    expect(revisions.revisions[0]).toMatchObject({ workspaceTurn: { incomplete: true, files: expect.arrayContaining([expect.objectContaining({ path: "partial.txt" })]) } });
  } finally {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    if (existsSync(join(workspace, "child.pid"))) {
      const pid = Number(readFileSync(join(workspace, "child.pid"), "utf8"));
      try { process.kill(pid, "SIGKILL"); } catch { /* fixture already reaped */ }
    }
    model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve()));
    // Give the fixture supervisors their exit callback before removing records.
    await wait(250);
    rmSync(root, { recursive: true, force: true });
  }
}, 45000);
