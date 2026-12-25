// @vitest-environment node
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project, PrototypeBrief, PrototypeInteraction } from "../domain/project/types";
import { buildPrototypeBriefSnapshot } from "../domain/project/prototypeBrief";
import { deliveryRequirementSources } from "../domain/project/acceptance-plan";
import { checkGeneratedPrototype } from "../server/prototypeGenerationCheck";
import { ProviderRuntimeError, prototypeExpectedSchema, prototypeStudioPrompt } from "./providerRuntime";
import { prototypeInteractionActionInstruction, prototypeQualityRepairPrompt, prototypeRepairAssertionRequirements, prototypeStateScenarioContract, prototypeStateScenarioInstruction, readAndRepairPrototype } from "./prototypeWorkspaceIO";

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));
const requirements = [{ id: "P_PREPARE", label: "准备输入并显示已接收的键" }, { id: "P_TRANSFORM", label: "执行转换并显示转换结果" }, { id: "P_FIND", label: "查找当前转换输出并显示完整业务键" }];
function frozenBrief(kind: "web-app" | "website" = "web-app", primaryProof = false) {
  const routeLabel = "桌面及手机完整输入转换查找路径";
  const project = { id: "repair-context", name: "转换工具", summary: "输入转换后查找结果", scope: [...requirements.map(item => item.label), "真实数据库写入与备份恢复", ...(primaryProof ? [routeLabel] : [])], missing: ["生产数据库地址待确认"], materials: [], analysis: { projectKind: kind, users: ["使用者"], coreLoop: requirements.map(item => item.label), questions: [] } } as unknown as Project;
  const sources = deliveryRequirementSources(project);
  const planned: PrototypeBrief = { version: 1, productType: kind, audience: ["使用者"], goal: project.summary, pageMap: [{ id: "main", title: "转换工作区", purpose: "准备转换并查找输出", route: "index.html" }], states: [{ id: "initial", label: "初始", description: "等待输入", required: false }], visualDirection: { principles: ["任务优先"], palette: ["中性"], typography: ["易读"], layout: ["工作面"], components: ["按钮", "结果"] }, acceptanceCriteria: ["按输入键找到本次输出"], acceptancePlan: {
    sources, prototypeRequirements: [...requirements, ...(primaryProof ? [{ id: "P_ROUTE", label: routeLabel, proof: "primary-journey" as const }] : [])], journeyRequirementIds: requirements.map(item => item.id),
    assignments: sources.map(source => ({ sourceId: source.id, prototypeRequirementIds: source.id === "scope-4" ? [] : source.label === routeLabel ? [...requirements.map(item => item.id), "P_ROUTE"] : [requirements.find(item => item.label === source.label)!.id], ...(source.id === "scope-4" ? { prototypeExclusionReason: "真实数据库与恢复在实施阶段验证，原型仅模拟界面行为" } : {}), implementation: [{ taskId: "T01", evidenceKinds: source.id === "scope-4" ? ["test", "database"] : ["test"] }] })),
    taskBindings: [{ taskId: "T01", criterion: "T01 实施转换工具及真实数据库验证" }]
  } };
  return buildPrototypeBriefSnapshot(project, planned, undefined, "2026-11-01T00:00:00.000Z");
}
const brokenJs = "document.querySelector('#prepare').onclick=()=>document.querySelector('#progress').textContent='已接收 KEY-31';document.querySelector('#transform').onclick=()=>document.querySelector('#progress').textContent='已转换 KEY-31';document.querySelector('#find').onclick=()=>document.querySelector('#output').textContent='尚无结果';";
function scenario(viewport: "desktop" | "mobile"): PrototypeInteraction {
  return { id: `pipeline-${viewport}`, label: `输入转换查找 ${viewport}`, description: "核对完整输出", requirementIds: requirements.map(item => item.id), moduleIds: ["module-main"], fileDependencies: ["index.html", "app.js"], viewports: [viewport], journey: { goal: "输入到查找输出", outcome: "取得 KEY-31 输出", checkpoints: requirements.map((item, index) => ({ requirementId: item.id, step: index + 1 })) }, steps: [{ action: "click", selector: "#prepare" }, { action: "click", selector: "#transform" }, { action: "assert", selector: "#progress", expected: { selector: "#progress", text: "已转换 KEY-31" } }], expected: { selector: "#output", text: "转换输出 KEY-31" } };
}
function fixture(brief = frozenBrief(), prefix = "specpilot-repair-semantics-") {
  const root = mkdtempSync(join(tmpdir(), prefix)); roots.push(root); mkdirSync(join(root, "artifact"));
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--accent:#145}@media(max-width:600px){main{padding:12px}}</style></head><body><main><h1>转换工作区</h1><button id="prepare">准备输入</button><button id="transform">执行转换</button><button id="find">查找输出</button><p id="progress">等待输入</p><p id="output">无输出</p>${"<section>核对输入与转换结果</section>".repeat(150)}</main><script src="app.js"></script></body></html>`;
  writeFileSync(join(root, "artifact/index.html"), html); writeFileSync(join(root, "artifact/app.js"), brokenJs);
  // A provider-editable copy must never override the platform's in-memory snapshot.
  writeFileSync(join(root, "artifact/specpilot-brief.json"), JSON.stringify({ ...brief, goal: "UNTRUSTED_CANDIDATE_GOAL" }));
  writeManifest(root, [scenario("desktop"), scenario("mobile")]);
  return root;
}
function writeManifest(root: string, interactions: PrototypeInteraction[]) {
  writeFileSync(join(root, "artifact/specpilot-interactions.json"), JSON.stringify({ contractVersion: 1, entryPath: "index.html", interactions }));
}
function repairContract(root: string) {
  writeManifest(root, (["desktop", "mobile"] as const).map(viewport => ({ ...scenario(viewport), steps: [
    { action: "click", selector: "#prepare", expected: { selector: "#progress", text: "已接收 KEY-31" } },
    { action: "click", selector: "#transform", expected: { selector: "#progress", text: "已转换 KEY-31" } },
    { action: "click", selector: "#find" }
  ] })));
}

