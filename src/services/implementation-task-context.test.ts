// @vitest-environment node

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentProcessHandle, AgentTask, Project } from "../domain/project/types";
import { claimDurableProcess, readDurableRecord, reapDurableTaskContext } from "../server/process/durable-process";
import { cleanupTaskContextDirectory } from "../server/process/task-context-files.mjs";
import { StateStore, emptyState } from "../server/stateStore";
import { implementationTaskContext, readTaskContextTool } from "./implementation-task-context";
import { executeWithProvider } from "./provider-execution";
import { implementationPrompt } from "./provider-prompts";
import * as readiness from "./provider-readiness";

const roots: string[] = [];
const contextDirectories: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of contextDirectories.splice(0)) cleanupTaskContextDirectory(directory);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), "specpilot-implementation-fixture-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  const now = "2026-11-24T00:00:00.000Z";
  const project: Project = { id: "frozen-test", name: "看板", type: "SaaS", summary: "最新项目摘要", scope: [], missing: [], materials: [], createdAt: now, workspacePath: workspace,
    analysis: { projectKind: "saas", projectType: "SaaS", summary: "最新项目摘要", coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, source: { providerId: "fixture", providerName: "fixture", createdAt: now } } };
  const task: AgentTask = {
    id: "task-frozen", title: "接通看板", agent: "auto", status: "queued", detail: "", progress: 0,
    sourceDeliverableVersion: 2, sourcePrototypeVersion: 3, allowedPaths: ["src"],
    implementationContext: [{ id: "technical", title: "技术方案", version: 2, lines: ["# 冻结方案\n基线 v2"] }],
    prototypeArtifact: { kind: "html", entryPath: "index.html", generatedAt: now,
      files: [{ path: "index.html", content: "<h1>原型基线 v3</h1>", mimeType: "text/html" }],
      interactions: [{ id: "unmapped-fallback", label: "打开看板", description: "查看当前记录", viewports: ["desktop"], steps: [], expected: { selector: "h1", text: "看板" } }] }
  };
  return { root, workspace, project, task, settings: emptyState().settings };
}

it("keeps the implementation first message exactly the same when two frozen files grow by 20,000 characters", () => {
  const { project, task } = setup();
  const base = implementationPrompt(project, task);
  expect(base).toContain("documents/technical-v2.md");
  expect(base).toContain("prototype/files/index.html");
  expect(base).not.toContain("基线 v2");
  expect(base).not.toContain("原型基线 v3");
  expect(base).not.toContain("unmapped-fallback");
  task.implementationContext![0].lines[0] += "文".repeat(10_000);
  task.prototypeArtifact!.files[0].content += "源".repeat(10_000);
  expect(implementationPrompt(project, task)).toBe(base);
});

it("paginates only owned frozen files and declines traversal, other tasks and invalid offsets", async () => {
  const { task } = setup();
  const body = "文".repeat(11_999) + "😀" + "字".repeat(5);
  task.implementationContext![0].lines = [body];
  task.prototypeArtifact!.files.push({ path: "assets/logo.png", mimeType: "image/png", encoding: "base64", content: "QUJD" });
  const reader = readTaskContextTool(implementationTaskContext(task).files);
  const path = "documents/technical-v2.md";
  const first = JSON.parse(await reader.execute({ path }));
  const second = JSON.parse(await reader.execute({ path, offset: first.nextOffset }));
  expect(first.content + second.content).toBe(body);
  expect(second.nextOffset).toBeNull();
  expect(JSON.parse(await reader.execute({ path: "prototype/files/assets/logo.png" }))).toMatchObject({ encoding: "base64", content: "QUJD", nextOffset: null });
  for (const candidate of ["../package.json", "/etc/hosts", "documents/technical-v9.md", "other-task/technical-v2.md"]) {
    await expect(reader.execute({ path: candidate })).rejects.toThrow("当前任务");
  }
  await expect(reader.execute({ path, offset: -1 })).rejects.toThrow("offset");
  task.prototypeArtifact!.files[0].path = "../../out";
  expect(() => implementationTaskContext(task)).toThrow("无效的相对文件路径");
});

it("lets the embedded model read a recovered task's frozen version without widening workspace tools", async () => {
  const { root, project, task, settings } = setup();
  const store = new StateStore(join(root, "state.json"));
  const state = emptyState();
  state.projects = [project];
  state.deliverables[project.id] = [{ id: "technical", title: "技术方案", version: 9, lines: ["更新后 v9"] }];
  state.agents[project.id] = { projectId: project.id, tasks: [task], logs: [], timeline: [], changes: [], validations: [] } as any;
  store.write(state);
  const saved = new StateStore(join(root, "state.json")).read();
  const recovered = saved.agents[project.id].tasks[0];
  expect(saved.deliverables[project.id][0].version).toBe(9);

  vi.spyOn(readiness, "resolveProvider").mockResolvedValue({ id: "embedded", name: "fixture", kind: "model", enabled: true, endpoint: "http://fixture.test/v1", model: "local", capabilities: ["implementation"], routeRole: "execution", routeReason: "test" });
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ choices: [{ message: { tool_calls: [
    { id: "body", function: { name: "read_task_context", arguments: '{"path":"documents/technical-v2.md"}' } },
    { id: "contract", function: { name: "read_task_context", arguments: '{"path":"prototype/contract.json"}' } }
  ] } }] })).mockResolvedValueOnce(Response.json({ choices: [{ message: { tool_calls: [
    { id: "write-outside", function: { name: "write_file", arguments: '{"path":"../documents/technical-v2.md","content":"变更"}' } }
  ] } }] }));

  await expect(executeWithProvider(project, recovered, settings)).rejects.toMatchObject({ code: "AGENT_OUT_OF_SCOPE_PATH" });
  expect(fetch).toHaveBeenCalledTimes(2);
  const first = JSON.parse(String(fetch.mock.calls[0][1]?.body));
  expect(first.tools.map((tool: any) => tool.function.name)).toContain("read_task_context");
  expect(JSON.stringify(first.messages)).not.toContain("基线 v2");
  expect(JSON.stringify(first.messages)).not.toContain("更新后 v9");
  const second = JSON.parse(String(fetch.mock.calls[1][1]?.body));
  const toolOutputs = second.messages.filter((message: any) => message.role === "tool");
  expect(JSON.parse(toolOutputs[0].content).content).toBe("# 冻结方案\n基线 v2");
  expect(JSON.parse(JSON.parse(toolOutputs[1].content).content).interactions[0].id).toBe("unmapped-fallback");
});

