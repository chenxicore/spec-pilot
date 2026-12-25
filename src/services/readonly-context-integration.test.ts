// @vitest-environment node
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve, relative } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentProfile, Deliverable, Project } from "../domain/project/types";
import { emptyState, StateStore } from "../server/stateStore";
import { ProjectService } from "./projectService";
import { ConversationRuns } from "../server/conversation-runs";
import { conversationIsTerminal } from "../server/conversation-run-store";
import { readDurableRecord } from "../server/process/durable-process";
import * as readiness from "./provider-readiness";
import * as skills from "./workflowRegistry";
import * as images from "./projectImages";
import * as memory from "./provider-project-memory";
import { discussProject } from "./provider-project-discussion";
import { workbenchTurn } from "./provider-workbench-turn";
import { createReadonlyContextBundle } from "./readonly-context-bundle";
import type { ModelMessage } from "./provider-model-client";
import type { ConversationActivity } from "../domain/project/conversation-run";

const roots: string[] = [], servers: Server[] = [], coordinators: ConversationRuns[] = [];
const secret = "configured-readonly-private-sentinel";
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const long = (kind: string, repeats = 9000) => kind + "_HEAD\n" + "文🙂".repeat(repeats) + "\n" + secret + "\n" + kind + "_TAIL";
const baseSkills = skills.listNativeWorkspaceSkills;
afterEach(async () => {
  coordinators.splice(0).forEach(runner => runner.close());
  for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  vi.restoreAllMocks(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true }));
});
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "specpilot-1c-wire-"))); roots.push(root);
  const workspace = join(root, "workspace"); mkdirSync(workspace);
  const settings = emptyState().settings; settings.workspacePath = workspace; settings.modelApiKey = secret;
  const project = { id: "readonly_project", name: "只读上下文", type: "工具", summary: "快照分页", sourceIdea: "", workspacePath: workspace,
    scope: [], missing: [], materials: [{ id: "material", type: "document", label: "需求资料", content: long("MATERIAL", 16000) }],
    createdAt: new Date().toISOString(), analysis: { projectKind: "other", projectType: "工具", summary: "快照分页", coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, source: { providerId: "fixture", providerName: "fixture", createdAt: new Date().toISOString() } } } as Project;
  const deliverables = [{ id: "prd", title: "需求", version: 1, lines: [long("DOCUMENT", 18000)] }] as Deliverable[];
  const local = join(workspace, "README.md"); writeFileSync(local, long("LOCAL"));
  const skill = { ...baseSkills({})[0], id: "context-read", instructions: long("SKILL", 8000) };
  vi.spyOn(skills, "listNativeWorkspaceSkills").mockReturnValue([skill]);
  return { root, workspace, settings, project, deliverables, local, skill };
}
const invoke = (path: string, offset = 0) => ({ id: randomUUID(), type: "function", function: { name: "read_context", arguments: JSON.stringify({ path, offset, limit: 16000 }) } });
function textOf(message: ModelMessage) { return typeof message.content === "string" ? message.content : message.content?.map(part => part.type === "text" ? part.text : "").join("") || ""; }
async function host(json: boolean, expected: Record<string, string>, withImages = false) {
  const requests: Array<{ messages: ModelMessage[]; tools: Array<{ function: { name: string } }> }> = [], errors: unknown[] = [];
  const restored = new Map<string, string>(); let pages = 0, fullInlineChars = 0, firstChars = 0;
  const server = createServer(async (req, res) => {
    try {
      const buffers: Buffer[] = []; for await (const chunk of req) buffers.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(buffers).toString("utf8")); requests.push(body);
      expect(body.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual(["read_context"]);
      expect(JSON.stringify(body.messages)).not.toContain(secret);
      let calls: ReturnType<typeof invoke>[] = [];
      if (requests.length === 1) {
        const prompt = textOf(body.messages[1]); firstChars = prompt.length;
        if (withImages) expect(body.messages[1].content.some((part: { type: string }) => part.type === "image_url")).toBe(true);
        const paths = [...new Set([...prompt.matchAll(/"contextPath":"([^"]+)"/g)].map(m => m[1]))];
        for (const path of paths) { restored.set(path, ""); calls.push(invoke(path)); }
        // Same metadata and instruction prefix, replacing only the 200-char
        // previews with complete filtered bodies, is the full-inline control.
        const expanded = prompt.replace(/"content":("(?:\\.|[^"\\])*"),"contextPath":"([^"]+)"/g, (match, _preview, path: string) => {
          const source = expected[path.split("/")[0]];
          return source === undefined ? match : `"content":${JSON.stringify(source)},"contextPath":"${path}"`;
        });
        fullInlineChars = expanded.length;
        expect(firstChars).toBeLessThan(fullInlineChars * 0.3);
      } else {
        let index = body.messages.length - 1; while (index >= 0 && body.messages[index].role === "tool") index--;
        for (const message of body.messages.slice(index + 1)) {
          const page = JSON.parse(message.content); expect(page).not.toHaveProperty("error");
          expect(page.content).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u);
          restored.set(page.path, restored.get(page.path)! + page.content); pages++;
          if (page.nextOffset !== null) calls.push(invoke(page.path, page.nextOffset));
        }
      }
      if (calls.length) res.end(JSON.stringify({ choices: [{ message: { tool_calls: calls } }] }));
      else {
        for (const [path, source] of restored) expect(source).toBe(expected[path.split("/")[0]]);
        const answer = Object.values(expected).map(s => s.match(/[A-Z]+_TAIL/)![0]).join(" / ");
        res.end(JSON.stringify({ choices: [{ message: { content: json ? JSON.stringify({ action: "reply", text: answer }) : answer } }] }));
      }
    } catch (error) { errors.push(error); res.statusCode = 500; res.end('{"error":{"message":"fixture assertion failed"}}'); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve)); servers.push(server);
  const profile: AgentProfile = { id: "embedded", name: "HTTP model fixture", kind: "model", enabled: true, endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, model: "fixture", capabilities: ["analysis"] };
  vi.spyOn(readiness, "resolveProvider").mockResolvedValue({ ...profile, routeRole: "thinking", routeReason: "fixture" });
  return { profile, requests, errors, restored, stats: () => ({ firstChars, fullInlineChars, pages, requests: requests.length }) };
}
const recordMetrics = (entry: string, stats: object) => {
  console.info("1C_WIRE_METRICS", JSON.stringify({ entry, ...stats }));
  if (process.env.SPECPILOT_1C_METRICS_DIR) writeFileSync(join(process.env.SPECPILOT_1C_METRICS_DIR, entry + ".json"), JSON.stringify(stats, null, 2));
};

it("reads complete local/material/document/skill tails through the old discussion HTTP model path", async () => {
  const f = fixture(), clean = createReadonlyContextBundle([secret]).clean;
  const expected = { local: clean(readFileSync(f.local, "utf8")), materials: clean(f.project.materials[0].content!), deliverables: clean(f.deliverables[0].lines.join("\n\n")), skills: clean(f.skill.instructions) };
  const model = await host(false, expected); const events: ConversationActivity[] = [];
  const result = await discussProject({ project: f.project, deliverables: f.deliverables, history: [], message: `$context-read 比较 ${f.local} 和 missing.md` }, f.settings, AbortSignal.timeout(15_000), undefined, e => events.push(e));
  expect(model.errors).toEqual([]); expect(result.reply).toContain("LOCAL_TAIL"); expect(result.reply).toContain("DOCUMENT_TAIL");
  expect(model.restored.size).toBe(4); expect(model.requests).toHaveLength(5);
  expect(JSON.stringify(events)).not.toContain(secret); expect(JSON.stringify(events)).not.toContain("LOCAL_HEAD");
  expect(events.filter(e => e.type === "file")).toHaveLength(2);
  recordMetrics("discussion", model.stats());
}, 30_000);

it.each([false, true])("keeps workbench action JSON and source/skill/artifact paging reachable with images=%s", async withImages => {
  const f = fixture(), clean = createReadonlyContextBundle([secret]).clean;
  const reference = join(f.workspace, "source.md"), source = long("SOURCE", 13000); writeFileSync(reference, source);
  f.project.sourceIdea = `读取 ${reference}`;
  vi.spyOn(images, "loadProjectVisualReferences").mockReturnValue(withImages ? [{ name: "visual.png", purpose: "reference", mimeType: "image/png", bytes: Buffer.from("image bytes") }] : []);
  const expected = { materials: clean(f.project.materials[0].content!), artifacts: clean(f.deliverables[0].lines.join("\n\n")), sources: clean(source), skills: clean(f.skill.instructions) };
  const model = await host(true, expected, withImages);
  const result = await workbenchTurn(f.project, "$context-read 请核对资料后回答", f.deliverables, [], undefined, f.settings, AbortSignal.timeout(15_000));
  expect(model.errors).toEqual([]); expect(result.action).toMatchObject({ action: "reply", text: expect.stringContaining("SOURCE_TAIL") });
  expect(model.restored.size).toBe(4);
  recordMetrics(withImages ? "workbench-images" : "workbench", model.stats());
}, 30_000);

function makeCli(root: string, workspace: string, json: boolean, hang = false) {
  const command = join(root, "codex-fixture");
  writeFileSync(command, `#!${process.execPath}
const fs=require('fs'), path=require('path'), crypto=require('crypto');
let prompt=''; process.stdin.setEncoding('utf8'); process.stdin.on('data',chunk=>prompt+=chunk);
process.stdin.on('end',()=>{
 const matched=prompt.match(/冻结资料目录（只读）：("[^"\\n]+")/); const directory=JSON.parse(matched[1]);
 if (${hang}) { fs.writeFileSync(${JSON.stringify(join(root, "frozen-observed.json"))},JSON.stringify({directory}));setInterval(()=>{},100);return; }
 const paths=[...new Set([...prompt.matchAll(/"contextPath":"([^"]+)"/g)].map(m=>m[1]))];
 const files=paths.map(key=>{const p=path.join(directory,key), text=fs.readFileSync(p,'utf8');return {key,chars:text.length,digest:crypto.createHash('sha256').update(text).digest('hex'),mode:fs.statSync(p).mode&511,tail:text.match(/[A-Z]+_TAIL/)?.[0]};});
 const report=JSON.stringify({directory,mode:fs.statSync(directory).mode&511,workspace:process.cwd(),sandbox:process.argv.includes('read-only'),files});
 const answer=${json ? "JSON.stringify({action:'reply',text:Buffer.from(report).toString('base64')})" : "report"};
 console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:answer}})); console.log(JSON.stringify({type:'turn.completed'}));
});`);
  chmodSync(command, 0o700);
  return { id: "codex", name: "CLI fixture", kind: "cli", command, enabled: true, capabilities: ["analysis"] } as AgentProfile;
}
it.each(["discussion", "workbench", "workbench-images"])("CLI receives full frozen snapshots outside workspace and cleans them: %s", async entry => {
  const f = fixture(), clean = createReadonlyContextBundle([secret]).clean;
  const profile = makeCli(f.root, f.workspace, entry !== "discussion");
  vi.spyOn(readiness, "resolveProvider").mockResolvedValue({ ...profile, routeRole: "thinking", routeReason: "fixture" });
  const source = long("SOURCE", 11000), path = join(f.workspace, "source.md"); writeFileSync(path, source);
  vi.spyOn(images, "loadProjectVisualReferences").mockReturnValue(entry === "workbench-images" ? [{ name: "visual.png", purpose: "reference", mimeType: "image/png", bytes: Buffer.from("image bytes") }] : []);
  let report: string;
  if (entry === "discussion") report = (await discussProject({ project: f.project, deliverables: f.deliverables, history: [], message: `$context-read 看 ${f.local}` }, f.settings, AbortSignal.timeout(10_000))).reply;
  else { f.project.sourceIdea = `读取 ${path}`; const result = await workbenchTurn(f.project, "$context-read 核对", f.deliverables, [], undefined, f.settings, AbortSignal.timeout(10_000)); expect(result.action.action).toBe("reply"); report = Buffer.from((result.action as { text: string }).text, "base64").toString("utf8"); }
  const value = JSON.parse(report);
  expect(value.sandbox).toBe(true); expect(value.mode).toBe(0o500); expect(value.workspace).toBe(f.workspace);
  expect(relative(f.workspace, value.directory).startsWith("..")).toBe(true); expect(existsSync(value.directory)).toBe(false);
  const expected: Record<string, string> = { materials: clean(f.project.materials[0].content!), [entry === "discussion" ? "deliverables" : "artifacts"]: clean(f.deliverables[0].lines.join("\n\n")), skills: clean(f.skill.instructions), [entry === "discussion" ? "local" : "sources"]: clean(entry === "discussion" ? readFileSync(f.local, "utf8") : source) };
  expect(value.files).toHaveLength(4);
  for (const file of value.files) { expect(file.mode).toBe(0o400); expect(file.digest).toBe(digest(expected[file.key.split("/")[0]])); }
  expect(report).not.toContain(secret);
}, 20_000);

it.each([false, true])("keeps frozen context in Codex native resume or pre-inference fallback: legacy=%s", async legacy => {
  const f = fixture();
  const command = join(f.root, "codex"); writeFileSync(command, `#!${process.execPath}\nimport(${JSON.stringify(resolve("src/server/process/fixtures/codex-app-server.mjs"))});`); chmodSync(command, 0o700);
  writeFileSync(join(f.workspace, "fixture-behavior.json"), JSON.stringify({ dataDirectory: f.root, delay: 30, ...(legacy ? { mode: "legacy" } : {}) }));
  const state = emptyState(); state.projects = [f.project];
  state.settings = { ...f.settings, defaultProviderId: "codex", agentProfiles: [{ id: "codex", name: "fixture", kind: "cli", enabled: true, command, capabilities: ["analysis"] }] };
  vi.spyOn(memory, "extractProjectDecisions").mockResolvedValue({ operations: [] });
  const store = new StateStore(join(f.root, "state.json")); store.write(state); const service = new ProjectService(store), runner = new ConversationRuns(service); coordinators.push(runner);
  const completed = [];
  for (let i = 0; i < 2; i++) {
    const run = runner.start(f.project.id, { message: "问一个问题" + i, clientRequestId: randomUUID() });
    await vi.waitFor(() => expect(conversationIsTerminal(runner.store.get(run.id)!.status)).toBe(true), { timeout: 15_000 });
    expect(runner.store.get(run.id), JSON.stringify(runner.store.get(run.id)?.error)).toMatchObject({ status: "completed" });
    completed.push(runner.store.get(run.id)!);
  }
  const records = completed.map(run => readDurableRecord(run.process!)!);
  if (legacy) {
    expect(records.every(record => record.transport === "codex-jsonl")).toBe(true);
    const inputs = readFileSync(join(f.root, "inferences.ndjson"), "utf8").trim().split("\n").map(line => JSON.parse(line));
    expect(inputs).toHaveLength(2);
    for (const input of inputs) {
      expect(input.prompt).toContain('"contextPath"');
      const directory = JSON.parse(input.prompt.match(/冻结资料目录（只读）：("[^"\n]+")/)[1]);
      expect(existsSync(directory)).toBe(false);
    }
    return;
  }
  expect(records[0].transport).toBe("codex-app-server"); expect(records[1].result!.sessionId).toBe(records[0].result!.sessionId);
  expect(records[1].sessionBinding).toBe(records[0].sessionBinding);
  const requests = readFileSync(join(f.root, "requests.ndjson"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  expect(requests.filter(r => r.method === "thread/resume")).toHaveLength(1);
  const turns = requests.filter(r => r.method === "turn/start");
  const directories = turns.map(turn => JSON.parse(turn.params.input[0].text.match(/冻结资料目录（只读）：("[^"\n]+")/)[1]));
  expect(directories[0]).not.toBe(directories[1]); for (const directory of directories) expect(existsSync(directory)).toBe(false);
  expect(turns[1].params.input[0].text).not.toContain("MATERIAL_HEAD");
}, 30_000);

it("removes frozen CLI snapshots after cancellation without changing workspace files", async () => {
  const f = fixture(), profile = makeCli(f.root, f.workspace, false, true);
  vi.spyOn(readiness, "resolveProvider").mockResolvedValue({ ...profile, routeRole: "thinking", routeReason: "fixture" });
  const controller = new AbortController();
  const outcome = discussProject({ project: f.project, deliverables: f.deliverables, history: [], message: "核对资料" }, f.settings, controller.signal).then(() => ({ code: "unexpected completion" }), error => error);
  const observed = join(f.root, "frozen-observed.json");
  await vi.waitFor(() => expect(existsSync(observed)).toBe(true), { timeout: 10_000 });
  const { directory } = JSON.parse(readFileSync(observed, "utf8"));
  expect(existsSync(directory)).toBe(true); controller.abort();
  expect(await outcome).toMatchObject({ code: "AGENT_CANCELLED" });
  expect(existsSync(directory)).toBe(false); expect(readFileSync(f.local, "utf8")).toContain("LOCAL_TAIL");
}, 20_000);
