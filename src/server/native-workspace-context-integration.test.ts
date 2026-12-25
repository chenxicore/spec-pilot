// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Project } from "../domain/project/types";
import { ANALYSIS_IMAGE_MAX_BYTES, ANALYSIS_IMAGE_MAX_COUNT } from "../domain/material/analysisImage";
import * as memoryProvider from "../services/provider-project-memory";
import * as skills from "../services/workflowRegistry";
import { ProjectService } from "../services/projectService";
import { StateStore, emptyState } from "./stateStore";
import { ConversationRuns } from "./conversation-runs";
import { conversationIsTerminal } from "./conversation-run-store";
import { readDurableRecord } from "./process/durable-process";

type WireTurn = { prompt: string; images: number; bytes: number; threadId: string; restored?: number };
const roots: string[] = [], runners: ConversationRuns[] = [], servers: Server[] = [];
const metrics: Array<{ provider: string; firstChars: number; secondChars: number; firstBytes: number; secondBytes: number; images: number[] }> = [];
const listNativeSkills = skills.listNativeWorkspaceSkills;
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jA1sAAAAASUVORK5CYII=", "base64");
async function until(check: () => boolean, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  while (!check()) { if (Date.now() > deadline) throw new Error("1A fixture timed out"); await new Promise(resolve => setTimeout(resolve, 25)); }
}
afterEach(async () => {
  for (const runner of runners) {
    for (const run of runner.store.pendingRuns()) runner.cancel(run.id);
    await until(() => runner.store.pendingRuns().length === 0);
    runner.close();
  }
  runners.length = 0;
  for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  vi.restoreAllMocks(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true }));
});