function duplicatedStateFixture() {
  const brief = frozenBrief();
  brief.stateCoverage = "required";
  brief.states = [{ id: "initial", label: "初始", description: "等待输入", required: true }, { id: "loading", label: "加载", description: "异步处理输入", required: true }];
  const root = fixture(brief);
  const page = join(root, "artifact/index.html");
  writeFileSync(page, readFileSync(page, "utf8").replace("</main>", '<button id="load">检查输入</button><p id="loadStatus" data-prototype-state="initial">等待输入</p></main>'));
  const manifest = JSON.parse(readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8"));
  manifest.interactions.push(...["initial", "loading"].map(stateId => ({ id: `${stateId}-contract`, label: stateId, description: stateId, requirementIds: [requirements[0].id], moduleIds: ["module-main"], fileDependencies: ["index.html", "app.js"], stateId, steps: [], expected: { selector: "#loadStatus", text: "等待输入" } })));
  writeManifest(root, manifest.interactions);
  return { root, brief };
}

describe("single-pass repair requirement semantics", () => {
  it.each([true, false])("shares exact missing checkpoint feedback and frozen result evidence with local/host checks (valid=%s)", async valid => {
    const brief = frozenBrief(); const root = fixture(brief);
    const page = join(root, "artifact/index.html");
    writeFileSync(page, readFileSync(page, "utf8").replace("</main>", '<input id="recordKey" aria-label="业务标识"></main>'));
    const scenarios: PrototypeInteraction[] = (["desktop", "mobile"] as const).map(viewport => ({
      ...scenario(viewport),
      steps: [
        { action: "input", selector: "#recordKey", value: "REC-42" },
        { action: "click", selector: "#prepare", expected: { selector: "#progress", text: "已接收 REC-42" } },
        { action: "click", selector: "#transform", expected: { selector: "#progress", text: "已转换 REC-42" } },
        { action: "click", selector: "#find" }
      ],
      expected: { selector: "#output", text: "REC-42" },
      journey: { goal: "输入到转换查找", outcome: "找到本次业务标识", checkpoints: requirements.map((item, index) => ({ requirementId: item.id, step: index + 2 })) }
    }));
    const initial = structuredClone(scenarios);
    initial[1].journey!.checkpoints!.pop();
    writeManifest(root, initial);
    const repair = vi.fn(async (prompt: string) => {
      expect(prompt).toContain("冻结终态业务证据 assertionRequirements");
      expect(prompt).toContain("REC-42");
      const first = spawnSync(join(root, "check-prototype"), [], { cwd: root, encoding: "utf8", timeout: 30_000 });
      expect(first.status, first.stderr).toBe(1);
      const report = JSON.parse(first.stdout);
      expect(report.issues.join(" ")).toContain("缺少：P_FIND（查找当前转换输出并显示完整业务键）");
      expect(report.assertionRequirements).toEqual(prototypeRepairAssertionRequirements(scenarios));
      writeManifest(root, scenarios.map(item => ({ ...item, expected: { selector: "#output", text: valid ? "REC-42" : "REC-" } })));
      writeFileSync(join(root, "artifact/app.js"), `const key=()=>document.querySelector('#recordKey').value;document.querySelector('#prepare').onclick=()=>document.querySelector('#progress').textContent='已接收 '+key();document.querySelector('#transform').onclick=()=>document.querySelector('#progress').textContent='已转换 '+key();document.querySelector('#find').onclick=()=>document.querySelector('#output').textContent=${valid ? "key()" : "'REC-'"};`);
      const second = spawnSync(join(root, "check-prototype"), [], { cwd: root, encoding: "utf8", timeout: 30_000 });
      expect(second.status, second.stderr).toBe(valid ? 0 : 1);
      if (!valid) expect(JSON.parse(second.stdout).issues.join(" ")).toContain("局部修复削弱终态业务证据");
    });
    const browser = vi.fn(async artifact => (await checkGeneratedPrototype(artifact, { timeoutMs: 20_000 })).issues);
    const before = structuredClone(scenarios);
    const run = readAndRepairPrototype(root, repair, { brief, frozenInteractions: scenarios, checkRuntime: browser });
    if (valid) await expect(run).resolves.toMatchObject({ brief });
    else await expect(run).rejects.toMatchObject({ code: "PROTOTYPE_QUALITY_FAILED", message: expect.stringContaining("局部修复削弱终态业务证据") });
    expect(repair).toHaveBeenCalledTimes(1);
    expect(browser).toHaveBeenCalledTimes(valid ? 2 : 1);
    expect(scenarios).toEqual(before);
  }, 40_000);

  it("shares exact custom state IDs and operation semantics across generation and repair without assigning mappings", () => {
    const brief = frozenBrief("web-app", true);
    brief.states = [{ id: "custom-ready", label: "准备", description: "等待本次输入", required: true }];
    const before = structuredClone(brief);
    const protocol = prototypeStateScenarioContract(brief);
    expect(protocol.stateId.allowedValues).toEqual(["custom-ready"]);
    expect(protocol.requirementIds.operationRequirements).toEqual(requirements);
    expect(protocol.requirementIds.operationRequirements.map(item => item.id)).not.toContain("P_ROUTE");
    expect(protocol.requiredFields).toEqual(expect.arrayContaining(["stateId", "requirementIds", "steps", "expected", "fileDependencies"]));
    const instruction = prototypeStateScenarioInstruction(brief);
    const project = { id: "state-instructions", name: "转换工具", summary: brief.goal, type: "工具", scope: [], missing: [], materials: [], analysis: { projectKind: "web-app", coreLoop: requirements.map(item => item.label) } } as unknown as Project;
    expect(prototypeStudioPrompt(project, undefined, undefined, { brief })).toContain(instruction);
    expect(prototypeQualityRepairPrompt("状态不完整", { brief })).toContain(instruction);
    expect(brief).toEqual(before);
    expect(prototypeStateScenarioContract({ ...brief, version: 1 }).requirementIds.required).toBe(false);
  });

  it.each([true, false])("repairs six incomplete state objects in one pass and checks actual state behavior (valid=%s)", async valid => {
    const brief = frozenBrief();
    brief.stateCoverage = "required";
    brief.states = [
      { id: "ready", label: "初始", description: "输入为空时等待操作", required: true },
      { id: "busy", label: "加载", description: "提交输入后正在转换", required: true },
      { id: "no-results", label: "空结果", description: "按不存在的键查找", required: true },
      { id: "invalid-input", label: "错误", description: "未填写输入时提交", required: true },
      { id: "stored", label: "成功", description: "转换完成后显示本次输入", required: true },
      { id: "restricted", label: "受限", description: "只读角色禁用转换", required: true }
    ];
    const frozen = structuredClone(brief); const root = fixture(brief);
    const html = join(root, "artifact/index.html");
    writeFileSync(html, readFileSync(html, "utf8").replace("</main>", '<input id="recordKey" aria-label="输入键"><button id="startConversion">转换输入</button><input id="queryKey" aria-label="查询键"><button id="findByKey">查找记录</button><select id="stateRole" aria-label="角色"><option value="editor">编辑</option><option value="viewer">只读</option></select><p id="stateNotice">等待输入</p></main>'));
    const stateScenarios: PrototypeInteraction[] = brief.states.map(state => ({ id: `state-${state.id}`, label: state.label, description: state.description, stateId: state.id, requirementIds: [state.id === "no-results" ? "P_FIND" : state.id === "stored" || state.id === "restricted" ? "P_TRANSFORM" : "P_PREPARE"], moduleIds: [brief.modules[0].id], fileDependencies: ["index.html", "app.js"], viewports: ["desktop", "mobile"], steps: [], expected: { selector: "#stateNotice", text: "等待输入" } }));
    stateScenarios[1].steps = [{ action: "input", selector: "#recordKey", value: "KEY-42" }, { action: "click", selector: "#startConversion" }];
    stateScenarios[1].expected.text = "正在转换 KEY-42";
    stateScenarios[2].steps = [{ action: "input", selector: "#queryKey", value: "ABSENT" }, { action: "click", selector: "#findByKey" }];
    stateScenarios[2].expected.text = "无匹配记录 ABSENT";
    stateScenarios[3].steps = [{ action: "click", selector: "#startConversion" }];
    stateScenarios[3].expected.text = "请填写输入键";
    stateScenarios[4].steps = [{ action: "input", selector: "#recordKey", value: "KEY-42" }, { action: "click", selector: "#startConversion" }];
    stateScenarios[4].expected.text = "转换完成 KEY-42";
    stateScenarios[5].steps = [{ action: "select", selector: "#stateRole", value: "viewer" }];
    stateScenarios[5].expected = { selector: "#startConversion", attribute: { name: "disabled", value: "" } };
    const incomplete = stateScenarios.map(item => ({ ...item, stateId: undefined, requirementIds: [], steps: item.id === "state-busy" ? [] : item.steps }));
    writeManifest(root, [...[scenario("desktop"), scenario("mobile")], ...incomplete]);
    const before = readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8");
    const repair = vi.fn(async (prompt: string) => {
      const plan = JSON.parse(readFileSync(join(root, "REPAIR-PLAN.json"), "utf8"));
      const checked = spawnSync("/bin/sh", ["-c", plan.staticCheckCommand], { cwd: root, encoding: "utf8", timeout: 30_000 });
      expect(checked.status, checked.stderr).toBe(1);
      const report = JSON.parse(checked.stdout);
      expect(report.code).toBe("PROTOTYPE_ARTIFACT_INVALID");
      expect(report.stateScenarioProtocol).toEqual(prototypeStateScenarioContract(brief));
      const contract = JSON.parse(readFileSync(join(root, "QUALITY-REPAIR-CONTRACT.json"), "utf8"));
      expect(contract.stateScenarioProtocol).toEqual(report.stateScenarioProtocol);
      expect(contract.requiredStates.every((state: { interactionIds: string[] }) => state.interactionIds.length === 0)).toBe(true);
      expect(readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8")).toBe(before);
      expect(prompt).toContain(prototypeStateScenarioInstruction(brief));
      repairContract(root);
      const manifest = JSON.parse(readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8"));
      writeManifest(root, [...manifest.interactions, ...stateScenarios]);
      writeFileSync(join(root, "artifact/app.js"), brokenJs.replace("textContent='尚无结果'", "textContent='转换输出 KEY-31'") + `const notice=document.querySelector('#stateNotice');document.querySelector('#startConversion').onclick=()=>{const key=document.querySelector('#recordKey').value;if(!key){notice.textContent='请填写输入键';return}notice.textContent=${valid ? "'正在转换 '+key" : "'未开始转换'"};setTimeout(()=>notice.textContent='转换完成 '+key,800)};document.querySelector('#findByKey').onclick=()=>notice.textContent='无匹配记录 '+document.querySelector('#queryKey').value;document.querySelector('#stateRole').onchange=e=>{document.querySelector('#startConversion').disabled=e.target.value==='viewer';notice.textContent='只读角色'};`);
    });
    const browser = vi.fn(async artifact => (await checkGeneratedPrototype(artifact, { timeoutMs: 20_000 })).issues);
    const run = readAndRepairPrototype(root, repair, { brief, checkRuntime: browser });
    if (valid) {
      const result = await run;
      expect(result.interactions.filter(item => item.stateId).map(item => item.stateId)).toEqual(brief.states.map(state => state.id));
    } else await expect(run).rejects.toMatchObject({ code: "PROTOTYPE_RUNTIME_FAILED", message: expect.stringContaining("正在转换 KEY-42") });
    expect(repair).toHaveBeenCalledTimes(1);
    expect(browser).toHaveBeenCalledTimes(1);
    expect(brief).toEqual(frozen);
  }, 45_000);

  it.each([true, false])("binds primary-journey proof to the repaired real route in both viewports (behavior=%s)", async valid => {
    const brief = frozenBrief("web-app", true);
    const frozen = structuredClone(brief);
    const root = fixture(brief);
    writeManifest(root, [scenario("desktop"), scenario("mobile")].map(item => ({ ...item, requirementIds: [...item.requirementIds!, "P_ROUTE"] })));
    const repair = vi.fn(async (prompt: string) => {
      const contract = JSON.parse(readFileSync(join(root, "QUALITY-REPAIR-CONTRACT.json"), "utf8"));
      expect(contract.journeys[0].primaryJourneyRequirementIds).toEqual(["P_ROUTE"]);
      expect(contract.journeys[0].checkpoints.map((item: { requirementId: string }) => item.requirementId)).toEqual(requirements.map(item => item.id));
      expect(contract.journeys[0].missingCheckpointRequirementIds).not.toContain("P_ROUTE");
      expect(prompt).toContain("primary-journey proof 不分配 checkpoint");
      repairContract(root);
      const manifest = JSON.parse(readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8"));
      writeManifest(root, manifest.interactions.map((item: PrototypeInteraction) => ({ ...item, requirementIds: [...item.requirementIds!, "P_ROUTE"] })));
      if (valid) writeFileSync(join(root, "artifact/app.js"), brokenJs.replace("textContent='尚无结果'", "textContent='转换输出 KEY-31'"));
    });
    const browser = vi.fn(async artifact => (await checkGeneratedPrototype(artifact, { timeoutMs: 20_000 })).issues);
    const result = readAndRepairPrototype(root, repair, { brief, checkRuntime: browser });
    if (valid) await expect(result).resolves.toMatchObject({ brief });
    else await expect(result).rejects.toMatchObject({ code: "PROTOTYPE_RUNTIME_FAILED", message: expect.stringContaining("KEY-31") });
    expect(repair).toHaveBeenCalledTimes(1);
    expect(browser).toHaveBeenCalledTimes(2);
    expect(brief).toEqual(frozen);
  }, 30_000);

  it("runs a short static check from a long quoted Unicode path and another cwd without claiming browser acceptance", async () => {
    const brief = frozenBrief(); const root = fixture(brief, "specpilot repair '引号' $(not-a-command); " + "long-path-".repeat(12));
    const repair = vi.fn(async (prompt: string) => {
      const plan = JSON.parse(readFileSync(join(root, "REPAIR-PLAN.json"), "utf8"));
      expect(plan.staticCheckCommand).toBe("./check-prototype");
      expect(prompt).toContain(plan.staticCheckCommand);
      expect(prompt).toContain("沿用工具已有cwd");
      expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toContain("do not copy/retype an absolute workdir");
      expect(lstatSync(join(root, "check-prototype")).mode & 0o777).toBe(0o700);
      const before = readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8");
      const failed = spawnSync("/bin/sh", ["-c", plan.staticCheckCommand], { cwd: root, encoding: "utf8", timeout: 30_000 });
      expect(failed.status, failed.stderr).toBe(1);
      const failedReport = JSON.parse(readFileSync(join(root, "QUALITY-REPAIR-CHECK-RESULT.json"), "utf8"));
      expect(failedReport).toMatchObject({ passed: false, scope: "static-only", browserAcceptance: false });
      expect(failedReport.issues.join(" ")).toContain("缺少可核对的业务结果");
      expect(readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8")).toBe(before);
      repairContract(root);
      writeFileSync(join(root, "artifact/app.js"), brokenJs.replace("textContent='尚无结果'", "textContent='转换输出 KEY-31'"));
      const passed = spawnSync(join(root, "check-prototype"), [], { cwd: tmpdir(), encoding: "utf8", timeout: 30_000 });
      expect(passed.status, passed.stderr).toBe(0);
      expect(JSON.parse(passed.stdout)).toMatchObject({ passed: true, scope: "static-only", browserAcceptance: false });
    });
    const browser = vi.fn(async artifact => (await checkGeneratedPrototype(artifact, { timeoutMs: 20_000 })).issues);
    await expect(readAndRepairPrototype(root, repair, { brief, checkRuntime: browser })).resolves.toMatchObject({ brief });
    expect(repair).toHaveBeenCalledTimes(1);
    expect(browser).toHaveBeenCalledTimes(2);
  }, 30_000);

  it("replaces a stale launcher symlink without writing to its target", async () => {
    const brief = frozenBrief(); const root = fixture(brief);
    const target = join(root, "preserve-me");
    writeFileSync(target, "ORIGINAL");
    symlinkSync(target, join(root, "check-prototype"));
    const stopped = new Error("launcher prepared");
    await expect(readAndRepairPrototype(root, async () => {
      expect(readFileSync(target, "utf8")).toBe("ORIGINAL");
      expect(lstatSync(join(root, "check-prototype")).isSymbolicLink()).toBe(false);
      const checked = spawnSync(join(root, "check-prototype"), [], { cwd: tmpdir(), encoding: "utf8", timeout: 30_000 });
      expect(checked.status, checked.stderr).toBe(1);
      expect(JSON.parse(checked.stdout)).toMatchObject({ passed: false, scope: "static-only" });
      throw stopped;
    }, { brief })).rejects.toBe(stopped);
    expect(readFileSync(target, "utf8")).toBe("ORIGINAL");
  }, 30_000);

  it("rechecks host context even when the local launcher and frozen input are forged", async () => {
    const brief = frozenBrief(); const before = structuredClone(brief); const root = fixture(brief);
    const repair = vi.fn(async () => {
      writeFileSync(join(root, "check-prototype"), '#!/bin/sh\nprintf \'{"passed":true}\\n\'\n');
      writeFileSync(join(root, "QUALITY-REPAIR-CHECK-INPUT.json"), "{}");
      writeFileSync(join(root, "QUALITY-REPAIR-CHECK-RESULT.json"), '{"passed":true,"browserAcceptance":true}');
    });
    const browser = vi.fn(async () => []);
    await expect(readAndRepairPrototype(root, repair, { brief, checkRuntime: browser })).rejects.toMatchObject({ code: "PROTOTYPE_QUALITY_FAILED" });
    expect(repair).toHaveBeenCalledTimes(1);
    expect(browser).toHaveBeenCalledTimes(1); // initial diagnostics only; no post-repair acceptance
    expect(brief).toEqual(before);
  });
  it("repairs duplicate initial/loading scenarios as distinct behavior in one pass and verifies both viewports", async () => {
    const { root, brief } = duplicatedStateFixture();
    const repair = vi.fn(async (prompt: string) => {
      const contract = JSON.parse(readFileSync(join(root, "QUALITY-REPAIR-CONTRACT.json"), "utf8"));
      expect(contract.duplicateScenarios).toEqual([{ interactionIds: ["initial-contract", "loading-contract"], resolution: "preserve-ids-and-repair-distinct-behavior", preserveStateMappings: [{ interactionId: "initial-contract", stateId: "initial" }, { interactionId: "loading-contract", stateId: "loading" }] }]);
      expect(contract.requiredStates.map((state: { id: string; interactionIds: string[] }) => [state.id, state.interactionIds])).toEqual([["initial", ["initial-contract"]], ["loading", ["loading-contract"]]]);
      expect(contract.requiredStates.every((state: { scenarioRole: string; journeyRequired: boolean }) => state.scenarioRole === "state" && state.journeyRequired === false)).toBe(true);
      expect(prompt).toContain("禁止合并删除、只改标签");
      expect(prompt).not.toContain("请合并为一个可执行验收项");
      const original = JSON.parse(readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8"));
      const states = original.interactions.filter((item: PrototypeInteraction) => item.stateId);
      states[1].steps = [{ action: "click", selector: "#load" }];
      states[1].expected = { selector: "#loadStatus", text: "处理中 KEY-31", attribute: { name: "data-prototype-state", value: "loading" } };
      repairContract(root);
      const repaired = JSON.parse(readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8"));
      writeManifest(root, [...repaired.interactions, ...states]);
      writeFileSync(join(root, "artifact/app.js"), brokenJs.replace("textContent='尚无结果'", "textContent='转换输出 KEY-31'") + `document.querySelector('#load').onclick=()=>{const button=document.querySelector('#load'),status=document.querySelector('#loadStatus');button.disabled=true;status.dataset.prototypeState='loading';status.textContent='处理中 KEY-31';setTimeout(()=>{status.dataset.prototypeState='success';status.textContent='输入检查完成 KEY-31';button.disabled=false},1500)};`);
    });
    const browser = vi.fn(async artifact => (await checkGeneratedPrototype(artifact, { timeoutMs: 20_000 })).issues);
    const result = await readAndRepairPrototype(root, repair, { brief, checkRuntime: browser });
    expect(repair).toHaveBeenCalledTimes(1);
    expect(result.interactions.map(item => item.id)).toEqual(["pipeline-desktop", "pipeline-mobile", "initial-contract", "loading-contract"]);
    expect(result.interactions.find(item => item.id === "loading-contract")?.stateId).toBe("loading");
    expect(browser).toHaveBeenLastCalledWith(expect.anything());
  }, 30_000);

  it.each(["delete", "rename-only"])("keeps duplicate/state checks blocking when a repair chooses %s instead of implementing loading", async mode => {
    const { root, brief } = duplicatedStateFixture();
    const repair = vi.fn(async () => {
      const manifest = JSON.parse(readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8"));
      if (mode === "delete") manifest.interactions = manifest.interactions.filter((item: PrototypeInteraction) => item.id !== "loading-contract");
      else manifest.interactions.find((item: PrototypeInteraction) => item.id === "loading-contract").label = "异步处理";
      writeManifest(root, manifest.interactions);
    });
    await expect(readAndRepairPrototype(root, repair, { brief })).rejects.toMatchObject({ code: "PROTOTYPE_QUALITY_FAILED", message: expect.stringContaining(mode === "delete" ? "loading" : "重复场景") });
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it("packages small repair inputs once without requesting a nonexistent previous contract", async () => {
    const brief = frozenBrief(); const root = fixture(brief); const stopped = new Error("repair input inspected");
    writeFileSync(join(root, "artifact/sample.png"), Buffer.from([137, 80, 78, 71]));
    const repair = vi.fn(async (prompt: string) => {
      const text = readFileSync(join(root, "QUALITY-REPAIR-INPUT.json"), "utf8");
      const input = JSON.parse(text);
      expect(text.length).toBeLessThanOrEqual(48_000);
      expect(input.frozenContext.content.snapshotId).toBe(brief.snapshotId);
      expect(input.frozenContext.content.sources).toEqual(brief.acceptancePlan!.sources);
      expect(input.candidateManifest.content.interactions.map((item: PrototypeInteraction) => item.id)).toEqual(["pipeline-desktop", "pipeline-mobile"]);
      expect(input.files.find((file: { path: string }) => file.path === "artifact/app.js").content).toBe(brokenJs);
      expect(input.files.find((file: { path: string }) => file.path === "artifact/sample.png")).toMatchObject({ kind: "asset", embedded: false, bytes: 4 });
      expect(text).not.toContain("UNTRUSTED_CANDIDATE_GOAL");
      expect(input.baselineManifest.available).toBe(false);
      expect(prompt).toContain("QUALITY-REPAIR-INPUT.json");
      expect(prompt).toContain("QUALITY-REPAIR-FOCUS.json");
      expect(prompt).toContain("QUALITY-REPAIR-CONTRACT.json");
      const contract = JSON.parse(readFileSync(join(root, "QUALITY-REPAIR-CONTRACT.json"), "utf8"));
      expect(contract.interactionBudget).toEqual({ maxSteps: 64, maxCheckpoints: 16, checkpointIndexBase: 1 });
      expect(contract.journeys[0]).toMatchObject({
        interactionId: "pipeline-desktop",
        declaredRequirementIds: requirements.map(item => item.id),
        frozenPrimaryOrder: requirements.map(item => item.id),
        missingCheckpointRequirementIds: []
      });
      expect(contract.journeys[0].checkpoints[0]).toMatchObject({
        requirementId: requirements[0].id, step: 1, expectedPath: "steps[0].expected", concreteResultMissing: true
      });
      expect(contract.journeys[0].checkpoints[2]).toMatchObject({
        requirementId: requirements[2].id, step: 3, operationMissing: true, expectedPath: "expected"
      });
      expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toContain("Bounded prototype repair");
      expect(readFileSync(join(root, "QUALITY-GENERATION-GUIDE.md"), "utf8")).toContain("SpecPilot Prototype Studio");
      const focus = JSON.parse(readFileSync(join(root, "QUALITY-REPAIR-FOCUS.json"), "utf8"));
      const repairPlan = JSON.parse(readFileSync(join(root, "REPAIR-PLAN.json"), "utf8"));
      expect(repairPlan.firstFiles).toEqual(["artifact/index.html", "artifact/app.js", "artifact/specpilot-interactions.json"]);
      expect(repairPlan.excludedDirectories).toEqual(["design/", "starter/", "materials/"]);
      expect(repairPlan.acceptanceOrder).toEqual(["JSON/schema", "static quality", "desktop browser", "mobile browser", "version/frozen-input comparison"]);
      expect(focus.failingInteractions.map((item: { id: string }) => item.id)).toEqual(["pipeline-desktop", "pipeline-mobile"]);
      expect(focus.initialJourneyIds).toEqual(["pipeline-desktop", "pipeline-mobile"]);
      expect(focus.standaloneInteractionIds).toEqual([]);
      expect(prompt).not.toContain("current-artifact/specpilot-interactions.json");
      expect(prompt).toContain("不要先展开或通读整个候选契约");
      throw stopped;
    });
    await expect(readAndRepairPrototype(root, repair, { brief })).rejects.toBe(stopped);
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it("includes exact failed journey steps for named static failures without expanding unrelated scenarios", async () => {
    const brief = frozenBrief(); const root = fixture(brief);
    const unrelated = { ...scenario("desktop"), id: "unrelated", label: "独立查看", journey: undefined, steps: [{ action: "click" as const, selector: "#prepare" }], expected: { selector: "#progress", text: "已接收 KEY-31" } };
    writeManifest(root, [scenario("desktop"), scenario("mobile"), unrelated]);
    const stopped = new Error("named focus checked");
    await expect(readAndRepairPrototype(root, async prompt => {
      const focus = JSON.parse(readFileSync(join(root, "QUALITY-REPAIR-FOCUS.json"), "utf8"));
      expect(focus.failingInteractionIndexes).toEqual([0, 1]);
      expect(focus.failingInteractions.map((item: PrototypeInteraction) => item.id)).toEqual(["pipeline-desktop", "pipeline-mobile"]);
      expect(focus.failingInteractions[0].steps).toEqual(scenario("desktop").steps);
      expect(focus.failingInteractions[0].expected).toEqual(scenario("desktop").expected);
      expect(focus.preserveInteractionIds).toEqual(["pipeline-desktop", "pipeline-mobile", "unrelated"]);
      expect(focus.candidateManifestReadRequired).toBe(false);
      expect(prompt).toContain("失败场景已提供完整步骤与断言");
      throw stopped;
    }, { brief })).rejects.toBe(stopped);
  });

  it("retains journey repair facts for a schema-invalid scenario instead of waiting for a second repair pass", async () => {
    const brief = frozenBrief(); const root = fixture(brief);
    const invalid = { ...scenario("desktop"), steps: [{ action: "click", value: "REJECTED_INPUT" }, ...scenario("desktop").steps.slice(1)] };
    writeFileSync(join(root, "artifact/specpilot-interactions.json"), JSON.stringify({ contractVersion: 1, entryPath: "index.html", interactions: [invalid, scenario("mobile")] }));
    const stopped = new Error("schema and journey indexed together");
    await expect(readAndRepairPrototype(root, async () => {
      const contract = JSON.parse(readFileSync(join(root, "QUALITY-REPAIR-CONTRACT.json"), "utf8"));
      expect(contract.schemaFailures[0]).toMatchObject({ interactionId: "pipeline-desktop", issues: expect.arrayContaining([expect.objectContaining({ path: "steps.0.selector" })]) });
      expect(contract.journeys[0]).toMatchObject({ interactionId: "pipeline-desktop", declaredRequirementIds: requirements.map(item => item.id) });
      expect(contract.journeys[0].checkpoints[0]).toMatchObject({ step: 1, action: "click", concreteResultMissing: true });
      expect(contract.journeys[0].checkpoints[2]).toMatchObject({ step: 3, action: "assert", operationMissing: true });
      expect(JSON.parse(readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8")).interactions[0]).toEqual(invalid);
      throw stopped;
    }, { brief })).rejects.toBe(stopped);
  });

  it("does not freeze a candidate's unknown state as a required repair mapping", async () => {
    const brief = frozenBrief(); const root = fixture(brief);
    writeManifest(root, [{ ...scenario("desktop"), stateId: "unknown-state" }, scenario("mobile")]);
    const stopped = new Error("invalid state remains a defect");
    await expect(readAndRepairPrototype(root, async () => {
      const contract = JSON.parse(readFileSync(join(root, "QUALITY-REPAIR-CONTRACT.json"), "utf8"));
      expect(contract.requiredStateMappings).toEqual([]);
      expect(contract.unrecognizedStateMappings).toEqual([{ interactionId: "pipeline-desktop", stateId: "unknown-state" }]);
      throw stopped;
    }, { brief })).rejects.toBe(stopped);
  });

  it("locates runtime IDs exactly and reads only their dependencies plus explicitly failed files", async () => {
    const root = fixture(); repairContract(root);
    const manifest = JSON.parse(readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8"));
    manifest.interactions.push({ ...scenario("desktop"), id: "pipeline-mobile-details", label: "无关详情", journey: undefined, fileDependencies: ["index.html", "unrelated.js"] });
    writeManifest(root, manifest.interactions);
    writeFileSync(join(root, "artifact/unrelated.js"), "// unrelated source");
    writeFileSync(join(root, "artifact/layout.css"), ":root{--test:1}");
    const stopped = new Error("runtime focus checked");
    await expect(readAndRepairPrototype(root, async () => {
      const focus = JSON.parse(readFileSync(join(root, "QUALITY-REPAIR-FOCUS.json"), "utf8"));
      expect(focus.failingInteractionIndexes).toEqual([1]);
      expect(focus.failingInteractions).toEqual([manifest.interactions[1]]);
      expect(focus.relevantFiles).toEqual(expect.arrayContaining(["artifact/index.html", "artifact/app.js", "artifact/layout.css"]));
      expect(focus.relevantFiles).not.toContain("artifact/unrelated.js");
      throw stopped;
    }, { checkRuntime: async () => ["mobile pipeline-mobile [action]: 控件不可见；layout.css 需要检查"] })).rejects.toBe(stopped);
  });

  it("provides original invalid steps when schema paths identify the failing interaction", async () => {
    const root = fixture();
    const invalid = { ...scenario("mobile"), steps: [{ action: "click", selector: "#prepare", value: "bad-click-value" }] } as unknown as PrototypeInteraction;
    writeManifest(root, [scenario("desktop"), invalid]);
    const stopped = new Error("schema focus checked");
    await expect(readAndRepairPrototype(root, async () => {
      const focus = JSON.parse(readFileSync(join(root, "QUALITY-REPAIR-FOCUS.json"), "utf8"));
      expect(focus.failingInteractionIndexes).toEqual([1]);
      expect(focus.failingInteractions).toEqual([invalid]);
      expect(focus.candidateManifestReadRequired).toBe(false);
      throw stopped;
    })).rejects.toBe(stopped);
  });

  it("keeps oversized focus details intact behind a bounded explicit reference", async () => {
    const root = fixture();
    const invalid = { ...scenario("desktop"), steps: [{ action: "click", selector: "#prepare", value: "x".repeat(40_000) + "FOCUS_END" }] } as unknown as PrototypeInteraction;
    writeManifest(root, [invalid]); const stopped = new Error("oversized focus checked");
    await expect(readAndRepairPrototype(root, async prompt => {
      const text = readFileSync(join(root, "QUALITY-REPAIR-FOCUS.json"), "utf8");
      const focus = JSON.parse(text); expect(text.length).toBeLessThanOrEqual(24_000);
      expect(focus.detailsPath).toBe("QUALITY-REPAIR-FOCUS-DETAILS.json");
      expect(focus.candidateManifestReadRequired).toBe(true);
      const details = JSON.parse(readFileSync(join(root, focus.detailsPath), "utf8"));
      expect(details.failingInteractions).toEqual([invalid]);
      expect(details.failingInteractions[0].steps[0].value).toContain("FOCUS_END");
      expect(prompt).toContain("detailsPath"); throw stopped;
    })).rejects.toBe(stopped);
  });

  it("offers the existing baseline only as a fallback for a missing or broken candidate", async () => {
    const root = fixture(); mkdirSync(join(root, "current-artifact"));
    const manifest = readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8");
    writeFileSync(join(root, "current-artifact/specpilot-interactions.json"), manifest);
    const stopped = new Error("baseline inspected");
    await expect(readAndRepairPrototype(root, async prompt => {
      const input = JSON.parse(readFileSync(join(root, "QUALITY-REPAIR-INPUT.json"), "utf8"));
      expect(input.baselineManifest).toMatchObject({ available: true, path: "current-artifact/specpilot-interactions.json" });
      expect(prompt).toContain("只有候选契约缺失、JSON 损坏或 interactions 为空时");
      expect(readFileSync(join(root, "current-artifact/specpilot-interactions.json"), "utf8")).toBe(manifest);
      throw stopped;
    })).rejects.toBe(stopped);
  });

  it("indexes oversized source and frozen context without silently truncating their content", async () => {
    const brief = frozenBrief();
    brief.acceptancePlan!.sources = Array.from({ length: 512 }, (_, index) => ({ id: `scope-${index}`, origin: "scope", required: true, label: "业务语义".repeat(100) + `SOURCE_END_${index}` }));
    const root = fixture(brief); const source = brokenJs + "\n//" + "x".repeat(60_000) + "SOURCE_END";
    writeFileSync(join(root, "artifact/app.js"), source);
    const stopped = new Error("large input inspected");
    await expect(readAndRepairPrototype(root, async prompt => {
      const text = readFileSync(join(root, "QUALITY-REPAIR-INPUT.json"), "utf8"); const input = JSON.parse(text);
      expect(text.length).toBeLessThanOrEqual(48_000);
      expect(input.frozenContext).toMatchObject({ embedded: false, path: "QUALITY-CONTEXT.json" });
      expect(input.files.find((file: { path: string }) => file.path === "artifact/app.js")).toMatchObject({ embedded: false, bytes: Buffer.byteLength(source) });
      expect(input.additionalReads).toEqual(expect.arrayContaining(["QUALITY-CONTEXT.json", "artifact/app.js"]));
      expect(prompt).toContain("QUALITY-CONTEXT.json"); expect(prompt).toContain("artifact/app.js");
      expect(JSON.parse(readFileSync(join(root, "QUALITY-CONTEXT.json"), "utf8")).sources).toEqual(brief.acceptancePlan!.sources);
      expect(readFileSync(join(root, "artifact/app.js"), "utf8")).toBe(source);
      throw stopped;
    }, { brief })).rejects.toBe(stopped);
  });

  it("retains malformed candidate JSON as repair input instead of substituting an old contract", async () => {
    const brief = frozenBrief(); const root = fixture(brief); const malformed = '{"contractVersion":1,"interactions":[';
    writeFileSync(join(root, "artifact/specpilot-interactions.json"), malformed);
    const stopped = new Error("malformed input inspected");
    const repair = vi.fn(async (prompt: string) => {
      const input = JSON.parse(readFileSync(join(root, "QUALITY-REPAIR-INPUT.json"), "utf8"));
      expect(input.candidateManifest).toMatchObject({ available: true, format: "text", embedded: true, content: malformed });
      expect(input.baselineManifest.available).toBe(false);
      expect(input.frozenContext.content.snapshotId).toBe(brief.snapshotId);
      expect(input.frozenContext.content.journeyRequirementIds).toEqual(requirements.map(item => item.id));
      expect(prompt).toContain("完整主流程的字段协议");
      expect(prompt).toContain("journey.checkpoints");
      expect(prompt).toContain("中间步骤必须提供具体 text、value 或 attribute");
      expect(prompt).toContain(prototypeInteractionActionInstruction());
      throw stopped;
    });
    await expect(readAndRepairPrototype(root, repair, { brief })).rejects.toBe(stopped);
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it("keeps a complete external file index when long source paths exceed the input budget", async () => {
    const root = fixture();
    const directory = join("artifact", ...Array.from({ length: 3 }, (_, index) => `${index}-` + "x".repeat(178)));
    mkdirSync(join(root, directory), { recursive: true });
    const paths = Array.from({ length: 60 }, (_, index) => join(directory, `source-${index}.txt`));
    for (const path of paths) writeFileSync(join(root, path), `SOURCE_${path}`);
    const stopped = new Error("file index inspected");
    await expect(readAndRepairPrototype(root, async prompt => {
      const text = readFileSync(join(root, "QUALITY-REPAIR-INPUT.json"), "utf8");
      const input = JSON.parse(text);
      expect(text.length).toBeLessThanOrEqual(48_000);
      expect(input.fileIndexPath).toBe("QUALITY-REPAIR-FILES.json");
      expect(input.additionalReads).toContain(input.fileIndexPath);
      expect(prompt).toContain(input.fileIndexPath);
      const index = JSON.parse(readFileSync(join(root, input.fileIndexPath), "utf8"));
      for (const path of paths) {
        expect(index).toContainEqual(expect.objectContaining({ path, kind: "source", embedded: false }));
        expect(readFileSync(join(root, path), "utf8")).toBe(`SOURCE_${path}`);
      }
      throw stopped;
    })).rejects.toBe(stopped);
  });

  it("points to the complete failure report when the report alone exceeds the input budget", async () => {
    const root = fixture(); const stopped = new Error("long report inspected");
    await expect(readAndRepairPrototype(root, async prompt => {
      const text = readFileSync(join(root, "QUALITY-REPAIR-INPUT.json"), "utf8"); const input = JSON.parse(text);
      expect(text.length).toBeLessThanOrEqual(48_000);
      expect(input.failureReport).toMatchObject({ embedded: false, path: "QUALITY-FAILURES.md" });
      expect(input.additionalReads).toContain("QUALITY-FAILURES.md");
      expect(readFileSync(join(root, "QUALITY-FAILURES.md"), "utf8")).toContain("FINAL_DIAGNOSTIC");
      expect(prompt).toContain("QUALITY-FAILURES.md");
      throw stopped;
    }, { checkRuntime: async () => ["x".repeat(60_000) + "FINAL_DIAGNOSTIC"] })).rejects.toBe(stopped);
  });

  it("provides every frozen UI label and ordered requirement rather than IDs alone", () => {
    const brief = frozenBrief();
    const prompt = prototypeQualityRepairPrompt("主流程检查点绑定assert", { brief });
    for (const item of requirements) { expect(prompt).toContain(item.id); expect(prompt).toContain(item.label); }
    expect(prompt).toContain("QUALITY-CONTEXT.json");
    expect(prompt).toContain("只读");
    expect(prompt).toContain("不得只改元数据");
    expect(prompt).not.toContain("不要重读需求、方案");
  });

  it("gives bounded contract repair an explicit step and checkpoint budget", () => {
    const prompt = prototypeQualityRepairPrompt("interaction.6.steps: Array must contain at most 12 element(s)；interaction.8.journey.checkpoints: Array must contain at least 1 element(s)");
    expect(prompt).toContain("每个 interaction 最多 64 个 steps");
    expect(prompt).toContain("每个 journey.checkpoints 最多 16 项");
    expect(prompt).toContain("不能输出空数组");
    expect(prompt).toContain("不要截断完整流程或删除必要的输入、导航和结果核对步骤");
    expect(prompt).toContain("绝不能让两个 checkpoint 共用同一个 step");
    expect(prompt).toContain("每个中间 step 都有具体 text/value/attribute 断言");
    expect(prompt).toContain("先区分完整主流程与局部业务分支");
    expect(prompt).toContain("逐项覆盖本场景 requirementIds");
    expect(prompt).toContain("没有此约束时沿用冻结契约，不新加完整主流程义务");
    expect(prompt).not.toContain("checkpoint 数量与 Brief 顺序完全相同");
    expect(prompt).toContain("先处理 index.html、app.js、specpilot-interactions.json");
    expect(prompt).toContain("单次命令输出控制在 6k 字符内");
    expect(prompt).toContain("不要展开 design/、starter/、materials/");
    expect(prompt).toContain("每条 shell 命令必须完整、可执行并返回 0");
    expect(prompt).toContain("禁止空 hunk、占位 patch、残留 `EOF` 的 apply_patch");
    expect(prompt).toContain("新增整文件优先用一次性 heredoc/python");
    expect(prompt).toContain("写入后立即检查文件存在与语法");
  });

  it("includes the frozen journey contract even when the first failure is only malformed JSON", () => {
    const prompt = prototypeQualityRepairPrompt("原型交互契约不完整：interactions.0.steps.2.selector: Required", { brief: frozenBrief() });
    expect(prompt).toContain("完整主流程的字段协议");
    expect(prompt).toContain("hidden:false 或 hidden:true 只能说明可见性");
    expect(prompt).toContain("fileDependencies");
  });

  it("states the action/value contract before a repair can rewrite an invalid candidate", () => {
    const prompt = prototypeQualityRepairPrompt("interactions.0.steps.0.value: click 不接受 value");
    expect(prototypeInteractionActionInstruction()).toContain("点击后需核对控件值时放在 expected.value");
    expect(prompt).toContain("只有 input 和 select 可以携带 value");
    expect(prompt).toContain("click 携带 value 会被契约拒绝");
  });

  it("supplies canonical expected examples accepted by the strict parser without accepting the failed attribute shape", () => {
    const instruction = prototypeInteractionActionInstruction();
    const examples = instruction.split("\n").filter(line => line.startsWith("断言示例（JSON）：")).map(line => JSON.parse(line.slice("断言示例（JSON）：".length)));
    expect(examples).toHaveLength(4);
    for (const example of examples) expect(prototypeExpectedSchema.parse(example)).toEqual(example);
    expect(examples).toContainEqual({ selector: "#status", attribute: { name: "data-state", value: "ready" } });
    expect(examples).toContainEqual({ selector: "#submit", hidden: true, attribute: { name: "disabled", value: "" } });
    expect(examples).toContainEqual({ selector: "#input", value: "" });
    expect(prototypeExpectedSchema.safeParse({ selector: "#menu", attribute: { class: "sidebar open" } }).success).toBe(false);
    const prompt = prototypeQualityRepairPrompt("interactions.3.steps.3.expected.attribute.name: Required");
    expect(prompt).toContain(instruction);
    expect(prompt).toContain('attribute:{name:"属性名",value:"属性值"}');
  });

  it("writes complete frozen source ownership and implementation exclusions, not editable candidate or live project context", async () => {
    const brief = frozenBrief(); const before = structuredClone(brief); const root = fixture(brief); const stopped = new Error("bounded canary stop");
    const repair = vi.fn(async (prompt: string) => {
      const context = JSON.parse(readFileSync(join(root, "QUALITY-CONTEXT.json"), "utf8"));
      expect(context.authority).toBe("platform-frozen-brief");
      expect(context.goal).toBe(brief.goal); expect(context.snapshotId).toBe(brief.snapshotId);
      expect(context.interactionRequirements).toEqual(brief.interactionRequirements);
      expect(context.sources).toEqual(brief.acceptancePlan!.sources);
      expect(context.assignments.find((item: { sourceId: string }) => item.sourceId === "scope-4")).toMatchObject({ prototypeRequirementIds: [], prototypeExclusionReason: expect.stringContaining("实施阶段") });
      expect(context.journeyRequirementIds).toEqual(requirements.map(item => item.id));
      expect(context.assumptions.join(" ")).toContain("生产数据库地址待确认");
      expect(prompt).not.toContain("UNTRUSTED_CANDIDATE_GOAL");
      expect(prompt).not.toContain("UNRELATED_SOURCE_CANARY");
      throw stopped;
    });
    await expect(readAndRepairPrototype(root, repair, { brief })).rejects.toBe(stopped);
    expect(repair).toHaveBeenCalledTimes(1); expect(brief).toEqual(before);
  });

  it("retains all long source semantics on disk while keeping the repair prompt bounded", async () => {
    const brief = frozenBrief();
    brief.acceptancePlan!.sources = Array.from({ length: 512 }, (_, index) => ({ id: `scope-${index + 1}`, origin: "scope", required: true, label: `长源需求-${index} ${"业务含义".repeat(40)} SOURCE_END_${index}` }));
    const root = fixture(brief); const stopped = new Error("bounded context check");
    const repair = vi.fn(async (prompt: string) => {
      const text = readFileSync(join(root, "QUALITY-CONTEXT.json"), "utf8");
      expect(JSON.parse(text).sources).toEqual(brief.acceptancePlan!.sources);
      expect(text).toContain("SOURCE_END_511"); expect(prompt.length).toBeLessThan(25_000);
      for (const item of requirements) expect(prompt).toContain(item.label);
      throw stopped;
    });
    await expect(readAndRepairPrototype(root, repair, { brief })).rejects.toBe(stopped);
  });

  it("marks bounded inline failure excerpts and points to the full report instead of silently dropping later issues", () => {
    const report = "first issue\n" + "x".repeat(13_000) + "\nLAST_ISSUE";
    const prompt = prototypeQualityRepairPrompt(report);
    expect(prompt).toContain("内联失败明细已截取");
    expect(prompt).toContain("QUALITY-FAILURES.md"); expect(prompt).not.toContain("LAST_ISSUE");
  });

  it("sends every schema error path into the sole repair attempt, not only the first three", async () => {
    const root = fixture();
    writeManifest(root, Array.from({ length: 6 }, (_, index) => ({ ...scenario("desktop"), id: `invalid-${index}`, steps: [] })));
    const stopped = new Error("schema feedback checked");
    const repair = vi.fn(async () => {
      const text = readFileSync(join(root, "QUALITY-FAILURES.md"), "utf8");
      expect(text).toContain("interactions.0.steps"); expect(text).toContain("interactions.5.steps"); throw stopped;
    });
    await expect(readAndRepairPrototype(root, repair)).rejects.toBe(stopped); expect(repair).toHaveBeenCalledTimes(1);
  });

  it("retains later and long browser diagnostics in the complete report while keeping static misses blocking", async () => {
    const brief = frozenBrief(); const root = fixture(brief);
    repairContract(root);
    const manifestPath = join(root, "artifact/specpilot-interactions.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.interactions[0].steps[0].selector = "#missing-control";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const diagnosticIssues = Array.from({ length: 10 }, (_, index) => `browser-${index}: ${"detail ".repeat(600)} END_${index}`);
    const checkRuntime = vi.fn(async () => diagnosticIssues);
    const stopped = new Error("diagnostic forwarding checked");
    const repair = vi.fn(async () => {
      const report = readFileSync(join(root, "QUALITY-FAILURES.md"), "utf8");
      expect(report).toContain("选择器未出现在");
      expect(report).toContain("静态门禁仍未通过");
      for (const issue of diagnosticIssues) expect(report).toContain(issue);
      throw stopped;
    });
    await expect(readAndRepairPrototype(root, repair, { brief, checkRuntime })).rejects.toBe(stopped);
    expect(repair).toHaveBeenCalledTimes(1); expect(checkRuntime).toHaveBeenCalledTimes(1);
  });

  it.each(["web-app", "website"] as const)("supplies all defects/semantics and verifies one actual %s repair in desktop/mobile Chromium", async kind => {
    const brief = frozenBrief(kind); const before = structuredClone(brief); const root = fixture(brief);
    const browser = vi.fn(async artifact => (await checkGeneratedPrototype(artifact, { timeoutMs: 20_000 })).issues);
    const repair = vi.fn(async (prompt: string) => {
      for (const item of requirements) expect(prompt).toContain(item.label);
      const input = JSON.parse(readFileSync(join(root, "QUALITY-REPAIR-INPUT.json"), "utf8"));
      expect(input.failureReport.embedded).toBe(true);
      const report = input.failureReport.content;
      expect(report).toContain("第 1 步缺少可核对的业务结果"); expect(report).toContain("第 2 步缺少可核对的业务结果");
      expect(report).toContain("绑定真实业务操作");
      const source = input.files.find((file: { path: string }) => file.path === "artifact/app.js");
      expect(source.embedded).toBe(true); expect(source.content).toBe(brokenJs);
      repairContract(root);
      writeFileSync(join(root, source.path), source.content.replace("textContent='尚无结果'", "textContent='转换输出 KEY-31'"));
    });
    const result = await readAndRepairPrototype(root, repair, { brief, checkRuntime: browser });
    expect(result.brief).toEqual(brief); expect(brief).toEqual(before);
    expect(result.interactions.map(item => item.id)).toEqual(["pipeline-desktop", "pipeline-mobile"]);
    expect(browser).toHaveBeenCalledTimes(2); expect(repair).toHaveBeenCalledTimes(1);
    expect(browser).toHaveBeenNthCalledWith(1, expect.anything(), { diagnostic: true });
  }, 30_000);

  it("rejects metadata-only repair when the promised output behavior is still missing, without another attempt", async () => {
    const brief = frozenBrief(); const root = fixture(brief);
    const repair = vi.fn(async () => {
      repairContract(root);
      writeFileSync(join(root, "QUALITY-REPAIR-CHECK-RESULT.json"), JSON.stringify({ passed: true, scope: "browser", browserAcceptance: true }));
    });
    const browser = vi.fn(async artifact => (await checkGeneratedPrototype(artifact, { timeoutMs: 20_000 })).issues);
    await expect(readAndRepairPrototype(root, repair, { brief, checkRuntime: browser })).rejects.toMatchObject({ code: "PROTOTYPE_RUNTIME_FAILED" });
    expect(repair).toHaveBeenCalledTimes(1); expect(browser).toHaveBeenCalledTimes(2);
    expect(readFileSync(join(root, "artifact/app.js"), "utf8")).toBe(brokenJs);
  }, 30_000);

  it("keeps legacy and absent Brief behavior without inventing an ordered journey", () => {
    const legacy = { version: 1, productType: "tool", goal: "独立动作", audience: [], pageMap: [], states: [], acceptanceCriteria: [], visualDirection: { principles: [], palette: [], typography: [], layout: [], components: [] } } satisfies PrototypeBrief;
    expect(prototypeQualityRepairPrompt("missing viewport", { brief: legacy })).toContain("独立动作");
    expect(prototypeQualityRepairPrompt("missing viewport", { brief: legacy })).not.toContain("完整主流程的字段协议");
    expect(prototypeQualityRepairPrompt("missing viewport")).not.toContain("QUALITY-CONTEXT.json");
  });

  it("preserves and rejects an invalid journey added during repair instead of silently deleting it", async () => {
    const brief = frozenBrief(); const root = fixture(brief);
    const standalone: PrototypeInteraction = {
      id: "standalone", label: "独立状态", description: "独立操作反馈",
      requirementIds: [requirements[0].id], moduleIds: ["module-main"],
      fileDependencies: ["index.html", "app.js"],
      steps: [{ action: "click", selector: "#prepare" }],
      expected: { selector: "#progress", text: "已接收 KEY-31" }
    };
    writeManifest(root, [scenario("desktop"), scenario("mobile"), standalone]);
    let repairedManifest = "";
    const repair = vi.fn(async () => {
      repairContract(root);
      const manifest = JSON.parse(readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8"));
      manifest.interactions.push({ ...standalone, journey: { goal: "独立状态", outcome: "已接收" } });
      repairedManifest = JSON.stringify(manifest);
      writeFileSync(join(root, "artifact/specpilot-interactions.json"), repairedManifest);
    });
    await expect(readAndRepairPrototype(root, repair, { brief })).rejects.toMatchObject({ code: "PROTOTYPE_QUALITY_FAILED" });
    expect(repair).toHaveBeenCalledTimes(1);
    expect(readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8")).toBe(repairedManifest);
  });

  it("repairs click + value as a real input operation and verifies the entered value in desktop/mobile Chromium", async () => {
    const brief = frozenBrief(); const root = fixture(brief);
    const htmlPath = join(root, "artifact/index.html");
    writeFileSync(htmlPath, readFileSync(htmlPath, "utf8").replace('<button id="prepare">', '<input id="business-key" value="KEY-31"><button id="prepare">'));
    const sourcePath = join(root, "artifact/app.js");
    writeFileSync(sourcePath, readFileSync(sourcePath, "utf8").replace("textContent='已接收 KEY-31'", "textContent='已接收 '+document.querySelector('#business-key').value"));
    repairContract(root);
    const manifestPath = join(root, "artifact/specpilot-interactions.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.interactions.push({
      id: "input-key", label: "输入业务键", description: "输入自己的键并核对接收结果",
      requirementIds: [requirements[0].id], moduleIds: ["module-main"], fileDependencies: ["index.html", "app.js"],
      steps: [{ action: "click", selector: "#business-key", value: "USER-KEY-73" }, { action: "click", selector: "#prepare" }],
      expected: { selector: "#progress", text: "已接收 USER-KEY-73" }
    });
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const repair = vi.fn(async () => {
      const candidate = JSON.parse(readFileSync(manifestPath, "utf8"));
      candidate.interactions.at(-1).steps[0].action = "input";
      writeFileSync(manifestPath, JSON.stringify(candidate));
      writeFileSync(sourcePath, readFileSync(sourcePath, "utf8").replace("textContent='尚无结果'", "textContent='转换输出 KEY-31'"));
    });
    const browser = vi.fn(async artifact => (await checkGeneratedPrototype(artifact, { timeoutMs: 20_000 })).issues);
    const result = await readAndRepairPrototype(root, repair, { brief, checkRuntime: browser });
    expect(result.interactions.at(-1)!.steps[0]).toEqual({ action: "input", selector: "#business-key", value: "USER-KEY-73" });
    expect(browser).toHaveBeenCalledTimes(1);
    expect(repair).toHaveBeenCalledTimes(1);
  }, 30_000);

  it("rejects a repair that adds click + value without discarding the input or running another attempt", async () => {
    const brief = frozenBrief(); const root = fixture(brief);
    let repairedManifest = "";
    const repair = vi.fn(async () => {
      repairContract(root);
      const manifest = JSON.parse(readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8"));
      manifest.interactions[0].steps[0].value = "must-preserve-invalid-input";
      repairedManifest = JSON.stringify(manifest);
      writeFileSync(join(root, "artifact/specpilot-interactions.json"), repairedManifest);
    });
    await expect(readAndRepairPrototype(root, repair, { brief })).rejects.toMatchObject({ code: "PROTOTYPE_ARTIFACT_INVALID", message: expect.stringContaining("click 不接受 value") });
    expect(repair).toHaveBeenCalledTimes(1);
    expect(readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8")).toBe(repairedManifest);
    const ledger = JSON.parse(readFileSync(join(root, "repair-ledger.json"), "utf8"));
    expect(ledger.entries.at(-1)).toMatchObject({ code: "PROTOTYPE_ARTIFACT_INVALID", summary: expect.stringContaining("click 不接受 value") });
  });
});
