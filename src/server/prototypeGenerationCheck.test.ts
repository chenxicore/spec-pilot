// @vitest-environment node
import { describe, expect, it } from "vitest";
import { capturePrototypeStateScreenshots, checkGeneratedPrototype } from "./prototypeGenerationCheck";
import type { PrototypeArtifact } from "../domain/project/types";

const artifact = (body: string, interactions: PrototypeArtifact["interactions"]): Pick<PrototypeArtifact, "entryPath" | "files" | "interactions"> => ({
  entryPath: "index.html",
  files: [{ path: "index.html", mimeType: "text/html", content: '<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>[hidden]{display:none!important}</style></head><body>' + body + "</body></html>" }],
  interactions
});
const add = { id: "add", label: "Add", description: "Add a record", steps: [{ action: "click" as const, selector: "#add" }], expected: { selector: "#records li", text: "Record" } };
const localList = '<button id="add">Add</button><ul id="records"></ul><script>document.querySelector("#add").onclick=()=>{const li=document.createElement("li");li.textContent="Record";document.querySelector("#records").append(li)}</script>';

describe("generated prototype browser execution", () => {
  it.each(["iframe", "navigation", "state"] as const)("uses rendered line/cell text for %s assertions in both viewports", async path => {
    const content = '<table><tbody><tr id="record"><td><b>REC-42</b><br><small>设备校验记录</small></td><td><div>已保存</div></td></tr></tbody></table>';
    const interaction = { id: "record", label: "保存记录", description: "验证完整记录键和可见结果", stateId: "success", steps: [{ action: "click" as const, selector: path === "navigation" ? 'a[href="records.html"]' : "#run" }], expected: { selector: "#record", text: "REC-42\n设备校验记录\t已保存" } };
    const input = path === "navigation"
      ? artifact('<a href="records.html">记录</a>', [interaction])
      : artifact('<button id="run">保存</button><div id="output"></div><script>document.querySelector("#run").onclick=()=>document.querySelector("#output").innerHTML=' + JSON.stringify(content) + '</script>', [interaction]);
    if (path === "navigation") input.files.push({ path: "records.html", mimeType: "text/html", content: '<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body>' + content + '</body></html>' });
    if (path === "state") {
      const captured = await capturePrototypeStateScreenshots({ ...input, brief: { states: [{ id: "success", label: "已保存", description: "记录已保存", required: true }] } } as Pick<PrototypeArtifact, "entryPath" | "files" | "interactions" | "brief">, { timeoutMs: 20_000 });
      expect(captured.evidence).toEqual({ expectedCount: 2, capturedCount: 2, missing: [] });
    } else {
      const checked = await checkGeneratedPrototype(input, { timeoutMs: 20_000 });
      expect(checked.issues).toEqual([]);
      expect(checked.suites.flatMap(suite => suite.suite.results).map(result => result.status)).toEqual(["passed", "passed"]);
    }
  }, 25_000);

  it.each(["iframe", "navigation", "state"] as const)("rejects hidden or source-only business evidence in %s", async path => {
    const content = '<p id="record">REC-99<span hidden>REC-42</span><span style="display:none">REC-42</span><span style="visibility:hidden">REC-42</span><span style="opacity:0">REC-42</span><span aria-hidden="true">REC-42</span><span inert>REC-42</span><script type="application/json">"REC-42"</script><style>/* REC-42 */</style><template>REC-42</template></p>';
    const interaction = { id: "record", label: "记录结果", description: "隐藏内容不计为业务结果", stateId: "success", steps: [{ action: "click" as const, selector: path === "navigation" ? 'a[href="records.html"]' : "#run" }], expected: { selector: "#record", text: "REC-42" } };
    const input = path === "navigation" ? artifact('<a href="records.html">记录</a>', [interaction]) : artifact('<button id="run">核对</button>' + content, [interaction]);
    if (path === "navigation") input.files.push({ path: "records.html", mimeType: "text/html", content: '<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body>' + content + '</body></html>' });
    if (path === "state") {
      const captured = await capturePrototypeStateScreenshots({ ...input, brief: { states: [{ id: "success", label: "已保存", description: "记录已保存", required: true }] } } as Pick<PrototypeArtifact, "entryPath" | "files" | "interactions" | "brief">, { timeoutMs: 20_000 });
      expect(captured.screenshots).toHaveLength(0);
      expect(captured.evidence.missing).toHaveLength(2);
      expect(captured.evidence.missing.every(item => item.reason.includes("结果文字不包含"))).toBe(true);
    } else {
      const checked = await checkGeneratedPrototype(input, { timeoutMs: 20_000 });
      expect(checked.passed).toBe(false);
      expect(checked.suites.flatMap(suite => suite.suite.results).map(result => result.status)).toEqual(["failed", "failed"]);
      expect(checked.suites.flatMap(suite => suite.suite.results).every(result => result.message.includes("结果文字不包含"))).toBe(true);
    }
  }, 25_000);

  it("returns the first mobile diagnostic failure while formal acceptance still checks every scenario and viewport", async () => {
    const input = artifact(localList + '<style>@media(max-width:600px){#narrowControl{display:none}}</style><button id="narrowControl">Visible on desktop</button>', [
      { id: "responsive-failure", label: "Responsive action", description: "Use an actual visible control", steps: [{ action: "click", selector: "#narrowControl" }], expected: { selector: "#narrowControl", text: "Visible on desktop" } }, add
    ]);
    const diagnostic = await checkGeneratedPrototype(input, { diagnostic: true, timeoutMs: 20_000 });
    expect(diagnostic.passed).toBe(false); expect(diagnostic.diagnosticOnly).toBe(true); expect(diagnostic.suites).toHaveLength(1);
    expect(diagnostic.suites[0].viewport).toBe("mobile");
    expect(diagnostic.suites[0].suite.results).toHaveLength(1);
    expect(diagnostic.suites[0].suite.results[0]).toMatchObject({ interactionId: "responsive-failure", status: "failed", diagnostic: { step: 1 } });
    expect(diagnostic.issues.join("\n")).toContain("未执行的场景和视口仍须正式验收");
    expect(diagnostic.issues.join("\n")).not.toContain("缺少页面布局检查");
    expect(diagnostic.issues.join("\n")).not.toContain("add: 没有通过");
    const formal = await checkGeneratedPrototype(input, { timeoutMs: 20_000 });
    expect(formal.passed).toBe(false); expect(formal.suites.map(suite => suite.viewport)).toEqual(["desktop", "mobile"]);
    expect(formal.suites.flatMap(suite => suite.suite.results)).toHaveLength(4);
    expect(formal.suites[1].suite.results.find(result => result.interactionId === "add")?.status).toBe("passed");
  }, 30_000);
  it("serves UTF-8 text even when the generated HTML omits its charset", async () => {
    const result = await checkGeneratedPrototype(artifact('<button id="add">添加任务</button>', [
      { ...add, expected: { selector: "#add", text: "添加任务" } }
    ]));
    expect(result.issues).toEqual([]);
  }, 20_000);

  it("runs real list rendering independently at both viewports and handles mobile-only controls", async () => {
    const input = artifact(localList + '<style>#menu{display:none}@media(max-width:600px){#menu{display:block}}</style><button id="menu">Menu</button>', [
      add, { ...add, id: "fresh-add", expected: { selector: "#records", text: "Record" } },
      { id: "menu", label: "Menu", description: "Mobile menu", viewports: ["mobile"], steps: [{ action: "click", selector: "#menu" }], expected: { selector: "#menu", text: "Menu" } }
    ]);
    const result = await checkGeneratedPrototype(input);
    expect(result.issues).toEqual([]);
    expect(result.suites).toHaveLength(2);
    expect(result.suites[0].suite.results.find(item => item.interactionId === "menu")?.status).toBe("skipped");
  }, 20_000);

  it("ignores intentional off-canvas drawers and scroll containers when checking overflow", async () => {
    const input = artifact(`${localList}<aside id="drawer"><pre><code>${"x".repeat(1200)}</code></pre></aside><style>aside{position:fixed;right:-320px;width:320px}pre{overflow-x:auto;max-width:100%}code{white-space:pre}</style>`, [add]);
    const result = await checkGeneratedPrototype(input);
    expect(result.issues).not.toContain("desktop: 页面横向溢出");
    expect(result.issues).not.toContain("mobile: 页面横向溢出");
  }, 20_000);

  it.each(["history.html", "history.html?mode=compact#records"])("follows a real local HTML link to %s and checks the destination instead of suppressing navigation", async (href) => {
    const input = artifact(`<main><a href="${href}">查看历史</a></main>`, [{ id: "history", label: "查看历史", description: "从入口进入历史", steps: [{ action: "click", selector: `a[href="${href}"]` }], expected: { selector: "#historyPage", text: "历史记录" } }]);
    input.files.push({ path: "history.html", mimeType: "text/html", content: '<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body><main id="historyPage">历史记录</main></body></html>' });
    const result = await checkGeneratedPrototype(input);
    expect(result.passed).toBe(true);
    expect(result.suites.flatMap(({ suite }) => suite.results).filter((item) => item.interactionId === "history").map((item) => item.status)).toEqual(["passed", "passed"]);
  }, 20_000);

  it("executes hash navigation on the same document without requesting a fabricated HTML file", async () => {
    const input = artifact('<main><a href="index.html#records">查看记录</a><p id="records">等待查看</p></main><script>window.addEventListener("hashchange",()=>{document.querySelector("#records").textContent=location.hash==="#records"?"记录视图已打开":"等待查看"})</script>', [
      { id: "records", label: "查看记录", description: "打开同一文档的记录视图", steps: [{ action: "click", selector: 'a[href="index.html#records"]' }], expected: { selector: "#records", text: "记录视图已打开" } }
    ]);
    const result = await checkGeneratedPrototype(input);
    expect(result.issues).toEqual([]);
    expect(result.suites.flatMap(({ suite }) => suite.results).map(item => item.status)).toEqual(["passed", "passed"]);
  }, 20_000);

  it("catches missing list rendering, absent controls, backend dependency and mobile overflow", async () => {
    const input = artifact('<button id="add" onclick="fetch(\'/api/records\').catch(()=>{})">Add</button><ul id="records"></ul><style>@media(max-width:600px){body{min-width:900px}}</style>', [
      { ...add, viewports: ["mobile"] },
      { ...add, id: "complete", viewports: ["mobile"], steps: [{ action: "click", selector: "#records input" }] }
    ]);
    const result = await checkGeneratedPrototype(input);
    expect(result.passed).toBe(false);
    expect(result.issues.join("\n")).toContain("GET /api/records");
    expect(result.issues.join("\n")).toContain("页面横向溢出");
    expect(result.issues.join("\n")).toContain("#records li");
    expect(result.issues.join("\n")).toContain("#records input");
  }, 25_000);

  it("stops a timed-out or cancelled check and releases its browser", async () => {
    const input = artifact(localList, [{ ...add, steps: [{ action: "click", selector: "#missing" }] }]);
    await expect(checkGeneratedPrototype(input, { timeoutMs: 200 })).rejects.toThrow();
    await expect(checkGeneratedPrototype(input, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect((await checkGeneratedPrototype(artifact(localList, [add]))).passed).toBe(true);
  }, 20_000);

  it("captures required state screenshots from the executable interaction contract", async () => {
    const input = {
      ...artifact('<button id="add">Add</button><p id="status">待处理</p><script>document.querySelector("#add").onclick=()=>document.querySelector("#status").textContent="已完成"</script>', [{ id: "complete", label: "完成", description: "完成动作", stateId: "success", steps: [{ action: "click", selector: "#add" }], expected: { selector: "#status", text: "已完成" } }]),
      brief: { states: [{ id: "success", label: "成功", description: "动作完成", required: true }] }
    } as Pick<PrototypeArtifact, "entryPath" | "files" | "interactions" | "brief">;
    const result = await capturePrototypeStateScreenshots(input);
    expect(result.screenshots).toHaveLength(2);
    expect(result.screenshots.map(item => `${item.stateId}:${item.viewport}`)).toEqual(["success:desktop", "success:mobile"]);
    expect(result.screenshots.every(item => item.dataUrl.startsWith("data:image/png;base64,"))).toBe(true);
    expect(result.evidence).toEqual({ expectedCount: 2, capturedCount: 2, missing: [] });
    const limited = await capturePrototypeStateScreenshots(input, { maxStates: 0 });
    expect(limited.evidence).toMatchObject({ expectedCount: 2, capturedCount: 0, missing: [
      expect.objectContaining({ viewport: "desktop", reason: "超过本次状态截图采集上限" }),
      expect.objectContaining({ viewport: "mobile", reason: "超过本次状态截图采集上限" })
    ] });
  }, 20_000);

  it("records partial screenshot failures and unmapped required states instead of silently dropping them", async () => {
    const input = {
      ...artifact('<button id="add">Add</button><p id="status">待处理</p><script>document.querySelector("#add").onclick=()=>document.querySelector("#status").textContent="已完成"</script>', [
        { id: "complete", label: "完成", description: "完成动作", stateId: "success", steps: [{ action: "click", selector: "#add" }], expected: { selector: "#status", text: "已完成" } },
        { id: "broken", label: "失败动作", description: "断言失败", stateId: "error", viewports: ["mobile"], steps: [{ action: "click", selector: "#add" }], expected: { selector: "#status", text: "错误" } }
      ]),
      brief: { states: [
        { id: "initial", label: "初始", description: "入口首屏", required: true },
        { id: "success", label: "成功", description: "动作完成", required: true },
        { id: "error", label: "错误", description: "错误反馈", required: true },
        { id: "empty", label: "空态", description: "无记录", required: true }
      ] }
    } as Pick<PrototypeArtifact, "entryPath" | "files" | "interactions" | "brief">;
    const result = await capturePrototypeStateScreenshots(input);
    expect(result.screenshots).toHaveLength(2);
    expect(result.evidence).toMatchObject({ expectedCount: 5, capturedCount: 2 });
    expect(result.evidence.missing).toHaveLength(3);
    expect(result.evidence.missing).toEqual(expect.arrayContaining([
      expect.objectContaining({ stateId: "error", viewport: "mobile", interactionId: "broken", reason: expect.stringContaining("结果文字不包含") }),
      expect.objectContaining({ stateId: "empty", viewport: "desktop", reason: "必需状态没有可执行交互映射" }),
      expect.objectContaining({ stateId: "empty", viewport: "mobile", reason: "必需状态没有可执行交互映射" })
    ]));
  }, 20_000);

  it("records exhausted capture budgets as missing evidence and still honors cancellation", async () => {
    const input = { ...artifact('<button id="add">Add</button><p id="status">Done</p>', [{ id: "done", label: "成功", description: "结果", stateId: "success", steps: [{ action: "click", selector: "#add" }], expected: { selector: "#status", text: "Done" } }]), brief: { states: [{ id: "success", label: "成功", description: "动作完成", required: true }] } } as Pick<PrototypeArtifact, "entryPath" | "files" | "interactions" | "brief">;
    const result = await capturePrototypeStateScreenshots(input, { timeoutMs: 0 });
    expect(result.screenshots).toHaveLength(0);
    expect(result.evidence).toMatchObject({ expectedCount: 2, capturedCount: 0 });
    expect(result.evidence.missing.every(item => item.reason.includes("预算已用尽"))).toBe(true);
    await expect(capturePrototypeStateScreenshots(input, { signal: AbortSignal.abort() })).rejects.toThrow();
  }, 15_000);

  it("does not retain a state screenshot when an attribute fails or a hidden target is absent", async () => {
    const input = {
      ...artifact('<button id="run">Run</button><p id="status" data-phase="pending">等待</p><script>document.querySelector("#run").onclick=()=>{const status=document.querySelector("#status");status.textContent="完成";status.dataset.phase="done"}</script>', [
        { id: "valid", label: "正确状态", description: "属性已更新", stateId: "success", viewports: ["mobile"], steps: [{ action: "click", selector: "#run" }], expected: { selector: "#status", text: "完成", attribute: { name: "data-phase", value: "done" } } },
        { id: "bad-attribute", label: "错误属性", description: "属性断言失败", stateId: "attribute-error", viewports: ["mobile"], steps: [{ action: "click", selector: "#run" }], expected: { selector: "#status", text: "完成", attribute: { name: "data-phase", value: "saved" } } },
        { id: "missing-hidden", label: "目标缺失", description: "隐藏元素必须存在", stateId: "hidden", viewports: ["mobile"], steps: [{ action: "click", selector: "#run" }], expected: { selector: "#missing", hidden: true } }
      ]),
      brief: { states: [
        { id: "success", label: "正确状态", description: "属性已更新", required: true },
        { id: "attribute-error", label: "错误属性", description: "属性断言失败", required: true },
        { id: "hidden", label: "目标缺失", description: "隐藏元素必须存在", required: true }
      ] }
    } as Pick<PrototypeArtifact, "entryPath" | "files" | "interactions" | "brief">;
    const result = await capturePrototypeStateScreenshots(input);
    expect(result.evidence).toMatchObject({ expectedCount: 3, capturedCount: 1 });
    expect(result.screenshots.map((shot) => shot.stateId)).toEqual(["success"]);
    expect(result.evidence.missing).toEqual(expect.arrayContaining([
      expect.objectContaining({ stateId: "attribute-error", reason: expect.stringContaining("结果属性不等于") }),
      expect.objectContaining({ stateId: "hidden", interactionId: "missing-hidden" })
    ]));
  }, 25_000);

  it("does not count state screenshots backed by missing or external resources", async () => {
    for (const [resource, diagnostic] of [
      ['<link rel="stylesheet" href="/missing.css">', "GET /missing.css"],
      ['<script src="http://127.0.0.1:9/remote.js"></script>', "原型依赖外部网络"]
    ]) {
      const input = {
        ...artifact(`${resource}<button id="run">Run</button><p id="status">就绪</p>`, [
          { id: "ready", label: "就绪", description: "核对页面状态", stateId: "ready", steps: [{ action: "click", selector: "#run" }], expected: { selector: "#status", text: "就绪" } }
        ]),
        brief: { states: [{ id: "ready", label: "就绪", description: "页面已加载", required: true }] }
      } as Pick<PrototypeArtifact, "entryPath" | "files" | "interactions" | "brief">;
      const gate = await checkGeneratedPrototype(input);
      expect(gate.issues.some((issue) => issue.includes(diagnostic))).toBe(true);
      const result = await capturePrototypeStateScreenshots(input);
      expect(result.evidence).toMatchObject({ expectedCount: 2, capturedCount: 0 });
      expect(result.evidence.missing).toHaveLength(2);
      expect(result.evidence.missing.every((item) => item.reason.includes(diagnostic))).toBe(true);
    }
  }, 20_000);

  it("does not count a state screenshot when its action throws an uncaught script error", async () => {
    const input = {
      ...artifact('<button id="run" onclick="throw new Error(\'fixture-boom\')">Run</button><p id="status">就绪</p>', [
        { id: "ready", label: "就绪", description: "核对页面状态", stateId: "ready", steps: [{ action: "click", selector: "#run" }], expected: { selector: "#status", text: "就绪" } }
      ]),
      brief: { states: [{ id: "ready", label: "就绪", description: "页面已加载", required: true }] }
    } as Pick<PrototypeArtifact, "entryPath" | "files" | "interactions" | "brief">;
    const gate = await checkGeneratedPrototype(input);
    expect(gate.issues.some((issue) => issue.includes("JavaScript: fixture-boom"))).toBe(true);
    const result = await capturePrototypeStateScreenshots(input);
    expect(result.evidence).toMatchObject({ expectedCount: 2, capturedCount: 0 });
    expect(result.evidence.missing).toHaveLength(2);
    expect(result.evidence.missing.every((item) => item.reason.includes("JavaScript: fixture-boom"))).toBe(true);
  }, 20_000);

  it("records website above-fold title and primary action evidence", async () => {
    const input = {
      ...artifact('<main><h1>见山影像</h1><p>记录真实项目</p><button id="start">开始浏览</button><p id="status">等待</p><script>document.querySelector("#start").onclick=()=>document.querySelector("#status").textContent="已开始"</script></main>', [{ id: "start", label: "开始", description: "开始浏览", steps: [{ action: "click", selector: "#start" }], expected: { selector: "#status", text: "已开始" } }]),
      brief: { version: 1 as const, productType: "website", audience: ["访客"], goal: "浏览作品", pageMap: [{ id: "main", title: "首页", purpose: "浏览作品", route: "index.html" }], states: [{ id: "initial", label: "初始", description: "等待", required: true }], visualDirection: { principles: [], palette: [], typography: [], layout: [], components: [] }, acceptanceCriteria: [] }
    } as Pick<PrototypeArtifact, "entryPath" | "files" | "interactions" | "brief">;
    const result = await checkGeneratedPrototype(input);
    expect(result.issues).not.toContain(expect.stringContaining("首屏主标题或主行动不可见"));
    expect(result.suites[0].suite.checks.viewports[0].aboveFold).toMatchObject({ passed: true, titleVisible: true, actionVisible: true });
  }, 25_000);

  it("recognizes Chinese website product types for above-fold evidence", async () => {
    const input = {
      ...artifact('<main><h1>品牌官网</h1><button id="start">开始浏览</button><p id="status">等待</p></main>', [{ id: "start", label: "开始", description: "开始浏览", steps: [{ action: "click", selector: "#start" }], expected: { selector: "#status", text: "等待" } }]),
      brief: { version: 1 as const, productType: "展示官网", audience: ["访客"], goal: "浏览内容", pageMap: [{ id: "main", title: "首页", purpose: "浏览内容", route: "index.html" }], states: [{ id: "initial", label: "初始", description: "等待", required: true }], visualDirection: { principles: [], palette: [], typography: [], layout: [], components: [] }, acceptanceCriteria: [] }
    } as Pick<PrototypeArtifact, "entryPath" | "files" | "interactions" | "brief">;
    const result = await checkGeneratedPrototype(input);
    expect(result.issues).not.toContain(expect.stringContaining("首屏主标题或主行动不可见"));
    expect(result.suites[0].suite.checks.viewports[0].aboveFold).toMatchObject({ passed: true });
  }, 25_000);

  it("fails a website when the primary action is below the first viewport", async () => {
    const input = {
      ...artifact('<main><h1>见山影像</h1><div style="margin-top:1200px"><button id="start">开始浏览</button></div><p id="status">等待</p><script>document.querySelector("#start").onclick=()=>document.querySelector("#status").textContent="已开始"</script></main>', [{ id: "start", label: "开始", description: "开始浏览", steps: [{ action: "click", selector: "#start" }], expected: { selector: "#status", text: "已开始" } }]),
      brief: { version: 1 as const, productType: "website", audience: ["访客"], goal: "浏览作品", pageMap: [{ id: "main", title: "首页", purpose: "浏览作品", route: "index.html" }], states: [{ id: "initial", label: "初始", description: "等待", required: true }], visualDirection: { principles: [], palette: [], typography: [], layout: [], components: [] }, acceptanceCriteria: [] }
    } as Pick<PrototypeArtifact, "entryPath" | "files" | "interactions" | "brief">;
    const result = await checkGeneratedPrototype(input);
    expect(result.issues.some(issue => issue.includes("首屏主标题或主行动不可见"))).toBe(true);
    expect(result.suites[0].suite.checks.viewports[0].aboveFold).toMatchObject({ passed: false, titleVisible: true, actionVisible: false });
  }, 25_000);
});
