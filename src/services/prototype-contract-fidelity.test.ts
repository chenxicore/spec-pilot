// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkGeneratedPrototype, capturePrototypeStateScreenshots } from "../server/prototypeGenerationCheck";
import { executeWorkspaceBrowserSuite } from "../server/workspaceBrowserValidation";
import { prototypeQualityIssues } from "./prototypeQuality";
import { normalizePrototypeManifest, readGeneratedPrototype, readCandidateInteractionIds } from "./prototypeWorkspaceIO";

const roots: string[] = [];
const servers: Server[] = [];
const html = '<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>[hidden]{display:none!important}</style></head><body><main><button id="start">Start</button><button id="finish">Finish</button><p id="stage">Waiting</p><p id="final">Waiting</p><p id="hidden" hidden>Hidden</p><input id="empty" value=""><button id="disabled" disabled>Disabled</button></main><script>document.querySelector("#start").onclick=()=>{document.querySelector("#stage").textContent="Created"};document.querySelector("#finish").onclick=()=>{document.querySelector("#final").textContent="Done"};</script></body></html>';

function fixture(steps: unknown[], extra: Record<string, unknown> = {}) {
  const root = mkdtempSync(join(tmpdir(), "specpilot-contract-fidelity-")); roots.push(root);
  mkdirSync(join(root, "artifact"));
  writeFileSync(join(root, "artifact/index.html"), html);
  const manifest = { contractVersion: 1, entryPath: "index.html", interactions: [{ id: "flow", label: "Flow", description: "Observe then finish", steps, expected: { selector: "#final", text: "Done" }, ...extra }] };
  writeFileSync(join(root, "artifact/specpilot-interactions.json"), JSON.stringify(manifest));
  return { root, manifest };
}

async function origin(content = html) {
  const server = createServer((_request, response) => response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(content));
  servers.push(server); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(async () => {
  for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true }));
});

