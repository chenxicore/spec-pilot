// @vitest-environment node
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildPrototypeBriefSnapshot } from "../domain/project/prototypeBrief";
import type { Project, PrototypeArtifact, PrototypeBrief, PrototypeInteraction } from "../domain/project/types";
import { checkGeneratedPrototype } from "../server/prototypeGenerationCheck";
import { emptyState } from "../server/stateStore";
import { preparePrototypeWorkspace, prototypeBehaviorImplementationInstruction, prototypeQualityRepairPrompt, readGeneratedPrototype, seedTargetedPrototypeCandidate } from "./prototypeWorkspaceIO";
import { prototypeStudioPrompt } from "./provider-prompts";
import { ProjectResourceService } from "./project-resource-service";
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));
function fixture(kind: Project["analysis"]["projectKind"]) {
  const root = mkdtempSync(join(tmpdir(), "specpilot-behavior-seed-")); roots.push(root);
  const project: Project = { id: "seed", name: `${kind}项目`, type: kind, summary: "完成用户任务", scope: ["核心任务"], missing: [], materials: [], createdAt: "now", analysis: { projectKind: kind, projectType: kind, summary: "完成用户任务", coreLoop: ["输入并产生新的结果"], users: ["使用者"], scope: ["核心任务"], missing: [], questions: [], confidence: 1, source: { providerId: "test", providerName: "Test", createdAt: "now" } } };
  const base: PrototypeBrief = { version: 1, productType: kind, audience: ["使用者"], goal: "完成任务", pageMap: [{ id: "main", title: "主界面", purpose: "操作任务", route: "index.html" }], states: [{ id: "initial", label: "初始", description: "待开始", required: false }], visualDirection: { principles: ["清晰"], palette: ["中性"], typography: ["可读"], layout: ["单面板"], components: ["操作"] }, acceptanceCriteria: ["输入产生对应新结果"] };
  const brief = buildPrototypeBriefSnapshot(project, base);
  if (brief.version !== 2) throw Error("snapshot");
  brief.interactionRequirements = [{ id: "unrelated-last", label: "根据输入生成新的结果" }, { id: "auth-first", label: "按角色进入工作区" }];
  return { root, project, brief };
}
const manifest = (root: string, prefix: string) => JSON.parse(readFileSync(join(root, prefix, "specpilot-interactions.json"), "utf8"));

