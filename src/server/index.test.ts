// @vitest-environment node

import type { AddressInfo } from "node:net";
import { createServer as createHttpServer, type Server } from "node:http";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer, runProjectImplementationQueue, PROTOTYPE_GENERATION_JOB_TIMEOUT_MS } from "./index";
import { CURRENT_STATE_SCHEMA_VERSION, StateStore, emptyState } from "./stateStore";
import { deliveryRequirementSources, freezeAcceptancePlan } from "../domain/project/acceptance-plan";
import { ProjectService } from "../services/projectService";
import { loadProjectVisualReferences } from "../services/projectImages";
import { generateWithProvider, reviewPrototypeArtifactWithProvider, ProviderRuntimeError } from "../services/providerRuntime";
import * as generationProvider from "../services/generationProvider";
import { PROJECT_REVIEW_ITEMS, type AgentState, type AgentTask, type FileChange, type Project, type PrototypeArtifact, type PrototypeBrief } from "../domain/project/types";
import { checkGeneratedPrototype } from "./prototypeGenerationCheck";
import { createWorkspaceCheckpoint } from "./workspaceCheckpoint";
import { buildPrototypeBriefSnapshot } from "../domain/project/prototypeBrief";
import { getOfficialMaterial } from "../domain/material/officialCatalog";

let server: Server | undefined;
let modelServer: Server | undefined;
const directories: string[] = [];

beforeEach(() => {
  const runs = mkdtempSync(join(tmpdir(), "specpilot-api-prototype-runs-"));
  directories.push(runs);
  vi.stubEnv("SPECPILOT_PROTOTYPE_RUN_DIR", runs);
  vi.stubEnv("SPECPILOT_AGENT_PROCESS_DIR", join(runs, "state"));
});

afterEach(() => { server?.close(); modelServer?.close(); vi.unstubAllEnvs(); directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true })); });

async function startServer(service = new ProjectService()) {
  server = createServer(service).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server?.once("listening", resolve));
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

function eventProject(): Project {
  const now = new Date().toISOString();
  return {
    id: "project_events",
    name: "事件测试项目",
    type: "益智小游戏",
    summary: "事件测试项目",
    scope: ["核心玩法"],
    missing: [],
    materials: [],
    analysis: { projectKind: "game", projectType: "益智小游戏", summary: "事件测试项目", coreLoop: ["开始"], users: ["玩家"], scope: ["核心玩法"], missing: [], questions: [], confidence: 1, source: { providerId: "test", providerName: "Test", createdAt: now } },
    createdAt: now,
    runtimeConfig: { providerId: "", workspacePath: "/tmp", testCommand: "", lintCommand: "", typecheckCommand: "", buildCommand: "" }
  };
}

function qualityPlanningDeliverables(prototypeTitle = "可运行原型", marker = "当前版本") {
  const line = (section: string, index: number) => `【${section}】${marker}的第 ${index} 项围绕益智关卡主流程，明确玩家操作、状态反馈、异常处理和可以观察的验收结果。`;
  const group = (section: string, count: number) => Array.from({ length: count }, (_, index) => line(section, index + 1));
  const task = Array.from({ length: 4 }, (_, index) => `T0${index + 1} 关卡模块${index + 1}｜上下文：读取项目需求、当前原型和待定位的工作区文件｜验收：玩家可完成步骤并看到状态反馈｜验证：运行模块测试与浏览器主流程｜回滚：失败时恢复本任务变更`);
  return [
    { id: "prd", title: "产品需求文档", lines: [...group("目标与边界", 2), ...group("用户与权限", 2), ...group("模块与字段", 3), ...group("流程与状态", 2), ...group("验收标准", 2), ...group("待确认", 1)] },
    { id: "prototype", title: prototypeTitle, lines: ["关卡首页", "开始挑战", "状态反馈", "重新挑战"] },
    { id: "technical", title: "技术方案", lines: [...group("架构与边界", 2), ...group("接口与数据", 3), ...group("权限与集成", 2), ...group("验证与风险", 2)] },
    { id: "plan", title: "实施计划", lines: [...group("阶段与依赖", 3), ...group("交付与验证", 2), ...group("风险与回滚", 2)] },
    { id: "task", title: "任务包", lines: task }
  ];
}