describe("prototype contract semantic fidelity", () => {
  it.each([13, 40, 64])("retains all %i steps and a terminal checkpoint instead of truncating a long contract", count => {
    const steps = Array.from({ length: count }, (_, index) => ({ action: "input", selector: "#empty", value: String(index), expected: { selector: "#empty", value: String(index) } }));
    const journey = { goal: "完成输入路径", outcome: "保留最终输入", checkpoints: [{ requirementId: "begin", step: 1 }, { requirementId: "finish", step: count }] };
    const { root } = fixture(steps, { journey, expected: { selector: "#empty", value: String(count - 1) } });
    const parsed = readGeneratedPrototype(root);
    expect(parsed.interactions[0].steps).toEqual(steps);
    expect(parsed.interactions[0].journey).toEqual(journey);
  });

  it.each(["steps", "checkpoint"])("rejects the 65th %s rather than trimming it", kind => {
    const steps = Array.from({ length: kind === "steps" ? 65 : 64 }, () => ({ action: "click", selector: "#start" }));
    const { root } = fixture(steps, { journey: { goal: "完整路径", outcome: "结束", checkpoints: [{ requirementId: "finish", step: 65 }] } });
    expect(() => readGeneratedPrototype(root)).toThrow(/64/);
  });

  it("replays every form/navigation operation in long desktop/mobile paths in all three browser runners", async () => {
    const page = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>nav[hidden]{display:none}input{max-width:90%}#menu{display:none}@media(max-width:600px){#menu{display:block}}</style></head><body><main><h1>记录工作区</h1><button id="menu">导航</button><nav id="nav"><button id="open">新建记录</button></nav><section id="form" hidden><h2 id="heading">录入记录</h2><input id="name"><button id="save">保存</button></section><input id="search"><ul id="records"></ul><p id="operations">0</p></main><script>
const rows=[]; const q=s=>document.querySelector(s);let count=0;
function note(){q('#operations').textContent=String(++count)}
function render(){q('#records').replaceChildren(...rows.filter(x=>x.includes(q('#search').value)).map(x=>{const li=document.createElement('li');li.textContent=x;return li}))}
if(innerWidth<=600)q('#nav').hidden=true;
q('#menu').onclick=()=>{q('#nav').hidden=false;note()};
q('#open').onclick=()=>{if(innerWidth<=600)q('#nav').hidden=true;q('#form').hidden=false;note()};
q('#name').oninput=note;
q('#save').onclick=()=>{rows.push(q('#name').value);q('#form').hidden=true;q('#search').value='';render();note()};
q('#search').oninput=()=>{render();note()};
</script></body></html>`;
    const interactions = (["desktop", "mobile"] as const).map(viewport => {
      const steps: import("../domain/project/types").PrototypeInteraction["steps"] = [];
      const checkpoints: { requirementId: string; step: number }[] = [];
      for (let index = 1; index <= 8; index++) {
        const key = `REC-${index}`;
        if (viewport === "mobile") steps.push({ action: "click", selector: "#menu", expected: { selector: "#nav", hidden: false } });
        steps.push({ action: "click", selector: "#open", expected: { selector: "#heading", text: "录入记录" } }, { action: "input", selector: "#name", value: key }, { action: "click", selector: "#save", expected: { selector: "#records", text: key } }, { action: "input", selector: "#search", value: key, expected: { selector: "#records", text: key } });
        checkpoints.push({ requirementId: `record-${index}`, step: steps.length });
      }
      // A final assertion proves every required action ran, not just the last row.
      steps.push({ action: "assert", selector: "#operations", expected: { selector: "#operations", text: viewport === "mobile" ? "40" : "32" } });
      return { id: `long-${viewport}`, label: `完整录入查询 ${viewport}`, description: "每次重新打开导航、录入并查询本次结果", viewports: [viewport], stateId: "success", requirementIds: checkpoints.map(x=>x.requirementId), journey: { goal: "逐项录入并查询", outcome: "八项输入已逐项验证", checkpoints }, steps, expected: { selector: "#records", text: "REC-8" } };
    });
    const { root } = fixture(interactions[0].steps);
    writeFileSync(join(root, "artifact/index.html"), page);
    writeFileSync(join(root, "artifact/specpilot-interactions.json"), JSON.stringify({ contractVersion: 1, entryPath: "index.html", interactions }));
    const artifact = readGeneratedPrototype(root);
    expect(artifact.interactions.map(x=>x.steps.length)).toEqual([33, 41]);
    const generated = await checkGeneratedPrototype(artifact, { timeoutMs: 30_000 });
    expect(generated.issues).toEqual([]);
    expect(generated.passed).toBe(true);
    const captured = await capturePrototypeStateScreenshots({ ...artifact, brief: { states: [{ id: "success", label: "完成", description: "八项完成", required: true }] } } as any, { timeoutMs: 30_000 });
    expect(captured.evidence.missing).toEqual([]);
    expect(captured.screenshots).toHaveLength(2);
    const implemented = await executeWorkspaceBrowserSuite(await origin(page), artifact.interactions);
    expect(implemented.passed).toBe(true);
    expect(implemented.evidence.map(x=>x.status)).toEqual(["passed", "skipped", "skipped", "passed"]);
    expect(implemented.evidence.filter(x=>x.status === "passed").map(x=>[x.interactionId, x.viewport])).toEqual([["long-desktop", "desktop"], ["long-mobile", "mobile"]]);
  }, 90_000);

  it("retains all independent assertions, exact values, order and journey checkpoint positions", () => {
    const steps = [{ action: "click", selector: "#start" }, { action: "assert", selector: "#stage", text: "Created" }, { action: "assertVisible", selector: "#disabled", attribute: { name: "disabled", value: "" } }, { action: "input", selector: "#empty", value: "  value  " }, { action: "assert", selector: "#empty", value: "  value  " }, { action: "click", selector: "#finish" }];
    const journey = { goal: "Observe state", outcome: "Done", checkpoints: [{ requirementId: "first", step: 1 }, { requirementId: "last", step: 6 }] };
    const { root } = fixture(steps, { journey });
    const result = readGeneratedPrototype(root);
    expect(result.interactions[0].steps).toEqual([
      steps[0], { action: "assert", selector: "#stage", expected: { selector: "#stage", text: "Created" } },
      { action: "assert", selector: "#disabled", expected: { selector: "#disabled", attribute: { name: "disabled", value: "" }, hidden: false } },
      steps[3], { action: "assert", selector: "#empty", expected: { selector: "#empty", value: "  value  " } }, steps[5]
    ]);
    expect(result.interactions[0].journey).toEqual(journey);
  });

  it.each(["wait", "delete", "CLICK", null, undefined])("rejects unsupported action %s instead of skipping it or treating it as click", action => {
    const { root } = fixture([{ action: "click", selector: "#start" }, { action, selector: "#finish" }]);
    expect(() => readGeneratedPrototype(root)).toThrow(/action/);
  });

  it.each([null, false, "invalid-step"])("rejects invalid step %s instead of dropping it", step => {
    const { root } = fixture([{ action: "click", selector: "#start" }, step]);
    expect(() => readGeneratedPrototype(root)).toThrow(/steps/);
  });

  it("requires a real operation unless the read-only scenario declares an initial state", () => {
    const { root, manifest } = fixture([{ action: "assertVisible", selector: "#disabled" }]);
    expect(() => readGeneratedPrototype(root)).toThrow(/steps/);
    writeFileSync(join(root, "artifact/specpilot-interactions.json"), JSON.stringify({ ...manifest, interactions: [{ ...manifest.interactions[0], stateId: "initial" }] }));
    expect(readGeneratedPrototype(root).interactions[0].steps).toHaveLength(1);
  });

  it("preserves a click's explicit value for validation instead of silently discarding it", () => {
    const { root, manifest } = fixture([{ action: "click", selector: "#empty", value: "must-not-disappear" }]);
    expect((normalizePrototypeManifest(manifest) as typeof manifest).interactions[0].steps).toEqual(manifest.interactions[0].steps);
    expect(() => readGeneratedPrototype(root)).toThrow(/value|input/);
  });

  it.each(["text", "value", "hidden", "attribute"])("rejects conflicting %s assertions rather than choosing one", field => {
    const values: Record<string, [unknown, unknown]> = { text: ["Created", "Failed"], value: ["a", "b"], hidden: [true, false], attribute: [{ name: "data-state", value: "a" }, { name: "data-state", value: "b" }] };
    const { root } = fixture([{ action: "assert", selector: "#stage", [field]: values[field][0], expected: { selector: "#stage", [field]: values[field][1] } }]);
    expect(() => readGeneratedPrototype(root)).toThrow(/冲突|conflict/);
  });

  it("keeps a terminal assertion as a step and preserves all of its predicates as the final result", () => {
    const { root } = fixture([{ action: "click", selector: "#finish" }, { action: "assert", selector: "#empty", value: "", hidden: false, attribute: { name: "value", value: "" } }], { expected: undefined });
    const result = readGeneratedPrototype(root);
    expect(result.interactions[0].steps).toHaveLength(2);
    expect(result.interactions[0].expected).toEqual({ selector: "#empty", value: "", hidden: false, attribute: { name: "value", value: "" } });
  });

  it("rejects unsupported assertion fields instead of reducing a business assertion to element visibility", () => {
    const { root } = fixture([{ action: "click", selector: "#finish", expected: { selector: "#stage", count: 2 } }]);
    expect(() => readGeneratedPrototype(root)).toThrow(/count/);
  });

  it.each(["requirementIds", "moduleIds", "fileDependencies"])("rejects an oversized %s array rather than slicing evidence", field => {
    const count = field === "fileDependencies" ? 65 : 17;
    const { root } = fixture([{ action: "click", selector: "#finish" }], { [field]: Array.from({ length: count }, (_, index) => `item-${index}`) });
    expect(() => readGeneratedPrototype(root)).toThrow(new RegExp(field));
  });

  it.each([
    { content: 'REC-<span>42</span><br>设备记录<div>已保存</div>', text: "REC-42 设备记录 已保存", passed: true },
    { content: '<span>REC-</span><span>42</span>', text: "REC-42", passed: true },
    { content: 'REC-99<span hidden>REC-42</span><span style="display:none">REC-42</span><script type="application/json">REC-42</script>', text: "REC-42", passed: false },
    { content: '<div>REC-42</div><div>已保存</div>', text: "已保存 REC-42", passed: false }
  ])("uses shared visible text in implementation validation: $text ($passed)", async ({ content, text, passed }) => {
    const result = await executeWorkspaceBrowserSuite(await origin('<!doctype html><div id="record">' + content + '</div>'), [{ id: "text", label: "记录", description: "完整业务结果", steps: [], expected: { selector: "#record", text } }], ["desktop", "mobile"]);
    expect(result.passed).toBe(passed);
    expect(result.evidence).toHaveLength(2);
    expect(result.evidence.every(item => item.status === (passed ? "passed" : "failed"))).toBe(true);
  }, 20_000);

  it.each([true, false])("checks independent assertions in generation, screenshots and implementation browsers (valid=%s)", async valid => {
    const { root } = fixture([{ action: "click", selector: "#start" }, { action: "assert", selector: "#stage", text: valid ? "Created" : "Incorrect intermediate state" }, { action: "assert", selector: "#hidden", hidden: true }, { action: "assertVisible", selector: "#disabled" }, { action: "assert", selector: "#empty", value: "" }, { action: "click", selector: "#finish" }], { stateId: "success" });
    const artifact = readGeneratedPrototype(root);
    expect(artifact.interactions[0].steps).toHaveLength(6);
    const generated = await checkGeneratedPrototype(artifact, { timeoutMs: 35_000 });
    expect(generated.passed).toBe(valid);
    expect(generated.suites.flatMap(({ suite }) => suite.results).map(item => item.status)).toEqual([valid ? "passed" : "failed", valid ? "passed" : "failed"]);
    const capture = await capturePrototypeStateScreenshots({ ...artifact, brief: { states: [{ id: "success", label: "Success", description: "Completed", required: true }] } } as any, { timeoutMs: 35_000 });
    expect(capture.screenshots).toHaveLength(valid ? 2 : 0);
    expect(capture.evidence.missing).toHaveLength(valid ? 0 : 2);
    const implemented = await executeWorkspaceBrowserSuite(await origin(), artifact.interactions);
    expect(implemented.passed).toBe(valid);
    expect(implemented.evidence.map(item => item.status)).toEqual([valid ? "passed" : "failed", valid ? "passed" : "failed"]);
    expect(readFileSync(join(root, "artifact/index.html"), "utf8")).toBe(html);
  }, 90_000);

  it("does not treat a hidden read-only assertion target as an inaccessible action", () => {
    const { root } = fixture([{ action: "assert", selector: "#hidden", hidden: true }, { action: "click", selector: "#finish" }]);
    const issues = prototypeQualityIssues(readGeneratedPrototype(root));
    expect(issues.filter(issue => /目标控件不可由真实用户操作|入口在部分视口隐藏/.test(issue))).toEqual([]);
  });

  it.each([true, false])("checks all predicates on a hidden element without short-circuiting visibility (valid=%s)", async valid => {
    const { root } = fixture([{ action: "assert", selector: "#hidden", hidden: true, text: valid ? "Hidden" : "Wrong hidden content" }, { action: "click", selector: "#finish" }], { stateId: "success" });
    const artifact = readGeneratedPrototype(root);
    expect((await checkGeneratedPrototype(artifact, { timeoutMs: 35_000 })).passed).toBe(valid);
    const captures = await capturePrototypeStateScreenshots({ ...artifact, brief: { states: [{ id: "success", label: "Success", description: "Completed", required: true }] } } as any, { timeoutMs: 35_000 });
    expect(captures.screenshots).toHaveLength(valid ? 2 : 0);
    const implemented = await executeWorkspaceBrowserSuite(await origin(), artifact.interactions);
    expect(implemented.passed).toBe(valid);
    if (!valid) expect(implemented.evidence.every(item => item.phase === "assertion")).toBe(true);
  }, 90_000);

  it("accepts equivalent attribute predicates regardless of JSON property order", () => {
    const { root } = fixture([{ action: "assert", selector: "#disabled", attribute: { name: "disabled", value: "" }, expected: { selector: "#disabled", attribute: { value: "", name: "disabled" } } }, { action: "click", selector: "#finish" }]);
    expect(readGeneratedPrototype(root).interactions[0].steps[0].expected?.attribute).toEqual({ name: "disabled", value: "" });
  });

  it.each([true, false])("executes ordered assertions before and after real page navigation (valid=%s)", async valid => {
    const { root } = fixture([
      { action: "click", selector: "#start" },
      { action: "assert", selector: "#stage", text: valid ? "Created" : "Wrong intermediate state" },
      { action: "click", selector: 'a[href="done.html"]' },
      { action: "assertVisible", selector: "#disabled" },
      { action: "assert", selector: "#empty", value: "" }
    ]);
    writeFileSync(join(root, "artifact/index.html"), html.replace('<button id="finish">Finish</button>', '<a id="finish" href="done.html">Finish</a>'));
    writeFileSync(join(root, "artifact/done.html"), html.replace('<p id="final">Waiting</p>', '<p id="final">Done</p>'));
    const artifact = readGeneratedPrototype(root);
    const result = await checkGeneratedPrototype(artifact, { timeoutMs: 35_000 });
    expect(result.passed).toBe(valid);
    expect(result.suites.flatMap(item => item.suite.results).map(item => item.status)).toEqual([valid ? "passed" : "failed", valid ? "passed" : "failed"]);
    if (valid) expect(result.suites.flatMap(item => item.suite.results).every(item => item.message.includes("真实页面导航"))).toBe(true);
  }, 90_000);

  it.each(["artifact", "manifest"])("rejects a symlinked %s before reading lenient IDs or a full artifact", kind => {
    const { root } = fixture([{ action: "click", selector: "#finish" }]);
    const outside = join(root, "external");
    mkdirSync(outside);
    if (kind === "artifact") {
      rmSync(join(root, "artifact"), { recursive: true });
      writeFileSync(join(outside, "specpilot-interactions.json"), JSON.stringify({ interactions: [{ id: "external" }] }));
      symlinkSync(outside, join(root, "artifact"));
    } else {
      const external = join(outside, "manifest.json");
      writeFileSync(external, JSON.stringify({ interactions: [{ id: "external" }] }));
      rmSync(join(root, "artifact/specpilot-interactions.json"));
      symlinkSync(external, join(root, "artifact/specpilot-interactions.json"));
    }
    expect(readCandidateInteractionIds(root)).toEqual([]);
    expect(() => readGeneratedPrototype(root)).toThrow(/符号链接/);
  });

  it.each([64, 65, 129])("enforces the complete artifact file bound at %i files without truncating", count => {
    const { root } = fixture([{ action: "click", selector: "#finish" }]);
    for (let index = 1; index < count; index++) {
      const directory = join(root, "artifact", index % 2 ? "a" : "b"); mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, `${index}.txt`), `file-${index}`);
    }
    if (count === 64) expect(readGeneratedPrototype(root).files).toHaveLength(count);
    else expect(() => readGeneratedPrototype(root)).toThrow(/64.*文件|文件.*64/);
  });

  it("does not read symbolic links outside the candidate artifact", () => {
    const { root } = fixture([{ action: "click", selector: "#finish" }]);
    writeFileSync(join(root, "outside.txt"), "not-an-artifact");
    symlinkSync(join(root, "outside.txt"), join(root, "artifact/linked.txt"));
    expect(() => readGeneratedPrototype(root)).toThrow(/符号链接|symlink/);
  });
});
