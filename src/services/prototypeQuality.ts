import { spawnSync } from "node:child_process";
import { posix } from "node:path";
import { Script } from "node:vm";
import type { Project, PrototypeArtifact, PrototypeGenerationContext, PrototypeInteraction, PrototypeQualityFinding, PrototypeQualityReport, PrototypeWiringComparison, PrototypeWiringSnapshot } from "../domain/project/types";
import { prototypeContractCoverageIssues } from "../domain/project/prototypeCoverage";
import { staticFloorQualityFindings } from "../domain/project/prototypeReviewPolicy";

export { staticFloorQualityFindings };

export const PROTOTYPE_QUALITY_GUIDE = `# SpecPilot Prototype Studio

## Goal

Create a high-fidelity, runnable product prototype that looks deliberately designed for this project. The prototype is the visual and interaction source for later frontend implementation, not a disposable illustration.

## Product-type rule

- Tool, SaaS, admin or workflow app: open on the usable work surface. Choose navigation, information density and interaction patterns from the approved Brief and selected template. A sidebar, table/kanban toggle, drawer, KPI chart or global search shortcut is a contextual recommendation, not a universal requirement. Never add unrelated modules to resemble a reference.
- Website or landing page: make the site purpose, value and next action easy to find. Structure supporting evidence around the actual content; consider leaving a visible hint of the next content section when it makes sense.
- Game: show the real play loop, progress, feedback, completion and replay states. Do not reduce it to a settings or CRUD page.
- Mobile app: use a believable narrow-screen navigation and touch-sized controls. Avoid shrinking a desktop dashboard into a phone frame.
- Existing project: preserve the supplied information architecture and visual language unless the request explicitly changes them.

## Visual system

### Direction selection

Treat the selected visual mode as a composition direction, not a color theme. When two variants are requested, make their structure materially different and name the difference in the brief:
- editorial: magazine-like rhythm, asymmetric composition, intentional type contrast and image-led hierarchy;
- product: task-first layout, explicit controls, dense scannable information and predictable responsive collapse;
- expressive: one memorable motion, shape or typographic device tied to the product domain, with restrained supporting UI.
Do not produce two variants that only swap accent colors or copy.

1. Define palette, typography, spacing, radius, border and shadow as CSS variables in one token block. Use the selected DESIGN files as the source of truth when present.
2. Build a clear type scale appropriate to the content. Body text must remain readable; metadata may be smaller but must not carry primary meaning.
3. Choose a consistent spacing rhythm and component anatomy. Use color and decoration where they clarify the hierarchy or reflect the project's visual language.
4. Give the product one decisive visual idea that matches its domain. Do not make every screen a stack of identical white cards.
5. Use concrete project copy. Do not use lorem ipsum, Feature One, invented performance claims or unrelated sample records.
6. Keep implementation mechanics out of end-user copy unless they are part of the product described by the Brief. Local, preview, simulation and test language can be valid in developer tools and local-first products; judge it against the product goal instead of rejecting words globally. A success state must show a durable, domain-appropriate outcome such as a changed record, status, identifier or clear next step.
7. Reuse selected design tokens and component anatomy. Open Design is a fallback reference, not a mandatory visual language or CSS class namespace.

## Rule layers and precedence

Universal requirements: runnable artifact, truthful scope, working interactions, accessible controls, visible feedback and current-version evidence.
Contextual recommendations: appropriate density, navigation, shared shell, table/card treatment and state patterns, only where the Brief requires them.
Optional style: palette, border, radius, typography, motion and decoration. Do not reject a user brand color or existing component merely for differing from the default reference.
Precedence: explicit user requirements and existing engineering constraints > selected company template/design system and approved contract > contextual recommendations > optional default style.
Never invent performance claims or business facts. Use local assets or an honest missing-input state.

## Interaction and state

1. Implement every requested core interaction in real HTML/CSS/JavaScript. Navigation, tabs, dialogs, filters, forms, game actions and state changes must actually work.
2. Include the states that make the main flow understandable: initial/loading where relevant, empty, active, success and error or invalid input.
3. Every control needs visible hover/focus/disabled/selected feedback where applicable.
4. Keep the layout usable at desktop and narrow widths without horizontal overflow. At the 390px mobile viewport, every manifest action target must be physically hittable after its preceding steps: a fixed header, drawer, modal, toast or bottom navigation must not cover the target. If an overlay is intentionally open, include its real close or transition action before the next control; do not rely on element.click() or a hidden desktop control. Verify the target's hit point with the rendered DOM before writing the manifest.
5. Every interaction in the manifest must be executable from artifact/index.html, target stable selectors available in that entry-page runtime context, and assert a visible result. Do not put a login-page selector or another standalone HTML page selector in the suite unless the entry page actually navigates there first.
6. If HTML uses the hidden attribute, keep the browser's hidden behavior intact with a [hidden] { display: none !important; } rule; state-specific display rules must never reveal loading, empty or error states together.

## Preflight before handoff

- Static prototypes must run without an implementation backend. Ship a local data adapter with real create/update/delete and rendering behavior; do not depend on unimplemented /api endpoints or hide failures behind success messages. Keep the future real API integration in implementation context.
- Every scenario starts with fresh DOM, JavaScript and storage. Include creation/navigation prerequisites in that scenario, including before completing or deleting a record. No dependence on preceding scenarios or cached records.

- Start from a fresh entry page at every declared viewport and walk every manifest scenario once. Confirm each action target is present, visible and enabled before the action, and confirm the expected result is rendered in the DOM after the action.
- Syntax-check every external JavaScript file before opening the browser. Fix the exact file, line and column reported by the checker; do not continue with a partially parsed page.
- Collection, table and search interactions must change a real list/table surface and expose a visible populated or empty result; do not rely on counters, console output or a state variable that never updates the rendered DOM.
- Controls hidden by responsive rules must declare the matching viewports in the manifest. Never execute a mobile-only control in the desktop suite or use an off-screen desktop link as the mobile entry point.
- Keep result selectors stable across loading, success, empty and error transitions. If a result is created dynamically, keep its structural selector or attribute binding in the entry-page script and verify the exact input-generated business key from a fresh page. A template binding is pending runtime verification, never proof that a particular row exists.
- New records: locate the row by a known business key entered in this scenario, not a guessed auto-number, current date, array position, random ID or assumed counter. Use existing search/filter controls to find that key, assert the result row contains it, then open the row using a stable data-testid/row/detail selector present in the source. Without a search requirement, use the real post-create detail action instead of inventing a search module. Use document.querySelector-compatible CSS, not Playwright-only text selectors. Assert the row's business content before opening it. IDs may remain dynamic internally.
- Mobile assertions must target visible business content in the current work surface, not desktop-only sidebar counters. If a modal/drawer covers the next action, explicitly close it first. Keep meaningful intermediate assertions and the final changed status/filter result; do not remove failing assertions, expose desktop chrome or weaken results just to pass.

## State coverage gate

Declare state shells on real HTML elements with data-prototype-state="loading|empty|error|success|populated" (one value per element).
- Forms and data requests require loading, error and success (or populated) shells. Keep these shells in HTML even when JavaScript fills their content later.
- Mark list/search/table surfaces with data-prototype-surface="collection". They additionally require empty and populated shells, even when populated records are simulated locally.
- Mark other data-driven surfaces with data-prototype-surface="data". Static pages and synchronous game controls do not need artificial loading or empty states.
- Declarations are only static evidence. Use interaction contracts to trigger states and assert visible outcomes; preserve input on failure and provide a retry action.
- Make empty states reachable through a normal domain action such as a no-match search or filter, and include a one-step recovery path. Do not add a permanently empty navigation category solely to expose an empty state for testing.
- Edge is a test scenario, not an extra screen: verify long text, no matching results and narrow viewports. Static declarations alone do not prove visual quality or behavior.

## Composition workflow

1. Read PROJECT.md and the frozen Brief. Inspect only the relevant selected resources and existing artifact files.
2. Edit the prepared candidate in place. Keep the selected starter’s applicable section order, layout, component classes and stylesheet. Remove out-of-scope sections and sample behavior, and adapt the remaining content to the Brief. For a blank candidate, design around the user flow.
3. Write the runnable artifact under artifact/. The host packages selected assets at artifact/<resource-path> before generation and validation. Reference these paths from the UI; source-assets/ is a workspace input directory, not part of the public URL. Example: source-assets/icons/search/icon.svg is published as artifact/icons/search/icon.svg, referenced by icons/search/icon.svg from index.html. Preserve existing asset edits.
4. Review the finished artifact against this file. Fix weak hierarchy, generic copy, missing states, broken interactions and narrow-screen issues before finishing.

## Required output

- artifact/index.html is the entry page.
- CSS and JavaScript may be separate files under artifact/.
- artifact/specpilot-interactions.json contains {"contractVersion":1,"entryPath":"index.html","interactions":[...]}.
- Each interaction starts on a fresh entry page with empty local/session storage. Include all prerequisite actions in its own steps; never depend on an earlier interaction. For Prototype Brief v2, add requirementIds and map every interactionRequirements ID to at least one real scenario. Also add moduleIds and fileDependencies; fileDependencies must include the entry page and every HTML/CSS/JS/asset used by that scenario, with shared files listed by every dependent scenario. Use optional interaction-level viewports: ["mobile"], ["desktop"] or ["tablet"] for device-specific controls; omitted means every viewport. Never put viewports on an individual step. If desktop and mobile require different prerequisite steps, create separate stable interaction IDs ending in -desktop and -mobile and declare their interaction-level viewports. Breakpoints are mobile <=600px, tablet <=900px, desktop >900px.
- Do not return the artifact only in chat. The files are the result.`;

