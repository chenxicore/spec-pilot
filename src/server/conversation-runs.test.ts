import * as registry from "../services/workflowRegistry";
import * as memoryProvider from "../services/provider-project-memory";
// @vitest-environment node
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../domain/project/types";
import { ProjectService } from "../services/projectService";
import * as readiness from "../services/provider-readiness";
import * as discussion from "../services/provider-project-discussion";
import { StateStore, emptyState } from "./stateStore";
import { ConversationRuns } from "./conversation-runs";
import { ConversationRunStore, conversationIsTerminal } from "./conversation-run-store";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { registerConversationRoutes } from "./conversation-routes";
import { readDurableRecord } from "./process/durable-process";

const roots: string[] = [], coordinators: ConversationRuns[] = [];
afterEach(() => { coordinators.forEach(run => run.close()); coordinators.length = 0; vi.restoreAllMocks(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });
async function until(check: () => boolean, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (!check()) { if (Date.now() > deadline) throw new Error("condition timed out"); await new Promise(resolve => setTimeout(resolve, 25)); }
}
function fixture(delay = 500, hang = false, native = false) {
  const root = mkdtempSync(join(tmpdir(), "specpilot-conversation-run-")); roots.push(root);
  const command = join(root, "provider");
  const script = `if(process.argv[2]==='app-server'){process.stderr.write("unrecognized subcommand app-server");process.exit(2);}
    const out = e => console.log(JSON.stringify(e));
    out({type:'thread.started',thread_id:'fixture-thread'}); out({type:'turn.started'});
    out({type:'item.completed',item:{type:'reasoning',text:'PRIVATE_REASONING'}});
    out({type:'item.started',item:{type:'mcp_tool_call',server:'docs',tool:'read',arguments:{password:'PRIVATE_ARGS'}}});
    out({type:'item.completed',item:{type:'command_execution',command:'PRIVATE_COMMAND',aggregated_output:'PRIVATE_OUTPUT',status:'completed',exit_code:0}});
    require('fs').writeFileSync(${JSON.stringify(join(root, 'started'))},'ready');
    ${hang ? "setInterval(()=>{},100);" : `setTimeout(()=>{out({type:'item.completed',item:{type:'agent_message',text:JSON.stringify({reply:'公开回复 中文🙂'})}});out({type:'turn.completed'});},${delay});`}`;
  writeFileSync(command, `#!${process.execPath}\n${native ? `import(${JSON.stringify(resolve('src/server/process/fixtures/codex-app-server.mjs'))});` : script}`);
  if (native) writeFileSync(join(root, 'fixture-behavior.json'), JSON.stringify({delay})); chmodSync(command, 0o700);
  vi.spyOn(memoryProvider, "extractProjectDecisions").mockResolvedValue({ operations: [] });
  const state = emptyState();
  const project = { id: "project_conversation", name: "对话夹具", type: "工具", summary: "同一个项目", materials: [], scope: [], missing: [], createdAt: new Date().toISOString(), workspacePath: root, runtimeConfig: { providerId: "codex", workspacePath: root, testCommand: "", buildCommand: "", lintCommand: "", typecheckCommand: "" }, analysis: { summary: "同一个项目", coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, projectKind: "web-app", projectType: "工具", source: { providerId: "fixture", providerName: "Fixture", createdAt: new Date().toISOString() } } } as Project;
  state.projects = [project];
  const profile = { id: "codex" as const, name: "Fixture Agent", kind: "cli" as const, enabled: true, command, capabilities: ["analysis" as const], routeRole: "thinking" as const, routeReason: "fixture" };
  state.settings.defaultProviderId = "codex"; state.settings.workspacePath = root; state.settings.agentProfiles = [profile];
  vi.spyOn(readiness, "resolveProvider").mockResolvedValue(profile);
  const path = join(root, "state.json"); const store = new StateStore(path); store.write(state);
  const service = new ProjectService(store);
  const runs = new ConversationRuns(service); coordinators.push(runs);
  return { root, service, runs, project, path };
}
function coordinator(service: ProjectService) { const runs = new ConversationRuns(service); coordinators.push(runs); return runs; }

it.each([false, true])("filters old workspace evidence on replay with a stored journal event = %s", withJournalEvent => {
  const root = mkdtempSync(join(tmpdir(), "specpilot-legacy-workspace-event-"));
  roots.push(root);
  const store = new ConversationRunStore(root);
  const run = store.create({ projectId: "fixture", clientRequestId: "legacy-event", message: "更新说明", mode: "discussion" });
  const sentinel = "previously-unrecognized-test-credential";
  const result = {
    revision: {
      id: "conversation_" + run.id, projectId: run.projectId, request: run.message, createdAt: run.createdAt,
      affectedDeliverables: [], workspaceTurn: {
        files: [{ path: "GUIDE.md", type: "added" as const, binary: false, diff: "+" + sentinel }],
        documents: ["GUIDE.md"], previews: [], security: "passed" as const,
      },
    },
  };
  store.commitResult(run.id, result);
  if (withJournalEvent) {
    store.append(run.id, { type: "complete", result });
    store.append(run.id, { type: "done" });
  }
  const reopened = new ConversationRunStore(root, () => [sentinel]);
  const events = reopened.readEvents(run.id);
  expect(JSON.stringify(events)).not.toContain(sentinel);
  expect(events.find(event => event.type === "complete")).toMatchObject({ result: { revision: { workspaceTurn: {
    files: [{ diff: "差异待检查" }], documents: [], security: "failed",
  } } } });
  expect(reopened.get(run.id)?.result).toEqual(result);
});

it("rejects oversized native references before starting a Provider process", async () => {
  const { runs, service, project, root } = fixture(50, false, true);
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  service.updateProjectRuntime(project.id, { ...project.runtimeConfig!, workspacePath: workspace });
  service.enableNativeWorkspace(project.id);
  const nativeProject = service.get(project.id)!;
  nativeProject.materials = [{ id: "fixture-notes", name: "reference.md", label: "reference", type: "document" } as Project["materials"][number]];
  vi.spyOn(service, "downloadProjectMaterial").mockReturnValue({ name: "reference.md", mimeType: "text/markdown", content: Buffer.alloc(64 * 1024 * 1024 + 1) });
  const run = runs.start(project.id, { message: "核对本轮资料", clientRequestId: "oversized-reference" });
  await until(() => runs.store.get(run.id)?.status === "failed");
  expect(runs.store.get(run.id)?.error?.code).toBe("WORKSPACE_REFERENCE_LIMIT");
  expect(runs.store.get(run.id)?.process).toBeUndefined();
});

describe("durable project conversations", () => {
  it("passes fresh local files through supervisor and preserves metadata across replay and revisions", async () => {
    const { runs, project, service, root } = fixture(100, false, true);
    const path = join(root, "README.md"); writeFileSync(path, "SOURCE_VERSION_ONE");
    const first = runs.start(project.id, { message: `比较 ${path}`, clientRequestId: "request-files-first" });
    await until(() => conversationIsTerminal(runs.store.get(first.id)!.status));
    expect(runs.store.get(first.id)?.status).toBe("completed");
    expect(service.revisions(project.id)[0].conversationRun?.files?.[0]).toMatchObject({ path, status: "read" });
    writeFileSync(path, "SOURCE_VERSION_TWO");
    const second = runs.start(project.id, { message: "继续看刚才的文件", clientRequestId: "request-files-second" });
    await until(() => conversationIsTerminal(runs.store.get(second.id)!.status));
    expect(runs.store.get(second.id)?.status).toBe("completed");
    const calls = readFileSync(join(root, "inferences.ndjson"), "utf8").trim().split("\n").map(line => JSON.parse(line));
    expect(calls).toHaveLength(2);
    expect(calls[0].prompt).toContain("SOURCE_VERSION_ONE");
    expect(calls[1].prompt).toContain("SOURCE_VERSION_TWO");
    expect(calls[0].threadId).not.toBe(calls[1].threadId);
    const latest = service.revisions(project.id)[0].conversationRun!;
    expect(latest.files?.[0]).toMatchObject({ origin: "followup", status: "read" });
    expect(runs.store.publicSnapshot(runs.store.get(second.id)!).run.files).toEqual(latest.files);
    expect(JSON.stringify(latest)).not.toContain("SOURCE_VERSION_TWO");
  }, 12000);
  it("queues one replacement Run for a steer and starts it only after the old Run is canceled", async () => {
    const { runs, project, service, root } = fixture(600, false);
    const first = runs.start(project.id, { message: "第一轮", clientRequestId: "request-steer-first" });
    await until(() => existsSync(join(root, "started")));
    const replacement = runs.steer(first.id, { message: "补充方向", clientRequestId: "request-steer-next" });
    expect(replacement.replacesRunId).toBe(first.id);
    expect(replacement.blockedByRunId).toBe(first.id);
    expect(runs.store.activeForProject(project.id)?.id).toBe(replacement.id);
    await until(() => conversationIsTerminal(runs.store.get(replacement.id)!.status));
    expect(runs.store.get(replacement.id)).toMatchObject({status: "completed"});
    expect(runs.store.get(first.id)?.status).toBe("canceled");
    expect(service.revisions(project.id)).toHaveLength(1);
    expect(service.revisions(project.id)[0].conversationRun?.id).toBe(replacement.id);
    expect(runs.store.get(replacement.id)?.blockedByRunId).toBeUndefined();
  }, 12000);
  it.each(["claude", "antigravity"] as const)("steers %s through its real detached CLI transport", async providerId => {
    const { runs, project, service, root } = fixture();
    const profile = await readiness.resolveProvider(service.settingsForProject(project), "analysis", "thinking");
    profile.id = providerId;
    writeFileSync(profile.command!, `#!${process.execPath}
if(process.argv.includes('--help')){console.log('--include-partial-messages --dangerously-skip-permissions');process.exit(0);}
const fs=require('fs');fs.appendFileSync(${JSON.stringify(join(root, 'calls'))},'run\\n');
fs.writeFileSync(${JSON.stringify(join(root, 'started'))},'ready');
const answer=${JSON.stringify(providerId === 'claude' ? {type:'result',subtype:'success',is_error:false,result:'新的方向'} : {event:'result',result:{status:'SUCCESS',response:'新的方向'}})};
process.stdin.resume();setTimeout(()=>console.log(JSON.stringify(answer)),700);`);
    const first = runs.start(project.id, { message: "原问题", clientRequestId: `request-${providerId}-old` });
    await until(() => existsSync(join(root, "started")));
    const input = { message: "新的方向", clientRequestId: `request-${providerId}-steer` };
    const next = runs.steer(first.id, input);
    expect(runs.steer(first.id, input).id).toBe(next.id);
    expect(() => runs.steer(first.id, { ...input, clientRequestId: 'request-other-click' })).toThrow(expect.objectContaining({code:'DISCUSSION_REQUEST_CONFLICT'}));
    await until(() => conversationIsTerminal(runs.store.get(next.id)!.status));
    expect(runs.store.get(next.id)).toMatchObject({status:'completed'});
    expect(runs.steer(first.id, input).id).toBe(next.id); // lost ACK after completion
    expect(() => runs.steer(first.id, { ...input, message:'changed' })).toThrow(expect.objectContaining({code:'DISCUSSION_REQUEST_CONFLICT'}));
    expect(service.revisions(project.id)).toHaveLength(1);
    expect(service.revisions(project.id)[0]).toMatchObject({request:'新的方向', conversationRun:{interruptedMessages:['原问题']}});
    expect(readFileSync(join(root,'calls'),'utf8').trim().split('\n')).toHaveLength(2);
    expect(readDurableRecord(runs.store.get(first.id)!.process!)?.status).toBe('exited');
  }, 12000);
  it("recovers a persisted replacement before cancellation and fences the old reply on Bridge takeover", async () => {
    const { runs, project, service, root, path } = fixture(3000, false, true);
    const old = runs.start(project.id, {message:'old question', clientRequestId:'request-crash-old'});
    await until(() => existsSync(join(root,'inferences.ndjson')));
    // Crash window: durable intent exists; old cancellation has not been sent.
    const next = runs.store.create({projectId:project.id, message:'new question', mode:'discussion', clientRequestId:'request-crash-new', previousRunId:old.id, blockedByRunId:old.id, replacesRunId:old.id, interruptedMessages:['old question']});
    runs.close();
    writeFileSync(join(root,'fixture-behavior.json'), JSON.stringify({delay:100}));
    const service2 = new ProjectService(new StateStore(path));
    const resumed = coordinator(service2);
    await until(() => conversationIsTerminal(resumed.store.get(next.id)!.status));
    expect(resumed.store.get(next.id)).toMatchObject({status:'completed'});
    expect(resumed.store.get(old.id)?.status).toBe('canceled');
    expect(service2.revisions(project.id).map(item=>item.id)).toEqual([`conversation_${next.id}`]);
    const calls = readFileSync(join(root,'inferences.ndjson'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
    expect(calls).toHaveLength(2);
    expect(calls[1].prompt).toContain('old question');
    expect(calls[1].prompt).toContain('new question');
    expect(calls[0].threadId).not.toBe(calls[1].threadId);
    expect(service.isCurrentRuntime()).toBe(false);
  }, 12000);
  it("cancels a queued steer without launching it or losing the old active process", async () => {
    const { runs, project, service, root } = fixture(1000, false, true);
    const old = runs.start(project.id, {message:'old',clientRequestId:'request-queue-stop-old'});
    await until(() => existsSync(join(root,'inferences.ndjson')));
    const next = runs.steer(old.id,{message:'cancel before start',clientRequestId:'request-queue-stop-new'});
    runs.cancel(next.id);
    expect(runs.store.activeForProject(project.id)?.id).toBe(old.id);
    await until(() => runs.store.get(old.id)?.status === 'canceled');
    expect(runs.store.get(next.id)?.status).toBe('canceled');
    expect(service.revisions(project.id)).toHaveLength(0);
    expect(readFileSync(join(root,'inferences.ndjson'),'utf8').trim().split('\n')).toHaveLength(1);
  }, 12000);
  it("waits for an abort-ignoring model to settle and never commits its late reply", async () => {
    const { runs, project, service } = fixture();
    let finish!: (value: Awaited<ReturnType<typeof discussion.discussProject>>) => void;
    const discuss = vi.spyOn(discussion, 'discussProject').mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue({reply:'replacement',source:project.analysis.source});
    const old = runs.start(project.id,{message:'original',clientRequestId:'request-late-steer-old'});
    const next = runs.steer(old.id,{message:'correction',clientRequestId:'request-late-steer-new'});
    await new Promise(resolve=>setTimeout(resolve,300));
    expect(discuss).toHaveBeenCalledTimes(1);
    finish({reply:'late reply',source:project.analysis.source});
    await until(()=>runs.store.get(next.id)?.status==='completed');
    expect(service.revisions(project.id)).toHaveLength(1);
    expect(service.revisions(project.id)[0].reply).toBe('replacement');
    expect(discuss.mock.calls[1][0].interruptedMessages).toEqual(['original']);
  });
  it("accepts a steer that races normal completion but rejects a stale older conversation", async () => {
    const { runs, project } = fixture();
    vi.spyOn(discussion, 'discussProject').mockResolvedValue({reply:'done',source:project.analysis.source});
    const old=runs.start(project.id,{message:'old',clientRequestId:'request-terminal-race-old'});
    await until(()=>runs.store.get(old.id)?.status==='completed');
    const next=runs.steer(old.id,{message:'next',clientRequestId:'request-terminal-race-new'});
    await until(()=>runs.store.get(next.id)?.status==='completed');
    expect(runs.store.get(next.id)?.interruptedMessages).toEqual([]);
    expect(()=>runs.steer(old.id,{message:'stale',clientRequestId:'request-terminal-stale'})).toThrow();
  });
  it("deduplicates request identities, enforces persistent single-flight and records one terminal result", async () => {
    const { runs, project, service } = fixture();
    const first = runs.start(project.id, { message: "问题", clientRequestId: "request-123456" });
    expect(runs.start(project.id, { message: "问题", clientRequestId: "request-123456" }).id).toBe(first.id);
    expect(() => runs.start(project.id, { message: "另一个问题", clientRequestId: "request-123456" })).toThrow(expect.objectContaining({ code: "DISCUSSION_REQUEST_CONFLICT" }));
    expect(() => runs.start(project.id, { message: "新问题", clientRequestId: "request-abcdef" })).toThrow(expect.objectContaining({ code: "DISCUSSION_RUNNING" }));
    await until(() => runs.store.get(first.id)?.status === "completed");
    expect(service.revisions(project.id)).toHaveLength(1);
    expect(service.revisions(project.id)[0]).toMatchObject({ id: `conversation_${first.id}`, reply: "公开回复 中文🙂", conversationRun: { id: first.id } });
    expect(runs.store.readEvents(first.id).filter(event => event.type === "complete")).toHaveLength(1);
    runs.cancel(first.id); expect(runs.store.get(first.id)?.status).toBe("completed");
    expect(service.getDeliverables(project.id) || []).toEqual([]);
  });
  it("replays byte-equivalent public events after any cursor and keeps metadata logs free of message bodies and private payloads", async () => {
    const { runs, project, root } = fixture();
    const run = runs.start(project.id, { message: "问题", clientRequestId: "request-replay" });
    await until(() => runs.store.get(run.id)?.status === "completed");
    const all = runs.store.readEvents(run.id);
    expect(all.map(event => event.sequence)).toEqual(all.map((_, i) => i + 1));
    const reopened = new ConversationRunStore(join(root, "agent-processes", "conversations"));
    for (const event of all) expect(reopened.readEvents(run.id, event.sequence)).toEqual(all.filter(next => next.sequence > event.sequence));
    const metadata = readFileSync(join(root, "agent-processes", "conversations", run.id, "events.ndjson"), "utf8");
    expect(metadata).not.toMatch(/公开回复|PRIVATE_|arguments|aggregated_output|reasoning/);
    const handle = runs.store.get(run.id)!.process!;
    expect(readFileSync(join(handle.recordPath!, "events.ndjson"), "utf8")).not.toMatch(/公开回复|PRIVATE_|arguments|aggregated_output|reasoning/);
    expect(JSON.stringify(all)).not.toMatch(/PRIVATE_/);
    expect(readdirSync(join(handle.recordPath!, "content")).length).toBeGreaterThan(0);
  });
  it("adopts a live detached Provider after Bridge replacement and commits its reply once without a second invocation", async () => {
    const { runs, project, path, root } = fixture(1200);
    const run = runs.start(project.id, { message: "跨重启", clientRequestId: "request-restart" });
    await until(() => existsSync(join(root, "started")));
    const token = runs.store.get(run.id)!.process!.runToken;
    runs.close();
    const nextService = new ProjectService(new StateStore(path));
    const next = coordinator(nextService);
    await until(() => next.store.get(run.id)?.status === "completed");
    expect(next.store.get(run.id)!.process!.runToken).toBe(token);
    expect(nextService.revisions(project.id)).toHaveLength(1);
    expect(nextService.revisions(project.id)[0].reply).toBe("公开回复 中文🙂");
    expect(next.store.readEvents(run.id).filter(event => event.type === "complete")).toHaveLength(1);
  });
  it("cancels through the adopted supervisor, reaps its process group, and rejects late history writes", async () => {
    const { runs, project, path, root } = fixture(500, true);
    const run = runs.start(project.id, { message: "停止", clientRequestId: "request-stop-run" });
    await until(() => existsSync(join(root, "started")));
    runs.close(); const nextService = new ProjectService(new StateStore(path)); const next = coordinator(nextService);
    next.cancel(run.id);
    await until(() => next.store.get(run.id)?.status === "canceled");
    const handle = next.store.get(run.id)!.process!;
    expect(readDurableRecord(handle)?.result?.reason).toBe("cancelled");
    expect(nextService.revisions(project.id)).toHaveLength(0);
    next.cancel(run.id);
    expect(next.store.readEvents(run.id).filter(event => event.type === "error")).toHaveLength(1);
  });
  it("does not publish a model result that ignores explicit cancellation", async () => {
    const { runs, service, project } = fixture();
    let finish!: (value: Awaited<ReturnType<typeof discussion.discussProject>>) => void;
    vi.spyOn(discussion, "discussProject").mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const run = runs.start(project.id, { message: "停后迟到", clientRequestId: "request-late-msg" });
    runs.cancel(run.id);
    finish({ reply: "迟到的回复", source: project.analysis.source });
    await until(() => conversationIsTerminal(runs.store.get(run.id)!.status));
    expect(runs.store.get(run.id)?.status).toBe("canceled"); expect(service.revisions(project.id)).toEqual([]);
    expect(runs.store.readEvents(run.id).some(event => event.type === "complete")).toBe(false);
  });
});


describe("conversation Run HTTP lifecycle", () => {
  let server: Server | undefined;
  afterEach(async () => { server?.closeAllConnections(); await new Promise<void>(resolve => server ? server.close(() => resolve()) : resolve()); server = undefined; });
  async function host(service: ProjectService, otherWriterActive?: (id: string) => boolean) {
    const app = express(); app.use(express.json());
    const runs = registerConversationRoutes(app, service, otherWriterActive); coordinators.push(runs);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server!.once("listening", resolve));
    return { runs, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  }
  it("rejects all native conversation entry points while another project writer is active", async () => {
    const { service, project, runs: unused } = fixture(100, false, true);
    unused.close();
    service.enableNativeWorkspace(project.id);
    const { runs, url } = await host(service, id => id === project.id);
    for (const path of ["", "/runs", "/events"]) {
      const response = await fetch(url + "/api/projects/" + project.id + "/conversation" + path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "继续", clientRequestId: "blocked-writer-" + path.length })
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: "WORKSPACE_RUNNING" });
    }
    expect(runs.store.listProject(project.id)).toEqual([]);
  });
  it("keeps a Run alive when SSE disconnects and replays the exact remaining events through after and Last-Event-ID", async () => {
    const { service, project, runs: unused } = fixture(800); unused.close();
    const { runs, url } = await host(service);
    const body = JSON.stringify({ message: "断线继续", clientRequestId: "http-request-replay" });
    const post = () => fetch(`${url}/api/projects/${project.id}/conversation/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body });
    const started = await post(); expect(started.status).toBe(202);
    const { runId } = await started.json() as { runId: string };
    expect(await (await post()).json()).toMatchObject({ runId });
    const subscription = await fetch(`${url}/api/conversation/runs/${runId}/events?after=0`);
    const reader = subscription.body!.getReader();
    const initial = new TextDecoder().decode((await reader.read()).value);
    const ids = [...initial.matchAll(/^id: (\d+)$/gm)].map(match => Number(match[1]));
    expect(ids.length).toBeGreaterThan(0);
    const cursor = Math.max(...ids);
    await reader.cancel();
    await until(() => runs.store.get(runId)?.status === "completed");
    const replay = await (await fetch(`${url}/api/conversation/runs/${runId}/events?after=${cursor}`)).text();
    const fromHeader = await (await fetch(`${url}/api/conversation/runs/${runId}/events`, { headers: { "Last-Event-ID": String(cursor) } })).text();
    expect(replay).toBe(fromHeader);
    const events = replay.split("\n").filter(line => line.startsWith("data:")).map(line => JSON.parse(line.slice(5)));
    expect(events.map(event => event.sequence)).toEqual(runs.store.readEvents(runId, cursor).map(event => event.sequence));
    expect(events.filter(event => event.type === "complete")).toHaveLength(1);
    expect(service.revisions(project.id)).toHaveLength(1);
    expect((await fetch(`${url}/api/conversation/runs/${runId}/events?after=-1`)).status).toBe(400);
    expect((await fetch(`${url}/api/conversation/runs/../events`)).status).toBe(404);
  });
  it("polls only new events while serving the legacy JSON response", async () => {
    const { service, project, runs: unused } = fixture(800); unused.close();
    const { runs, url } = await host(service);
    const read = vi.spyOn(runs.store, "readEvents");
    const response = await fetch(`${url}/api/projects/${project.id}/conversation`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: "legacy polling", clientRequestId: "request-legacy-json" }) });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ revision: { reply: "公开回复 中文🙂" } });
    expect(read.mock.calls.every(([, , compact]) => compact === true)).toBe(true);
    expect(read.mock.calls.some(([, after]) => typeof after === "number" && after > 0)).toBe(true);
    expect(service.revisions(project.id)).toHaveLength(1);
  });
});

it("redacts configured secrets from public content, tool metadata and detached result records", async () => {
  const { service, project, runs } = fixture();
  const secret = "configured-secret-123456";
  const profile = await readiness.resolveProvider(service.settingsForProject(project), "analysis", "thinking");
  writeFileSync(profile.command!, `#!${process.execPath}\nif(process.argv[2]==='app-server'){process.stderr.write("unrecognized subcommand app-server");process.exit(2);}
const emit=e=>console.log(JSON.stringify(e));emit({type:'turn.started'});emit({type:'item.started',item:{type:'mcp_tool_call',server:'tools',tool:${JSON.stringify(secret)}}});emit({type:'item.completed',item:{type:'agent_message',text:${JSON.stringify('公开回复 ' + secret)}}});emit({type:'turn.completed'});`);
  const original = service.settingsForProject.bind(service);
  vi.spyOn(service, "settingsForProject").mockImplementation(project => ({ ...original(project), modelApiKey: secret }));
  const run = runs.start(project.id, { message: "验证脱敏", clientRequestId: "request-redaction" });
  await until(() => runs.store.get(run.id)?.status === "completed");
  const handle = runs.store.get(run.id)!.process!;
  expect(readFileSync(join(handle.recordPath!, "record.json"), "utf8")).not.toContain(secret);
  expect(JSON.stringify(runs.store.readEvents(run.id))).not.toContain(secret);
  expect(readFileSync(join(handle.recordPath!, "events.ndjson"), "utf8")).not.toContain(secret);
  expect(service.revisions(project.id)[0].reply).toContain("已脱敏");
});


describe("native conversation session boundaries", () => {
  const requests = (root: string) => readFileSync(join(root, "requests.ndjson"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  async function send(runs: ConversationRuns, projectId: string, suffix: string) {
    const run = runs.start(projectId, { message: `问题 ${suffix}`, clientRequestId: `native-request-${suffix}` });
    await until(() => conversationIsTerminal(runs.store.get(run.id)!.status));
    expect(runs.store.get(run.id)?.status).toBe("completed");
    return run;
  }
  it("resumes only the last committed native discussion and sends incremental input", async () => {
    const { runs, project, service, root } = fixture(100, false, true);
    const first = await send(runs, project.id, "first");
    const nativeId = readDurableRecord(runs.store.get(first.id)!.process!)?.result?.sessionId;
    expect(nativeId).toBeTruthy();
    await send(runs, project.id, "second");
    const log = requests(root);
    expect(log.filter(item => item.method === "thread/start")).toHaveLength(1);
    expect(log.find(item => item.method === "thread/resume")?.params.threadId).toBe(nativeId);
    const turns = log.filter(item => item.method === "turn/start");
    expect(turns).toHaveLength(2);
    expect(turns[0].params.input[0].text).toContain("coverage");
    expect(turns[1].params.input[0].text).toContain("问题 second");
    expect(turns[1].params.input[0].text).not.toContain("coverage");
    expect(service.revisions(project.id)).toHaveLength(2);
  });
  it.each(["context", "model", "config", "foreign", "fallback", "failed"])('starts fresh after %s invalidates the previous native session', async boundary => {
    const { runs, project, service, root } = fixture(100, false, true);
    const first = await send(runs, project.id, "baseline");
    const handle = runs.store.get(first.id)!.process!;
    if (boundary === "context") service.get(project.id)!.summary = "新的项目上下文";
    if (boundary === "model") (await readiness.resolveProvider(service.settingsForProject(project), "analysis", "thinking")).model = "new-model";
    if (boundary === "config") writeFileSync(join(root, "AGENTS.md"), "新的项目指令");
    if (boundary === "foreign" || boundary === "fallback") {
      const path = join(handle.recordPath!, "record.json"); const record = JSON.parse(readFileSync(path, "utf8"));
      if (boundary === "foreign") record.run.projectId = "foreign_project";
      else record.transport = "codex-jsonl";
      writeFileSync(path, JSON.stringify(record));
    }
    if (boundary === "failed") {
      writeFileSync(join(root, "fixture-behavior.json"), JSON.stringify({ mode: "turn-error" }));
      const failed = runs.start(project.id, { message: "本轮失败", clientRequestId: "native-request-failure" });
      await until(() => runs.store.get(failed.id)?.status === "failed");
      writeFileSync(join(root, "fixture-behavior.json"), JSON.stringify({ delay: 100 }));
    }
    const before = requests(root).length;
    await send(runs, project.id, "after-change");
    const next = requests(root).slice(before);
    expect(next.some(item => item.method === "thread/resume")).toBe(false);
    expect(next.some(item => item.method === "thread/start")).toBe(true);
    expect(next.find(item => item.method === "turn/start").params.input[0].text).toContain("coverage");
  });
});

it("isolates a corrupted pending journal on recovery and replays a stable failure after another restart", async () => {
  const { service, runs, project, root } = fixture(50);
  runs.close();
  const store = new ConversationRunStore(join(root, 'agent-processes', 'conversations'));
  const broken = store.create({ projectId: project.id, message: 'broken', mode: 'discussion', clientRequestId: 'request-broken-journal' });
  writeFileSync(join(root, 'agent-processes', 'conversations', broken.id, 'events.ndjson'), '{broken');
  const recovered = coordinator(service);
  expect(recovered.store.get(broken.id)).toMatchObject({ status: 'failed', error: { code: 'DISCUSSION_INTERRUPTED' } });
  const failure = recovered.store.readEvents(broken.id);
  expect(failure.map(event => event.type)).toEqual(['error', 'done']);
  expect(recovered.store.readEvents(broken.id, failure[0].sequence).map(event => event.type)).toEqual(['done']);
  expect(readFileSync(join(root, 'agent-processes', 'conversations', broken.id, 'events.ndjson'), 'utf8')).toBe('{broken');
  recovered.close();
  const restarted = coordinator(service);
  expect(restarted.store.readEvents(broken.id)).toEqual(failure);
  const next = restarted.start(project.id, { message: '正常问题', clientRequestId: 'request-after-broken' });
  await until(() => restarted.store.get(next.id)?.status === 'completed');
  expect(service.revisions(project.id)).toHaveLength(1);
});

it('indexes project lookups once and ignores unrelated damaged history during native resume', async () => {
  const { runs, root, project } = fixture(50, false, true);
  const first = runs.start(project.id, { message: 'first', clientRequestId: 'request-index-first' });
  await until(() => runs.store.get(first.id)?.status === 'completed');
  const unrelated = runs.store.create({ projectId: 'unrelated', message: 'other', mode: 'discussion', clientRequestId: 'request-unrelated' });
  runs.store.update(unrelated.id, { status: 'failed' });
  writeFileSync(join(root, 'agent-processes', 'conversations', unrelated.id, 'record.json'), '{broken');
  const scan = vi.spyOn(runs.store, 'list').mockImplementation(() => { throw new Error('global scan'); });
  const next = runs.start(project.id, { message: 'second', clientRequestId: 'request-index-second' });
  await until(() => runs.store.get(next.id)?.status === 'completed');
  expect(scan).not.toHaveBeenCalled();
  const requests = readFileSync(join(root, 'requests.ndjson'), 'utf8');
  expect(requests).toContain('thread/resume');
  const reopened = new ConversationRunStore(join(root, 'agent-processes', 'conversations'));
  expect(reopened.findRequest(project.id, 'request-index-first')?.id).toBe(first.id);
  expect(reopened.latestForProject(project.id)?.id).toBe(next.id);
  expect(reopened.activeForProject(project.id)).toBeUndefined();
});

it('delivers a short native reply increment before the turn completes using only the supervisor redaction window', async () => {
  const { runs, root, project } = fixture(1500, false, true);
  const text = '公开内容'.repeat(100); // 400 characters: below the old double-window cutoff.
  writeFileSync(join(root, 'fixture-behavior.json'), JSON.stringify({ delay: 1500, text }));
  const run = runs.start(project.id, { message: 'short streaming', clientRequestId: 'request-short-stream' });
  await until(() => runs.store.readEvents(run.id).some(event => event.type === 'delta'));
  expect(runs.store.get(run.id)?.status).toBe('running');
  expect(runs.store.readEvents(run.id).find(event => event.type === 'delta')).toMatchObject({ text: text.slice(0, 144) });
  await until(() => runs.store.get(run.id)?.status === 'completed');
});

it.each(['complete', 'done'])('keeps one committed result when the %s journal append fails', async missing => {
  const { runs, service, project, root } = fixture(50, false, true);
  const append = runs.store.append.bind(runs.store);
  vi.spyOn(runs.store, 'append').mockImplementation((id, event) => {
    if (event.type === missing) throw Object.assign(new Error('injected disk EIO'), { code: 'EIO' });
    return append(id, event);
  });
  const run = runs.start(project.id, { message: '终态故障', clientRequestId: 'request-terminal-fault' });
  await until(() => runs.store.get(run.id)?.status === 'completed');
  const result = JSON.parse(JSON.stringify(service.revisions(project.id)[0]));
  expect(runs.get(run.id)).toMatchObject({ status: 'completed', result: { revision: result } });
  expect(runs.start(project.id, { message: '终态故障', clientRequestId: 'request-terminal-fault' }).id).toBe(run.id);
  expect(service.revisions(project.id)).toHaveLength(1);
  expect(readFileSync(join(root, 'inferences.ndjson'), 'utf8').trim().split('\n')).toHaveLength(1);
  const events = runs.store.readEvents(run.id);
  expect(events.filter(event => event.type === 'complete')).toEqual([expect.objectContaining({ result: { revision: result } })]);
  expect(events.filter(event => event.type === 'done')).toHaveLength(1);
  expect(events.some(event => event.type === 'error')).toBe(false);
  const reopened = new ConversationRunStore(join(root, 'agent-processes', 'conversations'));
  expect(reopened.readEvents(run.id)).toEqual(events);
  for (const event of events) expect(reopened.readEvents(run.id, event.sequence)).toEqual(events.filter(next => next.sequence > event.sequence));
});

it.each(['failed', 'canceled'] as const)('replays an authoritative %s terminal after a crash before valid journal publication', status => {
  const { runs, project, root } = fixture();
  const run = runs.store.create({ projectId: project.id, message: 'crash', mode: 'discussion', clientRequestId: 'request-failed-crash' });
  runs.store.append(run.id, { type: 'status', status: 'sent' });
  runs.store.update(run.id, { status, finishedAt: new Date().toISOString(), error: { code: status === 'canceled' ? 'AGENT_CANCELLED' : 'DISCUSSION_FAILED', message: 'fixture terminal' } });
  const events = runs.store.readEvents(run.id);
  expect(events.map(event => event.type)).toEqual(['status', 'error', 'done']);
  const reopened = new ConversationRunStore(join(root, 'agent-processes', 'conversations'));
  for (const event of events) expect(reopened.readEvents(run.id, event.sequence)).toEqual(events.filter(next => next.sequence > event.sequence));
});

it('reconciles a committed revision before retries and ignores obsolete failure events', async () => {
  const { runs, service, project, root } = fixture(50, false, true);
  const run = runs.start(project.id, { message: 'already saved', clientRequestId: 'request-saved-result' });
  await until(() => runs.store.get(run.id)?.status === 'completed');
  const path = join(root, 'agent-processes', 'conversations', run.id, 'record.json');
  const record = runs.store.get(run.id)!;
  writeFileSync(path, JSON.stringify({ ...record, status: 'failed', result: undefined, error: { code: 'EIO', message: 'obsolete failure' } }));
  // Simulate the old failure window: project revision exists, Run publication failed.
  runs.store.append(run.id, { type: 'error', code: 'EIO', message: 'obsolete failure' });
  expect(runs.start(project.id, { message: 'already saved', clientRequestId: 'request-saved-result' })).toMatchObject({ id: run.id, status: 'completed', result: expect.any(Object) });
  expect(runs.store.readEvents(run.id).some(event => event.type === 'error')).toBe(false);
  expect(service.revisions(project.id)).toHaveLength(1);
  expect(readFileSync(join(root, 'inferences.ndjson'), 'utf8').trim().split('\n')).toHaveLength(1);
});

it('keeps long commentary as bounded progress while persisting only the short final answer', async () => {
  const { runs, service, project, root } = fixture(100, false, true);
  writeFileSync(join(root, 'fixture-behavior.json'), JSON.stringify({ commentary: '公开处理进度'.repeat(1700), text: '最终答案。', chunkSize: 300 }));
  const run = runs.start(project.id, { message: 'phase separation', clientRequestId: 'request-native-phases' });
  await until(() => conversationIsTerminal(runs.store.get(run.id)!.status));
  expect(runs.get(run.id)?.status).toBe('completed');
  expect(service.revisions(project.id)).toEqual([expect.objectContaining({ reply: '最终答案。', conversationRun: expect.objectContaining({ progress: expect.stringContaining('公开处理进度') }) })]);
  const events = runs.store.readEvents(run.id);
  const progress = events.filter(event => event.type === 'progress');
  expect(progress.length).toBeGreaterThan(0);
  expect(progress.every(event => event.type === 'progress' && event.text.length <= 400)).toBe(true);
  expect(JSON.stringify(events.filter(event => event.type === 'delta'))).not.toContain('公开处理进度');
  expect(readFileSync(join(root, 'agent-processes', 'conversations', run.id, 'events.ndjson'), 'utf8')).not.toContain('公开处理进度');
});

it("retains interrupted context and public failure evidence through restart and an idempotent retry", async () => {
  const { runs, project, root, path } = fixture(5000, false, true);
  const old = runs.start(project.id, { message: "原问题：角色与权限", clientRequestId: "retry-context-old" });
  await until(() => existsSync(join(root, "inferences.ndjson")));
  writeFileSync(join(root, "fixture-behavior.json"), JSON.stringify({ mode: "failed", delay: 1500, text: "部分公开答复".repeat(70), commentary: "已读取项目" }));
  const failed = runs.steer(old.id, { message: "补充：只讨论角色", clientRequestId: "retry-context-steer" });
  await until(() => runs.store.get(failed.id)?.status === "failed");
  const snapshot = runs.store.recoveryHistory(project.id).items;
  expect(snapshot).toHaveLength(1);
  expect(snapshot[0]).toMatchObject({ runId: failed.id, status: "failed", reply: "部分公开答复".repeat(70).slice(0, -256), run: { interruptedMessages: ["原问题：角色与权限"] } });
  expect(JSON.stringify(snapshot)).not.toMatch(/PRIVATE_(ARGS|OUTPUT|REASONING)|recordPath|runToken/);
  runs.close();
  const service2 = new ProjectService(new StateStore(path));
  const resumed = coordinator(service2);
  expect(resumed.store.recoveryHistory(project.id).items).toEqual(snapshot);
  writeFileSync(join(root, "fixture-behavior.json"), JSON.stringify({ delay: 80, text: "重试成功" }));
  const input = { message: failed.message, clientRequestId: "retry-context-again", retryOfRunId: failed.id };
  const retried = resumed.start(project.id, input);
  expect(retried).toMatchObject({ retryOfRunId: failed.id, blockedByRunId: failed.id, interruptedMessages: ["原问题：角色与权限"] });
  expect(resumed.start(project.id, input).id).toBe(retried.id);
  expect(resumed.start(project.id, { ...input, clientRequestId: "retry-context-double-click" }).id).toBe(retried.id);
  expect(() => resumed.start(project.id, { ...input, retryOfRunId: undefined })).toThrow(expect.objectContaining({ code: "DISCUSSION_REQUEST_CONFLICT" }));
  await until(() => resumed.store.get(retried.id)?.status === "completed");
  expect(resumed.start(project.id, input).id).toBe(retried.id);
  const calls = readFileSync(join(root, "inferences.ndjson"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  expect(calls).toHaveLength(3);
  expect(calls[2].prompt).toContain("原问题：角色与权限");
  expect(calls[2].prompt).toContain("补充：只讨论角色");
  expect(service2.revisions(project.id)).toHaveLength(1);
  expect(resumed.store.recoveryHistory(project.id).items).toEqual([]);
}, 15000);

it("rejects forged retry origins and paginates terminal public history without superseded Runs", () => {
  const { runs, project } = fixture();
  const make = (projectId = project.id) => runs.store.create({ projectId, message: "原问题", mode: "discussion", clientRequestId: crypto.randomUUID() });
  const foreign = make("other-project"); runs.store.update(foreign.id, { status: "failed" });
  expect(() => runs.start(project.id, { message: "原问题", clientRequestId: "retry-foreign-project", retryOfRunId: foreign.id })).toThrow(expect.objectContaining({ code: "INVALID_DISCUSSION" }));
  const completed = make(); runs.store.update(completed.id, { status: "completed" });
  expect(() => runs.start(project.id, { message: "原问题", clientRequestId: "retry-completed-run", retryOfRunId: completed.id })).toThrow(expect.objectContaining({ code: "INVALID_DISCUSSION" }));
  const records = Array.from({ length: 25 }, () => { const record = make(); runs.store.update(record.id, { status: "canceled", error: { code: "AGENT_CANCELLED", message: "本轮已停止" } }); return record; });
  expect(() => runs.start(project.id, { message: "篡改问题", clientRequestId: "retry-changed-message", retryOfRunId: records[0].id })).toThrow(expect.objectContaining({ code: "INVALID_DISCUSSION" }));
  const first = runs.store.recoveryHistory(project.id);
  expect(first.items).toHaveLength(20);
  const second = runs.store.recoveryHistory(project.id, first.nextCursor);
  expect(second.items).toHaveLength(5);
  expect(new Set([...first.items, ...second.items].map(item => item.runId)).size).toBe(25);
  expect(second.nextCursor).toBeUndefined();
});

it('includes interrupted questions when retrying historical steer after a newer successful native conversation', async () => {
  const { runs, project, service, root } = fixture(5000, false, true);
  const original = '原问题：管理员、编辑和访客三个角色，分别有哪些权限';
  const old = runs.start(project.id, { message: original, clientRequestId: 'historical-context-original' });
  await until(() => existsSync(join(root, 'inferences.ndjson')));
  writeFileSync(join(root, 'fixture-behavior.json'), JSON.stringify({ mode: 'failed', delay: 100 }));
  const failed = runs.steer(old.id, { message: '只解释这些角色的权限', clientRequestId: 'historical-context-steer' });
  await until(() => runs.store.get(failed.id)?.status === 'failed');
  writeFileSync(join(root, 'fixture-behavior.json'), JSON.stringify({ delay: 100, text: '另一个问题的成功回复' }));
  const later = runs.start(project.id, { message: '另一个问题：采用什么配色', clientRequestId: 'historical-context-later' });
  await until(() => runs.store.get(later.id)?.status === 'completed');
  const before = readFileSync(join(root, 'requests.ndjson'), 'utf8').trim().split('\n').length;
  const retried = runs.start(project.id, { message: failed.message, clientRequestId: 'historical-context-retry', retryOfRunId: failed.id });
  await until(() => conversationIsTerminal(runs.store.get(retried.id)!.status));
  expect(runs.store.get(retried.id)?.status).toBe('completed');
  const requests = readFileSync(join(root, 'requests.ndjson'), 'utf8').trim().split('\n').slice(before).map(line => JSON.parse(line));
  const turns = requests.filter(item => item.method === 'turn/start');
  expect(turns).toHaveLength(1);
  const sent = turns[0].params.input[0].text;
  expect(sent).toContain(original);
  expect(sent).toContain(failed.message);
  expect(sent).toContain('另一个问题：采用什么配色');
  expect(sent).toContain('coverage');
  expect(requests.some(item => item.method === 'thread/resume')).toBe(false);
  expect(service.revisions(project.id)).toHaveLength(2);
  const calls = readFileSync(join(root, 'inferences.ndjson'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  expect(calls).toHaveLength(4);
  expect(calls[3].threadId).not.toBe(calls[2].threadId);
}, 15000);

it('records real request-sent and turn-started step events in journal and persisted conversationRun without exposing private payloads', async () => {
  const { runs, service, project, root } = fixture(100, false, true);
  writeFileSync(join(root, 'fixture-behavior.json'), JSON.stringify({ delay: 80, text: '纯讨论回答。' }));
  const run = runs.start(project.id, { message: '为什么把这个按钮放底部', clientRequestId: 'request-real-steps' });
  await until(() => conversationIsTerminal(runs.store.get(run.id)!.status));
  expect(runs.get(run.id)?.status).toBe('completed');
  const events = runs.store.readEvents(run.id);
  const steps = events.filter(event => event.type === 'step');
  expect(steps.map(step => step.type === 'step' ? step.text : '')).toEqual(expect.arrayContaining(['请求已发送', 'Agent 开始处理本轮']));
  expect(service.revisions(project.id)[0]?.conversationRun).toMatchObject({
    agentStarted: true,
    steps: expect.arrayContaining([
      expect.objectContaining({ kind: 'status', text: '请求已发送' }),
      expect.objectContaining({ kind: 'status', text: 'Agent 开始处理本轮' })
    ])
  });
  expect(JSON.stringify(events)).not.toMatch(/PRIVATE_(ARGS|OUTPUT|REASONING)/);
});


it("replays delivered native followups after completion without inference and rejects identity conflicts", async () => {
  const { runs, project, service, root } = fixture(1000, false, true);
  service.enableNativeWorkspace(project.id);
  const run = runs.start(project.id, { message: "原要求", clientRequestId: "followup-replay-original" });
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  for (const [index, id] of ids.entries()) await runs.steerWorkspace(run.id, `追问 ${index + 1}`, id);
  await until(() => runs.get(run.id)?.status === "completed");
  const before = readFileSync(join(root, "inferences.ndjson"), "utf8");
  for (const [index, id] of ids.entries()) await expect(runs.steerWorkspace(run.id, `追问 ${index + 1}`, id)).resolves.toBeUndefined();
  await expect(runs.steerWorkspace(run.id, "同 ID 的不同正文", ids[0])).rejects.toMatchObject({ code: "DISCUSSION_REQUEST_CONFLICT" });
  await expect(runs.steerWorkspace(run.id, "新的迟到请求", randomUUID())).rejects.toMatchObject({ code: "RUN_NOT_ACTIVE" });
  expect(readFileSync(join(root, "inferences.ndjson"), "utf8")).toBe(before);
  expect(service.revisions(project.id)[0].steeringMessages).toEqual(["追问 1", "追问 2", "追问 3"]);
}, 20000);

it("delivers startup steering to the original workspace run and rolls back persisted artifacts", async () => {
  const { runs, project, service, root } = fixture(1600, false, true);
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  service.updateProjectRuntime(project.id, { ...project.runtimeConfig!, workspacePath: workspace });
  service.enableNativeWorkspace(project.id);
  writeFileSync(join(workspace, "fixture-behavior.json"), JSON.stringify({
    delay: 1600, workspaceDocument: "# 本轮文档", dataDirectory: root
  }));
  const readme = join(workspace, "GUIDE.md");
  writeFileSync(readme, "# 用户原稿");
  const run = runs.start(project.id, { message: "更新本轮文档", clientRequestId: "workspace-start" });
  expect(run.process).toBeUndefined();
  await runs.steerWorkspace(run.id, "保留文档标题", randomUUID());
  await until(() => runs.get(run.id)?.status === "completed");
  const revision = service.revisions(project.id).find(item => item.id === "conversation_" + run.id);
  expect(revision).toMatchObject({ steeringMessages: ["保留文档标题"], workspaceTurn: { documents: ["GUIDE.md"] } });
  expect(runs.store.readEvents(run.id, 0).some(event => event.type === "step" && event.text.includes("保留文档标题"))).toBe(true);
  writeFileSync(readme, "# 后续用户改动");
  expect(() => runs.rollback(project.id, run.id)).toThrow("后来有新变化");
  writeFileSync(readme, "# 本轮文档");
  expect(runs.rollback(project.id, run.id)?.workspaceTurn).toMatchObject({ reverted: true, revertedAt: expect.any(String) });
  expect(readFileSync(readme, "utf8")).toBe("# 用户原稿");
  const followUp = runs.start(project.id, { message: "说说现在的版本", clientRequestId: "workspace-follow-up" });
  await until(() => runs.get(followUp.id)?.status === "completed");
  const calls = readFileSync(join(root, "inferences.ndjson"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  expect(calls[1].prompt).toContain("工作台已撤回回合");
  expect(calls[1].prompt).not.toContain("自最近完成回合以来工作区已发生变化");
  expect(calls[1].threadId).not.toBe(calls[0].threadId);
}, 20000);

it("records and restores files from an interrupted native workspace turn", async () => {
  const { runs, project, service, root } = fixture(1000, false, true);
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  service.updateProjectRuntime(project.id, { ...project.runtimeConfig!, workspacePath: workspace });
  service.enableNativeWorkspace(project.id);
  writeFileSync(join(workspace, "fixture-behavior.json"), JSON.stringify({
    mode: "hang", workspaceDocument: "# 中断前的稿件", dataDirectory: root
  }));
  const document = join(workspace, "GUIDE.md");
  const run = runs.start(project.id, { message: "开始写文档", clientRequestId: "workspace-interrupt" });
  await until(() => existsSync(document));
  runs.cancel(run.id);
  await until(() => runs.get(run.id)?.status === "canceled");
  expect(service.revisions(project.id).find(item => item.id === "conversation_" + run.id)?.workspaceTurn).toMatchObject({
    incomplete: true, documents: [], previews: [], files: [{ path: "GUIDE.md", type: "added" }]
  });
  expect(runs.rollback(project.id, run.id)?.workspaceTurn?.reverted).toBe(true);
  expect(existsSync(document)).toBe(false);
}, 20000);

it("recovers independent project memory after cancellation and resets the native thread on correction", async () => {
  const { runs, project, service, root, path } = fixture(120, false, true);
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  service.updateProjectRuntime(project.id, { ...project.runtimeConfig!, workspacePath: workspace });
  service.enableNativeWorkspace(project.id);
  const behavior = join(workspace, "fixture-behavior.json");
  writeFileSync(behavior, JSON.stringify({ mode: "hang", workspaceDocument: "# 中断前", dataDirectory: root }));
  const original = "这个原型以后一直保留顶栏。原型 v1 的首页保留旧筛选标签。";
  const versionedDecision = "保留旧筛选标签";
  let sendMemory!: (result: unknown) => void;
  vi.mocked(memoryProvider.extractProjectDecisions).mockImplementationOnce(() => new Promise(resolve => { sendMemory = resolve; }));
  const first = runs.start(project.id, { message: original, clientRequestId: "memory-cancel" });
  await until(() => existsSync(join(workspace, "GUIDE.md")));
  runs.cancel(first.id);
  await until(() => runs.get(first.id)?.status === "canceled");
  const scope = { kind: "deliverable", id: "prototype" };
  sendMemory({ operations: [
    { op: "add", scope, text: "一直保留顶栏", quote: original },
    { op: "add", scope: { ...scope, version: 1, page: "首页" }, text: versionedDecision, quote: "原型 v1 的首页保留旧筛选标签" }
  ] });
  await until(() => service.projectMemory.view(project.id)?.decisions.length === 2);
  expect(service.projectMemory.view(project.id)?.decisions[0]?.source).toEqual({ id: first.id, quote: original });
  const reopened = new ProjectService(new StateStore(path));
  const nextRuns = coordinator(reopened);
  writeFileSync(behavior, JSON.stringify({ delay: 120, dataDirectory: root, workspaceDocument: "# 新版" }));
  const second = nextRuns.start(project.id, { message: "把筛选区改紧凑些", clientRequestId: "memory-continue", viewed: { deliverableId: "prototype", version: 1 } });
  await until(() => nextRuns.get(second.id)?.status === "completed");
  writeFileSync(join(workspace, "USER.md"), "# 用户后来编辑");
  const third = nextRuns.start(project.id, { message: "查看用户修改", clientRequestId: "memory-disk-edit", viewed: { deliverableId: "prototype", version: 1 } });
  await until(() => nextRuns.get(third.id)?.status === "completed");
  const general = nextRuns.start(project.id, { message: "继续这个项目", clientRequestId: "memory-general-thread" });
  await until(() => nextRuns.get(general.id)?.status === "completed");
  const view = reopened.projectMemory.view(project.id)!;
  reopened.projectMemory.remove(project.id, view.decisions[0].id, "revoke", view.version);
  const last = nextRuns.start(project.id, { message: "继续这个项目", clientRequestId: "memory-new-thread" });
  await until(() => nextRuns.get(last.id)?.status === "completed");
  const calls = readFileSync(join(root, "inferences.ndjson"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  expect(calls[1].prompt).toContain("一直保留顶栏");
  expect(calls[1].prompt).toContain(versionedDecision);
  expect(calls[2].prompt).toContain("USER.md");
  expect(calls[2].threadId).toBe(calls[1].threadId);
  expect(calls[3].threadId).not.toBe(calls[2].threadId);
  expect(calls[3].prompt).toContain("一直保留顶栏");
  expect(calls[3].prompt).not.toContain(versionedDecision);
  expect(calls[4].threadId).not.toBe(calls[3].threadId);
  expect(calls[4].prompt).not.toContain("一直保留顶栏");
}, 20_000);

it("injects mandatory coding security rules, stages enabled specialist skills on demand, and resets native thread when custom skills change", async () => {
  const { runs, project, service, root } = fixture(100, false, true);
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  service.updateProjectRuntime(project.id, { ...project.runtimeConfig!, workspacePath: workspace });
  service.enableNativeWorkspace(project.id);
  const customId = "native-custom-" + randomUUID().slice(0, 8);
  service.saveWorkflowSkill({ id: customId, name: customId, description: "本轮自定义规则", body: "输出保持短句。", source: "user" });
  try {
    writeFileSync(join(workspace, "fixture-behavior.json"), JSON.stringify({ delay: 80, dataDirectory: root, text: "已核对技能索引" }));
    const run = runs.start(project.id, { message: "检查当前工程", clientRequestId: "native-skills-index-1" });
    await until(() => runs.get(run.id)?.status === "completed");
    service.setWorkflowSkillEnabled(customId, false);
    const nextRun = runs.start(project.id, { message: "停用自定义技能后继续检查", clientRequestId: "native-skills-index-2" });
    await until(() => runs.get(nextRun.id)?.status === "completed");
    const calls = readFileSync(join(root, "inferences.ndjson"), "utf8").trim().split("\n").map(line => JSON.parse(line));
    const prompt: string = calls[0].prompt;
    expect(prompt).toContain("SpecPilot mandatory coding skill: security-specialty-audit");
    expect(prompt).toContain("可用专项技能");
    expect(prompt).toContain(customId);
    expect(prompt).toContain("design-brief");
    expect(prompt).toContain("engineering-reliability");
    expect(prompt).toContain("frontend-design");
    expect(prompt).not.toContain("interactive-prototype");
    const staged = join(runs.store.directory(run.id), "references", "skills", "engineering-reliability", "SKILL.md");
    expect(existsSync(staged)).toBe(true);
    expect(readFileSync(staged, "utf8")).toContain("# Engineering reliability");
    expect(calls[1].threadId).not.toBe(calls[0].threadId);
    expect(calls[1].prompt).not.toContain(customId);
    expect(calls[1].prompt).toContain("frontend-design");
  } finally {
    service.deleteWorkflowSkill(customId);
  }
}, 20_000);

it("runs native workspace turns with configured non-Codex agent (Claude Code), restores verified private turn history, and resets when switching agents", async () => {
  const root = mkdtempSync(join(tmpdir(), "specpilot-claude-workspace-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  const logPath = join(workspace, "claude-calls.ndjson");
  const claudeCommand = join(root, "claude");
  const codexCommand = join(root, "codex");
  writeFileSync(claudeCommand, `#!${process.execPath}
const fs = require("node:fs");
const privatePath = require("node:path");
const path = require("node:path");
if (process.argv.includes("--help")) { process.stdout.write("--include-partial-messages --session-id --resume --settings\\n"); process.exit(0); }
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => {
 stdin += chunk; let n;
 while ((n = stdin.indexOf("\\n")) >= 0) {
  const value = JSON.parse(stdin.slice(0,n)); stdin = stdin.slice(n+1);
  if (value.type === 'control_request' && value.request?.subtype === 'initialize') console.log(JSON.stringify({type:'control_response',response:{subtype:'success',request_id:value.request_id,response:{current_permission_mode:'default'}}}));
  else if (value.type === 'user') execute(value);
 }
});
function execute(parsed) {
 const nativeArgs = process.argv.slice(2);
 const session = nativeArgs[nativeArgs.indexOf(nativeArgs.includes('--resume') ? '--resume' : '--session-id') + 1];
 const privateDir = privatePath.join(process.env.CLAUDE_CONFIG_DIR, 'projects', '-workspace'); fs.mkdirSync(privateDir, {recursive:true});
 const archive = privatePath.join(privateDir, session + '.jsonl');
 const restored = fs.existsSync(archive) ? fs.readFileSync(archive, 'utf8') : '';
 fs.appendFileSync(archive, JSON.stringify(parsed) + "\\n");
  const args = process.argv.slice(2);
  const resumeIndex = args.indexOf("--resume");
  const resumed = resumeIndex >= 0 ? args[resumeIndex + 1] : undefined;
  const text = parsed.message.content;
  const isSecond = text.includes("补充第二份说明");
  fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ resumed, prompt: text, session, restored }) + "\\n");
  fs.writeFileSync(path.join(process.cwd(), isSecond ? "NEXT.md" : "FIRST.md"), isSecond ? "# 第二轮" : "# 第一轮");
  fs.appendFileSync(archive, JSON.stringify({type:"assistant",message:{role:"assistant",content:[{type:"text",text:isSecond ? "已用 Claude 续聊更新" : "已用 Claude 写入初稿"}]}}) + "\\n");
  console.log(JSON.stringify({ type: "system", subtype: "init", session_id: session }));
  console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, session_id: session, result: isSecond ? "已用 Claude 续聊更新" : "已用 Claude 写入初稿" }));
}
`);
  chmodSync(claudeCommand, 0o700);
  writeFileSync(codexCommand, `#!${process.execPath}\nimport(${JSON.stringify(resolve("src/server/process/fixtures/codex-app-server.mjs"))});`);
  chmodSync(codexCommand, 0o700);
  writeFileSync(join(workspace, "fixture-behavior.json"), JSON.stringify({ delay: 60, workspaceDocument: "# Codex 接手", dataDirectory: root }));
  vi.spyOn(memoryProvider, "extractProjectDecisions").mockResolvedValue({ operations: [] });
  const state = emptyState();
  const project = {
    id: "project_claude_workspace", name: "Claude 主会话项目", type: "工具", summary: "同一工作区",
    materials: [], scope: [], missing: [], createdAt: new Date().toISOString(), workspacePath: workspace,
    runtimeConfig: { providerId: "claude", workspacePath: workspace, testCommand: "", buildCommand: "", lintCommand: "", typecheckCommand: "" },
    analysis: { summary: "同一工作区", coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, projectKind: "web-app", projectType: "工具", source: { providerId: "claude", providerName: "Claude Code", createdAt: new Date().toISOString() } }
  } as Project;
  state.projects = [project];
  state.settings.defaultProviderId = "claude";
  state.settings.workspacePath = workspace;
  state.settings.agentProfiles = state.settings.agentProfiles.map(profile =>
    profile.id === "claude" ? { ...profile, enabled: true, command: claudeCommand }
      : profile.id === "codex" ? { ...profile, enabled: true, command: codexCommand }
      : { ...profile, enabled: false });
  const store = new StateStore(join(root, "state.json"));
  store.write(state);
  const service = new ProjectService(store);
  service.enableNativeWorkspace(project.id);
  const runs = coordinator(service);
  const first = runs.start(project.id, { message: "生成第一版说明", clientRequestId: "claude-native-1" });
  await until(() => runs.get(first.id)?.status === "completed");
  expect(service.revisions(project.id)[0]).toMatchObject({
    reply: "已用 Claude 写入初稿",
    source: { providerId: "claude", providerName: "Claude Code" },
    workspaceTurn: { documents: ["FIRST.md"] }
  });
  const second = runs.start(project.id, { message: "补充第二份说明", clientRequestId: "claude-native-2" });
  await until(() => runs.get(second.id)?.status === "completed");
  const claudeCalls = readFileSync(logPath, "utf8").trim().split("\n").map(line => JSON.parse(line));
  expect(claudeCalls).toHaveLength(2);
  expect(claudeCalls[0].resumed).toBeUndefined();
  expect(claudeCalls[1].resumed).toBe(claudeCalls[0].session);
  expect(claudeCalls[1].restored).toContain("生成第一版说明");
  expect(claudeCalls[1].restored).toContain("已用 Claude 写入初稿");
  service.updateProjectRuntime(project.id, { ...project.runtimeConfig!, providerId: "codex" });
  const third = runs.start(project.id, { message: "切换到 Codex 继续", clientRequestId: "claude-native-to-codex" });
  await until(() => runs.get(third.id)?.status === "completed");
  expect(service.revisions(project.id)[0]?.source?.providerId).toBe("codex");
  const codexLog = () => readFileSync(join(root, "inferences.ndjson"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  expect(codexLog()[0].prompt).toContain("已用 Claude 续聊更新");
  const oldRule = "固定使用橙色导航";
  const current = service.get(project.id)!;
  current.memory = { version: 1, processed: [], pending: [], decisions: [
    { id: "D1", text: oldRule, status: "active", scope: { kind: "project" }, source: { id: "seed", quote: oldRule }, createdAt: new Date().toISOString() }
  ] };
  async function send(providerId: "claude" | "codex", message: string) {
    service.updateProjectRuntime(project.id, { ...project.runtimeConfig!, providerId });
    const record = runs.start(project.id, { message, clientRequestId: randomUUID() });
    await until(() => runs.get(record.id)?.status === "completed");
  }
  await send("claude", "已排除缓存和索引，接下来查事务。" + oldRule);
  await send("codex", "继续定位原因");
  const [initial, delta] = codexLog();
  // 1A: switching providers starts clean even when an older matching Codex
  // thread exists. Public investigation history still crosses the boundary.
  expect(delta.threadId).not.toBe(initial.threadId);
  expect(delta.prompt).toContain("recent_history");
  expect(delta.prompt).toContain("SpecPilot mandatory coding skill");
  expect(delta.prompt).toContain("已排除缓存和索引");
  expect(delta.prompt).toContain("补充第二份说明");
  await send("claude", "事务路径已经确认，接下来查写锁。" + oldRule);
  service.projectMemory.remove(project.id, "D1", "revoke", service.get(project.id)!.memory!.version);
  await send("codex", "继续最新排查");
  const fresh = codexLog().at(-1);
  expect(fresh.threadId).not.toBe(delta.threadId);
  expect(fresh.prompt).toContain("recent_history");
  expect(fresh.prompt).toContain("接下来查写锁");
  expect(fresh.prompt).not.toContain(oldRule);
  expect(fresh.prompt).toContain('"status":"revoked"');
  expect(fresh.prompt).toContain(JSON.stringify(service.projectMemory.view(project.id)!.decisions[0].invalidatedAt));

}, 20_000);