async function startModelServer(contentOverride?: Record<string, unknown>, observedRequests?: Array<{ messages?: Array<{ role?: string; content?: unknown }> }>, planningBriefOverrides?: unknown[]) {
  modelServer = createHttpServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const requestBody = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { messages?: Array<{ role?: string; content?: unknown }>; tools?: unknown[] };
      observedRequests?.push(requestBody);
      const defaultContent = contentOverride || {
      projectKind: "game",
      projectName: "三关益智谜题",
      projectType: "益智小游戏",
      summary: "围绕关卡、操作反馈和重玩循环构建的轻量游戏。",
      coreLoop: ["开始游戏", "完成关卡", "获得反馈", "进入下一关"],
      users: ["休闲玩家"],
      scope: ["核心玩法", "关卡流程", "操作反馈"],
      missing: ["具体玩法"],
      questions: ["目标平台是什么？"],
      confidence: 0.94
      };
      const prototypeArtifact = contentOverride?.prototypeArtifact as { contractVersion: 1; entryPath: string; files: Array<{ path: string; content: string }>; interactions: unknown[] } | undefined;
      const documentPrompt = requestBody.messages?.find(message => message.role === "user")?.content;
      if (typeof documentPrompt === "string" && documentPrompt.startsWith("按用户要求只修订当前这份文档")) {
        const markdown = "# 需求说明\n\n首期保留预约流程与付款校验，会员功能移至二期。";
        response.writeHead(200, { "Content-Type": "application/json" });
        return response.end(JSON.stringify({ choices: [{ message: { content: markdown } }] }));
      }
      if (JSON.stringify(requestBody.messages || []).includes("视觉质量")) {
        const user = requestBody.messages?.find(message => message.role === "user")?.content;
        const prompt = typeof user === "string" ? user : (user as Array<{ type: string; text?: string }>)?.find(part => part.type === "text")?.text || "";
        const frozen = JSON.parse(prompt.split("Prototype Brief：")[1].split("。实际交互契约")[0]) as { interactionRequirements?: Array<{ id: string }> };
        const scenes = prototypeArtifact?.interactions as Array<{ id: string; requirementIds?: string[]; journey?: { checkpoints?: Array<{ requirementId: string }> } }> | undefined;
        // This local Provider fixture returns dispositions for the frozen scope.
        // Real semantic judgment belongs to the Provider, not this test adapter.
        const requirementAssessments = (frozen.interactionRequirements || []).map(requirement => ({ requirementId: requirement.id, status: "matched", interactionIds: (scenes || []).filter(scene => scene.requirementIds?.includes(requirement.id) || scene.journey?.checkpoints?.some(checkpoint => checkpoint.requirementId === requirement.id)).map(scene => scene.id), evidence: "测试Provider核对了本用例的HTML事件处理、检查点和结果断言" }));
        response.writeHead(200, { "Content-Type": "application/json" });
        return response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ overall: "passed", checks: { hierarchy: { status: "passed", evidence: ["层级清晰"], issues: [] }, productFit: { status: "passed", evidence: ["符合项目类型"], issues: [] }, completeness: { status: "passed", evidence: ["核心流程完整"], issues: [] }, responsive: { status: "passed", evidence: ["移动端无明显溢出"], issues: [] } }, evidence: ["桌面和手机截图已检查"], issues: [], recommendations: [], requirementAssessments, ...((contentOverride?.visualReviewResponse || {}) as Record<string, unknown>) }) } }] }));
      }
      if (prototypeArtifact && requestBody.tools?.length) {
        const hasToolResult = requestBody.messages?.some((message) => message.role === "tool");
        response.writeHead(200, { "Content-Type": "application/json" });
        if (hasToolResult) return response.end(JSON.stringify({ choices: [{ message: { content: "prototype files created" } }] }));
        const outputs = [
          ...prototypeArtifact.files.map((file) => ({ path: `artifact/${file.path}`, content: file.content })),
          { path: "artifact/specpilot-interactions.json", content: JSON.stringify({ contractVersion: prototypeArtifact.contractVersion, entryPath: prototypeArtifact.entryPath, interactions: prototypeArtifact.interactions }) }
        ];
        const call = (id: string, name: string, args: Record<string, unknown>) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
        const command = `node -e 'JSON.parse(require("fs").readFileSync("artifact/specpilot-interactions.json","utf8"))'`;
        const toolCalls = [
          call("context", "list_files", { path: "." }),
          call("s1", "complete_step", { stepId: "S1", evidence: "list_files(.)" }),
          ...outputs.map((file, index) => call(`write_${index}`, "write_file", file)),
          call("s2", "complete_step", { stepId: "S2", evidence: "write_file(artifact/specpilot-interactions.json)" }),
          call("validate", "run_command", { command }),
          call("s3", "complete_step", { stepId: "S3", evidence: `run_command(${command})` })
        ];
        return response.end(JSON.stringify({ choices: [{ message: { content: null, tool_calls: toolCalls } }] }));
      }
      const planningBrief = planningBriefOverrides?.length ? planningBriefOverrides.shift() : contentOverride?.prototypeBrief;
      let planningContent: Record<string, unknown> = prototypeArtifact && contentOverride?.deliverables ? { deliverables: contentOverride.deliverables, ...(planningBrief ? { prototypeBrief: planningBrief } : {}) } : defaultContent;
      if (JSON.stringify(requestBody.messages).includes("验收归属 acceptancePlan")) {
        // Protocol fixtures declare ownership explicitly; this is not production inference.
        const prompt = requestBody.messages?.flatMap(message => typeof message.content === "string" ? [message.content] : Array.isArray(message.content) ? message.content.filter(part => part.type === "text").map(part => part.text) : []).join("\n") || "";
        const sourceText = prompt.split("源需求清单：")[1];
        const sources = sourceText ? JSON.parse(sourceText.slice(0, sourceText.indexOf("]。") + 1)) as ReturnType<typeof deliveryRequirementSources> : deliveryRequirementSources(eventProject());
        const interactions = (prototypeArtifact?.interactions || []) as Array<{ requirementIds?: string[] }>;
        const requirementIds = [...new Set(interactions.flatMap(item => item.requirementIds || []))];
        if (prototypeArtifact && !requirementIds.length) requirementIds.push("requirement-1");
        const requirements = requirementIds.map(id => ({ id, label: id }));
        const taskItems = (planningContent.deliverables as Array<{ id: string; lines: string[] }> | undefined)?.find(item => item.id === "task")?.lines || [];
        const plan = { prototypeRequirements: requirements, journeyRequirementIds: requirements.length > 1 ? requirementIds : [], assignments: sources.filter(source => source.required).map(source => ({ sourceId: source.id, prototypeRequirementIds: requirementIds, ...(!requirementIds.length ? { prototypeExclusionReason: "本协议测试不生成原型交互，实施任务另行验证" } : {}), implementation: taskItems.map(line => ({ taskId: /^T\d{2}/.exec(line)?.[0], evidenceKinds: ["test"] })), ...(!taskItems.length ? { implementationDeferredReason: "当前目标无实施任务，后续实现需独立生成任务包" } : {}) })) };
        planningContent = { ...planningContent, acceptancePlan: contentOverride && "acceptancePlan" in contentOverride ? contentOverride.acceptancePlan : plan, ...(planningBrief ? { prototypeBrief: planningBrief } : requirements.length ? { prototypeBrief: { version: 1, productType: "益智工具", audience: ["使用者"], goal: "完成核心操作", pageMap: [{ id: "primary", title: "主界面", purpose: "完成核心操作", route: "index.html" }], states: [{ id: "initial", label: "初始", description: "等待操作", required: false }], visualDirection: { principles: ["任务优先"], palette: ["项目配色"], typography: ["清晰易读"], layout: ["主工作面"], components: ["操作与结果"] }, acceptanceCriteria: ["核心操作有可观察结果"] } } : {}) };
      }
      const content = JSON.stringify(planningContent);
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      response.write(`data: ${JSON.stringify({ id: "test", object: "chat.completion.chunk", created: 1, model: "test-model", choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] })}\n\n`);
      response.write(`data: ${JSON.stringify({ id: "test", object: "chat.completion.chunk", created: 1, model: "test-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`);
      response.end("data: [DONE]\n\n");
    });
  }).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => modelServer?.once("listening", resolve));
  const address = modelServer.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}/v1/chat/completions`;
}

describe("SpecPilot Local Bridge", () => {
  it("resolves draft resource references before creating a project and persists their source IDs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "specpilot-intake-resources-"));
    directories.push(dir);
    vi.stubEnv("SPECPILOT_PROJECT_WORKSPACE_DIR", join(dir, "workspaces"));
    const store = new StateStore(join(dir, "state.json"));
    const service = new ProjectService(store);
    const note = service.addWorkspaceMaterial({ type: "document", name: "brief.md", label: "说明", content: "验收依据" });
    const base = await startServer(service);
    const post = (resources: unknown[]) => fetch(base + "/api/projects", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idea: "资源验收", projectType: "auto", resources }) });
    const workspace = { kind: "workspace", id: note.id };
    const official = { kind: "official", id: "official_icon_home" };
    try {
      const invalid = await post([workspace, { kind: "design-system", id: "missing" }]);
      expect(invalid.status).toBe(409);
      expect(service.list()).toHaveLength(0);
      const result = await post([workspace, official, workspace]);
      expect(result.status).toBe(201);
      const saved = await result.json() as Project;
      expect(saved.materials).toHaveLength(2);
      expect(saved.materials[0]).toMatchObject({ workspaceMaterialId: note.id, content: "验收依据" });
      expect(saved.materials[1]).toMatchObject({ officialMaterialId: official.id, purpose: "asset" });
      expect(saved.materials[1].officialFiles?.length).toBeGreaterThan(0);
      expect(store.read().projects.find(item => item.id === saved.id)?.materials).toEqual(saved.materials);
    } finally { vi.unstubAllEnvs(); }
  });

  it("honors the configured thinking agent when intake requests a persistent workspace", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-workspace-intake-")); directories.push(root);
    vi.stubEnv("SPECPILOT_PROJECT_WORKSPACE_DIR", join(root, "workspaces"));
    const service = new ProjectService(new StateStore(join(root, "state.json")));
    const settings = service.settings();
    service.updateSettings({ ...settings, defaultProviderId: "codex",
      agentProfiles: settings.agentProfiles.map(profile => profile.id === "codex" ? { ...profile, enabled: true, command: process.execPath } : profile),
      agentRouting: { ...settings.agentRouting, thinking: { providerId: "claude", model: "" } }
    });
    const base = await startServer(service);
    const post = (path: string, body: unknown) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const intake = { projectType: "auto", idea: "完善工作区项目", materials: [], nativeWorkspace: true };
    const response = await post("/api/projects", intake);
    expect(response.status).toBe(201);
    const first: Project = await response.json();
    expect(first.agentWorkspace).toBe(true);
    expect(first.nativeWorkspace).not.toBe(true);
    expect((await post("/api/projects/" + first.id + "/conversation/workspace", {})).status).toBe(409);
    service.updateSettings({ agentRouting: { ...settings.agentRouting, thinking: { providerId: "codex", model: "" } } });
    const second = await post("/api/projects", intake);
    expect(await second.json()).toMatchObject({ nativeWorkspace: true, agentWorkspace: true });
    service.updateSettings({
      defaultProviderId: "claude",
      agentProfiles: settings.agentProfiles.map(profile => profile.id === "claude"
        ? { ...profile, enabled: true, command: process.execPath }
        : profile.id === "codex" ? { ...profile, enabled: false, command: "missing-codex-cli" } : profile),
      agentRouting: { thinking: { providerId: "", model: "" }, execution: { providerId: "", model: "" }, review: { providerId: "", model: "" } }
    });
    const claudeProject = await post("/api/projects", intake);
    expect(await claudeProject.json()).toMatchObject({ nativeWorkspace: true, agentWorkspace: true });
  });

  it("creates a persisted proposal intake from the brief and materials before a single generation request", async () => {
    const dir = mkdtempSync(join(tmpdir(), "specpilot-proposal-intake-"));
    directories.push(dir);
    vi.stubEnv("SPECPILOT_PROJECT_WORKSPACE_DIR", join(dir, "workspaces"));
    const store = new StateStore(join(dir, "state.json"));
    const service = new ProjectService(store);
    const analyze = vi.spyOn(service, "analyze");
    const generate = vi.spyOn(generationProvider, "generateProjectDeliverables").mockResolvedValue([
      { id: "prd", version: 1, title: "项目方案", lines: ["# 离线去重\n\n按首次出现保留原行。"] }
    ]);
    try {
      const base = await startServer(service);
      const projects = base + "/api/projects";
      const post = (body: unknown) => fetch(projects, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const input = { idea: "帮我做个离线工具\n按首次出现的顺序去重。", projectType: "auto", materials: [
        { type: "document", purpose: "reference", label: "样例", name: "example.md", content: "A, B, A 应保留 A, B" }
      ] };
      expect((await post({ ...input, idea: "  " })).status).toBe(400);
      expect((await post({ ...input, companyTemplateId: "missing" })).ok).toBe(false);
      expect(service.list()).toHaveLength(0);
      const created = await post(input);
      expect(created.status).toBe(201);
      const project: Project = await created.json();
      expect(project).toMatchObject({ sourceIdea: input.idea, scope: [input.idea], materials: input.materials,
        analysis: { deliveryProfile: { capabilities: [], planningDepth: "proposal", outcome: "plan" }, source: { providerId: "user-input" } } });
      expect(project.workspacePath).toBe(join(dir, "workspaces", project.id));
      expect(existsSync(project.workspacePath!)).toBe(true);
      expect(store.read().projects.find(item => item.id === project.id)).toMatchObject({ sourceIdea: input.idea, materials: input.materials });
      const docs = projects + "/" + project.id + "/deliverables";
      expect((await (await fetch(docs + "/progress")).json()).run).toBeNull();
      expect(generate).toHaveBeenCalledTimes(0);
      expect((await fetch(docs, { method: "POST" })).status).toBe(200);
      expect((await fetch(docs, { method: "POST" })).status).toBe(200);
      expect((await (await fetch(docs + "/prd/markdown?version=1")).text()).trim()).toBe("# 离线去重\n\n按首次出现保留原行。");
      expect(generate).toHaveBeenCalledTimes(1);
      expect(generate.mock.calls[0][0]).toMatchObject({ sourceIdea: input.idea, materials: input.materials });
      expect(analyze).toHaveBeenCalledTimes(0);
    } finally {
      analyze.mockRestore();
      generate.mockRestore();
    }
  });

  it("starts an explicit headless handoff from the version the user saw and keeps that Markdown downloadable", async () => {
    const dir = mkdtempSync(join(tmpdir(), "specpilot-proposal-handoff-"));
    directories.push(dir);
    const store = new StateStore(join(dir, "state.json"));
    const state = emptyState();
    const project = eventProject();
    project.analysis.source.providerId = "user-input";
    project.analysis.deliveryProfile = { capabilities: [], outcome: "plan", planningDepth: "proposal", outOfScope: [] };
    const original = "# 方案\n\n以命令行离线处理";
    state.projects = [project];
    state.deliverables[project.id] = [{ id: "prd", title: "项目方案", lines: [original], version: 2 }];
    store.write(state);
    const base = await startServer(new ProjectService(store));
    const url = base + "/api/projects/" + project.id;
    const handoff = (proposalVersion?: number) => fetch(url + "/revisions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
      request: "按当前方案准备命令行开发", expandPlan: true, nextOutcome: "delivery", capabilities: ["cli"], proposalVersion
    }) });
    const generator = vi.spyOn(generationProvider, "generateProjectDeliverables").mockResolvedValue(
      (["task"] as const).map(id => ({ id, title: id, lines: ["# 文档\n\n后续内容"] })));
    try {
      expect((await handoff()).status).toBe(400);
      expect((await handoff(1)).status).toBe(409);
      expect(generator).toHaveBeenCalledTimes(0);
      const accepted = await handoff(2);
      expect(accepted.status).toBe(201);
      const result = await accepted.json();
      expect(result.project.analysis.deliveryProfile).toMatchObject({ capabilities: ["cli"], outcome: "delivery", planningDepth: "detailed" });
      expect(result.deliverables.map((item: { id: string }) => item.id)).toEqual(["prd", "task"]);
      expect(generator.mock.calls[0][4]?.[0].lines).toEqual([original]);
      expect(await (await fetch(url + "/deliverables/prd/markdown?version=2")).text()).toBe(original);
      expect(store.read().projects[0].analysis.deliveryProfile).toEqual(result.project.analysis.deliveryProfile);
    } finally { generator.mockRestore(); }
  });

  it("downloads the exact requested proposal as a standalone Markdown file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "specpilot-proposal-md-"));
    directories.push(dir);
    const store = new StateStore(join(dir, "state.json"));
    const state = emptyState();
    const project = eventProject();
    project.analysis.deliveryProfile = { capabilities: [], outcome: "plan", planningDepth: "proposal", outOfScope: [] };
    state.projects = [project];
    store.write(state);
    const base = await startServer(new ProjectService(store));
    const docs = `${base}/api/projects/${project.id}/deliverables`;
    const download = docs + "/prd/markdown";
    const first = "# 项目方案\n\n## 试跑\n\n1. 阅读原稿\n2. 确认样稿\n";
    const next = first + "\n| 角色 | 结果 |\n| --- | --- |\n| 编辑 | 接受新稿 |";
    const generate = vi.spyOn(generationProvider, "generateProjectDeliverables").mockResolvedValue([
      { id: "prd", version: 1, title: "项目方案", lines: [first] }
    ]);
    try {
      expect((await fetch(download)).status).toBe(404);
      const generated = await fetch(docs, { method: "POST" });
      expect(generated.status).toBe(200);
      expect((await fetch(docs + "/prd", { method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "项目方案", lines: [next] }) })).status).toBe(200);
      const archived = await fetch(download + "?version=1");
      expect(archived.status).toBe(200);
      expect(archived.headers.get("content-type")).toMatch(/^text\/markdown; charset=utf-8$/i);
      expect(archived.headers.get("content-disposition")).toMatch(/attachment;.*v1\.md/);
      expect((await archived.text()).trimEnd()).toBe(first.trimEnd());
      expect((await (await fetch(download)).text()).trimEnd()).toBe(next);
      expect((await fetch(download + "?version=333")).status).toBe(404);
      expect((await fetch(download + "?version=0")).status).toBe(400);
      expect((await fetch(download + "?version=1&version=2")).status).toBe(400);
      expect(generate).toHaveBeenCalledTimes(1);
    } finally {
      generate.mockRestore();
    }
  });

  it("downloads each detailed Markdown document by kind and version", async () => {
    const dir = mkdtempSync(join(tmpdir(), "specpilot-detailed-md-"));
    directories.push(dir);
    const store = new StateStore(join(dir, "state.json"));
    const state = emptyState();
    const project = eventProject();
    state.projects = [project];
    const docs = [
      { id: "prd", title: "需求说明", lines: ["# 需求\n\n输入 CSV。"] },
      { id: "technical", title: "技术方案", lines: ["# 契约\n\n| 输入 | 输出 |\n| --- | --- |\n| 文件 | 报告 |"] },
      { id: "plan", title: "开发计划", lines: ["# 试跑\n\n1. 校对测试样本。"] }
    ] as const;
    state.deliverables[project.id] = docs.map(doc => ({ ...doc, lines: [...doc.lines], version: 7 }));
    store.write(state);
    const base = await startServer(new ProjectService(store));
    const path = `${base}/api/projects/${project.id}/deliverables`;
    for (const doc of docs) {
      const response = await fetch(`${path}/${doc.id}/markdown?version=7`);
      expect(response.status).toBe(200);
      expect(decodeURIComponent(response.headers.get("Content-Disposition")!)).toContain(doc.title + "-v7.md");
      expect(await response.text()).toBe(doc.lines[0]);
      expect((await fetch(`${path}/${doc.id}/markdown?version=1`)).status).toBe(404);
    }
    expect((await fetch(path + "/prototype/markdown")).status).toBe(404);
    expect((await fetch(path + "/task/markdown")).status).toBe(404);
  });

  it("exposes live planning progress, isolates retries, and reuses saved deliverables", async () => {
    const dir = mkdtempSync(join(tmpdir(), "specpilot-planning-progress-"));
    directories.push(dir);
    const store = new StateStore(join(dir, "state.json"));
    const state = emptyState();
    const project = eventProject();
    state.projects = [project, { ...project, id: "other-project" }];
    store.write(state);
    const base = await startServer(new ProjectService(store));
    const url = `${base}/api/projects/${project.id}/deliverables`;
    const read = async () => (await fetch(url + "/progress")).json();
    const post = (runId?: string) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ runId }) });
    let started!: () => void;
    const firstUpdate = new Promise<void>(resolve => { started = resolve; });
    let fail!: (error: Error) => void;
    let late!: () => void;
    const spy = vi.spyOn(generationProvider, "generateProjectDeliverables")
      .mockImplementationOnce(async (_project, _settings, _revision, _context, _previous, _signal, options) => {
        options?.onPlanningProgress?.({ stage: "writing", preview: "先验证核心流程。", detail: "读取了 1 份参考资料" });
        late = () => options?.onPlanningProgress?.({ stage: "revising", detail: "旧请求" });
        started();
        return new Promise((_resolve, reject) => { fail = reject; });
      })
      .mockImplementationOnce(async (_project, _settings, _revision, _context, _previous, _signal, options) => {
        late();
        options?.onPlanningProgress?.({ stage: "checking" });
        return [{ id: "prd", title: "项目方案", version: 1, lines: ["从核心流程开始。"] }];
      });
    try {
      expect(await read()).toEqual({ run: null });
      expect((await fetch(base + "/api/projects/absent/deliverables/progress")).status).toBe(404);
      expect((await post("bad id")).status).toBe(400);
      const pending = post("first-version");
      await firstUpdate;
      expect(await read()).toMatchObject({ run: { id: "first-version", projectId: project.id, status: "running", stage: "writing", preview: "先验证核心流程。", details: ["读取了 1 份参考资料"] } });
      expect(await (await fetch(base + "/api/projects/other-project/deliverables/progress")).json()).toEqual({ run: null });
      const concurrent = await post("concurrent");
      expect(concurrent.status).toBe(409);
      expect(await concurrent.json()).toMatchObject({ code: "GENERATION_RUNNING" });
      fail(new ProviderRuntimeError("AGENT_PROTOCOL_INVALID", "private provider diagnostics"));
      const failed = await pending;
      expect(failed.status).toBe(502);
      expect(await failed.json()).toEqual({ code: "AGENT_PROTOCOL_INVALID", message: "未收到可保存的完整方案，项目需求已保留。" });
      expect((await read()).run).toMatchObject({ id: "first-version", status: "failed", finishedAt: expect.any(Number), error: "未收到可保存的完整方案，项目需求已保留。" });
      expect(store.read().deliverables[project.id]).toBeUndefined();
      expect((await post("second-version")).status).toBe(200);
      const completion = (await read()).run;
      expect(completion).toMatchObject({ id: "second-version", status: "completed", stage: "checking", details: [], finishedAt: expect.any(Number) });
      expect(completion.preview).toBeUndefined();
      expect(store.read().deliverables[project.id][0].title).toBe("项目方案");
      expect((await post()).status).toBe(200);
      expect(spy).toHaveBeenCalledTimes(2);
      expect((await read()).run).toEqual(completion);
    } finally { spy.mockRestore(); }
  });

  it("discovers models from the selected saved Agent without accepting commands from the request", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-api-models-")); directories.push(directory);
    const service = new ProjectService(new StateStore(join(directory,"state.json")));
    const command = join(directory,"agy");
    writeFileSync(command, `#!${process.execPath}\nconsole.log('native-agy-model\\tNative AGY');`, { mode:0o700 });
    const settings=service.settings();
    service.updateSettings({ ...settings,agentProfiles:settings.agentProfiles.map(profile=>profile.id==="antigravity"?{...profile,command}:profile) });
    const base=await startServer(service);
    const response=await fetch(`${base}/api/runtime/providers/antigravity/models?command=untrusted-command`);
    expect(response.status).toBe(200);expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({providerId:"antigravity",source:"agent",models:[{id:"native-agy-model",label:"Native AGY"}]});
    expect((await fetch(`${base}/api/runtime/providers/unknown/models`)).status).toBe(404);
  });


  it.each(["missing", "mismatched", "unverified"] as const)("enforces semantic review dispositions through the real model adapter (%s)", async status => {
    const project = eventProject();
    const brief = buildPrototypeBriefSnapshot(project, { version: 1, productType: "工具", audience: ["使用者"], goal: "开始任务", pageMap: [{ id: "main", title: "工具", route: "index.html", purpose: "执行操作" }], states: [{ id: "initial", label: "初始", description: "待开始", required: false }], visualDirection: { principles: ["清晰"], palette: ["中性"], typography: ["可读"], layout: ["单栏"], components: ["操作"] }, acceptanceCriteria: ["显示操作结果"] } as PrototypeBrief);
    const artifact: PrototypeArtifact = { kind: "html", contractVersion: 1, entryPath: "index.html", generatedAt: "now", brief, files: [{ path: "index.html", mimeType: "text/html", content: '<!doctype html><html><meta name="viewport" content="width=device-width"><button id="run">开始</button><p id="result"></p><script src="app.js"></script></html>' }, { path: "app.js", mimeType: "text/javascript", content: 'document.querySelector("#run").onclick=()=>document.querySelector("#result").textContent="完成";' }], interactions: [{ id: "run", label: "开始", description: "操作结果", requirementIds: ["requirement-1"], steps: [{ action: "click", selector: "#run" }], expected: { selector: "#result", text: "完成" } }] };
    const disposition = { requirementId: "requirement-1", status, interactionIds: ["run"], evidence: "当前 app.js 只输出固定文字，未执行需求约定的任务", recommendation: "按冻结任务实现操作，再更新断言" };
    const observed: Array<{ messages?: Array<{ role?: string; content?: unknown }> }> = [];
    const endpoint = await startModelServer({ prototypeArtifact: artifact, visualReviewResponse: { requirementAssessments: status === "missing" ? undefined : [disposition] } }, observed);
    const settings = emptyState().settings;
    settings.modelEndpoint = endpoint; settings.modelName = "test-model"; settings.defaultProviderId = "embedded";
    settings.agentProfiles = [{ id: "embedded", name: "Test", kind: "model", enabled: true, capabilities: ["analysis", "planning", "implementation", "testing"] }];
    const before = JSON.stringify(artifact);
    const pending = reviewPrototypeArtifactWithProvider(project, settings, artifact);
    if (status === "missing") await expect(pending).rejects.toMatchObject({ code: "PROTOTYPE_VISUAL_REVIEW_INCOMPLETE" });
    else {
      const result = await pending;
      expect(result.overall).toBe(status === "mismatched" ? "failed" : "attention");
      expect(result.requirementAssessments).toEqual([disposition]);
      expect(result.findings).toHaveLength(status === "mismatched" ? 1 : 0);
    }
    expect(JSON.stringify(artifact)).toBe(before);
    const input = JSON.stringify(observed[0]);
    expect(input).toContain("requirementAssessments");
    expect(input).toContain("app.js");
    expect(observed).toHaveLength(1);
  }, 30_000);

  it.each(["missing", "unknown-source", "missing-task", "duplicate-source"])("rejects %s acceptance ownership before any prototype execution", async (failure) => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-ownership-plan-api-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json")); const state = emptyState(); state.projects = [eventProject()]; store.write(state);
    const deliverables = qualityPlanningDeliverables();
    const draft = { prototypeRequirements: [{ id: "requirement-1", label: "开始" }], journeyRequirementIds: [] as string[], assignments: deliveryRequirementSources(eventProject()).map(source => ({ sourceId: source.id, prototypeRequirementIds: ["requirement-1"], implementation: deliverables.find(item => item.id === "task")!.lines.map(line => ({ taskId: line.slice(0, 3), evidenceKinds: ["test"] })) })) };
    if (failure === "unknown-source") draft.assignments[0].sourceId = "missing";
    if (failure === "missing-task") draft.assignments[0].implementation = [];
    if (failure === "duplicate-source") draft.assignments.push(draft.assignments[0]);
    const observed: Array<{ messages?: Array<{ role?: string; content?: unknown }>; tools?: unknown[] }> = [];
    const endpoint = await startModelServer({ deliverables, acceptancePlan: failure === "missing" ? undefined : draft, prototypeArtifact: { contractVersion: 1, entryPath: "index.html", files: [], interactions: [] } }, observed);
    const baseUrl = await startServer(new ProjectService(store));
    await fetch(`${baseUrl}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modelEndpoint: endpoint, modelName: "test-model", defaultProviderId: "embedded", agentProfiles: [{ id: "embedded", name: "Mock Planner", kind: "model", enabled: true, capabilities: ["analysis", "planning", "implementation", "testing"] }] }) });
    const response = await fetch(`${baseUrl}/api/projects/project_events/deliverables`, { method: "POST" });
    expect(response.status).toBe(502); expect(await response.json()).toMatchObject({ code: "DELIVERABLES_INVALID" });
    expect(observed).toHaveLength(2); expect(observed.every(request => !request.tools?.length)).toBe(true);
    expect(store.read().deliverables.project_events || []).toEqual([]);
  });

  it.each([false, true])("persists project discussion through real model HTTP without changing facts or creating deliverables (stream=%s)", async (stream) => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-discussion-api-")); directories.push(directory);
    const project = eventProject();
    const store = new StateStore(join(directory, "state.json")); const state = emptyState(); state.projects = [project]; store.write(state);
    const observed: Array<{ messages?: Array<{ role?: string; content?: unknown }> }> = [];
    const endpoint = await startModelServer({ reply: "请先明确核心用户，这是讨论回复。" }, observed);
    const service = new ProjectService(store); const baseUrl = await startServer(service);
    await fetch(`${baseUrl}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modelEndpoint: endpoint, modelName: "test-model", defaultProviderId: "embedded", agentProfiles: [{ id: "embedded", name: "Conversation fixture", kind: "model", enabled: true, capabilities: ["analysis", "planning", "implementation", "testing"] }] }) });
    const before = JSON.stringify(service.get(project.id));
    const send = (id: string, body: unknown) => fetch(`${baseUrl}/api/projects/${id}/conversation`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    expect((await send(project.id, { message: "   " })).status).toBe(400);
    expect((await send("missing", { message: "问题" })).status).toBe(404);
    const response = stream
      ? await fetch(`${baseUrl}/api/projects/${project.id}/conversation/events`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: "这个项目怎么规划？", mode: "discussion" }) })
      : await send(project.id, { message: "这个项目怎么规划？" });
    expect(response.status).toBe(stream ? 200 : 201);
    let result;
    if (stream) {
      const text = await response.text();
      const events = text.split("\n").filter(line => line.startsWith("data:")).map(line => JSON.parse(line.slice(5)));
      expect(events).toContainEqual({ type: "status", status: "sent" });
      expect(events).toContainEqual(expect.objectContaining({ type: "provider", providerName: "Conversation fixture" }));
      expect(events).toContainEqual({ type: "delta", text: "请先明确核心用户，这是讨论回复。", replace: true });
      expect(events.at(-1)).toEqual({ type: "done" });
      result = events.find(event => event.type === "complete")?.result;
      expect(result).toBeDefined();
    } else { expect(response.headers.get("cache-control")).toBe("no-store"); result = await response.json(); }
    expect(result.revision.conversationRun).toMatchObject({ tools: [], providerName: "Conversation fixture", finishedAt: expect.any(Number) }); expect(result.revision).toMatchObject({ kind: "discussion", reply: "请先明确核心用户，这是讨论回复。", affectedDeliverables: [] });
    expect(JSON.stringify(service.get(project.id))).toBe(before); expect(service.getDeliverables(project.id) || []).toHaveLength(0);
    expect(observed).toHaveLength(1); expect(JSON.stringify(observed)).toContain("这个项目怎么规划？");
    const restored = new ProjectService(new StateStore(join(directory, "state.json")));
    expect(restored.revisions(project.id)[0].reply).toBe(result.revision.reply);
  });

  it("persists backend ownership through HTTP planning and task creation without inventing a prototype or treating the plan as proof", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-backend-owned-api-")); directories.push(directory);
    const project = eventProject(); project.name = "本地存储库"; project.scope = ["真实存储和备份恢复", "out: UI和HTTP服务"]; project.analysis.coreLoop = ["写入 → 重启读取"];
    project.analysis.deliveryProfile = { capabilities: ["library"], outOfScope: ["UI", "HTTP"], outcome: "delivery" };
    const line = "T01 存储模块｜上下文：读取公共接口与恢复测试｜验收：写入真实数据后重启仍可读取且备份可恢复｜验证：pnpm test；数据库恢复检查｜回滚：保留恢复前的数据副本";
    const draft = { prototypeRequirements: [], journeyRequirementIds: [], assignments: deliveryRequirementSources(project).filter(source => source.required).map(source => ({ sourceId: source.id, prototypeRequirementIds: [], prototypeExclusionReason: "纯库项目以真实模块调用与数据库恢复验收，不生成页面", implementation: [{ taskId: "T01", evidenceKinds: ["test", "database"] }] })) };
    const deliverables = qualityPlanningDeliverables().filter(item => item.id !== "prototype").map(item => item.id === "task" ? { ...item, lines: [line], acceptanceEvidenceMatrix: [{ criterion: line, evidenceKinds: ["test"] }] } : { ...item, lines: item.lines.map(text => text.replaceAll("益智关卡主流程", "模块输入输出和存储恢复")) });
    const store = new StateStore(join(directory, "state.json")); const state = emptyState(); state.projects = [project]; store.write(state);
    const observed: Array<{ messages?: Array<{ role?: string; content?: unknown }>; tools?: unknown[] }> = [];
    const modelOutput = { deliverables, acceptancePlan: draft };
    const endpoint = await startModelServer(modelOutput, observed);
    const service = new ProjectService(store); const baseUrl = await startServer(service);
    await fetch(`${baseUrl}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modelEndpoint: endpoint, modelName: "test-model", defaultProviderId: "embedded", agentProfiles: [{ id: "embedded", name: "Mock Planner", kind: "model", enabled: true, capabilities: ["analysis", "planning", "implementation", "testing"] }] }) });
    const response = await fetch(`${baseUrl}/api/projects/project_events/deliverables`, { method: "POST" });
    expect(response.status, JSON.stringify(await response.clone().json())).toBe(200);
    const result = await response.json() as { deliverables: import("../domain/project/types").Deliverable[] };
    expect(result.deliverables.map(item => item.id)).toEqual(["prd", "technical", "plan", "task"]);
    expect(result.deliverables.find(item => item.id === "task")?.acceptanceEvidenceMatrix?.[0].evidenceKinds).toEqual(["test", "database"]);
    expect(observed).toHaveLength(1); expect(observed[0].tools).toBeUndefined();
    expect((await fetch(`${baseUrl}/api/projects/project_events/deliverables/task/approve`, { method: "POST" })).status).toBe(200);
    expect((await fetch(`${baseUrl}/api/projects/project_events/deliverables/task/agent-tasks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status).toBe(201);
    const task = service.agentStatus(project.id)!.tasks[0];
    expect(task.plannedTaskId).toBe("T01"); expect(task.acceptancePlan?.sources).toEqual(deliveryRequirementSources(project));
    expect(task.prototypeArtifact).toBeUndefined(); expect(task.acceptanceEvidenceMatrix?.[0].requiredEvidenceKinds).toEqual(["test", "database"]);
    expect(service.projectTraceability(project.id)?.summary).toMatchObject({ requirementCount: 3, linkedRequirementCount: 3, verifiedRequirementCount: 0 });
    const otherDeliverables = structuredClone(service.getDeliverables(project.id)!.filter(item => item.id !== "task"));
    service.updateDeliverable(project.id, "task", { title: "编辑过的任务", lines: [line.replace("pnpm test", "pnpm test --filter storage")] });
    expect((await fetch(`${baseUrl}/api/projects/project_events/deliverables/task/approve`, { method: "POST" })).status).toBe(409);
    expect((await fetch(`${baseUrl}/api/projects/project_events/deliverables/task/rebuild`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prototypeVersion: 1 }) })).status).toBe(409);
    modelOutput.deliverables = modelOutput.deliverables.filter(item => item.id === "task");
    const rebuiltResponse = await fetch(`${baseUrl}/api/projects/project_events/deliverables/task/rebuild`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(rebuiltResponse.status, JSON.stringify(await rebuiltResponse.clone().json())).toBe(201);
    const rebuilt = await rebuiltResponse.json() as import("../domain/project/types").TaskPackageRebuildResult;
    expect(rebuilt.prototypeVersion).toBeUndefined(); expect(rebuilt.deliverable.version).toBe(3); expect(rebuilt.deliverable.status).toBe("review");
    expect(rebuilt.deliverable.acceptancePlan?.taskBindings).toEqual([{ taskId: "T01", criterion: line }]);
    expect(service.getDeliverables(project.id)!.filter(item => item.id !== "task")).toEqual(otherDeliverables);
    expect(observed).toHaveLength(2); expect(observed.every(request => !request.tools?.length)).toBe(true);
    expect(service.projectTraceability(project.id)?.summary.verifiedRequirementCount).toBe(0);
  });

  it.each(["canonical", "provider-planning-envelope"])("freezes mixed UI and operations ownership through real desktop/mobile prototype execution without claiming implementation proof (%s)", async shape => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-mixed-ownership-browser-")); directories.push(directory);
    const project = eventProject(); project.analysis.projectKind = "saas"; project.scope = ["独立登录反馈", "创建和查询记录", "真实持久化备份恢复与健康检查"]; project.analysis.coreLoop = ["登录反馈", "创建记录 → 查询结果", "真实恢复与健康检查"];
    project.analysis.deliveryProfile = { capabilities: ["ui", "http-api"], outcome: "delivery", outOfScope: [] };
    const lines = [
      "T01 登录模块｜上下文：读取用户角色与登录接口｜验收：登录反馈符合权限边界｜验证：pnpm test；浏览器登录测试｜回滚：保留原登录模块",
      "T02 记录模块｜上下文：读取记录字段与接口｜验收：记录可创建、保存并查询｜验证：pnpm test；浏览器创建并检索；API和数据库检查｜回滚：恢复原记录模块及数据",
      "T03 运行维护｜上下文：读取存储与恢复接口｜验收：真实数据重启后保持且可备份恢复｜验证：pnpm test；API健康和数据库恢复检查｜回滚：保留恢复前数据库副本"
    ];
    const draft = { prototypeRequirements: [{ id: "auth", label: "独立登录反馈" }, { id: "create", label: "创建记录" }, { id: "query", label: "查询记录" }], journeyRequirementIds: ["create", "query"], assignments: deliveryRequirementSources(project).map(source => {
      const auth = ["scope-1", "core-1-1"].includes(source.id); const operations = ["scope-3", "core-3-1"].includes(source.id);
      return { sourceId: source.id, prototypeRequirementIds: operations ? [] : auth ? ["auth"] : source.id === "core-2-1" ? ["create"] : source.id === "core-2-2" ? ["query"] : ["create", "query"], ...(operations ? { prototypeExclusionReason: "真实存储、恢复及服务健康在实现工作区验收，原型模拟不作证明" } : {}), implementation: [{ taskId: operations ? "T03" : auth ? "T01" : "T02", evidenceKinds: operations ? ["test", "api", "database"] : auth ? ["test", "browser"] : ["test", "browser", "api", "database"] }] };
    }) };
    const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="shell.css"><link rel="stylesheet" href="styles.css"></head><body><main><h1>记录工作台</h1><button id="auth" onclick="document.querySelector('#auth-result').textContent='原型登录反馈'">模拟登录</button><p id="auth-result"></p><label>名称<input id="name"></label><button id="save">创建</button><label>搜索<input id="search"></label><ul id="records"></ul>${"<section><h2>工作说明</h2><p>创建记录后按名称查找，以实际渲染结果核对交互。</p></section>".repeat(60)}</main><script>const rows=[];const input=document.querySelector('#name'),search=document.querySelector('#search'),list=document.querySelector('#records');function render(){list.replaceChildren(...rows.filter(row=>row.includes(search.value)).map(row=>{const li=document.createElement('li');li.textContent=row;return li}))}document.querySelector('#save').onclick=()=>{rows.push(input.value);render()};search.oninput=render;</script><script src="app.js"></script></body></html>`;
    const deliverables = qualityPlanningDeliverables().map(item => item.id === "task" ? { ...item, lines } : item);
    const providerPlan = structuredClone(draft) as unknown as { assignments: Array<Record<string, unknown>> };
    if (shape === "provider-planning-envelope") {
      for (const item of providerPlan.assignments) {
        item.prototypeRequirementsIds = item.prototypeRequirementIds;
        delete item.prototypeRequirementIds;
      }
    }
    const endpoint = await startModelServer({ deliverables, acceptancePlan: providerPlan, prototypeBrief: { ...(shape === "provider-planning-envelope" ? { acceptancePlan: { prototypeRequirements: [{ id: "untrusted-nested", label: "Must not replace top-level ownership" }], journeyRequirementIds: [] } } : {}), version: 1, productType: "SaaS", audience: ["操作员"], goal: "创建并查询", pageMap: [{ id: "main", title: "工作台", purpose: "独立登录与记录操作", route: "index.html" }], states: [{ id: "initial", label: "初始", description: "待操作", required: false }], visualDirection: { principles: ["主任务"], palette: ["中性"], typography: ["可读"], layout: ["工作区"], components: ["表单"] }, acceptanceCriteria: ["独立登录反馈可见，创建后可检索记录"] }, prototypeArtifact: { contractVersion: 1, entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: html }, { path: "shell.css", mimeType: "text/css", content: "main{box-sizing:border-box;max-width:100%;padding:16px}" }, { path: "app.js", mimeType: "text/javascript", content: "// This fixture implements its two interactions inline in index.html." }, { path: "styles.css", mimeType: "text/css", content: ":root{--bg:#fff;--fg:#111}body{color:var(--fg);background:var(--bg)}input{max-width:90%}@media(max-width:600px){main{padding:12px}}" }], interactions: [{ id: "auth", label: "登录反馈", description: "独立原型登录反馈", requirementIds: ["auth"], moduleIds: ["module-main"], fileDependencies: ["index.html", "styles.css", "shell.css", "app.js"], steps: [{ action: "click", selector: "#auth" }], expected: { selector: "#auth-result", text: "原型登录反馈" } }, { id: "flow", label: "创建后查询", description: "从新记录到查询结果", requirementIds: ["create", "query"], moduleIds: ["module-main"], fileDependencies: ["index.html", "styles.css", "shell.css", "app.js"], journey: { goal: "创建记录", outcome: "可按名称查询", checkpoints: [{ requirementId: "create", step: 2 }, { requirementId: "query", step: 3 }] }, steps: [{ action: "input", selector: "#name", value: "Example" }, { action: "click", selector: "#save", expected: { selector: "#records", text: "Example" } }, { action: "input", selector: "#search", value: "Example" }], expected: { selector: "#records", text: "Example" } }] } });
    const store = new StateStore(join(directory, "state.json")); const state = emptyState(); state.projects = [project]; store.write(state);
    const service = new ProjectService(store); const baseUrl = await startServer(service);
    await fetch(`${baseUrl}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modelEndpoint: endpoint, modelName: "test-model", defaultProviderId: "embedded", agentProfiles: [{ id: "embedded", name: "Mock Planner", kind: "model", enabled: true, capabilities: ["analysis", "planning", "implementation", "testing"] }] }) });
    const response = await fetch(`${baseUrl}/api/projects/project_events/deliverables`, { method: "POST" });
    const result = await response.json() as { deliverables: import("../domain/project/types").Deliverable[] };
    expect(response.status, JSON.stringify(result)).toBe(200);
    const prototype = result.deliverables.find(item => item.id === "prototype")!; const snapshot = prototype.artifact?.brief;
    if (snapshot?.version !== 2 || !prototype.artifact) throw new Error("missing frozen prototype");
    expect(snapshot.interactionRequirements).toEqual(draft.prototypeRequirements); expect(snapshot.journeyRequirementIds).toEqual(["create", "query"]);
    expect(snapshot.acceptancePlan?.sources).toEqual(deliveryRequirementSources(project));
    expect(snapshot.acceptancePlan?.assignments).toEqual(draft.assignments);
    expect(snapshot.acceptancePlan?.taskBindings).toEqual(lines.map((criterion, index) => ({ taskId: `T0${index + 1}`, criterion })));
    expect(result.deliverables.every(item => JSON.stringify(item.acceptancePlan) === JSON.stringify(snapshot.acceptancePlan))).toBe(true);
    expect(service.getDeliverables(project.id)?.find(item => item.id === "prototype")?.artifact?.brief).toEqual(snapshot);
    const browser = await checkGeneratedPrototype(prototype.artifact);
    expect(browser.passed, JSON.stringify(browser)).toBe(true);
    const evidence = browser.suites.flatMap(item => item.suite.results);
    expect(evidence.filter(item => item.status === "passed")).toHaveLength(4);
    expect(evidence.map(item => `${item.interactionId}:${item.viewport}`)).toEqual(expect.arrayContaining(["auth:desktop", "auth:mobile", "flow:desktop", "flow:mobile"]));
    expect(result.deliverables.find(item => item.id === "task")?.acceptanceEvidenceMatrix?.[2].evidenceKinds).toEqual(expect.arrayContaining(["test", "api", "database"]));
    expect(service.projectTraceability(project.id)?.summary).toMatchObject({ requirementCount: 7, verifiedRequirementCount: 0, taskCount: 0 });
  }, 30_000);

  it.each([false, true])("rebuilds task ownership without rewriting the frozen prototype (drift=%s)", async drift => {
    const project = eventProject();
    const originalLine = qualityPlanningDeliverables().find(item => item.id === "task")!.lines[0];
    const line = originalLine.replace("关卡模块1", "关卡验证模块");
    const draft = { prototypeRequirements: [{ id: "start", label: "开始游戏" }], journeyRequirementIds: [] as string[], assignments: deliveryRequirementSources(project).map(source => ({ sourceId: source.id, prototypeRequirementIds: ["start"], implementation: [{ taskId: "T01", evidenceKinds: ["test", "browser"] as const }] })) };
    const parsedDraft = { ...draft, assignments: draft.assignments.map(item => ({ ...item, implementation: item.implementation.map(target => ({ ...target, evidenceKinds: [...target.evidenceKinds] })) })) };
    const frozenPlan = freezeAcceptancePlan(project, parsedDraft, [originalLine]);
    const brief = buildPrototypeBriefSnapshot(project, { version: 1, acceptancePlan: frozenPlan, productType: "game", audience: ["玩家"], goal: "开始", pageMap: [{ id: "main", title: "游戏", purpose: "开始", route: "index.html" }], states: [{ id: "initial", label: "初始", description: "待开始", required: false }], visualDirection: { principles: ["主任务"], palette: ["中性"], typography: ["可读"], layout: ["画布"], components: ["操作"] }, acceptanceCriteria: ["开始有反馈"] });
    const previous: import("../domain/project/types").Deliverable[] = [{ id: "prototype", title: "游戏", lines: ["开始"], version: 4, artifact: { kind: "html", entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<button>开始</button>" }], brief, generatedAt: "2026-11-01" } }, { id: "task", title: "任务", lines: [originalLine], acceptancePlan: frozenPlan, version: 1 }];
    const before = structuredClone(previous);
    if (drift) parsedDraft.prototypeRequirements[0].label = "伪造另一项功能";
    const observed: Array<{ messages?: Array<{ role?: string; content?: unknown }>; tools?: unknown[] }> = [];
    const endpoint = await startModelServer({ deliverables: [{ id: "task", title: "任务", lines: [line] }], acceptancePlan: parsedDraft }, observed);
    const settings: import("../domain/project/types").AppSettings = { ...emptyState().settings, modelEndpoint: endpoint, modelName: "test-model", defaultProviderId: "embedded", agentProfiles: [{ id: "embedded", name: "Mock Planner", kind: "model" as const, enabled: true, capabilities: ["analysis", "planning", "implementation", "testing"] as import("../domain/project/types").AgentProfile["capabilities"] }] };
    const request = generateWithProvider(project, settings, undefined, undefined, previous, AbortSignal.timeout(30_000), { taskOnly: true });
    if (drift) { await expect(request).rejects.toMatchObject({ code: "DELIVERABLES_INVALID" }); expect(observed).toHaveLength(2); }
    else { const result = await request; expect(result).toHaveLength(1); expect(result[0].acceptancePlan?.taskBindings).toEqual([{ taskId: "T01", criterion: line }]); expect(result[0].acceptancePlan?.prototypeRequirements).toEqual(frozenPlan.prototypeRequirements); expect(observed).toHaveLength(1); }
    expect(observed.every(item => !item.tools?.length)).toBe(true); expect(previous).toEqual(before);
  });

  it("round-trips canonical read-only assertions and journey checkpoints without dropping fields", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-contract-api-")); directories.push(directory);
    const service = new ProjectService(new StateStore(join(directory, "state.json")));
    const updated = { id: "prototype" as const, title: "Prototype", lines: ["Current"], version: 2, status: "review" as const };
    const update = vi.spyOn(service, "updatePrototypeInteractionContract").mockReturnValue(updated);
    const interaction = { id: "flow", label: "Flow", description: "Create then find", requirementIds: ["create", "find"], journey: { goal: "Create", outcome: "Found", checkpoints: [{ requirementId: "create", step: 1 }, { requirementId: "find", step: 3 }] }, steps: [{ action: "click", selector: "#create", expected: { selector: "#result", text: "Created" } }, { action: "assert", selector: "#empty", expected: { selector: "#empty", value: "" } }, { action: "click", selector: "#find" }], expected: { selector: "#result", text: "Found" } };
    const baseUrl = await startServer(service);
    const send = (value: unknown) => fetch(`${baseUrl}/api/projects/project_events/deliverables/prototype/interactions`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version: 1, interactions: [value] }) });
    const response = await send(interaction);
    expect(response.status).toBe(200);
    expect(update).toHaveBeenCalledWith("project_events", 1, [interaction]);
    expect(await response.json()).toEqual(updated);
    const long = { ...interaction, steps: Array.from({ length: 64 }, () => ({ action: "click", selector: "#create" })), journey: { ...interaction.journey, checkpoints: [{ requirementId: "create", step: 1 }, { requirementId: "find", step: 64 }] } };
    update.mockClear();
    expect((await send(long)).status).toBe(200);
    expect(update).toHaveBeenCalledWith("project_events", 1, [long]);
    for (const invalid of [{ ...long, steps: [...long.steps, long.steps[0]] }, { ...long, journey: { ...long.journey, checkpoints: [{ requirementId: "find", step: 65 }] } }]) {
      update.mockClear();
      expect((await send(invalid)).status).toBe(400);
      expect(update).not.toHaveBeenCalled();
    }
    for (const steps of [
      [{ action: "delete", selector: "#create" }],
      [{ action: "assert", selector: "#result" }],
      [{ action: "click", selector: "#empty", value: "lost-value" }],
      [{ action: "assert", selector: "#result", expected: { selector: "#result", count: 2 } }]
    ]) {
      update.mockClear();
      expect((await send({ ...interaction, steps })).status).toBe(400);
      expect(update).not.toHaveBeenCalled();
    }
  });

  it.each(["visual", "functional", "mixed", "empty-files", "empty-interactions", "oversized", "long-interaction-id"])("validates bounded prototype repair requests: %s", async (scenario) => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-repair-api-")); directories.push(directory);
    const service = new ProjectService(new StateStore(join(directory, "state.json")));
    const job = { id: "repair-test", projectId: "project_events", baseVersion: 2, findingIds: [], status: "running" as const, phase: "preparing" as const, startedAt: "now", updatedAt: "now" };
    const start = vi.spyOn(service, "startPrototypeRepair").mockResolvedValue(job);
    const visual = { version: 2, reviewCheckedAt: "now", findingIds: ["finding"] };
    const functional = { version: 2, request: "Repair deterministic form failure and retry", filePaths: ["app.js"], interactionIds: ["submit"] };
    const input = scenario === "visual" ? visual : scenario === "mixed" ? { ...functional, ...visual } : scenario === "empty-files" ? { ...functional, filePaths: [] } : scenario === "empty-interactions" ? { ...functional, interactionIds: [] } : scenario === "oversized" ? { ...functional, request: "x".repeat(4001) } : scenario === "long-interaction-id" ? { ...functional, interactionIds: ["x".repeat(81)] } : functional;
    const baseUrl = await startServer(service);
    const response = await fetch(`${baseUrl}/api/projects/project_events/prototype/repair/async`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
    if (["visual", "functional"].includes(scenario)) {
      expect(response.status).toBe(202);
      expect(start).toHaveBeenCalledWith("project_events", input);
      expect(await response.json()).toEqual({ job });
    } else {
      expect(response.status).toBe(400);
      expect(start).not.toHaveBeenCalled();
    }
  });

  it("reports first-run prerequisites without mutating project state", async () => {
    const baseUrl = await startServer();
    const response = await fetch(`${baseUrl}/api/startup-check`);
    const result = await response.json() as { version: number; status: string; checks: Array<{ id: string; status: string }> };
    expect(response.status).toBe(200);
    expect(result.version).toBe(1);
    expect(result.checks.map((check) => check.id)).toEqual(expect.arrayContaining(["client-build", "state-directory", "state-schema", "browser-runtime"]));
  });
  it("manages user Skills and MCP configuration through the local API", async () => {
    const service = new ProjectService(new StateStore());
    const baseUrl = await startServer(service);
    const builtIn = service.workflowSkills().find((skill) => skill.source === "built-in" && skill.kind === "stage");
    expect(builtIn).toBeDefined();
    const builtInToggle = await fetch(`${baseUrl}/api/skills/${builtIn!.id}/enabled`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: false }) });
    expect(builtInToggle.status).toBe(409);
    expect(await builtInToggle.json()).toMatchObject({ code: "BUILTIN_SKILL_CORE" });
    const requiredSkill = "security-specialty-audit";
    const codingToggle = await fetch(`${baseUrl}/api/skills/${requiredSkill}/enabled`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: false }) });
    expect(codingToggle.status).toBe(409);
    expect(service.workflowSkills().find(skill => skill.id === requiredSkill)).toMatchObject({ enabled: true, requiredForCoding: true });
    const builtInSpecialistToggle = await fetch(`${baseUrl}/api/skills/frontend-design/enabled`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: false }) });
    expect(builtInSpecialistToggle.status).toBe(409);
    expect(await builtInSpecialistToggle.json()).toMatchObject({ code: "BUILTIN_SKILL_CORE" });

    const skillName = `api-test-skill-${Date.now()}`;
    try {
      const applicability = { stages: ["implementation"], capabilities: ["library"] };
      const invalidScope = await fetch(`${baseUrl}/api/skills`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: skillName, body: "Use bounded verification.", applicability: { stages: ["unknown-stage"], capabilities: [] } }) });
      expect(invalidScope.status).toBe(400);
      const createdResponse = await fetch(`${baseUrl}/api/skills`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: skillName, description: "API test", body: "Use bounded verification.", applicability }) });
      expect(createdResponse.status).toBe(201);
      const created = await createdResponse.json() as { id: string; editable: boolean; version: number };
      expect(created).toMatchObject({ id: skillName, editable: true, version: 1, kind: "specialist", applicability });

      const disabledResponse = await fetch(`${baseUrl}/api/skills/${created.id}/enabled`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: false }) });
      expect(disabledResponse.status).toBe(200);
      expect(await disabledResponse.json()).toEqual({ id: created.id, enabled: false });
      expect(service.workflowSkills().find((skill) => skill.id === created.id)?.enabled).toBe(false);

      const updatedResponse = await fetch(`${baseUrl}/api/skills/${created.id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: skillName, description: "Updated", body: "Use bounded verification and rollback." }) });
      expect(updatedResponse.status).toBe(200);
      expect(await updatedResponse.json()).toMatchObject({ id: created.id, version: 2, description: "Updated", applicability });

      const mcp = { id: "filesystem", label: "文件系统", transport: "stdio", enabled: true, command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem"] };
      const mcpResponse = await fetch(`${baseUrl}/api/mcp/servers`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ servers: [mcp] }) });
      expect(mcpResponse.status).toBe(200);
      expect(await mcpResponse.json()).toEqual({ servers: [mcp] });
      expect((await fetch(`${baseUrl}/api/mcp/servers`).then((response) => response.json())).servers).toEqual([mcp]);

      const duplicate = await fetch(`${baseUrl}/api/mcp/servers`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ servers: [mcp, mcp] }) });
      expect(duplicate.status).toBe(400);
      expect(await duplicate.json()).toMatchObject({ code: "DUPLICATE_MCP_ID" });
      const missingCommand = await fetch(`${baseUrl}/api/mcp/servers`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ servers: [{ ...mcp, command: "" }] }) });
      expect(missingCommand.status).toBe(400);
      expect(await missingCommand.json()).toMatchObject({ code: "INVALID_MCP_SERVERS" });
      const missingConfirmation = await fetch(`${baseUrl}/api/mcp/servers/filesystem/call`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ toolName: "read_file", arguments: { path: "README.md" }, confirmed: false }) });
      expect(missingConfirmation.status).toBe(400);
      expect(await missingConfirmation.json()).toMatchObject({ code: "MCP_CONFIRMATION_REQUIRED" });
    } finally {
      service.deleteWorkflowSkill(skillName);
    }
  });
  it("persists project-level MCP permissions separately from global server configuration", async () => {
    const file = join(tmpdir(), `specpilot-mcp-permissions-${Date.now()}.json`);
    directories.push(file);
    const store = new StateStore(file);
    store.write({ ...emptyState(), projects: [eventProject()] });
    const service = new ProjectService(store);
    const baseUrl = await startServer(service);
    const mcp = { id: "query", label: "查询服务", transport: "http", enabled: true, url: "http://127.0.0.1:1/mcp" };
    expect((await fetch(`${baseUrl}/api/mcp/servers`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ servers: [mcp] }) })).status).toBe(200);
    expect(await fetch(`${baseUrl}/api/projects/project_events/mcp-permissions`).then((response) => response.json())).toEqual({ projectId: "project_events", serverIds: null });
    const saved = await fetch(`${baseUrl}/api/projects/project_events/mcp-permissions`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverIds: [] }) });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ projectId: "project_events", serverIds: [] });
    expect(await fetch(`${baseUrl}/api/projects/project_events/mcp-permissions`).then((response) => response.json())).toEqual({ projectId: "project_events", serverIds: [] });
  });
  it("checks the configured release data directory instead of the source checkout", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-startup-data-")); directories.push(directory);
    const stateDirectory = join(directory, "state");
    mkdirSync(stateDirectory, { recursive: true });
    vi.stubEnv("SPECPILOT_STATE_FILE", join(stateDirectory, "app-state.json"));
    const baseUrl = await startServer(new ProjectService(new StateStore(join(stateDirectory, "app-state.json"))));
    const result = await fetch(`${baseUrl}/api/startup-check`).then((response) => response.json()) as { checks: Array<{ id: string; status: string }> };
    expect(result.checks.find((check) => check.id === "state-directory")?.status).toBe("passed");
  });
  it("cancels timed-out generation and discards its late result after a successful retry", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-generation-timeout-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [eventProject()];
    const original = { id: "prototype" as const, title: "Original", lines: ["Original"], version: 1, status: "draft" as const, updatedAt: new Date().toISOString() };
    state.deliverables.project_events = [original]; store.write(state);
    const service = new ProjectService(store);
    // Measure the generation transaction after the project's lazy startup
    // normalization, as in the normal project-open → generate workflow.
    service.get("project_events");
    const snapshot = store.read();
    let finishLate!: (value: typeof state.deliverables.project_events) => void;
    let signal: AbortSignal | undefined;
    const provider = vi.spyOn(generationProvider, "generateProjectDeliverables")
      .mockImplementationOnce((_project, _settings, _revision, _context, _existing, callerSignal) => {
        signal = callerSignal;
        return new Promise(resolve => { finishLate = resolve; });
      })
      .mockResolvedValueOnce([{ ...original, title: "Retry" }]);
    const realSetTimeout = globalThis.setTimeout;
    let expire!: () => void;
    const timer = vi.spyOn(globalThis, "setTimeout").mockImplementation((callback, ms, ...args) => {
      if (ms === PROTOTYPE_GENERATION_JOB_TIMEOUT_MS) expire = () => (callback as () => void)();
      return realSetTimeout(callback, ms, ...args);
    });
    try {
      const baseUrl = await startServer(service);
      const endpoint = `${baseUrl}/api/projects/project_events/prototype/generate`;
      const post = () => fetch(`${endpoint}/async`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ variantCount: 1, starterId: "official_template_interactive" }) });
      const { job } = await (await post()).json();
      expect(signal?.aborted).toBe(false);
      expire();
      await vi.waitFor(async () => {
        const status = await (await fetch(`${endpoint}/jobs/${job.id}`)).json();
        expect(status.job).toMatchObject({ status: "failed", error: { code: "PROTOTYPE_GENERATION_TIMEOUT" } });
      });
      expect(signal?.aborted).toBe(true);
      expect(store.read().projects).toEqual(snapshot.projects);
      expect(store.read().deliverables).toEqual(snapshot.deliverables);
      expect(store.read().deliverableHistory).toEqual(snapshot.deliverableHistory);
      const retried = await post();
      expect(retried.status).toBe(202);
      const retryJob = (await retried.json()).job;
      await vi.waitFor(async () => {
        const status = await (await fetch(`${endpoint}/jobs/${retryJob.id}`)).json();
        expect(status.job.status).toBe("completed");
      });
      const committed = store.read();
      expect(committed.deliverables.project_events[0]).toMatchObject({ title: "Retry", version: 2 });
      finishLate([{ ...original, title: "Stale result" }]);
      await new Promise(resolve => realSetTimeout(resolve, 10));
      expect(store.read()).toEqual(committed);
      const failed = await (await fetch(`${endpoint}/jobs/${job.id}`)).json();
      expect(failed.job.status).toBe("failed");
      expect(failed.job.result).toBeUndefined();
    } finally { timer.mockRestore(); provider.mockRestore(); }
  });

  it("keeps a saved proposal with UI in scope out of prototype and implementation jobs", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-proposal-stage-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); const project = eventProject();
    project.analysis.deliveryProfile = { outcome: "plan", planningDepth: "proposal", capabilities: ["ui"], outOfScope: [] };
    state.projects = [project];
    state.deliverables[project.id] = [
      { id: "prd", title: "项目方案", version: 1, lines: ["# 首版方案"] },
      { id: "task", title: "旧任务包", version: 1, status: "approved", lines: ["旧任务"] }
    ];
    state.prototypeGenerationJobs.old = { id: "old", projectId: project.id, status: "failed", phase: "failed", input: {}, startedAt: project.createdAt, updatedAt: project.createdAt };
    store.write(state);
    const service = new ProjectService(store);
    const base = `${await startServer(service)}/api/projects/${project.id}`;
    const before = store.read();
    const generate = vi.spyOn(generationProvider, "generateProjectDeliverables").mockRejectedValue(new Error("unexpected generation"));
    const readiness = vi.spyOn(service, "projectReadiness");
    try {
      for (const [path, code] of [
        ["prototype/generate", "PROTOTYPE_NOT_REQUESTED"],
        ["prototype/generate/async", "PROTOTYPE_NOT_REQUESTED"],
        ["prototype/generate/jobs/old/retry", "PROTOTYPE_NOT_REQUESTED"],
        ["prototype/generate/jobs/old/recover", "PROTOTYPE_NOT_REQUESTED"],
        ["deliverables/task/agent-tasks", "IMPLEMENTATION_NOT_REQUESTED"],
        ["deliverables/task/rebuild", "IMPLEMENTATION_NOT_REQUESTED"],
        ["implementation/start", "IMPLEMENTATION_NOT_REQUESTED"]
      ]) {
        const response = await fetch(`${base}/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
        expect(response.status, path).toBe(409);
        expect(await response.json(), path).toMatchObject({ code });
      }
      expect(service.startProjectImplementation(project.id, "auto", "delivery")).toMatchObject({ code: "IMPLEMENTATION_NOT_REQUESTED" });
      expect(service.startProjectImplementation(project.id, "auto", "explore")).toMatchObject({ code: "IMPLEMENTATION_NOT_REQUESTED" });
      expect(generate).not.toHaveBeenCalled();
      expect(readiness).not.toHaveBeenCalled();
      expect(store.read()).toEqual(before);
    } finally { generate.mockRestore(); readiness.mockRestore(); }
  });

  it("runs prototype generation as a queryable background job", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-generation-job-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [eventProject(), { ...eventProject(), id: "project_other" }]; store.write(state);
    const service = new ProjectService(store);
    let resolveGeneration!: (value: Awaited<ReturnType<ProjectService["generatePrototype"]>>) => void;
    const generation = new Promise<Awaited<ReturnType<ProjectService["generatePrototype"]>>>(resolve => { resolveGeneration = resolve; });
    vi.spyOn(service, "generatePrototype").mockReturnValue(generation);
    const baseUrl = await startServer(service);
    const activeUrl = `${baseUrl}/api/projects/project_events/prototype/generate/active`;
    const empty = await fetch(activeUrl);
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ job: null });
    expect((await fetch(`${baseUrl}/api/projects/missing/prototype/generate/active`)).status).toBe(404);
    const startedAt = Date.now();
    const started = await fetch(`${baseUrl}/api/projects/project_events/prototype/generate/async`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ variantCount: 1 }) });
    expect(started.status).toBe(202);
    expect(Date.now() - startedAt).toBeLessThan(500);
    const { job } = await started.json();
    expect(job).toMatchObject({ projectId: "project_events", status: "running", phase: "prototype" });
    const beforeDiscovery = store.read();
    const discovered = await (await fetch(activeUrl)).json();
    expect(discovered).toEqual({ job });
    expect(discovered.job).not.toHaveProperty("controller");
    expect(discovered.job).not.toHaveProperty("cancelRequested");
    expect(await (await fetch(`${baseUrl}/api/projects/project_other/prototype/generate/active`)).json()).toEqual({ job: null });
    expect(store.read().deliverables).toEqual(beforeDiscovery.deliverables);
    expect(service.generatePrototype).toHaveBeenCalledTimes(1);
    const duplicate = await fetch(`${baseUrl}/api/projects/project_events/prototype/generate/async`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ variantCount: 1 }) });
    expect(duplicate.status).toBe(409);
    resolveGeneration({ project: state.projects[0], deliverables: [], generationContext: { selectedAt: new Date().toISOString(), assetPacks: [] } });
    await vi.waitFor(async () => {
      const status = await fetch(`${baseUrl}/api/projects/project_events/prototype/generate/jobs/${job.id}`);
      expect(await status.json()).toEqual(expect.objectContaining({ job: expect.objectContaining({ status: "completed", phase: "completed", result: expect.objectContaining({ deliverables: [] }) }) }));
    });
    expect(await (await fetch(activeUrl)).json()).toEqual({ job: null });
  });

  it("restores an active generation as an interrupted, retryable job after Bridge restart", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-generation-restart-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [eventProject()];
    state.prototypeGenerationJobs = {
      restart_job: {
        id: "restart_job",
        projectId: "project_events",
        status: "running",
        phase: "prototype",
        startedAt: "2026-09-02T00:00:00.000Z",
        updatedAt: "2026-09-02T00:01:00.000Z",
        workspace: "/tmp/restart-generation-workspace",
        input: { variantCount: 1, request: "保留冻结配置" }
      }
    };
    store.write(state);
    const service = new ProjectService(store);
    vi.spyOn(service, "generatePrototype").mockResolvedValue({ project: state.projects[0], deliverables: [], generationContext: { selectedAt: new Date().toISOString(), assetPacks: [] } });
    const baseUrl = await startServer(service);
    const interrupted = await (await fetch(`${baseUrl}/api/projects/project_events/prototype/generate/jobs/restart_job`)).json();
    expect(interrupted.job).toMatchObject({ status: "interrupted", phase: "interrupted", workspace: "/tmp/restart-generation-workspace", error: { code: "PROTOTYPE_GENERATION_INTERRUPTED" } });
    expect(await (await fetch(`${baseUrl}/api/projects/project_events/prototype/generate/active`)).json()).toEqual({ job: null });
    const retried = await fetch(`${baseUrl}/api/projects/project_events/prototype/generate/jobs/restart_job/retry`, { method: "POST" });
    expect(retried.status).toBe(202);
    const retriedBody = await retried.json() as { job: { id: string; retryOf?: string; input?: Record<string, unknown> } };
    expect(retriedBody.job).toMatchObject({ retryOf: "restart_job", input: { variantCount: 1, request: "保留冻结配置" } });
    const retryId = retriedBody.job.id;
    await vi.waitFor(async () => {
      const status = await (await fetch(`${baseUrl}/api/projects/project_events/prototype/generate/jobs/${retryId}`)).json();
      expect(status.job).toMatchObject({ status: "completed", phase: "completed" });
    });
    expect(store.read().prototypeGenerationJobs["restart_job"].status).toBe("interrupted");
    expect(store.read().prototypeGenerationJobs[retryId].status).toBe("completed");
  });

  it("cancels a running generation without a late result and retries the frozen input", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-generation-cancel-retry-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [eventProject()]; store.write(state);
    const service = new ProjectService(store);
    let attempts = 0;
    vi.spyOn(service, "generatePrototype").mockImplementation((_projectId, _input, signal) => {
      attempts += 1;
      if (attempts === 1) return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(new ProviderRuntimeError("PROTOTYPE_GENERATION_CANCELLED", "cancelled")), { once: true }));
      return Promise.resolve({ project: state.projects[0], deliverables: [], generationContext: { selectedAt: new Date().toISOString(), assetPacks: [] } });
    });
    const baseUrl = await startServer(service);
    const started = await fetch(`${baseUrl}/api/projects/project_events/prototype/generate/async`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ variantCount: 1, request: "保留当前输入" }) });
    const first = await started.json() as { job: { id: string } };
    const cancelled = await fetch(`${baseUrl}/api/projects/project_events/prototype/generate/jobs/${first.job.id}/cancel`, { method: "POST" });
    expect(cancelled.status).toBe(200);
    expect((await cancelled.json()).job).toMatchObject({ status: "cancelled", phase: "cancelled", error: { code: "PROTOTYPE_GENERATION_CANCELLED" } });
    expect(await (await fetch(`${baseUrl}/api/projects/project_events/prototype/generate/active`)).json()).toEqual({ job: null });
    const retried = await fetch(`${baseUrl}/api/projects/project_events/prototype/generate/jobs/${first.job.id}/retry`, { method: "POST" });
    expect(retried.status).toBe(202);
    const second = await retried.json() as { job: { id: string; retryOf?: string } };
    expect(second.job.retryOf).toBe(first.job.id);
    await vi.waitFor(async () => {
      const status = await (await fetch(`${baseUrl}/api/projects/project_events/prototype/generate/jobs/${second.job.id}`)).json();
      expect(status.job).toMatchObject({ status: "completed", phase: "completed" });
    });
    expect(attempts).toBe(2);
    expect(store.read().deliverables.project_events).toBeUndefined();
  });

  it("recovers a retained failed generation workspace through the job action", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-generation-recover-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [eventProject()]; store.write(state);
    const service = new ProjectService(store);
    const workspace = "/tmp/prototype-recover-workspace";
    vi.spyOn(service, "generatePrototype").mockRejectedValue(new ProviderRuntimeError("PROTOTYPE_QUALITY_FAILED", "interaction invalid", workspace));
    vi.spyOn(service, "recoverPrototypeGeneration").mockReturnValue({ id: "prototype", title: "恢复原型", lines: ["恢复成功"], version: 1, status: "review", updatedAt: new Date().toISOString() });
    const baseUrl = await startServer(service);
    const started = await fetch(`${baseUrl}/api/projects/project_events/prototype/generate/async`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ variantCount: 1 }) });
    const first = await started.json() as { job: { id: string } };
    await vi.waitFor(async () => {
      const status = await (await fetch(`${baseUrl}/api/projects/project_events/prototype/generate/jobs/${first.job.id}`)).json();
      expect(status.job).toMatchObject({ status: "failed", workspace, error: { code: "PROTOTYPE_QUALITY_FAILED" } });
    });
    const recovered = await fetch(`${baseUrl}/api/projects/project_events/prototype/generate/jobs/${first.job.id}/recover`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ workspace }) });
    expect(recovered.status).toBe(201);
    expect(await recovered.json()).toMatchObject({ id: "prototype", version: 1, status: "review" });
    expect(service.recoverPrototypeGeneration).toHaveBeenCalledWith("project_events", workspace);
  });

  it("exposes the retained workspace when prototype generation fails", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-generation-failure-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [eventProject()]; store.write(state);
    const service = new ProjectService(store);
    vi.spyOn(service, "generatePrototype").mockRejectedValue(new ProviderRuntimeError("PROTOTYPE_QUALITY_FAILED", "interaction invalid", "/tmp/prototype-failure-workspace"));
    const baseUrl = await startServer(service);
    const started = await fetch(`${baseUrl}/api/projects/project_events/prototype/generate/async`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ variantCount: 1 }) });
    const { job } = await started.json();
    await vi.waitFor(async () => {
      const status = await (await fetch(`${baseUrl}/api/projects/project_events/prototype/generate/jobs/${job.id}`)).json();
      expect(status.job).toMatchObject({ status: "failed", workspace: "/tmp/prototype-failure-workspace", error: { code: "PROTOTYPE_QUALITY_FAILED" } });
    });
  });

  it("adds the retained workspace after a timed-out generation finishes cancelling", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-generation-timeout-workspace-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [eventProject()]; store.write(state);
    const service = new ProjectService(store);
    vi.spyOn(service, "generatePrototype").mockImplementation((_projectId, _input, signal) => new Promise((_resolve, reject) => {
      signal?.addEventListener("abort", () => queueMicrotask(() => reject(new ProviderRuntimeError("PROTOTYPE_GENERATION_TIMEOUT", "cancelled", "/tmp/prototype-timeout-workspace"))), { once: true });
    }));
    const realSetTimeout = globalThis.setTimeout;
    let expire!: () => void;
    const timer = vi.spyOn(globalThis, "setTimeout").mockImplementation((callback, ms, ...args) => {
      if (ms === PROTOTYPE_GENERATION_JOB_TIMEOUT_MS) expire = () => (callback as () => void)();
      return realSetTimeout(callback, ms, ...args);
    });
    try {
      const baseUrl = await startServer(service);
      const started = await fetch(`${baseUrl}/api/projects/project_events/prototype/generate/async`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ variantCount: 1 }) });
      const { job } = await started.json();
      expire();
      await vi.waitFor(async () => {
        const status = await (await fetch(`${baseUrl}/api/projects/project_events/prototype/generate/jobs/${job.id}`)).json();
        expect(status.job).toMatchObject({ status: "failed", workspace: "/tmp/prototype-timeout-workspace", error: { code: "PROTOTYPE_GENERATION_TIMEOUT" } });
      });
    } finally { timer.mockRestore(); }
  });

  it("saves image mappings through the API and rejects invalid mapping input", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-image-api-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [eventProject()];
    state.projects[0].materials = [{ id: "photo", type: "asset", purpose: "asset", label: "photo.png", mimeType: "image/png", storageKey: "photo.png" }];
    store.write(state);
    const service = new ProjectService(store);
    const baseUrl = await startServer(service);
    const endpoint = `${baseUrl}/api/projects/project_events/materials/photo/image-mapping`;
    const mapping = { title: "作品", category: "空间", gallery: "室内", alt: "室内摄影", source: "用户上传", order: 1, kind: "photograph" };
    const response = await fetch(endpoint, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mapping }) });
    expect(response.status).toBe(200);
    expect((await response.json()).materials[0]).toMatchObject({ version: 2, imageMapping: mapping });
    const invalid = await fetch(endpoint, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mapping: { ...mapping, order: -1 } }) });
    expect(invalid.status).toBe(409);
    expect(store.read().projects[0].materials[0].imageMapping).toEqual(mapping);
  });

  it("saves only valid browser acceptance mappings and blocks stale tasks", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-browser-mapping-api-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState();
    state.projects = [eventProject()];
    state.deliverables.project_events = [{ id: "prototype", title: "原型", lines: [], version: 1, status: "approved", artifact: { kind: "html", contractVersion: 1, entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<button id='start'>开始</button>" }], interactions: [{ id: "start", label: "开始流程", description: "开始", steps: [{ action: "click", selector: "#start" }], expected: { selector: "#start" } }], generatedAt: new Date().toISOString() } }];
    state.agents.project_events = { projectId: "project_events", tasks: [{ id: "task_mapping", title: "映射任务", agent: "Codex", status: "queued", progress: 0, detail: "待执行", sourcePrototypeVersion: 1, prototypeArtifact: state.deliverables.project_events[0].artifact, acceptanceCriteria: ["用户可以开始流程"] }], timeline: [], logs: [], tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: "", checkedAt: "", canRollback: false } };
    store.write(state);
    const service = new ProjectService(store);
    const baseUrl = await startServer(service);
    const endpoint = `${baseUrl}/api/projects/project_events/agent/tasks/task_mapping/browser-mappings`;
    const response = await fetch(endpoint, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mappings: [{ interactionId: "start", acceptanceCriterionIds: ["AC-01", "AC-99", "AC-01"] }, { interactionId: "unknown", acceptanceCriterionIds: ["AC-01"] }] }) });
    expect(response.status).toBe(200);
    const result = await response.json() as { state: AgentState };
    expect(result.state.tasks[0].prototypeAcceptanceMappings).toEqual([{ interactionId: "start", acceptanceCriterionIds: ["AC-01"] }]);

    const currentState = service.agentStatus("project_events")!;
    currentState.tasks[0].stale = { staleAt: new Date().toISOString(), reason: "需求已变化", revisionId: "revision_new" };
    service.updateAgentState("project_events", currentState);
    const stale = await fetch(endpoint, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mappings: [{ interactionId: "start", acceptanceCriterionIds: ["AC-01"] }] }) });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: "AGENT_TASK_STALE" });
    currentState.tasks[0].stale = undefined;
    currentState.tasks[0].sourcePrototypeVersion = 2;
    service.updateAgentState("project_events", currentState);
    const beforeDrift = store.read();
    const drift = await fetch(endpoint, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mappings: [] }) });
    expect(drift.status).toBe(409);
    expect(await drift.json()).toMatchObject({ code: "AGENT_TASK_STALE" });
    const browserDrift = await fetch(`${baseUrl}/api/projects/project_events/agent/tasks/task_mapping/browser-check`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(browserDrift.status).toBe(409);
    expect(await browserDrift.json()).toMatchObject({ code: "AGENT_TASK_STALE" });
    expect(store.read()).toEqual(beforeDrift);
  });

  it("rejects missing and invalid task browser scopes through HTTP without mutating persisted evidence", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-browser-scope-api-")); directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const state = emptyState(); state.projects = [eventProject()];
    const artifact = { kind: "html" as const, contractVersion: 1 as const, entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<button id='start'>开始</button>" }], interactions: [{ id: "start", label: "开始", description: "开始流程", steps: [{ action: "click" as const, selector: "#start" }], expected: { selector: "#start" } }], generatedAt: new Date().toISOString() };
    state.deliverables.project_events = [{ id: "prototype", title: "原型", lines: [], version: 1, status: "approved", artifact }];
    state.agents.project_events = { projectId: "project_events", tasks: [{ id: "task_scope", title: "登录任务", agent: "Codex", status: "awaiting-review", progress: 95, detail: "待验收", sourceDeliverableId: "task", sourcePrototypeVersion: 1, prototypeArtifact: artifact, acceptanceCriteria: ["登录成功"], prototypeAcceptanceMappings: [] }], runtime: { status: "running", url: "http://127.0.0.1:1", command: "", logs: [] }, timeline: [], logs: [], tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: "", checkedAt: "", canRollback: false } };
    store.write(state);
    const service = new ProjectService(store);
    const runtimeState = service.agentStatus("project_events")!;
    runtimeState.runtime = { status: "running", url: "http://127.0.0.1:1", command: "", logs: [] };
    service.updateAgentState("project_events", runtimeState);
    const baseUrl = await startServer(service);
    const before = readFileSync(join(directory, "state.json"), "utf8");
    const beforeAgent = JSON.stringify(service.agentStatus("project_events"));
    for (const mappings of [undefined, [{ interactionId: "missing", acceptanceCriterionIds: ["AC-01"] }], [{ interactionId: "start", acceptanceCriterionIds: ["AC-99"] }]]) {
      const response = await fetch(`${baseUrl}/api/projects/project_events/agent/tasks/task_scope/browser-check`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mappings, viewports: ["desktop"] }) });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: "BROWSER_INTERACTIONS_REQUIRED" });
      expect(readFileSync(join(directory, "state.json"), "utf8")).toBe(before);
      expect(JSON.stringify(service.agentStatus("project_events"))).toBe(beforeAgent);
    }
  });

  it("serves persisted project truth for an existing project", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-http-truth-"));
    const store = new StateStore(join(directory, "state.json"));
    directories.push(directory);
    const state = store.read();
    state.projects = [eventProject()];
    state.deliverables.project_events = [{ id: "prd", title: "产品需求文档", lines: ["核心玩法"], version: 1, status: "draft" }];
    store.write(state);
    const baseUrl = await startServer(new ProjectService(store));

    const response = await fetch(`${baseUrl}/api/projects/project_events/truth`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(expect.objectContaining({ version: 1, goal: "事件测试项目", currentState: expect.objectContaining({ phase: "context-ready" }), sources: expect.arrayContaining([expect.objectContaining({ kind: "analysis" }), expect.objectContaining({ kind: "deliverable" })]) }));

    const traceabilityResponse = await fetch(`${baseUrl}/api/projects/project_events/traceability`);
    expect(traceabilityResponse.status).toBe(200);
    expect(await traceabilityResponse.json()).toEqual(expect.objectContaining({ version: 1, summary: expect.objectContaining({ requirementCount: 1, taskCount: 0, fileCount: 0, validationCount: 0 }) }));

    const evaluationResponse = await fetch(`${baseUrl}/api/projects/project_events/evaluation`);
    expect(evaluationResponse.status).toBe(200);
    expect(await evaluationResponse.json()).toEqual(expect.objectContaining({ version: 1, status: "gap", items: expect.arrayContaining([expect.objectContaining({ id: "requirement-coverage", status: "gap" }), expect.objectContaining({ id: "prototype-consistency", status: "gap" }), expect.objectContaining({ id: "page-runtime", status: "gap" })]) }));

    const impactResponse = await fetch(`${baseUrl}/api/projects/project_events/verification-impact`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ changedFiles: ["src/index.ts"] })
    });
    expect(impactResponse.status).toBe(200);
    expect(await impactResponse.json()).toEqual(expect.objectContaining({ version: 1, changedFiles: ["src/index.ts"], fullRevalidation: true }));
  });

  it("continues automatic Agent tasks until the queue is empty", async () => {
    const tasks = [
      { id: "task_1", status: "queued", reviewMode: "automatic", verificationStatus: "pending" },
      { id: "task_2", status: "queued", reviewMode: "automatic", verificationStatus: "pending", dependsOnTaskIds: ["task_1"] }
    ];
    const service = { agentStatus: () => ({ tasks }) } as unknown as ProjectService;
    const executed: string[] = [];

    await runProjectImplementationQueue(service, "project_queue", async () => {
      const task = tasks.find((item) => item.status === "queued" && item.dependsOnTaskIds?.every((dependencyId) => tasks.some((dependency) => dependency.id === dependencyId && dependency.status === "done")) !== false);
      if (task) {
        executed.push(task.id);
        task.status = "done";
        task.verificationStatus = "passed";
      }
      return { tasks } as never;
    });

    expect(executed).toEqual(["task_1", "task_2"]);
  });

  it.each(["gaps", "failed", "pending", undefined])("stops automatic continuation when a finished task has %s verification", async (verificationStatus) => {
    const tasks = [
      { id: "task_1", status: "queued", reviewMode: "automatic", verificationStatus: "pending" as string | undefined },
      { id: "task_2", status: "queued", reviewMode: "automatic", verificationStatus: "pending" as string | undefined, dependsOnTaskIds: ["task_1"] },
      { id: "task_independent", status: "queued", reviewMode: "automatic", verificationStatus: "pending" as string | undefined }
    ];
    const service = { agentStatus: () => ({ tasks }) } as unknown as ProjectService;
    const executed: string[] = [];
    await runProjectImplementationQueue(service, "project_queue", async () => {
      const task = tasks.find((item) => item.status === "queued")!;
      executed.push(task.id);
      task.status = "done";
      task.verificationStatus = verificationStatus;
      return { tasks } as never;
    });
    expect(executed).toEqual(["task_1"]);
    expect(tasks[1].status).toBe("queued");
    expect(tasks[2].status).toBe("queued");
    // A subsequent run still respects the dependency, rather than using done alone.
    tasks.pop();
    await runProjectImplementationQueue(service, "project_queue", async () => { throw new Error("unverified dependency ran"); });
  });

  it("stops automatic continuation if the executor did not advance the selected task", async () => {
    const tasks = [{ id: "task_1", status: "queued", reviewMode: "automatic" }];
    const service = { agentStatus: () => ({ tasks }) } as unknown as ProjectService;
    let calls = 0;
    await runProjectImplementationQueue(service, "project_queue", async () => {
      if (++calls > 1) throw new Error("queue repeated an unchanged task");
      return { tasks } as never;
    });
    expect(calls).toBe(1);
  });

  it.each(["gaps", "failed", "pending", undefined])("reports %s dependency evidence to the run API instead of accepting a silent no-op", async (verificationStatus) => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-dependency-api-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const persisted = emptyState();
    persisted.projects = [eventProject()];
    store.write(persisted);
    const service = new ProjectService(store);
    const first = service.startAgentTask("project_events", "工程基线")!.tasks[0];
    const second = service.startAgentTask("project_events", "业务实现")!.tasks[0];
    const state = service.agentStatus("project_events")!;
    Object.assign(state.tasks.find((task) => task.id === first.id)!, { status: "done", verificationStatus });
    state.tasks.find((task) => task.id === second.id)!.dependsOnTaskIds = [first.id];
    service.updateAgentState("project_events", state);
    const baseUrl = await startServer(service);
    const before = readFileSync(join(directory, "state.json"), "utf8");
    const response = await fetch(`${baseUrl}/api/projects/project_events/agent/run`, { method: "POST" });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "AGENT_QUEUE_NOT_READY", message: expect.stringContaining("补齐证据") });
    expect(readFileSync(join(directory, "state.json"), "utf8")).toBe(before);
    expect(service.agentStatus("project_events")!.tasks.find((task) => task.id === second.id)?.status).toBe("queued");
  });

  async function retryFixture() {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-targeted-retry-"));
    directories.push(directory);
    vi.stubEnv("SPECPILOT_CHECKPOINT_DIR", join(directory, "checkpoints"));
    const store = new StateStore(join(directory, "state.json"));
    const persisted = emptyState();
    const workspace = join(directory, "workspace");
    mkdirSync(workspace);
    const project = eventProject();
    project.runtimeConfig!.workspacePath = workspace;
    project.runtimeConfig!.testCommand = 'node -e "setTimeout(() => {}, 120)"';
    persisted.projects = [project];
    store.write(persisted);
    const service = new ProjectService(store);
    const state = service.agentStatus(project.id)!;
    const task = (id: string, fields: Partial<AgentTask>): AgentTask => ({
      id, title: id, agent: "local", status: "queued", progress: 0, detail: "", ...fields
    });
    state.tasks = [task("B", {}), task("A", { status: "failed", reviewMode: "automatic", resumeFrom: "test",
      workspacePath: workspace, checkpointId: createWorkspaceCheckpoint(project.id, workspace).id, detail: "上次测试失败", progress: 75,
      failure: { code: "AGENT_EXECUTION_FAILED", stage: "test", message: "上次测试失败", occurredAt: "2026-01-01T00:00:00Z" } })];
    service.updateAgentState(project.id, state);
    const base = await startServer(service);
    const readiness = { status: "ready" as const, providers: [],
      workspace: { status: "empty" as const, path: workspace, fileCount: 0, message: "可用" } };
    const readinessCheck = vi.spyOn(service, "projectReadiness").mockResolvedValue(readiness);
    const retry = (id = "A", run = false) => fetch(
      `${base}/api/projects/${project.id}/agent/tasks/${id}/${run ? "retry-and-run" : "retry"}`, { method: "POST" }
    );
    return { service, state: service.agentStatus(project.id)!, base, readinessCheck, retry, readiness, workspace };
  }

  it("retries only the chosen task and preserves the rest of the queue after automatic validation", async () => {
    const { state, retry } = await retryFixture();
    const [other, target] = state.tasks;
    const result = await retry("A", true);
    expect(result.status).toBe(202);
    expect((await result.json()).tasks).toContainEqual(expect.objectContaining({ id: "A", status: "running" }));
    expect((await retry("A", true)).status).toBe(409);
    await vi.waitFor(() => expect(target.status).toBe("done"));
    expect(other.status).toBe("queued");
    expect(target.verificationStatus).toBe("passed");
    expect(target.validations?.find(validation => validation.kind === "test")?.status).toBe("passed");
  });

  it("preserves both workspaces when a selected implementation retry would restore a checkpoint in another directory", async () => {
    const { state, retry, workspace } = await retryFixture();
    const target = state.tasks[1];
    const oldWorkspace = workspace + "-old";
    mkdirSync(oldWorkspace);
    writeFileSync(join(oldWorkspace, "marker"), "original");
    writeFileSync(join(workspace, "marker"), "current");
    Object.assign(target, { workspacePath: oldWorkspace, checkpointId: createWorkspaceCheckpoint(state.projectId, oldWorkspace).id, resumeFrom: "implementation" });
    const before = structuredClone(state.tasks);
    const blocked = await retry("A", true);
    expect(blocked.status).toBe(409);
    expect((await blocked.json()).code).toBe("AGENT_CHECKPOINT_WORKSPACE_CHANGED");
    expect(state.tasks).toEqual(before);
    expect(readFileSync(join(oldWorkspace, "marker"), "utf8")).toBe("original");
    expect(readFileSync(join(workspace, "marker"), "utf8")).toBe("current");
    // Validation-only continuation remains pinned to the captured workspace.
    target.resumeFrom = "test";
    expect((await retry("A", true)).status).toBe(202);
    await vi.waitFor(() => expect(target.status).toBe("done"));
    expect(state.tasks[0].status).toBe("queued");
  });

  it("recognizes an ancestor directory alias as the same workspace at exact retry preflight", async () => {
    const { service, state, retry, workspace } = await retryFixture();
    const oldParent = join(workspace, "..");
    const alias = join(oldParent, "parent-alias");
    symlinkSync(oldParent, alias, "dir");
    Object.assign(state.tasks[1], { workspacePath: join(alias, "workspace"), resumeFrom: "implementation" });
    // Stop at the dispatch boundary so the alias check does not launch an implementation.
    const accepted = vi.spyOn(service, "retryAgentTask").mockImplementationOnce(() => { throw new Error("dispatch boundary reached"); });
    const result = await retry("A", true);
    expect((await result.json()).message).toBe("dispatch boundary reached");
    expect(accepted).toHaveBeenCalledWith("project_events", "A");
  });

  it("keeps a blocked targeted retry intact and preserves requeue-only API behavior", async () => {
    const { state, readinessCheck, retry } = await retryFixture();
    const [other, target] = state.tasks;
    other.status = "awaiting-review";
    const snapshot = structuredClone(target);
    const review = await retry("A", true);
    expect(review.status).toBe(409);
    expect((await review.json()).message).toContain("先审阅");
    expect(target).toEqual(snapshot);
    other.status = "queued";
    target.dependsOnTaskIds = ["B"];
    const dependency = await retry("A", true);
    expect(dependency.status).toBe(409);
    expect((await dependency.json()).message).toContain("前置任务「B」");
    expect(target).toEqual({ ...snapshot, dependsOnTaskIds: ["B"] });
    expect((await retry("nonexistent", true)).status).toBe(404);
    expect(readinessCheck).not.toHaveBeenCalled();
    expect((await retry()).status).toBe(200);
    expect(target.status).toBe("queued");
    expect(other.status).toBe("queued");
  });

  it.each(["workspace", "provider", "command"] as const)("blocks dispatch when another request changes the %s during readiness", async (changed) => {
    const { state, base, readinessCheck, retry, readiness, workspace } = await retryFixture();
    state.tasks[1].resumeFrom = "implementation";
    const before = structuredClone(state.tasks);
    const runtimeUrl = base + "/api/projects/project_events/runtime";
    const config = await (await fetch(runtimeUrl)).json();
    const changes = changed === "workspace" ? { workspacePath: join(workspace, "missing") }
      : changed === "provider" ? { providerId: "codex" } : { testCommand: "node --version" };
    let releaseProbe!: () => void;
    const release = new Promise<void>(resolve => { releaseProbe = resolve; });
    readinessCheck.mockImplementationOnce(async () => { await release; return readiness; });
    const response = retry("A", true);
    try {
      await vi.waitFor(() => expect(readinessCheck).toHaveBeenCalled());
      const updated = await fetch(runtimeUrl, { method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...config, ...changes }) });
      expect(updated.status).toBe(200);
    } finally { releaseProbe(); }
    const result = await response;
    expect(result.status).toBe(409);
    expect((await result.json()).code).toBe("PROJECT_RUNTIME_CHANGED");
    expect(state.tasks).toEqual(before);
  });

  it("rechecks the review gate after provider readiness and keeps a failed task intact for missing workspaces", async () => {
    const { state, readinessCheck, retry, readiness, workspace } = await retryFixture();
    const [other, target] = state.tasks;
    readinessCheck.mockImplementationOnce(async () => {
      other.status = "awaiting-review";
      return readiness;
    });
    const snapshot = structuredClone(target);
    const changedDuringProbe = await retry("A", true);
    expect(changedDuringProbe.status).toBe(409);
    expect((await changedDuringProbe.json()).message).toContain("先审阅");
    expect(target).toEqual(snapshot);
    other.status = "queued";
    readinessCheck.mockResolvedValueOnce({ ...readiness, workspace: { ...readiness.workspace, status: "missing" } });
    const unavailable = await retry("A", true);
    expect(unavailable.status).toBe(409);
    expect((await unavailable.json()).code).toBe("WORKSPACE_UNAVAILABLE");
    expect(target).toEqual(snapshot);
    target.workspacePath = join(workspace, "missing");
    const missing = await retry("A", true);
    expect(missing.status).toBe(409);
    expect((await missing.json()).code).toBe("WORKSPACE_UNAVAILABLE");
    expect(target).toEqual({ ...snapshot, workspacePath: target.workspacePath });
  });

  it("executes one manual maintenance task from the same queue entry point", async () => {
    const tasks = [{ id: "maintenance_1", status: "queued", reviewMode: "manual" }];
    const service = { agentStatus: () => ({ tasks }) } as unknown as ProjectService;
    const executed: string[] = [];

    await runProjectImplementationQueue(service, "project_queue", async () => {
      const task = tasks.find((item) => item.status === "queued");
      if (task) {
        executed.push(task.id);
        task.status = "done";
      }
      return { tasks } as never;
    });

    expect(executed).toEqual(["maintenance_1"]);
  });

  it("blocks analysis when no Agent or model is configured", async () => {
    const baseUrl = await startServer();
    const response = await fetch(`${baseUrl}/api/projects/analyze`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idea: "做一个益智小游戏", projectType: "auto", materials: [] }) });
    expect(response.status).toBe(428);
    expect((await response.json()).code).toBe("AGENT_REQUIRED");
  });

  it("searches retained Agent logs with absolute positions and validates the result limit", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-agent-log-search-api-"));
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState();
      state.projects = [eventProject()];
      state.agents.project_events = { projectId: "project_events", tasks: [], timeline: [], logs: ["[12:00:00] INFO 开始读取项目", "[12:00:01] WARN 项目读取失败", "[12:00:02] INFO 重试读取项目"], logOffset: 40, tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: "—", checkedAt: "—", canRollback: false } };
      store.write(state);
      const baseUrl = await startServer(new ProjectService(store));
      const response = await fetch(`${baseUrl}/api/projects/project_events/agent/logs/search?q=读取&limit=10`);
      const result = await response.json() as { query: string; total: number; retainedFrom: number; results: Array<{ position: number; log: string }> };
      expect(response.status).toBe(200);
      expect(result).toEqual({ query: "读取", total: 43, retainedFrom: 40, results: [{ position: 40, log: "[12:00:00] INFO 开始读取项目" }, { position: 41, log: "[12:00:01] WARN 项目读取失败" }, { position: 42, log: "[12:00:02] INFO 重试读取项目" }] });
      expect((await fetch(`${baseUrl}/api/projects/project_events/agent/logs/search?q=读取&limit=101`)).status).toBe(400);
      expect(await (await fetch(`${baseUrl}/api/projects/project_events/agent/logs/search?q=`)).json()).toEqual(expect.objectContaining({ results: [] }));
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it("renames an existing project through the project API", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-project-rename-api-"));
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState(); state.projects = [eventProject()]; store.write(state);
      const baseUrl = await startServer(new ProjectService(store));
      const response = await fetch(`${baseUrl}/api/projects/project_events`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "益智谜题控制台" }) });
      expect(response.status).toBe(200);
      expect((await response.json() as Project).name).toBe("益智谜题控制台");
      expect((await (await fetch(`${baseUrl}/api/projects/project_events`)).json() as Project).name).toBe("益智谜题控制台");
      expect((await fetch(`${baseUrl}/api/projects/project_events`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "" }) })).status).toBe(400);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it("reports atomic state storage and backup health", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-storage-health-api-"));
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState(); state.projects = [eventProject()]; store.write(state);
      const baseUrl = await startServer(new ProjectService(store));

      const response = await fetch(`${baseUrl}/api/storage/health`);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ status: "ok", backupAvailable: true, schemaVersion: CURRENT_STATE_SCHEMA_VERSION });
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it("exports and imports a self-contained workspace resource bundle", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-workspace-resource-api-"));
    const previousMaterialDir = process.env.SPECPILOT_MATERIAL_DIR;
    process.env.SPECPILOT_MATERIAL_DIR = join(directory, "materials");
    try {
      const service = new ProjectService(new StateStore(join(directory, "state.json")));
      service.addWorkspaceMaterial({ type: "document", purpose: "reference", sourceKind: "document", label: "shared.txt", name: "shared.txt", mimeType: "text/plain", content: "workspace resource", contentBase64: Buffer.from("workspace resource").toString("base64") });
      const baseUrl = await startServer(service);
      const backupResponse = await fetch(`${baseUrl}/api/workspace/backup`);
      expect(backupResponse.status).toBe(200);
      expect(backupResponse.headers.get("content-disposition")).toContain("specpilot-workspace-resources.specpilot-workspace.json");
      const bundle = await backupResponse.json() as Record<string, unknown>;
      expect(bundle).toEqual(expect.objectContaining({ format: "specpilot-workspace-resources", version: 1 }));
      const form = new FormData(); form.append("backup", new Blob([JSON.stringify(bundle)], { type: "application/json" }), "resources.specpilot-workspace.json");
      const importResponse = await fetch(`${baseUrl}/api/workspace/import`, { method: "POST", body: form });
      expect(importResponse.status).toBe(201);
      expect(await importResponse.json()).toEqual({ materials: 1, materialVersions: 0, designSystems: 0, projectTemplates: 0, companyTemplates: 0 });
      expect((await (await fetch(`${baseUrl}/api/materials`)).json() as { materials: unknown[] }).materials).toHaveLength(2);
      const invalidForm = new FormData(); invalidForm.append("backup", new Blob(["{}"], { type: "application/json" }), "invalid.json");
      expect((await fetch(`${baseUrl}/api/workspace/import`, { method: "POST", body: invalidForm })).status).toBe(400);
    } finally {
      if (previousMaterialDir === undefined) delete process.env.SPECPILOT_MATERIAL_DIR;
      else process.env.SPECPILOT_MATERIAL_DIR = previousMaterialDir;
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("deletes an existing project through the project API", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-project-delete-api-"));
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState(); state.projects = [eventProject()]; state.deliverables.project_events = [{ id: "prd", title: "项目交付物", lines: ["内容"] }]; store.write(state);
      const baseUrl = await startServer(new ProjectService(store));
      const response = await fetch(`${baseUrl}/api/projects/project_events`, { method: "DELETE" });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ projectId: "project_events" });
      expect((await fetch(`${baseUrl}/api/projects/project_events`)).status).toBe(404);
      expect((await fetch(`${baseUrl}/api/projects/project_events`, { method: "DELETE" })).status).toBe(404);
      expect(store.read().deliverables).not.toHaveProperty("project_events");
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it("uses the configured model to analyze a game and persists its source", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-analysis-material-"));
    const previousMaterialDir = process.env.SPECPILOT_MATERIAL_DIR;
    const previousWorkspaceDir = process.env.SPECPILOT_PROJECT_WORKSPACE_DIR;
    process.env.SPECPILOT_MATERIAL_DIR = join(directory, "materials");
    process.env.SPECPILOT_PROJECT_WORKSPACE_DIR = join(directory, "workspaces");
    try {
      const baseUrl = await startServer(new ProjectService(new StateStore(join(directory, "state.json"))));
      const endpoint = await startModelServer();
      await fetch(`${baseUrl}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modelEndpoint: endpoint, modelName: "test-model", agentProfiles: [{ id: "embedded", name: "SpecPilot 内置 Agent", kind: "model", enabled: true, capabilities: ["analysis", "planning", "implementation", "testing"] }] }) });
      const fileContent = "# 需求\n实现三关益智谜题";
      const projectResponse = await fetch(`${baseUrl}/api/projects/analyze`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idea: "做一个益智小游戏", projectType: "auto", materials: [{ type: "document", purpose: "constraint", sourceKind: "document", label: "requirements.md", name: "requirements.md", mimeType: "text/markdown", size: Buffer.byteLength(fileContent), content: fileContent, contentBase64: Buffer.from(fileContent).toString("base64") }] }) });
      const project = await projectResponse.json() as { id: string; name: string; type: string; workspacePath: string; runtimeConfig: { workspacePath: string }; materials: Array<{ id?: string; name?: string; storageKey?: string; contentBase64?: string }>; analysis: { projectKind: string; source: { providerId: string } } };
      expect(projectResponse.status).toBe(201);
      expect(project.type).toBe("益智小游戏");
      expect(project.name).toBe("三关益智谜题");
      expect(project.analysis.projectKind).toBe("game");
      expect(project.analysis.source.providerId).toBe("embedded");
      expect(project.workspacePath).toBe(join(directory, "workspaces", project.id));
      expect(project.runtimeConfig.workspacePath).toBe(project.workspacePath);
      expect(existsSync(project.workspacePath)).toBe(true);
      expect(project.materials).toHaveLength(1);
      expect(project.materials[0]).toEqual(expect.objectContaining({ id: expect.any(String), name: "requirements.md", storageKey: expect.any(String) }));
      expect(project.materials[0]).not.toHaveProperty("contentBase64");
      const materialDownload = await fetch(`${baseUrl}/api/projects/${project.id}/materials/${project.materials[0].id}/download`);
      expect(materialDownload.status).toBe(200);
      expect(await materialDownload.text()).toBe(fileContent);
      const runtimeResponse = await fetch(`${baseUrl}/api/projects/${project.id}/runtime`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ providerId: "embedded", workspacePath: "/tmp/project-runtime", testCommand: "node --test", lintCommand: "eslint .", typecheckCommand: "tsc --noEmit", buildCommand: "node --check index.js" }) });
      expect(runtimeResponse.status).toBe(200);
      expect(await runtimeResponse.json()).toEqual({ providerId: "embedded", workspacePath: "/tmp/project-runtime", startCommand: "", pageCheckPath: "/", apiHealthCheckPath: "", databaseCheckCommand: "", testCommand: "node --test", lintCommand: "eslint .", typecheckCommand: "tsc --noEmit", buildCommand: "node --check index.js" });
    } finally {
      if (previousMaterialDir === undefined) delete process.env.SPECPILOT_MATERIAL_DIR;
      else process.env.SPECPILOT_MATERIAL_DIR = previousMaterialDir;
      if (previousWorkspaceDir === undefined) delete process.env.SPECPILOT_PROJECT_WORKSPACE_DIR;
      else process.env.SPECPILOT_PROJECT_WORKSPACE_DIR = previousWorkspaceDir;
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rejects project analysis materials that only contain a binary placeholder", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-analysis-binary-placeholder-"));
    try {
      const baseUrl = await startServer(new ProjectService(new StateStore(join(directory, "state.json"))));
      const response = await fetch(`${baseUrl}/api/projects/analyze`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idea: "根据需求文件创建项目", projectType: "auto", materials: [{ type: "document", sourceKind: "document", label: "requirements.pdf", name: "requirements.pdf", mimeType: "application/pdf", content: "[二进制文件 12KB]", contentBase64: Buffer.from("pdf").toString("base64") }] }) });
      const body = await response.json() as { code: string; details?: { fieldErrors?: Record<string, string[]> } };
      expect(response.status).toBe(400);
      expect(body.code).toBe("INVALID_PROJECT_INPUT");
      expect(JSON.stringify(body.details)).toContain("项目分析材料必须包含 Agent 可读取的文本内容");
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it("sends a validated image prototype as actual model visual input and stores its original bytes", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-analysis-image-")); directories.push(directory);
    const previousMaterialDir = process.env.SPECPILOT_MATERIAL_DIR;
    const previousWorkspaceDir = process.env.SPECPILOT_PROJECT_WORKSPACE_DIR;
    process.env.SPECPILOT_MATERIAL_DIR = join(directory, "materials");
    process.env.SPECPILOT_PROJECT_WORKSPACE_DIR = join(directory, "workspaces");
    try {
      const observedRequests: Array<{ messages?: Array<{ role?: string; content?: unknown }> }> = [];
      const baseUrl = await startServer(new ProjectService(new StateStore(join(directory, "state.json"))));
      const endpoint = await startModelServer(undefined, observedRequests);
      await fetch(`${baseUrl}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modelEndpoint: endpoint, modelName: "test-model", agentProfiles: [{ id: "embedded", name: "SpecPilot 内置 Agent", kind: "model", enabled: true, capabilities: ["analysis", "planning", "implementation", "testing"] }] }) });
      const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WlUMvYAAAAASUVORK5CYII=", "base64");
      const input = { idea: "根据图片设计项目", projectType: "auto", materials: [{ type: "prototype", purpose: "reference", sourceKind: "prototype", label: "screen.png", name: "screen.png", mimeType: "image/png", size: bytes.length, contentBase64: bytes.toString("base64") }] };
      const response = await fetch(`${baseUrl}/api/projects/analyze`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
      expect(response.status).toBe(201);
      const project = await response.json() as { id: string; materials: Array<{ id: string; storageKey: string }> };
      expect(project.materials).toHaveLength(1);
      const content = observedRequests[0]?.messages?.find((message) => message.role === "user")?.content;
      expect(content).toEqual(expect.arrayContaining([expect.objectContaining({ type: "image_url", image_url: { url: `data:image/png;base64,${bytes.toString("base64")}` } })]));
      const download = await fetch(`${baseUrl}/api/projects/${project.id}/materials/${project.materials[0].id}/download`);
      expect(Buffer.from(await download.arrayBuffer())).toEqual(bytes);
      const invalid = await fetch(`${baseUrl}/api/projects/analyze`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...input, materials: [{ ...input.materials[0], contentBase64: Buffer.from("not-an-image").toString("base64"), size: 12 }] }) });
      expect(invalid.status).toBe(400);
      expect(observedRequests).toHaveLength(1);
    } finally {
      if (previousMaterialDir === undefined) delete process.env.SPECPILOT_MATERIAL_DIR;
      else process.env.SPECPILOT_MATERIAL_DIR = previousMaterialDir;
      if (previousWorkspaceDir === undefined) delete process.env.SPECPILOT_PROJECT_WORKSPACE_DIR;
      else process.env.SPECPILOT_PROJECT_WORKSPACE_DIR = previousWorkspaceDir;
    }
  });

  it("generates and serves a runnable prototype artifact with the deliverables", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-prototype-artifact-api-"));
    try {
      const materialRoot = join(directory, "materials");
      mkdirSync(join(materialRoot, "project_events"), { recursive: true });
      vi.stubEnv("SPECPILOT_MATERIAL_DIR", materialRoot);
      const visualBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WlUMvYAAAAASUVORK5CYII=", "base64");
      writeFileSync(join(materialRoot, "project_events", "screen.png"), visualBytes);
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState(); state.projects = [{ ...eventProject(), materials: [{ id: "screen", type: "prototype", sourceKind: "prototype", purpose: "reference", label: "screen.png", name: "screen.png", mimeType: "image/png", storageKey: "project_events/screen.png" }] }]; store.write(state);
      const prototypeContent = `<!doctype html><html lang='zh-CN'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width'><link rel='stylesheet' href='styles.css'></head><body><main><h1>数字轨道原型</h1><p id='status'>等待开始</p><button id='start' onclick="document.querySelector('#status').textContent='挑战进行中'">开始挑战</button>${"<section><h2>关卡路径</h2><p>观察数字顺序，完成当前挑战并获得清晰反馈。</p></section>".repeat(40)}</main></body></html>`;
      const prototypeStyles = ":root{--bg:#fffaf5;--fg:#33251f;--accent:#c96442}body{color:var(--fg);background:var(--bg)}button{background:var(--accent)}@media(max-width:720px){main{padding:16px}}";
      const interactions = [{ id: "start-challenge", label: "开始挑战", description: "点击开始按钮后进入挑战状态。", requirementIds: ["requirement-1"], moduleIds: ["module-primary"], fileDependencies: ["index.html", "styles.css"], steps: [{ action: "click", selector: "#start" }], expected: { selector: "#status", text: "挑战进行中" } }];
      const deliverables = qualityPlanningDeliverables("可运行原型");
      const observedRequests: Array<{ messages?: Array<{ role?: string; content?: unknown }>; tools?: unknown[] }> = [];
      const endpoint = await startModelServer({ deliverables, prototypeArtifact: { contractVersion: 1, entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: prototypeContent }, { path: "styles.css", mimeType: "text/css", content: prototypeStyles }], interactions } }, observedRequests);
      const baseUrl = await startServer(new ProjectService(store));
      await fetch(`${baseUrl}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modelEndpoint: endpoint, modelName: "test-model", defaultProviderId: "embedded", agentProfiles: [{ id: "embedded", name: "SpecPilot 内置 Agent", kind: "model", enabled: true, capabilities: ["analysis", "planning", "implementation", "testing"] }] }) });

      const response = await fetch(`${baseUrl}/api/projects/project_events/deliverables`, { method: "POST" });
      const result = await response.json() as { deliverables: Array<{ id: string; artifact?: { contractVersion: number; entryPath: string; files: Array<{ path: string }>; interactions: Array<{ id: string }> } }> };
      expect(response.status).toBe(200);
      const visualUrl = `data:image/png;base64,${visualBytes.toString("base64")}`;
      const planningRequest = observedRequests.find((request) => !request.tools?.length && Array.isArray(request.messages?.find((message) => message.role === "user")?.content));
      expect(planningRequest?.messages?.find((message) => message.role === "user")?.content).toEqual(expect.arrayContaining([expect.objectContaining({ type: "image_url", image_url: { url: visualUrl } })]));
      const editingRequest = observedRequests.find((request) => request.tools?.length && Array.isArray(request.messages?.find((message) => message.role === "user")?.content));
      expect(editingRequest?.messages?.find((message) => message.role === "user")?.content).toEqual(expect.arrayContaining([expect.objectContaining({ type: "image_url", image_url: { url: visualUrl } })]));
      expect(result.deliverables.find((item) => item.id === "prototype")?.artifact).toEqual(expect.objectContaining({ contractVersion: 1, entryPath: "index.html", files: expect.arrayContaining([expect.objectContaining({ path: "index.html" }), expect.objectContaining({ path: "styles.css" })]), interactions: [expect.objectContaining({ id: "start-challenge" })] }));
      const invalidStepViewport = await fetch(`${baseUrl}/api/projects/project_events/deliverables/prototype/interactions`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version: 1, interactions: [{ ...interactions[0], viewports: ["desktop", "mobile"], steps: [{ action: "click", selector: "#start", viewports: ["mobile"] }] }] }) });
      expect(invalidStepViewport.status).toBe(400);
      expect(await invalidStepViewport.json()).toMatchObject({ code: "INVALID_PROTOTYPE_CONTRACT" });
      const quality = await (await fetch(`${baseUrl}/api/projects/project_events/deliverables/prototype/quality`)).json() as { version: number; passed: boolean; issues: string[] };
      expect(quality).toEqual(expect.objectContaining({ version: 1, passed: true, issues: [] }));

      const preview = await fetch(`${baseUrl}/api/projects/project_events/deliverables/prototype/artifact/files/index.html?runtime=1`);
      expect(preview.status).toBe(200);
      expect(preview.headers.get("content-type")).toContain("text/html");
      expect(preview.headers.get("content-disposition")).toContain("inline");
      const runtimeHtml = await preview.text();
      expect(runtimeHtml).toContain("<h1>数字轨道原型</h1>");
      expect(runtimeHtml).toContain("data-specpilot-runtime");
      expect(runtimeHtml).toContain("run-suite");
      const stylesheet = await fetch(`${baseUrl}/api/projects/project_events/deliverables/prototype/artifact/files/styles.css`);
      expect(stylesheet.headers.get("content-disposition")).toContain("inline");
      expect(await stylesheet.text()).toBe(prototypeStyles);
      expect(await (await fetch(`${baseUrl}/api/projects/project_events/deliverables/prototype/artifact/files/index.html?download=1`)).text()).toBe(prototypeContent);
      expect((await fetch(`${baseUrl}/api/projects/project_events/deliverables/prototype/approve`, { method: "POST" })).status).toBe(409);
      const skipped = { interactionId: "start-challenge", status: "skipped", message: "当前视口不适用", viewport: "desktop", phase: "applicability", resetState: "not-run" };
      const skippedResponse = await fetch(`${baseUrl}/api/projects/project_events/deliverables/prototype/validate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version: 1, results: [skipped] }) });
      expect(skippedResponse.status).toBe(200);
      expect(await skippedResponse.json()).toMatchObject({ prototypeValidation: { passed: false, results: [skipped] } });
      const viewportChecks = { viewports: [{ viewport: "desktop", width: 1440, height: 900, overflow: false, brokenImages: 0 }, { viewport: "mobile", width: 390, height: 844, overflow: false, brokenImages: 0 }] };
      const evidence = viewportChecks.viewports.map(({ viewport }) => ({ interactionId: "start-challenge", status: "passed", message: "交互和结果断言通过", viewport }));
      const validation = await fetch(`${baseUrl}/api/projects/project_events/deliverables/prototype/validate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version: 1, results: [{ interactionId: "start-challenge", status: "passed", message: "交互和结果断言通过" }], evidence, checks: viewportChecks }) });
      expect(validation.status).toBe(200);
      expect(await validation.json()).toEqual(expect.objectContaining({ prototypeValidation: expect.objectContaining({ version: 1, passed: true }) }));
      const staleApproval = await fetch(`${baseUrl}/api/projects/project_events/deliverables/prototype/approve`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version: 2 }) });
      expect(staleApproval.status).toBe(409);
      expect(await staleApproval.json()).toMatchObject({ code: "DELIVERABLE_VERSION_CHANGED" });
      const badApproval = await fetch(`${baseUrl}/api/projects/project_events/deliverables/prototype/approve`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version: 0 }) });
      expect(badApproval.status).toBe(400);
      expect((await fetch(`${baseUrl}/api/projects/project_events/deliverables/prototype/approve`, { method: "POST" })).status).toBe(200);
      expect((await fetch(`${baseUrl}/api/projects/project_events/deliverables/prototype/artifact/files/missing.html`)).status).toBe(404);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }, 30_000);

  it("retries shallow project documents once and leaves project state untouched when quality stays incomplete", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-document-quality-api-"));
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState(); state.projects = [eventProject()]; store.write(state);
      const shallow = (["prd", "prototype", "technical", "plan", "task"] as const).map((id) => ({ id, title: id, lines: id === "task" ? qualityPlanningDeliverables().find(item => item.id === "task")!.lines : [`${id} 概述一`, `${id} 概述二`, `${id} 概述三`, `${id} 概述四`] }));
      const observed: Array<{ messages?: Array<{ role?: string; content?: unknown }> }> = [];
      const endpoint = await startModelServer({ deliverables: shallow, prototypeArtifact: { contractVersion: 1, entryPath: "index.html", files: [], interactions: [] } }, observed);
      const baseUrl = await startServer(new ProjectService(store));
      await fetch(`${baseUrl}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modelEndpoint: endpoint, modelName: "test-model", defaultProviderId: "embedded", agentProfiles: [{ id: "embedded", name: "SpecPilot 内置 Agent", kind: "model", enabled: true, capabilities: ["analysis", "planning", "implementation", "testing"] }] }) });
      const response = await fetch(`${baseUrl}/api/projects/project_events/deliverables`, { method: "POST" });
      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({ code: "DOCUMENT_QUALITY_INCOMPLETE" });
      expect(observed).toHaveLength(2);
      expect((await (await fetch(`${baseUrl}/api/projects/project_events/deliverables`)).json() as { deliverables: unknown[] }).deliverables).toEqual([]);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it.each([
    { shape: "array", coreLoop: ["填写名称", "保存记录", "查询结果"], legacyBrief: false },
    { shape: "scalar arrow chain", coreLoop: ["填写名称 → 保存记录 → 查询结果"], legacyBrief: false },
    { shape: "missing-route correction", coreLoop: ["填写名称", "保存记录", "查询结果"], legacyBrief: true }
  ])("freezes contextual skills and validates a full multi-step journey through model replay and Chromium ($shape)", async ({ coreLoop, legacyBrief }) => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-contextual-journey-api-"));
    directories.push(directory);
    const store = new StateStore(join(directory, "state.json"));
    const project = eventProject();
    project.analysis.projectKind = "other";
    project.analysis.coreLoop = coreLoop;
    project.analysis.deliveryProfile = { capabilities: ["ui"], outOfScope: [] };
    project.scope = ["创建与查找记录"];
    const state = emptyState(); state.projects = [project]; store.write(state);
    const flowRequirements = coreLoop.flatMap(item => item.split(/→|->|=>|⇒/).map(step => step.trim()).filter(Boolean));
    const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="styles.css"></head><body><main><h1>记录工具</h1><label>名称<input id="name"></label><button id="save">创建</button><label>搜索<input id="search"></label><ul id="records"></ul>${"<section><h2>使用说明</h2><p>创建记录后可按名称查找当前结果。</p></section>".repeat(60)}</main><script>const rows=[];const input=document.querySelector('#name'),search=document.querySelector('#search'),list=document.querySelector('#records');function render(){list.replaceChildren(...rows.filter(row=>row.includes(search.value)).map(row=>{const li=document.createElement('li');li.textContent=row;return li}))}document.querySelector('#save').onclick=()=>{if(input.value.trim()){rows.push(input.value);render()}};search.oninput=render;</script></body></html>`;
    const observed: Array<{ messages?: Array<{ role?: string; content?: unknown }> }> = [];
    const endpoint = await startModelServer({
      deliverables: qualityPlanningDeliverables(),
      prototypeBrief: { version: 1, productType: "tool", audience: ["使用者"], goal: "创建并查找", pageMap: [{ id: "main", title: "记录工具", purpose: "创建并查找", route: "index.html" }], states: [{ id: "initial", label: "初始", description: "待输入", required: false }], visualDirection: { principles: ["主任务优先"], palette: ["中性"], typography: ["可读"], layout: ["单工作面"], components: ["输入与结果"] }, acceptanceCriteria: ["可以创建并查找记录"] },
      prototypeArtifact: { contractVersion: 1, entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: html }, { path: "styles.css", mimeType: "text/css", content: ":root{--bg:#fff;--fg:#111}body{background:var(--bg);color:var(--fg)}input{max-width:90%}@media(max-width:600px){main{padding:12px}}" }], interactions: [{ id: "create-find", label: "创建并查找", description: "创建后检索实际记录", journey: { goal: "创建", outcome: "可以查找", checkpoints: flowRequirements.map((_, index) => ({ requirementId: `requirement-${index + 1}`, step: index + 1 })) }, requirementIds: flowRequirements.map((_, index) => `requirement-${index + 1}`), moduleIds: ["module-main"], fileDependencies: ["index.html", "styles.css"], steps: [{ action: "input", selector: "#name", value: "Example", expected: { selector: "#name", value: "Example" } }, { action: "click", selector: "#save", expected: { selector: "#records", text: "Example" } }, { action: "input", selector: "#search", value: "Example" }], expected: { selector: "#records", text: "Example" } }] }
    }, observed, legacyBrief ? [{ pageMap: [{ page: "记录工具", entry: "单页创建并查找", actions: ["创建记录"] }], states: ["初始：待输入"], visualDirection: "单工作面的留白布局" }] : undefined);
    const service = new ProjectService(store);
    const baseUrl = await startServer(service);
    await fetch(`${baseUrl}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modelEndpoint: endpoint, modelName: "test-model", defaultProviderId: "embedded", agentProfiles: [{ id: "embedded", name: "Replay", kind: "model", enabled: true, capabilities: ["analysis", "planning", "implementation", "testing"] }] }) });
    const response = await fetch(`${baseUrl}/api/projects/project_events/deliverables`, { method: "POST" });
    const result = await response.json() as { deliverables: import("../domain/project/types").Deliverable[] };
    expect(response.status, JSON.stringify(result)).toBe(200);
    const prototype = result.deliverables.find((item) => item.id === "prototype")!;
    expect(prototype.artifact?.brief).toMatchObject({ journeyCoverage: "required" });
    expect(prototype.artifact?.brief?.pageMap).toEqual([{ id: "main", title: "记录工具", purpose: "创建并查找", route: "index.html" }]);
    expect(prototype.artifact?.interactions?.[0].steps[1].expected).toEqual({ selector: "#records", text: "Example" });
    expect(prototype.source?.workflow?.selectedSkills?.map((skill) => skill.id)).toEqual(["design-brief", "frontend-design"]);
    const prompts = observed.flatMap(({ messages }) => messages?.flatMap(({ content }) => typeof content === "string" ? [content] :
      Array.isArray(content) ? content.flatMap(part => part.type === "text" && typeof part.text === "string" ? [part.text] : []) : []) ?? []);
    expect(prompts.some(prompt => prompt.includes(".specpilot/skills/interactive-prototype/specialists.md"))).toBe(true);
    expect(prompts.some(prompt => prompt.includes(".specpilot/skills/interactive-prototype/prototype-output-contract.md"))).toBe(true);
    if (legacyBrief) {
      expect(JSON.stringify(observed)).toContain("上一版 Brief");
      expect(JSON.stringify(observed)).toContain("单页创建并查找");
      expect(JSON.stringify(observed)).toContain("prototypeBrief.pageMap.0.route");
    }
  }, 35_000);

  it("uses selected prototype resources as a persisted generation context", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-prototype-context-api-"));
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState(); state.projects = [eventProject()]; store.write(state);
      const deliverables = qualityPlanningDeliverables();
      const resourcePrototype = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="styles.css"></head><body><main><button id='start'>开始</button>${"<section><h2>挑战关卡</h2><p>完成数字推理并查看即时反馈。</p></section>".repeat(55)}<img src="backgrounds/night-orbit/background.svg" alt="关卡背景"></main></body></html>`;
      const endpoint = await startModelServer({ deliverables, prototypeArtifact: { contractVersion: 1, entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: resourcePrototype }, { path: "styles.css", mimeType: "text/css", content: ":root{--bg:#0f172a;--fg:#f8fafc;--accent:#38bdf8}body{background:var(--bg);color:var(--fg)}img{display:block;max-width:100%;height:auto}@media(max-width:720px){main{padding:16px}}" }, { path: "backgrounds/night-orbit/background.svg", mimeType: "image/svg+xml", content: "<svg xmlns='http://www.w3.org/2000/svg' width='64' height='64' viewBox='0 0 64 64'><rect width='64' height='64' fill='#0f172a'/></svg>" }], interactions: [{ id: "start", label: "开始", description: "开始挑战", requirementIds: ["requirement-1"], moduleIds: ["module-primary"], fileDependencies: ["index.html", "styles.css", "backgrounds/night-orbit/background.svg"], steps: [{ action: "click", selector: "#start" }], expected: { selector: "#start", text: "开始" } }] } });
      const baseUrl = await startServer(new ProjectService(store));
      await fetch(`${baseUrl}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modelEndpoint: endpoint, modelName: "test-model", defaultProviderId: "embedded", agentProfiles: [{ id: "embedded", name: "SpecPilot 内置 Agent", kind: "model", enabled: true, capabilities: ["analysis", "planning", "implementation", "testing"] }] }) });
      const catalog = await (await fetch(`${baseUrl}/api/prototype-resources`)).json() as { starters: Array<{ id: string }>; designSystems: unknown[]; assetPacks: Array<{ id: string }> };
      expect(catalog.starters.map((item) => item.id)).toContain("official_template_interactive");
      expect(catalog.designSystems.length).toBeGreaterThan(0);
      expect(catalog.assetPacks.map((item) => item.id)).toContain("official_asset_pack_puzzle");
      const response = await fetch(`${baseUrl}/api/projects/project_events/prototype/generate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ variantCount: 2, starterId: "official_template_interactive", designSystem: { source: "official", id: "official_design_agentic" }, assetPackIds: ["official_asset_pack_puzzle"], assetPackFilePaths: { official_asset_pack_puzzle: ["backgrounds/night-orbit/background.svg"] }, request: "保留关卡反馈和重玩流程" }) });
      const result = await response.json() as { generationContext: { variantCount?: 1 | 2; starter?: { id: string }; designSystem?: { id: string }; assetPacks: Array<{ id: string }> }; deliverables: Array<{ id: string; artifact?: { generationContext?: { variantCount?: 1 | 2; starter?: { id: string } }; variants?: Array<{ id: string; visualMode: string }> } }> };
      expect(response.status, JSON.stringify(result)).toBe(201);
      expect(result.generationContext).toEqual(expect.objectContaining({ variantCount: 2, starter: expect.objectContaining({ id: "official_template_interactive" }), designSystem: expect.objectContaining({ id: "official_design_agentic" }), assetPacks: [expect.objectContaining({ id: "official_asset_pack_puzzle", files: [expect.objectContaining({ path: "backgrounds/night-orbit/background.svg" })] })] }));
      const gameStarter = getOfficialMaterial("official_template_interactive")!;
      expect(result.generationContext.starter).toEqual(expect.objectContaining({ version: gameStarter.release, files: gameStarter.files }));
      expect(result.deliverables.find((item) => item.id === "prototype")?.artifact?.generationContext?.variantCount).toBe(2);
      expect(result.deliverables.find((item) => item.id === "prototype")?.artifact?.variants).toEqual([expect.objectContaining({ id: "variant-editorial", visualMode: "editorial" })]);
      const generatedArtifact = result.deliverables.find((item) => item.id === "prototype")?.artifact;
      expect(generatedArtifact?.generationContext?.starter?.id).toBe("official_template_interactive");
      const runtime = await checkGeneratedPrototype(generatedArtifact as Parameters<typeof checkGeneratedPrototype>[0]);
      expect(runtime.passed, runtime.issues.join("\n")).toBe(true);
      expect((await fetch(`${baseUrl}/api/projects/project_events/prototype/generate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ starterId: "unknown" }) })).status).toBe(409);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }, 30_000);

  it.each([false, true])("requires explicit dependency coverage when carrying a selected SaaS starter through generation (includesStyle=%s)", async (includesStyle) => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-saas-starter-replay-"));
    try {
      const store = new StateStore(join(directory, "state.json"));
      const baseProject = eventProject();
      const project = {
        ...baseProject,
        analysis: { ...baseProject.analysis, projectKind: "saas" as const, projectType: "企业协作平台", summary: "管理团队会话、模型和工作区配置" },
        summary: "管理团队会话、模型和工作区配置",
        scope: ["会话工作台", "团队设置", "模型配置"]
      };
      const state = emptyState(); state.projects = [project]; store.write(state);
      const deliverables = qualityPlanningDeliverables("SaaS Agent 工作台");
      const interactions = [{
        id: "new-chat",
        label: "新建会话",
        description: "从侧栏创建一个新的会话入口。",
        requirementIds: ["requirement-1"],
        moduleIds: ["module-primary"],
        fileDependencies: ["index.html", "app.js", ...(includesStyle ? ["styles.css"] : [])],
          viewports: ["desktop"],
          steps: [{ action: "click", selector: "#btnNewChat" }],
        expected: { selector: "#btnNewChat", text: "新建会话" }
      }];
      const endpoint = await startModelServer({
        deliverables,
        prototypeArtifact: {
          contractVersion: 1,
          entryPath: "index.html",
          files: [{ path: "app.js", mimeType: "application/javascript", content: "document.documentElement.dataset.generated = 'saas-starter-replay';" }],
          interactions
        }
      });
      const baseUrl = await startServer(new ProjectService(store));
      await fetch(`${baseUrl}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modelEndpoint: endpoint, modelName: "test-model", defaultProviderId: "embedded", agentProfiles: [{ id: "embedded", name: "SpecPilot 内置 Agent", kind: "model", enabled: true, capabilities: ["analysis", "planning", "implementation", "testing"] }] }) });

      const response = await fetch(`${baseUrl}/api/projects/project_events/prototype/generate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ variantCount: 1, starterId: "official_template_od_ai_chat_agent" }) });
      const result = await response.json() as { deliverables?: Array<{ id: string; artifact?: { entryPath: string; files: Array<{ path: string; content: string }>; interactions: Array<{ id: string; fileDependencies?: string[] }> } }>; generationContext?: { starter?: { id: string; version: string; files: unknown[] } } };
      if (!includesStyle) {
        expect(response.status).toBe(502);
        expect(result).toEqual(expect.objectContaining({ code: "PROTOTYPE_QUALITY_FAILED", message: expect.stringContaining("未映射到 interaction.fileDependencies：styles.css") }));
        const saved = await (await fetch(`${baseUrl}/api/projects/project_events/deliverables`)).json() as { deliverables: unknown[] };
        expect(saved.deliverables).toEqual([]);
        return;
      }
      expect(response.status, JSON.stringify(result)).toBe(201);
      const artifact = result.deliverables?.find((item) => item.id === "prototype")?.artifact;
      expect(result.generationContext?.starter?.id).toBe("official_template_od_ai_chat_agent");
      const saasStarter = getOfficialMaterial("official_template_od_ai_chat_agent")!;
      expect(result.generationContext?.starter).toEqual(expect.objectContaining({ version: saasStarter.release, files: saasStarter.files }));
      expect(artifact?.entryPath).toBe("index.html");
      expect(artifact?.interactions).toEqual([expect.objectContaining({ id: "new-chat" })]);
      expect(artifact?.interactions[0]?.fileDependencies).toEqual(interactions[0].fileDependencies);
      expect(artifact?.interactions[0]?.fileDependencies).not.toContain("login.html");
      expect(artifact?.files.some((file) => file.path === "login.html")).toBe(false);
      expect(artifact?.files.find((file) => file.path === "index.html")?.content).toContain("Nexus Agent");
      expect(artifact?.files.find((file) => file.path === "app.js")?.content).toContain("saas-starter-replay");
      expect(artifact?.files.some((file) => file.path === "shell.css")).toBe(false);
      expect(artifact?.files.map((file) => file.path)).toEqual(expect.arrayContaining(["index.html", "styles.css", "app.js"]));
      const runtime = await checkGeneratedPrototype(artifact as Parameters<typeof checkGeneratedPrototype>[0]);
      expect(runtime.passed, runtime.issues.join("\n")).toBe(true);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }, 30_000);

  it("publishes an approved, interaction-validated prototype as a reusable starter", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-prototype-starter-api-"));
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState(); state.projects = [eventProject()];
      state.deliverables.project_events = [{ id: "prototype", title: "益智原型", lines: ["关卡", "反馈"], version: 1, status: "approved", prototypeValidation: { version: 1, passed: true, checkedAt: new Date().toISOString(), results: [{ interactionId: "answer", status: "passed", message: "通过" }] }, artifact: { kind: "html", contractVersion: 1, entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<!doctype html><a href='game.html'>开始</a>" }, { path: "game.html", mimeType: "text/html", content: "<!doctype html><button>答题</button>" }], interactions: [], visualReview: { overall: "passed", checks: { hierarchy: { status: "passed", evidence: ["层级清晰"], issues: [] }, productFit: { status: "passed", evidence: ["符合项目类型"], issues: [] }, completeness: { status: "passed", evidence: ["流程完整"], issues: [] }, responsive: { status: "passed", evidence: ["移动端可用"], issues: [] } }, evidence: ["桌面和手机截图已检查"], issues: [], recommendations: [], screenshots: [], checkedAt: new Date().toISOString(), providerId: "embedded", providerName: "内置 Agent" }, generatedAt: new Date().toISOString() } }]; store.write(state);
      const baseUrl = await startServer(new ProjectService(store));
      expect((await fetch(`${baseUrl}/api/projects/project_events/prototype-starter-readiness`)).status).toBe(200);
      const created = await fetch(`${baseUrl}/api/projects/project_events/prototype-starters`, { method: "POST" });
      expect(created.status).toBe(201);
      const draft = await created.json() as { id: string; status: string; artifact: { files: Array<{ path: string }> } };
      expect(draft.status).toBe("draft"); expect(draft.artifact.files.map((file) => file.path)).toEqual(["index.html", "game.html", "STARTER.md"]);
      const published = await fetch(`${baseUrl}/api/prototype-starters/${draft.id}/publish`, { method: "POST" });
      expect(published.status).toBe(200);
      const catalog = await (await fetch(`${baseUrl}/api/prototype-resources`)).json() as { starters: Array<{ id: string; source: string; files: Array<{ path: string }> }> };
      expect(catalog.starters).toContainEqual(expect.objectContaining({ id: draft.id, source: "starter", files: expect.arrayContaining([expect.objectContaining({ path: "game.html" })]) }));
      expect((await fetch(`${baseUrl}/api/prototype-starters/${draft.id}/files/game.html?inline=1`)).status).toBe(200);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it("regenerates a real prototype version from a revision and keeps the review gate pending", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-prototype-revision-api-"));
    try {
      const store = new StateStore(join(directory, "state.json"));
      const initialArtifact = "<!doctype html><html><body><h1>第一版</h1></body></html>";
      const state = emptyState();
      state.projects = [eventProject()];
      state.deliverables.project_events = (["prd", "prototype", "technical", "plan", "task"] as const).map((id) => ({ id, title: id === "prototype" ? "第一版原型" : id, lines: [`${id} 第一版`], version: 1, status: "approved" as const, ...(id === "prototype" ? { artifact: { kind: "html" as const, entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: initialArtifact }], generatedAt: new Date().toISOString() } } : {}) }));
      state.agents.project_events = { projectId: "project_events", tasks: [{ id: "task_old_context", title: "实现第一版原型", agent: "Codex", status: "done", progress: 100, detail: "旧任务已完成", sourceDeliverableId: "task", sourceDeliverableVersion: 1, sourcePrototypeVersion: 1, changes: [{ path: "src/app.tsx", type: "modified", binary: false, diff: "+实现" }], validations: [{ kind: "test", command: "pnpm test", status: "passed", output: ["1 passed"] }] }], timeline: [], logs: [], tests: { passed: 1, failed: 0, skipped: 0, coverage: 100 }, validations: [], changes: [], rollback: { version: "—", checkedAt: "—", canRollback: false }, runtime: { status: "running", logs: [], checks: { status: "passed", startedAt: new Date().toISOString(), results: [] } } };
      state.reviews.project_events = { projectId: "project_events", checks: Object.fromEntries(PROJECT_REVIEW_ITEMS.map((item) => [item, true])), status: "approved", updatedAt: new Date().toISOString() };
      store.write(state);
      const updatedArtifact = `<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width'><style>:root{--bg:#fff8f2;--fg:#33251f;--accent:#c96442}body{font-family:system-ui;padding:32px;background:var(--bg);color:var(--fg)}button{padding:10px 16px;background:var(--accent)}@media(max-width:720px){body{padding:16px}}</style></head><body><main><h1>第二版</h1><p id='status'>保留真实可操作的原型状态。</p><button id='restart' onclick="document.querySelector('#status').textContent='已重新挑战'">新挑战</button>${"<section><h2>挑战记录</h2><p>保留关卡目标、操作反馈和重新挑战入口。</p></section>".repeat(45)}</main></body></html>`;
      const deliverables = qualityPlanningDeliverables("第二版原型", "第二版");
      const endpoint = await startModelServer({ deliverables, prototypeArtifact: { contractVersion: 1, entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: updatedArtifact }], interactions: [{ id: "restart", label: "重新挑战", description: "点击按钮后进入重新挑战状态。", requirementIds: ["requirement-1"], moduleIds: ["module-primary"], fileDependencies: ["index.html"], steps: [{ action: "click", selector: "#restart" }], expected: { selector: "#status", text: "已重新挑战" } }] } });
      const baseUrl = await startServer(new ProjectService(store));
      await fetch(`${baseUrl}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modelEndpoint: endpoint, modelName: "test-model", defaultProviderId: "embedded", agentProfiles: [{ id: "embedded", name: "SpecPilot 内置 Agent", kind: "model", enabled: true, capabilities: ["analysis", "planning", "implementation", "testing"] }] }) });

      const response = await fetch(`${baseUrl}/api/projects/project_events/revisions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ request: "增加重新挑战入口，并让原型保留真实可操作按钮。" }) });
      const result = await response.json() as { revision: { request: string; impact?: { summary: string; staleObjects: Array<{ kind: string; id: string }> } }; deliverables: Array<{ id: string; version?: number; status?: string; artifact?: { files: Array<{ content: string }> } }> };
      expect(response.status, JSON.stringify(result)).toBe(201);
      expect(result.revision.request).toContain("重新挑战");
      expect(result.revision.impact).toEqual(expect.objectContaining({ summary: expect.stringContaining("个旧对象需要重新实施或验证"), staleObjects: expect.arrayContaining([expect.objectContaining({ kind: "task", id: "task_old_context" }), expect.objectContaining({ kind: "file", id: "task_old_context:src/app.tsx" }), expect.objectContaining({ kind: "validation", id: "task_old_context:test" }), expect.objectContaining({ kind: "runtime", id: "project_events" })]) }));
      expect(result.deliverables).toHaveLength(5);
      expect(result.deliverables.find((item) => item.id === "prototype")).toEqual(expect.objectContaining({ version: 2, status: "review", artifact: expect.objectContaining({ files: [expect.objectContaining({ content: updatedArtifact })] }) }));
      expect((await (await fetch(`${baseUrl}/api/projects/project_events/deliverables/prototype/versions`)).json() as { versions: Array<{ version?: number }> }).versions.map((item) => item.version)).toEqual([2, 1]);
      expect((await (await fetch(`${baseUrl}/api/projects/project_events/review`)).json() as { status: string }).status).toBe("pending");
      expect((await (await fetch(`${baseUrl}/api/projects/project_events/agent`)).json() as { tasks: Array<{ id: string; stale?: { revisionId: string } }> }).tasks[0]).toEqual(expect.objectContaining({ id: "task_old_context", stale: expect.objectContaining({ revisionId: expect.any(String) }) }));
      expect((await (await fetch(`${baseUrl}/api/projects/project_events/agent`)).json() as { runtime?: { staleChecks?: { revisionId: string } } }).runtime?.staleChecks).toEqual(expect.objectContaining({ revisionId: expect.any(String) }));
      expect(await (await fetch(`${baseUrl}/api/projects/project_events/deliverables/prototype/artifact/files/index.html?download=1`)).text()).toBe(updatedArtifact);
      expect(await (await fetch(`${baseUrl}/api/projects/project_events/deliverables/prototype/versions/1/artifact/files/index.html?download=1`)).text()).toBe(initialArtifact);
      expect(await (await fetch(`${baseUrl}/api/projects/project_events/deliverables/prototype/versions/2/artifact/files/index.html?download=1`)).text()).toBe(updatedArtifact);

      const missingTargetResponse = await fetch(`${baseUrl}/api/projects/project_events/revisions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ request: "修改不存在版本", target: { deliverableId: "prototype", version: 99 } }) });
      expect(missingTargetResponse.status).toBe(409);
      expect(await missingTargetResponse.json()).toEqual(expect.objectContaining({ code: "DELIVERABLE_VERSION_NOT_FOUND" }));

      const targetedResponse = await fetch(`${baseUrl}/api/projects/project_events/revisions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ request: "把预约按钮移到底部", target: { deliverableId: "prototype", version: 1 }, scope: "target-only" }) });
      const targetedResult = await targetedResponse.json() as { revision: { id: string; request: string; scope?: string; resultVersion?: number; affectedDeliverables: string[]; target?: { deliverableId: string; version?: number }; cascadeAdvisory?: { summary: string; affectedDeliverables: string[] } }; deliverables: Array<{ id: string; version?: number }> };
      expect(targetedResponse.status, JSON.stringify(targetedResult)).toBe(201);
      expect(targetedResult.revision.target).toEqual({ deliverableId: "prototype", version: 1 });
      expect(targetedResult.revision.scope).toBe("target-only");
      expect(targetedResult.revision.resultVersion).toBe(3);
      expect(targetedResult.revision.affectedDeliverables).toEqual(["prototype"]);
      expect(targetedResult.revision.cascadeAdvisory).toBeUndefined();
      expect(targetedResult.deliverables.find((item) => item.id === "prototype")?.version).toBe(3);
      expect(targetedResult.deliverables.find((item) => item.id === "prd")?.version).toBe(2);
      expect(targetedResult.deliverables.find((item) => item.id === "task")?.version).toBe(2);

      const ruleResponse = await fetch(`${baseUrl}/api/projects/project_events/revisions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ request: "预约现在必须先付款", target: { deliverableId: "prototype", version: 3 }, scope: "target-only" }) });
      const ruleResult = await ruleResponse.json() as typeof targetedResult;
      expect(ruleResponse.status, JSON.stringify(ruleResult)).toBe(201);
      expect(ruleResult.revision.resultVersion).toBe(4);
      expect(ruleResult.revision.cascadeAdvisory).toEqual(expect.objectContaining({ summary: "这项修改也涉及需求说明和开发任务", affectedDeliverables: ["prd", "task"] }));
      expect(ruleResult.deliverables.find((item) => item.id === "prd")?.version).toBe(2);
      expect(ruleResult.deliverables.find((item) => item.id === "task")?.version).toBe(2);

      const cascadeResponse = await fetch(`${baseUrl}/api/projects/project_events/revisions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ request: "预约现在必须先付款", target: { deliverableId: "prototype", version: 4 }, scope: "cascade", cascadeFromRevisionId: ruleResult.revision.id }) });
      const cascadeResult = await cascadeResponse.json() as typeof targetedResult;
      expect(cascadeResponse.status, JSON.stringify(cascadeResult)).toBe(201);
      expect(cascadeResult.revision.scope).toBe("cascade");
      expect(cascadeResult.deliverables.find((item) => item.id === "prd")?.version).toBe(3);
      expect(cascadeResult.deliverables.find((item) => item.id === "task")?.version).toBe(3);
      const historyAfterCascade = await (await fetch(`${baseUrl}/api/projects/project_events/revisions`)).json() as { revisions: Array<{ id: string; cascadeAdvisory?: { syncedRevisionId?: string } }> };
      expect(historyAfterCascade.revisions.find((item) => item.id === ruleResult.revision.id)?.cascadeAdvisory?.syncedRevisionId).toBe(cascadeResult.revision.id);
      const docResponse = await fetch(`${baseUrl}/api/projects/project_events/revisions`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request: "把会员放到二期，更新需求说明", userMessage: "就按第二个来", target: { deliverableId: "prd", version: 3 }, scope: "target-only" })
      });
      expect(docResponse.status).toBe(201);
      const docResult = await docResponse.json() as typeof targetedResult;
      expect(docResult.revision).toMatchObject({ userMessage: "就按第二个来", affectedDeliverables: ["prd"], resultVersion: 4 });
      expect(docResult.deliverables.find(item => item.id === "prd")).toMatchObject({ lines: [expect.stringContaining("会员功能移至二期")] });
      expect(docResult.deliverables.filter(item => item.id !== "prd")).toEqual(cascadeResult.deliverables.filter(item => item.id !== "prd"));

    } finally { rmSync(directory, { recursive: true, force: true }); }
  }, 45_000);

  it("generates, reviews, publishes and applies a design system through the API", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-design-system-api-"));
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState(); state.projects = [eventProject()]; store.write(state);
      const baseUrl = await startServer(new ProjectService(store));
      const endpoint = await startModelServer({
        name: "Puzzle Focus", description: "从真实益智项目中提取的清晰、专注、强调操作反馈的视觉体系。", tags: ["益智", "专注", "反馈"],
        previewHtml: "<!doctype html><html><head><style>body{font-family:system-ui;background:#fffaf5;color:#2c2430}.card{padding:24px;border-radius:16px;background:white}button{background:#ff6b35;color:white;padding:12px 20px;border:0;border-radius:10px}</style></head><body><main class='card'><h1>Puzzle Focus</h1><p>完成关卡并获得清晰反馈。</p><button>开始挑战</button></main></body></html>",
        tokensCss: ":root{--color-primary:#ff6b35;--color-surface:#fffaf5;--color-text:#2c2430;--font-display:system-ui;--font-body:system-ui;--space-1:8px;--radius-card:16px;--border-default:#eadfd7;--shadow-card:0 12px 32px rgba(44,36,48,.12)}",
        designMarkdown: "# Puzzle Focus\n\n## 视觉方向\n清晰、专注、强调即时反馈。\n\n## 颜色\n橙色用于主要操作，暖白用于背景。\n\n## 字体\n标题强调关卡目标，正文便于快速扫描。\n\n## 间距与网格\n使用 8px 基线。\n\n## 组件\n按钮、关卡卡片、进度和状态反馈。\n\n## 禁止事项\n不使用与玩法无关的品牌内容。"
      });
      await fetch(`${baseUrl}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modelEndpoint: endpoint, modelName: "test-model", defaultProviderId: "embedded", agentProfiles: [{ id: "embedded", name: "SpecPilot 内置 Agent", kind: "model", enabled: true, capabilities: ["analysis", "planning", "implementation", "testing"] }] }) });

      const generatedResponse = await fetch(`${baseUrl}/api/projects/project_events/design-systems/generate`, { method: "POST" });
      const generated = await generatedResponse.json() as { id: string; status: string; name: string; files: Array<{ path: string }> };
      expect(generatedResponse.status).toBe(201);
      expect(generated).toEqual(expect.objectContaining({ status: "draft", name: "Puzzle Focus" }));
      expect(generated.files.map((file) => file.path)).toEqual(["preview.html", "tokens.css", "DESIGN.md"]);
      expect((await (await fetch(`${baseUrl}/api/design-systems`)).json() as { designSystems: unknown[] }).designSystems).toHaveLength(1);

      const updateBody = { name: "Puzzle Focus Pro", description: "审阅后确认的益智游戏设计体系。", tags: ["益智", "游戏"], previewHtml: "<!doctype html><html><body><main><h1>Puzzle Focus Pro</h1><button>继续挑战</button><section>状态反馈和关卡进度</section></main></body></html>", tokensCss: ":root{--color-primary:#ef5b2a;--color-surface:#fffaf5;--radius-card:14px;--space-1:8px}", designMarkdown: "# Puzzle Focus Pro\n\n## 视觉方向\n温暖且专注，优先突出谜题目标、当前进度和操作反馈。\n\n## 颜色\n橙色用于主要操作信号，暖白用于大面积背景，深色用于正文。\n\n## 字体\n标题建立清晰关卡层级，正文保持快速扫描。\n\n## 间距与网格\n使用 8px 基线和稳定的卡片留白。\n\n## 组件\n按钮、关卡卡片、进度和成功失败反馈。\n\n## 禁止事项\n不混用无关视觉语言，不添加项目中不存在的品牌内容。" };
      expect((await fetch(`${baseUrl}/api/design-systems/${generated.id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(updateBody) })).status).toBe(200);
      expect(await (await fetch(`${baseUrl}/api/design-systems/${generated.id}/files/tokens.css`)).text()).toContain("#ef5b2a");
      expect((await fetch(`${baseUrl}/api/design-systems/${generated.id}/publish`, { method: "POST" })).status).toBe(200);
      const linkedResponse = await fetch(`${baseUrl}/api/projects/project_events/design-systems/${generated.id}/link`, { method: "POST" });
      const linkedProject = await linkedResponse.json() as Project;
      expect(linkedResponse.status).toBe(201);
      expect(linkedProject.materials[0]).toEqual(expect.objectContaining({ designSystemId: generated.id, label: "Puzzle Focus Pro", purpose: "reference" }));
      expect((await fetch(`${baseUrl}/api/design-systems/${generated.id}`, { method: "DELETE" })).status).toBe(409);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it("generates a reusable project template only after project approval", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-project-template-api-"));
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState(); state.projects = [eventProject()]; state.reviews.project_events = { projectId: "project_events", checks: {}, status: "approved", updatedAt: new Date().toISOString() }; state.deliverables.project_events = (["prd", "prototype", "technical", "plan", "task"] as const).map((id) => ({ id, title: id, lines: [`${id} 源项目内容`], version: 1, status: "approved" })); store.write(state);
      const baseUrl = await startServer(new ProjectService(store));
      const deliverables = (["prd", "prototype", "technical", "plan", "task"] as const).map((id) => ({ id, title: `${id} 模板`, lines: [`${id} 通用步骤`, `${id} 验收结构`] }));
      const endpoint = await startModelServer({ name: "益智游戏通用模板", description: "保留关卡、反馈和重玩结构的可复用项目模板。", tags: ["益智", "游戏"], projectType: "game", starterPrompt: "请填写具体玩法、关卡数量、目标平台、视觉方向、用户群体和验收标准。", scope: ["开始页", "关卡流程", "通关反馈", "重玩入口"], deliverables });
      await fetch(`${baseUrl}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modelEndpoint: endpoint, modelName: "test-model", defaultProviderId: "embedded", agentProfiles: [{ id: "embedded", name: "SpecPilot 内置 Agent", kind: "model", enabled: true, capabilities: ["analysis", "planning", "implementation", "testing"] }] }) });
      expect(await (await fetch(`${baseUrl}/api/projects/project_events/project-template-readiness`)).json()).toEqual({ status: "ready" });
      const generatedResponse = await fetch(`${baseUrl}/api/projects/project_events/project-templates/generate`, { method: "POST" });
      const generated = await generatedResponse.json() as { id: string; status: string; projectType: string; deliverables: unknown[] };
      expect(generatedResponse.status).toBe(201);
      expect(generated).toEqual(expect.objectContaining({ status: "draft", projectType: "game" }));
      expect(generated.deliverables).toHaveLength(5);
      expect((await (await fetch(`${baseUrl}/api/project-templates`)).json() as { templates: unknown[] }).templates).toHaveLength(1);
      expect((await fetch(`${baseUrl}/api/project-templates/${generated.id}/publish`, { method: "POST" })).status).toBe(200);
      expect((await fetch(`${baseUrl}/api/project-templates/${generated.id}`, { method: "DELETE" })).status).toBe(409);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it("freezes company source templates per project and serves the project snapshot", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-company-template-")); directories.push(directory);
    vi.stubEnv("SPECPILOT_PROJECT_WORKSPACE_DIR", join(directory, "workspaces"));
    const baseUrl = await startServer(new ProjectService(new StateStore(join(directory, "state.json"))));
    const endpoint = await startModelServer();
    await fetch(`${baseUrl}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modelEndpoint: endpoint, modelName: "test-model", defaultProviderId: "embedded", agentProfiles: [{ id: "embedded", name: "SpecPilot 内置 Agent", kind: "model", enabled: true, capabilities: ["analysis", "planning", "implementation", "testing"] }] }) });
    const save = (content: string) => fetch(`${baseUrl}/api/company-templates`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "公司后台", files: [{ path: "src/App.tsx", mimeType: "text/plain", content }, { path: "package.json", mimeType: "application/json", content: '{"dependencies":{"react":"*"}}' }] }) });
    const first = await (await save("export default function App(){return 'v1'}")).json() as { id: string; version: number };
    expect(first.version).toBe(1);
    const analyze = async () => {
      const response = await fetch(`${baseUrl}/api/projects/analyze`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idea: "做一个项目", projectType: "auto", materials: [], companyTemplateId: first.id }) });
      expect(response.status).toBe(201);
      return response.json() as Promise<{ id: string; workspacePath: string; companyTemplate: { version: number; files: Array<{ content: string }> } }>;
    };
    const oldProject = await analyze();
    expect(readFileSync(join(oldProject.workspacePath, "src/App.tsx"), "utf8")).toContain("v1");
    const second = await (await save("export default function App(){return 'v2'}")).json() as { id: string; version: number };
    expect(second.id).toBe(first.id); expect(second.version).toBe(2);
    const newProject = await analyze();
    expect(oldProject.companyTemplate.version).toBe(1); expect(newProject.companyTemplate.version).toBe(2);
    expect(readFileSync(join(newProject.workspacePath, "src/App.tsx"), "utf8")).toContain("v2");
    const oldFile = await fetch(`${baseUrl}/api/projects/${oldProject.id}/company-template/files/src/App.tsx`);
    expect(await oldFile.text()).toContain("v1");
    const resources = await (await fetch(`${baseUrl}/api/prototype-resources?projectId=${oldProject.id}`)).json() as { starters: Array<{ id: string; version: number }> };
    expect(resources.starters.find((item) => item.id === first.id)?.version).toBe(1);
    const invalid = await fetch(`${baseUrl}/api/company-templates`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "bad", files: [{ path: "../outside.ts", mimeType: "text/plain", content: "x" }] }) });
    expect(invalid.status).toBeGreaterThanOrEqual(400);
  });

  it("retains every company screenshot as visual input after project analysis", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-visual-template-")); directories.push(directory);
    vi.stubEnv("SPECPILOT_PROJECT_WORKSPACE_DIR", join(directory, "workspaces"));
    vi.stubEnv("SPECPILOT_MATERIAL_DIR", join(directory, "materials"));
    const service = new ProjectService(new StateStore(join(directory, "state.json")));
    const baseUrl = await startServer(service);
    const endpoint = await startModelServer();
    await fetch(`${baseUrl}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modelEndpoint: endpoint, modelName: "test-model", defaultProviderId: "embedded", agentProfiles: [{ id: "embedded", name: "SpecPilot 内置 Agent", kind: "model", enabled: true, capabilities: ["analysis", "planning", "implementation", "testing"] }] }) });
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c636000020000050001a5f645400000000049454e44ae426082", "hex").toString("base64");
    const response = await fetch(`${baseUrl}/api/company-templates`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "公司原型图", files: [{ path: "screens/home.png", mimeType: "image/png", content: png, encoding: "base64" }, { path: "screens/detail.png", mimeType: "image/png", content: png, encoding: "base64" }, { path: "README.md", mimeType: "text/plain", content: "布局说明" }] }) });
    expect(response.status).toBe(201);
    const template = await response.json() as { id: string; capability: string };
    expect(template.capability).toBe("visual");
    const analyzed = await fetch(`${baseUrl}/api/projects/analyze`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idea: "依据原型图生成项目", projectType: "auto", materials: [], companyTemplateId: template.id }) });
    expect(analyzed.status).toBe(201);
    const project = await analyzed.json() as Project;
    expect(project.materials.filter((item) => item.sourceKind === "prototype")).toHaveLength(2);
    expect(loadProjectVisualReferences(project).map((item) => item.name)).toEqual(["company-template-screens-home.png", "company-template-screens-detail.png"]);
  });

  it("sends a real provider test request to the embedded model", async () => {
    const baseUrl = await startServer();
    const endpoint = await startModelServer();
    await fetch(`${baseUrl}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modelEndpoint: endpoint, modelName: "test-model", defaultProviderId: "embedded", agentProfiles: [{ id: "embedded", name: "SpecPilot 内置 Agent", kind: "model", enabled: true, capabilities: ["analysis", "planning", "implementation", "testing"] }] }) });
    const response = await fetch(`${baseUrl}/api/runtime/providers/embedded/test`, { method: "POST" });
    const result = await response.json() as { ok: boolean; providerId: string; model: string; latencyMs: number; diagnostics: Array<{ id: string; status: string }> };
    expect(response.status).toBe(200);
    expect(result.ok).toBe(true);
    expect(result.providerId).toBe("embedded");
    expect(result.model).toBe("test-model");
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ id: "request", status: "passed" }));
  });

  it("does not silently fall back when the selected default provider is unavailable", async () => {
    const baseUrl = await startServer();
    await fetch(`${baseUrl}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modelEndpoint: "http://127.0.0.1:1/v1/chat/completions", modelName: "test-model", defaultProviderId: "codex", agentProfiles: [{ id: "embedded", name: "SpecPilot 内置 Agent", kind: "model", enabled: true, capabilities: ["analysis", "planning", "implementation", "testing"] }] }) });
    const readiness = await (await fetch(`${baseUrl}/api/runtime/readiness`)).json() as { status: string; activeProviderId?: string };
    expect(readiness.status).toBe("provider-unavailable");
    expect(readiness.activeProviderId).toBeUndefined();
  });

  it("returns actionable CLI path diagnostics", async () => {
    const baseUrl = await startServer();
    await fetch(`${baseUrl}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ defaultProviderId: "codex", agentProfiles: [{ id: "codex", name: "Codex", kind: "cli", enabled: true, command: "/missing/specpilot-codex", capabilities: ["analysis", "planning", "implementation", "testing"] }] }) });
    const readiness = await (await fetch(`${baseUrl}/api/runtime/readiness`)).json() as { status: string; providers: Array<{ id: string; reason?: string; diagnostics: Array<{ id: string; status: string; detail: string }> }> };
    const codex = readiness.providers.find((provider) => provider.id === "codex")!;

    expect(readiness.status).toBe("provider-unavailable");
    expect(codex.reason).toBe("未找到命令：/missing/specpilot-codex");
    expect(codex.diagnostics).toEqual([
      expect.objectContaining({ id: "command", status: "failed", detail: "/missing/specpilot-codex" }),
      expect.objectContaining({ id: "version", status: "pending" }),
      expect.objectContaining({ id: "authentication", status: "pending" })
    ]);
  });

  it("checks readiness for the Agent selected by one project", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-project-readiness-"));
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState(); state.projects = [{ ...eventProject(), runtimeConfig: { providerId: "codex", workspacePath: "/tmp", testCommand: "", lintCommand: "", typecheckCommand: "", buildCommand: "" } }]; store.write(state);
      const service = new ProjectService(store);
      service.updateSettings({ agentProfiles: service.rawSettings().agentProfiles.map((profile) => profile.id === "codex" ? { ...profile, enabled: true, command: "/missing/project-codex" } : profile) });
      const baseUrl = await startServer(service);

      const response = await fetch(`${baseUrl}/api/projects/project_events/runtime/readiness`);
      const readiness = await response.json() as { status: string; workspace?: { status: string; path: string; fileCount: number }; providers: Array<{ id: string; reason?: string }> };
      expect(response.status).toBe(200);
      expect(readiness.status).toBe("provider-unavailable");
      expect(readiness.workspace).toEqual(expect.objectContaining({ status: "populated", path: "/tmp" }));
      expect(readiness.providers.find((provider) => provider.id === "codex")?.reason).toBe("未找到命令：/missing/project-codex");
      expect((await fetch(`${baseUrl}/api/projects/missing/runtime/readiness`)).status).toBe(404);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it("serves a real static workspace entry without exposing unsupported files", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-workspace-preview-"));
    const workspace = join(directory, "workspace");
    mkdirSync(join(workspace, "assets"), { recursive: true });
    writeFileSync(join(workspace, "index.html"), "<!doctype html><link rel='stylesheet' href='./assets/styles.css'><h1>真实工作区页面</h1>", "utf8");
    writeFileSync(join(workspace, "assets/styles.css"), "body{color:#123}", "utf8");
    writeFileSync(join(workspace, "server.ts"), "export const secret = true", "utf8");
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState();
      state.projects = [{ ...eventProject(), runtimeConfig: { providerId: "", workspacePath: workspace, testCommand: "", lintCommand: "", typecheckCommand: "", buildCommand: "" } }];
      store.write(state);
      const baseUrl = await startServer(new ProjectService(store));

      const statusResponse = await fetch(`${baseUrl}/api/projects/project_events/workspace-preview`);
      expect(statusResponse.status).toBe(200);
      expect(await statusResponse.json()).toEqual({ available: true, entryPath: "index.html", reason: "工作区静态入口可运行" });

      const entryResponse = await fetch(`${baseUrl}/api/projects/project_events/workspace-preview/files/index.html`);
      expect(entryResponse.status).toBe(200);
      expect(entryResponse.headers.get("content-type")).toContain("text/html");
      expect(entryResponse.headers.get("content-security-policy")).toContain("connect-src 'none'");
      expect(entryResponse.headers.get("content-security-policy")).toContain("form-action 'none'");
      expect(entryResponse.headers.get("cache-control")).toBe("no-store");
      expect(await entryResponse.text()).toContain("真实工作区页面");

      const styleResponse = await fetch(`${baseUrl}/api/projects/project_events/workspace-preview/files/assets/styles.css`);
      expect(styleResponse.status).toBe(200);
      expect(styleResponse.headers.get("content-type")).toContain("text/css");
      expect(await styleResponse.text()).toBe("body{color:#123}");
      expect((await fetch(`${baseUrl}/api/projects/project_events/workspace-preview/files/server.ts`)).status).toBe(404);
      expect((await fetch(`${baseUrl}/api/projects/missing/workspace-preview`)).status).toBe(404);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it("prefers built frontend output and rewrites root-relative build assets", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-workspace-build-preview-"));
    const workspace = join(directory, "workspace");
    mkdirSync(join(workspace, "src"), { recursive: true });
    mkdirSync(join(workspace, "dist/assets"), { recursive: true });
    writeFileSync(join(workspace, "index.html"), "<!doctype html><script type='module' src='/src/main.tsx'></script>", "utf8");
    writeFileSync(join(workspace, "src/main.tsx"), "export default function App(){}", "utf8");
    writeFileSync(join(workspace, "dist/index.html"), "<!doctype html><link rel='stylesheet' href='/assets/app.css'><img src='/assets/cover.png' srcset='/assets/cover.png 1x, /assets/cover@2x.png 2x'><script type='module' src='/assets/app.js'></script>", "utf8");
    writeFileSync(join(workspace, "dist/assets/app.css"), "body{background:url('/assets/cover.png')}@import \"/assets/theme.css\";", "utf8");
    writeFileSync(join(workspace, "dist/assets/app.js"), "document.body.dataset.ready='true'", "utf8");
    writeFileSync(join(workspace, "dist/assets/theme.css"), "body{color:#123}", "utf8");
    writeFileSync(join(workspace, "dist/assets/cover.png"), "png", "utf8");
    writeFileSync(join(workspace, "dist/assets/cover@2x.png"), "png2", "utf8");
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState();
      state.projects = [{ ...eventProject(), runtimeConfig: { providerId: "", workspacePath: workspace, testCommand: "", lintCommand: "", typecheckCommand: "", buildCommand: "" } }];
      store.write(state);
      const baseUrl = await startServer(new ProjectService(store));

      const preview = await (await fetch(`${baseUrl}/api/projects/project_events/workspace-preview`)).json() as { available: boolean; entryPath?: string; reason: string };
      expect(preview).toEqual({ available: true, entryPath: "dist/index.html", reason: "工作区构建产物可运行 · dist/index.html" });
      const entry = await (await fetch(`${baseUrl}/api/projects/project_events/workspace-preview/files/dist/index.html`)).text();
      const prefix = "/api/projects/project_events/workspace-preview/files/dist/";
      expect(entry).toContain(`href='${prefix}assets/app.css'`);
      expect(entry).toContain(`src='${prefix}assets/app.js'`);
      expect(entry).toContain(`srcset='${prefix}assets/cover.png 1x, ${prefix}assets/cover@2x.png 2x'`);
      const css = await (await fetch(`${baseUrl}/api/projects/project_events/workspace-preview/files/dist/assets/app.css`)).text();
      expect(css).toContain(`url('${prefix}assets/cover.png')`);
      expect(css).toContain(`@import \"${prefix}assets/theme.css\"`);
      expect(await (await fetch(`${baseUrl}/api/projects/project_events/workspace-preview/files/dist/assets/app.js`)).text()).toContain("dataset.ready");
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it("reports an unbuilt source entry instead of claiming it is runnable", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-workspace-source-preview-"));
    const workspace = join(directory, "workspace");
    mkdirSync(join(workspace, "src"), { recursive: true });
    writeFileSync(join(workspace, "index.html"), "<!doctype html><script type='module' src='/src/main.tsx'></script>", "utf8");
    writeFileSync(join(workspace, "src/main.tsx"), "export default function App(){}", "utf8");
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState();
      state.projects = [{ ...eventProject(), runtimeConfig: { providerId: "", workspacePath: workspace, testCommand: "", lintCommand: "", typecheckCommand: "", buildCommand: "" } }];
      store.write(state);
      const baseUrl = await startServer(new ProjectService(store));
      expect(await (await fetch(`${baseUrl}/api/projects/project_events/workspace-preview`)).json()).toEqual({ available: false, reason: "工作区入口仍引用 TSX、JSX、Vue 或 Svelte 源码，请先完成项目构建" });
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it("lists and downloads current workspace files while hiding credentials and dependencies", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-workspace-files-"));
    const workspace = join(directory, "workspace");
    mkdirSync(join(workspace, "src"), { recursive: true });
    mkdirSync(join(workspace, "node_modules/pkg"), { recursive: true });
    mkdirSync(join(workspace, ".git"), { recursive: true });
    writeFileSync(join(workspace, "src/app.ts"), "export const app = true", "utf8");
    writeFileSync(join(workspace, "README.md"), "# Workspace", "utf8");
    const credential = "audit-configured-test-value";
    writeFileSync(join(workspace, "internal-notes.md"), credential);
    writeFileSync(join(workspace, ".gitignore"), "node_modules", "utf8");
    writeFileSync(join(workspace, ".env.local"), "TOKEN=secret", "utf8");
    writeFileSync(join(workspace, "private.pem"), "private key", "utf8");
    writeFileSync(join(workspace, "node_modules/pkg/index.js"), "dependency", "utf8");
    writeFileSync(join(workspace, ".git/config"), "git", "utf8");
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState();
      state.projects = [{ ...eventProject(), runtimeConfig: { providerId: "", workspacePath: workspace, testCommand: "", lintCommand: "", typecheckCommand: "", buildCommand: "" } }];
      state.settings.modelApiKey = credential;
      state.revisions.project_events = [{
        id: "legacy-workspace", projectId: "project_events", kind: "discussion", request: "补充说明",
        affectedDeliverables: [], createdAt: new Date().toISOString(),
        workspaceTurn: {
          files: [{ path: "internal-notes.md", type: "added", binary: false, diff: "+" + credential }],
          documents: ["internal-notes.md"], previews: [], security: "passed",
        },
      }];
      store.write(state);
      const baseUrl = await startServer(new ProjectService(store));

      const listResponse = await fetch(`${baseUrl}/api/projects/project_events/workspace-files`);
      const list = await listResponse.json() as { files: Array<{ path: string; size: number }>; truncated: boolean; omittedSensitive: number };
      expect(listResponse.status).toBe(200);
      expect(list.files.map((file) => file.path)).toEqual([".gitignore", "internal-notes.md", "README.md", "src/app.ts"]);
      expect(list).toEqual(expect.objectContaining({ truncated: false, omittedSensitive: 2 }));

      const download = await fetch(`${baseUrl}/api/projects/project_events/workspace-files/src/app.ts`);
      expect(download.status).toBe(200);
      expect(download.headers.get("content-disposition")).toContain("app.ts");
      expect(download.headers.get("content-type")).toContain("application/octet-stream");
      expect(await download.text()).toBe("export const app = true");
      expect((await fetch(`${baseUrl}/api/projects/project_events/workspace-files/.env.local`)).status).toBe(404);
      expect((await fetch(`${baseUrl}/api/projects/project_events/workspace-files/internal-notes.md`)).status).toBe(404);
      expect((await fetch(`${baseUrl}/api/projects/project_events/workspace-files/node_modules/pkg/index.js`)).status).toBe(404);
      expect((await fetch(`${baseUrl}/api/projects/missing/workspace-files`)).status).toBe(404);

      const archiveResponse = await fetch(`${baseUrl}/api/projects/project_events/workspace-archive`);
      const archiveBuffer = Buffer.from(await archiveResponse.arrayBuffer());
      const archiveIndex = archiveBuffer.toString("latin1");
      expect(archiveResponse.status).toBe(200);
      expect(archiveResponse.headers.get("content-type")).toContain("application/zip");
      expect(archiveResponse.headers.get("content-disposition")).toContain(encodeURIComponent("事件测试项目-workspace.zip"));
      expect(archiveBuffer.subarray(0, 2).toString()).toBe("PK");
      expect(archiveIndex).toContain(".gitignore");
      expect(archiveIndex).toContain("README.md");
      expect(archiveIndex).toContain("src/app.ts");
      expect(archiveIndex).not.toContain(".env.local");
      expect(archiveIndex).not.toContain("private.pem");
      expect(archiveIndex).not.toContain("node_modules/pkg/index.js");
      expect(archiveIndex).not.toContain(".git/config");
      expect(archiveIndex).not.toContain("internal-notes.md");
      expect((await fetch(`${baseUrl}/api/projects/missing/workspace-archive`)).status).toBe(404);
      const oversized = join(workspace, "large.bin");
      writeFileSync(oversized, "");
      truncateSync(oversized, 64 * 1024 * 1024 + 1);
      const rejectedArchive = await fetch(`${baseUrl}/api/projects/project_events/workspace-archive`);
      expect(rejectedArchive.status).toBe(409);
      expect(await rejectedArchive.json()).toMatchObject({ code: "WORKSPACE_ARCHIVE_TOO_LARGE" });
      for (const path of ["revisions", "backup"]) {
        const response = await fetch(`${baseUrl}/api/projects/project_events/${path}`);
        expect(response.status).toBe(200);
        const body = await response.text();
        expect(body).not.toContain(credential);
        expect(JSON.parse(body).revisions[0].workspaceTurn).toMatchObject({
          security: "failed", documents: [], files: [{ path: "internal-notes.md", diff: "差异待检查" }],
        });
      }
      expect(store.read().revisions.project_events[0].workspaceTurn?.files[0].diff).toContain(credential);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it("rejects Agent execution before changing task state when the project workspace is missing", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-project-workspace-"));
    try {
      const workspace = join(directory, "missing");
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState();
      state.projects = [{ ...eventProject(), runtimeConfig: { providerId: "embedded", workspacePath: workspace, testCommand: "", lintCommand: "", typecheckCommand: "", buildCommand: "" } }];
      store.write(state);
      const service = new ProjectService(store);
      service.updateSettings({ modelEndpoint: "http://model.test", modelName: "test-model", defaultProviderId: "embedded", agentProfiles: service.rawSettings().agentProfiles.map((profile) => profile.id === "embedded" ? { ...profile, enabled: true } : { ...profile, enabled: false }) });
      service.startAgentTask("project_events", "创建项目文件");
      const baseUrl = await startServer(service);

      const response = await fetch(`${baseUrl}/api/projects/project_events/agent/run`, { method: "POST" });
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ code: "WORKSPACE_UNAVAILABLE", message: `工作区路径不存在：${workspace}` });
      expect(service.agentStatus("project_events")?.tasks[0]).toEqual(expect.objectContaining({ status: "queued", progress: 0 }));
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it("persists settings across service instances", () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-"));
    const file = join(directory, "state.json");
    const first = new ProjectService(new StateStore(file));
    first.updateSettings({ modelName: "local-test-model", lintCommand: "eslint .", typecheckCommand: "tsc --noEmit", agentRouting: { thinking: { providerId: "codex", model: "reasoning-model" }, execution: { providerId: "codex", model: "coding-model" }, review: { providerId: "", model: "" } }, agentProfiles: first.settings().agentProfiles.map((profile) => profile.id === "codex" ? { ...profile, command: "/opt/specpilot/codex" } : profile) });
    const second = new ProjectService(new StateStore(file));
    expect(second.settings().modelName).toBe("local-test-model");
    expect(second.settings().lintCommand).toBe("eslint .");
    expect(second.settings().typecheckCommand).toBe("tsc --noEmit");
    expect(second.settings().agentProfiles.find((profile) => profile.id === "codex")?.command).toBe("/opt/specpilot/codex");
    expect(second.settings().agentRouting).toEqual({ thinking: { providerId: "codex", model: "reasoning-model" }, execution: { providerId: "codex", model: "coding-model" }, review: { providerId: "" } });
    rmSync(directory, { recursive: true, force: true });
  });

  it("accepts every CLI profile returned by runtime discovery", async () => {
    const service = new ProjectService(new StateStore());
    const baseUrl = await startServer(service);
    const profiles = ["embedded", "codex", "claude", "opencode", "grok", "copilot", "gemini", "hermes", "kimi", "pi", "antigravity"].map((id) => ({
      id,
      name: id,
      kind: id === "embedded" ? "model" : "cli",
      enabled: id === "codex",
      command: id === "embedded" ? undefined : id,
      capabilities: ["analysis", "planning", "implementation", "testing"]
    }));
    const response = await fetch(`${baseUrl}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ defaultProviderId: "grok", agentProfiles: profiles }) });
    expect(response.status).toBe(200);
    expect((await response.json()).agentProfiles.map((profile: { id: string }) => profile.id)).toEqual(["embedded", "codex", "claude", "opencode", "grok", "copilot", "gemini", "hermes", "kimi", "pi", "antigravity"]);
  });

  it("streams the current Agent state and subsequent updates over SSE", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-sse-"));
    const file = join(directory, "state.json");
    const store = new StateStore(file);
    const state = emptyState();
    state.projects = [eventProject()];
    store.write(state);
    const service = new ProjectService(store);
    const agent = service.agentStatus("project_events")!;
    agent.tasks = [{
      id: "task_detail",
      title: "按需详情任务",
      agent: "Codex",
      status: "done",
      progress: 100,
      detail: "执行完成",
      changes: [{ path: "src/app.ts", type: "modified", binary: false, diff: "@@ full diff @@", review: "pending" }],
      validations: [{ kind: "test", command: "pnpm test", status: "passed", output: ["12 passed"] }],
      prototypeArtifact: { kind: "html", entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<!doctype html><main>frozen</main>" }], generatedAt: new Date().toISOString() },
      workflow: { workflowId: "full-project", workflowVersion: 1, stageId: "implementation", skillName: "test", skillVersion: 1, checksum: "checksum", instructions: "full instructions", references: [], capturedAt: new Date().toISOString() }
    }];
    agent.tasks.push(...Array.from({ length: 24 }, (_, index) => ({ id: `task_history_${index + 1}`, title: `历史任务 ${index + 1}`, agent: "Codex", status: "done" as const, progress: 100, detail: "完成" })));
    agent.logs = Array.from({ length: 125 }, (_, index) => `log ${index + 1}`);
    service.updateAgentState("project_events", agent);
    const baseUrl = await startServer(service);
    const controller = new AbortController();
    try {
      const status = await (await fetch(`${baseUrl}/api/projects/project_events/agent`)).json() as AgentState;
      expect(status.logs).toHaveLength(80);
      expect(status.logs[0]).toBe("log 46");
      expect(status).toEqual(expect.objectContaining({ logStart: 45, logTotal: 125, hasEarlierLogs: true }));
      expect(status.tasks).toHaveLength(20);
      expect(status.taskStats).toEqual(expect.objectContaining({ total: 25 }));
      expect(status.taskNextCursor).toBe("task_history_19");
      expect(status.hasMoreTasks).toBe(true);
      expect(status.tasks[0].changes?.[0].diff).toBe("");
      expect(status.tasks[0].validations?.[0].output).toEqual([]);
      expect(status.tasks[0].prototypeArtifact?.files[0].content).toBe("");
      expect(status.tasks[0].workflow?.instructions).toBe("");
      const taskDetail = await (await fetch(`${baseUrl}/api/projects/project_events/agent/tasks/task_detail`)).json() as { task: AgentTask };
      expect(taskDetail.task.changes).toBeUndefined();
      expect(taskDetail.task.validations?.[0].output).toEqual([]);
      expect(taskDetail.task.prototypeArtifact?.files[0].content).toBe("");
      const changeList = await (await fetch(`${baseUrl}/api/projects/project_events/agent/tasks/task_detail/changes`)).json() as { changes: FileChange[] };
      expect(changeList.changes).toEqual([{ path: "src/app.ts", type: "modified", binary: false, diff: "", review: "pending" }]);
      const validationList = await (await fetch(`${baseUrl}/api/projects/project_events/agent/tasks/task_detail/validations`)).json() as { validations: AgentTask["validations"] };
      expect(validationList.validations?.[0].output).toEqual(["12 passed"]);
      const changeDetail = await (await fetch(`${baseUrl}/api/projects/project_events/agent/tasks/task_detail/changes/src/app.ts`)).json() as { change: FileChange };
      expect(changeDetail.change.diff).toBe("@@ full diff @@");
      expect((await fetch(`${baseUrl}/api/projects/project_events/agent/tasks/missing`)).status).toBe(404);
      expect((await fetch(`${baseUrl}/api/projects/project_events/agent/tasks/task_detail/changes/missing.ts`)).status).toBe(404);
      const taskPage = await (await fetch(`${baseUrl}/api/projects/project_events/agent/tasks?after=task_history_19&limit=5`)).json() as { tasks: AgentTask[]; total: number; hasMore: boolean };
      expect(taskPage.tasks.map((task) => task.id)).toEqual(["task_history_20", "task_history_21", "task_history_22", "task_history_23", "task_history_24"]);
      expect(taskPage).toEqual(expect.objectContaining({ total: 25, hasMore: false }));
      agent.tasks[23] = { ...agent.tasks[23], title: "历史构建失败定位", status: "failed", progress: 40 };
      service.updateAgentState("project_events", agent);
      const filteredTaskPage = await (await fetch(`${baseUrl}/api/projects/project_events/agent/tasks?status=attention&q=${encodeURIComponent("构建失败")}&limit=5`)).json() as { tasks: AgentTask[]; total: number; hasMore: boolean };
      expect(filteredTaskPage.tasks.map((task) => task.id)).toEqual([agent.tasks[23].id]);
      expect(filteredTaskPage).toEqual(expect.objectContaining({ total: 1, hasMore: false }));
      expect((await fetch(`${baseUrl}/api/projects/project_events/agent/tasks?after=missing`)).status).toBe(400);
      expect((await fetch(`${baseUrl}/api/projects/project_events/agent/tasks?after=task_detail&limit=0`)).status).toBe(400);
      expect((await fetch(`${baseUrl}/api/projects/project_events/agent/tasks?status=unknown`)).status).toBe(400);
      expect((await fetch(`${baseUrl}/api/projects/project_events/agent/tasks?q=${"x".repeat(101)}`)).status).toBe(400);
      const older = await (await fetch(`${baseUrl}/api/projects/project_events/agent/logs?before=45&limit=20`)).json() as { logs: string[]; start: number; end: number; total: number; hasMore: boolean };
      expect(older).toEqual(expect.objectContaining({ start: 25, end: 45, total: 125, hasMore: true }));
      expect(older.logs[0]).toBe("log 26");
      expect((await fetch(`${baseUrl}/api/projects/project_events/agent/logs?before=nope`)).status).toBe(400);
      const response = await fetch(`${baseUrl}/api/projects/project_events/agent/events`, { signal: controller.signal });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      const initial = decoder.decode((await reader.read()).value);
      expect(initial).toContain('"projectId":"project_events"');
      expect(initial).toContain('"logStart":45');
      service.startAgentTask("project_events", "实时事件任务");
      const update = decoder.decode((await reader.read()).value);
      expect(update).toContain("实时事件任务");
      await reader.cancel();
    } finally {
      controller.abort();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("reports frozen and missing task material updates instead of silent success", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-task-material-scope-api-"));
    directories.push(directory);
    const file = join(directory, "state.json");
    const store = new StateStore(file);
    const state = emptyState(); state.projects = [eventProject()]; store.write(state);
    const service = new ProjectService(store);
    const baseUrl = await startServer(service);
    const task = service.startAgentTask("project_events", "冻结素材测试", [])!.tasks[0];
    const update = (projectId: string, taskId: string) => fetch(`${baseUrl}/api/projects/${projectId}/agent/tasks/${taskId}/materials`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ materialIds: [] }) });
    expect((await update("project_events", task.id)).status).toBe(200);
    for (const status of ["running", "awaiting-review", "done", "failed", "cancelled", "interrupted"] as const) {
      task.status = status;
      const before = structuredClone(service.agentStatus("project_events"));
      const disk = readFileSync(file, "utf8");
      const response = await update("project_events", task.id);
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual(expect.objectContaining({ code: "AGENT_TASK_MATERIALS_FROZEN" }));
      expect(service.agentStatus("project_events")).toEqual(before);
      expect(readFileSync(file, "utf8")).toBe(disk);
    }
    expect((await update("project_events", "missing-task")).status).toBe(404);
    expect((await update("missing-project", task.id)).status).toBe(404);
  });

  it("uploads, previews and deletes a project material with multipart form data", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-material-api-"));
    const file = join(directory, "state.json");
    const previousMaterialDir = process.env.SPECPILOT_MATERIAL_DIR;
    process.env.SPECPILOT_MATERIAL_DIR = join(directory, "materials");
    try {
      const store = new StateStore(file);
      const state = emptyState(); state.projects = [eventProject()]; store.write(state);
      const service = new ProjectService(store);
      const baseUrl = await startServer(service);
      const form = new FormData();
      form.append("type", "document");
      form.append("purpose", "reference");
      form.append("sourceKind", "document");
      form.append("file", new Blob(["material content"], { type: "text/plain" }), "notes.txt");
      const uploadResponse = await fetch(`${baseUrl}/api/projects/project_events/materials/upload`, { method: "POST", body: form });
      const project = await uploadResponse.json() as Project;
      const material = project.materials.at(-1)!;
      expect(uploadResponse.status).toBe(201);
      expect(material.name).toBe("notes.txt");
      expect(material.content).toBe("material content");
      expect(material).toEqual(expect.objectContaining({ purpose: "reference", sourceKind: "document" }));
      const linkResponse = await fetch(`${baseUrl}/api/projects/project_events/materials`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "document", purpose: "reference", sourceKind: "link", sourceUrl: "https://example.com/reference", label: "参考页面", name: "参考页面", content: "https://example.com/reference", mimeType: "text/uri-list" }) });
      expect(linkResponse.status).toBe(201);
      expect((await linkResponse.json() as Project).materials.at(-1)).toEqual(expect.objectContaining({ purpose: "reference", sourceKind: "link", sourceUrl: "https://example.com/reference" }));
      const download = await fetch(`${baseUrl}/api/projects/project_events/materials/${material.id}/download?inline=1`);
      expect(download.headers.get("content-disposition")).toContain("inline");
      expect(await download.text()).toBe("material content");
      const secondForm = new FormData();
      secondForm.append("type", "document");
      secondForm.append("file", new Blob(["updated material"], { type: "text/plain" }), "notes.txt");
      const secondUpload = await fetch(`${baseUrl}/api/projects/project_events/materials/upload`, { method: "POST", body: secondForm });
      expect((await secondUpload.json() as Project).materials.find((item) => item.id === material.id)?.purpose).toBe("reference");
      const versions = await (await fetch(`${baseUrl}/api/projects/project_events/materials/${material.id}/versions`)).json() as { versions: Array<{ version: number }> };
      expect(versions.versions.map((item) => item.version)).toEqual([2, 1]);
      expect(await (await fetch(`${baseUrl}/api/projects/project_events/materials/${material.id}/versions/1/download`)).text()).toBe("material content");
      const taskState = await (await fetch(`${baseUrl}/api/projects/project_events/agent/tasks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "引用素材任务", materialIds: [material.id] }) })).json() as { tasks: Array<{ id: string }> };
      const taskId = taskState.tasks[0].id;
      service.captureAgentTaskMaterials("project_events", taskId);
      expect(await (await fetch(`${baseUrl}/api/projects/project_events/agent/tasks/${taskId}/materials/${material.id}/download`)).text()).toBe("updated material");
      const storage = await (await fetch(`${baseUrl}/api/projects/project_events/materials/storage`)).json() as { historyVersions: number; taskSnapshots: number; storedFiles: number; totalBytes: number };
      expect(storage).toEqual(expect.objectContaining({ historyVersions: 1, taskSnapshots: 1, storedFiles: 2 }));
      expect(storage.totalBytes).toBeGreaterThan(0);
      const comparison = await (await fetch(`${baseUrl}/api/projects/project_events/materials/${material.id}/compare?from=1&to=2`)).json() as { binary: boolean; diff: string };
      expect(comparison.binary).toBe(false);
      expect(comparison.diff).toContain("- material content");
      expect(comparison.diff).toContain("+ updated material");
      const restored = await (await fetch(`${baseUrl}/api/projects/project_events/materials/${material.id}/versions/1/restore`, { method: "POST" })).json() as { project: Project; versions: Array<{ version: number }> };
      expect(restored.project.materials[0].version).toBe(3);
      expect(restored.versions.map((item) => item.version)).toEqual([3, 2, 1]);
      expect(await (await fetch(`${baseUrl}/api/projects/project_events/materials/${material.id}/download`)).text()).toBe("material content");
      expect((await fetch(`${baseUrl}/api/projects/project_events/materials/${material.id}/versions/3`, { method: "DELETE" })).status).toBe(409);
      expect((await fetch(`${baseUrl}/api/projects/project_events/materials/${material.id}/versions/1`, { method: "DELETE" })).status).toBe(200);
      expect((await fetch(`${baseUrl}/api/projects/project_events/materials/${material.id}`, { method: "DELETE" })).status).toBe(409);
      expect((await fetch(`${baseUrl}/api/projects/project_events/materials/${material.id}?force=1`, { method: "DELETE" })).status).toBe(200);
      expect(await (await fetch(`${baseUrl}/api/projects/project_events/agent/tasks/${taskId}/materials/${material.id}/download`)).text()).toBe("updated material");
    } finally {
      if (previousMaterialDir === undefined) delete process.env.SPECPILOT_MATERIAL_DIR;
      else process.env.SPECPILOT_MATERIAL_DIR = previousMaterialDir;
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("creates workspace materials, links them to projects and blocks deletion while referenced", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-workspace-material-api-"));
    const previousMaterialDir = process.env.SPECPILOT_MATERIAL_DIR;
    process.env.SPECPILOT_MATERIAL_DIR = join(directory, "materials");
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState(); state.projects = [eventProject()]; store.write(state);
      const baseUrl = await startServer(new ProjectService(store));
      const createdResponse = await fetch(`${baseUrl}/api/materials`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "idea", purpose: "reference", sourceKind: "note", label: "益智游戏视觉方向", name: "益智游戏视觉方向.md", content: "明快、轻量、适合短局游戏", mimeType: "text/markdown" }) });
      const material = await createdResponse.json() as { id: string; version: number };
      expect(createdResponse.status).toBe(201);
      expect(material.version).toBe(1);

      const upload = new FormData();
      upload.append("type", "document"); upload.append("purpose", "constraint"); upload.append("sourceKind", "document");
      upload.append("file", new Blob(["shared requirement"], { type: "text/plain" }), "workspace-requirement.txt");
      const uploadResponse = await fetch(`${baseUrl}/api/materials/upload`, { method: "POST", body: upload });
      expect(uploadResponse.status).toBe(201);
      expect((await uploadResponse.json() as { name: string }).name).toBe("workspace-requirement.txt");

      const linkedResponse = await fetch(`${baseUrl}/api/projects/project_events/materials/${material.id}/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ purpose: "constraint" }) });
      expect(linkedResponse.status).toBe(201);
      expect((await linkedResponse.json() as Project).materials[0]).toEqual(expect.objectContaining({ workspaceMaterialId: material.id, purpose: "constraint" }));
      const references = await (await fetch(`${baseUrl}/api/materials/${material.id}/references`)).json() as { references: Array<{ id: string }> };
      expect(references.references).toEqual([expect.objectContaining({ id: "project_events" })]);
      const blocked = await fetch(`${baseUrl}/api/materials/${material.id}`, { method: "DELETE" });
      expect(blocked.status).toBe(409);
      expect(await blocked.json()).toEqual(expect.objectContaining({ code: "WORKSPACE_MATERIAL_IN_USE" }));
      expect((await fetch(`${baseUrl}/api/projects/project_events/materials/${material.id}`, { method: "DELETE" })).status).toBe(200);
      expect((await fetch(`${baseUrl}/api/materials/${material.id}`, { method: "DELETE" })).status).toBe(200);
    } finally {
      if (previousMaterialDir === undefined) delete process.env.SPECPILOT_MATERIAL_DIR;
      else process.env.SPECPILOT_MATERIAL_DIR = previousMaterialDir;
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("lists, downloads and links built-in official materials", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-official-material-api-"));
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState(); state.projects = [eventProject()]; store.write(state);
      const baseUrl = await startServer(new ProjectService(store));
      const catalogResponse = await fetch(`${baseUrl}/api/official-materials`);
      const catalog = await catalogResponse.json() as { materials: Array<{ id: string; category: string }> };
      expect(catalogResponse.status).toBe(200);
      expect(catalog.materials).toHaveLength(48);
      expect(catalog.materials.map((material) => material.id)).not.toContain("official_template_okr_operations");
      expect(catalog.materials.map((material) => material.id)).not.toContain("official_template_auth_portal");
      expect(catalog.materials.map((material) => material.id)).toContain("official_template_saas_dashboard");
      expect(catalog.materials.map((material) => material.id)).toContain("official_template_od_ai_chat_agent");
      expect(catalog.materials.map((material) => material.id)).toContain("official_template_od_ecommerce_flow");
      expect(catalog.materials.map((material) => material.id)).toContain("official_template_od_team_settings");
      expect(catalog.materials.map((material) => material.category)).toContain("ui-kit");
      expect(catalog.materials.map((material) => material.category)).not.toContain("asset-kit");
      expect(catalog.materials.map((material) => material.id)).not.toContain("official_component_controls");
      expect(catalog.materials.map((material) => material.id)).toContain("official_asset_night_orbit");
      expect(catalog.materials.map((material) => material.id)).toContain("official_icon_home");
      expect(catalog.materials.map((material) => material.id)).not.toContain("official_asset_candy_grid");
      expect(catalog.materials.map((material) => material.id)).not.toContain("official_icon_puzzle-restart");
      expect(catalog.materials.map((material) => material.id)).not.toContain("official_asset_pack_puzzle");
      expect(catalog.materials.map((material) => material.id)).not.toContain("official_asset_pack_icons");
      expect(catalog.materials.map((material) => material.id)).toContain("official_component_primary_button");
      expect(catalog.materials.map((material) => material.id)).toContain("official_component_choice_button");
      expect(catalog.materials.map((material) => material.id)).not.toContain("official_asset_level_map");
      expect(catalog.materials.map((material) => material.id)).not.toContain("official_asset_linear_icons");

      const materialId = "official_asset_pack_puzzle";
      const download = await fetch(`${baseUrl}/api/official-materials/${materialId}/download?inline=1`);
      expect(download.status).toBe(200);
      expect(download.headers.get("content-type")).toContain("image/svg+xml");
      expect(await download.text()).toContain("<svg");
      const backgroundAsset = await fetch(`${baseUrl}/api/official-materials/${materialId}/files/backgrounds/night-orbit/background.svg`);
      expect(backgroundAsset.status).toBe(200);
      expect(await backgroundAsset.text()).toContain("<svg");
      const compatiblePuzzleAsset = await fetch(`${baseUrl}/api/official-materials/official_asset_pack_puzzle/files/illustrations/puzzle-board/illustration.svg`);
      expect(compatiblePuzzleAsset.status).toBe(200);
      expect(await compatiblePuzzleAsset.text()).toContain("<svg");
      const tokens = await fetch(`${baseUrl}/api/official-materials/official_design_agentic/files/tokens.css`);
      expect(tokens.status).toBe(200);
      expect(await tokens.text()).toContain(":root");
      expect(tokens.headers.get("content-disposition")).toContain("inline");
      const templateHtml = await fetch(`${baseUrl}/api/official-materials/official_template_saas_dashboard/files/index.html?inline=1`);
      expect(templateHtml.headers.get("content-type")).toContain("text/html");
      expect(templateHtml.headers.get("content-disposition")).toContain("inline");
      expect(await templateHtml.text()).toContain('href="shell.css"');
      for (const stylesheet of ["shell.css"]) {
        const response = await fetch(`${baseUrl}/api/official-materials/official_template_saas_dashboard/files/${stylesheet}`);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toContain("text/css");
        expect(response.headers.get("content-disposition")).toContain("inline");
      }
      const templateStylesheet = await fetch(`${baseUrl}/api/official-materials/official_template_saas_dashboard/files/styles.css`);
      expect(templateStylesheet.headers.get("content-type")).toContain("text/css");
      expect(templateStylesheet.headers.get("content-disposition")).toContain("inline");
      const templateContract = await fetch(`${baseUrl}/api/official-materials/official_template_saas_dashboard/files/STARTER.md`);
      expect(templateContract.headers.get("content-disposition")).toContain("attachment");
      const templateDownload = await fetch(`${baseUrl}/api/official-materials/official_template_saas_dashboard/download`);
      expect(templateDownload.headers.get("content-disposition")).toContain("attachment");
      const component = await fetch(`${baseUrl}/api/official-materials/official_component_controls/files/components/button/component.html`);
      expect(component.status).toBe(200);
      expect(await component.text()).toContain("--component-primary");

      const linkedResponse = await fetch(`${baseUrl}/api/projects/project_events/official-materials/${materialId}/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ purpose: "asset", filePaths: ["backgrounds/night-orbit/background.svg"] }) });
      expect(linkedResponse.status).toBe(201);
      expect((await linkedResponse.json() as Project).materials[0]).toEqual(expect.objectContaining({ officialMaterialId: materialId, purpose: "asset" }));
      const selectedPackResponse = await fetch(`${baseUrl}/api/projects/project_events/official-materials/official_asset_pack_puzzle/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ purpose: "asset", filePaths: ["backgrounds/night-orbit/background.svg", "icons/refresh/icon.svg"] }) });
      expect(selectedPackResponse.status).toBe(201);
      expect((await selectedPackResponse.json() as Project).materials[0].officialFiles?.map((file) => file.path)).toEqual(["backgrounds/night-orbit/background.svg", "icons/refresh/icon.svg"]);
      expect((await fetch(`${baseUrl}/api/projects/project_events/official-materials/official_asset_pack_puzzle/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ purpose: "asset", filePaths: ["missing.svg"] }) })).status).toBe(404);
      await fetch(`${baseUrl}/api/projects/project_events/official-materials/official_design_agentic/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ purpose: "reference" }) });
      const projectTokens = await fetch(`${baseUrl}/api/projects/project_events/materials/official_design_agentic/files/tokens.css`);
      expect(projectTokens.status).toBe(200);
      expect(projectTokens.headers.get("content-type")).toContain("text/css");
      expect(await projectTokens.text()).toContain(":root");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("downloads and imports a versioned project backup as a new project", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-project-backup-api-"));
    const previousWorkspaceDir = process.env.SPECPILOT_PROJECT_WORKSPACE_DIR;
    process.env.SPECPILOT_PROJECT_WORKSPACE_DIR = join(directory, "workspaces");
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState(); state.projects = [eventProject()]; state.deliverables.project_events = [{ id: "prd", title: "需求文档", lines: ["备份内容"] }]; store.write(state);
      const baseUrl = await startServer(new ProjectService(store));
      const backupResponse = await fetch(`${baseUrl}/api/projects/project_events/backup`);
      expect(backupResponse.status).toBe(200);
      expect(backupResponse.headers.get("content-type")).toContain("application/json");
      expect(backupResponse.headers.get("content-disposition")).toContain(".specpilot-project.json");
      const backup = await backupResponse.json() as Record<string, unknown>;
      expect(backup).toEqual(expect.objectContaining({ format: "specpilot-project-backup", version: 1 }));

      const form = new FormData();
      form.append("backup", new Blob([JSON.stringify(backup)], { type: "application/json" }), "project.specpilot-project.json");
      const importedResponse = await fetch(`${baseUrl}/api/projects/import`, { method: "POST", body: form });
      expect(importedResponse.status).toBe(201);
      const imported = await importedResponse.json() as Project;
      expect(imported.id).not.toBe("project_events");
      expect(imported.name).toBe("事件测试项目（导入）");
      expect(imported.workspacePath).toBe(join(directory, "workspaces", imported.id));
      expect(imported.runtimeConfig?.workspacePath).toBe(imported.workspacePath);
      expect(existsSync(imported.workspacePath!)).toBe(true);

      const secondForm = new FormData();
      secondForm.append("backup", new Blob([JSON.stringify(backup)], { type: "application/json" }), "project.specpilot-project.json");
      const secondImported = await (await fetch(`${baseUrl}/api/projects/import`, { method: "POST", body: secondForm })).json() as Project;
      expect(secondImported.id).not.toBe(imported.id);
      expect(secondImported.name).toBe("事件测试项目（导入 2）");
      expect(secondImported.workspacePath).not.toBe(imported.workspacePath);

      const invalidForm = new FormData();
      invalidForm.append("backup", new Blob([JSON.stringify({ format: "other", version: 1 })], { type: "application/json" }), "invalid.json");
      const invalidResponse = await fetch(`${baseUrl}/api/projects/import`, { method: "POST", body: invalidForm });
      expect(invalidResponse.status).toBe(400);
      expect(await invalidResponse.json()).toEqual(expect.objectContaining({ code: "INVALID_PROJECT_BACKUP" }));
    } finally {
      if (previousWorkspaceDir === undefined) delete process.env.SPECPILOT_PROJECT_WORKSPACE_DIR;
      else process.env.SPECPILOT_PROJECT_WORKSPACE_DIR = previousWorkspaceDir;
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("creates real Agent tasks from an approved task package", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-task-package-api-"));
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState();
      state.projects = [eventProject()];
      state.deliverables.project_events = [
        { id: "prototype", title: "可运行原型", lines: ["真实 HTML 原型"], version: 3, status: "approved", artifact: { kind: "html", entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<!doctype html><html><body><main>approved prototype</main></body></html>" }], generatedAt: new Date().toISOString() } },
        { id: "task", title: "任务包", lines: ["实现开始页", "实现谜题页"], version: 1, status: "draft" }
      ];
      store.write(state);
      const service = new ProjectService(store);
      const baseUrl = await startServer(service);
      expect((await fetch(`${baseUrl}/api/projects/project_events/implementation/start`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ implementationTarget: "angular" }) })).status).toBe(400);
      expect((await fetch(`${baseUrl}/api/projects/project_events/implementation/start`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ implementationTarget: "react" }) })).status).toBe(409);
      expect((await fetch(`${baseUrl}/api/projects/project_events/deliverables/task/agent-tasks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status).toBe(409);
      expect((await fetch(`${baseUrl}/api/projects/project_events/deliverables/task/approve`, { method: "POST" })).status).toBe(200);
      expect((await fetch(`${baseUrl}/api/projects/project_events/deliverables/task/agent-tasks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ implementationTarget: "angular" }) })).status).toBe(400);
      const response = await fetch(`${baseUrl}/api/projects/project_events/deliverables/task/agent-tasks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ implementationTarget: "react" }) });
      const result = await response.json() as { createdTaskIds: string[]; state: { tasks: Array<{ sourceDeliverableId: string; sourcePrototypeVersion?: number; implementationTarget?: string; prototypeArtifact?: { entryPath: string }; acceptanceCriteria: string[] }> }; deliverable: { executionStatus: string; implementationTarget?: string } };
      expect(response.status).toBe(201);
      expect(result.createdTaskIds).toHaveLength(2);
      expect(result.state.tasks[0]).toEqual(expect.objectContaining({ sourceDeliverableId: "task", sourcePrototypeVersion: 3, implementationTarget: "react", prototypeArtifact: expect.objectContaining({ entryPath: "index.html" }), acceptanceCriteria: expect.arrayContaining(["实现开始页", "最终前端使用 React 实现"]) }));
      expect(result.deliverable.executionStatus).toBe("queued");
      expect(result.deliverable.implementationTarget).toBe("react");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("exposes a version-checked action to rebuild a stale task package", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-task-package-rebuild-api-"));
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState();
      state.projects = [eventProject()];
      state.deliverables.project_events = [
        { id: "prototype", title: "可运行原型", lines: ["真实 HTML 原型"], version: 4, status: "approved", artifact: { kind: "html", entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<!doctype html><html><body><main>approved prototype</main></body></html>" }], interactions: [{ id: "start", label: "开始", description: "开始", steps: [], expected: { selector: "main" } }], generatedAt: "now" } },
        { id: "task", title: "旧任务包", lines: ["旧任务"], version: 2, status: "approved" }
      ];
      store.write(state);
      const generatedTask = { id: "task", title: "当前原型任务包", lines: ["T01 当前原型｜上下文：读取 v4 交互契约｜验收：主流程可完成｜验证：运行测试和浏览器验收｜回滚：恢复本任务变更"] };
      const generate = vi.spyOn(generationProvider, "generateProjectDeliverables").mockResolvedValue([generatedTask] as any);
      const baseUrl = await startServer(new ProjectService(store));
      const stale = await fetch(`${baseUrl}/api/projects/project_events/deliverables/task/rebuild`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prototypeVersion: 3 }) });
      expect(stale.status).toBe(409);
      expect((await stale.json()) as { code: string }).toEqual(expect.objectContaining({ code: "PROTOTYPE_VERSION_CHANGED" }));
      const response = await fetch(`${baseUrl}/api/projects/project_events/deliverables/task/rebuild`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prototypeVersion: 4 }) });
      const result = await response.json() as { deliverable: { id: string; version: number; status: string }; previousVersion: number; prototypeVersion: number };
      expect(response.status).toBe(201);
      expect(result).toEqual(expect.objectContaining({ previousVersion: 2, prototypeVersion: 4 }));
      expect(result.deliverable).toEqual(expect.objectContaining({ id: "task", version: 3, status: "review" }));
      generate.mockRestore();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("supports deliverable comparison, restore, comments, return and handoff export", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-deliverable-review-api-"));
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState();
      state.projects = [eventProject()];
      state.deliverables.project_events = [{ id: "prd", title: "第一版 PRD", lines: ["定义核心玩法"], version: 1, status: "draft" }];
      state.agents.project_events = { projectId: "project_events", tasks: [{ id: "task_export", title: "实现关卡", agent: "Codex", status: "done", progress: 100, detail: "执行完成", validations: [{ kind: "build", command: "pnpm build", status: "passed", output: ["built"] }] }], timeline: [], logs: ["[12:00:00] INFO 构建完成"], tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: "v1", checkedAt: "12:00:00", canRollback: false } };
      state.revisions.project_events = [{ id: "revision_export", projectId: "project_events", request: "补充失败状态", affectedDeliverables: ["prd"], createdAt: "2026-09-01T00:30:00.000Z" }];
      state.reviews.project_events = { projectId: "project_events", checks: Object.fromEntries(PROJECT_REVIEW_ITEMS.map((item) => [item, true])), status: "approved", updatedAt: "2026-09-01T01:00:00.000Z" };
      store.write(state);
      const baseUrl = await startServer(new ProjectService(store));

      const updatedResponse = await fetch(`${baseUrl}/api/projects/project_events/deliverables/prd`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "第二版 PRD", lines: ["定义核心玩法", "补充失败状态"] }) });
      expect(updatedResponse.status).toBe(200);
      expect((await updatedResponse.json() as { version: number }).version).toBe(2);

      const comparison = await (await fetch(`${baseUrl}/api/projects/project_events/deliverables/prd/compare?from=1&to=2`)).json() as { diff: string };
      expect(comparison.diff).toContain("+ # 第二版 PRD");

      const commentResponse = await fetch(`${baseUrl}/api/projects/project_events/deliverables/prd/comments`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ body: "请确认关卡失败后的重试流程" }) });
      expect(commentResponse.status).toBe(201);
      const comments = await (await fetch(`${baseUrl}/api/projects/project_events/deliverables/prd/comments`)).json() as { comments: Array<{ body: string; version: number }> };
      expect(comments.comments).toEqual([expect.objectContaining({ body: "请确认关卡失败后的重试流程", version: 2 })]);

      const returned = await (await fetch(`${baseUrl}/api/projects/project_events/deliverables/prd/request-changes`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason: "失败状态还不完整" }) })).json() as { status: string; reviewReason: string };
      expect(returned).toEqual(expect.objectContaining({ status: "changes-requested", reviewReason: "失败状态还不完整" }));

      const restored = await (await fetch(`${baseUrl}/api/projects/project_events/deliverables/prd/versions/1/restore`, { method: "POST" })).json() as { deliverable: { version: number; title: string; status: string }; versions: Array<{ version: number }> };
      expect(restored.deliverable).toEqual(expect.objectContaining({ version: 3, title: "第一版 PRD", status: "review" }));
      expect(restored.versions.map((item) => item.version)).toEqual([3, 2, 1]);

      const exported = await fetch(`${baseUrl}/api/projects/project_events/export?format=markdown`);
      expect(exported.headers.get("content-type")).toContain("text/markdown");
      expect(exported.headers.get("content-disposition")).toContain("attachment");
      const exportedMarkdown = await exported.text();
      expect(exportedMarkdown).toContain("# 事件测试项目 · 完整交付包");
      expect(exportedMarkdown).toContain("## Agent 执行记录");
      expect(exportedMarkdown).toContain("构建：通过 · pnpm build");
      expect(exportedMarkdown).toContain("## 项目评审");
      expect(exportedMarkdown).toContain("补充失败状态");
      const exportedJson = await (await fetch(`${baseUrl}/api/projects/project_events/export?format=json`)).json() as { agent: { tasks: Array<{ title: string }> }; review: { status: string }; revisions: Array<{ request: string }> };
      expect(exportedJson.agent.tasks[0].title).toBe("实现关卡");
      expect(exportedJson.review.status).toBe("approved");
      expect(exportedJson.revisions[0].request).toBe("补充失败状态");
      expect((await fetch(`${baseUrl}/api/projects/project_events/export?format=pdf`)).status).toBe(400);
      expect((await fetch(`${baseUrl}/api/projects/project_events/export?format=docx`)).status).toBe(400);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("starts and stops a configured project runtime process through the API", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-runtime-api-"));
    const workspace = join(directory, "workspace");
    const command = join(directory, "start.sh");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(command, "#!/bin/sh\necho runtime-api-ready\nsleep 0.8\n", "utf8");
    chmodSync(command, 0o755);
    try {
      const store = new StateStore(join(directory, "state.json"));
      const state = emptyState();
      state.projects = [{ ...eventProject(), runtimeConfig: { ...eventProject().runtimeConfig!, workspacePath: workspace, startCommand: command, port: 47822 } }];
      store.write(state);
      const service = new ProjectService(store);
      const baseUrl = await startServer(service);
      const initial = await (await fetch(`${baseUrl}/api/projects/project_events/runtime/process`)).json() as { status: string; logs: string[] };
      expect(initial).toEqual({ status: "idle", logs: [] });
      const startedResponse = await fetch(`${baseUrl}/api/projects/project_events/runtime/start`, { method: "POST" });
      expect(startedResponse.status).toBe(202);
      expect(await startedResponse.json()).toEqual(expect.objectContaining({ status: "starting", url: "http://127.0.0.1:47822" }));
      let process: { status: string; logs: string[] } = initial;
      // The first stdout event can arrive late on macOS when the bridge is under load.
      for (let attempt = 0; attempt < 400; attempt += 1) {
        process = await (await fetch(`${baseUrl}/api/projects/project_events/runtime/process`)).json() as typeof process;
        if (process.logs.some((line) => line.includes("runtime-api-ready"))) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(process).toEqual(expect.objectContaining({ status: "running", logs: expect.arrayContaining([expect.stringContaining("runtime-api-ready")]) }));
      expect((await fetch(`${baseUrl}/api/projects/project_events/runtime/stop`, { method: "POST" })).status).toBe(200);
      for (let attempt = 0; attempt < 100; attempt += 1) {
        process = await (await fetch(`${baseUrl}/api/projects/project_events/runtime/process`)).json() as typeof process;
        if (process.status === "stopped") break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(process.status).toBe("stopped");
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it("runs a verification-only task through deterministic commands without a Provider", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-validation-api-"));
    const workspace = join(directory, "workspace");
    mkdirSync(workspace, { recursive: true });
    try {
      const store = new StateStore(join(directory, "state.json"));
      const project = eventProject();
      project.runtimeConfig = { ...project.runtimeConfig!, workspacePath: workspace, testCommand: "printf 'Tests: 2\\n'", buildCommand: "printf 'build ok\\n'" };
      const state = emptyState();
      state.projects = [project];
      store.write(state);
      const service = new ProjectService(store);
      const queued = service.startAgentTask("project_events", "执行验证", undefined, ["项目配置的测试和构建命令通过"]);
      const taskId = queued!.tasks[0].id;
      const baseUrl = await startServer(service);
      const response = await fetch(`${baseUrl}/api/projects/project_events/agent/tasks/${taskId}/validate`, { method: "POST" });
      expect(response.status).toBe(200);
      const result = await response.json() as { tasks: Array<{ id: string; status: string; verificationStatus: string; validations: Array<{ kind: string; status: string; acceptanceCriterionIds?: string[] }> }> };
      const task = result.tasks.find((item) => item.id === taskId)!;
      expect(task).toEqual(expect.objectContaining({ status: "done", verificationStatus: "passed" }));
      expect(task.validations).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "test", status: "passed", acceptanceCriterionIds: ["AC-01"] }),
        expect.objectContaining({ kind: "build", status: "passed", acceptanceCriterionIds: ["AC-01"] })
      ]));
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});
