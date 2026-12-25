// @vitest-environment node
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettings, Project } from "../domain/project/types";
import type { PlanningUpdate } from "../domain/project/planning-progress";
import { deliveryRequirementSources } from "../domain/project/acceptance-plan";
import { defaultSettings } from "../server/stateStore";
import { generateWithProvider, preservePlanningCandidateContinuity, seedMissingPlanningPrototypeBrief, normalizePlanningResult, prototypeBriefSchema } from "./providerRuntime";
import { mergePlanningDocumentUpdates } from "./provider-planning-correction";
import { planningRuntimeInstruction } from "./provider-prompts";
import { reviewProjectProposal } from "./provider-proposal-review";
import { planningRecommendationPreview } from "./provider-planning";
import { parseJson } from "./provider-json";

const servers: Server[] = [];
const roots: string[] = [];
beforeEach(() => { const root = mkdtempSync(join(tmpdir(), "specpilot-planning-feedback-")); roots.push(root); vi.stubEnv("SPECPILOT_PROTOTYPE_RUN_DIR", root); });
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
    server.closeAllConnections(); server.close(() => resolve());
  })));
  vi.unstubAllEnvs();
  roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true }));
});
function project(capability: "library" | "ui" = "library"): Project {
  return { id: "bounded-planning", name: "转换模块", type: "工具", summary: "调用转换并读取结果", scope: ["输入转换"], missing: ["实际部署环境待确认"], materials: [], createdAt: "2026-11-01", analysis: { projectKind: capability === "ui" ? "web-app" : "other", projectType: "工具", summary: "输入转换", coreLoop: ["转换输入"], users: ["调用方"], scope: ["输入转换"], missing: [], questions: [], confidence: 1, deliveryProfile: { capabilities: [capability], outOfScope: [], outcome: "delivery" }, source: { providerId: "test", providerName: "Test", createdAt: "2026-11-01" } } };
}
function payload(current = project(), marker = "CANDIDATE_ONLY", taskOnly = false) {
  const task = `T01 ${marker}转换模块｜上下文：读取输入输出接口和当前测试位置｜验收：转换输入得到对应结果且非法输入有明确错误｜验证：执行pnpm test核对输入与输出断言｜回滚：保留变更前源码并恢复本任务文件`;
  const group = (section: string, count: number) => Array.from({ length: count }, (_, index) => `【${section}】${marker}第${index + 1}项明确输入转换行为、调用契约、错误反馈、需求边界和可观察的模块验证结果。`);
  const documents = [
    { id: "prd", title: "需求", lines: [...group("目标与边界", 2), ...group("用户与权限", 2), ...group("模块与字段", 3), ...group("流程与状态", 2), ...group("验收标准", 2), ...group("待确认", 1)] },
    { id: "technical", title: "方案", lines: [...group("架构与边界", 2), ...group("接口与数据", 3), ...group("权限与集成", 2), ...group("验证与风险", 2)] },
    { id: "plan", title: "计划", lines: [...group("阶段与依赖", 3), ...group("交付与验证", 2), ...group("风险与回滚", 2)] },
    { id: "prototype", title: "原型", lines: [...group("页面与流程", 2), ...group("交互与状态", 2)] }
  ];
  const hasUi = current.analysis.deliveryProfile!.capabilities.includes("ui");
  const projectDocuments = hasUi ? documents : documents.filter(item => item.id !== "prototype");
  return { deliverables: [...(taskOnly ? [] : projectDocuments), { id: "task", title: "任务", lines: [task], acceptanceEvidenceMatrix: [{ criterion: task, evidenceKinds: ["test"] }] }], ...(hasUi && !taskOnly ? { prototypeBrief: { version: 1 as const, productType: "web-app" as const, audience: ["调用方"], goal: "调用转换并读取结果", pageMap: [{ id: "main", title: "转换工作区", purpose: "执行转换", route: "index.html" }], states: [], visualDirection: { principles: ["任务优先"], palette: ["中性"], typography: ["易读"], layout: ["工作面"], components: ["按钮", "结果"] }, acceptanceCriteria: ["读取结果"] } } : {}), acceptancePlan: {
    prototypeRequirements: hasUi ? [{ id: "convert", label: "转换输入并读取结果" }] : [], journeyRequirementIds: [],
    assignments: deliveryRequirementSources(current).map(source => ({ sourceId: source.id, prototypeRequirementIds: hasUi ? ["convert"] : [], ...(!hasUi ? { prototypeExclusionReason: "由真实模块调用与输出断言验收，无页面原型" } : {}), implementation: [{ taskId: "T01", evidenceKinds: ["test"] }] }))
  } };
}
async function model(outputs: unknown[], onRequest?: (index: number) => void) {
  const requests: Array<{ messages: Array<{ content?: unknown }>; tools?: unknown; model?: string }> = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", chunk => chunks.push(chunk));
    request.on("end", () => {
      requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      const index = requests.length - 1;
      onRequest?.(index);
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ choices: [{ message: { content: typeof outputs[index] === "string" ? outputs[index] : JSON.stringify(outputs[Math.min(index, outputs.length - 1)]) } }] }));
    });
  });
  servers.push(server); server.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  const settings: AppSettings = { ...structuredClone(defaultSettings), modelEndpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/chat/completions`, modelName: "fixture", defaultProviderId: "embedded", agentProfiles: [{ id: "embedded", name: "HTTP fixture", kind: "model", enabled: true, capabilities: ["analysis", "planning", "implementation", "testing"] }], agentRouting: { thinking: { providerId: "embedded" }, execution: { providerId: "embedded" }, review: { providerId: "embedded" } } };
  return { requests, settings, prompt: (index: number) => JSON.stringify(requests[index].messages) };
}
function breakOwnership(value: ReturnType<typeof payload>) { value.acceptancePlan.assignments.pop(); }
function makeShallow(value: ReturnType<typeof payload>) { value.deliverables.find(item => item.id === "prd")!.lines = ["尚未展开的章节"]; }

function semanticPayload() {
  const value = payload();
  value.deliverables.find(item => item.id === "prd")!.lines.push("【目标与边界】推荐转换器按纯函数方式处理输入与输出，以隔离存储依赖并保持边界清楚。", "【流程与状态】调用方提交输入后开始转换，转换器输出结果，输入错误时保留原输入以供修改重试。");
  value.deliverables.find(item => item.id === "technical")!.lines.push("【架构与边界】建议采用转换器和转换契约，输入原始文本并输出转换结果，错误单独返回。");
  value.deliverables.find(item => item.id === "plan")!.lines.unshift("【阶段与依赖】首个里程碑是完成转换工作面，验证正常输入、输出及非法输入的错误反馈。");
  return { ...value, masterPlan: {
    recommendation: "推荐转换器", rationale: ["隔离依赖"], scope: { included: ["转换"], excluded: [] },
    decisions: [{ area: "架构", choice: "纯函数", reason: "易测试", alternatives: [] }],
    modules: [{ name: "转换器", responsibility: "转换输入", inputs: ["文本"], outputs: ["结果"], boundary: "不持久化" }],
    contracts: [{ name: "转换契约", input: "文本", output: "结果", errors: ["空输入"] }],
    flow: [{ step: 1, actor: "调用方", action: "提交输入", result: "开始转换", failure: "保留输入" }, { step: 2, actor: "转换器", action: "输出结果", result: "得到结果", failure: "保留输入" }],
    failureRecovery: ["保留输入"], milestone: { goal: "完成转换工作面", proof: "调用测试", checks: ["输入输出"] }, facts: ["需要转换"], assumptions: []
  } };
}

describe("one correction for planning schema and document quality", () => {
  it("accepts substantive combined verification headings in one HTTP call", async () => {
    const value = semanticPayload();
    value.deliverables.find(item => item.id === "technical")!.lines = value.deliverables.find(item => item.id === "technical")!.lines.map(line => line.replace("【验证与风险】", "【预算与验证风险】"));
    const fixture = await model([value]);
    const updates: PlanningUpdate[] = [];
    const result = await generateWithProvider(project(), fixture.settings, undefined, undefined, undefined, undefined, { onPlanningProgress: item => updates.push(item) });
    expect(updates).toEqual([{ stage: "preparing" }, { stage: "writing" }, { stage: "checking" }]);
    expect(fixture.requests).toHaveLength(1);
    expect(result.find(item => item.id === "technical")!.lines).toEqual(value.deliverables.find(item => item.id === "technical")!.lines);
  });

  it("uses public configured models without leaking secrets or assigning an API default to CLI", () => {
    const settings = { ...structuredClone(defaultSettings), modelName: "api-only-model", modelApiKey: "private-key-marker", modelEndpoint: "https://private-endpoint.invalid", agentProfiles: [
      { id: "codex", name: "Codex", kind: "cli", enabled: true, command: "private-command-marker", apiKey: "profile-secret-marker", capabilities: ["planning"] },
      { id: "embedded", name: "API", kind: "model", enabled: true, capabilities: ["planning"] }
    ], agentRouting: { thinking: { providerId: "codex", model: "configured-planner" }, execution: { providerId: "codex", model: "configured-writer" }, review: { providerId: "", model: "" } } } as AppSettings;
    const prompt = planningRuntimeInstruction(settings, { ...settings.agentProfiles[0], routeRole: "thinking", routeReason: "configured", model: "configured-planner" });
    expect(prompt).toContain('"requestedModel":"configured-planner"');
    expect(prompt).toContain('"modelOverride":"configured-writer"');
    expect(prompt).toContain('"providerId":"codex","kind":"cli","model":null,"modelMode":"agent-default"');
    for (const secret of ["private-key-marker", "private-endpoint.invalid", "private-command-marker", "profile-secret-marker"]) expect(prompt).not.toContain(secret);
    const inherited = planningRuntimeInstruction(settings, { ...settings.agentProfiles[0], routeRole: "thinking", routeReason: "default" });
    expect(inherited).toContain('"requestedModel":null,"modelMode":"agent-default"');
  });

  it("carries real directory reads through the HTTP provider into plan-only documents", async () => {
    const directory = mkdtempSync(join(tmpdir(), "planning-input-")); roots.push(directory);
    const guide = "SOURCE_FACT: input conversion is a pure function\n[contract](a/b/c/d/e/contract.md)";
    writeFileSync(join(directory, "README.md"), guide);
    mkdirSync(join(directory, "a/b/c/d/e"), { recursive: true });
    writeFileSync(join(directory, "a/b/c/d/e/contract.md"), "LINKED_CONTRACT: invalid input returns a typed error");
    const current = project(); current.sourceIdea = `参考 ${directory} 只规划转换模块`;
    current.analysis.deliveryProfile!.outcome = "plan";
    const value = semanticPayload(); value.deliverables = value.deliverables.filter(item => item.id !== "task");
    value.acceptancePlan.assignments = value.acceptancePlan.assignments.map(item => ({ ...item, implementation: [], implementationDeferredReason: "本轮只给方案，实施留待后续确认" }));
    const fixture = await model([
      { action: "read", reason: "读取现有说明", fileIds: ["file-1"] },
      { action: "read", reason: "核实索引指向的契约", fileIds: ["file-2"] },
      { action: "plan", reason: "已核实关键接口", basis: "existing", masterPlan: { ...value.masterPlan, flow: value.masterPlan.flow.map(step => ({ ...step, step: String(step.step) })) }, evidenceIds: ["file-1", "file-2"], gaps: [] }, value
    ]);
    fixture.settings.agentRouting.thinking.model = "configured-planner";
    fixture.settings.agentRouting.execution.model = "configured-writer";
    const updates: PlanningUpdate[] = [];
    const result = await generateWithProvider(current, fixture.settings, undefined, undefined, undefined, undefined, { onPlanningProgress: item => updates.push(item) });
    expect(updates.map(item => item.stage)).toEqual(["preparing", "deciding", "reading", "reading", "deciding", "reading", "reading", "deciding", "writing", "checking"]);
    expect(updates.filter(item => item.detail).map(item => item.detail)).toEqual(["累计已读取 1 份参考文件", "累计已读取 2 份参考文件"]);
    expect(updates.filter(item => item.preview)).toEqual([{ stage: "writing", preview: value.masterPlan.recommendation }]);
    expect(JSON.stringify(updates)).not.toMatch(/README|LINKED_CONTRACT|SOURCE_FACT|file-1/);
    expect(fixture.requests.every(request => request.model === "configured-planner")).toBe(true);
    for (let i = 0; i < fixture.requests.length; i++) {
      expect(fixture.prompt(i)).toContain("configured-planner");
      expect(fixture.prompt(i)).toContain("configured-writer");
    }
    expect(result.map(item => item.id)).toEqual(["prd", "technical", "plan"]);
    expect(fixture.requests).toHaveLength(4);
    expect(fixture.prompt(0)).not.toContain("SOURCE_FACT");
    expect(fixture.prompt(1)).toContain("SOURCE_FACT");
    expect(fixture.prompt(2)).toContain("SOURCE_FACT");
    expect(fixture.prompt(1)).not.toContain("LINKED_CONTRACT");
    expect(fixture.prompt(2)).toContain("LINKED_CONTRACT");
    expect(fixture.prompt(3)).toContain("LINKED_CONTRACT");
    expect(fixture.prompt(3)).toContain("核心方案阶段已完成");
    expect(readFileSync(join(directory, "README.md"), "utf8")).toBe(guide);
  });

  it("preserves decision envelopes even when a contract embeds a deliverable-like JSON example", () => {
    const decision = { action: "plan", reason: "核心方案", basis: "new", masterPlan: { ...semanticPayload().masterPlan, contracts: [{ name: "example", input: '{"deliverables":[]}', output: "result", errors: [] }] }, evidenceIds: [], gaps: [] };
    expect(parseJson(JSON.stringify(decision))).toEqual(decision);
    expect(parseJson(JSON.stringify({ result: JSON.stringify(decision) }))).toEqual(decision);
  });

  it("forms the core plan before projecting documents and retains its decisions", async () => {
    const current = project(); current.sourceIdea = "规划输入转换模块并给出实施文档";
    const core = semanticPayload().masterPlan;
    const projected = semanticPayload();
    projected.masterPlan = { ...core, recommendation: "UNREQUESTED_REDESIGN" };
    const fixture = await model([{ action: "plan", reason: "已有输入契约足够，先形成核心方案", basis: "new", masterPlan: core, evidenceIds: [], gaps: [] }, projected]);
    const result = await generateWithProvider(current, fixture.settings);
    expect(result).toHaveLength(4);
    expect(fixture.requests).toHaveLength(2);
    expect(fixture.prompt(0)).toContain("项目规划的准备子阶段");
    expect(fixture.prompt(0)).not.toContain("验收归属 acceptancePlan 必须");
    expect(fixture.prompt(1)).toContain("核心方案阶段已完成");
    const discoveryDir = readdirSync(roots.at(-1)!, { recursive: true }).map(String).find(path => path.endsWith("PLANNING-DISCOVERY.json"))!;
    const saved = JSON.parse(readFileSync(join(roots.at(-1)!, discoveryDir), "utf8"));
    expect(saved.status).toBe("planned"); expect(saved.masterPlan).toEqual(core);
  });

  it("does not render documents when the next action requires missing user input", async () => {
    const current = project(); current.sourceIdea = "沿用现有接口，但是接口版本尚未确定";
    const fixture = await model([{ action: "ask", reason: "两个接口版本互不兼容", questions: ["需要兼容哪个版本？"] }]);
    const updates: PlanningUpdate[] = [];
    await expect(generateWithProvider(current, fixture.settings, undefined, undefined, undefined, undefined, { onPlanningProgress: item => updates.push(item) })).rejects.toMatchObject({ code: "PLANNING_INPUT_REQUIRED", workspace: expect.any(String) });
    expect(updates).toEqual([{ stage: "preparing" }, { stage: "deciding" }]);
    expect(fixture.requests).toHaveLength(1);
  });

  it("cancels between core planning and rendering without a late document request", async () => {
    const current = project(); current.sourceIdea = "规划输入转换";
    const controller = new AbortController();
    const fixture = await model([{ action: "plan", reason: "可以规划", basis: "new", masterPlan: semanticPayload().masterPlan, evidenceIds: [], gaps: [] }], () => controller.abort());
    await expect(generateWithProvider(current, fixture.settings, undefined, undefined, undefined, controller.signal)).rejects.toMatchObject({ code: "AGENT_CANCELLED" });
    expect(fixture.requests).toHaveLength(1);
  });

  it("preserves document-update envelopes through CLI/model JSON extraction", () => {
    const response = { documentUpdates: [{ id: "prd", lines: ["【接口】示例：{\"id\":\"nested\",\"lines\":[\"data\"]}"] }] };
    expect(parseJson(JSON.stringify(response))).toEqual(response);
    expect(parseJson(`\`\`\`json\n${JSON.stringify(response)}\n\`\`\``)).toEqual(response);
    expect(parseJson(JSON.stringify({ result: JSON.stringify(response) }))).toEqual(response);
  });

  it("cancels the document patch without adopting a late result or issuing another call", async () => {
    const first = payload(); makeShallow(first);
    const controller = new AbortController();
    const fixture = await model([first, { documentUpdates: [{ id: "prd", lines: payload().deliverables[0].lines }] }], index => { if (index === 1) controller.abort(); });
    await expect(generateWithProvider(project(), fixture.settings, undefined, undefined, undefined, controller.signal)).rejects.toMatchObject({ code: "AGENT_CANCELLED" });
    expect(fixture.requests).toHaveLength(2);
  });
  it("rejects a semantically incomplete full correction after protocol repair", async () => {
    const first = semanticPayload(); breakOwnership(first);
    const second = semanticPayload();
    second.deliverables.find(item => item.id === "technical")!.lines = second.deliverables.find(item => item.id === "technical")!.lines.filter(line => !line.includes("转换契约"));
    const fixture = await model([first, second]);
    const updates: PlanningUpdate[] = [];
    await expect(generateWithProvider(project(), fixture.settings, undefined, undefined, undefined, undefined, { onPlanningProgress: item => updates.push(item) })).rejects.toMatchObject({ code: "DOCUMENT_QUALITY_INCOMPLETE", message: expect.stringContaining("转换契约"), workspace: expect.any(String) });
    expect(updates.map(item => item.stage)).toEqual(["preparing", "writing", "checking", "revising", "checking"]);
    expect(fixture.requests).toHaveLength(2);
  });

  it("only publishes a short prose recommendation from the verified core plan", () => {
    const preview = (text: string) => planningRecommendationPreview(text, value => value.replace("secret-fixture-value", "[已脱敏]"));
    expect(preview("采用有界转换模块。先生成可测试的契约。第三句留在成稿。")).toBe("采用有界转换模块。先生成可测试的契约。");
    expect(preview("推荐方案包含 secret-fixture-value")).toBeUndefined();
    expect(preview("读取 /private/project/input.txt 后运行命令。")).toBeUndefined();
    expect(preview('{"shell":"echo private"}')).toBeUndefined();
  });

  it("rechecks semantic defects after a document patch without a third call", async () => {
    const first = semanticPayload(); makeShallow(first);
    const repaired = semanticPayload().deliverables.find(item => item.id === "prd")!;
    const lines = repaired.lines.map(line => line.startsWith("【流程与状态】") ? "【流程与状态】流程由后续人员补充，目前仅说明项目成员和部署环境，暂不描述运行过程。" : line);
    const fixture = await model([first, { documentUpdates: [{ id: "prd", lines }] }]);
    await expect(generateWithProvider(project(), fixture.settings)).rejects.toMatchObject({ code: "DOCUMENT_QUALITY_INCOMPLETE", message: expect.stringContaining("核心流程") });
    expect(fixture.requests).toHaveLength(2);
  });

  it("merges document updates without touching tasks, canonical plan or frozen contracts", () => {
    const candidate = { ...semanticPayload(), prototypeBrief: { version: 2, snapshotId: "frozen" } };
    const before = structuredClone(candidate);
    const merged = mergePlanningDocumentUpdates(candidate, { documentUpdates: [{ id: "prd", lines: ["updated"] }] }, "evidence");
    expect(merged).toEqual({ ...candidate, deliverables: candidate.deliverables.map(item => item.id === "prd" ? { ...item, lines: ["updated"] } : item) });
    expect(candidate).toEqual(before);
  });

  it.each([
    { documentUpdates: [{ id: "task", lines: ["rewrite task"] }] },
    { documentUpdates: [{ id: "prd", lines: ["one"] }, { id: "prd", lines: ["two"] }] },
    { documentUpdates: [{ id: "prd", lines: [] }] },
    { documentUpdates: [{ id: "prd", lines: ["text"], title: "new title" }] },
    { documentUpdates: [{ id: "prd", lines: ["text"] }], acceptancePlan: {} },
    { documentUpdates: [{ id: "prd", lines: ["text"] }], masterPlan: {} },
    { deliverables: [] }
  ])("rejects out-of-contract document patches", response => {
    expect(() => mergePlanningDocumentUpdates(payload(), response, "evidence")).toThrow(expect.objectContaining({ code: "DOCUMENT_QUALITY_INCOMPLETE", workspace: "evidence" }));
  });
  it("preserves concise Markdown sections and contracts through real HTTP planning without a correction", async () => {
    const candidate = semanticPayload();
    const bodies = {
      prd: "# 一次转换如何结束\n\n推荐选用转换器。调用方提交输入后开始转换，转换器输出结果。",
      technical: '# 转换器实现\n\n建议采用纯函数，转换契约的调用如下。\n\n```json\n{"input":"示例","result":"转换结果"}\n```',
      plan: "# 第一次试跑\n\n1. 完成转换工作面。\n2. 验证正常输入和错误返回。"
    };
    for (const item of candidate.deliverables) {
      if (item.id in bodies) item.lines = [bodies[item.id as keyof typeof bodies]];
    }
    const fixture = await model([candidate]);
    const result = await generateWithProvider(project(), fixture.settings);
    expect(fixture.requests).toHaveLength(1);
    expect(result.find(item => item.id === "prd")!.lines).toEqual([bodies.prd]);
    expect(result.find(item => item.id === "technical")!.lines.join("\n")).toContain('"result":"转换结果"');
    expect(result.find(item => item.id === "task")!.acceptancePlan!.sources).toEqual(deliveryRequirementSources(project()));
  });
  it("passes a valid plan without another Provider request or invented prototype", async () => {
    const fixture = await model([payload()]);
    const result = await generateWithProvider(project(), fixture.settings);
    expect(fixture.requests).toHaveLength(1);
    expect(readdirSync(roots[0])).toEqual([]);
    expect(result.map(item => item.id)).toEqual(["prd", "technical", "plan", "task"]);
    expect(result.find(item => item.id === "task")!.acceptancePlan!.sources).toEqual(deliveryRequirementSources(project()));
  });
  it("repairs mixed defects against the complete current candidate and carries every computable error", async () => {
    const current = project(); const before = structuredClone(current);
    const first = payload(current); breakOwnership(first); makeShallow(first);
    const fixture = await model([first, payload(current, "CORRECTED")]);
    const result = await generateWithProvider(current, fixture.settings);
    expect(fixture.requests).toHaveLength(2);
    const prompt = fixture.prompt(1);
    expect(prompt).toContain("CANDIDATE_ONLY转换模块");
    expect(prompt).toContain("core-1-1"); expect(prompt).toContain("源需求缺少验收归属");
    expect(prompt).toContain("prd 缺少 Markdown 文档标题或可供审阅的正文");
    expect(prompt).toContain("journeyRequirementIds 与 journeyExclusionReason 二选一");
    expect(prompt).toContain("每个 assignment 的 prototypeRequirementIds 与 prototypeExclusionReason");
    expect(prompt).toContain("唯一一次");
    expect(result.find(item => item.id === "task")!.lines[0]).toContain("CORRECTED");
    expect(current).toEqual(before);
    expect(fixture.requests.every(request => !request.tools)).toBe(true);
  });
  it("explains mutually exclusive journey ownership before the sole planning correction", async () => {
    const first = payload(project(), "CONTRADICTORY_JOURNEY");
    const contradictoryPlan = first.acceptancePlan as { prototypeRequirements: Array<{ id: string; label: string }>; journeyRequirementIds: string[]; journeyExclusionReason?: string };
    contradictoryPlan.prototypeRequirements.push({ id: "convert-2", label: "核对转换结果" });
    contradictoryPlan.journeyRequirementIds = ["convert", "convert-2"];
    contradictoryPlan.journeyExclusionReason = "当前没有连续主流程";
    const fixture = await model([first, payload(project(), "JOURNEY_FIXED")]);
    const result = await generateWithProvider(project(), fixture.settings);
    expect(fixture.requests).toHaveLength(2);
    expect(fixture.prompt(1)).toContain("主流程与无主流程原因互斥");
    expect(fixture.prompt(1)).toContain("journeyRequirementIds 与 journeyExclusionReason 二选一");
    expect(result.find(item => item.id === "task")!.lines[0]).toContain("JOURNEY_FIXED");
  });
  it("requires a UI planning correction to preserve the complete prototype brief", async () => {
    const previous = { prototypeBrief: { version: 2, snapshotId: "frozen-brief", modules: [{ id: "m1" }] }, acceptancePlan: { marker: "old" } };
    const corrected = { acceptancePlan: { marker: "fixed" } };
    expect(preservePlanningCandidateContinuity(previous, corrected, "prototypeBrief")).toEqual({ ...corrected, prototypeBrief: previous.prototypeBrief });
    expect(preservePlanningCandidateContinuity(previous, { ...corrected, prototypeBrief: { version: 2, snapshotId: "new" } }, "prototypeBrief")).toEqual({ ...corrected, prototypeBrief: { version: 2, snapshotId: "new" } });
  });
  it("seeds only a missing UI Brief for the bounded correction", async () => {
    const ui = project("ui");
    const candidate = { deliverables: [], acceptancePlan: {} };
    const seeded = seedMissingPlanningPrototypeBrief(ui, candidate, true);
    expect(seeded.seeded).toBe(true);
    expect(seeded.candidate).toMatchObject({ prototypeBrief: { version: 1, pageMap: [{ route: "index.html" }] } });
    expect(seedMissingPlanningPrototypeBrief(ui, { ...candidate, prototypeBrief: { version: 1 } }, true)).toEqual({ candidate: { ...candidate, prototypeBrief: { version: 1 } }, seeded: false });
    expect(seedMissingPlanningPrototypeBrief(project("library"), candidate, false)).toEqual({ candidate, seeded: false });
  });
  it("normalizes the exact Provider ownership spelling without inventing mappings", async () => {
    const canonical = payload();
    const provider = structuredClone(canonical) as unknown as { acceptancePlan: { assignments: Array<Record<string, unknown>> } };
    for (const item of provider.acceptancePlan.assignments) {
      item.prototypeRequirementsIds = item.prototypeRequirementIds;
      delete item.prototypeRequirementIds;
    }
    const before = structuredClone(provider);
    const fixture = await model([provider]);
    const result = await generateWithProvider(project(), fixture.settings);
    expect(fixture.requests).toHaveLength(1);
    expect(result[0].acceptancePlan?.assignments).toEqual(canonical.acceptancePlan.assignments);
    expect(provider).toEqual(before);
    expect(result.some(item => item.artifact)).toBe(false);
  });
  it.each(["conflicting-keys", "unknown-source"])("keeps %s blocking after spelling normalization and one correction", async failure => {
    const provider = payload() as unknown as { acceptancePlan: { assignments: Array<Record<string, unknown>> } };
    const item = provider.acceptancePlan.assignments[0];
    item.prototypeRequirementsIds = ["different-requirement"];
    if (failure === "unknown-source") {
      delete item.prototypeRequirementIds;
      item.sourceId = "invented-source";
    }
    const fixture = await model([provider]);
    await expect(generateWithProvider(project(), fixture.settings)).rejects.toMatchObject({ code: "DELIVERABLES_INVALID" });
    expect(fixture.requests).toHaveLength(2);
    expect(fixture.prompt(1)).toContain(failure === "conflicting-keys" ? "prototypeRequirementsIds" : "invented-source");
  });
  it("keeps frozen artifact validation strict for an incomplete nested acceptance plan", () => {
    const candidate = payload(project("ui"));
    const brief = (normalizePlanningResult(candidate) as typeof candidate).prototypeBrief!;
    expect(prototypeBriefSchema.safeParse({ ...brief, acceptancePlan: { prototypeRequirements: [] } }).success).toBe(false);
  });
  it("requires a top-level plan even when the Brief contains a nested copy", async () => {
    const candidate = payload(project("ui"));
    const provider: Record<string, unknown> = { ...candidate, prototypeBrief: { ...candidate.prototypeBrief, acceptancePlan: candidate.acceptancePlan } };
    delete provider.acceptancePlan;
    const fixture = await model([provider]);
    await expect(generateWithProvider(project("ui"), fixture.settings)).rejects.toMatchObject({ code: "DELIVERABLES_INVALID" });
    expect(fixture.requests).toHaveLength(2);
    expect(fixture.prompt(1)).toContain("acceptancePlan: Required");
  });
  it("ends after the sole schema correction if the corrected document remains shallow", async () => {
    const first = payload(); breakOwnership(first);
    const second = payload(project(), "LATEST_CANDIDATE"); makeShallow(second);
    const fixture = await model([first, second, payload()]);
    await expect(generateWithProvider(project(), fixture.settings)).rejects.toMatchObject({ code: "DOCUMENT_QUALITY_INCOMPLETE" });
    expect(fixture.requests).toHaveLength(2);
  });
  it("keeps complete document-only context in its sole correction", async () => {
    const first = payload(); makeShallow(first);
    const repaired = payload(project(), "DEPTH_FIXED").deliverables.find(item => item.id === "prd")!;
    const fixture = await model([first, { documentUpdates: [{ id: "prd", lines: repaired.lines }] }]);
    const result = await generateWithProvider(project(), fixture.settings);
    expect(fixture.requests).toHaveLength(2);
    expect(fixture.prompt(1)).toContain("CANDIDATE_ONLY转换模块");
    expect(result.find(item => item.id === "prd")!.lines[0]).toContain("DEPTH_FIXED");
  });
  it("keeps ownership failure blocking after one correction without a third request", async () => {
    const invalid = payload(); breakOwnership(invalid);
    const fixture = await model([invalid]);
    await expect(generateWithProvider(project(), fixture.settings)).rejects.toMatchObject({ code: "DELIVERABLES_INVALID" });
    expect(fixture.requests).toHaveLength(2);
  });
  it("repairs omitted implementation fields using actual source IDs even when assignments are reordered", async () => {
    const current = project();
    const first = payload(current, "MISSING_IMPLEMENTATION", true);
    const source = deliveryRequirementSources(current)[0];
    const assignments = first.acceptancePlan.assignments as Array<Record<string, unknown>>;
    delete assignments[0].implementation;
    assignments.reverse();
    const before = structuredClone(first);
    const fixture = await model([first, payload(current, "OWNERSHIP_FIXED", true)]);
    const result = await generateWithProvider(current, fixture.settings, undefined, undefined, undefined, undefined, { taskOnly: true });
    const prompt = fixture.prompt(1);
    expect(fixture.requests).toHaveLength(2);
    expect(prompt).toContain(`${source.id}「${source.label}」=> 缺少 implementation`);
    expect(prompt).toContain("候选任务ID=[T01]");
    expect(prompt).toContain("不得省略 implementation 字段");
    expect(prompt).toContain("implementation:[]");
    expect(first).toEqual(before);
    expect(result[0].acceptancePlan?.assignments.every(item => item.implementation.length === 1)).toBe(true);
    expect(result[0].lines[0]).toContain("OWNERSHIP_FIXED");
  });
  it("rejects a missing implementation after the sole correction without inventing a task mapping", async () => {
    const current = project();
    const invalid = payload(current, "STILL_MISSING", true);
    delete (invalid.acceptancePlan.assignments[0] as Record<string, unknown>).implementation;
    const fixture = await model([invalid]);
    await expect(generateWithProvider(current, fixture.settings, undefined, undefined, undefined, undefined, { taskOnly: true }))
      .rejects.toMatchObject({ code: "DELIVERABLES_INVALID" });
    expect(fixture.requests).toHaveLength(2);
    expect(invalid.acceptancePlan.assignments[0]).not.toHaveProperty("implementation");
  });
  it.each(["library", "ui"] as const)("rebuilds a %s task package with candidate continuity and no prototype execution", async capability => {
    const current = project(capability); const first = payload(current, "TASK_ONLY_CANARY", true); breakOwnership(first);
    const fixture = await model([first, payload(current, "TASK_FIXED", true)]);
    const result = await generateWithProvider(current, fixture.settings, undefined, undefined, undefined, undefined, { taskOnly: true });
    expect(fixture.requests).toHaveLength(2); expect(fixture.prompt(1)).toContain("TASK_ONLY_CANARY");
    expect(result.map(item => item.id)).toEqual(["task"]);
    expect(result[0].lines[0]).toContain("TASK_FIXED"); expect(result[0].artifact).toBeUndefined();
  });
  it.each(["corrected", "still-invalid"] as const)("uses exact source/proof gaps and retains original replay payloads (%s)", async outcome => {
    const current = project("ui");
    current.scope = ["单项转换", "输入到结果的完整路线"];
    current.analysis.coreLoop = ["准备输入 → 转换 → 读取结果"];
    const base = payload(current, "PROOF_CANARY", true);
    const requirements = [{ id: "prepare", label: "准备输入" }, { id: "convert", label: "转换输入" }, { id: "read", label: "读取新结果" }, { id: "route", label: "完整处理路径", proof: "primary-journey" as const }];
    const initial = { ...base, acceptancePlan: { ...base.acceptancePlan, prototypeRequirements: requirements, journeyRequirementIds: ["prepare", "convert", "read"], assignments: base.acceptancePlan.assignments.map(item => ({ ...item, prototypeRequirementIds: item.sourceId === "scope-2" ? ["route"] : item.sourceId === "scope-1" || item.sourceId === "core-1-2" ? ["convert"] : item.sourceId === "core-1-1" ? ["prepare"] : ["read"] })) } };
    const corrected = structuredClone(initial);
    if (outcome === "corrected") corrected.acceptancePlan.assignments.find(item => item.sourceId === "scope-2")!.prototypeRequirementIds = ["prepare", "convert", "read", "route"];
    const fixture = await model([initial, corrected]);
    fixture.settings.modelApiKey = "PRIVATE_SETTINGS_CANARY";
    const locations: string[] = [];
    const run = generateWithProvider(current, fixture.settings, undefined, undefined, undefined, undefined, { taskOnly: true, onProgress: progress => { if (progress.workspace) locations.push(progress.workspace); } });
    if (outcome === "corrected") {
      const result = await run;
      expect(result[0].acceptancePlan?.assignments).toEqual(corrected.acceptancePlan.assignments);
    } else await expect(run).rejects.toMatchObject({ code: "DELIVERABLES_INVALID", workspace: expect.any(String), message: expect.stringContaining("scope-2") });
    expect(fixture.requests).toHaveLength(2);
    expect(locations).toHaveLength(1);
    const prompt = fixture.requests[1].messages.at(-1)!.content as string;
    expect(prompt).toContain('\"missingOperationIds\":[\"prepare\",\"convert\",\"read\"]');
    expect(prompt).toContain("输入到结果的完整路线");
    expect(prompt).toContain("局部操作源应去除不属于它的流程级proofId");
    expect(prompt).toContain("不得机械把全部操作塞给所有源");
    const workspace = locations[0];
    expect(JSON.parse(readFileSync(join(workspace, "PLANNING-RESPONSE.json"), "utf8"))).toEqual(initial);
    expect(JSON.parse(readFileSync(join(workspace, "PLANNING-CANDIDATE.json"), "utf8"))).toEqual(initial);
    expect(JSON.parse(readFileSync(join(workspace, "PLANNING-CORRECTION.json"), "utf8"))).toEqual(corrected);
    const errors = JSON.parse(readFileSync(join(workspace, "PLANNING-ERRORS.json"), "utf8"));
    expect(errors.initial.protocol[0].message).toContain("缺少操作=[prepare,convert,read]");
    expect(errors.corrected.protocol.length).toBe(outcome === "corrected" ? 0 : 1);
    expect(readdirSync(workspace)).not.toContain("artifact");
    for (const path of readdirSync(workspace)) expect(readFileSync(join(workspace, path), "utf8")).not.toContain("PRIVATE_SETTINGS_CANARY");
  });

  it("ends cancellation during the only correction without requesting again", async () => {
    const invalid = payload(); breakOwnership(invalid);
    const controller = new AbortController();
    const fixture = await model([invalid], index => { if (index === 1) controller.abort(); });
    await expect(generateWithProvider(project(), fixture.settings, undefined, undefined, undefined, controller.signal)).rejects.toMatchObject({ code: "AGENT_CANCELLED" });
    expect(fixture.requests).toHaveLength(2);
  });
});