it.each(["foreground", "durable-adoption", "supervisor-crash"] as const)("stages frozen files for a real CLI child: %s", async mode => {
  const { root, workspace, project, task, settings } = setup();
  const report = join(root, "report.json");
  const release = join(root, "release");
  const script = join(root, "fixture-cli");
  writeFileSync(script, `#!${process.execPath}
const { readFileSync, writeFileSync, existsSync, statSync } = require("node:fs");
const { join } = require("node:path");
const prompt = readFileSync(0, "utf8");
const quoted = prompt.match(/冻结资料目录（只读）：("[^"\\n]+")/)[1];
const directory = JSON.parse(quoted);
const file = join(directory, "documents/technical-v2.md");
let writeDenied = false;
try { writeFileSync(file, "不该写入"); } catch (error) { writeDenied = error.code === "EACCES" || error.code === "EPERM"; }
writeFileSync(${JSON.stringify(report)}, JSON.stringify({ directory, hasBody: prompt.includes("基线 v2"), cwd: process.cwd(), mode: statSync(file).mode & 511, writeDenied }));
const finish = () => {
  const text = readFileSync(file, "utf8") + " | " + readFileSync(join(directory, "prototype/files/index.html"), "utf8");
  console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text } }));
  console.log(JSON.stringify({ type: "turn.completed", usage: {} }));
};
if (${JSON.stringify(mode)} === "foreground") finish();
else {
  const timer = setInterval(() => {
    if (existsSync(${JSON.stringify(release)})) { clearInterval(timer); finish(); }
  }, 30);
}
`, { mode: 0o700 });
  vi.spyOn(readiness, "resolveProvider").mockResolvedValue({ id: "codex", name: "fixture", kind: "cli", command: script, enabled: true, capabilities: ["implementation"], routeRole: "execution", routeReason: "test" });
  let handle: AgentProcessHandle | undefined;
  const controller = new AbortController();
  let directory: string | undefined;
  let result: Promise<unknown> | undefined;
  try {
    const run = executeWithProvider(project, task, settings, controller.signal, undefined, undefined, mode !== "foreground" ? {
      root: join(root, "runs"), isCurrent: () => true, onStart: next => { handle = next; }, onProgress() {}
    } : undefined);
    // Attach the error handler before ownership changes.
    result = run.catch(error => error);
    await vi.waitFor(() => expect(existsSync(report)).toBe(true), { timeout: 4500 });
    const observed = JSON.parse(readFileSync(report, "utf8"));
    directory = observed.directory;
    contextDirectories.push(directory!);
    expect(observed).toMatchObject({ hasBody: false, mode: 0o400, writeDenied: true });
    expect(statSync(observed.cwd).ino).toBe(statSync(workspace).ino);
    if (mode === "durable-adoption") {
      const adopted = claimDurableProcess(handle!)!;
      await expect(result).resolves.toMatchObject({ code: "AGENT_OWNER_CHANGED" });
      expect(existsSync(directory!)).toBe(true);
      writeFileSync(release, "");
      await vi.waitFor(() => expect(readDurableRecord(adopted)).toMatchObject({ status: "exited", result: { stdout: expect.stringContaining("基线 v2 | <h1>原型基线 v3") } }));
    } else if (mode === "supervisor-crash") {
      const record = readDurableRecord(handle!);
      expect(record?.taskContextProcessGroup).toEqual(expect.any(Number));
      process.kill(handle!.pid, "SIGKILL");
      await expect(result).resolves.toMatchObject({ code: "AGENT_PROCESS_INTERRUPTED" });
      expect(reapDurableTaskContext(handle!)).toBe(false);
      expect(existsSync(directory!)).toBe(true);
      writeFileSync(release, "");
      await vi.waitFor(() => expect(reapDurableTaskContext(handle!)).toBe(true), { timeout: 5000 });
    } else {
      expect(await result).toMatchObject({ summary: "基线 v2 | <h1>原型基线 v3</h1>", changedFiles: [] });
    }
    expect(existsSync(directory!)).toBe(false);
    expect(readdirSync(workspace)).toEqual([]);
  } finally {
    writeFileSync(release, "");
    controller.abort();
    if (mode !== "durable-adoption" || !handle || !directory) await result;
    if (handle?.recordPath && !directory) contextDirectories.push(join(handle.recordPath, "task-context"));
  }
}, 10_000);