describe("honest prototype generation seeds", () => {
  it.each(["saas", "website", "web-app"] as const)("does not claim any requirement implemented in a fresh %s seed", kind => {
    const { root, project, brief } = fixture(kind); const frozen = JSON.stringify(brief);
    preparePrototypeWorkspace(root, project, [], undefined, undefined, brief);
    expect(manifest(root, "artifact")).toEqual({ contractVersion: 1, entryPath: "index.html", interactions: [] });
    expect(JSON.parse(readFileSync(join(root, "manifest-template.json"), "utf8")).interactions).toEqual([]);
    expect(JSON.parse(readFileSync(join(root, "design/manifest-template.json"), "utf8")).interactions).toEqual([]);
    // Unchanged visual scaffolding must fail artifact admission, rather than
    // publish invented interactions as if they were generated behavior.
    expect(() => readGeneratedPrototype(root, brief)).toThrow(/交互契约不完整/);
    expect(JSON.stringify(brief)).toBe(frozen);
  });

  it("preserves a matching repair candidate's real files and mapped behavior", () => {
    const { root, project, brief } = fixture("web-app");
    const previous: PrototypeArtifact = { kind: "html", contractVersion: 1, entryPath: "index.html", generatedAt: "now", brief, files: [{ path: "index.html", mimeType: "text/html", content: '<button id="real">真实操作</button>' }], interactions: [{ id: "existing-real", label: "任务", description: "真实操作", requirementIds: ["unrelated-last"], steps: [{ action: "click", selector: "#real" }], expected: { selector: "#output", text: "用户结果" } }] };
    preparePrototypeWorkspace(root, project, [], undefined, previous, brief, undefined, true);
    expect(manifest(root, "current-artifact").interactions).toEqual(previous.interactions);
    seedTargetedPrototypeCandidate(root);
    expect(manifest(root, "artifact").interactions).toEqual(previous.interactions);
    expect(readFileSync(join(root, "artifact/index.html"), "utf8")).toBe(previous.files[0].content);
  });

  it("keeps old files but leaves changed-snapshot behavior unbound", () => {
    const { root, project, brief } = fixture("website");
    const previous = { kind: "html", contractVersion: 1, entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "previous" }], brief: { ...brief, snapshotId: "old" }, interactions: [{ id: "old", requirementIds: ["old-requirement"] }] } as PrototypeArtifact;
    preparePrototypeWorkspace(root, project, [], undefined, previous, brief);
    expect(manifest(root, "current-artifact").interactions).toEqual([]);
    expect(readFileSync(join(root, "current-artifact/index.html"), "utf8")).toBe("previous");
    expect(JSON.parse(readFileSync(join(root, "current-artifact/specpilot-brief.json"), "utf8")).snapshotId).toBe(brief.snapshotId);
  });

  it("hands generation and quality repair the same frozen meaning before evidence wiring", () => {
    const { project, brief } = fixture("web-app");
    const instruction = prototypeBehaviorImplementationInstruction(brief);
    expect(instruction).toContain(JSON.stringify(brief.interactionRequirements));
    expect(instruction).toContain("先完成这些HTML/JavaScript行为");
    expect(instruction).toContain("保留未涉及行为");
    const generation = prototypeStudioPrompt(project, undefined, undefined, { brief });
    expect(generation).toContain(instruction);
    expect(generation.indexOf(instruction)).toBeLessThan(generation.indexOf("Theme Material"));
    expect(prototypeQualityRepairPrompt("操作被遮挡", { brief })).toContain(instruction);
    expect(generation).not.toContain("预置全部页面 HTML");
  });

  it.each(["website", "saas"] as const)("starts a new %s without unsolicited resources and verifies its own behavior in Chromium", async kind => {
    const { root, project, brief } = fixture(kind);
    const website = kind === "website";
    const title = website ? "开放时间查询" : "设备巡检";
    const action = website ? "展开开放时间" : "标记本设备已检查";
    project.name = title;
    project.scope = [action];
    const plan = { ...brief, macrostructure: website ? "narrative-workflow" as const : "workbench" as const,
      interactionRequirements: [{ id: "core-action", label: action }] };
    const state = emptyState();
    const resources = new ProjectResourceService(state, { get: () => project, persist() {}, persistGlobals() {}, settingsForProject: () => state.settings });
    const context = resources.resolvePrototypeGenerationContext({}, project)!;
    expect(context).not.toHaveProperty("starter");
    expect(context).not.toHaveProperty("designSystem");
    preparePrototypeWorkspace(root, project, [], context, undefined, plan);
    expect(readdirSync(join(root, "artifact")).sort()).toEqual(["specpilot-brief.json", "specpilot-interactions.json"]);
    expect(readdirSync(join(root, "design"))).toEqual(["manifest-template.json"]);
    expect(existsSync(join(root, "starter"))).toBe(false);
    expect(existsSync(join(root, "QUALITY.md"))).toBe(false);
    expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toContain("runnable artifact");
    const markdown = readFileSync(join(root, "PROJECT.md"), "utf8");
    expect(markdown).toContain(`Macrostructure: ${plan.macrostructure}，不限定布局或组件`);
    expect(markdown).not.toMatch(/左侧常驻|详情灯箱|嵌入式预约/);
    const prompt = prototypeStudioPrompt(project, undefined, context, { brief: plan });
    expect(prompt).toContain("图片如何组织取决于项目需求");
    expect(prompt).not.toMatch(/gallery|灯箱|左侧常驻|预置确定性起点/i);

    // Fixture Provider output: two different layouts and user operations, not
    // visual quality evidence from a real generation.
    const resultText = website ? "周六 10:00–17:00" : "已检查 · A-104";
    const behavior = website
      ? '<button id="open" aria-controls="result" aria-expanded="false">展开开放时间</button><p id="result" hidden>周六 10:00–17:00</p><script>document.querySelector("#open").onclick=(event)=>{document.querySelector("#result").hidden=false;event.currentTarget.setAttribute("aria-expanded","true")}</script>'
      : '<section aria-label="设备 A-104"><p>待检查设备 A-104</p><button id="open">标记本设备已检查</button><output id="result">待检查</output></section><script>document.querySelector("#open").onclick=()=>{document.querySelector("#result").textContent="已检查 · A-104"}</script>';
    const interaction: PrototypeInteraction = { id: "operation", label: action, description: action, steps: [{ action: "click", selector: "#open" }],
      expected: { selector: "#result", text: resultText }, requirementIds: ["core-action"], moduleIds: plan.modules.map(module => module.id), fileDependencies: ["index.html"] };
    writeFileSync(join(root, "artifact/index.html"), `<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title></head><body><main><h1>${title}</h1>${behavior}</main></body></html>`);
    writeFileSync(join(root, "artifact/specpilot-interactions.json"), JSON.stringify({ contractVersion: 1, entryPath: "index.html", interactions: [interaction] }));
    const artifact = readGeneratedPrototype(root, plan);
    const verification = await checkGeneratedPrototype(artifact, { timeoutMs: 20_000 });
    expect(verification.issues).toEqual([]);
    expect(verification.suites.map(({ viewport, suite }) => [viewport, suite.results[0]?.status])).toEqual([["desktop", "passed"], ["mobile", "passed"]]);
  }, 25_000);

  it("keeps explicitly selected design tokens without adding a SaaS page kit", () => {
    const { root, project, brief } = fixture("saas");
    const state = emptyState();
    const resources = new ProjectResourceService(state, { get: () => project, persist() {}, persistGlobals() {}, settingsForProject: () => state.settings });
    const context = resources.resolvePrototypeGenerationContext({ designSystem: { source: "official", id: "official_design_clean" } }, project)!;
    preparePrototypeWorkspace(root, project, [], context, undefined, brief);
    expect(context.designSystem?.id).toBe("official_design_clean");
    expect(readFileSync(join(root, "design/tokens.css"), "utf8")).toBe(context.designSystem?.files.find(file => file.path === "tokens.css")?.content);
    expect(existsSync(join(root, "artifact/index.html"))).toBe(false);
    expect(existsSync(join(root, "design/shell.css"))).toBe(false);
  });

  it("preserves an existing custom SaaS page when a new run has no selected starter", () => {
    const { root, project, brief } = fixture("saas");
    const content = '<main><h1>巡检记录</h1><button id="check">确认记录</button></main>';
    const previous: PrototypeArtifact = { kind: "html", contractVersion: 1, entryPath: "index.html", generatedAt: "now", brief,
      files: [{ path: "index.html", mimeType: "text/html", content }], interactions: [] };
    preparePrototypeWorkspace(root, project, [], { selectedAt: "now", assetPacks: [] }, previous, brief);
    expect(readFileSync(join(root, "current-artifact/index.html"), "utf8")).toBe(content);
    expect(existsSync(join(root, "design/index.html"))).toBe(false);
  });

  it("seeds official and user starters from their own entry without an unrelated admin shell", () => {
    const state = emptyState();
    state.prototypeStarters.push({
      id: "prototype_starter_custom_single_surface",
      name: "单工作面巡检样板",
      description: "无侧栏单面板样板",
      tags: ["巡检"],
      status: "published",
      publishedAt: "now",
      sourceProjectId: "p1",
      sourceProjectName: "源项目",
      createdAt: "now",
      updatedAt: "now",
      isSanitized: true,
      source: { providerId: "test", providerName: "Test" },
      artifact: {
        kind: "html",
        contractVersion: 1,
        entryPath: "index.html",
        generatedAt: "now",
        files: [
          { path: "index.html", mimeType: "text/html", content: '<main data-custom="single-pane"><h1>单面板工作区</h1></main>' },
          { path: "styles.css", mimeType: "text/css", content: "main { max-width: 720px; }" }
        ],
        interactions: []
      }
    });

    // Official admin starter remains available for an explicitly chosen web-app.
    const adminCase = fixture("web-app");
    const adminResources = new ProjectResourceService(state, { get: () => adminCase.project, persist() {}, persistGlobals() {}, settingsForProject: () => state.settings });
    const adminContext = adminResources.resolvePrototypeGenerationContext({ starterId: "official_template_emerald_slate_workbench" }, adminCase.project)!;
    preparePrototypeWorkspace(adminCase.root, adminCase.project, [], adminContext, undefined, adminCase.brief);
    expect(existsSync(join(adminCase.root, "artifact/index.html"))).toBe(true);
    expect(existsSync(join(adminCase.root, "artifact/shell.css"))).toBe(false);
    expect(readFileSync(join(adminCase.root, "artifact/index.html"), "utf8")).toContain('class="sidebar-nav"');

    // An explicit selection applies even when the project is classified as SaaS.
    for (const starterId of ["official_template_marketing_home", "official_template_od_pricing_page", "official_template_od_editorial_showcase", "prototype_starter_custom_single_surface"]) {
      const saasCase = fixture("saas");
      const resources = new ProjectResourceService(state, { get: () => saasCase.project, persist() {}, persistGlobals() {}, settingsForProject: () => state.settings });
      const context = resources.resolvePrototypeGenerationContext({ starterId }, saasCase.project)!;
      expect(context.starter?.id).toBe(starterId);
      preparePrototypeWorkspace(saasCase.root, saasCase.project, [], context, undefined, saasCase.brief);
      expect(existsSync(join(saasCase.root, "starter/index.html"))).toBe(true);
      expect(readFileSync(join(saasCase.root, "artifact/index.html"), "utf8")).toBe(readFileSync(join(saasCase.root, "starter/index.html"), "utf8"));
      expect(existsSync(join(saasCase.root, "artifact/shell.css"))).toBe(false);
      expect(existsSync(join(saasCase.root, "design/index.html"))).toBe(false);
      expect(existsSync(join(saasCase.root, "design/shell.css"))).toBe(false);
      const prompt = prototypeStudioPrompt(saasCase.project, undefined, context, { brief: saasCase.brief });
      expect(prompt).toContain("保留符合 Brief 的 DOM 区域顺序、布局、组件类名和样式表");
      expect(prompt).toContain("保留相关区域的共用对齐线、内容宽度、间距、字号层级和主次控件");
      expect(prompt).toContain("只在现有结构无法满足需求处调整布局");
    }
  });

  it("seeds only declared pages and their transitive resources, with an empty platform manifest", () => {
    const { root, project, brief } = fixture("saas");
    const files = [
      ["index.html", '<link rel="stylesheet" href="styles/main.css"><script type="module" src="app.js"></script><a href="detail.html">详情</a><a href="create.html">新建</a>'],
      ["detail.html", '<link rel="stylesheet" href="styles/detail.css">'],
      ["create.html", '<link rel="stylesheet" href="styles/create.css">'],
      ["styles/main.css", '@import "tokens.css"; main { background: url(../media/bg.svg) }'],
      ["styles/tokens.css", ":root { --accent: blue }"],
      ["styles/detail.css", "main { padding: 12px }"],
      ["styles/create.css", "main { padding: 16px }"],
      ["media/bg.svg", '<svg xmlns="http://www.w3.org/2000/svg"/>'],
      ["app.js", 'import "./shared.js";'],
      ["shared.js", "export const label = 'Sample';"],
      ["specpilot-interactions.json", '{"interactions":[{"id":"sample"}]}']
    ].map(([path, content]) => ({ path, content, label: path, mimeType: "text/plain", role: "template" as const, size: Buffer.byteLength(content) }));
    const pageMap = [...brief.pageMap, { id: "detail", title: "详情", purpose: "核对记录", route: "detail.html?ref=list#details" }];
    const starter = { id: "local-starter", source: "starter" as const, kind: "starter" as const, label: "本地样板", description: "", version: 1, files };
    preparePrototypeWorkspace(root, project, [], { selectedAt: "now", assetPacks: [], starter }, undefined, { ...brief, pageMap });
    const artifact = join(root, "artifact");
    for (const path of ["index.html", "detail.html", "styles/main.css", "styles/tokens.css", "styles/detail.css", "media/bg.svg", "app.js", "shared.js"]) {
      expect(readFileSync(join(artifact, path), "utf8")).toBe(files.find(file => file.path === path)!.content);
    }
    for (const path of ["create.html", "styles/create.css", "shell.css"]) expect(existsSync(join(artifact, path))).toBe(false);
    expect(manifest(root, "artifact").interactions).toEqual([]);
  });

  it("keeps historical pages in current-artifact verbatim even when regenerating with a compatible official admin starter", () => {
    const { root, project } = fixture("saas");
    const baseBrief: PrototypeBrief = {
      version: 1,
      productType: "saas",
      audience: ["使用者"],
      goal: "完成巡检与报表查看",
      pageMap: [
        { id: "main", title: "巡检台", purpose: "执行巡检", route: "index.html" },
        { id: "report", title: "巡检月报", purpose: "查看月报", route: "report.html" }
      ],
      states: [{ id: "initial", label: "初始", description: "待开始", required: false }],
      visualDirection: { principles: ["清晰"], palette: ["中性"], typography: ["可读"], layout: ["单面板"], components: ["操作"] },
      acceptanceCriteria: ["查看巡检结果"]
    };
    const multiPageBrief = buildPrototypeBriefSnapshot(project, baseBrief);
    const historicalIndex = '<!doctype html><html><body><main class="custom-canvas"><h1>旧版无顶栏无侧栏首页</h1></main></body></html>';
    const historicalReport = '<!doctype html><html><body><article data-legacy="verbatim"><h2>旧版独立月报页</h2></article></body></html>';
    const previous: PrototypeArtifact = {
      kind: "html",
      contractVersion: 1,
      entryPath: "index.html",
      generatedAt: "now",
      brief: multiPageBrief,
      files: [
        { path: "index.html", mimeType: "text/html", content: historicalIndex },
        { path: "report.html", mimeType: "text/html", content: historicalReport }
      ],
      interactions: []
    };
    const state = emptyState();
    const resources = new ProjectResourceService(state, { get: () => project, persist() {}, persistGlobals() {}, settingsForProject: () => state.settings });
    const context = resources.resolvePrototypeGenerationContext({ starterId: "official_template_emerald_slate_workbench" }, project)!;
    preparePrototypeWorkspace(root, project, [], context, previous, multiPageBrief, undefined, false);

    expect(existsSync(join(root, "artifact/index.html"))).toBe(false);
    expect(existsSync(join(root, "design/report.html"))).toBe(false);

    // Historical reference in current-artifact/ remains byte-for-byte unchanged
    expect(readFileSync(join(root, "current-artifact/index.html"), "utf8")).toBe(historicalIndex);
    expect(readFileSync(join(root, "current-artifact/report.html"), "utf8")).toBe(historicalReport);
  });
});