async function fixture(provider: "codex" | "claude" = "codex") {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "specpilot-1a-wire-"))); roots.push(root);
  const workspace = join(root, "workspace"); mkdirSync(workspace);
  const received: WireTurn[] = [];
  const receiver = createServer(async (req, res) => {
    let body = ""; for await (const chunk of req) body += chunk;
    const value = JSON.parse(body);
    const content = value.input.message.content;
    received.push({ prompt: typeof content === "string" ? content : content.filter((item: { type: string }) => item.type === "text").map((item: { text: string }) => item.text).join("\n"),
      images: Array.isArray(content) ? content.filter(item => item.type === "image").length : 0,
      bytes: Buffer.byteLength(JSON.stringify(value.input)), threadId: value.id, restored: value.restored });
    res.end("ok");
  });
  await new Promise<void>(resolve => receiver.listen(0, "127.0.0.1", resolve)); servers.push(receiver);
  const url = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`;
  const codex = join(root, "codex"), claude = join(root, "claude");
  writeFileSync(codex, `#!${process.execPath}\nimport(${JSON.stringify(resolve("src/server/process/fixtures/codex-app-server.mjs"))});`);
  // Executed through the real OS sandbox/supervisor. Receives stream-json on
  // stdin, reads the restored private transcript, then writes the next archive.
  writeFileSync(claude, `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const args = process.argv.slice(2);
if (args.includes('--help')) { console.log('--session-id --resume --settings --include-partial-messages'); process.exit(0); }
if (args.includes('--version')) { console.log('fixture 1A'); process.exit(0); }
let data = ''; process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
 data += chunk; let n;
 while ((n = data.indexOf('\\n')) >= 0) {
  const input = JSON.parse(data.slice(0,n)); data = data.slice(n+1);
  if (input.type === 'control_request' && input.request?.subtype === 'initialize') console.log(JSON.stringify({type:'control_response',response:{subtype:'success',request_id:input.request_id,response:{current_permission_mode:'manual'}}}));
  else if (input.type === 'user') void execute(input);
 }
});
async function execute(input) {
 const id = args[args.indexOf(args.includes('--resume') ? '--resume' : '--session-id') + 1];
 const dir = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', '-workspace'); fs.mkdirSync(dir, {recursive:true});
 const file = path.join(dir, id + '.jsonl'); const old = fs.existsSync(file) ? fs.readFileSync(file,'utf8') : '';
 await fetch(${JSON.stringify(url)}, {method:'POST', body:JSON.stringify({input,id,restored:old.trim() ? old.trim().split('\\n').length : 0})});
 fs.appendFileSync(file, JSON.stringify(input) + '\\n');
 const behavior = JSON.parse(fs.readFileSync('fixture-behavior.json','utf8'));
 console.log(JSON.stringify({type:'system',subtype:'init',session_id:id}));
 if (behavior.mode === 'hang') { setInterval(()=>{},100); return; }
 if (behavior.mode === 'drop-turn') { process.exit(2); }
 if (behavior.mode === 'malformed') { console.log('{broken'); process.exit(0); }
 setTimeout(()=>console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,session_id:id,result:'已核对'})), behavior.delay || 30);
}`);
  chmodSync(codex, 0o700); chmodSync(claude, 0o700);
  const behavior = (mode = "", extra: Record<string, unknown> = {}) => writeFileSync(join(workspace, "fixture-behavior.json"), JSON.stringify({ delay: 30, dataDirectory: root, mode, ...extra }));
  behavior();
  vi.spyOn(memoryProvider, "extractProjectDecisions").mockResolvedValue({ operations: [] });
  const state = emptyState();
  // Other suites temporarily create user skills in the shared skill directory.
  // Pin this transport scenario to the real built-in catalog, including across
  // a StateStore reopen, instead of letting unrelated tests change its binding.
  const skillCatalog = listNativeSkills(state.settings).filter(skill => skill.source === "built-in");
  vi.spyOn(skills, "listNativeWorkspaceSkills").mockReturnValue(skillCatalog);
  const project = { id: "project_1a", name: "1A isolated", type: "工具", summary: "上下文传输", nativeWorkspace: true,
    materials: [], scope: [], missing: [], createdAt: new Date().toISOString(), workspacePath: workspace,
    memory: { version: 1, pending: [], decisions: [{ id: "d1", scope: { kind: "project" }, text: "保留检索功能", source: { id: "original", quote: "保留检索功能" }, status: "active", createdAt: new Date().toISOString() }] },
    runtimeConfig: { providerId: provider, workspacePath: workspace, testCommand: "", buildCommand: "", lintCommand: "", typecheckCommand: "" },
    analysis: { summary: "上下文传输", coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, projectKind: "web-app", projectType: "工具", source: { providerId: "fixture", providerName: "Fixture", createdAt: new Date().toISOString() } }
  } as Project;
  state.projects = [project]; state.settings.defaultProviderId = provider; state.settings.workspacePath = workspace;
  state.settings.agentProfiles = state.settings.agentProfiles.map(profile => profile.id === "codex" || profile.id === "claude"
    ? { ...profile, enabled: true, command: profile.id === "codex" ? codex : claude } : { ...profile, enabled: false });
  const statePath = join(root, "state.json"), store = new StateStore(statePath); store.write(state);
  const service = new ProjectService(store), runs = new ConversationRuns(service); runners.push(runs);
  const files = new Map<string, { name: string; mimeType: string; content: Buffer }>();
  vi.spyOn(service, "downloadProjectMaterial").mockImplementation((_project, id) => {
    const file = files.get(id); return file && { ...file, content: Buffer.from(file.content) };
  });
  const addImage = (name = "design.png", bytes = png, mimeType = "image/png") => {
    const id = name;
    if (!files.has(id)) service.get(project.id)!.materials.push({ id, name, label: name === "design.png" ? "设计参考" : name, type: "document" } as Project["materials"][number]);
    files.set(id, { name, mimeType, content: bytes });
  };
  const calls = (): WireTurn[] => provider === "claude" ? received : !existsSync(join(root, "requests.ndjson")) ? [] :
    readFileSync(join(root, "requests.ndjson"), "utf8").trim().split("\n").map(line => JSON.parse(line)).filter(row => row.method === "turn/start")
      .map(row => ({ prompt: row.params.input[0].text, images: row.params.input.filter((item: { type: string }) => item.type === "localImage").length,
        bytes: Buffer.byteLength(JSON.stringify(row)), threadId: row.params.threadId }));
  const send = async (message = "继续核对") => {
    const run = runs.start(project.id, { message, clientRequestId: randomUUID() });
    await until(() => conversationIsTerminal(runs.store.get(run.id)!.status));
    const result = runs.store.get(run.id)!;
    expect(result.status, JSON.stringify(result.error)).toBe("completed"); return result;
  };
  return { root, workspace, service, runs, project: service.get(project.id)!, statePath, behavior, calls, send, addImage, files, skillCatalog };
}