it("dispatches user-mentioned skills only for the current turn across Claude and Codex without re-invoking history", async () => {
  const root = mkdtempSync(join(tmpdir(), "specpilot-skill-dispatch-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  const claudePrompts: string[] = [];
  const claudeLog = join(workspace, "claude-prompts.ndjson");
  const claudeCommand = join(root, "claude");
  const codexCommand = join(root, "codex");
  writeFileSync(claudeCommand, `#!${process.execPath}
const fs = require("node:fs");
const privatePath = require("node:path");
if (process.argv.includes("--help")) { process.stdout.write("--include-partial-messages --session-id --resume --settings\\n"); process.exit(0); }
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => {
 stdin += chunk; let n;
 while ((n = stdin.indexOf("\\n")) >= 0) {
  const value = JSON.parse(stdin.slice(0,n)); stdin = stdin.slice(n+1);
  if (value.type === 'control_request' && value.request?.subtype === 'initialize') console.log(JSON.stringify({type:'control_response',response:{subtype:'success',request_id:value.request_id,response:{current_permission_mode:'default'}}}));
  else if (value.type === 'user') execute(value);
 }
});
function execute(parsed) {
 const nativeArgs = process.argv.slice(2);
 const session = nativeArgs[nativeArgs.indexOf(nativeArgs.includes('--resume') ? '--resume' : '--session-id') + 1];
 const privateDir = privatePath.join(process.env.CLAUDE_CONFIG_DIR, 'projects', '-workspace'); fs.mkdirSync(privateDir, {recursive:true});
 const archive = privatePath.join(privateDir, session + '.jsonl');
 const restored = fs.existsSync(archive) ? fs.readFileSync(archive, 'utf8') : '';
 fs.appendFileSync(archive, JSON.stringify(parsed) + "\\n");
  const prompt = parsed.message.content;
  fs.appendFileSync(${JSON.stringify(claudeLog)}, JSON.stringify({ prompt, restored }) + "\\n");
  console.log(JSON.stringify({ type: "system", subtype: "init", session_id: session }));
  console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, session_id: session, result: "已处理" }));
}
`);
  chmodSync(claudeCommand, 0o700);
  writeFileSync(codexCommand, `#!${process.execPath}\nimport(${JSON.stringify(resolve("src/server/process/fixtures/codex-app-server.mjs"))});`);
  chmodSync(codexCommand, 0o700);
  writeFileSync(join(workspace, "fixture-behavior.json"), JSON.stringify({ delay: 60, text: "Codex 已收到技能", dataDirectory: root }));
  vi.spyOn(memoryProvider, "extractProjectDecisions").mockResolvedValue({ operations: [] });
  const state = emptyState();
  const project = {
    id: "project_skill_dispatch", name: "点名技能夹具", type: "工具", summary: "Braid 测试",
    materials: [], scope: [], missing: [], createdAt: new Date().toISOString(), workspacePath: workspace,
    runtimeConfig: { providerId: "claude", workspacePath: workspace, testCommand: "", buildCommand: "", lintCommand: "", typecheckCommand: "" },
    analysis: { summary: "Braid 测试", coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, projectKind: "web-app", projectType: "工具", source: { providerId: "claude", providerName: "Claude Code", createdAt: new Date().toISOString() } }
  } as Project;
  state.projects = [project];
  state.settings.defaultProviderId = "claude";
  state.settings.workspacePath = workspace;
  state.settings.agentProfiles = state.settings.agentProfiles.map(profile =>
    profile.id === "claude" ? { ...profile, enabled: true, command: claudeCommand }
      : profile.id === "codex" ? { ...profile, enabled: true, command: codexCommand }
      : { ...profile, enabled: false });
  const store = new StateStore(join(root, "state.json"));
  store.write(state);
  const service = new ProjectService(store);
  service.enableNativeWorkspace(project.id);
  const runs = coordinator(service);

  const turn1 = runs.start(project.id, { message: "/frontend-design 根据项目生成一个原型", clientRequestId: "skill-dispatch-1" });
  await until(() => runs.get(turn1.id)?.status === "completed");
  const turn2 = runs.start(project.id, { message: "把标题改短一些", clientRequestId: "skill-dispatch-2" });
  await until(() => runs.get(turn2.id)?.status === "completed");

  claudePrompts.push(...readFileSync(claudeLog, "utf8").trim().split("\n").map(line => JSON.parse(line).prompt as string));
  expect(claudePrompts).toHaveLength(2);
  expect(claudePrompts[0]).toContain("本轮用户明确点名使用的技能");
  expect(claudePrompts[0]).toContain("frontend-design");
  expect(claudePrompts[0]).toContain("「技能 frontend-design」 根据项目生成一个原型");
  expect(claudePrompts[1]).not.toContain("本轮用户明确点名使用的技能");
  expect(JSON.parse(readFileSync(claudeLog, "utf8").trim().split("\n")[1]).restored).toContain("「技能 frontend-design」");
  expect(claudePrompts[1].slice(claudePrompts[1].indexOf("最近对话摘要"))).not.toContain("/frontend-design");

  service.updateProjectRuntime(project.id, { ...project.runtimeConfig!, providerId: "codex" });
  const turn3 = runs.start(project.id, { message: "/engineering-reliability 检查错误边界", clientRequestId: "skill-dispatch-3" });
  await until(() => runs.get(turn3.id)?.status === "completed");
  const codexCalls = readFileSync(join(root, "inferences.ndjson"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  expect(codexCalls.at(-1)?.prompt).toContain("本轮用户明确点名使用的技能");
  expect(codexCalls.at(-1)?.prompt).toContain("engineering-reliability");
}, 20_000);

it("completes embedded workspace Q&A and reads only the turn's staged references over local HTTP", async () => {
  const { root, service, project, runs } = fixture();
  const workspace = join(root, "work");
  mkdirSync(workspace);
  service.updateProjectRuntime(project.id, { ...project.runtimeConfig!, workspacePath: workspace, providerId: "embedded" });
  service.enableNativeWorkspace(project.id);
  const active = service.get(project.id)!;
  active.materials = [{ id: "brief", label: "brief", name: "brief.md", type: "document" } as Project["materials"][number]];
  active.selectedStarter = { id: "fixture-starter", label: "示例" };
  active.workspaceAcceptance = { version: 2, scenarios: [{ name: "刷新保留", path: "index.html", steps: [{ action: "reload" }, { action: "text", selector: "#result", value: "已保存" }] }] };
  service.recoverDiscussion(project.id, { id: "prior-acceptance", message: "生成", reply: "等待验收", source: { providerId: "fixture", providerName: "Fixture", createdAt: new Date().toISOString() }, run: { id: "prior-acceptance", startedAt: Date.now(), tools: [] }, workspaceTurn: {
    files: [], documents: [], previews: [], security: "passed", acceptance: { version: 1, checkedAt: new Date().toISOString(), status: "failed", results: [{ name: "刷新保留", path: "index.html", viewport: "mobile", status: "failed", detail: "REFRESH_PERSISTENCE_SENTINEL 第 2 步" }] }
  } });
  active.materials.push({ ...active.materials[0], id: "drawing", name: "screen.png" });
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lJ5/zQAAAABJRU5ErkJggg==", "base64");
  vi.spyOn(service, "downloadProjectMaterial").mockImplementation((_projectId, id) => id === "drawing"
    ? { name: "screen.png", mimeType: "image/png", content: png }
    : { name: "brief.md", mimeType: "text/markdown", content: Buffer.from("资料甲") });
  const specialist = registry.listNativeWorkspaceSkills({})[0];
  const referenceRoot = realpathSync(root);
  writeFileSync(join(referenceRoot, "guide.md"), "专项参考丁");
  vi.spyOn(registry, "listNativeWorkspaceSkills").mockReturnValue([{ ...specialist, referencesDirectory: referenceRoot, referencePaths: ["guide.md"] }]);
  const catalog = service.prototypeGenerationOptions(project.id);
  vi.spyOn(service, "prototypeGenerationOptions").mockReturnValue({ ...catalog, starters: [
    { ...catalog.starters[0], id: "fixture-starter", label: "示例", files: [{ path: "sample.md", label: "样板", mimeType: "text/markdown", role: "template", size: Buffer.byteLength("样板乙"), content: "样板乙" }] }
  ] });
  const requests: Array<{ messages: Array<{ role: string; content: string }>; tools: Array<{ function: { name: string } }> }> = [];
  const local = express();
  local.use(express.json({ limit: "1mb" }));
  local.post("/v1/chat/completions", (req, res) => {
    requests.push(req.body);
    const call = (path: string, i: number) => ({ id: "tool-" + i, type: "function", function: { name: "read_task_context", arguments: JSON.stringify({ path }) } });
    const msg = requests.length === 2 ? { tool_calls: [call("index.json", 0)] }
      : requests.length === 3 ? (() => {
        const paths = JSON.parse(JSON.parse(req.body.messages.at(-1).content).content) as string[];
        return { tool_calls: ["references/1-brief.md", "references/starter/sample.md",
          paths.find(p => p.endsWith("/SKILL.md")) ?? "missing", paths.find(p => p.endsWith("/references/guide.md")) ?? "missing", "../state.json"].map(call) };
      })() : { content: requests.length === 1 ? "直接回答" : "已核对三份资料" };
    res.json({ choices: [{ message: msg }] });
  });
  const server = local.listen(0, "127.0.0.1");
  try {
    await new Promise<void>(r => server.once("listening", r));
    const endpoint = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/v1";
    const settings = service.settingsForProject(active);
    vi.spyOn(service, "settingsForProject").mockReturnValue({ ...settings, defaultProviderId: "embedded", agentRouting: { ...settings.agentRouting, thinking: { providerId: "embedded" } },
      agentProfiles: [{ id: "embedded", kind: "model", enabled: true, name: "模拟模型", endpoint, model: "fixture", capabilities: ["analysis"] }] });
    for (const [i, message] of ["只回答一个问题", "读取附件、样板和技能说明"].entries()) {
      const record = runs.start(project.id, { message, clientRequestId: "embedded-local-" + i });
      await until(() => conversationIsTerminal(runs.get(record.id)!.status));
      expect(runs.get(record.id), JSON.stringify(runs.get(record.id)?.error)).toMatchObject({ status: "completed",
        result: { revision: { reply: i === 0 ? "直接回答" : "已核对三份资料", workspaceTurn: { files: [] } } } });
    }
    expect(requests).toHaveLength(4);
    expect(JSON.stringify(requests[0].messages)).toContain("REFRESH_PERSISTENCE_SENTINEL");
    expect(JSON.stringify(requests[0].messages)).toContain("#result");
    expect(requests[0].tools.map(t => t.function.name)).not.toContain("complete_step");
    expect(requests[0].messages[0].content).not.toContain("S1");
    expect(requests[0].messages.find(m => m.role === "user")?.content).toEqual(expect.arrayContaining([
      { type: "image_url", image_url: { url: "data:image/png;base64," + png.toString("base64") } }
    ]));
    const results = requests[3].messages.filter(m => m.role === "tool").slice(-5);
    expect(results.slice(0, 2).map(m => JSON.parse(m.content).content)).toEqual(["资料甲", "样板乙"]);
    expect(JSON.parse(results[2].content).path).toMatch(/skills\/.+\/SKILL.md$/);
    expect(JSON.parse(results[2].content).content.length).toBeGreaterThan(10);
    expect(JSON.parse(results[3].content).content).toBe("专项参考丁");
    expect(results[4].content).toContain("索引中没有");
    expect(readdirSync(workspace)).toEqual([]);
  } finally { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
});

it("recovers interrupted embedded commands without treating command output as the model final", async () => {
  const { root, service, project, runs } = fixture();
  runs.close();
  const ws = join(root, "model-work");
  mkdirSync(ws);
  const workspace = realpathSync(ws);
  service.updateProjectRuntime(project.id, { ...project.runtimeConfig!, workspacePath: workspace, providerId: "embedded" });
  service.enableNativeWorkspace(project.id);
  const { recordWorkspaceBaseline } = await import("./workspace-turn-files");
  const { runDurableProcess, readDurableRecord } = await import("./process/durable-process");
  const record = runs.store.create({ projectId: project.id, message: "执行并解释", clientRequestId: "model-interrupted-command", mode: "discussion",
    native: { root: workspace, binding: "embedded-fixture", embedded: true } });
  runs.store.update(record.id, { status: "running" });
  recordWorkspaceBaseline(runs.store.directory(record.id), workspace);
  const command = runDurableProcess({ command: process.execPath, args: ["-e", "require('fs').writeFileSync('partial.txt','partial');setInterval(()=>{},1000)"], cwd: workspace,
    env: { PATH: process.env.PATH, HOME: workspace }, workspaceSandbox: true, workspaceNetwork: "local", timeout: 15000 },
    { root: service.agentProcessRoot(), isCurrent: () => true, onStart: process => { runs.store.update(record.id, { process }); }, onProgress: () => {} });
  await until(() => existsSync(join(workspace, "partial.txt")));
  const next = coordinator(service);
  await until(() => conversationIsTerminal(next.get(record.id)!.status), 12000);
  await command;
  const result = next.get(record.id)!;
  expect(result).toMatchObject({ status: "failed", error: { code: "DISCUSSION_INTERRUPTED", message: expect.stringContaining("重新发起请求") } });
  expect(readDurableRecord(result.process!)?.status).toBe("exited");
  expect(service.revisions(project.id)[0]).toMatchObject({ workspaceTurn: { incomplete: true, files: [{ path: "partial.txt" }] } });
  expect(result.result).toBeUndefined();
});

it.each(["approve", "reject", "cancel", "disabled"])("native embedded MCP uses the project confirmation queue: %s", async decision => {
  const { root, service, project, runs } = fixture();
  const ws = join(root, "native-mcp"); mkdirSync(ws);
  service.updateProjectRuntime(project.id, { ...project.runtimeConfig!, workspacePath: ws, providerId: "embedded" });
  service.enableNativeWorkspace(project.id);
  const { mcpConfigFingerprint } = await import("../services/mcpClient");
  const { agentMcpApprovals } = await import("./agent-mcp-approval");
  const mcp = { id: "fixture", label: "Fixture", transport: "stdio" as const, command: process.execPath, enabled: true };
  const server = { ...mcp, test: { status: "passed" as const, configFingerprint: mcpConfigFingerprint(mcp), tools: [{ name: "lookup", inputSchema: { type: "object" as const, properties: { key: { type: "string" } }, required: ["key"] } }] } };
  service.get(project.id)!.mcpAllowedServerIds = decision === "disabled" ? [] : [mcp.id];
  const settings = service.settingsForProject(project);
  vi.spyOn(service, "settingsForProject").mockReturnValue({ ...settings, agentRouting: { ...settings.agentRouting, thinking: { providerId: "embedded" } }, defaultProviderId: "embedded",
    agentProfiles: [{ id: "embedded", name: "model", kind: "model", enabled: true, endpoint: "http://model.test/v1", model: "fixture", capabilities: ["analysis"] }], mcpServers: [server] });
  vi.spyOn(service, "mcpServers").mockReturnValue([server]);
  const call = vi.spyOn(service, "callMcpTool").mockResolvedValue({ result: { content: [] }, evidence: { id: "evidence", status: "passed", serverId: "fixture", toolName: "lookup", argumentsHash: "hash", startedAt: "", finishedAt: "" } } as Awaited<ReturnType<typeof service.callMcpTool>>);
  let count = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    const tool = body.tools.find((t: { function: { name: string } }) => t.function.name.startsWith("mcp_"));
    if (decision === "disabled") expect(tool).toBeUndefined(); else expect(tool).toBeDefined();
    const message = count++ === 0 && tool ? { tool_calls: [{ id: "mcp", function: { name: tool.function.name, arguments: JSON.stringify({ key: "exact-args" }) } }] } : { content: "本轮结束" };
    return Response.json({ choices: [{ message }] });
  });
  const run = runs.start(project.id, { message: "调用工具查询", clientRequestId: "mcp-" + decision });
  try {
    if (decision !== "disabled") {
      await until(() => agentMcpApprovals(service).list(project.id).length === 1);
      const pending = agentMcpApprovals(service).list(project.id)[0];
      expect(pending).toMatchObject({ taskId: run.id, arguments: { key: "exact-args" } });
      expect(call).not.toHaveBeenCalled();
      expect(agentMcpApprovals(service).decide("foreign", pending.id, true)).toBe(false);
      if (decision === "cancel") runs.cancel(run.id);
      else expect(agentMcpApprovals(service).decide(project.id, pending.id, decision === "approve")).toBe(true);
    }
    await until(() => conversationIsTerminal(runs.get(run.id)!.status));
    expect(call).toHaveBeenCalledTimes(decision === "approve" ? 1 : 0);
    expect(agentMcpApprovals(service).list(project.id)).toEqual([]);
    expect(runs.get(run.id)?.status).toBe(decision === "cancel" ? "canceled" : "completed");
  } finally { if (!conversationIsTerminal(runs.get(run.id)!.status)) { runs.cancel(run.id); await until(() => conversationIsTerminal(runs.get(run.id)!.status)); } }
});
