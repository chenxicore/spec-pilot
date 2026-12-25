// Opt-in live acceptance. Use --claude-resume for the three-turn private session scenario.
import { mkdtempSync, mkdirSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { StateStore, emptyState } from "../src/server/stateStore.ts";
import { ConversationRuns } from "../src/server/conversation-runs.ts";
import { ProjectService } from "../src/services/projectService.ts";

const root = mkdtempSync(join(tmpdir(), "specpilot-live-handoff-"));
const ws = join(root, "workspace");
mkdirSync(ws);
const state = emptyState();
const marker = "版式-" + randomUUID().slice(0, 8);
const rule = "采用" + marker;
const id = "project_handoff_fixture";
const createdAt = new Date().toISOString();
state.projects = [{ id, name: "临时交接验收", type: "工具", summary: "只讨论，不写文件", materials: [], scope: [], missing: [], createdAt, workspacePath: ws,
  nativeWorkspace: true, runtimeConfig: { providerId: "codex", workspacePath: ws, testCommand: "", buildCommand: "", lintCommand: "", typecheckCommand: "" },
  memory: { version: 1, decisions: [{ id: "D1", text: rule, status: "active", scope: { kind: "project" }, source: { id: "seed", quote: rule }, createdAt }], pending: [], processed: [] },
  analysis: { summary: "隔离验收", coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, projectKind: "other", projectType: "工具", source: { providerId: "fixture", providerName: "Fixture", createdAt } } } as typeof state.projects[number]];
state.settings.workspacePath = ws;
state.settings.defaultProviderId = "codex";
state.settings.agentProfiles = state.settings.agentProfiles.map(p => ({ ...p, enabled: ["codex","claude"].includes(p.id) }));
const store = new StateStore(join(root, "state.json"));
store.write(state);
const service = new ProjectService(store);
const runs = new ConversationRuns(service);
console.log("Isolated evidence", root);
async function turn(providerId: "codex" | "claude", message: string) {
  service.updateProjectRuntime(id, { ...service.get(id)!.runtimeConfig!, providerId });
  const r = runs.start(id, { message, clientRequestId: randomUUID() });
  const deadline = Date.now() + 120000;
  while (true) {
    const record = runs.get(r.id)!;
    if (record.status === "completed") {
      assert.equal(record.result?.revision.source?.providerId, providerId);
      return { reply: record.result!.revision.reply!, thread: record.native?.completed?.threadId };
    }
    if (["failed","canceled"].includes(record.status)) throw new Error(providerId + " " + record.error?.code + " " + record.error?.message);
    if (Date.now() >= deadline) { runs.cancel(r.id); throw new Error(providerId + " deadline exceeded"); }
    await wait(200);
  }
}
async function verifyClaudeResume() {
  const code = marker.slice("版式-".length);
  const first = await turn("claude", "只回复当前项目决定的版式代号，可以吗？");
  assert.ok(first.thread && first.reply.includes(code));
  const next = await turn("claude", "只回复当前版式代号，可以吗？");
  assert.equal(next.thread, first.thread);
  assert.ok(next.reply.includes(code));
  service.projectMemory.remove(id, "D1", "revoke", service.get(id)!.memory!.version);
  const fresh = await turn("claude", "当前有没有生效的版式代号？没有就只回复「无」。");
  assert.ok(fresh.thread && fresh.thread !== next.thread);
  assert.ok(fresh.reply.includes("无") && !fresh.reply.includes(code));
  assert.deepEqual(readdirSync(ws), []);
  console.log("PASS Claude private resume and clean handoff after revocation");
}
async function verifyCrossProvider() {
  const first = await turn("codex", "只讨论，不用工具。请只返回当前项目决定里的版式代号，可以吗？");
  assert.ok(first.thread && first.reply.includes(marker));
  const labels = [randomUUID().slice(0,8), randomUUID().slice(0,8)];
  async function investigate(label: string) {
    const response = await turn("claude", "假设两个故障原因是缓存和索引，已排除两者，下一步查事务，排查编号为 " + label + "。请复述编号与下一步，可以吗？");
    assert.ok(response.reply.includes(label));
  }
  const question = "只根据最近一次排查和当前生效的项目决定，返回排查编号、已排除的两个原因、下一步和有效版式代号，无有效版式写「无」。可否仅用一行作答？";
  await investigate(labels[0]);
  const resumed = await turn("codex", question);
  assert.equal(resumed.thread, first.thread);
  assert.ok([labels[0], marker, "缓存", "索引", "事务"].every(word => resumed.reply.includes(word)));
  console.log("PASS delta on original Codex thread");
  await investigate(labels[1]);
  service.projectMemory.remove(id, "D1", "revoke", service.get(id)!.memory!.version);
  const fresh = await turn("codex", question);
  assert.ok(fresh.thread && fresh.thread !== resumed.thread);
  assert.ok([labels[1], "缓存", "索引", "事务", "无"].every(word => fresh.reply.includes(word)) && !fresh.reply.includes(marker));
  assert.deepEqual(readdirSync(ws), []);
  console.log("PASS fresh thread after revocation");
}
try {
  if (process.argv.includes("--claude-resume")) await verifyClaudeResume();
  else await verifyCrossProvider();
} finally { runs.close(); }
