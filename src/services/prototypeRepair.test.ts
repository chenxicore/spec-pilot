import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PROTOTYPE_QUALITY_REPAIR_TIMEOUT_MS, ProviderRuntimeError, prototypeQualityRepairPrompt, prototypeRepairContext, prototypeRepairLedgerPath, readAndRepairPrototype, readGeneratedPrototype, readRepairLedger } from "./providerRuntime";
import type { PrototypeGenerationContext, PrototypeInteraction } from "../domain/project/types";
import { buildPrototypeBriefSnapshot } from "../domain/project/prototypeBrief";
import { checkGeneratedPrototype } from "../server/prototypeGenerationCheck";
import { prototypeRepairAssertionIssues, prototypeRepairAssertionRequirements, restorePrototypeCandidate } from "./prototypeWorkspaceIO";

const roots: string[] = [];
const interaction: PrototypeInteraction = { id: "start", label: "Start", description: "Start challenge", steps: [{ action: "click", selector: "#start" }], expected: { selector: "#result", text: "Started" } };
const manifest = { contractVersion: 1, entryPath: "index.html", interactions: [interaction] };
const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--accent:#156f59}@media(max-width:720px){main{padding:16px}}</style></head><body><main><button id="start">Start</button><p id="result">Ready</p>${"<section>Challenge content</section>".repeat(100)}</main><script>document.querySelector('#start').onclick=()=>document.querySelector('#result').textContent='Started'</script></body></html>`;
const completenessFinding = {
  id: "F-001", severity: "blocker" as const, category: "completeness" as const, resolution: "code" as const, viewport: "both" as const,
  requirementIds: ["success", "disabled"], moduleIds: ["purchases", "sales", "inventory"], evidence: "业务闭环缺失", issue: "采购销售库存不可验收", recommendation: "补齐业务操作与证据"
};

function evidenceInteraction(id: string, viewport: "desktop" | "mobile", requirementIds: string[], moduleIds: string[]): PrototypeInteraction {
  return { ...interaction, id, label: id, description: `Execute ${id}`, requirementIds, moduleIds, viewports: [viewport], expected: { selector: "#result", text: id } };
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "specpilot-prototype-repair-"));
  roots.push(root);
  mkdirSync(join(root, "artifact"));
  writeFileSync(join(root, "artifact/index.html"), html);
  writeManifest(root, manifest);
  return root;
}

function writeManifest(root: string, value: unknown) {
  writeFileSync(join(root, "artifact/specpilot-interactions.json"), JSON.stringify(value));
}

afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