describe.each(["codex", "claude"] as const)("1A actual %s transport", provider => {
  it("initializes fully, resumes with smaller actual input, retains references and selects new/changed/named images", async () => {
    const f = await fixture(provider); f.addImage();
    const first = await f.send(); const second = await f.send();
    const [a, b] = f.calls();
    expect(a.prompt).toContain("SpecPilot mandatory coding skill"); expect(a.prompt).toContain("保留检索功能"); expect(a.prompt).toContain("可用专项技能");
    expect(b.prompt).not.toContain("SpecPilot mandatory coding skill"); expect(b.prompt).not.toContain("保留检索功能"); expect(b.prompt).not.toContain("可用专项技能");
    expect(b.threadId).toBe(a.threadId); expect([a.images, b.images]).toEqual([1, 0]);
    expect(b.prompt.length).toBeLessThan(a.prompt.length * 0.5);
    expect(readFileSync(join(f.runs.store.directory(second.id), "references", "1-design.png"))).toEqual(png);
    expect(b.prompt).toContain("未重复附带的图片仍在本轮 references/");
    expect(second.native?.completed?.contextBaseline).toEqual(first.native?.completed?.contextBaseline);
    if (provider === "claude") {
      expect(b.restored).toBe(1); expect(second.native?.completed?.archiveToken).toBeTruthy();
      expect(readFileSync(join(second.process!.recordPath!, "claude-session.jsonl"), "utf8")).toContain("保留检索功能");
    }
    metrics.push({ provider, firstChars: a.prompt.length, secondChars: b.prompt.length, firstBytes: a.bytes, secondBytes: b.bytes, images: [a.images, b.images] });
    console.info("1A_WIRE_METRICS", JSON.stringify(metrics.at(-1)));
    if (process.env.SPECPILOT_1A_METRICS) writeFileSync(process.env.SPECPILOT_1A_METRICS, JSON.stringify(metrics, null, 2));
    f.addImage("new.png"); await f.send(); expect(f.calls().at(-1)?.images).toBe(1);
    await f.send("请比较 design.png"); expect(f.calls().at(-1)?.images).toBe(1);
    await f.send("再看设计参考"); expect(f.calls().at(-1)?.images).toBe(1);
    f.addImage("design.png", Buffer.concat([png, Buffer.from("changed")])); await f.send(); expect(f.calls().at(-1)?.images).toBe(1);
    await f.send(); expect(f.calls().at(-1)?.images).toBe(0);
  }, 60_000);

  it("delivers changed and cleared checks, starter and acceptance sections without retaining old values", async () => {
    const f = await fixture(provider);
    const starter = { id: "chosen", label: "参考样板", files: [{ path: "index.html", content: "<html></html>" }] };
    vi.spyOn(f.service, "prototypeGenerationOptions").mockReturnValue({ starters: [starter] } as ReturnType<ProjectService["prototypeGenerationOptions"]>);
    f.project.selectedStarter = { id: "chosen" } as Project["selectedStarter"];
    f.project.runtimeConfig!.testCommand = "pnpm test:old";
    await f.send();
    f.project.runtimeConfig!.testCommand = "pnpm test:new";
    f.project.workspaceAcceptance = { version: 1, scenarios: [{ name: "页面内容", path: "index.html", steps: [{ action: "text", selector: "h1", value: "结果" }] }] };
    await f.send();
    expect(f.calls()[1].threadId).toBe(f.calls()[0].threadId);
    expect(f.calls()[1].prompt).toContain("pnpm test:new"); expect(f.calls()[1].prompt).toContain("页面内容");
    expect(f.calls()[1].prompt).not.toContain("pnpm test:old"); expect(f.calls()[1].prompt).not.toContain("SpecPilot mandatory coding skill");
    f.project.selectedStarter = undefined; f.project.runtimeConfig!.testCommand = ""; f.project.workspaceAcceptance = undefined;
    await f.send();
    const last = f.calls().at(-1)!;
    expect(last.threadId).toBe(f.calls()[0].threadId); expect(last.prompt).toContain("当前未选择样板");
    expect(last.prompt).toContain("项目验证命令当前为空"); expect(last.prompt).toContain("当前没有已确认的业务验收步骤");
    expect(last.prompt).not.toContain("pnpm test:new");
  }, 60_000);

  it.each(["drop-turn", "hang", "timeout", "protocol"])("keeps the committed baseline after %s and re-delivers changes on retry", async mode => {
    const f = await fixture(provider); f.addImage(); const first = await f.send();
    const baseline = first.native!.completed!.contextBaseline;
    f.addImage("new.png"); f.project.runtimeConfig!.testCommand = "pnpm test:changed";
    f.behavior(mode === "protocol" ? provider === "codex" ? "turn-error" : "malformed" : mode === "timeout" ? "hang" : mode);
    if (mode === "timeout") {
      const create = f.runs.store.create.bind(f.runs.store);
      vi.spyOn(f.runs.store, "create").mockImplementationOnce(input => {
        const run = create(input);
        return f.runs.store.update(run.id, { deadlineAt: new Date(Date.now() + 3000).toISOString() })!;
      });
    }
    const run = f.runs.start(f.project.id, { message: "核对更新", clientRequestId: randomUUID() });
    await until(() => f.calls().length === 2);
    expect(f.runs.store.get(run.id)?.native?.completed?.contextBaseline).toBeUndefined();
    if (mode === "hang") f.runs.cancel(run.id);
    await until(() => conversationIsTerminal(f.runs.store.get(run.id)!.status));
    const failed = f.runs.store.get(run.id)!;
    expect(failed.status).toBe(mode === "hang" ? "canceled" : "failed");
    if (mode === "timeout") expect(failed.error?.code).toBe("AGENT_TIMEOUT");
    expect(failed.native?.completed?.contextBaseline).toBeUndefined();
    expect(f.runs.store.get(first.id)?.native?.completed?.contextBaseline).toEqual(baseline);
    expect(readDurableRecord(failed.process!)?.status).toBe("exited");
    const processRecord = readDurableRecord(failed.process!)!;
    expect(() => process.kill(-processRecord.pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    f.behavior(); const third = await f.send();
    const last = f.calls().at(-1)!;
    expect(last.prompt).toContain("pnpm test:changed"); expect(last.images).toBe(provider === "claude" ? 1 : 2);
    expect(Object.keys(third.native!.completed!.contextBaseline!.images)).toHaveLength(2);
    if (provider === "claude") { expect(last.threadId).toBe(f.calls()[0].threadId); expect(last.restored).toBe(1); }
    else { expect(last.threadId).not.toBe(f.calls()[0].threadId); expect(last.prompt).toContain("SpecPilot mandatory coding skill"); }
  }, 60_000);

  it("falls back to full delivery for old thread records without a context baseline", async () => {
    const f = await fixture(provider); f.addImage(); const first = await f.send();
    const legacy = structuredClone(first); delete legacy.native!.completed!.contextBaseline;
    writeFileSync(join(f.runs.store.directory(first.id), "record.json"), JSON.stringify(legacy));
    await f.send();
    const last = f.calls().at(-1)!;
    expect(last.threadId).toBe(f.calls()[0].threadId); expect(last.images).toBe(1);
    expect(last.prompt).toContain("SpecPilot mandatory coding skill"); expect(last.prompt).toContain("保留检索功能");
  }, 60_000);

  it("recovers a detached completed turn and promotes exactly its prepared input after Bridge takeover", async () => {
    const f = await fixture(provider); f.addImage(); await f.send();
    f.addImage("new.png"); f.project.runtimeConfig!.testCommand = "pnpm test:recovery";
    // Persist the test project inputs before simulating a new Bridge runtime.
    f.service.updateProjectRuntime(f.project.id, f.project.runtimeConfig!);
    f.behavior("", { delay: 1500 });
    const run = f.runs.start(f.project.id, { message: "继续", clientRequestId: randomUUID() });
    await until(() => f.calls().length === 2);
    const pending = f.runs.store.get(run.id)!.native!.pendingContext;
    expect(pending).toBeTruthy(); expect(f.runs.store.get(run.id)?.native?.completed?.contextBaseline).toBeUndefined();
    f.runs.close(); runners.splice(runners.indexOf(f.runs), 1);
    vi.spyOn(f.service, "isCurrentRuntime").mockReturnValue(false);
    const nextService = new ProjectService(new StateStore(f.statePath));
    vi.spyOn(nextService, "downloadProjectMaterial").mockImplementation((_id, id) => {
      const file = f.files.get(id); return file && { ...file, content: Buffer.from(file.content) };
    });
    const next = new ConversationRuns(nextService); runners.push(next);
    await until(() => conversationIsTerminal(next.store.get(run.id)!.status));
    expect(next.store.get(run.id)).toMatchObject({ status: "completed", native: { completed: { contextBaseline: pending } } });
    expect(next.store.get(run.id)?.native?.pendingContext).toBeUndefined(); expect(f.calls()).toHaveLength(2);
    f.behavior();
    const third = next.start(f.project.id, { message: "继续", clientRequestId: randomUUID() });
    await until(() => conversationIsTerminal(next.store.get(third.id)!.status));
    expect(next.store.get(third.id)?.status).toBe("completed");
    expect(f.calls().at(-1)?.images).toBe(0); expect(f.calls().at(-1)?.prompt).not.toContain("pnpm test:recovery");
  }, 60_000);
});

it.each(["count", "size", "format", "mime"])("rejects invalid images before launch, even on resume: %s", async kind => {
  const f = await fixture(); f.addImage(); await f.send();
  if (kind === "count") for (let i = 1; i <= ANALYSIS_IMAGE_MAX_COUNT; i++) f.addImage(`extra-${i}.png`);
  if (kind === "size") f.addImage("design.png", Buffer.alloc(ANALYSIS_IMAGE_MAX_BYTES + 1));
  if (kind === "format") f.addImage("design.png", Buffer.from("invalid png"));
  if (kind === "mime") f.addImage("design.png", png, "image/jpeg");
  const run = f.runs.start(f.project.id, { message: "继续", clientRequestId: randomUUID() });
  await until(() => conversationIsTerminal(f.runs.store.get(run.id)!.status));
  expect(f.runs.store.get(run.id)).toMatchObject({ status: "failed", error: { code: "INVALID_VISUAL_REFERENCE" } });
  expect(f.runs.store.get(run.id)?.process).toBeUndefined(); expect(f.calls()).toHaveLength(1);
}, 30_000);

it("reinitializes on skill removal, decision revocation, model switch and rollback boundary", async () => {
  const f = await fixture(); f.addImage();
  await f.send();
  vi.mocked(skills.listNativeWorkspaceSkills).mockReturnValue(f.skillCatalog.filter(skill => skill.id !== "frontend-design"));
  await f.send();
  expect(f.calls()[1].threadId).not.toBe(f.calls()[0].threadId); expect(f.calls()[1].prompt).not.toContain("frontend-design");
  const memory = f.service.projectMemory.view(f.project.id)!;
  f.service.projectMemory.remove(f.project.id, "d1", "revoke", memory.version);
  await f.send();
  expect(f.calls()[2].threadId).not.toBe(f.calls()[1].threadId); expect(f.calls()[2].prompt).not.toContain("保留检索功能");
  const settings = f.service.settingsForProject.bind(f.service);
  const model = "fixture-v2";
  vi.spyOn(f.service, "settingsForProject").mockImplementation(project => ({ ...settings(project), agentProfiles: settings(project).agentProfiles.map(p => p.id === "codex" ? { ...p, model } : p) }));
  await f.send(); expect(f.calls()[3].threadId).not.toBe(f.calls()[2].threadId);
  // The same reset boundary is written by the existing rollback path (also
  // exercised with real file restoration in conversation-runs.test.ts).
  f.service.get(f.project.id)!.nativeWorkspaceThreadResetAt = new Date().toISOString();
  await f.send(); expect(f.calls()[4].threadId).not.toBe(f.calls()[3].threadId);
  for (const call of f.calls()) { expect(call.prompt).toContain("SpecPilot mandatory coding skill"); expect(call.images).toBe(1); }
}, 60_000);

it("rebuilds after decision supersession and never shares delivery baselines between providers", async () => {
  const f = await fixture(); f.addImage(); await f.send();
  const replacement = "改用分类浏览";
  vi.mocked(memoryProvider.extractProjectDecisions).mockResolvedValueOnce({ operations: [{ op: "supersede", targetId: "d1", scope: { kind: "project" }, text: replacement, quote: replacement }] });
  f.service.acceptMemory(f.project.id, { id: randomUUID(), text: replacement });
  await until(() => f.service.projectMemory.view(f.project.id)?.decisions.some(d => d.status === "superseded") === true);
  await f.send();
  expect(f.calls()[1].threadId).not.toBe(f.calls()[0].threadId);
  expect(f.calls()[1].prompt).toContain(replacement); expect(f.calls()[1].prompt).not.toContain("保留检索功能");
  const settings = f.service.settingsForProject.bind(f.service);
  let provider: "codex" | "claude" = "claude";
  vi.spyOn(f.service, "settingsForProject").mockImplementation(project => ({ ...settings(project), defaultProviderId: provider }));
  const switched = await f.send();
  expect(switched.native?.completed?.archiveToken).toBeTruthy();
  const transcript = readFileSync(join(switched.process!.recordPath!, "claude-session.jsonl"), "utf8");
  expect(transcript).toContain("SpecPilot mandatory coding skill"); expect(transcript).toContain(replacement);
  const delivered = JSON.parse(transcript.trim()).message.content;
  expect(delivered.filter((block: { type: string }) => block.type === "image")).toHaveLength(1);
  provider = "codex";
  await f.send();
  expect(f.calls().at(-1)?.threadId).not.toBe(f.calls()[1].threadId);
  expect(f.calls().at(-1)?.prompt).toContain("SpecPilot mandatory coding skill");
  expect(f.calls().at(-1)?.images).toBe(1);
}, 60_000);
