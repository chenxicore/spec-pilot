// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PrototypeInteraction } from "../domain/project/types";
import { buildPrototypeBriefSnapshot } from "../domain/project/prototypeBrief";
import { prototypeDependencyIssues } from "../domain/project/prototypeImpact";
import { checkGeneratedPrototype } from "../server/prototypeGenerationCheck";
import { prototypeQualityIssues } from "./prototypeQuality";
import { readAndRepairPrototype, readGeneratedPrototype, syncPrototypeSharedStylesheets } from "./prototypeWorkspaceIO";

const roots: string[] = [];
const sourceHtml = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="shell.css"></head><body><main>
<button id="noop">Check</button><p id="status">Ready</p><button id="saveConfig">Save</button><div id="toast">Waiting</div>
<input id="globalSearch" aria-label="Search"><table><tbody id="issueRows"><tr><td><strong>Alpha</strong></td></tr></tbody></table>
<p hidden data-prototype-state="loading">Loading</p><p hidden data-prototype-state="empty">Empty</p><p hidden data-prototype-state="error">Error</p><p data-prototype-state="populated">One record</p>
${"<section>Confirmed project content</section>".repeat(80)}</main><script src="app.js"></script></body></html>`;
const sourceCss = ":root{--accent:#124f46} [hidden]{display:none!important} @media(max-width:600px){main{padding:12px}}";
const sourceJs = `document.querySelector('#noop').onclick=()=>{};
document.querySelector('#saveConfig').onclick=()=>{document.querySelector('#toast').textContent='配置已保存'};
document.querySelector('#globalSearch').oninput=(event)=>{document.querySelector('#status').textContent=event.target.value==='Alpha'?'Found':'Not found'};`;
const validInteraction: PrototypeInteraction = { id: "check", label: "Check", description: "Check the current result", steps: [{ action: "click", selector: "#noop" }], expected: { selector: "#status", text: "Ready" } };

function fixture(interactions: PrototypeInteraction[] = [validInteraction]) {
  const root = mkdtempSync(join(tmpdir(), "specpilot-artifact-integrity-"));
  roots.push(root);
  for (const directory of ["design", "artifact"]) {
    mkdirSync(join(root, directory));
    writeFileSync(join(root, directory, "index.html"), sourceHtml);
    writeFileSync(join(root, directory, "shell.css"), sourceCss);
    writeFileSync(join(root, directory, "app.js"), sourceJs);
  }
  writeFileSync(join(root, "manifest-template.json"), JSON.stringify({ contractVersion: 1, entryPath: "index.html", interactions: [validInteraction] }));
  writeFileSync(join(root, "artifact/specpilot-interactions.json"), JSON.stringify({ contractVersion: 1, entryPath: "index.html", interactions }, null, 2));
  return root;
}

function snapshot(root: string) {
  return Object.fromEntries(readdirSync(join(root, "artifact")).sort().map(path => [path, readFileSync(join(root, "artifact", path), "utf8")]));
}

afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

describe("prototype candidate integrity at the validation boundary", () => {
  it.each([
    { ...validInteraction, id: "missing-control", steps: [{ action: "click" as const, selector: "#publish" }] },
    { ...validInteraction, id: "search", steps: [{ action: "input" as const, selector: "#globalSearch", value: "Unavailable-record" }], expected: { selector: "#status", text: "Found" } },
    { ...validInteraction, id: "save", steps: [{ action: "click" as const, selector: "#saveConfig" }], expected: { selector: "#toast", text: "REMOTE_CONFIRMED" } }
  ])("preserves the failing $id contract and still fails real desktop/mobile execution", async interaction => {
    const root = fixture([interaction]);
    const before = snapshot(root);
    syncPrototypeSharedStylesheets(root);
    expect(snapshot(root)).toEqual(before);
    const artifact = readGeneratedPrototype(root);
    expect(artifact.interactions).toEqual([interaction]);
    const result = await checkGeneratedPrototype(artifact, { timeoutMs: 30_000 });
    expect(result.passed).toBe(false);
    expect(result.suites.flatMap(({ suite }) => suite.results).map(item => item.status)).toEqual(["failed", "failed"]);
    expect(snapshot(root)).toEqual(before);
  }, 40_000);

  it("reports duplicate scenarios instead of assigning unrelated template operations", () => {
    const root = fixture([validInteraction, { ...validInteraction, id: "duplicate" }]);
    const before = snapshot(root);
    syncPrototypeSharedStylesheets(root);
    expect(snapshot(root)).toEqual(before);
    expect(prototypeQualityIssues(readGeneratedPrototype(root))).toEqual(expect.arrayContaining([expect.stringContaining("重复场景")]));
  });

  it("preserves valid operations and passes actual desktop/mobile interaction without post-processing", async () => {
    const save = { ...validInteraction, id: "save", steps: [{ action: "click" as const, selector: "#saveConfig" }], expected: { selector: "#toast", text: "配置已保存" } };
    const root = fixture([save]);
    const before = snapshot(root);
    syncPrototypeSharedStylesheets(root);
    syncPrototypeSharedStylesheets(root);
    expect(snapshot(root)).toEqual(before);
    const result = await checkGeneratedPrototype(readGeneratedPrototype(root), { timeoutMs: 30_000 });
    expect(result.issues).toEqual([]);
    expect(result.suites.flatMap(({ suite }) => suite.results).map(item => item.status)).toEqual(["passed", "passed"]);
  }, 40_000);

  it("leaves missing pages, missing scripts, short HTML and absent states for the validator to report", () => {
    const root = fixture();
    writeFileSync(join(root, "design/login.html"), "<main>Reference login page</main>");
    writeFileSync(join(root, "artifact/index.html"), "<html><main><form><button>Submit</button></form></main></html>");
    rmSync(join(root, "artifact/app.js"));
    const before = snapshot(root);
    syncPrototypeSharedStylesheets(root);
    expect(snapshot(root)).toEqual(before);
    const issues = prototypeQualityIssues(readGeneratedPrototype(root));
    expect(issues).toEqual(expect.arrayContaining([expect.stringContaining("viewport"), expect.stringContaining("加载状态"), expect.stringContaining("错误状态")]));
  });

  it("keeps generated shell navigation, runtime and responsive rules intact instead of injecting starter handlers", () => {
    const root = fixture();
    const html = sourceHtml.replace("<main>", '<aside class="side"><div class="side-user">User</div></aside><header class="topbar">Toolbar</header><main>');
    const js = "var side=document.querySelector('.side');if(side){var mobileMenu=document.createElement('button');mobileMenu.addEventListener('click',function(){side.classList.toggle('mobile-open');});}";
    writeFileSync(join(root, "artifact/index.html"), html);
    writeFileSync(join(root, "artifact/app.js"), js);
    const before = snapshot(root);
    syncPrototypeSharedStylesheets(root);
    expect(snapshot(root)).toEqual(before);
  });

  it("does not copy one page's business content into a separate workspace page", () => {
    const root = fixture();
    const workspace = sourceHtml.replace("<main>", '<main class="main"><h1>Workspace</h1>');
    writeFileSync(join(root, "design/workspace.html"), workspace);
    writeFileSync(join(root, "artifact/workspace.html"), workspace);
    writeFileSync(join(root, "artifact/index.html"), sourceHtml.replace("<main>", '<main class="main"><h1>Overview</h1>'));
    const before = snapshot(root);
    syncPrototypeSharedStylesheets(root);
    expect(snapshot(root)).toEqual(before);
  });

  it("does not add hidden state shells to make an incomplete generated table appear covered", () => {
    const root = fixture();
    const html = sourceHtml.replace(/<p hidden data-prototype-state="(?:loading|empty|error)">[^<]*<\/p>/g, "").replace("<table>", '<table data-prototype-surface="collection">');
    writeFileSync(join(root, "artifact/index.html"), html);
    const before = snapshot(root);
    syncPrototypeSharedStylesheets(root);
    expect(snapshot(root)).toEqual(before);
    expect(prototypeQualityIssues(readGeneratedPrototype(root))).toEqual(expect.arrayContaining([expect.stringContaining("加载状态"), expect.stringContaining("错误状态")]));
  });

  it.each(["shell.css", "tokens.css"])("copies an explicitly referenced missing %s without replacing generated files", sheet => {
    const root = fixture();
    const html = sourceHtml.replace('href="shell.css"', `href="./${sheet}?v=2#theme"`);
    writeFileSync(join(root, "artifact/index.html"), html);
    writeFileSync(join(root, "design", sheet), ":root{--frozen-brand:#812345}");
    rmSync(join(root, "artifact", sheet), { force: true });
    const before = snapshot(root);
    syncPrototypeSharedStylesheets(root);
    expect(snapshot(root)).toEqual({ ...before, [sheet]: ":root{--frozen-brand:#812345}" });
    const after = snapshot(root);
    syncPrototypeSharedStylesheets(root);
    expect(snapshot(root)).toEqual(after);
  });

  it("preserves edited and unreferenced generated styles instead of overwriting or deleting them", () => {
    const root = fixture();
    writeFileSync(join(root, "artifact/shell.css"), ":root{--brand:#721939}main{max-width:960px}");
    writeFileSync(join(root, "artifact/tokens.css"), ":root{--locally-imported-token:20px}");
    const before = snapshot(root);
    syncPrototypeSharedStylesheets(root);
    expect(snapshot(root)).toEqual(before);
  });

  it("retains missing file dependencies so the dependency gate detects them instead of inventing coverage", () => {
    const project = { id: "integrity", name: "Integrity", summary: "Check result", scope: [], missing: [], materials: [], analysis: { projectKind: "web-app", users: ["User"], coreLoop: ["Check result"], questions: [] } } as any;
    const brief = buildPrototypeBriefSnapshot(project, { version: 1, productType: "tool", audience: ["User"], goal: "Check result", pageMap: [{ id: "main", title: "Main", purpose: "Check result", route: "index.html" }], states: [{ id: "initial", label: "Initial", description: "Ready", required: false }], visualDirection: { principles: ["Task first"], palette: ["Neutral"], typography: ["Readable"], layout: ["One workspace"], components: ["Button"] }, acceptanceCriteria: ["Check result"] }, undefined, undefined, true);
    const interaction = { ...validInteraction, requirementIds: brief.interactionRequirements.map(item => item.id), moduleIds: brief.modules.map(item => item.id), fileDependencies: ["index.html", "missing-module.js"] };
    const root = fixture([interaction]);
    const result = readGeneratedPrototype(root, brief);
    expect(result.interactions[0].fileDependencies).toEqual(interaction.fileDependencies);
    expect(prototypeDependencyIssues(result)).toEqual(expect.arrayContaining([expect.stringContaining("不存在的原型文件：missing-module.js"), expect.stringContaining("未映射到 interaction.fileDependencies")]));
    const withoutEntry = { ...interaction, fileDependencies: ["missing-module.js"] };
    const other = fixture([withoutEntry]);
    const missingEntry = readGeneratedPrototype(other, brief);
    expect(missingEntry.interactions[0].fileDependencies).toEqual(withoutEntry.fileDependencies);
    expect(prototypeDependencyIssues(missingEntry)).toEqual(expect.arrayContaining([expect.stringContaining("必须包含入口文件 index.html")]));
  });

  it("routes a genuine failure through one bounded repair without changing the contract behind the user", async () => {
    const interaction = { ...validInteraction, id: "publish", steps: [{ action: "click" as const, selector: "#publish" }], expected: { selector: "#status", text: "Published record" } };
    const root = fixture([interaction]);
    const frozenContract = readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8");
    const repair = vi.fn(async () => {
      expect(readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8")).toBe(frozenContract);
      writeFileSync(join(root, "artifact/index.html"), sourceHtml.replace("<main>", '<main><button id="publish">Publish</button>'));
      writeFileSync(join(root, "artifact/app.js"), `${sourceJs}\ndocument.querySelector('#publish').onclick=()=>{const record={name:'Published record'};localStorage.setItem('record',JSON.stringify(record));document.querySelector('#status').textContent=JSON.parse(localStorage.getItem('record')).name};`);
    });
    const result = await readAndRepairPrototype(root, repair, { checkRuntime: async artifact => (await checkGeneratedPrototype(artifact, { timeoutMs: 30_000 })).issues });
    expect(repair).toHaveBeenCalledTimes(1);
    expect(result.interactions).toEqual([interaction]);
    expect(readFileSync(join(root, "artifact/specpilot-interactions.json"), "utf8")).toBe(frozenContract);
  }, 40_000);
});