export function projectPrototypeDirection(project: Project) {
  const kind = project.analysis.projectKind;
  if (kind === "game") return "优先呈现真实玩法循环、关卡进度、即时反馈、完成与重玩状态。";
  if (kind === "website") return "优先呈现产品价值、可信证据、内容节奏和明确转化路径。";
  if (kind === "mobile-app") return "优先呈现移动端主任务、底部或层级导航和触控状态。";
  if (kind === "saas" || kind === "web-app") return "优先呈现主任务明确、信息可扫描的专业工作面；按 Brief 和所选基座决定导航、密度与详情形式。看板、抽屉、指标和搜索仅在业务需要时加入，不自动补造模块或套用营销首页。";
  if (kind === "existing-project") return "优先延续现有项目的信息架构、组件语言和交互习惯。";
  return "优先呈现用户的核心任务和可操作结果，避免套用与项目无关的通用页面。";
}

export function prototypeQualityIssues(artifact: Pick<PrototypeArtifact, "entryPath" | "files" | "interactions" | "brief">, generationContext?: PrototypeGenerationContext, projectKind?: Project["analysis"]["projectKind"]) {
  const issues: string[] = [];
  const entry = artifact.files.find((file) => file.path === artifact.entryPath);
  const textFiles = artifact.files.filter((file) => /^(text\/|application\/(javascript|json))/.test(file.mimeType));
  const source = textFiles.map((file) => file.content).join("\n");
  const selectedStarterPaths = new Set((generationContext?.starter?.files || []).map((file) => file.path));
  const selectedStarterFiles = textFiles.filter((file) => selectedStarterPaths.has(file.path));
  // Compare aliases (for example a starter styles.css copied to shell.css)
  // against the frozen resource snapshot, not against post-processed output.
  const selectedStarterContents = new Set((generationContext?.starter?.files || []).map((file) => file.content));
  const generatedSource = textFiles.filter((file) => !selectedStarterPaths.has(file.path) && !selectedStarterContents.has(file.content)).map((file) => file.content).join("\n");
  // The host runs the suite from the declared entry page. Other HTML pages are
  // valid linked screens, but their selectors are not present until navigation
  // happens and must not make the entry-page contract look valid.
  const entryRuntimeSource = textFiles
    .filter((file) => file.path === artifact.entryPath || file.mimeType !== "text/html")
    .map((file) => file.content)
    .join("\n");
  const html = entry?.content || "";
  const css = artifact.files.filter((file) => file.mimeType === "text/css").map((file) => file.content).join("\n") + html;

  if (!entry || entry.mimeType !== "text/html") issues.push("缺少可运行的 HTML 入口文件");
  if (html && !/<meta[^>]+name=["']viewport["']/i.test(html)) issues.push("入口页面缺少响应式 viewport");
  if (html && !/<main\b/i.test(html) && !/(?:id|class)=["'][^"']*(?:app|main|content|workspace)[^"']*["']/i.test(html)) issues.push("入口页面缺少明确的主任务区域");
  const hostChecks = artifact.brief?.version === 2 && artifact.brief.hostChecks;
  if (!hostChecks && source.length < 2500) issues.push("原型内容过少，尚未达到可评审的高保真完成度");
  if (!hostChecks && !/:root\s*\{[\s\S]*--[\w-]+\s*:/i.test(css)) issues.push("没有集中定义可复用的视觉设计变量");
  if (!hostChecks && !/@media\b/i.test(css)) issues.push("没有提供窄屏响应式布局规则");
  issues.push(...responsiveOverflowIssues(css));
  if (/\shidden(?:\s|>)/i.test(html) && /\bdisplay\s*:\s*(?:grid|flex|block|inline(?:-block)?)/i.test(css) && !/\[hidden\]\s*\{[\s\S]*display\s*:\s*none\s*!important/i.test(css)) issues.push("hidden 状态缺少强制隐藏规则，加载、空状态或错误状态可能同时显示");
  if (/(?:src|href)\s*=\s*["']https?:\/\//i.test(source)) issues.push("原型引用了制品包之外的网络资源");
  if (/lorem ipsum|feature one|feature two|placeholder copy/i.test(source)) issues.push("原型仍包含通用占位文案");
  // A selected starter is an explicit visual input. Keep its existing icons;
  // generated files still follow the icon quality rule below.
  const antiAiSource = generationContext?.starter && selectedStarterFiles.length ? generatedSource : source;
  // A color value alone says nothing about brand fidelity or visual quality.
  // Palette/composition is reviewed against the Brief and selected resources,
  // not rejected by a global default-style blacklist.
  if (/[✨⚡\u{1F300}-\u{1FAFF}]/u.test(antiAiSource)) issues.push("原型使用 emoji 作为界面图标，请改用项目资源或单线 SVG 图标");
  if (/(?:\b10x\b|10×(?!\s*\d)|99\.9%|\b3x\b|3×(?!\s*\d)|更快\s*\d+\s*倍|提升\s*\d+%)/i.test(source)) issues.push("原型包含未经来源证明的性能或收益指标");
  if (isPublicWebsitePrototype(artifact.brief?.productType, projectKind) && /(?:本地预览|模拟结果|测试入口|尚未发送至服务端|当前仅完成本地暂存)/i.test(html)) issues.push("面向访客的网站暴露了内部实现状态，请改为符合 Prototype Brief 的真实用户结果");
  issues.push(...prototypeJavaScriptSyntaxIssues(artifact.files));
  if (!hostChecks) issues.push(...prototypeStateIssues(artifact.files));
  if (!artifact.interactions?.length) issues.push("缺少可执行的核心交互契约");
  for (const interaction of artifact.interactions || []) {
    if (!interaction.steps.some(step => step.action !== "assert") && !(artifact.brief?.version === 2 && interaction.stateId && artifact.brief.states.some((state) => state.id === interaction.stateId))) {
      issues.push(`交互“${interaction.label}”缺少操作步骤或有效的初始状态映射`);
    }
  }
  issues.push(...prototypeContractCoverageIssues(artifact));

  const requiredAssets = (generationContext?.assetPacks || []).flatMap((pack) => (pack.files || []).filter((file) => file.role === "asset").map((file) => file.path));
  const artifactPaths = new Set(artifact.files.map((file) => file.path));
  const missingAssets = requiredAssets.filter((path) => !artifactPaths.has(path));
  if (missingAssets.length) issues.push(`缺少已选择的资源文件：${missingAssets.join("、")}`);

  if (artifact.brief) {
    const htmlPaths = new Set(artifact.files.filter((file) => file.mimeType === "text/html").map((file) => file.path));
    const routeDocumentPath = (route: string) => (route.split(/[?#]/, 1)[0] || artifact.entryPath).replace(/^\//, "") || artifact.entryPath;
    const hasSpaRoute = (route: string) => {
      if (!route.includes(":")) return false;
      const staticPrefix = route.slice(0, route.indexOf(":"));
      return !!staticPrefix && entryRuntimeSource.includes(staticPrefix.replace(/\/$/, "")) && /location\.pathname|history\.(?:pushState|replaceState)|popstate/i.test(entryRuntimeSource);
    };
    const missingPages = artifact.brief.pageMap
      .map((page) => ({ declared: page.route, path: routeDocumentPath(page.route) }))
      .filter(({ declared, path }) => path !== artifact.entryPath && !htmlPaths.has(path) && !htmlPaths.has(`${path}.html`) && !htmlPaths.has(sanitizePrototypeRouteToPath(path)) && !hasSpaRoute(declared))
      .map(({ declared }) => declared.replace(/^\//, "") || artifact.entryPath);
    if (missingPages.length) issues.push(`Prototype Brief 中的页面尚未生成：${[...new Set(missingPages)].join("、")}`);
    // A page map describes user-visible screens, not necessarily separate HTML
    // documents. Single-page applications may implement several routes/views
    // in one entry document; the brief's route still has to be reachable from
    // the entry runtime (checked below against interaction selectors).
    const distinctDocumentRoutes = new Set(artifact.brief.pageMap
      .map((page) => routeDocumentPath(page.route))
      .filter((route) => route !== artifact.entryPath && !route.includes(":")));
    if ([...distinctDocumentRoutes].some((route) => !htmlPaths.has(route) && !htmlPaths.has(`${route}.html`) && !htmlPaths.has(sanitizePrototypeRouteToPath(route)))) {
      issues.push("Prototype Brief 声明了独立 HTML 页面，但对应页面文件未生成");
    }
  }

  // Starter chrome must not retain dead hash links after being adapted to a
  // different product. Real section anchors and intentional hash routers pass.
  const deadNavigationHashes = [...html.matchAll(/<nav\b[\s\S]*?<\/nav\s*>/gi)]
    .flatMap(([nav]) => [...nav.matchAll(/<a\b[^>]*\bhref\s*=\s*["']#([\w-]+)["'][^>]*>/gi)].map(([, hash]) => hash))
    .filter((hash) => !new RegExp(`\\bid=["']${escapeRegExp(hash)}["']`, "i").test(html))
    .filter((hash) => !/\b(?:hashchange|location\.hash|URLSearchParams\s*\(\s*location\.hash)/i.test(entryRuntimeSource));
  if (deadNavigationHashes.length) issues.push(`导航链接缺少页面目标：${[...new Set(deadNavigationHashes)].map((hash) => `#${hash}`).join("、")}`);

  if (!hostChecks) issues.push(...prototypeSelectorChecks(artifact).filter(check => check.status === "missing").map(check => check.message));
  for (const interaction of artifact.interactions || []) {
    const selector = interaction.steps[0]?.selector || "";
    if (interaction.steps.some((step) => step.action === "click" && step.value !== undefined)) issues.push(`交互“${interaction.label}”的填写步骤必须使用 input 动作`);
    if (interaction.steps[0]?.action !== "assert" && selector && selectorTargetsInaccessibleControl(selector, html)) issues.push(`交互“${interaction.label}”的目标控件不可由真实用户操作（hidden 或 tabindex=-1）`);
    if (interaction.steps[0]?.action !== "assert" && !interaction.viewports?.length && selector && selectorHiddenInResponsiveRule(selector, css)) issues.push(`交互“${interaction.label}”的入口在部分视口隐藏，请声明适用的 viewports`);
  }
  for (const ids of prototypeDuplicateScenarioGroups(artifact.interactions || [])) {
    issues.push(`交互契约存在重复场景：${ids.join("、")}；保留各场景 ID、需求和状态映射，修正为各自真实操作与结果，禁止删除场景或只改标签消除重复`);
  }
  return [...new Set(issues)];
}

type SelectorSourceStatus = "source-supported" | "runtime-required" | "missing";

/** Static support is never proof of live DOM presence. Dynamic bindings need the browser gate. */
export function selectorSourceStatus(selector: string, source: string): SelectorSourceStatus {
  if (/[\[\]]/.test(selector.replace(/\[[^\]]*\]/g, ""))) return "missing";
  if (selectorExistsInSource(selector, source)) return "source-supported";
  const withoutAttributes = selector.replace(/\[[^\]]*\]/g, "");
  const ids = [...withoutAttributes.matchAll(/#([\w-]+)/g)].map(match => match[1]);
  const classes = [...withoutAttributes.matchAll(/\.([\w-]+)/g)].map(match => match[1]);
  const attributeMatches = [...selector.matchAll(/\[([\w-]+)(?:=["']?([^\]"']+)["']?)?\]/g)];
  if (!attributeMatches.length || /[\[\]]/.test(selector.replace(/\[([\w-]+)(?:=["']?([^\]"']+)["']?)?\]/g, ""))) return "missing";
  if (!ids.every(id => idExistsInSource(id, source)) || !classes.every(name => classExistsInSource(name, source))) return "missing";
  // Defer only understood compounds. Unknown structural tokens or pseudo syntax
  // must not become valid merely because one attribute uses interpolation.
  const structure = withoutAttributes.replace(/[#.][\w-]+/g, "");
  if (!/^[\w\s*>+~-]*$/.test(structure)) return "missing";
  const tags = structure.match(/[a-zA-Z][\w-]*/g) || [];
  if (!tags.every(tag => new RegExp(`<${escapeRegExp(tag)}\\b|\\bcreateElement\\s*\\(\\s*["']${escapeRegExp(tag)}["']`, "i").test(source))) return "missing";
  let requiresRuntime = false;
  for (const [, name, rawValue] of attributeMatches) {
    const value = rawValue?.trim();
    if (attributeExistsInSource(name, value, source)) continue;
    if (!value || !dynamicAttributeBindings(name, source).some(([, , prefix, expression, suffix]) => {
      if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(expression.trim())) return false;
      if (prefix.includes("${") || suffix.includes("${")) return false;
      return value.startsWith(prefix) && value.endsWith(suffix) && value.length > prefix.length + suffix.length;
    })) return "missing";
    requiresRuntime = true;
  }
  return requiresRuntime ? "runtime-required" : "missing";
}

/** Preserve the same entry/navigation contexts for both rejection and runtime deferral. */
export function prototypeSelectorChecks(artifact: Pick<PrototypeArtifact, "entryPath" | "files" | "interactions">) {
  const textFiles = artifact.files.filter(file => /^(text\/|application\/(javascript|json))/.test(file.mimeType));
  const entrySource = textFiles.filter(file => file.path === artifact.entryPath || file.mimeType !== "text/html").map(file => file.content).join("\n");
  return (artifact.interactions || []).flatMap(interaction => {
    const navigation = navigationTargetForInteraction(interaction, artifact.files);
    const targetSource = navigation ? `${artifact.files.find(file => file.path === navigation.path)?.content || ""}\n${entrySource}` : entrySource;
    const checks: Array<{ interactionId: string; selector: string; status: SelectorSourceStatus; message: string }> = [];
    const add = (selector: string, source: string, message: string) => {
      if (selector) checks.push({ interactionId: interaction.id, selector, status: selectorSourceStatus(selector, source), message });
    };
    add(interaction.steps[0]?.selector || "", entrySource, `交互“${interaction.label}”的首个选择器未出现在入口页面运行上下文中`);
    for (const [index, step] of interaction.steps.entries()) {
      if (step.expected) add(step.expected.selector, navigation && index >= navigation.stepIndex ? targetSource : entrySource, `交互“${interaction.label}”第 ${index + 1} 步的中间断言选择器未出现在运行上下文中`);
      if (index > 0) add(step.selector || "", navigation && index > navigation.stepIndex ? targetSource : entrySource, `交互“${interaction.label}”第 ${index + 1} 步的选择器未出现在入口页面运行上下文中`);
    }
    add(interaction.expected.selector, targetSource, `交互“${interaction.label}”的结果选择器未出现在入口页面运行上下文中`);
    return checks;
  });
}

export function prototypeDuplicateScenarioGroups(interactions: PrototypeInteraction[]) {
  const signatures = new Map<string, string[]>();
  for (const interaction of interactions) {
    const signature = JSON.stringify([interaction.steps.map(step => [step.action, step.selector, step.value, step.expected]), interaction.expected, [...new Set(interaction.viewports || ["desktop", "mobile", "tablet"])].sort()]);
    signatures.set(signature, [...(signatures.get(signature) || []), interaction.id]);
  }
  return [...signatures.values()].filter(ids => ids.length > 1);
}

export function navigationTargetForInteraction(interaction: PrototypeInteraction, files: Pick<PrototypeArtifact["files"][number], "path" | "mimeType">[]) {
  for (const [stepIndex, step] of interaction.steps.entries()) {
    if (step.action !== "click") continue;
    const href = step.selector.match(/^a\[href\s*=\s*["']?([^"'\]]+)["']?\]$/i)?.[1];
    if (!href) continue;
    const documentPath = href.split(/[?#]/, 1)[0];
    if (!documentPath || !/\.html?$/i.test(documentPath)) continue;
    const path = posix.normalize(documentPath.replace(/^\.\//, "").replace(/^\//, ""));
    if (path.startsWith("../") || !files.some((file) => file.path === path && file.mimeType === "text/html")) continue;
    return { stepIndex, path, href: `${path}${href.slice(documentPath.length)}` };
  }
  return undefined;
}

// Responsive navigation prerequisites depend on live visibility and menu state,
// not selector names. The mandatory browser gate verifies every actual step.

export function prototypeJavaScriptSyntaxIssues(files: PrototypeArtifact["files"]) {
  const modulePaths = externalModulePaths(files);
  return files
    .filter((file) => file.mimeType === "application/javascript" || /\.(?:js|mjs)$/i.test(file.path))
    .flatMap((file) => {
      const module = file.path.toLowerCase().endsWith(".mjs") || modulePaths.has(file.path);
      if (module) {
        const result = spawnSync(process.execPath, ["--check", "--input-type=module"], {
          input: file.content,
          encoding: "utf8",
          timeout: 5_000,
          maxBuffer: 256 * 1024
        });
        if (result.status === 0) return [];
        const detail = result.stderr || result.error?.message || "模块脚本语法预检失败";
        return [formatJavaScriptSyntaxIssue(file.path, file.content, detail)];
      }
      try {
        new Script(file.content, { filename: file.path });
        return [];
      } catch (error) {
        const detail = error instanceof Error ? error.stack || error.message : String(error);
        return [formatJavaScriptSyntaxIssue(file.path, file.content, detail)];
      }
    });
}

function externalModulePaths(files: PrototypeArtifact["files"]) {
  const paths = new Set<string>();
  for (const page of files.filter((file) => file.mimeType === "text/html")) {
    for (const match of page.content.matchAll(/<script\b([^>]*)>[^<]*<\/script\s*>/gi)) {
      const attributes = match[1];
      if (!/\btype\s*=\s*(["'])module\1/i.test(attributes)) continue;
      const source = attributes.match(/\bsrc\s*=\s*(["'])(.*?)\1/i)?.[2]?.split(/[?#]/)[0];
      if (!source || /^(?:https?:)?\/\//i.test(source)) continue;
      paths.add(source.startsWith("/") ? posix.normalize(source.slice(1)) : posix.normalize(posix.join(posix.dirname(page.path), source)));
    }
  }
  return paths;
}

function formatJavaScriptSyntaxIssue(path: string, source: string, detail: string) {
  const output = detail.split(/\r?\n/);
  const locationIndex = output.findIndex((line) => /(?:\[stdin\]|\.m?js):(\d+)(?::(\d+))?\s*$/.test(line));
  const location = locationIndex >= 0 ? output[locationIndex].match(/:(\d+)(?::(\d+))?\s*$/) : undefined;
  const line = Number(location?.[1] || 1);
  const marker = locationIndex >= 0 ? output.slice(locationIndex + 1, locationIndex + 4).find((value) => value.includes("^")) : undefined;
  const column = Number(location?.[2] || (marker ? marker.indexOf("^") + 1 : 1));
  const message = output.map((value) => value.match(/^SyntaxError:\s*(.+)$/)?.[1]).find(Boolean) || "脚本语法不完整";
  const sourceLine = source.split(/\r?\n/)[Math.max(0, line - 1)] || "";
  const start = Math.max(0, column - 1 - 80);
  const end = Math.min(sourceLine.length, column - 1 + 160);
  const snippet = `${start > 0 ? "…" : ""}${sourceLine.slice(start, end).trim()}${end < sourceLine.length ? "…" : ""}`.slice(0, 260);
  return `${path}:${line}:${column} JavaScript 语法错误：${message}${snippet ? `；代码片段：${snippet}` : ""}`;
}

export function isPublicWebsitePrototype(productType?: string, projectKind?: Project["analysis"]["projectKind"]) {
  if (projectKind) return projectKind === "website";
  return /(?:website|landing|官网|品牌站|营销页|作品集|门户)/i.test(productType || "");
}

function selectorTargetsInaccessibleControl(selector: string, html: string) {
  const id = selector.match(/^#([\w-]+)$/)?.[1];
  if (!id) return false;
  const tag = html.match(new RegExp(`<(?:button|a|input|select|textarea)[^>]*\\bid=["']${escapeRegExp(id)}["'][^>]*>`, "i"))?.[0];
  if (!tag) return false;
  const tagStart = html.indexOf(tag);
  let context = tagStart >= 0 ? html.slice(Math.max(0, html.lastIndexOf(">", Math.max(0, tagStart - 500)) + 1), Math.min(html.length, tagStart + tag.length + 20)) : "";
  for (let pass = 0; pass < 3; pass += 1) {
    context = context.replace(/<(svg|span|i|p|article|section|header|div)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  }
  return /(?:\shidden(?:\s|=|>))/i.test(tag)
    || /\btabindex=["']-1["']/i.test(tag)
    || /\bprototype-hooks\b/i.test(context)
    || /aria-hidden=["']true["']/i.test(context)
    || /(?:left|top)\s*:\s*-\d{3,}/i.test(context);
}

function selectorHiddenInResponsiveRule(selector: string, css: string) {
  const token = selector.match(/^([#.][\w-]+)$/)?.[1];
  if (!token) return false;
  const escaped = escapeRegExp(token);
  return new RegExp(`@media[^{}]*\\{[\\s\\S]{0,1600}${escaped}[^{}]*\\{[^{}]*display\\s*:\\s*none`, "i").test(css);
}

function responsiveOverflowIssues(css: string) {
  const issues: string[] = [];
  for (const match of css.matchAll(/@media\s*\((?:[^)]*?\bmax-width\s*:\s*(\d+)px[^)]*)\)\s*\{([\s\S]*?)\}/gi)) {
    const viewport = Number(match[1]);
    const body = match[2];
    const fixed = [...body.matchAll(/(?:min-width|width)\s*:\s*(\d+)px/gi)].map((item) => Number(item[1])).filter((value) => value > viewport);
    if (fixed.length && !/max-width\s*:\s*100%/i.test(body)) issues.push(`窄屏 ${viewport}px 响应式规则包含 ${Math.max(...fixed)}px 固定宽度，可能造成横向溢出`);
  }
  return issues;
}

function qualityGateForIssue(issue: string): { gate: string; tier: PrototypeQualityFinding["tier"]; recommendation?: string } {
  if (/emoji|未经来源证明|暴露了内部实现状态/.test(issue)) {
    return { gate: /emoji/.test(issue) ? "30a" : /指标/.test(issue) ? "46a" : /内部实现/.test(issue) ? "19" : "2a", tier: "reflex", recommendation: "保留项目事实和设计体系，移除模板化视觉或未经证明的内容" };
  }
  if (/原型内容过少/.test(issue)) return { gate: "58", tier: "finish", recommendation: "补齐项目真实内容和可评审的核心状态" };
  if (/缺少加载状态|缺少错误状态|缺少空状态|缺少成功或有数据状态/.test(issue)) return { gate: "state", tier: "floor", recommendation: "为数据表面声明真实可达的加载、空、错误和成功状态" };
  if (/响应式|横向溢出|viewport|固定宽度/.test(issue)) return { gate: "34", tier: "floor", recommendation: "使用响应式布局并在目标视口验证无横向溢出" };
  if (/设计变量|颜色|字体/.test(issue)) return { gate: "48", tier: "floor", recommendation: "将视觉值集中到可复用 token" };
  if (/JavaScript 语法/.test(issue)) return { gate: "syntax", tier: "floor", recommendation: "修复报告中的脚本语法错误后重新验收" };
  if (/网络资源|外部网络/.test(issue)) return { gate: "asset", tier: "floor", recommendation: "将运行所需资源放入制品包并使用相对路径" };
  if (/交互|页面尚未生成|页面文件数量|Brief|选择器|契约/.test(issue)) return { gate: "contract", tier: "floor", recommendation: "保持冻结 Brief、入口页面和交互契约一致" };
  return { gate: "quality", tier: "floor", recommendation: "修复该确定性质量问题后重新验收" };
}

function addStaticQualityFindings(
  artifact: Pick<PrototypeArtifact, "entryPath" | "files" | "interactions" | "brief" | "generationContext">,
  findings: PrototypeQualityFinding[],
  generationContext?: PrototypeGenerationContext
) {
  const css = artifact.files.filter(file => file.mimeType === "text/css").map(file => file.content).join("\n") + artifact.files.filter(file => file.path === artifact.entryPath).map(file => file.content).join("\n");
  const source = artifact.files.filter(file => /^(text\/|application\/(javascript|json))/.test(file.mimeType)).map(file => file.content).join("\n");
  const add = (id: string, gate: string, tier: PrototypeQualityFinding["tier"], message: string, recommendation: string) => {
    if (findings.some(item => item.id === id)) return;
    findings.push({ id, gate, tier, severity: tier === "floor" ? "blocker" : tier === "reflex" ? "warning" : "info", blocking: tier === "floor", message, recommendation });
  };
  for (const floor of staticFloorQualityFindings(artifact, generationContext)) {
    if (!findings.some(item => item.id === floor.id)) findings.push(floor);
  }
  const hasInteractive = /<(?:button|a|input|select|textarea)\b/i.test(source) || Boolean(artifact.interactions?.length);
  if (hasInteractive && !/:focus-visible\b/i.test(css)) add("accessibility-focus-visible", "26a", "reflex", "交互页面没有声明 focus-visible 状态", "为键盘焦点提供可见且不引发布局跳动的 focus-visible 样式");
  const hasMotion = /(?:transition|animation)\s*:/i.test(css);
  if (hasMotion && !/prefers-reduced-motion\s*:\s*reduce/i.test(css)) add("accessibility-reduced-motion", "27", "reflex", "页面包含动效但没有 reduced-motion 降级", "为动效增加 prefers-reduced-motion: reduce 覆盖");
}

export function prototypeQualityReport(artifact: Pick<PrototypeArtifact, "entryPath" | "files" | "interactions" | "brief" | "generationContext">, generationContext?: PrototypeGenerationContext, projectKind?: Project["analysis"]["projectKind"]): PrototypeQualityReport {
  const findings = prototypeQualityIssues(artifact, generationContext, projectKind).map((message, index) => {
    const meta = qualityGateForIssue(message);
    return { id: `quality-${index + 1}`, gate: meta.gate, tier: meta.tier, severity: meta.tier === "floor" ? "blocker" : meta.tier === "reflex" ? "warning" : "info", blocking: meta.tier === "floor", message, recommendation: meta.recommendation } satisfies PrototypeQualityFinding;
  });
  addStaticQualityFindings(artifact, findings, generationContext);
  const floorFails = findings.filter(item => item.tier === "floor").length;
  return {
    version: 1,
    passed: findings.every(item => !item.blocking),
    findings,
    summary: {
      floorFails,
      reflexFindings: findings.filter(item => item.tier === "reflex").length,
      finishFindings: findings.filter(item => item.tier === "finish").length
    },
    checkedAt: new Date().toISOString()
  };
}

function uniqueSorted(values: string[]) {
  return [...new Set(values.map(value => value.trim()).filter(Boolean))].sort();
}

function wiringValue(value: string | undefined) {
  return (value || "").replace(/\s+/g, " ").trim();
}

export function prototypeWiringSnapshot(artifact: Pick<PrototypeArtifact, "files" | "interactions">): PrototypeWiringSnapshot {
  const html = artifact.files.filter(file => file.mimeType === "text/html").map(file => file.content).join("\n");
  const inlineScripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)].map(match => match[1]).join("\n");
  const scripts = `${inlineScripts}\n${artifact.files.filter(file => /javascript|\.m?js$/i.test(`${file.mimeType} ${file.path}`)).map(file => file.content).join("\n")}`;
  const links = [...html.matchAll(/<a\b[^>]*\bhref\s*=\s*(["'])(.*?)\1/gi)].map(match => wiringValue(match[2]));
  const fields = [...html.matchAll(/<(input|select|textarea)\b([^>]*)>/gi)].map(([, tag, attributes]) => {
    const id = attributes.match(/\bid\s*=\s*(["'])(.*?)\1/i)?.[2];
    const name = attributes.match(/\bname\s*=\s*(["'])(.*?)\1/i)?.[2];
    const testId = attributes.match(/\bdata-testid\s*=\s*(["'])(.*?)\1/i)?.[2];
    const label = attributes.match(/\baria-label\s*=\s*(["'])(.*?)\1/i)?.[2];
    return `${tag}:${id || name || testId || label || "anonymous"}`;
  });
  const handlers = [
    ...[...html.matchAll(/\bon([a-z]+)\s*=\s*(["'])/gi)].map(match => `inline:${match[1].toLowerCase()}`),
    ...[...scripts.matchAll(/\.(?:addEventListener|on)\s*\(\s*["']([^"']+)["']/gi)].map(match => `script:${match[1].toLowerCase()}`)
  ];
  const selectors = [
    ...[...scripts.matchAll(/\bquerySelector(?:All)?\s*\(\s*["'`]([^"'`]+)["'`]/g)].map(match => match[1]),
    ...[...scripts.matchAll(/\bgetElementById\s*\(\s*["']([^"']+)["']/g)].map(match => `#${match[1]}`),
    ...(artifact.interactions || []).flatMap(interaction => [interaction.id, ...interaction.steps.map(step => step.selector), interaction.expected.selector])
  ];
  const headings = [...html.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)].map(([, level, text]) => `h${level}:${wiringValue(text.replace(/<[^>]+>/g, ""))}`);
  return { links: uniqueSorted(links), fields: uniqueSorted(fields), handlers: uniqueSorted(handlers), selectors: uniqueSorted(selectors), headings: uniqueSorted(headings) };
}

export function comparePrototypeWiring(before: PrototypeWiringSnapshot, after: PrototypeWiringSnapshot): PrototypeWiringComparison {
  const keys: Array<keyof PrototypeWiringSnapshot> = ["links", "fields", "handlers", "selectors", "headings"];
  const missing: Partial<PrototypeWiringSnapshot> = {};
  const preserved = {} as PrototypeWiringSnapshot;
  const dropped: string[] = [];
  for (const key of keys) {
    const lost = before[key].filter(item => !after[key].includes(item));
    const kept = before[key].filter(item => after[key].includes(item));
    if (lost.length) { missing[key] = lost; dropped.push(...lost.map(item => `${key}:${item}`)); }
    preserved[key] = kept;
  }
  return { preserved, missing, dropped: uniqueSorted(dropped) };
}

function prototypeStateIssues(files: PrototypeArtifact["files"]) {
  const issues: string[] = [];
  for (const page of files.filter((file) => file.mimeType === "text/html")) {
    const html = page.content.replace(/<!--[\s\S]*?-->/g, "").replace(/<(pre|code|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)].map(([, attributes, inline]) => {
      const src = attributes.match(/\ssrc\s*=\s*(["'])(.*?)\1/i)?.[2];
      if (!src) return inline;
      const path = src.startsWith("/") ? posix.normalize(src.slice(1)) : posix.join(posix.dirname(page.path), src);
      return files.find((file) => file.path === path.split(/[?#]/)[0])?.content || "";
    }).join("\n").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const markup = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
    const tags = markup.match(/<[a-z][^>]*>/gi) || [];
    const collection = tags.some((tag) => /\sdata-prototype-surface\s*=\s*(["'])collection\1/i.test(tag));
    const dataSurface = collection || tags.some((tag) => /\sdata-prototype-surface\s*=\s*(["'])data\1/i.test(tag));
    const form = tags.some((tag) => /^<form(?:\s|>)/i.test(tag));
    const request = /\b(?:fetch\s*\(|new\s+XMLHttpRequest\s*\(|axios(?:\.(?:get|post|put|patch|delete|request))?\s*\()/i.test(scripts);
    if (!dataSurface && !form && !request) continue;
    const states = new Set(tags.map((tag) => tag.match(/\sdata-prototype-state\s*=\s*(["'])(loading|empty|error|success|populated)\1/i)?.[2]?.toLowerCase()).filter(Boolean));
    const requireState = (state: string, label: string) => {
      if (!states.has(state)) issues.push(`${page.path}：缺少${label}状态节点声明 data-prototype-state="${state}"`);
    };
    requireState("loading", "加载");
    requireState("error", "错误");
    if (collection) {
      requireState("empty", "空");
      requireState("populated", "有数据");
    } else if (!states.has("success") && !states.has("populated")) {
      issues.push(`${page.path}：缺少成功或有数据状态节点声明 data-prototype-state="success" 或 "populated"`);
    }
  }
  return issues;
}

function idExistsInSource(id: string, source: string): boolean {
  if (new RegExp(`\\bid=["']${escapeRegExp(id)}["']`, "i").test(source)) return true;
  if (finiteDynamicIdValues(source).has(id)) return true;
  const dynamicPrefix = id.match(/^([a-z][\w-]*?)-\d+$/i)?.[1];
  if (dynamicPrefix) {
    const prefix = escapeRegExp(`${dynamicPrefix}-`);
    const dynamicPattern = "\\bid\\s*[:=]\\s*[\\\"'`]" + "[^\\\"'`]*" + prefix + "(?:\\$\\{|[\\\"'`]\\s*\\+)";
    if (new RegExp(dynamicPattern, "i").test(source)) return true;
  }
  const dynamicTemplates = [...source.matchAll(/\bid\s*=\s*(["'`])([^"'`]*?)\$\{\s*([^}]+?)\s*\}([^"'`]*)\1/gi)];
  for (const [, , templatePrefix, , templateSuffix] of dynamicTemplates) {
    if (!id.startsWith(templatePrefix) || !id.endsWith(templateSuffix)) continue;
    const value = id.slice(templatePrefix.length, id.length - templateSuffix.length || undefined);
    if (!value || !new RegExp("(?:[\"'`])" + escapeRegExp(value) + "(?:[\"'`])").test(source)) continue;
    return true;
  }
  return false;
}

function classExistsInSource(className: string, source: string): boolean {
  const escaped = escapeRegExp(className);
  return new RegExp(`(?:\\bclass=["'][^"']*\\b${escaped}\\b|classList\\.(?:add|toggle|replace)\\s*\\([^)]*?["'\`]${escaped}["'\`]|className\\s*=[^;\\n]*?["'\`]${escaped}["'\`])`, "i").test(source);
}

function dynamicAttributeBindings(name: string, source: string) {
  return [...source.matchAll(new RegExp(`\\b${escapeRegExp(name)}\\s*=\\s*(["'\`])([^"'\`]*?)\\$\\{\\s*([^}]+?)\\s*\\}([^"'\`]*)\\1`, "gi"))];
}

function attributeExistsInSource(name: string, value: string | undefined, source: string): boolean {
  if (!value) {
    return new RegExp(`\\b${escapeRegExp(name)}(?:=["'][^"']*["'])?`, "i").test(source);
  }
  const cleanValue = value.replace(/^['"]|['"]$/g, "");
  if (new RegExp(`\\b${escapeRegExp(name)}=["']${escapeRegExp(cleanValue)}["']`, "i").test(source)) return true;
  if (new RegExp(`\\bsetAttribute\\s*\\(\\s*["'\`]${escapeRegExp(name)}["'\`]\\s*,\\s*(?:String\\s*\\(\\s*)?["'\`]?${escapeRegExp(cleanValue)}["'\`]?`, "i").test(source)) return true;
  const dynamicTemplates = dynamicAttributeBindings(name, source);
  for (const [, , templatePrefix, expression, templateSuffix] of dynamicTemplates) {
    if (!cleanValue.startsWith(templatePrefix) || !cleanValue.endsWith(templateSuffix)) continue;
    const inner = cleanValue.slice(templatePrefix.length, cleanValue.length - templateSuffix.length || undefined);
    if (!inner) continue;
    const quotedValue = new RegExp("(?:[\"'`])" + escapeRegExp(inner) + "(?:[\"'`])").test(source);
    const property = expression.match(/\.([A-Za-z_$][\w$]*)\s*$/)?.[1];
    const numericValue = /^\d+$/.test(inner) && property && new RegExp(`\\b${escapeRegExp(property)}\\s*:\\s*${escapeRegExp(inner)}\\b`).test(source);
    if (!quotedValue && !numericValue) continue;
    return true;
  }
  return false;
}

export function selectorExistsInSource(selector: string, source: string) {
  if (source.includes(selector)) return true;
  const singleId = selector.match(/^#([\w-]+)$/)?.[1];
  if (singleId) return idExistsInSource(singleId, source);

  const withoutAttributes = selector.replace(/\[[^\]]*\]/g, "");
  const ids = [...withoutAttributes.matchAll(/#([\w-]+)/g)].map((m) => m[1]);
  const classes = [...withoutAttributes.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
  const attributes = [...selector.matchAll(/\[([\w-]+)(?:=["']?([^\]"']+)["']?)?\]/g)].map(([, name, value]) => ({ name, value: value?.trim() }));

  const hasIdentifier = ids.length > 0 || classes.length > 0 || attributes.length > 0;
  if (!hasIdentifier) return false;

  const idsOk = ids.length === 0 || ids.every((id) => idExistsInSource(id, source));
  const classesOk = classes.length === 0 || classes.every((cls) => classExistsInSource(cls, source));
  const attrsOk = attributes.length === 0 || attributes.every(({ name, value }) => attributeExistsInSource(name, value, source));

  return idsOk && classesOk && attrsOk;
}

function finiteDynamicIdValues(source: string) {
  const values = new Set<string>();
  const variables = new Set(
    [...source.matchAll(/\bid\s*=\s*(["'])\$\{\s*([A-Za-z_$][\w$]*)\s*\}\1/gi)]
      .map((match) => match[2])
  );
  for (const variable of variables) {
    const declaration = new RegExp(`\\b(?:const|let|var)\\s+${escapeRegExp(variable)}\\s*=\\s*([^;\\n]+)`, "gi");
    for (const match of source.matchAll(declaration)) {
      const branches = match[1].match(/\?\s*(["'`])([^"'`]+)\1\s*:\s*(["'`])([^"'`]+)\3/);
      if (!branches) continue;
      values.add(branches[2]);
      values.add(branches[4]);
    }
  }
  return values;
}

function escapeRegExp(value: string) { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

export function sanitizePrototypeRouteToPath(route: string): string {
  const trimmed = (route || "").trim().split(/[?#]/, 1)[0];
  if (!trimmed || trimmed === "/") return "index.html";
  const clean = trimmed.replace(/^\/+/, "").replace(/[:/]+/g, "-");
  return /\.html$/i.test(clean) ? clean : `${clean}.html`;
}

/** Navigation retains the view/query; the disk path above never includes it. */
export function prototypeRouteToHref(route: string): string {
  const suffix = (route || "").trim().match(/[?#][\s\S]*$/)?.[0] || "";
  return `${sanitizePrototypeRouteToPath(route)}${suffix}`;
}
