import { describe, expect, it } from "vitest";
import type { PrototypeBrief } from "../domain/project/types";
import { PROTOTYPE_QUALITY_GUIDE, comparePrototypeWiring, navigationTargetForInteraction, prototypeQualityIssues, prototypeQualityReport, prototypeRouteToHref, prototypeWiringSnapshot, sanitizePrototypeRouteToPath, selectorExistsInSource, selectorSourceStatus, prototypeSelectorChecks } from "./prototypeQuality";

function brief(productType: string): PrototypeBrief {
  return { version: 1, productType, audience: ["用户"], goal: "完成核心任务", pageMap: [{ id: "main", title: "主页面", purpose: "完成任务", route: "index.html" }], states: [{ id: "initial", label: "初始", description: "等待操作", required: true }], visualDirection: { principles: ["清晰"], palette: ["中性"], typography: ["易读"], layout: ["主流程优先"], components: ["按钮"] }, acceptanceCriteria: ["核心流程可用"] };
}

describe("prototype quality gate", () => {
  it.each([
    ["index.html#inventory", "index.html", "index.html#inventory"],
    ["#login", "index.html", "index.html#login"],
    ["/?mode=compact#overview", "index.html", "index.html?mode=compact#overview"],
    ["/orders?status=open#results", "orders.html", "orders.html?status=open#results"],
    ["/versions/new", "versions-new.html", "versions-new.html"],
    ["archive.html#history", "archive.html", "archive.html#history"]
  ])("separates the document path and navigation URL for %s", (route, path, href) => {
    expect(sanitizePrototypeRouteToPath(route)).toBe(path);
    expect(prototypeRouteToHref(route)).toBe(href);
  });
  it("recognizes finite numeric data attributes in generated rows without accepting unknown IDs", () => {
    const source = 'const customers = [{ id: 1, company: "甲" }, { id: 2, company: "乙" }]; rows.innerHTML = customers.map(customer => `<tr data-customer="${customer.id}"><td>${customer.company}</td></tr>`).join(""); <tbody id="customerRows"></tbody>';
    expect(selectorExistsInSource('#customerRows tr[data-customer="1"]', source)).toBe(true);
    expect(selectorExistsInSource('#customerRows tr[data-customer="99"]', source)).toBe(false);
  });

  it("defers input-generated attributes without claiming their values exist in the source", () => {
    const source = '<tbody id="rows"></tbody>; rows.innerHTML = records.map(record => `<tr class="record" data-key="item-${record.key}-result"><td>${record.name}</td></tr>`).join("");';
    const selector = '#rows tr.record[data-key="item-NEW-42-result"]';
    expect(selectorExistsInSource(selector, source)).toBe(false);
    expect(selectorSourceStatus(selector, source)).toBe("runtime-required");
    for (const missing of [
      '#unknown tr[data-key="item-NEW-42-result"]', '#rows tr.unknown[data-key="item-NEW-42-result"]',
      '#rows imaginary[data-key="item-NEW-42-result"]', '#rows tr[data-unknown="item-NEW-42-result"]',
      '#rows tr[data-key="wrong-NEW-42-result"]', '#rows tr[data-key="item-NEW-42-wrong"]',
      '#rows tr[data-key="item--result"]', '#rows tr[data-key="item-NEW-42-result"][data-mode="unknown"]',
      '#rows tr[data-key="item-NEW-42-result"', '#rows tr:unknown[data-key="item-NEW-42-result"]'
    ]) expect(selectorSourceStatus(missing, source), missing).toBe("missing");
    expect(selectorSourceStatus('#rows', source)).toBe("source-supported");
    expect(selectorSourceStatus('[data-key="NEW-42"]', '<tr data-key="OLD-42">')).toBe("missing");
  });

  it("keeps dynamic bindings in a destination HTML page scoped after its navigation step", () => {
    const interaction = { id: "records", label: "记录", description: "访问记录", steps: [{ action: "click" as const, selector: 'a[href="records.html"]' }], expected: { selector: '[data-key="NEW-42"]', text: "新增记录" } };
    const files = [{ path: "index.html", mimeType: "text/html", content: '<a href="records.html">记录</a>' }, { path: "records.html", mimeType: "text/html", content: '<script>root.innerHTML = records.map(record => `<p data-key="${record.key}">${record.name}</p>`).join("")</script>' }];
    expect(prototypeSelectorChecks({ entryPath: "index.html", files, interactions: [interaction] }).at(-1)?.status).toBe("runtime-required");
    const noNavigation = { ...interaction, steps: [{ action: "click" as const, selector: '[data-key="NEW-42"]' }] };
    expect(prototypeSelectorChecks({ entryPath: "index.html", files, interactions: [noNavigation] }).map(check => check.status)).toEqual(["missing", "missing"]);
    const premature = { ...interaction, steps: [noNavigation.steps[0], interaction.steps[0]] };
    expect(prototypeSelectorChecks({ entryPath: "index.html", files, interactions: [premature] }).map(check => check.status)).toEqual(["missing", "source-supported", "runtime-required"]);
  });

  it("rejects copied navigation with dead hash targets but accepts real sections and hash routers", () => {
    const html = (nav: string) => `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:720px){main{padding:16px}}</style></head><body><nav>${nav}</nav><main id="customers"><button id="start">开始</button><p id="status">等待</p>${"<section>真实项目内容</section>".repeat(100)}</main></body></html>`;
    const check = (page: string, script = "") => prototypeQualityIssues({ entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: page }, ...(script ? [{ path: "app.js", mimeType: "application/javascript", content: script }] : [])], interactions: [{ id: "start", label: "开始", description: "开始操作", steps: [{ action: "click", selector: "#start" }], expected: { selector: "#status", text: "等待" } }] });
    expect(check(html('<a href="#mesh">旧导航</a>'))).toContain("导航链接缺少页面目标：#mesh");
    expect(check(html('<a href="#customers">客户</a>'))).not.toEqual(expect.arrayContaining([expect.stringContaining("导航链接缺少页面目标") ]));
    expect(check(html('<a href="#route">路由</a>'), 'window.addEventListener("hashchange", () => {});')).not.toEqual(expect.arrayContaining([expect.stringContaining("导航链接缺少页面目标") ]));
  });

  it("requires production-shaped success and naturally reachable empty states", () => {
    expect(PROTOTYPE_QUALITY_GUIDE).toContain("judge it against the product goal instead of rejecting words globally");
    expect(PROTOTYPE_QUALITY_GUIDE).toContain("Do not add a permanently empty navigation category solely to expose an empty state");
    expect(PROTOTYPE_QUALITY_GUIDE).toContain("leaving a visible hint of the next content section");
    expect(PROTOTYPE_QUALITY_GUIDE).toContain("Never put viewports on an individual step");
    expect(PROTOTYPE_QUALITY_GUIDE).toContain("-desktop and -mobile");
    expect(PROTOTYPE_QUALITY_GUIDE).toContain("physically hittable after its preceding steps");
    expect(PROTOTYPE_QUALITY_GUIDE).toContain("fixed header, drawer, modal");
  });

  it("checks implementation copy by product type without assuming static filter markup", () => {
    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:720px){main{padding:16px}}</style></head><body><main><button data-filter="all">全部</button><button data-filter="archive">其他</button><article data-category="portrait">作品</article><div id="success">本地预览，邮箱待补充</div>${"<section>真实页面内容</section>".repeat(100)}</main></body></html>`;
    const interaction = { id: "filter", label: "筛选", description: "筛选其他内容", steps: [{ action: "click" as const, selector: "[data-filter='archive']" }], expected: { selector: "main", text: "真实页面内容" } };
    const websiteIssues = prototypeQualityIssues({ entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: html }], interactions: [interaction], brief: brief("品牌官网") });
    expect(websiteIssues).toContain("面向访客的网站暴露了内部实现状态，请改为符合 Prototype Brief 的真实用户结果");
    expect(websiteIssues).not.toEqual(expect.arrayContaining([expect.stringContaining("分类控件没有对应内容")]));

    const toolIssues = prototypeQualityIssues({ entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: html.replace("邮箱待补充", "素材已加载") }], interactions: [interaction], brief: brief("本地素材管理工具") });
    expect(toolIssues).not.toContain("面向访客的网站暴露了内部实现状态，请改为符合 Prototype Brief 的真实用户结果");
  });

  it("rejects inaccessible controls and duplicate interaction scenarios", () => {
    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:720px){main{padding:16px}}</style></head><body><main><button id="hidden-control" tabindex="-1">测试</button>${"<section>真实页面内容</section>".repeat(100)}</main></body></html>`;
    const interaction = { id: "a", label: "测试", description: "测试", steps: [{ action: "click" as const, selector: "#hidden-control" }], expected: { selector: "main", text: "真实页面内容" } };
    const issues = prototypeQualityIssues({ entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: html }], interactions: [interaction, { ...interaction, id: "b" }] });
    expect(issues).toContain("交互“测试”的目标控件不可由真实用户操作（hidden 或 tabindex=-1）");
    expect(issues).toContain("交互契约存在重复场景：a、b；保留各场景 ID、需求和状态映射，修正为各自真实操作与结果，禁止删除场景或只改标签消除重复");
  });
  it("checks every action and result selector against the entry runtime", () => {
    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:720px){main{padding:16px}}</style></head><body><main><button id="start">开始</button><p id="status">等待</p>${"<section>真实项目内容</section>".repeat(100)}</main></body></html>`;
    const issues = prototypeQualityIssues({ entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: html }], interactions: [{ id: "start", label: "开始", description: "开始", steps: [{ action: "click", selector: "#start" }, { action: "click", selector: "#missing-step" }], expected: { selector: "#missing-result", text: "完成" } }] });
    expect(issues).toContain("交互“开始”第 2 步的选择器未出现在入口页面运行上下文中");
    expect(issues).toContain("交互“开始”的结果选择器未出现在入口页面运行上下文中");
  });
  it.each(["history.html", "history.html?mode=compact#records"])("accepts a destination selector only when a declared local link reaches %s", (href) => {
    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:720px){main{padding:16px}}</style></head><body><main><a href="${href}">查看历史</a>${"<section>真实项目内容</section>".repeat(100)}</main></body></html>`;
    const files = [{ path: "index.html", mimeType: "text/html", content: html }, { path: "history.html", mimeType: "text/html", content: '<html><main id="historyPage">历史记录</main></html>' }];
    const interaction = { id: "history", label: "查看历史", description: "进入历史页", steps: [{ action: "click" as const, selector: `a[href="${href}"]` }], expected: { selector: "#historyPage", text: "历史记录" } };
    expect(navigationTargetForInteraction(interaction, files)).toEqual({ stepIndex: 0, path: "history.html", href });
    expect(prototypeQualityIssues({ entryPath: "index.html", files, interactions: [interaction] })).not.toEqual(expect.arrayContaining([expect.stringContaining("结果选择器未出现在入口页面运行上下文中")]));
    expect(prototypeQualityIssues({ entryPath: "index.html", files: [files[0]], interactions: [interaction] })).toEqual(expect.arrayContaining([expect.stringContaining("结果选择器未出现在入口页面运行上下文中")]));
  });

  it("accepts exact selectors for controls rendered from a stable dynamic id prefix", () => {
    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:720px){main{padding:16px}}</style></head><body><main><div id="board"></div><p id="status">等待</p>${"<section>真实项目内容</section>".repeat(100)}</main></body></html>`;
    const app = "board.innerHTML = `<button id='tile-${value}' class='tile'>${value}</button>`;";
    const issues = prototypeQualityIssues({ entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: html }, { path: "app.js", mimeType: "application/javascript", content: app }], interactions: [{ id: "tile", label: "移动数字", description: "移动数字", steps: [{ action: "click", selector: "#tile-7" }], expected: { selector: "#status", text: "完成" } }] });
    expect(issues).not.toContain("交互“移动数字”的首个选择器未出现在入口页面运行上下文中");
  });
  it("accepts only finite selector alternatives interpolated into an id attribute", () => {
    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:720px){main{padding:16px}}</style></head><body><main><div id="root"></div>${"<section>真实项目内容</section>".repeat(100)}</main></body></html>`;
    const app = [
      "const purchase = true;",
      "const action = purchase ? 'confirmInbound' : 'confirmOutbound';",
      "document.querySelector('#root').innerHTML = `<button id=\"${action}\">确认</button><p id=\"orderFeedback\">等待</p>`;"
    ].join("\n");
    const interactionFor = (id: string, selector: string) => ({ id, label: id, description: id, steps: [{ action: "click" as const, selector }], expected: { selector: "#orderFeedback", text: "完成" } });
    const issues = prototypeQualityIssues({
      entryPath: "index.html",
      files: [{ path: "index.html", mimeType: "text/html", content: html }, { path: "app.js", mimeType: "application/javascript", content: app }],
      interactions: [interactionFor("inbound", "#confirmInbound"), interactionFor("outbound", "#confirmOutbound"), interactionFor("missing", "#confirmMissing")]
    });
    expect(issues).not.toContain("交互“inbound”的首个选择器未出现在入口页面运行上下文中");
    expect(issues).not.toContain("交互“outbound”的首个选择器未出现在入口页面运行上下文中");
    expect(issues).toContain("交互“missing”的首个选择器未出现在入口页面运行上下文中");
  });
  it("accepts stable selectors generated from finite data IDs and rejects unknown values", () => {
    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:720px){main{padding:16px}}</style></head><body><main><div id="root"></div>${"<section>真实项目内容</section>".repeat(100)}</main></body></html>`;
    const app = [
      "const inventory = [{id:'SKU-001',stock:24},{id:'SKU-002',stock:32}];",
      "root.innerHTML = inventory.map(x => `<span id=\"stock-${x.id}\">${x.stock}</span>`).join('');"
    ].join("\n");
    const issues = prototypeQualityIssues({
      entryPath: "index.html",
      files: [{ path: "index.html", mimeType: "text/html", content: html }, { path: "app.js", mimeType: "application/javascript", content: app }],
      interactions: [
        { id: "known", label: "已知库存", description: "查看已知库存", steps: [{ action: "click" as const, selector: "#root" }], expected: { selector: "#stock-SKU-001", text: "24" } },
        { id: "unknown", label: "未知库存", description: "查看未知库存", steps: [{ action: "click" as const, selector: "#root" }], expected: { selector: "#stock-SKU-999", text: "0" } }
      ]
    });
    expect(issues).not.toContain("交互“已知库存”的结果选择器未出现在入口页面运行上下文中");
    expect(issues).toContain("交互“未知库存”的结果选择器未出现在入口页面运行上下文中");
  });
  it("requires viewport applicability for controls hidden by responsive CSS", () => {
    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:600px){.menu-toggle{display:block}}@media(min-width:601px){.menu-toggle{display:none}}@media(max-width:720px){main{padding:16px}}</style></head><body><main><button class="menu-toggle">菜单</button><p id="status">等待</p>${"<section>真实项目内容</section>".repeat(100)}</main></body></html>`;
    const issues = prototypeQualityIssues({ entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: html }], interactions: [{ id: "menu", label: "菜单", description: "打开菜单", steps: [{ action: "click", selector: ".menu-toggle" }], expected: { selector: "#status", text: "已打开" } }] });
    expect(issues).toContain("交互“菜单”的入口在部分视口隐藏，请声明适用的 viewports");
  });
  it("does not infer a menu prerequisite for visible data-page navigation", () => {
    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:720px){main{padding:16px}}</style></head><body><main><a data-page="overview">经营概览</a><p id="status">等待</p>${"<section>真实项目内容</section>".repeat(100)}</main></body></html>`;
    const issues = prototypeQualityIssues({ entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: html }], interactions: [{ id: "overview", label: "经营概览", description: "进入可见的经营概览入口", viewports: ["desktop", "mobile"], steps: [{ action: "click", selector: 'a[data-page="overview"]' }], expected: { selector: "#status", text: "已打开" } }] });
    expect(issues).toEqual([]);
  });
  it("flags fixed widths declared inside narrow-screen media rules", () => {
    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:600px){.workspace{width:620px}}@media(max-width:720px){main{padding:16px}}</style></head><body><main><div class="workspace">工作台</div>${"<section>真实项目内容</section>".repeat(100)}</main></body></html>`;
    const issues = prototypeQualityIssues({ entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: html }], interactions: [] });
    expect(issues).toContain("窄屏 600px 响应式规则包含 620px 固定宽度，可能造成横向溢出");
  });
  it("accepts a responsive token-based interactive artifact", () => {
    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="styles.css"></head><body><main><button id="start">开始</button><p id="status">等待</p>${"<section>真实项目内容</section>".repeat(100)}</main><script src="app.js"></script></body></html>`;
    const issues = prototypeQualityIssues({
      entryPath: "index.html",
      files: [
        { path: "index.html", mimeType: "text/html", content: html },
        { path: "styles.css", mimeType: "text/css", content: ":root{--bg:#fff;--fg:#111;--accent:#2463eb}body{background:var(--bg);color:var(--fg)}@media(max-width:720px){main{padding:16px}}" },
        { path: "app.js", mimeType: "application/javascript", content: "document.querySelector('#start').addEventListener('click',()=>document.querySelector('#status').textContent='已开始')" }
      ],
      interactions: [{ id: "start", label: "开始", description: "开始核心流程", steps: [{ action: "click", selector: "#start" }], expected: { selector: "#status", text: "已开始" } }],
      brief: {
        version: 1,
        productType: "game",
        audience: ["玩家"],
        goal: "完成核心挑战",
        pageMap: [{ id: "main", title: "主流程", purpose: "开始挑战", route: "index.html" }],
        states: [{ id: "initial", label: "初始", description: "等待开始", required: true }],
        visualDirection: { principles: ["清晰"], palette: ["明亮"], typography: ["易读"], layout: ["主流程优先"], components: ["按钮"] },
        acceptanceCriteria: ["核心按钮可用"]
      }
    });
    expect(issues).toEqual([]);
  });

  it("reports an external JavaScript syntax error with its exact file, line, column and snippet", () => {
    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:720px){main{padding:16px}}</style></head><body><main><button id="start">开始</button><p id="status">等待</p>${"<section>真实项目内容</section>".repeat(100)}</main><script src="scripts/vendor.js"></script><script src="scripts/app.js"></script></body></html>`;
    const issues = prototypeQualityIssues({
      entryPath: "index.html",
      files: [
        { path: "index.html", mimeType: "text/html", content: html },
        { path: "scripts/vendor.js", mimeType: "application/javascript", content: "window.prototypeVendor = { ready: true };" },
        { path: "scripts/app.js", mimeType: "application/javascript", content: "const ready = true;\nfunction render() {\n  const result = ;\n}" }
      ],
      interactions: [{ id: "start", label: "开始", description: "开始核心流程", steps: [{ action: "click", selector: "#start" }], expected: { selector: "#status", text: "等待" } }]
    });
    expect(issues).toContain("scripts/app.js:3:18 JavaScript 语法错误：Unexpected token ';'；代码片段：const result = ;");
    expect(issues.some((issue) => issue.includes("scripts/vendor.js") && issue.includes("语法错误"))).toBe(false);
  });

  it("syntax-checks multiple classic and module script dependencies without treating valid modules as classic scripts", () => {
    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:720px){main{padding:16px}}</style></head><body><main><button id="start">开始</button><p id="status">等待</p>${"<section>真实项目内容</section>".repeat(100)}</main><script src="scripts/vendor.js"></script><script type="module" src="scripts/app.js"></script></body></html>`;
    const issues = prototypeQualityIssues({
      entryPath: "index.html",
      files: [
        { path: "index.html", mimeType: "text/html", content: html },
        { path: "scripts/vendor.js", mimeType: "application/javascript", content: "window.prototypeVendor = { ready: true };" },
        { path: "scripts/app.js", mimeType: "application/javascript", content: "import { label } from './copy.mjs';\ndocument.querySelector('#status').textContent = label;" },
        { path: "scripts/copy.mjs", mimeType: "application/javascript", content: "export const label = '已开始';" }
      ],
      interactions: [{ id: "start", label: "开始", description: "开始核心流程", steps: [{ action: "click", selector: "#start" }], expected: { selector: "#status", text: "已开始" } }]
    });
    expect(issues.filter((issue) => issue.includes("JavaScript 语法错误"))).toEqual([]);
  });

  it("reports low-fidelity and external-resource problems", () => {
    const issues = prototypeQualityIssues({
      entryPath: "index.html",
      files: [{ path: "index.html", mimeType: "text/html", content: "<html><body><h1>Feature One</h1><img src=\"https://example.com/a.png\"></body></html>" }],
      interactions: []
    });
    expect(issues).toEqual(expect.arrayContaining([
      "入口页面缺少响应式 viewport",
      "入口页面缺少明确的主任务区域",
      "原型内容过少，尚未达到可评审的高保真完成度",
      "没有集中定义可复用的视觉设计变量",
      "没有提供窄屏响应式布局规则",
      "原型引用了制品包之外的网络资源",
      "原型仍包含通用占位文案",
      "缺少可执行的核心交互契约"
    ]));
  });

  it("checks that a multi-page brief has matching HTML files", () => {
    const issues = prototypeQualityIssues({
      entryPath: "index.html",
      files: [{ path: "index.html", mimeType: "text/html", content: `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:720px){main{padding:16px}}</style></head><body><main>${"<section>真实页面内容</section>".repeat(100)}</main></body></html>` }],
      interactions: [{ id: "open", label: "打开", description: "打开详情", steps: [{ action: "click", selector: "#open" }], expected: { selector: "#result", text: "已打开" } }],
      brief: {
        version: 1,
        productType: "web-app",
        audience: ["用户"],
        goal: "完成工作流",
        pageMap: [{ id: "main", title: "主页面", purpose: "开始", route: "index.html" }, { id: "detail", title: "详情页", purpose: "查看详情", route: "detail.html" }],
        states: [{ id: "initial", label: "初始", description: "等待操作", required: true }],
        visualDirection: { principles: ["清晰"], palette: ["中性"], typography: ["易读"], layout: ["主流程优先"], components: ["按钮"] },
        acceptanceCriteria: ["页面可运行"]
      }
    });
    expect(issues).toEqual(expect.arrayContaining(["Prototype Brief 中的页面尚未生成：detail.html", "Prototype Brief 声明了独立 HTML 页面，但对应页面文件未生成"]));
  });

  it("allows multiple SPA views backed by one entry document", () => {
    const issues = prototypeQualityIssues({
      entryPath: "index.html",
      files: [{ path: "index.html", mimeType: "text/html", content: `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:720px){main{padding:16px}}</style></head><body><main><button data-view="list">客户列表</button><section id="detail" hidden>客户详情</section>${"<section>真实页面内容</section>".repeat(100)}</main><script>history.pushState({},'', '/customers/'+id); window.addEventListener('popstate',()=>location.pathname)</script></body></html>` }],
      interactions: [{ id: "open", label: "打开详情", description: "从入口进入详情", steps: [{ action: "click", selector: "[data-view=\"list\"]" }], expected: { selector: "#detail", text: "客户详情" } }],
      brief: {
        version: 1,
        productType: "saas",
        audience: ["销售"],
        goal: "管理客户",
        pageMap: [{ id: "list", title: "客户列表", purpose: "浏览客户", route: "/" }, { id: "detail", title: "客户详情", purpose: "维护客户", route: "/customers/:id" }],
        states: [{ id: "initial", label: "初始", description: "显示客户", required: true }],
        visualDirection: { principles: ["清晰"], palette: ["中性"], typography: ["易读"], layout: ["主流程优先"], components: ["按钮"] },
        acceptanceCriteria: ["详情可见"]
      }
    });
    expect(issues).not.toContain("Prototype Brief 声明了独立 HTML 页面，但对应页面文件未生成");
    expect(issues).not.toContain("页面地图包含多个界面，但 HTML 页面文件数量不足");
    expect(issues).not.toContain("Prototype Brief 中的页面尚未生成：customers/:id");
  });

  it("treats hash routes on the entry page as single-page sections", () => {
    const issues = prototypeQualityIssues({
      entryPath: "index.html",
      files: [{ path: "index.html", mimeType: "text/html", content: `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:720px){main{padding:16px}}</style></head><body><main><a href="#booking">预约</a><section id="booking">预约表单</section>${"<section>真实页面内容</section>".repeat(100)}</main></body></html>` }],
      interactions: [{ id: "booking", label: "预约", description: "进入预约区", steps: [{ action: "click", selector: "a[href=\"#booking\"]" }], expected: { selector: "#booking", text: "预约表单" } }],
      brief: {
        version: 1,
        productType: "website",
        audience: ["访客"],
        goal: "完成预约",
        pageMap: [{ id: "home", title: "首页", purpose: "浏览作品", route: "index.html" }, { id: "booking", title: "预约", purpose: "提交预约", route: "index.html#booking" }],
        states: [{ id: "initial", label: "初始", description: "等待操作", required: true }],
        visualDirection: { principles: ["清晰"], palette: ["中性"], typography: ["易读"], layout: ["主流程优先"], components: ["按钮"] },
        acceptanceCriteria: ["预约区可见"]
      }
    });
    expect(issues).not.toContain("Prototype Brief 中的页面尚未生成：index.html#booking");
    expect(issues).not.toContain("Prototype Brief 声明了独立 HTML 页面，但对应页面文件未生成");
  });

  it("still requires an implementation signal for a parameterized SPA route", () => {
    const issues = prototypeQualityIssues({
      entryPath: "index.html",
      files: [{ path: "index.html", mimeType: "text/html", content: `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:720px){main{padding:16px}}</style></head><body><main><section>客户详情</section>${"<section>真实页面内容</section>".repeat(100)}</main></body></html>` }],
      interactions: [{ id: "open", label: "打开详情", description: "打开", steps: [{ action: "click", selector: "main" }], expected: { selector: "main", text: "客户详情" } }],
      brief: {
        version: 1,
        productType: "saas",
        audience: ["销售"],
        goal: "管理客户",
        pageMap: [{ id: "list", title: "客户列表", purpose: "浏览", route: "index.html" }, { id: "detail", title: "客户详情", purpose: "维护", route: "/customers/:id" }],
        states: [{ id: "initial", label: "初始", description: "显示客户", required: true }],
        visualDirection: { principles: ["清晰"], palette: ["中性"], typography: ["易读"], layout: ["主流程优先"], components: ["按钮"] },
        acceptanceCriteria: ["详情可见"]
      }
    });
    expect(issues).toContain("Prototype Brief 中的页面尚未生成：customers/:id");
  });

  it("accepts sanitized multi-page route filenames (e.g. versions-new.html, admin-users.html)", () => {
    const issues = prototypeQualityIssues({
      entryPath: "index.html",
      files: [
        { path: "index.html", mimeType: "text/html", content: `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:720px){main{padding:16px}}</style></head><body><main><nav><a href="versions-new.html">新建</a><a href="admin-users.html">用户</a></nav>${"<section>真实页面内容</section>".repeat(100)}</main></body></html>` },
        { path: "versions-new.html", mimeType: "text/html", content: `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:720px){main{padding:16px}}</style></head><body><main>${"<section>新建版本</section>".repeat(100)}</main></body></html>` },
        { path: "admin-users.html", mimeType: "text/html", content: `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:720px){main{padding:16px}}</style></head><body><main>${"<section>用户管理</section>".repeat(100)}</main></body></html>` }
      ],
      interactions: [{ id: "nav", label: "导航", description: "打开导航", steps: [{ action: "click", selector: "a[href=\"versions-new.html\"]" }], expected: { selector: "nav", text: "新建" } }],
      brief: {
        version: 1,
        productType: "saas",
        audience: ["管理员"],
        goal: "系统管理",
        pageMap: [
          { id: "index", title: "主页", purpose: "总览", route: "/" },
          { id: "publish", title: "发布", purpose: "新建版本", route: "/versions/new" },
          { id: "users", title: "用户", purpose: "用户管理", route: "/admin/users" }
        ],
        states: [{ id: "initial", label: "初始", description: "就绪", required: true }],
        visualDirection: { principles: ["清晰"], palette: ["中性"], typography: ["易读"], layout: ["主流程优先"], components: ["按钮"] },
        acceptanceCriteria: ["页面可访问"]
      }
    });
    expect(issues).not.toContain("Prototype Brief 中的页面尚未生成：versions/new");
    expect(issues).not.toContain("Prototype Brief 中的页面尚未生成：admin/users");
    expect(issues).not.toContain("Prototype Brief 声明了独立 HTML 页面，但对应页面文件未生成");
  });

  it("rejects click steps that carry input values", () => {
    const issues = prototypeQualityIssues({
      entryPath: "index.html",
      files: [{ path: "index.html", mimeType: "text/html", content: `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:720px){main{padding:16px}}</style></head><body><main><button id="open">打开</button><input id="name"><p id="status">等待</p>${"<section>真实页面内容</section>".repeat(100)}</main></body></html>` }],
      interactions: [{ id: "save", label: "保存", description: "填写并保存", steps: [{ action: "click", selector: "#name", value: "记录" }], expected: { selector: "#status", text: "已保存" } }],
      brief: undefined
    });
    expect(issues).toContain("交互“保存”的填写步骤必须使用 input 动作");
  });

  it("catches hidden state rules overridden by display styles", () => {
    const issues = prototypeQualityIssues({
      entryPath: "index.html",
      files: [{ path: "index.html", mimeType: "text/html", content: `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:720px){main{padding:16px}}.empty{display:grid}</style></head><body><main><div class="empty" hidden>暂无数据</div>${"<section>真实页面内容</section>".repeat(100)}</main></body></html>` }],
      interactions: [{ id: "open", label: "打开", description: "打开", steps: [{ action: "click", selector: "main" }], expected: { selector: "main", text: "真实页面内容" } }],
      brief: undefined
    });
    expect(issues).toContain("hidden 状态缺少强制隐藏规则，加载、空状态或错误状态可能同时显示");
  });

  it("keeps unsupported claims and icon guidance separate from brand color choices", () => {
    const issues = prototypeQualityIssues({
      entryPath: "index.html",
      files: [{ path: "index.html", mimeType: "text/html", content: `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff;--accent:#6366f1}@media(max-width:720px){main{padding:16px}}.hero{background:linear-gradient(135deg,#6366f1,#4f46e5)}</style></head><body><main><h1>效率提升 10× 🚀</h1>${"<section>真实页面内容</section>".repeat(100)}</main></body></html>` }],
      interactions: [{ id: "open", label: "打开", description: "打开", steps: [{ action: "click", selector: "main" }], expected: { selector: "main", text: "真实页面内容" } }]
    });
    expect(issues).toEqual(expect.arrayContaining([
      "原型使用 emoji 作为界面图标，请改用项目资源或单线 SVG 图标",
      "原型包含未经来源证明的性能或收益指标"
    ]));
    expect(issues.some(issue => /靛紫|紫色渐变/.test(issue))).toBe(false);
  });

  it.each(["#6366f1", "#7c3aed", "rgb(99, 102, 241)"])("does not reject a palette merely for using %s, but still rejects missing controls", (color) => {
    const artifact = {
      entryPath: "index.html",
      files: [{ path: "index.html", mimeType: "text/html", content: `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--accent:${color}}main{background:linear-gradient(135deg,var(--accent),#fff)}@media(max-width:720px){main{padding:16px}}</style></head><body><main><button id="run">执行</button><p id="result">就绪</p>${"<section>品牌内容与业务介绍</section>".repeat(100)}</main></body></html>` }],
      interactions: [{ id: "run", label: "执行", description: "执行任务", steps: [{ action: "click" as const, selector: "#run" }], expected: { selector: "#result", text: "就绪" } }]
    };
    expect(prototypeQualityIssues(artifact)).toEqual([]);
    expect(prototypeQualityReport(artifact).passed).toBe(true);
    artifact.interactions[0].steps[0].selector = "#missing";
    expect(prototypeQualityReport(artifact).passed).toBe(false);
  });

  it("treats grid dimensions as dimensions rather than unsupported multiplier claims", () => {
    const check = (title: string) => prototypeQualityIssues({
      entryPath: "index.html",
      files: [{ path: "index.html", mimeType: "text/html", content: `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:720px){main{padding:16px}}</style></head><body><main><h1>${title}</h1><button id="start">开始</button>${"<section>数字滑块挑战</section>".repeat(100)}</main></body></html>` }],
      interactions: [{ id: "start", label: "开始", description: "开始", steps: [{ action: "click", selector: "#start" }], expected: { selector: "main", text: title } }]
    });
    expect(check("3×3 棋盘与 10×10 网格")).not.toContain("原型包含未经来源证明的性能或收益指标");
    expect(check("效率提升 3×")).toContain("原型包含未经来源证明的性能或收益指标");
    expect(check("效率提升 10×")).toContain("原型包含未经来源证明的性能或收益指标");
  });

  it("requires declared state coverage for data surfaces", () => {
    const base = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:720px){main{padding:16px}}</style></head><body><main data-prototype-surface="collection"><form><input></form><div data-prototype-state="loading">加载中</div><div data-prototype-state="error">出错，请重试</div><div data-prototype-state="empty">暂无任务</div><div data-prototype-state="populated">任务列表</div>${"<section>真实页面内容</section>".repeat(100)}</main></body></html>`;
    const complete = prototypeQualityIssues({ entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: base }], interactions: [{ id: "save", label: "保存", description: "保存", steps: [{ action: "click", selector: "main" }], expected: { selector: "main", text: "任务列表" } }] });
    expect(complete).not.toEqual(expect.arrayContaining([expect.stringContaining("缺少加载状态节点声明")]));

    const incomplete = prototypeQualityIssues({ entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: base.replace('data-prototype-state="empty"', "") }], interactions: [{ id: "save", label: "保存", description: "保存", steps: [{ action: "click", selector: "main" }], expected: { selector: "main", text: "任务列表" } }] });
    expect(incomplete).toContain('index.html：缺少空状态节点声明 data-prototype-state="empty"');
  });

  it("returns tiered visual findings without changing legacy issue strings", () => {
    const artifact = {
      entryPath: "index.html",
      files: [{ path: "index.html", mimeType: "text/html", content: `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--bg:#fff}@media(max-width:720px){main{padding:16px}}.hero{transition:all .2s;width:100vw}</style></head><body><main><button id="run">运行</button>${"<section>真实页面内容</section>".repeat(100)}</main></body></html>` }],
      interactions: [{ id: "run", label: "运行", description: "运行", steps: [{ action: "click" as const, selector: "#run" }], expected: { selector: "main", text: "真实页面内容" } }]
    };
    const report = prototypeQualityReport(artifact);
    expect(report.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "motion-transition-all", gate: "10a", tier: "floor", blocking: true }),
      expect.objectContaining({ id: "layout-100vw", gate: "34", tier: "floor", blocking: true }),
      expect.objectContaining({ id: "accessibility-focus-visible", gate: "26a", tier: "reflex", blocking: false })
    ]));
    expect(report.summary.floorFails).toBeGreaterThanOrEqual(2);
    expect(report.passed).toBe(false);
  });

  it("preserves wiring inventory and reports dropped page connections", () => {
    const before = prototypeWiringSnapshot({
      files: [{ path: "index.html", mimeType: "text/html", content: '<main><h1>工作台</h1><a href="/history">历史</a><form><input id="query" name="query" data-testid="search-field"></form><button id="save" onclick="save()">保存</button><script>document.querySelector("#query"); document.getElementById("save"); document.querySelectorAll(".row");</script></main>' }],
      interactions: [{ id: "save", label: "保存", description: "保存", steps: [{ action: "click", selector: "button" }], expected: { selector: "main" } }]
    });
    const after = prototypeWiringSnapshot({
      files: [{ path: "index.html", mimeType: "text/html", content: '<main><h1>工作台</h1><form><input id="query" name="query" data-testid="search-field"></form><button>保存</button></main>' }],
      interactions: [{ id: "save", label: "保存", description: "保存", steps: [{ action: "click", selector: "button" }], expected: { selector: "main" } }]
    });
    const comparison = comparePrototypeWiring(before, after);
    expect(comparison.dropped).toEqual(expect.arrayContaining(["links:/history", "handlers:inline:click", "selectors:#query", "selectors:#save", "selectors:.row"]));
    expect(comparison.missing.fields || []).toEqual([]);
  });
});