describe("direct Markdown proposal via the configured planning provider", () => {
  function proposal() {
    const current = project();
    current.analysis.deliveryProfile = { capabilities: ["library"], outOfScope: [], outcome: "plan", planningDepth: "proposal" };
    return current;
  }
  const markdown = "# 数据转换方案\n\n用以下样本验证。\n\n| 输入 | 结果 |\n| --- | --- |\n| 1 | 2 |\n\n    保留缩进\n";

  it("writes the full literal Markdown in one request with scoped reference bodies and user decisions", async () => {
    const directory = mkdtempSync(join(tmpdir(), "proposal-evidence-")); roots.push(directory);
    writeFileSync(join(directory, "README.md"), "READ_FACT: conversion preserves input");
    writeFileSync(join(directory, ".env"), "PRIVATE_REFERENCE_MARKER");
    const current = proposal();
    current.sourceIdea = `请参考 ${directory} 的示例`;
    current.analysis.deliveryProfile!.clarification = { question: "何时发布？", answer: "试跑后由编辑确认" };
    current.analysis.deliveryProfile!.outOfScope = ["云存储"];
    current.materials = [{ type: "document", label: "附件", content: "MATERIAL_ONLY" }];
    const fullMarkdown = markdown + "按原始记录核对结果。\n".repeat(300);
    const fixture = await model([fullMarkdown]);
    fixture.settings.agentRouting.thinking.model = "configured-planner";
    fixture.settings.modelApiKey = "PRIVATE_API_MARKER";
    const stages: PlanningUpdate[] = [];
    const result = await generateWithProvider(current, fixture.settings, undefined, undefined, undefined, undefined, { onPlanningProgress: item => stages.push(item) });
    expect(fixture.requests).toHaveLength(1);
    expect(fixture.requests[0].model).toBe("configured-planner");
    expect(fixture.requests[0].tools).toBeUndefined();
    expect(stages.map(item => item.stage)).toEqual(["preparing", "reading", "writing"]);
    for (const marker of ["READ_FACT", "MATERIAL_ONLY", "试跑后由编辑确认", "云存储"]) expect(fixture.prompt(0)).toContain(marker);
    expect(fixture.prompt(0)).not.toMatch(/PRIVATE_REFERENCE_MARKER|PRIVATE_API_MARKER|masterPlan|acceptancePlan|严格返回有效 JSON|独立审阅/);
    expect(result.map(item => item.id)).toEqual(["prd"]);
    expect(result[0].lines).toEqual([fullMarkdown]);
    expect(result[0].source?.providerId).toBe("embedded");
    expect(result[0]).not.toHaveProperty("acceptancePlan");
  });

  it("accepts the native Codex final Markdown from one read-only exec in an isolated directory", async () => {
    const directory = mkdtempSync(join(tmpdir(), "proposal-cli-fixture-")); roots.push(directory);
    const reference = join(directory, "reference.md");
    writeFileSync(reference, "ON_DEMAND_EVIDENCE");
    const command = join(directory, "fixture.mjs");
    const log = join(directory, "calls.jsonl");
    writeFileSync(command, `#!${process.execPath}
import { appendFileSync, readFileSync } from "node:fs";
if (process.argv[2] === "exec") {
  let input = ""; for await (const part of process.stdin) input += part;
  const ctx = JSON.parse(input.split("项目上下文\\n").at(-1));
  const evidence = readFileSync(ctx.fileSources.files[0].snapshot,"utf8");
  appendFileSync(${JSON.stringify(log)}, JSON.stringify({args:process.argv.slice(2), cwd:process.cwd(), input, evidence}) + "\\n");
  for (const event of [{type:"turn.started"}, {type:"error",message:"Reconnecting... 1/5"}, {type:"item.completed",item:{type:"agent_message",text:${JSON.stringify(markdown)}}}, {type:"turn.completed"}]) console.log(JSON.stringify(event));
} else { console.log("fixture ready"); }`, { mode: 0o700 });
    const current = proposal(); current.sourceIdea = `需求原话：参考 ${reference}`;
    const settings = { ...structuredClone(defaultSettings), workspacePath: directory, defaultProviderId: "codex" as const,
      agentProfiles: [{ id: "codex" as const, name: "Codex Fixture", kind: "cli" as const, enabled: true, command, capabilities: ["planning" as const] }],
      agentRouting: {thinking:{providerId: "codex" as const, model:"fixture-model"}, execution:{providerId:"" as const}, review:{providerId:"" as const}} };
    const updates: PlanningUpdate[] = [];
    const [draft] = await generateWithProvider(current, settings, undefined, undefined, undefined, undefined, { onPlanningProgress: e => updates.push(e) });
    expect(updates.map(e => e.detail)).toEqual(expect.arrayContaining(["Agent 已开始处理方案请求", "模型连接中断，正在重连"]));
    const calls = readFileSync(log,"utf8").trim().split("\n").map(line => JSON.parse(line));
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toContain("read-only");
    expect(calls[0].cwd).not.toBe(directory);
    expect(calls[0].input).toContain("需求原话");
    expect(calls[0].input).not.toContain("ON_DEMAND_EVIDENCE");
    expect(calls[0].evidence).toBe("ON_DEMAND_EVIDENCE");
    expect(() => readdirSync(calls[0].cwd)).toThrow();
    expect(draft.lines).toEqual([markdown]);
  });

  it("revises the selected proposal version with a single call", async () => {
    const current = proposal();
    const baseline = { id: "prd" as const, title: "原稿", status: "draft" as const, lines: ["# ORIGINAL_V3"], version: 3, updatedAt: new Date().toISOString() };
    const fixture = await model([markdown]);
    const result = await generateWithProvider(current, fixture.settings, "增加试跑示例", undefined, [baseline], undefined, { revisionTarget: { deliverableId: "prd", version: 3 } });
    expect(fixture.requests).toHaveLength(1);
    for (const marker of ["增加试跑示例", "ORIGINAL_V3", "v3"]) expect(fixture.prompt(0)).toContain(marker);
    expect(result[0].lines).toEqual([markdown]);
  });

  it("expands the direct proposal with fresh ownership when detailed documents are requested", async () => {
    const current = proposal();
    const detailed = payload(current);
    detailed.deliverables = detailed.deliverables.filter(item => item.id !== "task");
    detailed.acceptancePlan.assignments = detailed.acceptancePlan.assignments.map(assignment => ({
      ...assignment, implementation: [], implementationDeferredReason: "本轮仅展开文档，实施任务另行确认"
    }));
    const fixture = await model([markdown, detailed]);
    const draft = await generateWithProvider(current, fixture.settings);
    current.analysis.deliveryProfile!.planningDepth = "detailed";
    const expanded = await generateWithProvider(current, fixture.settings, "展开技术与开发计划", undefined, draft);
    expect(fixture.requests).toHaveLength(2);
    const prompt = fixture.requests[1].messages.at(-1)!.content;
    const sources = deliveryRequirementSources(current);
    expect(prompt).toContain(JSON.stringify(draft.map(({id,title,lines}) => ({id,title,lines}))));
    expect(prompt).toContain(JSON.stringify(sources));
    expect(expanded.map(item => item.id)).toEqual(["prd", "technical", "plan"]);
    for (const item of expanded) expect(item.acceptancePlan).toEqual({ ...detailed.acceptancePlan, sources, taskBindings: [] });
  });

  it("propagates empty output and cancellation without issuing another request", async () => {
    const current = proposal();
    const empty = await model(["  "]);
    await expect(generateWithProvider(current, empty.settings)).rejects.toMatchObject({ code: "MODEL_EMPTY" });
    expect(empty.requests).toHaveLength(1);
    const controller = new AbortController();
    const abort = await model([markdown], () => controller.abort());
    await expect(generateWithProvider(current, abort.settings, undefined, undefined, undefined, controller.signal)).rejects.toMatchObject({code: "AGENT_CANCELLED"});
    expect(abort.requests).toHaveLength(1);
  });
});

describe("grounded proposal review when invoked separately", () => {
  const quote = "先从一个试点账号开始";
  const issue = { kind: "risk" as const, quote, problem: "切换途中仍可能提交新单", fix: "增加暂停入口" };
  const input = { project: project(), deliverables: [{ id: "prd" as const, lines: [quote] }], evidence: {} };
  it("retains grounded findings and requires evidence for each claimed resolution", async () => {
    await expect(reviewProjectProposal(input, async () => ({ verdict: "revise", issues: [issue] }))).resolves.toMatchObject({ issues: [issue] });
    const followUp = { ...input, previousIssues: [issue] };
    await expect(reviewProjectProposal(followUp, async () => ({ verdict: "pass", issues: [] }))).rejects.toMatchObject({ code: "PROPOSAL_REVIEW_INVALID" });
    await expect(reviewProjectProposal(followUp, async () => ({ verdict: "pass", issues: [], resolutions: [{ issueId:"R1", quote }] }))).resolves.toMatchObject({ verdict: "pass" });
    await expect(reviewProjectProposal(input, async () => ({ verdict: "revise", issues: [{ ...issue, quote: "虚假引文" }] }))).rejects.toMatchObject({ code: "PROPOSAL_REVIEW_INVALID" });
  });
});