describe("prototype repair boundary", () => {
  it("withholds the candidate from browser checks and rechecks one redacted security repair", async () => {
    const root = fixture();
    const path = join(root, "artifact/index.html");
    writeFileSync(path, html.replace("</script>", ";view.innerHTML = location.hash;</script>"));
    const browser = vi.fn(async () => []);
    const repair = vi.fn(async (prompt: string) => {
      expect(prompt).toContain("dom-html-input");
      expect(prompt).toContain("index.html");
      expect(prompt).not.toContain("view.innerHTML");
      expect(browser).not.toHaveBeenCalled();
      writeFileSync(path, html);
    });
    await expect(readAndRepairPrototype(root, repair, { checkRuntime: browser })).resolves.toMatchObject({ entryPath: "index.html" });
    expect(repair).toHaveBeenCalledOnce();
    expect(browser).toHaveBeenCalledOnce();
  });

  it("rejects a persistent security finding after one repair, even with a forged workspace baseline", async () => {
    const root = fixture();
    const previousSecurityFiles = readGeneratedPrototype(root).files;
    const unsafe = html.replace("</script>", ";view.innerHTML = location.hash;</script>");
    writeFileSync(join(root, "artifact/index.html"), unsafe);
    mkdirSync(join(root, "current-artifact"));
    writeFileSync(join(root, "current-artifact/index.html"), unsafe);
    const repair = vi.fn(async () => {});
    const browser = vi.fn(async () => []);
    await expect(readAndRepairPrototype(root, repair, { previousSecurityFiles, checkRuntime: browser })).rejects.toMatchObject({
      code: "GENERATED_CODE_SECURITY_FAILED", message: expect.stringContaining("dom-html-input")
    });
    expect(repair).toHaveBeenCalledOnce();
    expect(browser).not.toHaveBeenCalled();
    expect(previousSecurityFiles.find(file => file.path === "index.html")?.content).toBe(html);
  });

  const recordScenario: PrototypeInteraction = {
    id: "create-record", label: "创建记录", description: "核对本次创建的业务记录", viewports: ["desktop", "mobile"],
    steps: [{ action: "input", selector: "#name", value: "檐下工具" }, { action: "input", selector: "#key", value: "REC-42" }, { action: "click", selector: "#save" }],
    expected: { selector: '[data-record="REC-42"]', text: "檐下工具" }
  };

  function dynamicRecordFixture() {
    const root = fixture();
    writeFileSync(join(root, "artifact/index.html"), html.replace('<button id="start">', '<input id="key"><button id="start">').replace("document.querySelector('#start').onclick=()=>document.querySelector('#result').textContent='Started'", "document.querySelector('#start').onclick=()=>{const record={key:document.querySelector('#key').value};document.querySelector('#result').innerHTML=`<span data-record=\"${record.key}\">Created ${record.key}</span>`}"));
    writeManifest(root, { ...manifest, interactions: [{ ...interaction, steps: [{ action: "input", selector: "#key", value: "NEW-42" }, { action: "click", selector: "#start" }], expected: { selector: '[data-record="NEW-42"]', text: "Created NEW-42" } }] });
    return root;
  }

  it("keeps a static-only dynamic pass pending until real desktop/mobile checks pass", async () => {
    const root = dynamicRecordFixture();
    const input = join(root, "QUALITY-REPAIR-CHECK-INPUT.json"); writeFileSync(input, "{}");
    const checked = spawnSync(process.execPath, ["--import", "tsx", resolve("src/services/prototype-repair-check.ts"), input], { encoding: "utf8", timeout: 30_000 });
    expect(checked.status, checked.stderr).toBe(0);
    expect(JSON.parse(checked.stdout)).toMatchObject({ passed: true, scope: "static-only", browserAcceptance: false, runtimeSelectors: [{ selector: '[data-record="NEW-42"]', status: "runtime-required" }] });
    const repair = vi.fn(async () => {});
    await expect(readAndRepairPrototype(root, repair)).rejects.toMatchObject({ code: "PROTOTYPE_RUNTIME_REQUIRED" });
    expect(repair).not.toHaveBeenCalled();
    const browser = vi.fn(async candidate => {
      const result = await checkGeneratedPrototype(candidate, { timeoutMs: 20_000 });
      expect(result.suites.map(item => item.viewport)).toEqual(["desktop", "mobile"]);
      expect(result.suites.flatMap(item => item.suite.results).map(item => item.status)).toEqual(["passed", "passed"]);
      return result.issues;
    });
    await expect(readAndRepairPrototype(root, repair, { checkRuntime: browser })).resolves.toMatchObject({ entryPath: "index.html" });
    expect(browser).toHaveBeenCalledTimes(1); expect(repair).not.toHaveBeenCalled();
  }, 30_000);

  it("rejects an absent dynamic key in the browser even when the local report is forged", async () => {
    const root = dynamicRecordFixture();
    const input = JSON.parse(readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8"));
    input.interactions[0].expected = { selector: '[data-record="ABSENT-99"]', text: "Created ABSENT-99" }; writeManifest(root, input);
    writeFileSync(join(root, "QUALITY-REPAIR-CHECK-RESULT.json"), '{"passed":true,"browserAcceptance":true}');
    const repair = vi.fn(async () => {});
    const browser = vi.fn(async candidate => {
      const result = await checkGeneratedPrototype(candidate, { timeoutMs: 20_000 });
      expect(result.suites.flatMap(item => item.suite.results).map(item => item.status)).toEqual(["failed", "failed"]);
      return result.issues;
    });
    await expect(readAndRepairPrototype(root, repair, { checkRuntime: browser })).rejects.toMatchObject({ code: "PROTOTYPE_RUNTIME_FAILED", message: expect.stringContaining("ABSENT-99") });
    expect(browser).toHaveBeenCalledTimes(2); expect(repair).toHaveBeenCalledTimes(1);
  }, 40_000);

  it("derives terminal evidence from explicit input references while allowing output selector migration", () => {
    const before = structuredClone(recordScenario);
    const requirement = prototypeRepairAssertionRequirements([recordScenario])[0];
    expect(requirement.anchors.map(item => item.value)).toEqual(["檐下工具", "REC-42"]);
    const repaired = { ...structuredClone(recordScenario), expected: { selector: "#result", text: "已创建：檐下工具 · REC-42" } };
    expect(prototypeRepairAssertionIssues([repaired], [recordScenario])).toEqual([]);
    expect(recordScenario).toEqual(before);
  });

  it.each(["prefix", "changed-input", "earlier-only", "input-echo", "one-viewport", "longer-key"])("rejects %s as a replacement for frozen terminal business evidence", mode => {
    const repaired = structuredClone(recordScenario);
    repaired.expected = { selector: "#result", text: "已创建：檐下工具 · REC-42" };
    if (mode === "prefix") repaired.expected.text = "REC-";
    if (mode === "changed-input") { repaired.steps[1].value = "REC-99"; repaired.expected.text = "已创建：檐下工具 · REC-99"; }
    if (mode === "earlier-only") { repaired.steps[0].expected = repaired.expected; repaired.expected = { selector: "#result", text: "完成" }; }
    if (mode === "input-echo") repaired.expected = { selector: "#key", value: "REC-42" };
    if (mode === "one-viewport") repaired.viewports = ["desktop"];
    if (mode === "longer-key") repaired.expected.text = "已创建：檐下工具 · REC-420";
    expect(prototypeRepairAssertionIssues([repaired], [recordScenario]).join(" ")).toContain("局部修复削弱终态业务证据");
  });

  it("accepts real trailing assertions and separate viewport paths without requiring the former selector", () => {
    const repaired = structuredClone(recordScenario);
    repaired.expected = { selector: "#result", text: "檐下工具" };
    repaired.steps.push({ action: "assert", selector: "#keyResult", expected: { selector: "#keyResult", text: "REC-42" } });
    repaired.viewports = ["desktop"];
    const mobile = { ...structuredClone(repaired), id: "create-record-mobile", viewports: ["mobile" as const] };
    expect(prototypeRepairAssertionIssues([repaired, mobile], [recordScenario])).toEqual([]);
  });

  it("does not turn an unrelated status label into an immutable business input", () => {
    const before = { ...structuredClone(recordScenario), expected: { selector: "#status", text: "已处理" } };
    expect(prototypeRepairAssertionRequirements([before])).toEqual([]);
    expect(prototypeRepairAssertionIssues([{ ...before, expected: { selector: "#status", text: "处理完成" } }], [before])).toEqual([]);
  });
  it("restores a visual repair baseline and archives partial writes instead of attaching old evidence to them", () => {
    const root = fixture();
    const checkpoint = join(root, ".visual-repair-checkpoint");
    cpSync(join(root, "artifact"), checkpoint, { recursive: true });
    writeFileSync(join(root, "artifact/index.html"), "partly edited");
    writeFileSync(join(root, "artifact/partial.js"), "incomplete");
    restorePrototypeCandidate(root, checkpoint, ".failed-visual-repair");
    expect(readFileSync(join(root, "artifact/index.html"), "utf8")).toBe(html);
    expect(() => readFileSync(join(root, "artifact/partial.js"))).toThrow();
    expect(readFileSync(join(root, ".failed-visual-repair/index.html"), "utf8")).toBe("partly edited");
    expect(readFileSync(join(root, ".failed-visual-repair/partial.js"), "utf8")).toBe("incomplete");
  });
  it("targets missing journey fields with a concrete contract, not just journey naming", () => {
    const prompt = prototypeQualityRepairPrompt("desktop 缺少完整主流程场景；完整流程缺少中间步骤断言");
    expect(prompt).toContain('"journey":{"goal":');
    expect(prompt).toContain("steps[].expected");
    expect(prompt).toContain("仅在 id/label 中写 journey 不算");
    expect(prompt).toContain("必须换成当前 Brief 与真实 DOM");
    expect(prototypeQualityRepairPrompt("mobile: 页面横向溢出")).not.toContain("完整主流程的字段协议");
  });

  it("repairs missing journey fields once and replays intermediate and final results in real Chromium", async () => {
    const root = fixture();
    const project = { name: "重复调用工具", summary: "连续执行并观察次数", scope: ["执行与结果"], missing: [], materials: [], analysis: { projectKind: "web-app", users: ["使用者"], coreLoop: ["首次执行", "再次执行"], questions: [] } } as any;
    const brief = buildPrototypeBriefSnapshot(project, { version: 1, productType: "tool", audience: ["使用者"], goal: "连续执行并核对结果", pageMap: [{ id: "main", title: "执行工具", purpose: "连续执行", route: "index.html" }], states: [{ id: "initial", label: "初始", description: "等待执行", required: false }], visualDirection: { principles: ["任务优先"], palette: ["中性"], typography: ["易读"], layout: ["单工作面"], components: ["按钮与结果"] }, acceptanceCriteria: ["两次执行显示第 2 次"] }, undefined, undefined, true);
    writeFileSync(join(root, "artifact/index.html"), html.replace("Start</button>", "执行</button>").replace("document.querySelector('#start').onclick=()=>document.querySelector('#result').textContent='Started'", "let count=0;document.querySelector('#start').onclick=()=>document.querySelector('#result').textContent='第 '+(++count)+' 次'"));
    const scenarios: PrototypeInteraction[] = (["desktop", "mobile"] as const).map((viewport) => ({ id: `journey-${viewport}`, label: "连续执行", description: "核对两次调用结果", requirementIds: brief.interactionRequirements.map((requirement) => requirement.id), moduleIds: ["module-main"], fileDependencies: ["index.html"], viewports: [viewport], steps: [{ action: "click", selector: "#start" }, { action: "click", selector: "#start" }], expected: { selector: "#result", text: "第 2 次" } }));
    writeManifest(root, { ...manifest, interactions: scenarios });
    const repair = vi.fn(async (prompt: string) => {
      expect(prompt).toContain('"journey":{"goal":');
      expect(prompt).toContain("steps[].expected");
      writeManifest(root, { ...manifest, interactions: scenarios.map((scenario) => ({ ...scenario, journey: { goal: "连续执行", outcome: "第 2 次", checkpoints: brief.interactionRequirements.map((requirement, index) => ({ requirementId: requirement.id, step: index + 1 })) }, steps: [{ ...scenario.steps[0], expected: { selector: "#result", text: "第 1 次" } }, scenario.steps[1]] })) });
    });
    const browserCheck = vi.fn(async (artifact) => {
      const result = await checkGeneratedPrototype(artifact, { timeoutMs: 30_000 });
      expect(result.suites.flatMap(({ suite }) => suite.results).filter((result) => result.status === "passed")).toHaveLength(2);
      return result.issues;
    });
    const repaired = await readAndRepairPrototype(root, repair, { brief, checkRuntime: browserCheck });
    expect(repair).toHaveBeenCalledTimes(1);
    expect(browserCheck).toHaveBeenCalledTimes(2);
    expect(browserCheck).toHaveBeenNthCalledWith(1, expect.anything(), { diagnostic: true });
    expect(repaired.interactions.map((scenario) => scenario.id)).toEqual(scenarios.map((scenario) => scenario.id));
  }, 40_000);

  it("keeps static selector failures blocking even when the one diagnostic replay passes", async () => {
    const root = fixture();
    writeManifest(root, { ...manifest, interactions: [{ ...interaction, steps: [{ action: "click", selector: "#missing-record" }] }] });
    const checkRuntime = vi.fn(async () => []);
    const repair = vi.fn(async (prompt: string) => { expect(prompt).toContain("静态门禁仍未通过"); });
    await expect(readAndRepairPrototype(root, repair, { checkRuntime })).rejects.toMatchObject({ code: "PROTOTYPE_QUALITY_FAILED" });
    expect(checkRuntime).toHaveBeenCalledTimes(1);
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it("uses failed browser facts to repair new-record lookup and mobile assertions in one bounded pass", async () => {
    const root = fixture();
    const page = html.replace(/<main>[\s\S]*<\/main><script>[\s\S]*<\/script>/, `<main>
      <h1>记录工具</h1><aside id="count">3</aside><input id="key"><button id="create">创建</button><p id="feedback" role="status"></p>
      <label>查询<input id="query"></label><select id="filter"><option value="all">全部</option><option value="done">已完成</option></select><ul id="rows"></ul>
      <div id="detail" hidden><span id="detail-key"></span><select id="status"><option value="new">待处理</option><option value="done">已完成</option></select><button id="update">更新</button><p id="detail-state"></p><button id="close">关闭</button></div>
      ${"<section>记录的创建、查询与状态更新说明</section>".repeat(100)}</main>
      <style>[hidden]{display:none!important}@media(max-width:600px){#count{display:none}}</style>
      <script>const rows=[{id:'seed1',key:'seedA',status:'new'},{id:'seed2',key:'seedB',status:'new'},{id:'seed3',key:'seedC',status:'new'}];let selected;
      const el=id=>document.getElementById(id);function render(){el('rows').innerHTML=rows.filter(row=>row.key.includes(el('query').value)&&(el('filter').value==='all'||row.status===el('filter').value)).map(row=>'<li data-record="'+row.id+'"><button data-open>'+row.key+' · '+row.status+'</button></li>').join('');el('count').textContent=rows.length}
      el('create').onclick=()=>{rows.unshift({id:'AUTO-'+Math.floor(Math.random()*1000000),key:el('key').value,status:'new'});el('feedback').textContent='已创建 '+el('key').value;render()};
      el('query').oninput=render;el('filter').onchange=render;el('rows').onclick=e=>{const row=e.target.closest('[data-record]');if(row){selected=rows.find(r=>r.id===row.dataset.record);el('detail-key').textContent=selected.key;el('detail').hidden=false;el('status').value=selected.status}};
      el('update').onclick=()=>{selected.status=el('status').value;el('detail-state').textContent=selected.status;render()};el('close').onclick=()=>el('detail').hidden=true;render();</script>`);
    writeFileSync(join(root, "artifact/index.html"), page);
    const scenarios: PrototypeInteraction[] = (["desktop", "mobile"] as const).map((viewport) => ({ id: `record-${viewport}`, label: `记录流程 ${viewport}`, description: "创建查询更新筛选", viewports: [viewport], steps: [{ action: "input", selector: "#key", value: "test-key" }, { action: "click", selector: "#create", expected: { selector: "#count", text: "4" } }, { action: "click", selector: '[data-record="GUESSED-ID"]' }], expected: { selector: "#rows", text: "test-key" } }));
    writeManifest(root, { ...manifest, interactions: scenarios });
    const evidence: Awaited<ReturnType<typeof checkGeneratedPrototype>>[] = [];
    const checkRuntime = vi.fn(async (artifact) => { const result = await checkGeneratedPrototype(artifact, { timeoutMs: 30_000, evidenceDirectory: join(root, "runtime-check") }); evidence.push(result); return result.issues; });
    const repair = vi.fn(async (prompt: string) => {
      expect(prompt).toContain('"matches":0');
      expect(prompt).toContain('"data-record":"AUTO-');
      expect(prompt).toContain('"selector":"#count"');
      expect(prompt).toContain('"visible":false');
      expect(prompt).toContain("本场景实际输入的稳定业务键");
      writeManifest(root, { ...manifest, interactions: scenarios.map((scenario) => ({ ...scenario, steps: [
        scenario.steps[0], { action: "click", selector: "#create", expected: { selector: "#feedback", text: "test-key" } },
        { action: "input", selector: "#query", value: "test-key", expected: { selector: "#rows", text: "test-key" } },
        { action: "click", selector: "#rows [data-open]", expected: { selector: "#detail", text: "test-key" } },
        { action: "select", selector: "#status", value: "done" }, { action: "click", selector: "#update", expected: { selector: "#detail-state", text: "done" } },
        { action: "click", selector: "#close" }, { action: "select", selector: "#filter", value: "done" }
      ], expected: { selector: "#rows", text: "test-key · done" } })) });
    });
    const result = await readAndRepairPrototype(root, repair, { checkRuntime });
    expect(result.interactions.map((scenario) => scenario.id)).toEqual(scenarios.map((scenario) => scenario.id));
    expect(evidence.map((result) => result.passed)).toEqual([false, true]);
    expect(repair).toHaveBeenCalledTimes(1);
    expect(checkRuntime).toHaveBeenCalledTimes(2);
    expect(JSON.parse(readFileSync(join(root, "runtime-check-before-repair/results.json"), "utf8")).passed).toBe(false);
    expect(JSON.parse(readFileSync(join(root, "runtime-check/results.json"), "utf8")).passed).toBe(true);
    // A separate "filter works" scenario must not disguise an incomplete journey.
    const source = { name: "记录工具", summary: "创建查询更新后筛选核对", scope: ["记录管理"], missing: [], materials: [], analysis: { projectKind: "web-app", users: ["用户"], questions: [], coreLoop: ["创建记录", "查询记录", "更新记录", "筛选核对"] } } as any;
    const brief = buildPrototypeBriefSnapshot(source, { version: 1, productType: "tool", audience: ["用户"], goal: source.summary, pageMap: [{ id: "main", title: "记录", route: "index.html", purpose: source.summary }], states: [{ id: "initial", label: "初始", description: "可操作", required: false }], visualDirection: { principles: ["清晰"], palette: ["中性"], typography: ["易读"], layout: ["工作区"], components: ["表单"] }, acceptanceCriteria: ["筛选结果与更新记录一致"] }, undefined, undefined, true);
    const complete = result.interactions.map(scenario => ({ ...scenario, requirementIds: brief.interactionRequirements.map(item => item.id), moduleIds: ["module-main"], fileDependencies: ["index.html"], journey: { goal: source.summary, outcome: "筛选结果含更新记录", checkpoints: [2, 3, 6, 8].map((step, index) => ({ step, requirementId: brief.interactionRequirements[index].id })) } }));
    writeManifest(root, { ...manifest, interactions: complete.map(scenario => ({ ...scenario, steps: scenario.steps.slice(0, 6), expected: { selector: "#detail-state", text: "done" } })) });
    const terminalRepair = vi.fn(async (prompt: string) => {
      expect(prompt).toContain("真实步骤序号");
      expect(prompt).toContain("requirement-4");
      expect(prompt).toContain("禁止以保存成功提示替代");
      writeManifest(root, { ...manifest, interactions: complete });
    });
    const terminal = await readAndRepairPrototype(root, terminalRepair, { brief, checkRuntime });
    expect(terminalRepair).toHaveBeenCalledTimes(1);
    expect(terminal.interactions.every(scenario => scenario.steps.at(-1)?.selector === "#filter")).toBe(true);
    expect(evidence.at(-1)?.passed).toBe(true);
  }, 45_000);

  it("normalizes legacy resource references without mutating or refreshing their snapshots", () => {
    const legacy = { variantCount: 2, starter: { id: "old-starter" }, designSystem: { id: "old-design" }, assetPacks: [{ id: "old-pack" }] } as unknown as PrototypeGenerationContext;
    const before = JSON.stringify(legacy);
    const repaired = prototypeRepairContext(legacy, "Repair list rendering");
    expect(repaired).toMatchObject({ variantCount: 1, request: "Repair list rendering", starter: { id: "old-starter", files: [] }, designSystem: { id: "old-design", files: [] }, assetPacks: [{ id: "old-pack", files: [] }] });
    expect(JSON.stringify(legacy)).toBe(before);
    expect(prototypeRepairContext(undefined, "Repair")).toBeUndefined();
    const withFiles = { ...legacy, starter: { ...legacy.starter!, files: [{ path: "index.html", content: "frozen" }] } } as PrototypeGenerationContext;
    expect(prototypeRepairContext(withFiles, "Repair")?.starter?.files).toEqual(withFiles.starter?.files);
  });

  it("feeds browser failures into the existing repair once and rechecks the edited files", async () => {
    const root = fixture();
    const checkRuntime = vi.fn().mockResolvedValueOnce(["mobile: 页面横向溢出", "原型依赖未提供的资源或 API：GET /api/records"]).mockResolvedValueOnce([]);
    const repair = vi.fn(async (prompt: string) => {
      expect(readFileSync(join(root, "QUALITY-FAILURES.md"), "utf8")).toContain("/api/records");
      expect(prompt).toContain("mobile: 页面横向溢出");
      expect(prompt).toContain("打开弹窗、菜单或目标页面");
      expect(prompt).toContain("先读取 QUALITY-REPAIR-FOCUS.json");
      expect(prompt).toContain("QUALITY-REPAIR-INPUT.json");
      const input = JSON.parse(readFileSync(join(root, "QUALITY-REPAIR-INPUT.json"), "utf8"));
      expect(input.failureReport).toMatchObject({ embedded: true, content: readFileSync(join(root, "QUALITY-FAILURES.md"), "utf8") });
    });
    await readAndRepairPrototype(root, repair, { checkRuntime });
    expect(repair).toHaveBeenCalledTimes(1);
    expect(checkRuntime).toHaveBeenCalledTimes(2);
    expect(() => readFileSync(join(root, ".quality-repair-checkpoint/index.html"))).toThrow();
    expect(() => readFileSync(join(root, "quality-repair-failed-artifact/index.html"))).toThrow();
  });

  it("rejects a still-broken runtime after one repair and propagates infrastructure errors without Agent retries", async () => {
    const root = fixture();
    const repair = vi.fn(async () => {});
    await expect(readAndRepairPrototype(root, repair, { checkRuntime: async () => ["未找到元素：#records"] })).rejects.toMatchObject({ code: "PROTOTYPE_RUNTIME_FAILED" });
    expect(repair).toHaveBeenCalledTimes(1);
    repair.mockClear();
    await expect(readAndRepairPrototype(root, repair, { checkRuntime: async () => { throw new Error("Chromium missing"); } })).rejects.toThrow("Chromium missing");
    expect(repair).not.toHaveBeenCalled();
  });

  it("keeps the initial scenario IDs when runtime repair tries to remove a failing scenario", async () => {
    const root = fixture();
    const another = { ...interaction, id: "another" };
    writeManifest(root, { ...manifest, interactions: [interaction, another] });
    await expect(readAndRepairPrototype(root, async () => writeManifest(root, manifest), {
      checkRuntime: async () => ["another: failed"]
    })).rejects.toThrow("another");
  });
  it("allows a candidate scenario to split into complete desktop and mobile interactions", async () => {
    const root = fixture();
    const flow = { ...interaction, id: "flow", expected: { selector: "#result", text: "Flow complete" } };
    writeManifest(root, { ...manifest, interactions: [interaction, flow] });
    const checkRuntime = vi.fn().mockResolvedValueOnce(["flow: failed"]).mockResolvedValueOnce([]);
    const repair = vi.fn(async () => writeManifest(root, {
      ...manifest,
      interactions: [
        interaction,
        { ...flow, id: "flow-desktop", viewports: ["desktop"] },
        { ...flow, id: "flow-mobile", viewports: ["mobile"] }
      ]
    }));
    const result = await readAndRepairPrototype(root, repair, { requiredInteractionIds: ["start"], checkRuntime });
    expect(result.interactions.map(item => item.id)).toEqual(["start", "flow-desktop", "flow-mobile"]);
    expect(checkRuntime).toHaveBeenCalledTimes(2);
  });

  it("rejects incomplete or unrelated replacements for an initial candidate scenario", async () => {
    for (const replacementIds of [["flow-desktop"], ["renamed-flow"]]) {
      const root = fixture();
      const flow = { ...interaction, id: "flow" };
      writeManifest(root, { ...manifest, interactions: [interaction, flow] });
      await expect(readAndRepairPrototype(root, async () => writeManifest(root, {
        ...manifest,
        interactions: [interaction, ...replacementIds.map(id => ({ ...flow, id, viewports: id.endsWith("-desktop") ? ["desktop"] : ["mobile"] }))]
      }), { checkRuntime: async () => ["flow: failed"] })).rejects.toThrow("flow");
    }
  });

  it("does not allow responsive descendants to replace a frozen interaction ID", async () => {
    const root = fixture();
    await expect(readAndRepairPrototype(root, async () => writeManifest(root, {
      ...manifest,
      interactions: [
        { ...interaction, id: "start-desktop", viewports: ["desktop"] },
        { ...interaction, id: "start-mobile", viewports: ["mobile"] }
      ]
    }), { requiredInteractionIds: ["start"], checkRuntime: async () => ["start: failed"] })).rejects.toThrow("start");
  });
  it("repairs a completeness finding only after new operational evidence covers its references and both viewports", async () => {
    const root = fixture();
    const checkRuntime = vi.fn(async () => []);
    const repair = vi.fn(async (prompt: string) => {
      expect(prompt).toContain("F-001 缺少需求证据交互：success、disabled");
      expect(prompt).toContain("F-001 缺少模块证据交互：purchases、sales、inventory");
      expect(prompt).toContain("F-001 缺少适用视口证据：desktop、mobile");
      expect(prompt).toContain("不得只给旧场景补元数据");
      writeManifest(root, { ...manifest, interactions: [
        interaction,
        evidenceInteraction("purchase-desktop", "desktop", ["success"], ["purchases", "inventory"]),
        evidenceInteraction("purchase-mobile", "mobile", ["success"], ["purchases", "inventory"]),
        evidenceInteraction("sales-desktop", "desktop", ["disabled"], ["sales", "inventory"]),
        evidenceInteraction("sales-mobile", "mobile", ["disabled"], ["sales", "inventory"])
      ] });
    });

    const result = await readAndRepairPrototype(root, repair, { repairFindings: [completenessFinding], frozenInteractions: [interaction], checkRuntime });

    expect(result.interactions).toHaveLength(5);
    expect(repair).toHaveBeenCalledTimes(1);
    expect(checkRuntime).toHaveBeenCalledTimes(1);
  });

  it("rejects metadata-only evidence and a repair that still lacks complete viewport coverage", async () => {
    const root = fixture();
    writeManifest(root, { ...manifest, interactions: [{ ...interaction, requirementIds: ["success", "disabled"], moduleIds: ["purchases", "sales", "inventory"] }] });
    const checkRuntime = vi.fn(async () => []);
    const repair = vi.fn(async () => writeManifest(root, { ...manifest, interactions: [
      interaction,
      evidenceInteraction("purchase-desktop", "desktop", ["success"], ["purchases", "inventory"]),
      evidenceInteraction("sales-desktop", "desktop", ["disabled"], ["sales"])
    ] }));

    await expect(readAndRepairPrototype(root, repair, { repairFindings: [completenessFinding], frozenInteractions: [interaction], checkRuntime })).rejects.toMatchObject({
      code: "PROTOTYPE_QUALITY_FAILED",
      message: expect.stringContaining("mobile")
    });
    expect(repair).toHaveBeenCalledTimes(1);
    expect(checkRuntime).not.toHaveBeenCalled();
  });

  it("accepts complete first-pass repair evidence without invoking the quality Agent", async () => {
    const root = fixture();
    writeManifest(root, { ...manifest, interactions: [
      interaction,
      evidenceInteraction("purchase-desktop", "desktop", ["success"], ["purchases", "inventory"]),
      evidenceInteraction("purchase-mobile", "mobile", ["success"], ["purchases", "inventory"]),
      evidenceInteraction("sales-desktop", "desktop", ["disabled"], ["sales", "inventory"]),
      evidenceInteraction("sales-mobile", "mobile", ["disabled"], ["sales", "inventory"])
    ] });
    const repair = vi.fn();
    const checkRuntime = vi.fn(async () => []);

    await readAndRepairPrototype(root, repair, { repairFindings: [completenessFinding], frozenInteractions: [interaction], checkRuntime });

    expect(repair).not.toHaveBeenCalled();
    expect(checkRuntime).toHaveBeenCalledTimes(1);
  });
  it("freezes readable candidate IDs before strict step validation and rejects dropping them", async () => {
    const root = fixture();
    const flow = { ...interaction, id: "inventory-flow", steps: [{ action: "click", selector: "#start", state: "ready" }] };
    writeManifest(root, { ...manifest, interactions: [interaction, flow] });
    const repair = vi.fn(async (prompt: string) => {
      expect(prompt).toContain("inventory-flow");
      expect(prompt).toContain("即使部分步骤字段不符合协议，也必须在其上局部修正");
      writeManifest(root, manifest);
    });

    await expect(readAndRepairPrototype(root, repair)).rejects.toMatchObject({
      code: "PROTOTYPE_QUALITY_FAILED",
      message: expect.stringContaining("inventory-flow")
    });
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it("allows a schema-invalid candidate ID to become complete responsive descendants", async () => {
    const root = fixture();
    const flow = { ...interaction, id: "inventory-flow", steps: [{ action: "click", selector: "#start", text: "invalid step field" }] };
    writeManifest(root, { ...manifest, interactions: [interaction, flow] });
    const repair = vi.fn(async () => writeManifest(root, {
      ...manifest,
      interactions: [
        interaction,
        { ...interaction, id: "inventory-flow-desktop", viewports: ["desktop"] },
        { ...interaction, id: "inventory-flow-mobile", viewports: ["mobile"] }
      ]
    }));

    const result = await readAndRepairPrototype(root, repair);

    expect(result.interactions.map(item => item.id)).toEqual(["start", "inventory-flow-desktop", "inventory-flow-mobile"]);
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it("deterministically excludes duplicate and illegal IDs from lenient freezing", async () => {
    const root = fixture();
    const invalidStep = [{ action: "click", selector: "#start", state: "ready" }];
    const keep = { ...interaction, id: "keep-me", label: "Keep candidate", description: "Preserve the candidate evidence", steps: invalidStep, expected: { selector: "#result", text: "Kept" } };
    const duplicate = { ...interaction, id: "duplicate", steps: invalidStep };
    writeManifest(root, {
      ...manifest,
      interactions: [interaction, keep, duplicate, duplicate, { ...interaction, id: " ", steps: invalidStep }, { ...interaction, id: "x".repeat(81), steps: invalidStep }]
    });
    const repair = vi.fn(async (prompt: string) => {
      const candidateLine = prompt.split("\n").find(line => line.includes("本轮候选中已识别的临时交互 ID")) || "";
      expect(candidateLine).toContain("keep-me");
      expect(candidateLine).not.toContain("duplicate");
      expect(candidateLine).not.toContain("x".repeat(81));
      writeManifest(root, { ...manifest, interactions: [interaction, { ...keep, steps: interaction.steps }] });
    });

    const result = await readAndRepairPrototype(root, repair);

    expect(result.interactions.map(item => item.id)).toEqual(["start", "keep-me"]);
    expect(repair).toHaveBeenCalledTimes(1);
  });
  it("preserves explicit viewport scope and rejects empty or unknown scopes", () => {
    const root = fixture();
    writeManifest(root, { ...manifest, interactions: [{ ...interaction, viewports: ["mobile"] }] });
    expect(readGeneratedPrototype(root).interactions?.[0].viewports).toEqual(["mobile"]);
    for (const viewports of [[], ["watch"]]) {
      writeManifest(root, { ...manifest, interactions: [{ ...interaction, viewports }] });
      expect(() => readGeneratedPrototype(root)).toThrow("viewports");
    }
  });
  it("rejects step-level viewport conditions instead of silently running them everywhere", () => {
    const root = fixture();
    writeManifest(root, { ...manifest, interactions: [{ ...interaction, viewports: ["desktop", "mobile"], steps: [{ action: "click", selector: "#start", viewports: ["mobile"] }] }] });
    expect(() => readGeneratedPrototype(root)).toThrow(/interactions\.0\.steps\.0.*viewports/);
  });
  it("keeps the planning brief when provider metadata is malformed", () => {
    const root = fixture();
    writeFileSync(join(root, "artifact/specpilot-brief.json"), JSON.stringify({ goal: 42 }));
    const fallback = { version: 1 as const, productType: "官网", audience: ["访客"], goal: "展示作品", pageMap: [{ id: "home", title: "首页", purpose: "展示", route: "/", primaryAction: "浏览" }], states: [{ id: "initial", label: "初始", description: "可浏览", required: true }], visualDirection: { principles: ["清晰"], palette: ["中性"], typography: ["易读"], layout: ["分区"], components: ["按钮"] }, acceptanceCriteria: ["可访问"] };
    expect(readGeneratedPrototype(root, fallback).brief).toEqual(fallback);
  });

  it("keeps the platform brief when provider metadata is valid but changed", () => {
    const root = fixture();
    const frozen = { version: 1 as const, productType: "SaaS", audience: ["运营人员"], goal: "处理订单", pageMap: [{ id: "orders", title: "订单", purpose: "处理订单", route: "index.html", primaryAction: "保存" }], states: [{ id: "initial", label: "初始", description: "等待操作", required: true }], visualDirection: { principles: ["高效"], palette: ["中性"], typography: ["易读"], layout: ["工作台"], components: ["表格"] }, acceptanceCriteria: ["订单可处理"] };
    writeFileSync(join(root, "artifact/specpilot-brief.json"), JSON.stringify({ ...frozen, goal: "Provider 改写后的目标" }));
    expect(readGeneratedPrototype(root, frozen).brief).toEqual(frozen);
  });

  it("accepts 13 existing interactions but keeps a bounded manifest", () => {
    const root = fixture();
    writeManifest(root, { ...manifest, interactions: Array.from({ length: 13 }, (_, i) => ({ ...interaction, id: "id-" + i })) });
    expect(readGeneratedPrototype(root).interactions).toHaveLength(13);
    writeManifest(root, { ...manifest, interactions: Array.from({ length: 25 }, (_, i) => ({ ...interaction, id: "id-" + i })) });
    expect(() => readGeneratedPrototype(root)).toThrow("interactions");
  });
  it("repairs missing frozen IDs once instead of blindly appending old contracts", async () => {
    const root = fixture();
    const repair = vi.fn(async () => writeManifest(root, { ...manifest, interactions: [interaction, { ...interaction, id: "filter", expected: { selector: "#result", text: "Filtered" } }] }));
    expect((await readAndRepairPrototype(root, repair, { requiredInteractionIds: ["start", "filter"] })).interactions).toHaveLength(2);
    expect(readFileSync(join(root, "QUALITY-FAILURES.md"), "utf8")).toContain("filter");
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it("keeps valid artifacts without invoking an Agent", async () => {
    const repair = vi.fn();
    const artifact = await readAndRepairPrototype(fixture(), repair);
    expect(artifact.interactions).toHaveLength(1);
    expect(repair).not.toHaveBeenCalled();
  });

  it("repairs the observed empty-step protocol failure with the exact validation path", async () => {
    const root = fixture();
    const interactions = [
      ...Array.from({ length: 5 }, (_, index) => ({ ...interaction, id: `start-${index}`, label: `Start ${index}`, description: `Start scenario ${index}`, expected: { selector: "#result", text: `Started ${index}` } })),
      { ...interaction, id: "start-empty", label: "Repair empty steps", description: "Repair the empty step list", steps: [], expected: { selector: "#result", text: "Empty repaired" } }
    ];
    writeManifest(root, { ...manifest, interactions });
    const repair = vi.fn(async (prompt: string) => {
      expect(prompt).toContain("QUALITY-FAILURES.md");
      expect(readFileSync(join(root, "QUALITY-FAILURES.md"), "utf8")).toContain("interactions.5.steps");
      writeManifest(root, { ...manifest, interactions: interactions.map(item => ({ ...item, steps: interaction.steps })) });
    });
    expect((await readAndRepairPrototype(root, repair)).files[0].content).toBe(html);
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it.each(["missing", "invalid-json", "duplicate-id"])("repairs %s contracts without dropping the quality gate", async (kind) => {
    const root = fixture();
    const path = join(root, "artifact/specpilot-interactions.json");
    if (kind === "missing") rmSync(path);
    if (kind === "invalid-json") writeFileSync(path, "{broken");
    if (kind === "duplicate-id") writeManifest(root, { ...manifest, interactions: [interaction, interaction] });
    const repair = vi.fn(async () => { writeManifest(root, manifest); });
    await readAndRepairPrototype(root, repair);
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it.each(["missing", "empty"])("restores frozen interaction context for a %s targeted contract", async (kind) => {
    const root = fixture();
    const contractPath = join(root, "artifact/specpilot-interactions.json");
    const frozen: PrototypeInteraction[] = [interaction, { ...interaction, id: "workspace-open-alerts", label: "Open alerts", description: "Open inventory alerts", expected: { selector: "#result", text: "Alerts opened" } }];
    mkdirSync(join(root, "current-artifact"));
    writeFileSync(join(root, "current-artifact/specpilot-interactions.json"), JSON.stringify({ ...manifest, interactions: frozen }));
    if (kind === "missing") rmSync(contractPath);
    else writeManifest(root, { ...manifest, interactions: [] });
    const repair = vi.fn(async (prompt: string) => {
      expect(prompt).toContain("current-artifact/specpilot-interactions.json");
      expect(prompt).toContain("workspace-open-alerts");
      expect(prompt).toContain("采购入库增加库存");
      expect(prompt).toContain("不得仅恢复旧契约后结束");
      writeManifest(root, { ...manifest, interactions: frozen });
    });
    const result = await readAndRepairPrototype(root, repair, {
      repairRequest: "采购入库增加库存，销售出库减少库存；库存不足时禁用并提示原因。",
      frozenInteractions: frozen
    });
    expect(result.interactions.map(item => item.id)).toEqual(["start", "workspace-open-alerts"]);
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it("passes all source quality problems into repair and validates the result", async () => {
    const root = fixture();
    writeFileSync(join(root, "artifact/index.html"), html.replace('name="viewport"', 'name="missing-viewport"'));
    const repair = vi.fn(async () => {
      expect(readFileSync(join(root, "QUALITY-FAILURES.md"), "utf8")).toContain("入口页面缺少响应式 viewport");
      writeFileSync(join(root, "artifact/index.html"), html);
    });
    await readAndRepairPrototype(root, repair);
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it("repairs an external JavaScript syntax error before starting browser validation", async () => {
    const root = fixture();
    writeFileSync(join(root, "artifact/app.js"), "const ready = true;\nfunction render() {\n  const result = ;\n}");
    const checkRuntime = vi.fn(async () => []);
    const repair = vi.fn(async (prompt: string) => {
      expect(prompt).toContain("app.js:3:18 JavaScript 语法错误：Unexpected token ';'");
      expect(prompt).toContain("代码片段：const result = ;");
      writeFileSync(join(root, "artifact/app.js"), "const ready = true;\nfunction render() { return ready; }\n");
    });

    await readAndRepairPrototype(root, repair, { checkRuntime });

    expect(repair).toHaveBeenCalledTimes(1);
    expect(checkRuntime).toHaveBeenCalledTimes(1);
  });

  it("stops after one repair and rejects remaining invalid steps", async () => {
    const root = fixture();
    writeManifest(root, { ...manifest, interactions: [{ ...interaction, steps: [] }] });
    const repair = vi.fn(async () => {});
    await expect(readAndRepairPrototype(root, repair)).rejects.toMatchObject({ code: "PROTOTYPE_ARTIFACT_INVALID" });
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it("propagates Agent execution failures without retrying indefinitely", async () => {
    const root = fixture();
    writeManifest(root, {});
    const error = new Error("Agent process failed");
    const repair = vi.fn(async () => { throw error; });
    await expect(readAndRepairPrototype(root, repair)).rejects.toBe(error);
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["timeout", new ProviderRuntimeError("AGENT_TIMEOUT", "repair timed out")],
    ["cancel", new ProviderRuntimeError("AGENT_CANCELLED", "repair cancelled")],
    ["provider failure", new ProviderRuntimeError("AGENT_EXECUTION_FAILED", "repair failed")],
    ["ordinary failure", new Error("repair crashed")]
  ])("atomically restores the pre-repair candidate after %s", async (_label, error) => {
    const root = fixture();
    const candidate = { ...manifest, interactions: [interaction, { ...interaction, id: "desktop-passed", expected: { selector: "#result", text: "Desktop passed" } }] };
    writeManifest(root, candidate);
    const repair = vi.fn(async () => {
      await new Promise(resolve => setTimeout(resolve, 5));
      writeFileSync(join(root, "artifact/index.html"), "damaged candidate");
      writeManifest(root, manifest);
      writeFileSync(join(root, "artifact/partial-write.js"), "partial");
      throw error;
    });
    const checkRuntime = vi.fn(async () => ["mobile navigation failed"]);
    await expect(readAndRepairPrototype(root, repair, { checkRuntime })).rejects.toBe(error);
    expect(readFileSync(join(root, "artifact/index.html"), "utf8")).toBe(html);
    expect(JSON.parse(readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8"))).toEqual(candidate);
    expect(() => readFileSync(join(root, "artifact/partial-write.js"))).toThrow();
    expect(readFileSync(join(root, "quality-repair-failed-artifact/index.html"), "utf8")).toBe("damaged candidate");
    expect(readFileSync(join(root, "quality-repair-failed-artifact/partial-write.js"), "utf8")).toBe("partial");
    expect(() => readFileSync(join(root, ".quality-repair-checkpoint/index.html"))).toThrow();
    expect(repair).toHaveBeenCalledTimes(1);
    expect(checkRuntime).toHaveBeenCalledTimes(1);
  });

  it("keeps a fully validated timeout candidate after the repair process has settled", async () => {
    const root = fixture();
    const flow = { ...interaction, id: "flow", expected: { selector: "#result", text: "Flow complete" } };
    writeManifest(root, { ...manifest, interactions: [interaction, flow] });
    mkdirSync(join(root, "current-artifact"));
    writeFileSync(join(root, "current-artifact/version.txt"), "formal-v4", "utf8");
    const timeout = new ProviderRuntimeError("AGENT_TIMEOUT", "repair timed out");
    let providerSettled = false;
    const checkRuntime = vi.fn(async () => {
      if (checkRuntime.mock.calls.length === 1) return ["flow: mobile navigation failed"];
      expect(providerSettled).toBe(true);
      return [];
    });
    const repair = vi.fn(async () => {
      await new Promise(resolve => setTimeout(resolve, 5));
      writeManifest(root, {
        ...manifest,
        interactions: [
          interaction,
          { ...flow, id: "flow-desktop", viewports: ["desktop"] },
          { ...flow, id: "flow-mobile", viewports: ["mobile"] }
        ]
      });
      writeFileSync(join(root, "artifact/repair-finished.txt"), "settled", "utf8");
      providerSettled = true;
      throw timeout;
    });

    const result = await readAndRepairPrototype(root, repair, { requiredInteractionIds: ["start"], checkRuntime });

    expect(result.interactions.map(item => item.id)).toEqual(["start", "flow-desktop", "flow-mobile"]);
    expect(readFileSync(join(root, "artifact/repair-finished.txt"), "utf8")).toBe("settled");
    expect(readFileSync(join(root, "current-artifact/version.txt"), "utf8")).toBe("formal-v4");
    expect(() => readFileSync(join(root, ".quality-repair-checkpoint/index.html"))).toThrow();
    expect(() => readFileSync(join(root, "quality-repair-failed-artifact/index.html"))).toThrow();
    expect(repair).toHaveBeenCalledTimes(1);
    expect(checkRuntime).toHaveBeenCalledTimes(2);
  });

  it("restores the first-pass candidate when the settled timeout candidate fails browser validation", async () => {
    const root = fixture();
    const flow = { ...interaction, id: "flow", expected: { selector: "#result", text: "Flow complete" } };
    const firstPass = { ...manifest, interactions: [interaction, flow] };
    writeManifest(root, firstPass);
    const timeout = new ProviderRuntimeError("AGENT_TIMEOUT", "repair timed out");
    const checkRuntime = vi.fn(async () => ["flow-mobile: menu still covers the primary action"]);
    const repair = vi.fn(async () => {
      writeManifest(root, {
        ...manifest,
        interactions: [
          interaction,
          { ...flow, id: "flow-desktop", viewports: ["desktop"] },
          { ...flow, id: "flow-mobile", viewports: ["mobile"] }
        ]
      });
      throw timeout;
    });

    await expect(readAndRepairPrototype(root, repair, { requiredInteractionIds: ["start"], checkRuntime })).rejects.toBe(timeout);

    expect(JSON.parse(readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8"))).toEqual(firstPass);
    expect(JSON.parse(readFileSync(join(root, "quality-repair-failed-artifact/specpilot-interactions.json"), "utf8")).interactions.map((item: PrototypeInteraction) => item.id)).toEqual(["start", "flow-desktop", "flow-mobile"]);
    expect(checkRuntime).toHaveBeenCalledTimes(2);
  });

  it("restores a timed-out syntax-invalid candidate without spending another browser run", async () => {
    const root = fixture();
    mkdirSync(join(root, "current-artifact"));
    writeFileSync(join(root, "current-artifact/version.txt"), "formal-v4", "utf8");
    const timeout = new ProviderRuntimeError("AGENT_TIMEOUT", "repair timed out");
    const checkRuntime = vi.fn(async () => ["mobile navigation failed"]);
    const repair = vi.fn(async () => {
      writeFileSync(join(root, "artifact/app.js"), "function render() { const result = ; }");
      throw timeout;
    });

    await expect(readAndRepairPrototype(root, repair, { checkRuntime })).rejects.toBe(timeout);

    expect(() => readFileSync(join(root, "artifact/app.js"))).toThrow();
    expect(readFileSync(join(root, "quality-repair-failed-artifact/app.js"), "utf8")).toContain("const result = ;");
    expect(readFileSync(join(root, "current-artifact/version.txt"), "utf8")).toBe("formal-v4");
    expect(checkRuntime).toHaveBeenCalledTimes(1);
  });

  it("restores a schema-invalid first-pass candidate when timeout output drops a captured ID", async () => {
    const root = fixture();
    const flow = { ...interaction, id: "inventory-flow", steps: [{ action: "click", selector: "#start", state: "ready" }] };
    const firstPass = { ...manifest, interactions: [interaction, flow] };
    writeManifest(root, firstPass);
    mkdirSync(join(root, "current-artifact"));
    writeFileSync(join(root, "current-artifact/version.txt"), "formal-v5", "utf8");
    const timeout = new ProviderRuntimeError("AGENT_TIMEOUT", "repair timed out");
    const repair = vi.fn(async () => {
      writeManifest(root, manifest);
      throw timeout;
    });

    await expect(readAndRepairPrototype(root, repair)).rejects.toBe(timeout);

    expect(JSON.parse(readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8"))).toEqual(firstPass);
    expect(JSON.parse(readFileSync(join(root, "quality-repair-failed-artifact/specpilot-interactions.json"), "utf8"))).toEqual(manifest);
    expect(readFileSync(join(root, "current-artifact/version.txt"), "utf8")).toBe("formal-v5");
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it("restores the first-pass candidate when timed-out repair evidence remains incomplete", async () => {
    const root = fixture();
    const firstPass = JSON.parse(JSON.stringify(manifest));
    mkdirSync(join(root, "current-artifact"));
    writeFileSync(join(root, "current-artifact/version.txt"), "formal-v7", "utf8");
    const timeout = new ProviderRuntimeError("AGENT_TIMEOUT", "repair timed out");
    const checkRuntime = vi.fn(async () => []);
    const repair = vi.fn(async () => {
      writeManifest(root, { ...manifest, interactions: [interaction, evidenceInteraction("purchase-desktop", "desktop", ["success"], ["purchases", "inventory"])] });
      throw timeout;
    });

    await expect(readAndRepairPrototype(root, repair, { repairFindings: [completenessFinding], frozenInteractions: [interaction], checkRuntime })).rejects.toBe(timeout);

    expect(JSON.parse(readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8"))).toEqual(firstPass);
    expect(readFileSync(join(root, "current-artifact/version.txt"), "utf8")).toBe("formal-v7");
    expect(checkRuntime).not.toHaveBeenCalled();
  });

  it.each([
    ["cancellation", new ProviderRuntimeError("AGENT_CANCELLED", "repair cancelled")],
    ["provider failure", new ProviderRuntimeError("AGENT_EXECUTION_FAILED", "repair failed")],
    ["ordinary failure", new Error("repair crashed")]
  ])("restores without validating a complete candidate after %s", async (_label, error) => {
    const root = fixture();
    const flow = { ...interaction, id: "flow", expected: { selector: "#result", text: "Flow complete" } };
    const firstPass = { ...manifest, interactions: [interaction, flow] };
    writeManifest(root, firstPass);
    const checkRuntime = vi.fn().mockResolvedValueOnce(["flow: mobile navigation failed"]).mockResolvedValueOnce([]);
    const repair = vi.fn(async () => {
      writeManifest(root, {
        ...manifest,
        interactions: [
          interaction,
          { ...flow, id: "flow-desktop", viewports: ["desktop"] },
          { ...flow, id: "flow-mobile", viewports: ["mobile"] }
        ]
      });
      throw error;
    });

    await expect(readAndRepairPrototype(root, repair, { requiredInteractionIds: ["start"], checkRuntime })).rejects.toBe(error);

    expect(JSON.parse(readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8"))).toEqual(firstPass);
    expect(checkRuntime).toHaveBeenCalledTimes(1);
  });

  it.each(["AGENT_TIMEOUT", "AGENT_CANCELLED"])("propagates %s from the single quality repair without a second attempt", async (code) => {
    const root = fixture();
    writeManifest(root, {});
    const error = new ProviderRuntimeError(code, code === "AGENT_TIMEOUT" ? "repair timed out" : "repair cancelled");
    const repair = vi.fn(async () => { throw error; });
    await expect(readAndRepairPrototype(root, repair)).rejects.toBe(error);
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it("keeps the focused repair prompt and timeout independently bounded", () => {
    const prompt = prototypeQualityRepairPrompt("x".repeat(20_000), {
      repairRequest: "y".repeat(20_000),
      frozenInteractions: Array.from({ length: 24 }, (_, index) => ({ ...interaction, id: `frozen-${index}`, description: "z".repeat(2_000) })),
      requiredWiring: { links: ["/history"], fields: ["input:query"], handlers: ["script:click"], selectors: ["#query"], headings: ["工作台"] }
    });
    expect(PROTOTYPE_QUALITY_REPAIR_TIMEOUT_MS).toBe(300_000);
    expect(prompt.length).toBeLessThan(32_000);
    expect(prompt).toContain("一次有界质量修复");
    expect(prompt).toContain("禁止写在 step 上");
    expect(prompt).toContain("-desktop / -mobile");
    expect(prompt).toContain("本次局部修复目标");
    expect(prompt).toContain("冻结交互 ID");
    expect(prompt).toContain("禁止用 current-artifact 覆盖或回退它");
    expect(prompt).toContain("existing-project wiring 基线");
    expect(prompt).toContain("/history");
  });

  it("persists repair-ledger.json across failed quality passes and injects short-term failure memory into subsequent repair prompts", async () => {
    const root = fixture();
    mkdirSync(join(root, "current-artifact"), { recursive: true });
    writeFileSync(join(root, "current-artifact/index.html"), html);
    writeFileSync(join(root, "current-artifact/specpilot-interactions.json"), JSON.stringify(manifest));
    writeFileSync(join(root, "artifact/index.html"), `${html}<!-- modified -->`);

    const firstPrompts: string[] = [];
    await expect(
      readAndRepairPrototype(
        root,
        async (prompt) => {
          firstPrompts.push(prompt);
        },
        { checkRuntime: async () => ["desktop: 按钮 #submit-btn 不可见"] }
      )
    ).rejects.toMatchObject({ code: "PROTOTYPE_RUNTIME_FAILED" });

    const ledgerAfterFirstRun = readRepairLedger(prototypeRepairLedgerPath(root));
    expect(ledgerAfterFirstRun.entries).toHaveLength(2);
    expect(ledgerAfterFirstRun.entries[0]).toMatchObject({
      attempt: 1,
      stage: "prototype-quality",
      code: "PROTOTYPE_RUNTIME_FAILED",
      modifiedFiles: ["index.html"]
    });
    expect(firstPrompts[0]).toContain("历史失败记忆（repair-ledger.json");
    expect(firstPrompts[0]).toContain("index.html");
    expect(firstPrompts[0]).toContain("按钮 #submit-btn 不可见");
  });
});
