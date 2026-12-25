import { changeControl, controlValue } from "../test/controls";
import { act, cleanup, configure, getConfig, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { SettingsPageV2 } from "./SettingsAndProjectsPages";
import type { StartupCheck } from "./api";
import type { PlanningRun } from "../../../src/domain/project/planning-progress";
import type { AgentProfile, AgentState, Deliverable, Material, ProjectAcceptanceAudit, ProjectReleaseReadiness, ProjectRuntimeConfig, ProjectRuntimeProcess, PrototypeVisualReview, RuntimeReadiness } from "../../../src/domain/project/types";

const project = {
  id: "project_test",
  name: "医疗器械公司官网",
  type: "官网 / 品牌展示",
  summary: "帮助访客快速理解品牌、产品或服务，并通过清晰的内容和入口完成转化。",
  scope: ["首页与核心价值", "产品 / 服务展示", "详情与信任证明", "关于或资质信息", "联系与转化入口"],
  missing: ["目标客户", "核心内容素材", "主要转化动作"],
  analysis: { projectKind: "website", projectType: "官网 / 品牌展示", summary: "帮助访客快速理解品牌、产品或服务，并通过清晰的内容和入口完成转化。", coreLoop: ["进入首页", "了解产品", "提交咨询"], users: ["潜在客户"], scope: ["首页与核心价值", "产品 / 服务展示"], missing: ["目标客户"], questions: ["主要转化动作是什么？"], confidence: 0.9, source: { providerId: "test", providerName: "测试 Agent", model: "test-model", createdAt: "2026-08-20T00:00:00.000Z" } },
  materials: [{ type: "idea", label: "一句话想法" }] as Material[],
  createdAt: "2026-08-20T00:00:00.000Z",
  truth: { version: 1, goal: "帮助访客快速理解品牌、产品或服务，并通过清晰的内容和入口完成转化。", nonGoals: [], confirmedRequirements: ["首页与核心价值", "产品 / 服务展示"], constraints: ["约束资料：一句话想法"], assumptions: [], openQuestions: ["目标客户", "核心内容素材", "主要转化动作"], acceptanceCriteria: [], currentState: { phase: "context-ready", label: "实施上下文已准备", detail: "5 项真实实施上下文已生成，可以启动 Agent 实现项目。", updatedAt: "2026-08-21T00:00:00.000Z" }, sources: [{ id: "analysis", kind: "analysis", label: "Agent 项目分析", detail: "测试 Agent · test-model", updatedAt: "2026-08-20T00:00:00.000Z" }], updatedAt: "2026-08-21T00:00:00.000Z" }
};

const prototypeHtml = "<!doctype html><html lang='zh-CN'><head><meta charset='utf-8'><style>body{font-family:system-ui;background:#fff8f3;color:#3f3029;padding:32px}button{padding:10px 16px}</style></head><body><main><h1>可运行项目原型</h1><p id='status'>等待进入</p><button id='start' onclick=\"document.querySelector('#status').textContent='核心流程已进入'\">进入核心流程</button></main></body></html>";
const prototypePassedVisualReview: PrototypeVisualReview = { overall: "passed", checks: { hierarchy: { status: "passed", evidence: ["层级清晰"], issues: [] }, productFit: { status: "passed", evidence: ["符合官网目标"], issues: [] }, completeness: { status: "passed", evidence: ["流程完整"], issues: [] }, responsive: { status: "passed", evidence: ["移动端可用"], issues: [] } }, evidence: ["桌面和手机截图已检查"], issues: [], recommendations: [], findings: [], screenshots: [], checkedAt: "2026-08-21T00:00:00.000Z", providerId: "embedded", providerName: "内置 Agent" };
const deliverableSet = [
  { id: "prd", title: "产品需求文档", lines: ["定义目标用户", "定义核心流程"], version: 2, status: "review", updatedAt: "2026-08-21T00:00:00.000Z" },
  { id: "prototype", title: "原型", lines: ["首页流程"], artifact: { kind: "html", contractVersion: 1, entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: prototypeHtml }], interactions: [{ id: "enter-flow", label: "进入核心流程", description: "点击主按钮后进入核心流程状态。", steps: [{ action: "click", selector: "#start" }], expected: { selector: "#status", text: "核心流程已进入" } }], visualReview: prototypePassedVisualReview, generatedAt: "2026-08-21T00:00:00.000Z" }, version: 1, status: "draft" },
  { id: "technical", title: "技术实现方案", lines: ["定义接口与实现边界"], version: 1, status: "draft" },
  { id: "plan", title: "开发计划", lines: ["完成核心功能"], version: 1, status: "draft" },
  { id: "task", title: "Agent 任务包", lines: ["实现核心功能"], version: 1, status: "draft" }
];
const prototypeFixture = deliverableSet.find((item) => item.id === "prototype") as unknown as Deliverable;
const taskPackageFixture = deliverableSet.find((item) => item.id === "task") as unknown as Deliverable;
let acceptanceAuditFixture: ProjectAcceptanceAudit = { version: 1, status: "passed", prototypeVersion: 1, prototypeInteractionCount: 1, summary: { currentTaskCount: 0, contractTaskCount: 0, matrixTaskCount: 0, browserCriterionCount: 0, mappedCriterionCount: 0, evidencedCriterionCount: 0 }, tasks: [], gaps: [], checkedAt: "2026-09-01T00:00:00.000Z" };

const workspaceMaterial = { id: "workspace_note", type: "idea", purpose: "reference", sourceKind: "note", label: "益智游戏视觉方向", name: "益智游戏视觉方向.md", content: "明快、轻量、适合短局游戏", version: 1, createdAt: "2026-08-21T00:00:00.000Z", updatedAt: "2026-08-21T00:00:00.000Z" };
const revisionFixture = { id: "revision_saved", projectId: "project_test", request: "保留已保存的项目变更。", affectedDeliverables: ["prd", "prototype", "technical", "plan", "task"], createdAt: "2026-08-31T10:00:00.000Z" };
const officialMaterial = { id: "official_design_clear_dashboard", category: "theme-kit", release: "2026.08", type: "prototype", purpose: "reference", sourceKind: "prototype", label: "清晰后台主题", name: "components.html", content: "<!doctype html><h1>Dashboard</h1>", description: "暗色数据界面、模块化指标和强数据层级。", tags: ["后台", "SaaS", "数据"], itemCount: 3, itemLabel: "项规范", mimeType: "text/html", previewPath: "components.html", files: [{ path: "components.html", label: "界面预览", mimeType: "text/html", role: "preview", size: 34, content: "<!doctype html><h1>Dashboard</h1>" }, { path: "tokens.css", label: "设计变量", mimeType: "text/css", role: "tokens", size: 12, content: ":root{}" }, { path: "DESIGN.md", label: "使用规范", mimeType: "text/markdown", role: "spec", size: 8, content: "# Design" }], version: 1, createdAt: "2026-08-31T00:00:00.000Z", updatedAt: "2026-08-31T00:00:00.000Z" };
const officialIcon = { id: "official_icon_home", category: "icon", release: "2026.08", type: "asset", purpose: "asset", sourceKind: "asset", label: "首页", name: "icon.svg", content: "<svg></svg>", description: "用于主页、工作台和返回起点的线性图标。", tags: ["图标", "导航", "线性"], itemCount: 1, itemLabel: "个文件", dimensions: "24 × 24", mimeType: "image/svg+xml", previewPath: "icon.svg", files: [{ path: "icon.svg", label: "首页图标", mimeType: "image/svg+xml", role: "asset", size: 9, content: "<svg></svg>" }], size: 9, version: 1, createdAt: "2026-08-31T00:00:00.000Z", updatedAt: "2026-08-31T00:00:00.000Z" };
const officialBackground = { id: "official_asset_night_orbit", category: "image", release: "2026.08", type: "asset", purpose: "asset", sourceKind: "asset", label: "夜幕轨道背景", name: "background.svg", content: "<svg></svg>", description: "带轨道线和光点的深色背景。", tags: ["背景", "深色", "科技"], itemCount: 1, itemLabel: "个文件", dimensions: "1200 × 720", mimeType: "image/svg+xml", previewPath: "background.svg", files: [{ path: "background.svg", label: "夜幕轨道背景", mimeType: "image/svg+xml", role: "asset", size: 18, content: "<svg></svg>" }], size: 18, version: 1, createdAt: "2026-08-31T00:00:00.000Z", updatedAt: "2026-08-31T00:00:00.000Z" };
const officialPuzzleIllustration = { id: "official_asset_level_map", category: "illustration", release: "2026.09", type: "asset", purpose: "asset", sourceKind: "asset", label: "关卡地图插画", name: "illustration.svg", content: "<svg></svg>", description: "关卡路径、节点和解锁状态的视觉资源。", tags: ["插画", "益智", "关卡"], itemCount: 1, itemLabel: "个文件", dimensions: "800 × 600", mimeType: "image/svg+xml", previewPath: "illustration.svg", files: [{ path: "illustration.svg", label: "关卡地图插画", mimeType: "image/svg+xml", role: "asset", size: 18, content: "<svg></svg>" }], size: 18, version: 1, createdAt: "2026-09-01T00:00:00.000Z", updatedAt: "2026-09-01T00:00:00.000Z" };
const officialComponent = { id: "official_component_primary_button", category: "ui-kit", release: "2026.08", type: "asset", purpose: "asset", sourceKind: "asset", label: "主操作按钮", name: "component.html", content: "<!doctype html><button>确认操作</button>", description: "可由项目设计变量覆盖的基础按钮组件。", tags: ["按钮", "操作", "可换肤"], itemCount: 1, itemLabel: "个组件", mimeType: "text/html", previewPath: "component.html", files: [{ path: "component.html", label: "主操作按钮", mimeType: "text/html", role: "component", size: 46, content: "<!doctype html><button>确认操作</button>" }], size: 46, version: 1, createdAt: "2026-08-31T00:00:00.000Z", updatedAt: "2026-08-31T00:00:00.000Z" };
const officialTemplate = { id: "official_template_interactive", category: "page-kit", release: "2026.08", type: "asset", purpose: "asset", sourceKind: "asset", label: "益智答题界面", name: "template.html", content: "<!doctype html><main>Quiz</main>", description: "完整答题页面。", tags: ["益智", "答题"], itemCount: 1, itemLabel: "个页面", mimeType: "text/html", previewPath: "template.html", thumbnailPath: "templates/interactive-flow/thumbnail.png", templateProfile: { category: "mobile", useCase: "益智答题与互动流程", interactionFocus: ["答题", "结果反馈"], mobileSupport: true }, files: [{ path: "template.html", label: "益智答题界面", mimeType: "text/html", role: "template", size: 38, content: "<!doctype html><main>Quiz</main>" }], version: 1, createdAt: "2026-08-31T00:00:00.000Z", updatedAt: "2026-08-31T00:00:00.000Z" };
const prototypeAssetPack = { ...officialPuzzleIllustration, id: "official_asset_pack_puzzle", category: "asset-kit", label: "益智游戏资源包", description: "关卡背景、反馈插画和操作图标。", itemCount: 6, itemLabel: "项资源" };
const generatedDesignSystem = { id: "design_system_test", name: "Puzzle Focus", description: "从益智项目提取的清晰反馈体系。", tags: ["益智", "反馈"], status: "draft", sourceProjectId: "project_test", sourceProjectName: "医疗器械公司官网", files: [{ path: "preview.html", label: "界面预览", mimeType: "text/html", role: "preview", size: 120, content: "<!doctype html><html><body><main><h1>Puzzle Focus</h1><button>开始挑战</button></main></body></html>" }, { path: "tokens.css", label: "设计变量", mimeType: "text/css", role: "tokens", size: 80, content: ":root{--color-primary:#ff6b35;--surface:#fffaf5;--radius:12px}" }, { path: "DESIGN.md", label: "使用规范", mimeType: "text/markdown", role: "spec", size: 120, content: "# Puzzle Focus\n\n## 视觉方向\n清晰反馈。\n\n## 组件\n按钮与关卡卡片。" }], createdAt: "2026-09-01T00:00:00.000Z", updatedAt: "2026-09-01T00:00:00.000Z", source: { providerId: "embedded", providerName: "SpecPilot 内置 Agent", model: "test-model" } } as const;
const templateDeliverables = (["prd", "prototype", "technical", "plan", "task"] as const).map((id) => ({ id, title: `${id} 模板`, lines: [`${id} 通用结构`, `${id} 验收步骤`] }));
const generatedProjectTemplate = { id: "project_template_test", name: "益智游戏通用模板", description: "保留关卡、反馈和重玩结构。", tags: ["益智", "游戏"], status: "draft", sourceProjectId: "project_test", sourceProjectName: "医疗器械公司官网", projectType: "game", starterPrompt: "请填写具体玩法、关卡数量、目标平台、视觉方向、用户群体和验收标准。", scope: ["开始页", "关卡流程", "通关反馈"], deliverables: templateDeliverables, createdAt: "2026-09-01T00:00:00.000Z", updatedAt: "2026-09-01T00:00:00.000Z", source: { providerId: "embedded", providerName: "SpecPilot 内置 Agent", model: "test-model" } } as const;
const generatedPrototypeStarter = { id: "prototype_starter_test", name: "数字益智原型样板", description: "保留开始、答题反馈与结算重玩流程。", tags: ["益智", "答题"], status: "draft", sourceProjectId: "project_test", sourceProjectName: "医疗器械公司官网", artifact: { kind: "html", entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: "<!doctype html><main><h1>数字益智</h1></main>" }, { path: "game.html", mimeType: "text/html", content: "<!doctype html><button>答题</button>" }], generatedAt: "2026-09-02T00:00:00.000Z" }, createdAt: "2026-09-02T00:00:00.000Z", updatedAt: "2026-09-02T00:00:00.000Z", source: { providerId: "embedded", providerName: "SpecPilot 内置 Agent", model: "test-model" } } as const;
const agentStateFixture: AgentState = { projectId: "project_test", tasks: [{ id: "task_running", title: "执行中的任务", agent: "Codex", status: "running", progress: 45, detail: "正在修改文件" }, { id: "task_review", title: "等待审阅任务", agent: "Codex", status: "awaiting-review", progress: 100, detail: "等待逐文件审阅" }, { id: "task_failed", title: "测试失败任务", agent: "Codex", status: "failed", progress: 75, detail: "测试验证失败", resumeFrom: "test" }, { id: "task_queued", title: "排队任务", agent: "Codex", status: "queued", progress: 0, detail: "等待执行" }, { id: "task_done", title: "完成任务", agent: "OpenCode", providerId: "opencode", providerName: "OpenCode", status: "done", progress: 100, detail: "已完成", startedAt: "2026-09-01T00:00:00.000Z", finishedAt: "2026-09-01T00:00:01.500Z", durationMs: 1500 }], timeline: [], logs: [], tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: "", checkedAt: "", canRollback: false } };
const modelDiagnostics = [{ id: "configuration", label: "接口地址", status: "passed", detail: "http://test" }, { id: "configuration", label: "模型名称", status: "passed", detail: "test-model" }, { id: "request", label: "真实请求", status: "pending", detail: "尚未发送测试请求" }] as const;
const cliDiagnostics = [{ id: "command", label: "命令路径", status: "passed", detail: "/usr/local/bin/codex" }, { id: "version", label: "版本", status: "passed", detail: "codex-cli 1.0.0" }, { id: "authentication", label: "登录状态", status: "passed", detail: "Codex 登录状态可用" }] as const;
let readinessFixture: RuntimeReadiness = { status: "ready", activeProviderId: "codex", activeProviderName: "Codex", providers: [{ id: "embedded", name: "SpecPilot 内置 Agent", enabled: true, available: true, diagnostics: [...modelDiagnostics] }, { id: "codex", name: "Codex", enabled: true, available: true, diagnostics: [...cliDiagnostics] }] };
let startupCheckFixture: StartupCheck;
let releaseReadinessFixture: ProjectReleaseReadiness;
let workspacePreviewFixture = { available: false, reason: "工作区没有可直接运行的 index.html" } as { available: boolean; entryPath?: string; reason: string };
let workspaceFilesFixtureEnabled = false;
let workspaceFilesFixtureTruncated = false;
let projectReviewFixture = { projectId: "project_test", checks: {}, status: "pending", updatedAt: "2026-09-01T00:00:00.000Z" };
let designSystemFixtures: Array<Record<string, unknown>> = [];
let projectTemplateFixtures: Array<Record<string, unknown>> = [];
let prototypeStarterFixtures: Array<Record<string, unknown>> = [];
let companyTemplateFixtures: Array<Record<string, unknown>> = [];
let latestEventSource: { onmessage?: (event: MessageEvent) => void; onerror?: () => void } | undefined;
let runtimeProcessFixture: ProjectRuntimeProcess = { status: "idle", logs: [] };
let runtimeConfigFixture: ProjectRuntimeConfig = { providerId: "codex", workspacePath: "/tmp", startCommand: "pnpm dev", port: 5192, pageCheckPath: "/", apiHealthCheckPath: "", databaseCheckCommand: "", testCommand: "", lintCommand: "", typecheckCommand: "", buildCommand: "" };
let prototypeGenerationResult: Record<string, unknown> | undefined;

function taskMatchesTestFilter(task: AgentState["tasks"][number], filter: string) {
  return filter === "all" || filter === "running" && task.status === "running" || filter === "review" && task.status === "awaiting-review" || filter === "attention" && ["failed", "interrupted", "cancelled"].includes(task.status) || filter === "queued" && task.status === "queued" || filter === "done" && task.status === "done";
}

function agentWindowFixture(limit = 80) {
  const retainedFrom = agentStateFixture.logOffset || 0;
  const total = retainedFrom + agentStateFixture.logs.length;
  const start = Math.max(retainedFrom, total - limit);
  const allTasks = structuredClone(agentStateFixture.tasks);
  const tasks = allTasks.slice(0, 20).map((task) => ({
    ...task,
    changes: task.changes?.map((change) => ({ ...change, diff: "" })),
    validations: task.validations?.map((validation) => ({ ...validation, output: [] })),
    prototypeArtifact: task.prototypeArtifact ? { ...task.prototypeArtifact, files: task.prototypeArtifact.files.map((file) => ({ ...file, content: "" })) } : undefined
  }));
  const status = { running: 0, queued: 0, "awaiting-review": 0, done: 0, failed: 0, cancelled: 0, interrupted: 0 } as Record<AgentState["tasks"][number]["status"], number>;
  allTasks.forEach((task) => { status[task.status] += 1; });
  const validations = (["test", "lint", "typecheck", "build"] as const).flatMap((kind) => { const evidence = allTasks.flatMap((task) => (task.validations || []).filter((validation) => !validation.stale && validation.kind === kind).map((validation) => ({ task, validation }))); if (!evidence.length) return []; const preferred = evidence.find(({ validation }) => validation.status === "failed") || evidence.find(({ validation }) => validation.status === "skipped") || evidence[0]; return [{ kind, passed: evidence.filter(({ validation }) => validation.status === "passed").length, failed: evidence.filter(({ validation }) => validation.status === "failed").length, skipped: evidence.filter(({ validation }) => validation.status === "skipped").length, evidenceTaskId: preferred.task.id, evidence: { ...preferred.validation, output: [] } }]; });
  return { ...agentStateFixture, tasks, taskStats: { total: allTasks.length, progressTotal: allTasks.reduce((sum, task) => sum + task.progress, 0), changeTotal: allTasks.reduce((sum, task) => sum + (task.changes?.length || 0), 0), status, validations }, taskNextCursor: tasks.at(-1)?.id, hasMoreTasks: tasks.length < allTasks.length, logs: agentStateFixture.logs.slice(start - retainedFrom), logStart: start, logTotal: total, hasEarlierLogs: start > retainedFrom };
}

let previousAsyncTimeout: number;
beforeEach(() => {
  previousAsyncTimeout ??= getConfig().asyncUtilTimeout;
  // This full-App suite drives real polling and async Antd portals. A bounded
  // 4s assertion deadline avoids the default 1s race under full-suite load;
  // assertions and the existing 12s per-test ceiling remain unchanged.
  configure({ asyncUtilTimeout: 4000 });
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  Reflect.deleteProperty(project.analysis, "deliveryProfile");
  prototypeGenerationResult = undefined;
  prototypeFixture.status = "draft";
  prototypeFixture.prototypeValidation = undefined;
  prototypeFixture.artifact!.visualReview = structuredClone(prototypePassedVisualReview);
  taskPackageFixture.status = "draft";
  taskPackageFixture.version = 1;
  taskPackageFixture.title = "Agent 任务包";
  taskPackageFixture.executionStatus = undefined;
  taskPackageFixture.linkedTaskIds = undefined;
  taskPackageFixture.implementationTarget = undefined;
  acceptanceAuditFixture = { version: 1, status: "passed", prototypeVersion: 1, prototypeInteractionCount: 1, summary: { currentTaskCount: 0, contractTaskCount: 0, matrixTaskCount: 0, browserCriterionCount: 0, mappedCriterionCount: 0, evidencedCriterionCount: 0 }, tasks: [], gaps: [], checkedAt: "2026-09-01T00:00:00.000Z" };
  agentStateFixture.logs = [];
  agentStateFixture.timeline = [];
  agentStateFixture.rollback = { version: "", checkedAt: "", canRollback: false };
  agentStateFixture.tasks.forEach((task) => {
    task.prototypeReview = undefined; task.sourceDeliverableId = undefined; task.sourceDeliverableVersion = undefined; task.sourcePrototypeVersion = undefined; task.implementationTarget = undefined; task.changes = undefined; task.validations = undefined; task.executionStage = undefined; task.stageStartedAt = undefined; task.lastActivityAt = undefined; task.lastHeartbeatAt = undefined; task.deadlineAt = undefined; task.failure = undefined; task.process = undefined;
    if (task.id === "task_running") { task.status = "running"; task.progress = 45; }
    if (task.id === "task_review") { task.status = "awaiting-review"; task.progress = 100; }
    if (task.id === "task_failed") { task.status = "failed"; task.progress = 75; }
    if (task.id === "task_queued") { task.status = "queued"; task.progress = 0; }
    if (task.id === "task_done") { task.status = "done"; task.progress = 100; task.detail = "已完成"; }
  });
  designSystemFixtures = [];
  projectTemplateFixtures = [];
  prototypeStarterFixtures = [];
  companyTemplateFixtures = [];
  latestEventSource = undefined;
  runtimeProcessFixture = { status: "idle", logs: [] };
  runtimeConfigFixture = { providerId: "codex", workspacePath: "/tmp", startCommand: "pnpm dev", port: 5192, pageCheckPath: "/", apiHealthCheckPath: "", databaseCheckCommand: "", testCommand: "", lintCommand: "", typecheckCommand: "", buildCommand: "" };
  readinessFixture = { status: "ready", activeProviderId: "codex", activeProviderName: "Codex", providers: [{ id: "embedded", name: "SpecPilot 内置 Agent", enabled: true, available: true, diagnostics: [...modelDiagnostics] }, { id: "codex", name: "Codex", enabled: true, available: true, diagnostics: [...cliDiagnostics] }] };
  startupCheckFixture = { version: 1, status: "ready", checks: [{ id: "client-build", label: "客户端构建", status: "passed", detail: "已找到 dist/index.html。" }, { id: "state-directory", label: "状态目录", status: "passed", detail: "状态目录可用。" }, { id: "browser-runtime", label: "浏览器验收", status: "passed", detail: "Playwright 与 Chromium 浏览器运行时已就绪。" }] };
  releaseReadinessFixture = { version: 1, status: "blocked", summary: { passed: 1, total: 2 }, checkedAt: "2026-09-14T00:00:00.000Z", items: [{ id: "prototype-quality", label: "原型质量", status: "passed", detail: "静态质量与视觉评审均已通过。", action: "prototype" }, { id: "implementation-coverage", label: "原型到代码", status: "blocked", detail: "任务缺少浏览器证据。", action: "tasks", taskId: "task_failed" }] };
  workspacePreviewFixture = { available: false, reason: "工作区没有可直接运行的 index.html" };
  workspaceFilesFixtureEnabled = false;
  workspaceFilesFixtureTruncated = false;
  projectReviewFixture = { projectId: "project_test", checks: {}, status: "pending", updatedAt: "2026-09-01T00:00:00.000Z" };
  let directIntake: (typeof project & { sourceIdea: string }) | undefined;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/conversation/inbox') && init?.method !== 'POST') return { ok: true, json: async () => ({ items: [], paused: false }) };
    if (url.endsWith("/conversation/intent")) {
      const { message } = JSON.parse(String(init?.body));
      const target = ["根据新增规则更新原型。", "使用新增视觉方向调整原型。", "首页要更突出客户案例。", "把这个按钮移到底部", "把原型中的预约流程改为必须先付款"].includes(message) ? "prototype" : message.includes("更新需求说明") ? "prd" : undefined;
      return { ok: true, json: async () => target ? { action: "revision", deliverableId: target, instruction: message } : { action: "discussion" } };
    }
    if (url.endsWith("/prototype/generate/active") && init?.method === "GET") return { ok: true, json: async () => ({ job: null }) };
    if (url === "/api/mcp/servers" && init?.method === "GET") return { ok: true, json: async () => ({ servers: [] }) };
    if (url.startsWith("/api/prototype-resources") && init?.method === "GET") return { ok: true, json: async () => ({ starters: [...(companyTemplateFixtures.length && url.includes("projectId=") ? companyTemplateFixtures.map((item) => ({ ...item, source: "company-template", kind: "starter", label: item.name, description: "公司源码基座", files: item.files })) : []), officialTemplate], designSystems: [{ source: "official", item: officialMaterial }], assetPacks: [prototypeAssetPack] }) };
    if (url === "/api/company-templates" && init?.method === "GET") return { ok: true, json: async () => ({ templates: companyTemplateFixtures }) };
    if (url === "/api/company-templates" && init?.method === "POST") { const input = JSON.parse(String(init.body)); const saved = { ...input, id: "company_template_test", version: 1, capability: "code", manifest: { framework: "React", preserve: input.preserve, replace: input.replace }, createdAt: "2026-10-21", updatedAt: "2026-10-21" }; companyTemplateFixtures = [saved]; return { ok: true, json: async () => saved }; }
    if (url === "/api/projects/project_test/truth" && init?.method === "GET") return { ok: true, json: async () => project.truth };
    if (url === "/api/projects/project_test/traceability" && init?.method === "GET") return { ok: true, json: async () => ({ version: 1, updatedAt: "2026-08-21T00:00:00.000Z", requirements: project.scope.map((label, index) => ({ id: `requirement_${index + 1}`, label, source: "project-scope", tasks: [] })), unlinkedTasks: [], summary: { requirementCount: project.scope.length, linkedRequirementCount: 0, taskCount: 0, fileCount: 0, validationCount: 0 } }) };
    if (url === "/api/projects/project_test/evaluation" && init?.method === "GET") return { ok: true, json: async () => ({ version: 1, status: "gap", items: [{ id: "requirement-coverage", label: "需求覆盖", status: "gap", detail: "还没有当前任务", evidence: [] }], gaps: ["需求覆盖：还没有当前任务"], updatedAt: "2026-08-21T00:00:00.000Z" }) };
    if (url === "/api/projects/project_test/acceptance-audit" && init?.method === "GET") return { ok: true, json: async () => acceptanceAuditFixture };
    if (url === "/api/projects/project_test/deliverables/task/rebuild" && init?.method === "POST") { const updated = { ...taskPackageFixture, version: (taskPackageFixture.version || 1) + 1, title: "基于当前原型的新任务包", status: "review", linkedTaskIds: [], executionStatus: "idle" }; Object.assign(taskPackageFixture, updated); acceptanceAuditFixture = { ...acceptanceAuditFixture, status: "passed", versionDrift: undefined }; return { ok: true, status: 201, json: async () => ({ deliverable: updated, previousVersion: (taskPackageFixture.version || 2) - 1, prototypeVersion: prototypeFixture.version || 1, revisionId: "revision_rebuild" }) }; }
    if (url === "/api/projects/project_test/deliverables/task" && init?.method === "PUT") { const input = JSON.parse(String(init.body)); const updated = { ...taskPackageFixture, ...input, version: (taskPackageFixture.version || 1) + 1, status: "review", linkedTaskIds: [], executionStatus: "idle" }; Object.assign(taskPackageFixture, updated); return { ok: true, json: async () => updated }; }
    if (url === "/api/projects/project_test/prototype/generate/async" && init?.method === "POST") { const input = JSON.parse(String(init.body)); const generationContext = { selectedAt: "2026-09-02T00:00:00.000Z", ...(input.visualMode ? { visualMode: input.visualMode } : {}), ...(input.variantCount ? { variantCount: input.variantCount } : {}), ...(input.request ? { request: input.request } : {}), ...(input.starterId ? { starter: { id: input.starterId, source: "official", kind: "starter", label: officialTemplate.label, description: officialTemplate.description, version: officialTemplate.release, files: officialTemplate.files } } : {}), ...(input.designSystem ? { designSystem: { id: input.designSystem.id, source: input.designSystem.source, kind: "design-system", label: officialMaterial.label, description: officialMaterial.description, version: officialMaterial.release, files: officialMaterial.files } } : {}), assetPacks: input.assetPackIds?.map((id: string) => ({ id, source: "official", kind: "asset-pack", label: prototypeAssetPack.label, description: prototypeAssetPack.description, version: prototypeAssetPack.release, files: prototypeAssetPack.files })) || [] }; const variants = input.variantCount === 2 ? [{ ...deliverableSet[1].artifact, id: "variant-editorial", label: "编辑式方案", visualMode: "editorial", kind: "html", generatedAt: "2026-09-02T00:00:00.000Z" }] : undefined; prototypeGenerationResult = { project, deliverables: deliverableSet.map((item) => item.id === "prototype" ? { ...item, artifact: { ...item.artifact, generationContext, ...(variants ? { variants } : {}) } } : item), generationContext }; return { ok: true, json: async () => ({ job: { id: "job_test", projectId: "project_test", status: "queued", phase: "queued", startedAt: "2026-09-02T00:00:00.000Z", updatedAt: "2026-09-02T00:00:00.000Z" } }) }; }
    if (url === "/api/projects/project_test/prototype/generate/jobs/job_test" && init?.method === "GET") return { ok: true, json: async () => ({ job: { id: "job_test", projectId: "project_test", status: "completed", phase: "completed", startedAt: "2026-09-02T00:00:00.000Z", updatedAt: "2026-09-02T00:01:00.000Z", result: prototypeGenerationResult } }) };
    if (/\/deliverables\/[^/]+\/comments$/.test(url) && init?.method === "POST") { const input = JSON.parse(String(init.body)); return { ok: true, json: async () => ({ id: "comment_test", deliverableId: url.split("/").at(-2), version: 2, body: input.body, createdAt: "2026-09-02T00:00:00.000Z" }) }; }
    if (url.includes("/deliverables/prd/comments") && init?.method === "GET") return { ok: true, json: async () => ({ comments: [] }) };
    if (url.includes("/deliverables/prd/versions")) return { ok: true, json: async () => ({ versions: [deliverableSet[0], { ...deliverableSet[0], title: "第一版 PRD", lines: ["定义目标用户"], version: 1, status: "draft" }] }) };
    if (/\/deliverables\/[^/]+\/comments$/.test(url)) return { ok: true, json: async () => ({ comments: [] }) };
    if (/\/deliverables\/[^/]+\/versions$/.test(url)) { const deliverableId = url.split("/").at(-2); return { ok: true, json: async () => ({ versions: deliverableSet.filter((item) => item.id === deliverableId) }) }; }
    if (url === "/api/projects/project_test/deliverables/prototype/validate" && init?.method === "POST") { const input = JSON.parse(String(init.body)); return { ok: true, json: async () => ({ ...deliverableSet[1], prototypeValidation: { version: input.version, passed: input.results.every((result: { status: string }) => result.status === "passed"), checkedAt: "2026-09-01T02:00:00.000Z", results: input.results } }) }; }
    if (/\/api\/projects\/project_test\/deliverables\/[^/]+\/request-changes$/.test(url) && init?.method === "POST") { const input = JSON.parse(String(init.body)); const deliverableId = url.split("/").at(-2); const deliverable = deliverableSet.find((item) => item.id === deliverableId)!; return { ok: true, json: async () => ({ ...deliverable, status: "changes-requested", reviewReason: input.reason, updatedAt: "2026-09-02T00:00:00.000Z" }) }; }
    if (url === "/api/projects/project_test/deliverables/task/agent-tasks" && init?.method === "POST") { const input = JSON.parse(String(init.body)); const deliverable = { ...taskPackageFixture, linkedTaskIds: ["task_created"], executionStatus: "queued", implementationTarget: input.implementationTarget }; Object.assign(taskPackageFixture, deliverable); return { ok: true, json: async () => ({ state: agentWindowFixture(), deliverable, createdTaskIds: ["task_created"] }) }; }
    if (url === "/api/projects/project_test/implementation/start" && init?.method === "POST") { const input = JSON.parse(String(init.body)); const deliverable = { ...taskPackageFixture, linkedTaskIds: ["task_complete_implementation"], executionStatus: "queued", implementationTarget: input.implementationTarget }; Object.assign(taskPackageFixture, deliverable); return { ok: true, json: async () => ({ state: { ...agentWindowFixture(), tasks: [{ id: "task_complete_implementation", title: "实现完整项目", agent: "Codex", status: "queued", progress: 0, detail: "由完整项目实施计划创建", mode: "delivery", reviewMode: "automatic", verificationStatus: "pending", sourceDeliverableId: "task", sourceDeliverableVersion: 1, implementationTarget: input.implementationTarget }] }, deliverable, createdTaskIds: ["task_complete_implementation"] }) }; }
    if (url.endsWith("/deliverables/progress")) return { ok: true, json: async () => ({ run: null }) };
    if (url.endsWith("/deliverables/progress")) return { ok: true, json: async () => ({ run: null }) };
    if (directIntake && url.endsWith("/deliverables") && init?.method === "POST") return { ok: true, json: async () => ({ project: directIntake, deliverables: [{ ...deliverableSet[0], version: 1, title: "项目方案", lines: ["# 首版设计\n\n根据实际需求准备首个试跑版本。"] }] }) };
    if (url.includes("/deliverables")) return { ok: true, json: async () => ({ project, deliverables: deliverableSet }) };
    if (url.includes("/runtime/providers/codex/test")) return { ok: true, json: async () => ({ providerId: "codex", providerName: "Codex", ok: true, message: "Codex 已完成真实请求", latencyMs: 320, testedAt: "2026-08-21T00:00:00.000Z", diagnostics: [...cliDiagnostics, { id: "request", label: "真实请求", status: "passed", detail: "Agent 已返回内容" }] }) };
    if (url === "/api/startup-check") return { ok: true, json: async () => startupCheckFixture };
    if (url === "/api/skills") return { ok: true, json: async () => ({ skills: [] }) };
    if (url === "/api/projects/project_test/runtime/readiness") return { ok: true, json: async () => readinessFixture };
    if (url === "/api/projects/project_test/release-readiness") return { ok: true, json: async () => releaseReadinessFixture };
    if (url === "/api/projects/project_test/workspace-preview") return { ok: true, json: async () => workspacePreviewFixture };
    if (url === "/api/projects/project_test/workspace-files") { if (!workspaceFilesFixtureEnabled) return await new Promise<never>(() => undefined); return { ok: true, json: async () => ({ files: [{ path: "index.html", size: 2048, updatedAt: "2026-09-01T02:00:00.000Z" }, { path: "src/app.ts", size: 512, updatedAt: "2026-09-01T02:01:00.000Z" }], truncated: workspaceFilesFixtureTruncated, omittedSensitive: 1 }) }; }
    if (url.includes("/runtime/readiness")) return { ok: true, json: async () => readinessFixture };
    if (url === "/api/storage/health") return { ok: true, json: async () => ({ status: "ok", backupAvailable: true }) };
    if (url === "/api/workspace/import" && init?.method === "POST") return { ok: true, json: async () => ({ materials: 2, materialVersions: 1, designSystems: 1, projectTemplates: 1 }) };
    if (url.startsWith("/api/projects/project_test/agent/logs?") && init?.method === "GET") { const query = new URL(url, "http://localhost").searchParams; const retainedFrom = agentStateFixture.logOffset || 0; const total = retainedFrom + agentStateFixture.logs.length; const end = Math.min(Number(query.get("before") || total), total); const limit = Number(query.get("limit") || 80); const start = Math.max(retainedFrom, end - limit); return { ok: true, json: async () => ({ logs: agentStateFixture.logs.slice(start - retainedFrom, end - retainedFrom), start, end, total, retainedFrom, hasMore: start > retainedFrom }) }; }
    if (url.startsWith("/api/projects/project_test/agent/logs/search?") && init?.method === "GET") { const query = new URL(url, "http://localhost").searchParams.get("q")?.toLowerCase() || ""; const retainedFrom = agentStateFixture.logOffset || 0; const results = agentStateFixture.logs.flatMap((log, index) => log.toLowerCase().includes(query) ? [{ position: retainedFrom + index, log }] : []).slice(0, 50); return { ok: true, json: async () => ({ query, results, total: retainedFrom + agentStateFixture.logs.length, retainedFrom }) }; }
    if (url.startsWith("/api/projects/project_test/agent/tasks?") && init?.method === "GET") { const query = new URL(url, "http://localhost").searchParams; const after = query.get("after"); const filter = query.get("status") || "all"; const titleQuery = query.get("q")?.trim().toLowerCase() || ""; const matchingTasks = agentStateFixture.tasks.filter((task) => taskMatchesTestFilter(task, filter) && (!titleQuery || task.title.toLowerCase().includes(titleQuery))); const start = after ? Math.max(0, matchingTasks.findIndex((task) => task.id === after) + 1) : 0; const tasks = structuredClone(matchingTasks.slice(start, start + Number(query.get("limit") || 20))); return { ok: true, json: async () => ({ tasks, total: matchingTasks.length, nextCursor: tasks.at(-1)?.id, hasMore: start + tasks.length < matchingTasks.length }) }; }
    if (/\/api\/projects\/project_test\/agent\/tasks\/[^/]+$/.test(url) && init?.method === "GET") { const taskId = url.split("/").at(-1); return { ok: true, json: async () => ({ task: structuredClone(agentStateFixture.tasks.find((task) => task.id === taskId)) }) }; }
    if (/\/api\/projects\/project_test\/agent\/tasks\/[^/]+\/browser-mappings$/.test(url) && init?.method === "PUT") {
      const taskId = url.split("/")[6];
      const input = JSON.parse(String(init.body)) as { mappings: Array<{ interactionId: string; acceptanceCriterionIds: string[] }> };
      const task = agentStateFixture.tasks.find((item) => item.id === taskId)!;
      task.prototypeAcceptanceMappings = input.mappings;
      return { ok: true, json: async () => ({ state: agentWindowFixture() }) };
    }
    if (/\/api\/projects\/project_test\/agent\/tasks\/[^/]+\/changes\//.test(url) && init?.method === "GET") { const parts = url.split("/"); const taskId = parts[6]; const path = decodeURIComponent(parts.slice(8).join("/")); const change = agentStateFixture.tasks.find((task) => task.id === taskId)?.changes?.find((item) => item.path === path); return { ok: Boolean(change), status: change ? 200 : 404, json: async () => change ? { change: structuredClone(change) } : { code: "AGENT_TASK_CHANGE_NOT_FOUND", message: "任务文件变更不存在" } }; }
    if (url.startsWith("/api/projects/project_test/agent?") && init?.method === "GET" || url === "/api/projects/project_test/agent" && init?.method === "GET") return { ok: true, json: async () => agentWindowFixture() };
    if (url === "/api/projects/project_test/agent/rollback" && init?.method === "POST") {
      agentStateFixture.tasks = agentStateFixture.tasks.map(task => task.id === "task_running"
        ? { ...task, status: "cancelled", progress: 100, detail: "工作区已恢复到执行前状态，可重新执行任务", resumeFrom: "implementation" } : task);
      agentStateFixture.rollback = { ...agentStateFixture.rollback, canRollback: false };
      return { ok: true, json: async () => agentWindowFixture() };
    }
    if (url === "/api/projects/project_test/runtime" && init?.method === "GET") return { ok: true, json: async () => runtimeConfigFixture };
    if (url === "/api/projects/project_test/runtime/process" && init?.method === "GET") return { ok: true, json: async () => runtimeProcessFixture };
    if (url === "/api/projects/project_test/runtime/repair" && init?.method === "POST") { runtimeProcessFixture = { ...runtimeProcessFixture, repair: { status: "running", attempt: 0, maxAttempts: 3, message: "正在准备自动修复", startedAt: "2026-09-02T00:00:00.000Z" } }; return { ok: true, json: async () => runtimeProcessFixture }; }
    if (url === "/api/projects/project_test/materials/upload" && init?.method === "POST") {
      const body = init.body as FormData;
      const file = body.get("file") as File;
      return { ok: true, json: async () => ({ ...project, materials: [...project.materials, { id: "conversation_material", type: body.get("type"), purpose: body.get("purpose"), sourceKind: body.get("sourceKind"), label: file.name, name: file.name, size: file.size, mimeType: file.type, content: "# 新要求\n必须显示真实关卡进度。", version: 1, createdAt: "2026-09-01T04:00:00.000Z" }] }) };
    }
    if (url === "/api/projects/project_test/revisions" && init?.method === "GET") return { ok: true, json: async () => ({ revisions: [revisionFixture] }) };
    if (directIntake && url.endsWith("/revisions") && init?.method === "POST") {
      const input = JSON.parse(String(init.body));
      const advancing = directIntake;
      if (input.nextOutcome) return { ok: true, json: async () => ({
        project: { ...advancing, analysis: { ...advancing.analysis, deliveryProfile: { outcome: input.nextOutcome, planningDepth: "detailed", capabilities: input.capabilities, outOfScope: [] } } },
        revision: revisionFixture, deliverables: deliverableSet
      }) };
    }
    if (url === "/api/projects/project_test/revisions" && init?.method === "POST") { const input = JSON.parse(String(init.body)); return { ok: true, json: async () => ({ revision: { id: "revision_test", projectId: "project_test", request: input.request, affectedDeliverables: ["prd", "prototype", "technical", "plan", "task"], createdAt: "2026-09-01T00:00:00.000Z" }, deliverables: deliverableSet }) }; }
    if (url === "/api/projects/project_test/review" && init?.method === "GET") return { ok: true, json: async () => projectReviewFixture };
    if (url === "/api/projects/project_test/review" && init?.method === "PUT") { const input = JSON.parse(String(init.body)); const required = ["项目目标和用户范围", "页面范围与核心路径", "交付物之间的上下文一致", "Agent 任务边界与验收标准"]; projectReviewFixture = { projectId: "project_test", checks: input.checks, status: required.every((item) => input.checks[item]) ? "approved" : "pending", updatedAt: "2026-09-01T00:00:00.000Z" }; return { ok: true, json: async () => projectReviewFixture }; }
    if (url.includes("/settings")) { const saved = init?.method === "PUT" ? JSON.parse(String(init.body)) : {}; return { ok: true, json: async () => ({ modelEndpoint: "http://test", modelName: "test-model", modelApiKey: "", defaultProviderId: "embedded", agentProfiles: [{ id: "embedded", name: "SpecPilot 内置 Agent", kind: "model", enabled: true, capabilities: ["analysis", "planning", "implementation", "testing"] }, { id: "codex", name: "Codex", kind: "cli", enabled: true, command: "codex", capabilities: ["analysis", "planning", "implementation", "testing"] }], workspacePath: "/tmp", testCommand: "", lintCommand: "", typecheckCommand: "", buildCommand: "", ...saved }) }; }
    if (url === "/api/projects" && init?.method === "POST") {
      const input = JSON.parse(String(init.body));
      directIntake = { ...project, name: input.idea, sourceIdea: input.idea,
        analysis: { ...project.analysis, source: { ...project.analysis.source, providerId: "user-input" }, ...{ deliveryProfile: { outcome: "plan", planningDepth: "proposal", capabilities: [], outOfScope: [] } } },
        ...(input.companyTemplateId ? { companyTemplate: companyTemplateFixtures.find(item => item.id === input.companyTemplateId) } : {}),
        materials: input.materials.map((material: Record<string, unknown>, index: number) => ({ ...material, id: `input_${index}`, version: 1 })) };
      return { ok: true, json: async () => directIntake };
    }
    if (url === "/api/projects/project_test" && init?.method === "DELETE") return { ok: true, json: async () => ({ projectId: "project_test" }) };
    if (url === "/api/projects/project_test" && init?.method === "PATCH") { const input = JSON.parse(String(init.body)); return { ok: true, json: async () => ({ ...project, name: input.name, updatedAt: "2026-09-01T00:00:00.000Z" }) }; }
    if (url === "/api/official-materials" && init?.method === "GET") return { ok: true, json: async () => ({ materials: [officialMaterial, officialBackground, officialPuzzleIllustration, officialIcon, officialComponent, officialTemplate] }) };
    if (url === "/api/design-systems" && init?.method === "GET") return { ok: true, json: async () => ({ designSystems: designSystemFixtures }) };
    if (url === "/api/projects/project_test/design-systems/generate" && init?.method === "POST") { const designSystem = structuredClone(generatedDesignSystem) as unknown as Record<string, unknown>; designSystemFixtures = [designSystem]; return { ok: true, json: async () => designSystem }; }
    if (url === "/api/design-systems/design_system_test" && init?.method === "PUT") { const input = JSON.parse(String(init.body)); const current = designSystemFixtures[0] || structuredClone(generatedDesignSystem); const updated = { ...current, ...input, files: [{ path: "preview.html", label: "界面预览", mimeType: "text/html", role: "preview", size: input.previewHtml.length, content: input.previewHtml }, { path: "tokens.css", label: "设计变量", mimeType: "text/css", role: "tokens", size: input.tokensCss.length, content: input.tokensCss }, { path: "DESIGN.md", label: "使用规范", mimeType: "text/markdown", role: "spec", size: input.designMarkdown.length, content: input.designMarkdown }] }; designSystemFixtures = [updated]; return { ok: true, json: async () => updated }; }
    if (url === "/api/design-systems/design_system_test/publish" && init?.method === "POST") { const published = { ...(designSystemFixtures[0] || generatedDesignSystem), status: "published", publishedAt: "2026-09-01T01:00:00.000Z" }; designSystemFixtures = [published]; return { ok: true, json: async () => published }; }
    if (url === "/api/design-systems/design_system_test" && init?.method === "DELETE") { designSystemFixtures = []; return { ok: true, json: async () => ({ designSystemId: "design_system_test" }) }; }
    if (url === "/api/projects/project_test/design-systems/design_system_test/link" && init?.method === "POST") { const system = designSystemFixtures[0] || generatedDesignSystem; return { ok: true, json: async () => ({ ...project, materials: [...project.materials, { id: "design_system_material_test", designSystemId: "design_system_test", type: "prototype", purpose: "reference", sourceKind: "prototype", label: system.name, name: "preview.html", mimeType: "text/html", content: (system.files as Array<Record<string, unknown>>)[0].content, officialFiles: system.files }] }) }; }
    if (url === "/api/prototype-starters" && init?.method === "GET") return { ok: true, json: async () => ({ starters: prototypeStarterFixtures }) };
    if (url === "/api/prototype-starters/prototype_starter_test" && init?.method === "PUT") { const input = JSON.parse(String(init.body)); const updated = { ...(prototypeStarterFixtures[0] || generatedPrototypeStarter), ...input }; prototypeStarterFixtures = [updated]; return { ok: true, json: async () => updated }; }
    if (url === "/api/prototype-starters/prototype_starter_test/publish" && init?.method === "POST") { const published = { ...(prototypeStarterFixtures[0] || generatedPrototypeStarter), status: "published", publishedAt: "2026-09-02T01:00:00.000Z" }; prototypeStarterFixtures = [published]; return { ok: true, json: async () => published }; }
    if (url === "/api/prototype-starters/prototype_starter_test" && init?.method === "DELETE") { prototypeStarterFixtures = []; return { ok: true, json: async () => ({ starterId: "prototype_starter_test" }) }; }
    if (url === "/api/project-templates" && init?.method === "GET") return { ok: true, json: async () => ({ templates: projectTemplateFixtures }) };
    if (url === "/api/projects/project_test/project-template-readiness" && init?.method === "GET") return { ok: true, json: async () => ({ status: "ready" }) };
    if (url === "/api/projects/project_test/project-templates/generate" && init?.method === "POST") { const template = structuredClone(generatedProjectTemplate) as unknown as Record<string, unknown>; projectTemplateFixtures = [template]; return { ok: true, json: async () => template }; }
    if (url === "/api/project-templates/project_template_test" && init?.method === "PUT") { const input = JSON.parse(String(init.body)); const updated = { ...(projectTemplateFixtures[0] || generatedProjectTemplate), ...input }; projectTemplateFixtures = [updated]; return { ok: true, json: async () => updated }; }
    if (url === "/api/project-templates/project_template_test/publish" && init?.method === "POST") { const published = { ...(projectTemplateFixtures[0] || generatedProjectTemplate), status: "published", publishedAt: "2026-09-01T01:00:00.000Z" }; projectTemplateFixtures = [published]; return { ok: true, json: async () => published }; }
    if (url === "/api/project-templates/project_template_test" && init?.method === "DELETE") { projectTemplateFixtures = []; return { ok: true, json: async () => ({ templateId: "project_template_test" }) }; }
    if (url.includes("/projects/project_test/official-materials/official_design_clear_dashboard/link")) return { ok: true, json: async () => ({ ...project, materials: [...project.materials, { ...officialMaterial, officialMaterialId: officialMaterial.id }] }) };
    if (url.includes("/projects/project_test/official-materials/official_icon_home/link")) { const input = JSON.parse(String(init?.body)); return { ok: true, json: async () => ({ ...project, materials: [...project.materials, { ...officialIcon, officialMaterialId: officialIcon.id, officialFiles: officialIcon.files.filter((file) => input.filePaths.includes(file.path)) }] }) }; }
    if (url.includes("/projects/project_test/official-materials/official_component_primary_button/link")) { const input = JSON.parse(String(init?.body)); return { ok: true, json: async () => ({ ...project, materials: [...project.materials, { ...officialComponent, officialMaterialId: officialComponent.id, officialFiles: officialComponent.files.filter((file) => input.filePaths.includes(file.path)) }] }) }; }
    if (url.includes("/projects/project_test/official-materials/official_asset_night_orbit/link")) { const input = JSON.parse(String(init?.body)); return { ok: true, json: async () => ({ ...project, materials: [...project.materials, { ...officialBackground, officialMaterialId: officialBackground.id, officialFiles: officialBackground.files.filter((file) => input.filePaths.includes(file.path)) }] }) }; }
    if (url.includes("/materials/storage")) return { ok: true, json: async () => ({ materialCount: 1, currentVersions: 1, historyVersions: 0, taskSnapshots: 0, storedFiles: 0, totalBytes: 0 }) };
    if (url === "/api/materials" && init?.method === "GET") return { ok: true, json: async () => ({ materials: [workspaceMaterial] }) };
    if (url === "/api/materials" && init?.method === "POST") { const input = JSON.parse(String(init.body)); return { ok: true, json: async () => ({ ...input, id: "workspace_created", version: 1 }) }; }
    if (url.includes("/api/materials/workspace_note/references")) return { ok: true, json: async () => ({ references: [] }) };
    if (url.includes("/api/materials/workspace_note/versions")) return { ok: true, json: async () => ({ versions: [workspaceMaterial] }) };
    if (url.includes("/projects/project_test/materials/workspace_note/link")) return { ok: true, json: async () => ({ ...project, materials: [...project.materials, { ...workspaceMaterial, workspaceMaterialId: "workspace_note", purpose: "reference" }] }) };
    if (url.includes("/materials/material_note/versions")) return { ok: true, json: async () => ({ versions: [{ id: "material_note", type: "idea", purpose: "reference", sourceKind: "note", label: "视觉方向", name: "视觉方向.md", content: "参考暖白背景和低噪声布局", version: 1 }] }) };
    if (url.endsWith("/materials") && init?.method === "POST") { const input = JSON.parse(String(init.body)); return { ok: true, json: async () => ({ ...project, materials: [...project.materials, { ...input, id: "material_note", version: 1, createdAt: "2026-08-21T00:00:00.000Z" }] }) }; }
    if (url === "/api/projects/import" && init?.method === "POST") return { ok: true, json: async () => ({ ...project, id: "project_imported", name: "医疗器械公司官网（导入）", updatedAt: "2026-09-01T00:00:00.000Z" }) };
    if (url === "/api/projects" && init?.method === "GET") return { ok: true, json: async () => ({ projects: [project] }) };
    if (url.includes("/projects")) return { ok: true, json: async () => project };
    return { ok: true, json: async () => project };
  }));
});

async function renderApp() {
  await act(async () => { render(<App />); await Promise.resolve(); });
  if (readinessFixture.thinkingProvider?.available) await screen.findByText(new RegExp(`${readinessFixture.thinkingProvider.name}.*已就绪`));
  else if (!readinessFixture.thinkingProvider && readinessFixture.status === "ready") await screen.findByText("Codex 已就绪");
}

// Older projects may still be on their explicit understanding/confirmation screen.
async function openSavedUnderstanding() {
  const fallback = vi.mocked(fetch).getMockImplementation()!;
  let firstRead = true;
  vi.mocked(fetch).mockImplementation((url, init) => {
    if (firstRead && String(url).endsWith("/deliverables") && init?.method === "GET") {
      firstRead = false;
      return Promise.resolve(Response.json({ project, deliverables: [] }));
    }
    return fallback(url, init);
  });
  await act(async () => {
    window.history.pushState(null, "", "#/project?project=project_test&stage=understanding");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
}

async function flushAsyncUpdates() { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); }

function openMainNavigation() {
  const toggle = screen.queryByRole("button", { name: "展开主导航" });
  if (toggle) fireEvent.click(toggle);
  return screen.getByRole("complementary", { name: "主导航" });
}

function openSidebarResource(label: string) {
  const nav = within(openMainNavigation());
  if (!nav.queryByRole("menuitem", { name: label })) fireEvent.click(nav.getByText("资源与工具"));
  fireEvent.click(nav.getByRole("menuitem", { name: label }));
}

function openProjectOverview() {
  const navigation = screen.getByRole("navigation", { name: "项目工作区导航" });
  fireEvent.click(within(navigation).getByRole("button", { name: "项目概览" }));
}

async function openExecutionRecord(target: "overview" | "tasks") {
  await screen.findByRole("heading", { name: "项目执行" });
  if (document.querySelector(".agent-page")?.getAttribute("data-execution-tab") === target) return;
  const nav = await screen.findByRole("navigation", { name: "项目执行视图" });
  const label = { overview: /^总览$/, tasks: /^任务/, runtime: /^运行与验证$/, files: /^文件与变更$/, logs: /^日志$/ }[target];
  fireEvent.click(within(nav).getByRole("tab", {name:label}));
}

async function openProjectOverviewAction(target: "review" | "agent", view?: "overview" | "tasks") {
  openProjectOverview();
  const context = await screen.findByRole("region", { name: target === "review" ? "当前成果" : "实施与运行" });
  fireEvent.click(await within(context).findByRole("button", { name: target === "review"
    ? /^(去评审|查看评审记录|查看项目评审)$/ : /^(查看执行进度|确认本次修改|查看处理原因|查看待执行任务|查看执行结果|查看任务|打开任务台)$/ }));
  if (target === "agent" && view) await openExecutionRecord(view);
}

async function openSavedFixture() {
  fireEvent.click(within(openMainNavigation()).getByRole("menuitem", { name: "项目库" }));
  fireEvent.click(await screen.findByRole("button", { name: "继续开发 医疗器械公司官网" }));
}

async function openJourneyProject() {
  await renderApp();
  await openSavedFixture();
  // The product now opens the first actionable artifact by default. Journey
  // assertions intentionally switch back to the overview before inspecting
  // stage truth, keeping this helper independent from the entry preference.
  const overview = await screen.findByRole("button", { name: "项目概览" });
  fireEvent.click(overview);
  fireEvent.click(await screen.findByText("查看项目进度与检查记录", { selector: ".workbench-disclosure-title, .workbench-disclosure-title *" }));
  return screen.findByLabelText("项目黄金路径");
}

function passPrototypeValidation() {
  prototypeFixture.prototypeValidation = { version: prototypeFixture.version || 1, passed: true, checkedAt: "2026-09-10T00:00:00.000Z", results: [{ interactionId: "enter-flow", status: "passed", message: "通过" }] };
}

afterAll(() => configure({ asyncUtilTimeout: previousAsyncTimeout }));

describe("SpecPilot project delivery flow", () => {
  it("routes approval blockers to interaction evidence without approving or executing", async () => {
    const journey = await openJourneyProject();
    expect(within(journey).getByRole("button", { name: /原型/ })).toHaveTextContent("已生成 · 待验收");
    expect(within(journey).getByRole("button", { name: /原型/ })).toHaveClass("stage-pending");
    fireEvent.click(within(journey).getByRole("button", { name: /批准 \/ 冻结/ }));
    const handoff = await screen.findByRole("region", { name: "原型批准与实施基准" });
    expect(handoff).toHaveFocus();
    fireEvent.click(within(handoff).getByRole("button", { name: "查看交互验收" }));
    await waitFor(() => expect(document.activeElement).toHaveClass("prototype-interaction-panel"));
    expect(screen.getByRole("button", { name: "批准当前版本" })).toBeDisabled();
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => init?.method === "POST" && /approve|implementation\/start|agent-tasks/.test(String(url)))).toBe(false);
  });

  it("does not label an unapproved prototype as fully approved after interaction checks pass", async () => {
    passPrototypeValidation();
    const journey = await openJourneyProject();
    expect(within(journey).getByRole("button", { name: /原型/ })).toHaveTextContent("交互验收通过 · 待批准");
    expect(within(journey).getByRole("button", { name: /批准 \/ 冻结/ })).toHaveTextContent("待批准");
  });

  it("shows a dedicated rebuild action when the implementation context drifted", async () => {
    acceptanceAuditFixture = {
      ...acceptanceAuditFixture,
      status: "gap",
      prototypeVersion: 5,
      versionDrift: { currentPrototypeVersion: 5, currentTaskPackageVersion: 1, tasks: [{ id: "old-task", title: "旧实施任务", sourcePrototypeVersion: 1, sourceDeliverableVersion: 1, reason: "任务来源版本与当前原型不一致" }], rebuildHint: "检测到版本漂移" },
      gaps: ["检测到版本漂移"]
    };
    await openJourneyProject();
    const rebuild = await screen.findByRole("button", { name: /基于当前原型重建任务包/ });
    fireEvent.click(rebuild);
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/deliverables/task/rebuild", expect.objectContaining({ method: "POST" })));
    expect(await screen.findByText("基于当前原型的新任务包")).toBeInTheDocument();
  });

  it("routes a rebuilt review task package to review instead of rebuilding it again", async () => {
    taskPackageFixture.status = "review";
    taskPackageFixture.version = 4;
    acceptanceAuditFixture = {
      ...acceptanceAuditFixture,
      status: "gap",
      prototypeVersion: 13,
      versionDrift: {
        currentPrototypeVersion: 13,
        currentTaskPackageVersion: 4,
        currentTaskPackageStatus: "review",
        taskPackageAction: "review",
        tasks: [{ id: "old-task", title: "旧实施任务", sourcePrototypeVersion: 3, sourceDeliverableVersion: 3, reason: "任务来源版本与当前原型不一致" }],
        rebuildHint: "当前原型 v13 的任务包 v4 已生成（待审阅），待批准后创建实施任务。",
        nextActionHint: "审阅并批准任务包 v4 后，才会创建当前原型 v13 的实施任务。"
      },
      gaps: ["当前原型 v13 的任务包 v4 已生成"]
    };
    await openJourneyProject();
    expect(await screen.findByText("新任务包待批准")).toBeInTheDocument();
    expect(screen.getByText("审阅并批准任务包 v4 后，才会创建当前原型 v13 的实施任务。")).toBeInTheDocument();
    const conversation = screen.getByRole("region", { name: "项目对话时间线" });
    expect(within(conversation).getByRole("button", { name: "审阅 Agent 任务包" })).toBeInTheDocument();
    expect(within(conversation).queryByText("其他实施方式")).not.toBeInTheDocument();
    fireEvent.click(within(conversation).getByRole("button", { name: "审阅 Agent 任务包" }));
    expect(await screen.findByRole("heading", { name: "Agent 任务包" })).toBeInTheDocument();
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => init?.method === "POST" && /implementation\/start|agent-tasks/.test(String(url)))).toBe(false);
    expect(await screen.findByRole("heading", { name: "Agent 任务包" })).toBeInTheDocument();
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => init?.method === "POST" && String(url).includes("/deliverables/task/rebuild"))).toBe(false);
  });

  it("approves the inspected version and opens implementation without claiming it is frozen", async () => {
    passPrototypeValidation();
    const fetchDefault = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => String(url).endsWith("/prototype/approve") ? new Response(JSON.stringify({ ...prototypeFixture, status: "approved" }), { status: 200 }) : fetchDefault(url, init));
    const journey = await openJourneyProject();
    expect(within(journey).getByRole("button", { name: /批准 \/ 冻结/ })).toHaveTextContent("待批准");
    fireEvent.click(within(journey).getByRole("button", { name: /批准 \/ 冻结/ }));
    fireEvent.click(screen.getByRole("button", { name: "查看版本与批准" }));
    await waitFor(() => expect(document.activeElement).toHaveClass("deliverable-review-panel"));
    fireEvent.click(screen.getByRole("button", { name: "批准当前版本" }));
    const handoff = screen.getByRole("region", { name: "原型批准与实施基准" });
    expect(await within(handoff).findByText("已批准 v1")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/deliverables/prototype/approve", expect.objectContaining({ method: "POST", body: JSON.stringify({ version: 1 }) }));
    expect(within(handoff).getByText("当前批准版本尚未冻结到实施任务")).toBeInTheDocument();
    expect(within(handoff).queryByRole("button", { name: /查看冻结版本/ })).not.toBeInTheDocument();
    fireEvent.click(within(handoff).getByRole("button", { name: "查看实施任务" }));
    expect(await screen.findByRole("heading", { name: "Agent 任务包" })).toBeInTheDocument();
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => init?.method === "POST" && /implementation\/start|agent-tasks/.test(String(url)))).toBe(false);
  });

  it("offers task generation from an approved lightweight prototype and hides absent documents", async () => {
    const profile = { capabilities: ["ui"], outcome: "prototype", planningDepth: "detailed", handoffProposalVersion: 2, outOfScope: [] };
    Object.assign(project.analysis, { deliveryProfile: profile });
    prototypeFixture.status = "approved";
    passPrototypeValidation();
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith("/deliverables") && init?.method === "GET") return Response.json({ deliverables: deliverableSet.slice(0, 2) });
      if (String(url).endsWith("/revisions") && init?.method === "POST") {
        return Response.json({ project: { ...project, analysis: { ...project.analysis, deliveryProfile: { ...profile, outcome: "delivery" } } }, revision: { ...revisionFixture, id: "revision_tasks" }, deliverables: [...deliverableSet.slice(0, 2), taskPackageFixture] });
      }
      return fallback(url, init);
    });
    window.history.replaceState(null, "", "/#/project?project=project_test&stage=delivery&tab=prototype");
    await act(async () => { render(<App />); });
    const generate = await screen.findByRole("button", { name: "生成开发任务" });
    fireEvent.click(screen.getByRole("button", { name: "项目文档" }));
    expect(screen.queryByRole("menuitem", { name: /技术方案|开发计划/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "项目文档" }));
    fireEvent.click(generate);
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText("这次准备开发什么？")).toBeInTheDocument();
    expect(dialog.getByRole("checkbox", { name: "用户界面" })).toBeChecked();
    expect(dialog.getByRole("checkbox", { name: "用户界面" })).toBeDisabled();
    expect(dialog.getByRole("checkbox", { name: "HTTP 接口服务" })).not.toBeChecked();
    fireEvent.click(dialog.getByRole("checkbox", { name: "HTTP 接口服务" }));
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => String(url).endsWith("/revisions") && init?.method === "POST")).toBe(false);
    fireEvent.click(dialog.getByRole("button", { name: "生成开发任务包" }));
    await waitFor(() => expect(window.location.hash).toContain("tab=task"));
    const call = vi.mocked(fetch).mock.calls.find(([url, init]) => String(url).endsWith("/revisions") && init?.method === "POST");
    expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ proposalVersion: 2, prototypeVersion: 1, nextOutcome: "delivery", capabilities: ["ui", "http-api"] });
  });

  it("keeps approval failures visible and allows retry", async () => {
    passPrototypeValidation();
    const fetchDefault = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => String(url).endsWith("/prototype/approve") ? new Response(JSON.stringify({ message: "批准请求失败" }), { status: 409 }) : fetchDefault(url, init));
    const journey = await openJourneyProject();
    fireEvent.click(within(journey).getByRole("button", { name: /批准 \/ 冻结/ }));
    fireEvent.click(screen.getByRole("button", { name: "批准当前版本" }));
    expect(await screen.findByText("批准请求失败")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "批准当前版本" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "查看实施任务" })).not.toBeInTheDocument();
  });

  it.each([1, 2])("opens the actual frozen v%s snapshot instead of the current draft", async frozenVersion => {
    const previousVersion = prototypeFixture.version;
    prototypeFixture.version = 2;
    const task = agentStateFixture.tasks.find(item => item.id === "task_running")!;
    const previousArtifact = task.prototypeArtifact;
    task.prototypeArtifact = structuredClone(prototypeFixture.artifact!);
    task.sourcePrototypeVersion = frozenVersion;
    taskPackageFixture.linkedTaskIds = [task.id];
    try {
      const journey = await openJourneyProject();
      fireEvent.click(within(journey).getByRole("button", { name: /批准 \/ 冻结/ }));
      const frozen = await screen.findByRole("button", { name: `查看冻结版本 v${frozenVersion}` });
      if (frozenVersion !== (prototypeFixture.version || 1)) expect(screen.getByText(/关联任务仍保留旧版原型快照/)).toBeInTheDocument();
      fireEvent.click(frozen);
      expect(await screen.findByRole("heading", { name: "查看原型与当前成品" })).toBeVisible();
      expect(screen.getByRole("button", { name: "← 返回完整项目" })).toBeVisible();
      expect(await screen.findByTitle("实施原型")).toHaveAttribute("src", expect.stringContaining(`/agent/tasks/${task.id}/prototype/files/index.html`));
    } finally { task.prototypeArtifact = previousArtifact; prototypeFixture.version = previousVersion; }
  });

  it("does not treat requirement evidence as runtime success and opens runtime checks directly", async () => {
    const fetchDefault = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => String(url).endsWith("/evaluation") ? new Response(JSON.stringify({ version: 1, status: "gap", items: [{ id: "requirement-coverage", label: "需求覆盖", status: "passed", detail: "已覆盖", evidence: ["有任务"] }], gaps: [], updatedAt: "now" })) : fetchDefault(url, init));
    const journey = await openJourneyProject();
    const verification = within(journey).getByRole("button", { name: /运行验证/ });
    await flushAsyncUpdates();
    expect(verification).toHaveTextContent("待运行");
    expect(verification).toHaveClass("stage-pending");
    fireEvent.click(verification);
    await waitFor(() => expect(document.querySelector(".agent-page")).toHaveAttribute("data-execution-tab", "tasks"));
    expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/runtime/process", expect.objectContaining({ method: "GET" }));
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });

  it.each([
    {
      name: "runtime checks pass but test and build evidence are missing",
      statuses: ["passed", "passed", "passed", "gap", "gap"] as const,
      expected: "3/5 通过 · 证据待补齐",
      tone: "stage-attention"
    },
    {
      name: "all five categories pass",
      statuses: ["passed", "passed", "passed", "passed", "passed"] as const,
      expected: "5/5 验证通过",
      tone: "stage-ready"
    },
    {
      name: "build fails after the other categories pass",
      statuses: ["passed", "passed", "passed", "passed", "failed"] as const,
      expected: "1 项失败",
      tone: "stage-attention"
    }
  ])("keeps the journey verification stage aligned when $name", async ({ statuses, expected, tone }) => {
    const ids = ["page-runtime", "api-health", "data-persistence", "tests", "build"] as const;
    const fetchDefault = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => String(url).endsWith("/evaluation") ? new Response(JSON.stringify({ version: 1, status: statuses.some((status) => status === "failed") ? "failed" : statuses.every((status) => status === "passed") ? "passed" : "gap", items: ids.map((id, index) => ({ id, label: id, status: statuses[index], detail: `${id} ${statuses[index]}`, evidence: statuses[index] === "gap" ? [] : ["当前证据"] })), gaps: [], updatedAt: "now" })) : fetchDefault(url, init));
    const journey = await openJourneyProject();
    await flushAsyncUpdates();
    const verification = within(journey).getByRole("button", { name: /运行验证/ });
    expect(verification).toHaveTextContent(expected);
    expect(verification).toHaveClass(tone);
  });

  it("only uses the verified completion headline when implementation and all five categories pass", async () => {
    taskPackageFixture.status = "approved";
    taskPackageFixture.executionStatus = "completed";
    taskPackageFixture.linkedTaskIds = ["task_done"];
    const ids = ["page-runtime", "api-health", "data-persistence", "tests", "build"] as const;
    const fetchDefault = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => String(url).endsWith("/evaluation") ? new Response(JSON.stringify({ version: 1, status: "passed", items: [{ id: "functionality", label: "功能实现", status: "passed", detail: "任务完成", evidence: ["任务完成"] }, ...ids.map((id) => ({ id, label: id, status: "passed", detail: "通过", evidence: ["当前证据"] }))], gaps: [], updatedAt: "now" })) : fetchDefault(url, init));
    await renderApp();
    await openSavedFixture();
    fireEvent.click(await screen.findByRole("button", { name: "项目概览" }));
    const artifactCanvas = await screen.findByRole("region", { name: "真实制品区" });
    expect(await within(artifactCanvas).findByRole("heading", { name: "完整项目已实现并通过验证" })).toBeInTheDocument();
  });

  it("opens linked implementation tasks directly from the journey", async () => {
    taskPackageFixture.linkedTaskIds = ["task_review"];
    const journey = await openJourneyProject();
    fireEvent.click(within(journey).getByRole("button", { name: /完整实现/ }));
    await waitFor(() => expect(document.querySelector(".agent-page")).toHaveAttribute("data-execution-tab", "tasks"));
    expect(document.querySelector('.agent-page')).toHaveAttribute("data-execution-tab", "tasks");
  });

  it("keeps a newer approved artifact pending when validation belongs to an old version", async () => {
    const version = prototypeFixture.version;
    passPrototypeValidation();
    prototypeFixture.status = "approved";
    prototypeFixture.version = (version || 1) + 1;
    try {
      const journey = await openJourneyProject();
      expect(within(journey).getByRole("button", { name: /原型/ })).toHaveClass("stage-pending");
      expect(within(journey).getByRole("button", { name: /批准 \/ 冻结/ })).toHaveTextContent("待验收");
    } finally { prototypeFixture.version = version; }
  });
  it("opens prototype and implementation workspaces from the project journey", async () => {
    await renderApp();
    await openSavedFixture();
    fireEvent.click(await screen.findByRole("button", { name: "项目概览" }));
    fireEvent.click(await screen.findByText("查看项目进度与检查记录", { selector: ".workbench-disclosure-title, .workbench-disclosure-title *" }));
    const journey = await screen.findByLabelText("项目黄金路径");
    expect(within(journey).getByRole("button", { name: /原型/ })).toHaveTextContent("v1");
    fireEvent.click(within(journey).getByRole("button", { name: /原型/ }));
    expect(await screen.findByTitle(/可运行原型$/)).toBeInTheDocument();
    fireEvent.click(screen.getByText("交互检查与原型文件"));
    expect(screen.getByText("核心交互验收")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "项目概览" }));
    fireEvent.click(await screen.findByText("查看项目进度与检查记录", { selector: ".workbench-disclosure-title, .workbench-disclosure-title *" }));
    fireEvent.click(within(await screen.findByLabelText("项目黄金路径")).getByRole("button", { name: /完整实现/ }));
    expect(await screen.findByRole("heading", { name: /Agent 任务包/ })).toBeInTheDocument();
  });
  it("surfaces unresolved verification commands before task creation", async () => {
    const previousLines = taskPackageFixture.lines;
    const previousVerificationRequirements = taskPackageFixture.verificationRequirements;
    taskPackageFixture.lines = ["T01 核心模块｜上下文：读取当前方案与工作区｜验收：调用后返回结果｜验证：待定位具体测试命令｜回滚：恢复本任务变更"];
    taskPackageFixture.verificationRequirements = [{ taskIndex: 0, instruction: "待定位具体测试命令", evidenceKinds: ["test"], status: "missing" }];
    try {
      const journey = await openJourneyProject();
      fireEvent.click(within(journey).getByRole("button", { name: /完整实现/ }));
      expect(await screen.findByRole("heading", { name: /Agent 任务包/ })).toBeInTheDocument();
      expect(screen.getByRole("region", { name: "结构化验证要求" })).toHaveTextContent("测试证据");
      expect(screen.getByRole("status")).toHaveTextContent("1 项验证要求待补齐");
      expect(controlValue(screen.getByLabelText("T01 验证要求"))).toBe("待定位具体测试命令");
      changeControl(screen.getByLabelText("T01 验证要求"), { target: { value: "pnpm test --filter core" } });
      fireEvent.click(screen.getByRole("button", { name: "保存" }));
      await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/deliverables/task", expect.objectContaining({ method: "PUT", body: expect.stringContaining("pnpm test --filter core") })));
    } finally { taskPackageFixture.lines = previousLines; taskPackageFixture.verificationRequirements = previousVerificationRequirements; }
  });
  it("shows persisted Brief requirement and viewport coverage in the prototype gate", async () => {
    const previousBrief = prototypeFixture.artifact!.brief;
    const previousValidation = prototypeFixture.prototypeValidation;
    const interaction = prototypeFixture.artifact!.interactions![0];
    const previousRequirementIds = interaction.requirementIds;
    const brief = {
      version: 2 as const, snapshotId: "brief-ui-coverage", createdAt: "2026-09-10T00:00:00.000Z", productType: "website", audience: ["访客"], goal: "提交咨询",
      pageMap: [{ id: "main", title: "首页", purpose: "了解产品并咨询", route: "index.html" }], states: [{ id: "initial", label: "初始", description: "等待操作", required: true }],
      visualDirection: { principles: ["清晰"], palette: ["中性"], typography: ["易读"], layout: ["内容优先"], components: ["咨询按钮"] }, acceptanceCriteria: ["咨询流程可用"],
      facts: ["产品类型：website"], assumptions: [], modules: [{ id: "module-main", pageId: "main", title: "首页", purpose: "了解产品并咨询" }], designSystem: { source: "project-derived" as const, label: "项目视觉体系", tokenFiles: [] }, assetBindings: [], interactionRequirements: [{ id: "requirement-1", label: "提交咨询" }], viewports: [{ id: "desktop" as const, width: 1440, height: 900, acceptanceCriteria: ["可用"] }, { id: "mobile" as const, width: 390, height: 844, acceptanceCriteria: ["可用"] }]
    };
    prototypeFixture.artifact!.brief = brief;
    interaction.requirementIds = ["requirement-1"];
    prototypeFixture.prototypeValidation = { version: 1, passed: true, checkedAt: "2026-09-10T00:00:00.000Z", results: [{ interactionId: interaction.id, status: "passed", message: "通过" }], coverage: { snapshotId: brief.snapshotId, passed: true, requirements: [{ requirementId: "requirement-1", label: "提交咨询", interactionIds: [interaction.id], passed: true, message: "映射场景及适用视口均通过" }], viewports: [{ viewport: "desktop", width: 1440, height: 900, interactionIds: [interaction.id], passed: true, message: "核心交互与布局检查均通过" }, { viewport: "mobile", width: 390, height: 844, interactionIds: [interaction.id], passed: true, message: "核心交互与布局检查均通过" }] } };
    try {
      const journey = await openJourneyProject();
      fireEvent.click(within(journey).getByRole("button", { name: /原型/ }));
      expect(await screen.findByText("Brief 覆盖矩阵")).toBeInTheDocument();
      expect(screen.getByText("完整覆盖")).toBeInTheDocument();
      expect(screen.getAllByText("提交咨询")).toHaveLength(2);
      expect(screen.getByText("desktop · 1440×900")).toBeInTheDocument();
      expect(screen.getByText("mobile · 390×844")).toBeInTheDocument();
    } finally {
      prototypeFixture.artifact!.brief = previousBrief;
      prototypeFixture.prototypeValidation = previousValidation;
      interaction.requirementIds = previousRequirementIds;
    }
  });
  it("shows a pending prototype stage when no runnable artifact exists", async () => {
    const original = deliverableSet[1].artifact;
    deliverableSet[1].artifact = undefined;
    try {
    await renderApp();
    await openSavedFixture();
    fireEvent.click(await screen.findByRole("button", { name: "项目概览" }));
    fireEvent.click(await screen.findByText("查看项目进度与检查记录", { selector: ".workbench-disclosure-title, .workbench-disclosure-title *" }));
    const stage = within(await screen.findByLabelText("项目黄金路径")).getByRole("button", { name: /原型/ });
    expect(stage).toHaveTextContent("待生成");
    expect(stage).toHaveClass("stage-pending");
    } finally { deliverableSet[1].artifact = original; }
  });
  it("explains the product and starts with one project input", async () => {
    await renderApp();

    expect(screen.getByRole("heading", { name: "聊聊你的项目" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "展开主导航" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("模板中心")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "分享" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "通知" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("项目需求输入")).toBeInTheDocument();
    expect(screen.queryByLabelText("新项目公司模板")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "发送需求" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "自动识别" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "小游戏" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "已有项目" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "附加文件" })).toBeNull();
    expect(document.querySelectorAll('input[type="file"]')).toHaveLength(1);
    const picker = vi.spyOn(screen.getByLabelText("选择项目文件"), "click");
    fireEvent.click(screen.getByRole("button", { name: "添加项目内容或操作" }));
    const menu = await screen.findByLabelText("项目消息操作");
    expect(within(menu).getAllByRole("button").map(item => item.textContent)).toEqual(["添加文件", "使用已有资源", "使用技能"]);
    fireEvent.click(within(menu).getByRole("button", { name: "添加文件" }));
    expect(picker).toHaveBeenCalledOnce();
    picker.mockRestore();
    expect(screen.getByLabelText("选择项目文件")).toHaveAttribute("accept", expect.stringContaining(".docx"));
    expect(screen.queryByText("Figma / Sketch / Axure")).not.toBeInTheDocument();
    expect(screen.queryByText("ZIP / 源码文件")).not.toBeInTheDocument();
  });

  it("stops project analysis at the entry when no Agent is ready", async () => {
    readinessFixture = { status: "provider-unavailable", providers: [{ id: "codex", name: "Codex", enabled: true, available: false, reason: "连接检查失败", diagnostics: [{ id: "authentication", label: "登录状态", status: "failed", detail: "连接检查失败" }] }] };
    await renderApp();
    expect(await screen.findByRole("button", { name: "配置 Agent" })).toBeInTheDocument();
    changeControl(screen.getByLabelText("项目需求输入"), { target: { value: "做一个益智小游戏" } });
    expect(screen.getByRole("button", { name: "发送需求" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "配置 Agent" }));
    expect(await screen.findByRole("heading", { name: "配置工作台。" })).toBeInTheDocument();
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => url === "/api/projects" && init?.method === "POST")).toBe(false);
  });

  it("shows the thinking model and enables intake even if the default Agent is unavailable", async () => {
    readinessFixture = { ...readinessFixture, status: "provider-unavailable", activeProviderName: undefined, thinkingProvider: { name: "SpecPilot 内置 Agent", model: "dialogue-model", available: true } };
    await renderApp();
    expect(await screen.findByText("SpecPilot 内置 Agent · dialogue-model 已就绪")).toBeVisible();
    changeControl(screen.getByLabelText("项目需求输入"), { target: { value: "整理借阅清单" } });
    expect(screen.getByRole("button", { name: "发送需求" })).toBeEnabled();
  });

  it("restores the normal sidebar inside a project and preserves the draft across toggles", async () => {
    await openJourneyProject();
    expect(screen.queryByRole("complementary", { name: "主导航" })).not.toBeInTheDocument();
    const textbox = screen.getByLabelText("继续修改项目");
    changeControl(textbox, { target: { value: "保留这条草稿" } });
    const toggle = screen.getByRole("button", { name: "展开主导航" });
    fireEvent.click(toggle);
    expect(screen.getByRole("complementary", { name: "主导航" })).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(toggle).toHaveAccessibleName("收起主导航");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(controlValue(textbox)).toBe("保留这条草稿");
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("menuitem", { name: "项目库" }));
    expect(await screen.findByRole("heading", { name: "项目库" })).toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "主导航" })).toBeVisible();
    expect(screen.getByRole("button", { name: "收起主导航" })).toBeInTheDocument();
  });

  it("allows all global pages to collapse navigation and retains that choice across routes", async () => {
    await renderApp();
    changeControl(screen.getByLabelText("项目需求输入"), { target: { value: "保留首页输入" } });
    openMainNavigation();
    fireEvent.click(screen.getByRole("button", { name: "收起主导航" }));
    expect(screen.queryByRole("complementary", { name: "主导航" })).not.toBeInTheDocument();
    expect(controlValue(screen.getByLabelText("项目需求输入"))).toBe("保留首页输入");
    for (const hash of ["#/projects", "#/settings", "#/materials", "#/design-systems", "#/templates", "#/home"]) {
      await act(async () => {
        window.history.replaceState(null, "", hash);
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      const toggle = screen.getByRole("button", { name: "展开主导航" });
      expect(screen.queryByRole("complementary", { name: "主导航" })).not.toBeInTheDocument();
      fireEvent.click(toggle);
      const navigation = screen.getByRole("complementary", { name: "主导航" });
      expect(navigation.parentElement).toHaveClass("app-shell");
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "收起主导航" }));
    }
  });

  it("opens saved projects from the library and keeps the homepage focused on intake", async () => {
    await renderApp();
    changeControl(screen.getByLabelText("项目需求输入"), { target: { value: "尚未提交的需求" } });
    const homeNavigation = within(openMainNavigation());
    await flushAsyncUpdates();
    expect(homeNavigation.queryByText("近期项目")).not.toBeInTheDocument();
    expect(vi.mocked(fetch).mock.calls.some(([url]) => url === "/api/projects")).toBe(false);
    await openSavedFixture();
    expect(await screen.findByRole("heading", { name: "完整项目工作区" })).toBeInTheDocument();
    const navigation = within(openMainNavigation());
    expect(navigation.queryByRole("button", { name: "新建项目" })).not.toBeInTheDocument();
    expect(navigation.queryByText("近期项目")).not.toBeInTheDocument();
    fireEvent.click(navigation.getByRole("menuitem", { name: "工作台" }));
    expect(controlValue(screen.getByLabelText("项目需求输入"))).toBe("尚未提交的需求");
    expect(screen.queryByText("最近项目")).toBeNull();
    const shortcuts = within(screen.getByRole("navigation", { name: "首页快捷入口" }));
    expect(shortcuts.getAllByRole("button").map(button => button.textContent)).toEqual(["项目库", "模板库", "设计体系"]);
    expect(screen.getByRole("button", { name: "选用模板" })).toBeVisible();
    fireEvent.click(shortcuts.getByRole("button", { name: "项目库" }));
    expect(await screen.findByRole("heading", { name: "项目库" })).toBeInTheDocument();
  });

  it("reopens an unfinished project in understanding and restores its choices after refresh", async () => {
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((url, init) => String(url).endsWith("/deliverables") && init?.method === "GET"
      ? Promise.resolve(new Response(JSON.stringify({ deliverables: [] })))
      : fallback(url, init));
    await renderApp();
    await openSavedFixture();
    fireEvent.click(await screen.findByRole("radio", { name: /先看方案/ }));
    changeControl(screen.getByRole("textbox", { name: "回答待确认问题" }), { target: { value: "优先让访客预约咨询" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "后台任务" }));
    changeControl(screen.getByRole("textbox", { name: "明确不做的内容" }), { target: { value: "这次不做登录" } });
    const hash = window.location.hash;
    expect(hash).toContain("project=project_test&stage=understanding");
    cleanup();
    await act(async () => { render(<App />); });
    expect(await screen.findByRole("radio", { name: /先看方案/ })).toBeChecked();
    expect(screen.getByRole("textbox", { name: "回答待确认问题" })).toHaveValue("优先让访客预约咨询");
    expect(screen.getByRole("checkbox", { name: "后台任务" })).toBeChecked();
    expect(screen.getByRole("textbox", { name: "明确不做的内容" })).toHaveValue("这次不做登录");
    expect(window.location.hash).toBe(hash);
    expect(vi.mocked(fetch).mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
  });

  it("keeps the understanding URL for retry after a refresh read fails", async () => {
    const hash = "#/project?project=project_test&stage=understanding";
    window.history.replaceState(null, "", "/" + hash);
    let offline = true;
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((url, init) => String(url).endsWith("/deliverables")
      ? Promise.resolve(offline ? new Response("{}", { status: 503 }) : new Response(JSON.stringify({ deliverables: [] })))
      : fallback(url, init));
    await act(async () => { render(<App />); });
    const retry = await screen.findByRole("button", { name: "重新打开项目" });
    expect(window.location.hash).toBe(hash);
    offline = false;
    fireEvent.click(retry);
    expect(await screen.findByRole("region", { name: "当前理解待确认" })).toBeVisible();
    expect(window.location.hash).toContain(hash);
  });

  it("loads an active generation before revealing a project opened from the library", async () => {
    await renderApp();
    const fetchDefault = vi.mocked(fetch).getMockImplementation()!;
    const job = { id: "job_library", projectId: project.id, status: "running", phase: "prototype", startedAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith("/prototype/generate/active") || String(url).endsWith("/jobs/job_library")) return { ok: true, json: async () => ({ job }) } as Response;
      return fetchDefault(url, init);
    });
    await openSavedFixture();
    expect(await screen.findByText("当前状态：生成中")).toBeInTheDocument();
    expect(window.localStorage.getItem("specpilot:prototype-generation:project_test")).toBe("job_library");
    expect(screen.getByRole("button", { name: "停止生成" })).toBeInTheDocument();
  });

  it("starts the durable conversation at intake without first classifying the request", async () => {
    await renderApp();
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    const input = "按已有资料做界面，并写简短使用说明。";
    const revision = { ...revisionFixture, id: "conversation_native-run", kind: "discussion", request: input, reply: "已经交付页面和说明。" };
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (url === "/api/projects" && init?.method === "POST") return Response.json({ ...project, agentWorkspace: true, nativeWorkspace: true, sourceIdea: input });
      if (String(url).endsWith("/conversation/runs") && init?.method === "POST") return Response.json({ runId: "native-run", projectId: project.id, message: input, status: "running" });
      if (String(url).includes("/native-run/events?")) return new Response("data: " + JSON.stringify({ type: "complete", sequence: 1, result: { revision } }) + "\n\n", { headers: { "Content-Type": "text/event-stream" } });
      return fallback(url, init);
    });
    changeControl(screen.getByLabelText("项目需求输入"), { target: { value: input } });
    fireEvent.click(screen.getByRole("button", { name: "发送需求" }));
    expect(await screen.findByText("已经交付页面和说明。")).toBeVisible();
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST").map(([url]) => url))
      .toEqual(["/api/projects", "/api/projects/project_test/conversation/runs"]);
    fireEvent.click(await screen.findByRole("button", { name: "添加项目内容或操作" }));
    changeControl(await screen.findByLabelText("本轮原型页面"), { target: { value: "首页" } });
    changeControl(screen.getByLabelText("继续修改项目"), { target: { value: "检查布局" } });
    fireEvent.click(screen.getByRole("button", { name: "发送项目消息" }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url, init]) =>
      String(url).endsWith("/conversation/runs") && init?.method === "POST" &&
      JSON.parse(String(init.body)).viewed?.page === "首页")).toBe(true));
  });

  it("switches a saved project to the persistent workspace from the project header", async () => {
    await renderApp();
    await openSavedUnderstanding();
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith("/conversation/workspace") && init?.method === "POST") {
        return Response.json({ project: { ...project, nativeWorkspace: true, agentWorkspace: true } });
      }
      return fallback(url, init);
    });
    fireEvent.click(await screen.findByRole("button", { name: "使用工作区会话" }));
    expect(await screen.findByText(/本项目的文档、预览和文件变更/)).toBeVisible();
    expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/conversation/workspace", expect.objectContaining({ method: "POST" }));
  });

  it("sends the same workspace to the agent for discussion and then a prototype", async () => {
    await renderApp();
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    const first = "根据现有文档，看看这个界面设计如何";
    const second = "照这个布局给我看效果";
    const neutral = { ...project, agentWorkspace: true, sourceIdea: first,
      analysis: { ...project.analysis, source: { ...project.analysis.source, providerId: "user-input" },
        deliveryProfile: { outcome: "plan", planningDepth: "detailed", capabilities: [], outOfScope: [] } } };
    const messages: string[] = [];
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (url === "/api/projects" && init?.method === "POST") return Response.json(neutral);
      if (String(url).endsWith("/turns")) {
        const { message } = JSON.parse(String(init?.body)); messages.push(message);
        const prototyping = messages.length === 2;
        return Response.json({ project: prototyping ? { ...neutral, analysis: { ...neutral.analysis, deliveryProfile: { capabilities: ["ui"], outcome: "prototype", outOfScope: [] } } } : neutral,
          revision: { ...revisionFixture, id: "reply" + messages.length, kind: "discussion", request: message, reply: "当前布局层次清楚。" }, deliverables: [],
          ...(prototyping ? { job: { id: "job_test", status: "queued", projectId: project.id } } : {}) });
      }
      return fallback(url, init);
    });
    changeControl(screen.getByLabelText("项目需求输入"), { target: { value: first } });
    fireEvent.click(screen.getByRole("button", { name: "发送需求" }));
    await screen.findByText("当前布局层次清楚。");
    changeControl(screen.getByLabelText("继续修改项目"), { target: { value: second } });
    fireEvent.click(screen.getByRole("button", { name: "发送项目消息" }));
    await waitFor(() => expect(messages).toEqual([first, second]));
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST").map(([url]) => url))
      .toEqual(["/api/projects", "/api/projects/project_test/turns", "/api/projects/project_test/turns"]);
  });

  it("creates one project and opens the first Markdown proposal without analysis or confirmation", async () => {
    await renderApp();
    changeControl(screen.getByLabelText("项目需求输入"), { target: { value: "规划一个名单去重工具" } });
    const button = screen.getByRole("button", { name: "发送需求" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(await screen.findByRole("link", { name: /下载.*md/i })).toHaveAttribute("href", expect.stringContaining("/prd/markdown?version=1"));
    expect(screen.getByRole("heading", { name: "首版设计" })).toBeInTheDocument();
    expect(screen.queryByText("SpecPilot 已完成项目分析")).toBeNull();
    expect(screen.queryByRole("region", { name: "当前理解待确认" })).toBeNull();
    expect(vi.mocked(fetch).mock.calls.filter(([url, init]) => init?.method === "POST").map(([url]) => url)).toEqual(["/api/projects", "/api/projects/project_test/deliverables"]);
  });

  it("asks for the implementation shape only when preparing tasks after the draft", async () => {
    await renderApp();
    changeControl(screen.getByLabelText("项目需求输入"), { target: { value: "做一个命令行名单工具" } });
    fireEvent.click(screen.getByRole("button", { name: "发送需求" }));
    await screen.findByRole("heading", { name: "首版设计" });
    fireEvent.click(screen.getByRole("button", { name: "继续推进" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "准备开发任务" }));
    const dialog = within(await screen.findByRole("dialog", { name: "这次准备开发什么？" }));
    expect(dialog.getByRole("button", { name: "生成开发任务包" })).toBeDisabled();
    fireEvent.click(dialog.getByRole("checkbox", { name: "命令行工具" }));
    fireEvent.click(dialog.getByRole("button", { name: "生成开发任务包" }));
    await waitFor(() => expect(window.location.hash).toContain("tab=task"));
    const request = vi.mocked(fetch).mock.calls.find(([url, init]) => String(url).endsWith("/revisions") && init?.method === "POST")!;
    expect(JSON.parse(String(request[1]?.body))).toMatchObject({ nextOutcome: "delivery", capabilities: ["cli"], proposalVersion: 1 });
  });

  it("copies the full input and the original wording of a saved project message", async () => {
    const initial = "规划报表导出\n\n保留原有字段。";
    const original = "按照上面这版修改\n只处理导出。";
    const writeText = vi.fn().mockResolvedValue(undefined);
    const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    try {
      const fallback = vi.mocked(fetch).getMockImplementation()!;
      vi.mocked(fetch).mockImplementation(async (url, init) => {
        if (url === "/api/projects" && init?.method === "GET") {
          return Response.json({ projects: [{ ...project, sourceIdea: initial }] });
        }
        if (String(url).endsWith("/revisions") && init?.method === "GET") {
          return Response.json({ revisions: [{ ...revisionFixture, request: "已解析的修改指令", userMessage: original }] });
        }
        return fallback(url, init);
      });
      window.history.replaceState(null, "", "#/project?project=project_test&stage=delivery&tab=prd");
      render(<App />);
      const inputBubble = (await screen.findByText("规划报表导出 保留原有字段。")).closest("article")!;
      const messageBubble = (await screen.findByText("按照上面这版修改 只处理导出。")).closest("article")!;
      const inputCopy = within(inputBubble).getByRole("button", { name: "复制消息" });
      fireEvent.click(inputCopy);
      expect(writeText).toHaveBeenLastCalledWith(initial);
      await waitFor(() => expect(inputCopy).toHaveAttribute("title", "已复制"));
      const messageCopy = within(messageBubble).getByRole("button", { name: "复制消息" });
      writeText.mockRejectedValueOnce(new Error("clipboard blocked"));
      fireEvent.click(messageCopy);
      expect(writeText).toHaveBeenLastCalledWith(original);
      await waitFor(() => expect(messageCopy).toHaveAttribute("title", "复制失败"));
    } finally {
      if (clipboardDescriptor) Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("anchors proposal actions above the composer and only confirms the current saved version", async () => {
    const proposalProject = { ...project, sourceIdea: "做一个命令行名单工具", analysis: { ...project.analysis,
      source: { ...project.analysis.source, providerId: "user-input" },
      deliveryProfile: { outcome: "plan", planningDepth: "proposal", capabilities: [], outOfScope: [] } } };
    const latest = { ...deliverableSet[0], title: "项目方案", lines: ["# 当前设计"], version: 2, status: "review" };
    const earlier = { ...latest, lines: ["# 初版设计"], version: 1 };
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (url === "/api/projects" && init?.method === "GET") return Response.json({ projects: [proposalProject] });
      if (String(url).endsWith("/deliverables") && init?.method === "GET") return Response.json({ deliverables: [latest] });
      if (String(url).endsWith("/prd/versions")) return Response.json({ versions: [latest, earlier] });
      if (String(url).endsWith("/prd/approve") && init?.method === "POST") return Response.json({ ...latest, status: "approved" });
      return fallback(url, init);
    });
    window.history.replaceState(null, "", "#/project?project=project_test&stage=delivery&tab=prd");
    render(<App />);
    const bar = await screen.findByRole("group", { name: "当前方案操作" });
    const chat = screen.getByRole("region", { name: "项目对话时间线" });
    const reader = screen.getByRole("region", { name: "真实制品区" });
    expect(chat).toContainElement(bar);
    expect(bar.nextElementSibling).toContainElement(screen.getByRole("textbox", { name: "继续修改项目" }));
    expect(within(bar).getByText("方案 v2 · 待审阅")).toBeVisible();
    expect(within(bar).getByRole("button", { name: "确认方案 v2" })).toHaveClass("ant-btn-primary");
    expect(within(bar).getByRole("button", { name: "继续推进" })).not.toHaveClass("ant-btn-primary");
    expect(within(reader).getByRole("button", { name: "编辑内容" })).toBeVisible();
    expect(within(reader).getByRole("link", { name: /下载.*md/i })).toBeVisible();
    expect(within(reader).queryByRole("button", { name: /确认方案|继续推进|写评审意见/ })).toBeNull();
    expect(within(reader).queryByRole("textbox")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "版本记录" }));
    fireEvent.click(await within(reader).findByRole("button", { name: "查看 v1" }));
    const history = await screen.findByRole("dialog", { name: "项目方案 · v1" });
    expect(within(history).getByRole("heading", { name: "初版设计" })).toBeVisible();
    expect(chat.querySelector(".proposal-stage-actions")).toBeNull();
    fireEvent.click(within(history).getByRole("button", { name: /close|关闭/i }));
    fireEvent.click(await within(chat).findByRole("button", { name: "查看方案 v2" }));

    fireEvent.click(screen.getByRole("button", { name: "确认方案 v2" }));
    expect(await within(chat).findByText("方案 v2 · 已确认")).toBeVisible();
    expect(within(chat).getByRole("button", { name: "继续推进" })).toHaveClass("ant-btn-primary");
    expect(within(chat).queryByRole("button", { name: "确认方案 v2" })).toBeNull();
    const posts = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST");
    expect(posts.map(([url, init]) => [url, JSON.parse(String(init?.body))])).toEqual([
      ["/api/projects/project_test/deliverables/prd/approve", { version: 2 }]
    ]);
  });

  it("reattaches a direct draft on reload and retries the same project after a failed run", async () => {
    const draft = { ...project, analysis: { ...project.analysis, source: { ...project.analysis.source, providerId: "user-input" }, deliveryProfile: { outcome: "plan", planningDepth: "proposal", capabilities: [], outOfScope: [] } } };
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    let run: PlanningRun = { id: "active-draft", projectId: project.id, status: "running", stage: "writing", details: ["已读取参考资料"], startedAt: Date.now() - 9000 };
    let retrying = false;
    let finish!: () => void;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (url === "/api/projects" && init?.method === "GET") return Response.json({ projects: [draft] });
      if (String(url).endsWith("/progress")) return Response.json({ run });
      if (String(url).endsWith("/deliverables")) {
        if (init?.method === "GET") return Response.json({ deliverables: [] });
        retrying = true;
        await new Promise<void>(resolve => { finish = resolve; });
        return Response.json({ project: draft, deliverables: [{ ...deliverableSet[0], version: 1, title: "项目方案", lines: ["# 重试后的方案"] }] });
      }
      return fallback(url, init);
    });
    window.history.replaceState(null, "", "#/project?project=project_test&stage=delivery&tab=prd");
    render(<App />);
    const progress = await screen.findByRole("article", { name: "方案生成进度" });
    const chat = screen.getByRole("region", { name: "项目对话时间线" });
    const nav = screen.getByRole("navigation", { name: "项目工作区导航" });
    const chatHeader = screen.getByText("讨论与修改记录");
    const pane = screen.getByRole("region", { name: "真实制品区" });
    expect(chat).toContainElement(progress);
    expect(pane).not.toContainElement(progress);
    expect(within(progress).getByText("SpecPilot")).toBeVisible();
    expect(within(progress).getByText("正在撰写方案")).toBeVisible();
    expect(within(progress).getByText(/已用/)).toBeVisible();
    expect(within(progress).getByText("查看生成细节")).toBeVisible();
    run = { ...run, status: "failed", finishedAt: Date.now(), error: "模型连接中断" };
    expect(await within(chat).findByRole("alert", {}, { timeout: 3000 })).toHaveTextContent("模型连接中断");
    for (const name of ["项目概览", "项目文档", "版本记录", "导出项目"]) expect(within(nav).getByRole("button", { name })).toBeVisible();
    expect(within(pane).getByRole("button", { name: "编辑内容" })).toBeDisabled();
    expect(within(pane).getByRole("button", { name: "下载 .md" })).toBeDisabled();
    expect(screen.queryByText(/Markdown 方案会显示在这里/)).toBeNull();
    expect(retrying).toBe(false);
    const retry = screen.getByRole("button", { name: "重试生成" });
    expect(chat).toContainElement(retry);
    fireEvent.click(retry);
    expect(await within(chat).findByText("正在准备方案")).toBeVisible();
    expect(screen.getByRole("navigation", { name: "项目工作区导航" })).toBe(nav);
    await act(async () => { finish(); });
    expect(screen.getByText("讨论与修改记录")).toBe(chatHeader);
    expect(screen.getByRole("navigation", { name: "项目工作区导航" })).toBe(nav);
    expect(await within(pane).findByRole("heading", { name: "重试后的方案" })).toBeVisible();
    expect(within(chat).queryByRole("article", { name: "方案生成进度" })).not.toBeInTheDocument();
    expect(within(chat).getByRole("button", { name: "查看方案 v1" })).toBeVisible();
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST").map(([url]) => url)).toEqual(["/api/projects/project_test/deliverables"]);
  });

  it("keeps discussion available before generation, retains failed drafts and never overwrites the next message", async () => {
    await renderApp();
    await openSavedUnderstanding();
    await screen.findByRole("heading", { name: "当前项目理解" });
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    let fail = true;
    let finish!: (response: Response) => void;
    vi.mocked(fetch).mockImplementation((url, init) => {
      if (String(url).endsWith("/conversation/runs")) {
        if (fail) return Promise.resolve({ ok: false, status: 502, json: async () => ({ message: "连接中断，重试即可" }) } as Response);
        return Promise.resolve({ ok: true, json: async () => ({ runId: "run-fixture" }) } as Response);
      }
      if (String(url).includes("/api/conversation/runs/run-fixture/events")) return new Promise(resolve => { finish = resolve; });
      return fallback(url, init);
    });
    const input = screen.getByLabelText("继续修改项目");
    changeControl(input, { target: { value: "先讨论范围" } });
    fireEvent.click(screen.getByRole("button", { name: "发送项目消息" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("连接中断"); expect(controlValue(input)).toBe("先讨论范围");
    fail = false;
    await waitFor(() => expect(screen.getByRole("button", { name: "发送项目消息" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "发送项目消息" }));
    changeControl(input, { target: { value: "下一条草稿" } });
    await waitFor(() => expect(finish).toBeTypeOf("function"));
    await act(async () => finish(new Response(`data: ${JSON.stringify({ type: "complete", sequence: 1, result: { revision: { id: "conversation_test", projectId: project.id, kind: "discussion", request: "先讨论范围", reply: "先确认目标用户和核心路径。", createdAt: new Date().toISOString(), affectedDeliverables: [] } } })}\n\n`, { headers: { "Content-Type": "text/event-stream" } })));
    expect(await screen.findByText("先确认目标用户和核心路径。")).toBeInTheDocument(); expect(controlValue(input)).toBe("下一条草稿");
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => String(url).endsWith("/deliverables") && init?.method === "POST")).toBe(false);
  });

  it("reattaches an active conversation on project open and stops it without posting another message", async () => {
    await renderApp();
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    let finish!: (response: Response) => void;
    vi.mocked(fetch).mockImplementation((url, init) => {
      if (String(url).endsWith("/conversation/runs/active")) return Promise.resolve({ ok: true, json: async () => ({ run: { runId: "active-fixture", projectId: project.id, message: "尚在运行的问题", createdAt: new Date().toISOString(), status: "running" } }) } as Response);
      if (String(url).includes("/api/conversation/runs/active-fixture/events")) return new Promise(resolve => { finish = resolve; });
      if (String(url).endsWith("/active-fixture/cancel")) return Promise.resolve({ ok: true, json: async () => ({ status: "canceling" }) } as Response);
      return fallback(url, init);
    });
    await openSavedFixture();
    expect(await screen.findByText("尚在运行的问题")).toBeInTheDocument();
    changeControl(screen.getByLabelText("继续修改项目"), { target: { value: "下一条草稿" } });
    fireEvent.click(screen.getByRole("button", { name: "停止本轮回复" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/conversation/runs/active-fixture/cancel", { method: "POST" }));
    await act(async () => finish(new Response('data: {"type":"error","sequence":1,"code":"AGENT_CANCELLED","message":"本轮已停止"}\n\n', { headers: { "Content-Type": "text/event-stream" } })));
    expect(await screen.findByText("本轮已停止")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(controlValue(screen.getByLabelText("继续修改项目"))).toBe("下一条草稿");
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => init?.method === "POST" && String(url).endsWith("/conversation/runs"))).toBe(false);
  });

  it.each([false, true])("steers a %s restored conversation through durable intent and fences late old events without losing the next draft", async restored => {
    await renderApp(); const fallback = vi.mocked(fetch).getMockImplementation()!;
    let finishOld!: (response: Response) => void, finishNew!: (response: Response) => void;
    let selectedRun: string | undefined;
    const saved: Array<Record<string, unknown>> = [];
    const runView = (id: string) => ({ runId: id, projectId: project.id, message: id === 'steer-ui-old' ? '原来的问题' : '改用新的方向', createdAt: new Date().toISOString(), status: 'running' });
    vi.mocked(fetch).mockImplementation((url, init) => {
      const path = String(url);
      if (path.endsWith('/conversation/inbox') && init?.method === 'POST') { const body = JSON.parse(String(init.body)); const item = { id: body.clientRequestId, projectId: project.id, message: body.message, input: body.input, status: 'read', revision: 1, runId: 'steer-ui-new' }; saved.push(item); selectedRun = 'steer-ui-new'; return Promise.resolve(Response.json({ item })); }
      if (path.endsWith('/conversation/inbox')) return Promise.resolve(Response.json({ items: saved, paused: false, activeRunId: selectedRun }));
      if (path.endsWith('/conversation/runs/active')) return Promise.resolve(Response.json({ run: restored ? runView('steer-ui-old') : null }));
      if (path.endsWith('/conversation/runs') && init?.method === 'POST') return Promise.resolve(Response.json(runView('steer-ui-old')));
      if (path.endsWith('/steer-ui-new')) return Promise.resolve(Response.json(runView('steer-ui-new')));
      if (path.includes('/steer-ui-old/events')) return new Promise(resolve => { finishOld = resolve; });
      if (path.includes('/steer-ui-new/events')) return new Promise(resolve => { finishNew = resolve; });
      return fallback(url, init);
    });
    await openSavedFixture(); const input = await screen.findByLabelText('继续修改项目');
    if (!restored) { changeControl(input, { target: { value: '原来的问题' } }); fireEvent.click(screen.getByRole('button', { name: '发送项目消息' })); }
    await waitFor(() => expect(finishOld).toBeTypeOf('function'));
    changeControl(input, { target: { value: '改用新的方向' } }); fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(finishNew).toBeTypeOf('function'));
    changeControl(input, { target: { value: '保留下一条草稿' } });
    await act(async () => finishOld(new Response('data: {"type":"error","sequence":1,"code":"AGENT_CANCELLED","message":"旧轮停止"}\n\n', { headers: { 'Content-Type': 'text/event-stream' } })));
    expect(screen.queryByText('旧轮停止')).not.toBeInTheDocument(); expect(controlValue(input)).toBe('保留下一条草稿'); expect(screen.getByRole('button', { name: '停止本轮回复' })).toBeInTheDocument();
    const revision = { id: 'steer-ui-revision', projectId: project.id, kind: 'discussion', request: '改用新的方向', reply: '这是新方向的答复', createdAt: new Date().toISOString(), affectedDeliverables: [], conversationRun: { id: 'steer-ui-new', startedAt: Date.now(), tools: [], interruptedMessages: ['原来的问题'] } };
    await act(async () => finishNew(new Response(`data: ${JSON.stringify({ type: 'complete', sequence: 1, result: { revision } })}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })));
    expect(await screen.findByText('这是新方向的答复')).toBeInTheDocument(); expect(screen.getByText('原来的问题')).toBeInTheDocument(); expect(controlValue(input)).toBe('保留下一条草稿'); expect(screen.queryByRole('button', { name: '停止本轮回复' })).not.toBeInTheDocument(); expect(saved).toHaveLength(1);
    expect(vi.mocked(fetch).mock.calls.filter(([url, init]) => init?.method === 'POST' && String(url).endsWith('/steer'))).toHaveLength(0);
  });

  it.each(['codex', 'claude', 'embedded'])("persists three %s startup followups without browser-owned dispatch and restores them after reopening", async providerId => {
    Object.assign(project, { nativeWorkspace: true });
    try {
      await renderApp(); const fallback = vi.mocked(fetch).getMockImplementation()!;
      const saved: Array<Record<string, unknown>> = [];
      let finish!: (response: Response) => void;
      vi.mocked(fetch).mockImplementation((url, init) => {
        const path = String(url);
        if (path.endsWith('/conversation/inbox') && init?.method === 'POST') { const body = JSON.parse(String(init.body)); const item = { id: body.clientRequestId, projectId: project.id, message: body.message, input: body.input, status: 'queued', revision: 1 }; saved.push(item); return Promise.resolve(Response.json({ item })); }
        if (path.endsWith('/conversation/inbox')) return Promise.resolve(Response.json({ items: saved, paused: false }));
        if (path.endsWith('/conversation/runs/active')) return Promise.resolve(Response.json({ run: { runId: 'startup-old', projectId: project.id, message: '启动中的要求', status: 'queued', createdAt: new Date().toISOString() } }));
        if (path.includes('/startup-old/events')) return new Promise(resolve => { finish = resolve; });
        return fallback(url, init);
      });
      await openSavedFixture(); const input = await screen.findByLabelText('继续修改项目'); await waitFor(() => expect(finish).toBeTypeOf('function')); act(() => input.focus());
      for (const value of ['追问一', '追问二', '追问三']) { changeControl(input, { target: { value } }); fireEvent.keyDown(input, { key: 'Enter' }); await waitFor(() => expect(saved.some(item => item.message === value)).toBe(true)); }
      changeControl(input, { target: { value: '还在写的草稿' } });
      expect(saved.map(item => item.message)).toEqual(['追问一', '追问二', '追问三']); expect(new Set(saved.map(item => item.id)).size).toBe(3);
      expect(screen.getByLabelText('待发送的追问')).toHaveTextContent('刷新后继续保留'); expect(controlValue(input)).toBe('还在写的草稿'); expect(document.activeElement).toBe(input);
      expect(vi.mocked(fetch).mock.calls.some(([url, init]) => init?.method === 'POST' && /\/steer(-workspace)?$/.test(String(url)))).toBe(false);
      cleanup(); await act(async () => { render(<App />); }); await waitFor(() => expect(screen.getByLabelText('待发送的追问')).toHaveTextContent('追问三'));
    } finally { Reflect.deleteProperty(project, 'nativeWorkspace'); }
  }, 20000);

  it("retains the next identical draft on a late save ACK and pauses server intent independently when stopping", async () => {
    await renderApp(); const fallback = vi.mocked(fetch).getMockImplementation()!;
    let acknowledge!: (response: Response) => void; const calls: string[] = [];
    vi.mocked(fetch).mockImplementation((url, init) => {
      const path = String(url);
      if (path.endsWith('/conversation/runs/active')) return Promise.resolve(Response.json({ run: { runId: 'stop-old', projectId: project.id, message: '运行中的任务', status: 'running', createdAt: new Date().toISOString() } }));
      if (path.includes('/stop-old/events')) return new Promise(() => {});
      if (path.endsWith('/conversation/inbox') && init?.method === 'POST') return new Promise(resolve => { acknowledge = resolve; });
      if (path.endsWith('/inbox/control') || path.endsWith('/cancel')) { calls.push(path); return Promise.resolve(Response.json({ items: [], paused: true })); }
      return fallback(url, init);
    });
    await openSavedFixture(); const input = await screen.findByLabelText('继续修改项目'); await screen.findByText('运行中的任务');
    changeControl(input, { target: { value: '重复文字' } }); fireEvent.keyDown(input, { key: 'Enter' }); await waitFor(() => expect(acknowledge).toBeTypeOf('function'));
    changeControl(input, { target: { value: '新文字' } }); changeControl(input, { target: { value: '重复文字' } });
    fireEvent.click(screen.getByRole('button', { name: '停止本轮回复' }));
    await waitFor(() => expect(calls).toEqual(['/api/projects/project_test/conversation/inbox/control', '/api/conversation/runs/stop-old/cancel']));
    await act(async () => acknowledge(Response.json({ item: { id: 'pending-ack', projectId: project.id, message: '重复文字', input: {}, revision: 1, status: 'queued' } })));
    expect(controlValue(input)).toBe('重复文字');
  }, 20000);

  it("applies an explicit understanding correction in place and keeps it editable after failure", async () => {
    await renderApp();
    await openSavedUnderstanding();
    const card = await screen.findByRole("region", { name: "当前理解待确认" });
    const chat = screen.getByLabelText("项目对话时间线");
    expect(chat).toContainElement(card);
    const url = window.location.hash;
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    const instructions: unknown[] = [];
    const summary = "仅面向内部审批人员。";
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith("/conversation/intent")) return new Response(JSON.stringify({ action: "understanding", instruction: "目标是内部审批" }));
      if (String(url).endsWith("/conversation") && init?.method === "POST") {
        instructions.push(JSON.parse(String(init.body)));
        if (instructions.length === 1) return new Response(JSON.stringify({ message: "服务暂时离线" }), { status: 503 });
        return new Response(JSON.stringify({ project: { ...project, summary, scope: ["内部审批流程"] },
          revision: { ...revisionFixture, kind: "understanding", request: "目标是内部审批", reply: "已更新理解。" } }));
      }
      return fallback(url, init);
    });
    const input = within(chat).getByRole("textbox", { name: "继续修改项目" });
    changeControl(input, { target: { value: "目标是内部审批" } });
    fireEvent.click(within(chat).getByRole("button", { name: "发送项目消息" }));
    expect(await within(chat).findByRole("alert")).toHaveTextContent("服务暂时离线");
    expect(input).toHaveValue("目标是内部审批");
    fireEvent.click(within(chat).getByRole("button", { name: "重试这条消息" }));
    await waitFor(() => expect(card).toHaveTextContent(summary));
    expect(document.querySelector(".understanding-summary-lead")).toHaveTextContent(summary);
    expect(chat.querySelectorAll('[aria-label="当前理解待确认"]')).toHaveLength(1);
    expect(vi.mocked(fetch).mock.calls.some(([url,init]) => String(url).endsWith("/deliverables") && init?.method === "POST")).toBe(false);
    expect(window.location.hash).toBe(url);
    expect(instructions).toEqual(Array(2).fill({ mode: "understanding", message: "目标是内部审批" }));
  });

  it("explains the current workflow stage and next action across the main journey", async () => {
    await renderApp();
    // The entry screen is an input surface, not a workflow dashboard. The
    // stage guidance starts once the system has enough context to make a
    // meaningful next-step recommendation.
    expect(screen.queryByRole("region", { name: "项目流程提示" })).not.toBeInTheDocument();
    await openSavedUnderstanding();
    await screen.findByRole("heading", { name: "当前项目理解" });
    const card = within(screen.getByRole("region", { name: "当前理解待确认" }));
    expect(card.getByText("第 2 步 · 确认项目理解")).toBeVisible();
    expect(card.queryByText("这一步要完成：")).toBeNull();
    expect(card.queryByText("你需要决定：")).toBeNull();
    expect(card.getByRole("radiogroup")).toBeVisible();
    expect(card.getByText("用户界面", { exact: true })).toBeVisible();
    expect(card.getByRole("textbox", { name: "明确不做的内容" })).toBeVisible();
    expect(card.queryByText("更改本次目标")).toBeNull();
    changeControl(screen.getByLabelText("继续修改项目"), { target: { value: "准备阶段还要继续讨论" } });
    const chat = within(screen.getByLabelText("项目对话时间线"));
    expect(chat.getByRole("region", { name: "当前理解待确认" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "调整理解" })).toBeNull();
    fireEvent.click(chat.getByRole("button", { name: "进入原型生成准备" }));
    expect(controlValue(screen.getByLabelText("继续修改项目"))).toBe("准备阶段还要继续讨论");
    const guidance = screen.getByRole("region", { name: "项目流程提示" });
    expect(guidance).toHaveTextContent("当前阶段：原型准备");
    expect(guidance).toHaveTextContent("完成后会进入：生成与确认");
    fireEvent.click(screen.getByText("查看参考资料与资源说明"));
    fireEvent.click(screen.getByText("查看生成设置"));
    const resourceGuide = screen.getByRole("region", { name: "生成资源作用说明" });
    expect(resourceGuide).toHaveTextContent("官方模板");
    expect(resourceGuide).toHaveTextContent("公司模板");
    expect(resourceGuide).toHaveTextContent("设计体系");
    expect(resourceGuide).toHaveTextContent("素材包");
    expect(resourceGuide).toHaveTextContent("参考资料");
    expect(resourceGuide).toHaveTextContent("交付模板");
    const recipe = screen.getByRole("complementary", { name: "本次生成配方" });
    expect(recipe).toHaveTextContent("本次生成将使用：");
    expect(recipe).toHaveTextContent("本次生成配方");
    expect(recipe).toHaveTextContent("页面基座");
    expect(recipe).toHaveTextContent("按需求设计，不套样板");
    expect(recipe).toHaveTextContent("视觉规则（设计体系）");
    expect(recipe).toHaveTextContent("最终素材");
    expect(recipe).toHaveTextContent("参考资料用于理解方向");
    fireEvent.click(await screen.findByRole("button", { name: /生成两个候选方案/ }));
    await screen.findByRole("heading", { name: "完整项目工作区" });
    const decisionCard = screen.getByLabelText("项目下一步");
    expect(decisionCard.querySelector(".conversation-decision-summary")).toBeTruthy();
    expect(decisionCard.querySelector(".conversation-decision-actions")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "项目流程提示" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "项目对话时间线" })).toBeVisible();
    expect(screen.getByRole("region", { name: "真实制品区" })).toBeVisible();
  });

  it("confirms a proposal with undetermined technical shape without starting prototype or implementation", async () => {
    Object.assign(project.analysis, { deliveryProfile: { capabilities: [], outOfScope: [], outcome: "plan", planningDepth: "proposal" } });
    await renderApp();
    await openSavedUnderstanding();
    const card = within(await screen.findByRole("region", { name: "当前理解待确认" }));
    const confirm = card.getByRole("button", { name: "确认理解，生成方案" });
    expect(confirm).toBeEnabled();
    expect(card.getByRole("checkbox", { name: "用户界面" })).not.toBeChecked();
    expect(card.getByRole("radio", { name: /先看方案/ })).toBeChecked();
    expect(card.getByRole("radio", { name: /看界面原型/ })).toBeEnabled();
    expect(card.queryByRole("checkbox", { name: /同时展开详细需求/ })).toBeNull();

    changeControl(card.getByRole("textbox", { name: "回答待确认问题" }), { target: { value: "   " } });
    fireEvent.click(card.getByRole("radio", { name: /准备开发/ }));
    expect(card.getByRole("checkbox", { name: "用户界面" })).not.toBeChecked();
    expect(card.getByRole("button", { name: "生成方案与开发任务包" })).toBeDisabled();
    expect(card.getByRole("status")).toHaveTextContent("至少选择一种技术形态");
    fireEvent.click(card.getByRole("radio", { name: /先看方案/ }));
    fireEvent.click(card.getByRole("button", { name: "确认理解，生成方案" }));

    await screen.findByText("方案已生成", { exact: true });
    expect(vi.mocked(fetch).mock.calls.filter(([url, init]) => init?.method === "POST"
      && (String(url).endsWith("/deliverables") || String(url).includes("/prototype/generate") || String(url).includes("/implementation/start")))
      .map(([url]) => url)).toEqual(["/api/projects/project_test/deliverables"]);
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => init?.method === "PUT" && String(url).endsWith("/delivery-profile"))).toBe(false);
  });

  it("follows live proposal progress after saving, retries in the conversation, and opens the verified version", async () => {
    const profile = { capabilities: [], outOfScope: [], outcome: "plan", planningDepth: "proposal" };
    Object.assign(project.analysis, { deliveryProfile: profile });
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    const requests: string[] = [];
    const pending: Array<(response: Response) => void> = [];
    let currentId = "";
    let stale = false;
    let failed = false;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith("/delivery-profile") && init?.method === "PUT") {
        requests.push("save");
        const saved = JSON.parse(String(init.body));
        return Response.json({ ...project, analysis: { ...project.analysis, deliveryProfile: saved } });
      }
      if (String(url).endsWith("/deliverables") && init?.method === "POST") {
        requests.push("generate");
        failed = false;
        currentId = JSON.parse(String(init.body)).runId;
        return new Promise<Response>(resolve => pending.push(resolve));
      }
      if (String(url).includes("/deliverables/progress")) {
        return Response.json({ run: currentId ? {
          id: stale ? "stale-prior-run" : currentId, projectId: project.id, status: failed ? "failed" : "running", stage: "writing",
          ...(failed ? { finishedAt: Date.now(), error: "生成超时" } : {}),
          details: ["已读取 2 份参考资料"], startedAt: Date.now(), preview: stale ? "旧轮次的过时推荐" : "先确认需求，再完成方案。"
        } : null });
      }
      return fallback(url, init);
    });
    await renderApp();
    await openSavedUnderstanding();
    const card = within(await screen.findByRole("region", { name: "当前理解待确认" }));
    changeControl(card.getByRole("textbox", { name: "回答待确认问题" }), { target: { value: "用户先审核" } });
    fireEvent.click(card.getByRole("button", { name: "确认理解，生成方案" }));
    const chat = within(screen.getByLabelText("项目对话时间线"));
    const message = await chat.findByRole("article", { name: "方案生成进度" });
    expect(requests).toEqual(["save", "generate"]);
    await waitFor(() => expect(message).toHaveTextContent("先确认需求，再完成方案。"), { timeout: 4000 });
    expect(within(message).getByText("正在撰写方案")).toBeVisible();
    failed = true;
    await act(async () => { pending[0](Response.json({ message: "生成超时" }, { status: 502 })); });
    fireEvent.click(await chat.findByRole("button", { name: "重试生成" }));
    await waitFor(() => expect(pending).toHaveLength(2));
    stale = true;
    const callsBefore = vi.mocked(fetch).mock.calls.length;
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.slice(callsBefore).some(([url]) => String(url).includes("/deliverables/progress"))).toBe(true), { timeout: 4000 });
    await flushAsyncUpdates();
    expect(chat.queryByText(/旧轮次的过时推荐/)).toBeNull();
    await act(async () => { pending[1](Response.json({ project, deliverables: [
      { ...deliverableSet[0], id: "prd", version: 1, title: "项目方案", lines: ["审核之后生成方案。"] }
    ] })); });
    const open = await screen.findByRole("button", { name: "查看方案 v1" });
    expect(screen.queryByRole("article", { name: "方案生成进度" })).toBeNull();
    fireEvent.click(open);
    expect(window.location.hash).toContain("tab=prd");
    const markdown = await screen.findByRole("link", { name: "下载 .md" });
    expect(markdown).toHaveAttribute("href", "/api/projects/project_test/deliverables/prd/markdown?version=1");
    expect(markdown).toHaveAttribute("download", "项目方案-v1.md");
  }, 18000);

  it("lets a planning user remove an inferred UI shape without replacing it with another implementation shape", async () => {
    const initial = { capabilities: ["ui"], outOfScope: ["本轮不做支付"], outcome: "plan", planningDepth: "proposal" };
    Object.assign(project.analysis, { deliveryProfile: initial });
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith("/delivery-profile") && init?.method === "PUT") {
        return new Response(JSON.stringify({ ...project, analysis: { ...project.analysis, deliveryProfile: JSON.parse(String(init.body)) } }));
      }
      return fallback(url, init);
    });
    await renderApp();
    await openSavedUnderstanding();
    const card = within(await screen.findByRole("region", { name: "当前理解待确认" }));
    expect(card.getByRole("radio", { name: /看界面原型/ })).toBeEnabled();
    fireEvent.click(card.getByRole("button", { name: "暂不决定技术形态" }));
    expect(card.getByRole("radio", { name: /看界面原型/ })).toBeEnabled();
    expect(card.getByRole("textbox", { name: "明确不做的内容" })).toHaveValue("本轮不做支付");
    fireEvent.click(card.getByRole("button", { name: "确认理解，生成方案" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/delivery-profile",
      expect.objectContaining({ method: "PUT", body: JSON.stringify({ ...initial, capabilities: [] }) })));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/deliverables", expect.objectContaining({ method: "POST" })));
  });

  it("takes a pure engine through plan generation without opening prototype preparation", async () => {
    Object.assign(project.analysis, { deliveryProfile: { capabilities: ["library"], outOfScope: ["网页", "HTTP 服务", "CLI"] } });
    await renderApp();
    await openSavedUnderstanding();
    expect(await screen.findByRole("heading", { name: "当前项目理解" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /看界面原型/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /准备开发/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "引擎 / SDK / 核心库" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "用户界面" })).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "生成方案与开发任务包" }));
    await flushAsyncUpdates();
    expect(await screen.findByText("无页面项目")).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "项目工作区导航" })).not.toHaveTextContent("原型");
    expect(fetch).not.toHaveBeenCalledWith("/api/projects/project_test/prototype/generate/async", expect.anything());
  });

  it("enables the prototype goal when an explicit UI exclusion is removed and preserves other capabilities", async () => {
    Object.assign(project.analysis, { deliveryProfile: { capabilities: ["library"], outOfScope: ["本次不做界面"], outcome: "plan", planningDepth: "proposal" } });
    await renderApp();
    await openSavedUnderstanding();
    const card = within(await screen.findByRole("region", { name: "当前理解待确认" }));
    const prototype = card.getByRole("radio", { name: "看界面原型" });
    expect(card.getAllByRole("radio")).toHaveLength(3);
    expect(prototype).toBeDisabled();
    changeControl(card.getByRole("textbox", { name: "明确不做的内容" }), { target: { value: "本次不做支付页面" } });
    expect(prototype).toBeEnabled();
    const ui = card.getByRole("checkbox", { name: "用户界面" });
    expect(ui).not.toBeChecked();
    fireEvent.click(prototype);
    expect(prototype).toBeChecked();
    expect(ui).toBeChecked();
    expect(card.getByRole("checkbox", { name: "引擎 / SDK / 核心库" })).toBeChecked();
    expect(card.getByRole("button", { name: "进入原型生成准备" })).toBeEnabled();
  });

  it("saves the answer to the displayed understanding question before generating and keeps it available for retry", async () => {
    const profile = { capabilities: [], outOfScope: [], outcome: "plan", planningDepth: "proposal" };
    Object.assign(project.analysis, { deliveryProfile: profile });
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    const calls: string[] = [];
    const savedBodies: unknown[] = [];
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith("/delivery-profile") && init?.method === "PUT") {
        calls.push("save");
        const saved = JSON.parse(String(init.body));
        savedBodies.push(saved);
        if (savedBodies.length === 1) return new Response(JSON.stringify({ message: "暂未保存，请重试" }), { status: 503 });
        return new Response(JSON.stringify({ ...project, analysis: { ...project.analysis, deliveryProfile: saved } }));
      }
      if (String(url).endsWith("/deliverables") && init?.method === "POST") calls.push("generate");
      return fallback(url, init);
    });
    await renderApp();
    await openSavedUnderstanding();
    const card = within(await screen.findByRole("region", { name: "当前理解待确认" }));
    const question = "主要转化动作是什么？";
    expect(card.getByText(question, { exact: false })).toBeVisible();
    const answer = card.getByRole("textbox", { name: "回答待确认问题" });
    changeControl(answer, { target: { value: "  访客预约演示  " } });
    fireEvent.click(card.getByRole("radio", { name: "准备开发" }));
    fireEvent.click(card.getByRole("radio", { name: "先看方案" }));
    expect((answer as HTMLTextAreaElement).value.trim()).toBe("访客预约演示");
    const confirm = card.getByRole("button", { name: "确认理解，生成方案" });
    fireEvent.click(confirm);
    expect(await card.findByRole("alert")).toHaveTextContent("暂未保存，请重试");
    expect(calls).toEqual(["save"]);
    expect((answer as HTMLTextAreaElement).value.trim()).toBe("访客预约演示");
    fireEvent.click(confirm);
    await waitFor(() => expect(calls).toEqual(["save", "save", "generate"]));
    const expected = { ...profile, clarification: { question, answer: "访客预约演示" } };
    expect(savedBodies).toEqual([expected, expected]);
  });

  it("discovers a running generation on project entry without a local handle", async () => {
    const fetchDefault = vi.mocked(fetch).getMockImplementation()!;
    const job = { id: "job_remote", projectId: project.id, status: "running", phase: "prototype", startedAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith("/prototype/generate/active") || String(url).endsWith("/jobs/job_remote")) return { ok: true, json: async () => ({ job }) } as Response;
      return fetchDefault(url, init);
    });
    window.history.replaceState(null, "", "/#/project?project=project_test&stage=delivery&tab=prototype");
    await act(async () => { render(<App />); });
    expect(await screen.findByText("当前状态：生成中")).toBeInTheDocument();
    expect(window.localStorage.getItem("specpilot:prototype-generation:project_test")).toBe("job_remote");
    expect(screen.getByRole("button", { name: "停止生成" })).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalledWith(expect.stringContaining("/generate/async"), expect.anything());
  });

  it("prefers a current remote generation over an obsolete local job", async () => {
    const fetchDefault = vi.mocked(fetch).getMockImplementation()!;
    const job = { id: "job_current", projectId: project.id, status: "running", phase: "planning", startedAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    window.localStorage.setItem("specpilot:prototype-generation:project_test", "job_old");
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith("/prototype/generate/active") || String(url).endsWith("/jobs/job_current")) return { ok: true, json: async () => ({ job }) } as Response;
      return fetchDefault(url, init);
    });
    window.history.replaceState(null, "", "/#/project?project=project_test&stage=delivery");
    await act(async () => { render(<App />); });
    expect(await screen.findByText("当前状态：生成中")).toBeInTheDocument();
    expect(window.localStorage.getItem("specpilot:prototype-generation:project_test")).toBe("job_current");
    expect(fetch).not.toHaveBeenCalledWith(expect.stringContaining("/jobs/job_old"), expect.anything());
  });

  it("restores completion that happened while the project was closed", async () => {
    const fetchDefault = vi.mocked(fetch).getMockImplementation()!;
    const result = { project, deliverables: deliverableSet.map(item => item.id === "prototype" ? { ...item, title: "离开后生成的原型", version: 4 } : item), generationContext: { selectedAt: new Date().toISOString(), assetPacks: [] } };
    window.localStorage.setItem("specpilot:prototype-generation:project_test", "job_completed");
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (url === "/api/projects/project_test/deliverables") return { ok: true, json: async () => ({ deliverables: [] }) } as Response;
      if (String(url).endsWith("/jobs/job_completed")) return { ok: true, json: async () => ({ job: { id: "job_completed", projectId: project.id, status: "completed", phase: "completed", result } }) } as Response;
      return fetchDefault(url, init);
    });
    window.history.replaceState(null, "", "/#/project?project=project_test&stage=delivery&tab=prototype");
    await act(async () => { render(<App />); });
    expect(await screen.findByRole("heading", { name: "离开后生成的原型" })).toBeInTheDocument();
    expect(screen.getByText("当前原型 · v4")).toBeInTheDocument();
    expect(window.localStorage.getItem("specpilot:prototype-generation:project_test")).toBeNull();
  });

  it("ignores discovery responses after switching projects", async () => {
    const fetchDefault = vi.mocked(fetch).getMockImplementation()!;
    const other = { ...project, id: "project_other", name: "另一个项目" };
    let finishDiscovery!: (response: Response) => void;
    const discovery = new Promise<Response>(resolve => { finishDiscovery = resolve; });
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (url === "/api/projects" && init?.method === "GET") return { ok: true, json: async () => ({ projects: [project, other] }) } as Response;
      if (url === "/api/projects/project_test/prototype/generate/active") return discovery;
      return fetchDefault(String(url).replace("project_other", "project_test"), init);
    });
    window.history.replaceState(null, "", "/#/project?project=project_test&stage=delivery&tab=prototype");
    await act(async () => { render(<App />); });
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/prototype/generate/active", expect.anything()));
    await act(async () => {
      window.history.replaceState(null, "", "/#/project?project=project_other&stage=delivery&tab=prototype");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/projects/project_other/prototype/generate/active", expect.anything()));
    await act(async () => { finishDiscovery({ ok: true, json: async () => ({ job: { id: "stale_remote", projectId: project.id, status: "running", phase: "prototype" } }) } as Response); });
    expect(screen.queryByText("当前状态：生成中")).not.toBeInTheDocument();
    expect(window.localStorage.getItem("specpilot:prototype-generation:project_test")).toBeNull();
    expect(window.location.hash).toContain("project_other");
  });

  it("keeps a local recovery handle when discovery and job reads temporarily fail", async () => {
    const fetchDefault = vi.mocked(fetch).getMockImplementation()!;
    window.localStorage.setItem("specpilot:prototype-generation:project_test", "job_retained");
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith("/prototype/generate/active") || String(url).endsWith("/jobs/job_retained")) throw new Error("network interrupted");
      return fetchDefault(url, init);
    });
    window.history.replaceState(null, "", "/#/project?project=project_test&stage=delivery&tab=prototype");
    await act(async () => { render(<App />); });
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/prototype/generate/jobs/job_retained", expect.anything()));
    expect(window.localStorage.getItem("specpilot:prototype-generation:project_test")).toBe("job_retained");
  });

  it("settles a remotely cancelled generation and re-enables project actions", async () => {
    const fetchDefault = vi.mocked(fetch).getMockImplementation()!;
    let status = "running";
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith("/prototype/generate/active") || String(url).endsWith("/jobs/job_remote")) return { ok: true, json: async () => ({ job: { id: "job_remote", projectId: project.id, status, phase: status === "running" ? "prototype" : "cancelled", startedAt: new Date().toISOString(), updatedAt: new Date().toISOString() } }) } as Response;
      return fetchDefault(url, init);
    });
    window.history.replaceState(null, "", "/#/project?project=project_test&stage=delivery&tab=prototype");
    await act(async () => { render(<App />); });
    await screen.findByText("当前状态：生成中");
    status = "cancelled";
    await waitFor(() => expect(screen.getByText("当前状态：已停止")).toBeInTheDocument(), { timeout: 3500 });
    expect(screen.getByRole("button", { name: "重试本次配置" })).toBeEnabled();
    expect(window.localStorage.getItem("specpilot:prototype-generation:project_test")).toBeNull();
  });

  it("shows an ungenerated prototype without a fabricated version or legacy warning", async () => {
    const fetchDefault = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (url === "/api/projects/project_test/deliverables") return { ok: true, json: async () => ({ deliverables: [] }) } as Response;
      return fetchDefault(url, init);
    });
    window.history.replaceState(null, "", "/#/project?project=project_test&stage=delivery&tab=prototype");
    await act(async () => { render(<App />); });
    expect(await screen.findByRole("heading", { name: "尚未生成原型" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "进入原型生成准备" }));
    expect(await screen.findByRole("heading", { name: "先确认这次原型怎么生成" })).toBeInTheDocument();
    expect(screen.queryByText(/当前原型 · v1/)).not.toBeInTheDocument();
    expect(screen.queryByText(/当前历史版本只有原型结构说明/)).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "原型批准与实施基准" })).not.toBeInTheDocument();
  });

  it("keeps the empty prototype state focused while generation is active", async () => {
    const fetchDefault = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (url === "/api/projects/project_test/deliverables") return { ok: true, json: async () => ({ deliverables: [] }) } as Response;
      if (String(url).endsWith("/prototype/generate/active")) return { ok: true, json: async () => ({ job: { id: "job_active", projectId: project.id, status: "running", phase: "prototype", startedAt: "2026-09-02T00:00:00.000Z", updatedAt: "2026-09-02T00:00:10.000Z" } }) } as Response;
      if (String(url).endsWith("/jobs/job_active")) return { ok: true, json: async () => ({ job: { id: "job_active", projectId: project.id, status: "running", phase: "prototype", startedAt: "2026-09-02T00:00:00.000Z", updatedAt: "2026-09-02T00:00:10.000Z" } }) } as Response;
      return fetchDefault(url, init);
    });
    window.history.replaceState(null, "", "/#/project?project=project_test&stage=delivery&tab=prototype");
    await act(async () => { render(<App />); });
    expect(await screen.findByText("原型正在生成")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "进入原型生成准备" })).not.toBeInTheDocument();
  });

  it("keeps the missing-file explanation for an actual historical text prototype", async () => {
    const fetchDefault = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (url === "/api/projects/project_test/deliverables") return { ok: true, json: async () => ({ deliverables: [{ id: "prototype", title: "历史文字原型", version: 3, lines: ["旧结构"] }] }) } as Response;
      return fetchDefault(url, init);
    });
    window.history.replaceState(null, "", "/#/project?project=project_test&stage=delivery&tab=prototype");
    await act(async () => { render(<App />); });
    expect(await screen.findByText("当前原型 · v3")).toBeInTheDocument();
    expect(screen.getByText("当前历史版本只有原型结构说明，没有可运行文件。")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "尚未生成原型" })).not.toBeInTheDocument();
  });

  it("generates one prototype through the primary action and opens the delivery workspace", async () => {
    await renderApp();
    await openSavedUnderstanding();
    fireEvent.click(await screen.findByRole("button", { name: "进入原型生成准备" }));
    fireEvent.click(await screen.findByRole("button", { name: "生成一版原型" }));
    const navigation = await screen.findByRole("navigation", { name: "项目工作区导航" }, { timeout: 4000 });
    fireEvent.click(within(navigation).getByRole("button", { name: "项目概览" }));
    expect(await screen.findByRole("heading", { name: "原型待验收" })).toBeInTheDocument();
    expect(screen.getByText("5 项实施上下文已生成")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/prototype/generate/async", expect.objectContaining({ method: "POST", body: JSON.stringify({ variantCount: 1 }) }));
  });

  it("lets users stop a generation and retry the same configuration", async () => {
    const fetchDefault = vi.mocked(fetch).getMockImplementation()!;
    let currentStatus: "running" | "cancelled" | "completed" = "running";
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      const path = String(url);
      if (path === "/api/projects/project_test/prototype/generate/jobs/job_test" && init?.method === "GET") {
        const job = currentStatus === "running"
          ? { id: "job_test", projectId: "project_test", status: "running", phase: "prototype", startedAt: "2026-09-02T00:00:00.000Z", updatedAt: "2026-09-02T00:00:10.000Z" }
          : { id: "job_test", projectId: "project_test", status: currentStatus, phase: currentStatus, startedAt: "2026-09-02T00:00:00.000Z", updatedAt: "2026-09-02T00:00:10.000Z", error: currentStatus === "cancelled" ? { code: "PROTOTYPE_GENERATION_CANCELLED", message: "已停止原型生成，当前制品版本保持不变" } : undefined };
        return { ok: true, json: async () => ({ job }) } as unknown as Response;
      }
      if (path === "/api/projects/project_test/prototype/generate/jobs/job_test/cancel" && init?.method === "POST") {
        currentStatus = "cancelled";
        return { ok: true, json: async () => ({ job: { id: "job_test", projectId: "project_test", status: "cancelled", phase: "cancelled", startedAt: "2026-09-02T00:00:00.000Z", updatedAt: "2026-09-02T00:00:10.000Z", error: { code: "PROTOTYPE_GENERATION_CANCELLED", message: "已停止原型生成，当前制品版本保持不变" } } }) } as unknown as Response;
      }
      if (path === "/api/projects/project_test/prototype/generate/jobs/job_test/retry" && init?.method === "POST") {
        return { ok: true, json: async () => ({ job: { id: "job_retry", projectId: "project_test", status: "running", phase: "prototype", startedAt: "2026-09-02T00:00:00.000Z", updatedAt: "2026-09-02T00:01:00.000Z", retryOf: "job_test" } }) } as unknown as Response;
      }
      if (path === "/api/projects/project_test/prototype/generate/jobs/job_retry" && init?.method === "GET") {
        currentStatus = "completed";
        return { ok: true, json: async () => ({ job: { id: "job_retry", projectId: "project_test", status: "completed", phase: "completed", startedAt: "2026-09-02T00:00:00.000Z", updatedAt: "2026-09-02T00:01:00.000Z", retryOf: "job_test", result: prototypeGenerationResult } }) } as unknown as Response;
      }
      return fetchDefault(url, init);
    });
    await renderApp();
    await openSavedUnderstanding();
    fireEvent.click(await screen.findByRole("button", { name: "进入原型生成准备" }));
    fireEvent.click(await screen.findByRole("button", { name: /生成两个候选方案/ }));
    fireEvent.click(await screen.findByRole("button", { name: "停止生成" }));
    expect(await screen.findByText("原型生成已停止")).toBeInTheDocument();
    expect(screen.getByText("当前状态：已停止")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "修改配置" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "查看失败详情" }));
    expect(screen.getByRole("region", { name: "生成失败详情" })).toHaveTextContent("PROTOTYPE_GENERATION_CANCELLED");
    expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/prototype/generate/jobs/job_test/cancel", expect.objectContaining({ method: "POST" }));
    fireEvent.click(screen.getByRole("button", { name: "重试本次配置" }));
    const navigation = await screen.findByRole("navigation", { name: "项目工作区导航" }, { timeout: 4000 });
    fireEvent.click(within(navigation).getByRole("button", { name: /项目概览|交付总览/ }));
    expect(await screen.findByRole("heading", { name: "原型待验收" })).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/prototype/generate/jobs/job_test/retry", expect.objectContaining({ method: "POST" }));
  });

  it("combines a prototype starter, design system and asset pack into the real generation request", async () => {
    await renderApp();
    await openSavedUnderstanding();
    await screen.findByRole("heading", { name: "当前项目理解" });
    fireEvent.click(screen.getByRole("button", { name: "进入原型生成准备" }));
    const picker = await screen.findByRole("region", { name: "原型生成设置" });
    fireEvent.click(await screen.findByText("生成选项"));
    fireEvent.click(within(picker).getByText("益智答题界面").closest("button")!);
    fireEvent.click(within(picker).getByText("清晰后台主题").closest("button")!);
    fireEvent.click(within(picker).getByText("益智游戏资源包").closest("button")!);
    fireEvent.click(within(picker).getByRole("radio", { name: /主题表达/ }));
    changeControl(within(picker).getByLabelText("原型补充要求"), { target: { value: "突出答错反馈和重玩" } });
    fireEvent.click(within(picker).getByRole("button", { name: /生成两个候选方案/ }));
    fireEvent.click(await screen.findByRole("button", { name: "项目概览" }));
    await screen.findByRole("heading", { name: "原型待验收" });
    expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/prototype/generate/async", expect.objectContaining({ method: "POST", body: JSON.stringify({ variantCount: 2, visualMode: "expressive", starterId: "official_template_interactive", designSystem: { source: "official", id: "official_design_clear_dashboard" }, assetPackIds: ["official_asset_pack_puzzle"], request: "突出答错反馈和重玩" }) }));
    fireEvent.click(screen.getByRole("button", { name: "原型" }));
    expect(await screen.findByText("构图 · 主题表达构图")).toBeInTheDocument();
    expect(await screen.findByText("样板 · 益智答题界面")).toBeInTheDocument();
    expect(screen.getByText("资源包 · 益智游戏资源包")).toBeInTheDocument();
  });

  it("starts complete project implementation without approving each generated context item", async () => {
    await renderApp();
    await openSavedFixture();
    await screen.findByRole("heading", { name: "完整项目工作区" });
    expect(prototypeFixture.status).toBe("draft");
    expect(taskPackageFixture.status).toBe("draft");
    const conversation = screen.getByRole("region", { name: "项目对话时间线" });
    const options = within(conversation).getByText("其他实施方式").closest<HTMLElement>("[data-workbench-disclosure]")!;
    expect(options).not.toHaveAttribute("data-expanded");
    expect(within(options).getByLabelText("项目执行模式")).not.toBeVisible();
    fireEvent.click(within(conversation).getByText("其他实施方式"));
    changeControl(within(options).getByLabelText("完整项目技术目标"), { target: { value: "react" } });
    fireEvent.click(within(options).getByRole("button", { name: "探索创建待审阅任务" }));
    expect(await screen.findByRole("heading", { name: "项目执行" })).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/implementation/start", expect.objectContaining({ method: "POST", body: JSON.stringify({ implementationTarget: "react" }) }));
  });

  it("makes formal delivery an explicit execution mode", async () => {
    await renderApp();
    await openSavedFixture();
    await screen.findByRole("heading", { name: "完整项目工作区" });
    fireEvent.click(screen.getByText("其他实施方式"));
    changeControl(screen.getByLabelText("项目执行模式"), { target: { value: "delivery" } });
    changeControl(screen.getByLabelText("完整项目技术目标"), { target: { value: "react" } });
    fireEvent.click(screen.getByRole("button", { name: "启动正式交付" }));
    expect(await screen.findByRole("heading", { name: "项目执行" })).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/implementation/start", expect.objectContaining({ method: "POST", body: JSON.stringify({ implementationTarget: "react", implementationMode: "delivery" }) }));
  });

  it("keeps implementation choices while switching the artifact canvas", async () => {
    await openJourneyProject();
    fireEvent.click(screen.getByText("其他实施方式"));
    changeControl(screen.getByLabelText("完整项目技术目标"), { target: { value: "vue" } });
    changeControl(screen.getByLabelText("项目执行模式"), { target: { value: "delivery" } });
    fireEvent.click(screen.getByRole("button", { name: "原型" }));
    await screen.findByTitle(/可运行原型$/);
    expect(controlValue(screen.getByLabelText("完整项目技术目标"))).toBe("vue");
    fireEvent.click(screen.getByRole("button", { name: "项目概览" }));
    expect(controlValue(screen.getByLabelText("项目执行模式"))).toBe("delivery");
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => init?.method === "POST" && /implementation\/start|agent-tasks/.test(String(url)))).toBe(false);
  });

  it.each([
    { capabilities: ["ui"], outcome: "plan", approved: false, expected: "本次只整理方案" },
    { capabilities: ["library"], outcome: "plan", approved: false, expected: "本次只整理方案" },
    { capabilities: ["ui"], outcome: "prototype", approved: false, expected: "确认原型 v1" },
    { capabilities: ["ui"], outcome: "prototype", approved: true, expected: "原型已确认" }
  ])("keeps $capabilities / $outcome (approved=$approved) out of implementation", async ({ capabilities, outcome, approved, expected }) => {
    Object.assign(project.analysis, { deliveryProfile: { capabilities, outcome, outOfScope: [] } });
    passPrototypeValidation();
    if (approved) prototypeFixture.status = "approved";
    // Legacy task records must not change the user's current output goal.
    taskPackageFixture.status = "approved";
    await renderApp();
    await openSavedFixture();
    const conversation = await screen.findByRole("region", { name: "项目对话时间线" });
    const decision = within(conversation).getByLabelText("项目下一步");
    expect(decision).toHaveTextContent(expected);
    expect(within(decision).queryByRole("button", { name: "创建实施任务" })).not.toBeInTheDocument();
    expect(within(decision).queryByRole("button", { name: "批准进入实施" })).not.toBeInTheDocument();
    expect(screen.queryByText("其他实施方式")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("项目执行模式")).not.toBeInTheDocument();
  });

  it.each([false, true])("opens a proposal directly and expands only after an explicit action (stale link=%s)", async (staleLink) => {
    Object.assign(project.analysis, { deliveryProfile: { capabilities: ["ui"], outcome: "plan", planningDepth: "proposal", outOfScope: [] } });
    if (staleLink) window.history.replaceState(null, "", "/#/project?project=project_test&stage=delivery&tab=technical");
    if (staleLink) render(<App />);
    else await renderApp();
    if (!staleLink) {
      await openSavedFixture();
    }
    const expand = await screen.findByRole("button", { name: "展开技术与开发计划" });
    expect(screen.getByRole("group", { name: "当前方案操作" })).toContainElement(expand);
    await waitFor(() => expect(window.location.hash).toContain("tab=prd"));
    const download = await screen.findByRole("link", { name: "下载 .md" });
    expect(download).toHaveAttribute("href", "/api/projects/project_test/deliverables/prd/markdown?version=2");
    expect(screen.queryByRole("button", { name: "技术方案" })).not.toBeInTheDocument();
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => String(url).endsWith("/revisions") && init?.method === "POST")).toBe(false);
    fireEvent.click(expand);
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url, init]) => String(url).endsWith("/revisions") && init?.method === "POST" && JSON.parse(String(init.body)).expandPlan === true)).toBe(true));
  });

  it("keeps a headless acceptance fixture read-only even with an approved task", async () => {
    Object.assign(project.analysis, { deliveryProfile: { capabilities: ["library"], outOfScope: [] } });
    Object.assign(project, { role: "acceptance-fixture" });
    taskPackageFixture.status = "approved";
    try {
      await renderApp();
      await openSavedFixture();
      const conversation = await screen.findByRole("region", { name: "项目对话时间线" });
      const decision = within(conversation).getByLabelText("项目下一步");
      expect(decision).toHaveTextContent("验收样本已暂停");
      expect(within(decision).getByRole("button", { name: "查看方案" })).toBeInTheDocument();
      expect(within(decision).queryByRole("button", { name: "创建实施任务" })).not.toBeInTheDocument();
      expect(screen.queryByText("其他实施方式")).not.toBeInTheDocument();
    } finally { Reflect.deleteProperty(project, "role"); }
  });

  it("offers headless implementation without a frontend target or prototype prerequisite", async () => {
    Object.assign(project.analysis, { deliveryProfile: { capabilities: ["library"], outcome: "delivery", outOfScope: ["页面"] } });
    await renderApp();
    await openSavedFixture();
    const conversation = await screen.findByRole("region", { name: "项目对话时间线" });
    fireEvent.click(within(conversation).getByText("其他实施方式"));
    expect(within(conversation).queryByLabelText("完整项目技术目标")).not.toBeInTheDocument();
    fireEvent.click(within(conversation).getByRole("button", { name: "探索创建待审阅任务" }));
    expect(await screen.findByRole("heading", { name: "项目执行" })).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/implementation/start", expect.objectContaining({ method: "POST", body: JSON.stringify({ implementationTarget: "auto" }) }));
  });

  it("uses a conversation-first project workspace backed by real project records", async () => {
    await renderApp();
    await openSavedFixture();

    const projectNavigation = await screen.findByRole("navigation", { name: "项目工作区导航" });
    const documentsTrigger = within(projectNavigation).getByRole("button", { name: "项目文档" });
    expect(documentsTrigger).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(documentsTrigger);
    expect(documentsTrigger).toHaveAttribute("aria-expanded", "true");
    await waitFor(() => expect(within(projectNavigation).getByRole("menuitem", { name: /需求说明/ })).toBeVisible(), { timeout: 2500 });
    fireEvent.click(documentsTrigger);
    expect(documentsTrigger).toHaveAttribute("aria-expanded", "false");
    const conversation = screen.getByRole("region", { name: "项目对话时间线" });
    const artifactCanvas = screen.getByRole("region", { name: "真实制品区" });

    expect(within(projectNavigation).queryByText("项目对话")).not.toBeInTheDocument();
    expect(within(conversation).getByText("SpecPilot 已完成项目分析")).toBeInTheDocument();
    expect(within(conversation).getByText(revisionFixture.request)).toBeInTheDocument();
    expect(within(conversation).getByText("产品需求文档 v2")).toBeInTheDocument();
    expect(await within(conversation).findByText("执行中的任务")).toBeInTheDocument();
    expect(within(conversation).getByLabelText("继续修改项目")).toBeInTheDocument();
    fireEvent.click(within(projectNavigation).getByRole("button", { name: "项目概览" }));
    expect(within(artifactCanvas).getByRole("heading", { name: "原型待验收" })).toBeInTheDocument();
    expect(within(artifactCanvas).getByText("当前成果状态")).toBeInTheDocument();
    expect(within(artifactCanvas).queryByText("项目下一步")).not.toBeInTheDocument();
    expect(within(artifactCanvas).queryByText("下一步建议")).not.toBeInTheDocument();
    expect(within(artifactCanvas).queryByLabelText("项目执行模式")).not.toBeInTheDocument();
    expect(within(artifactCanvas).queryByRole("button", { name: "探索创建待审阅任务" })).not.toBeInTheDocument();
    fireEvent.click(within(artifactCanvas).getByText("查看项目进度与检查记录"));
    const projectTruth = await within(artifactCanvas).findByRole("region", { name: "项目事实" });
    expect(projectTruth).toBeInTheDocument();
    expect(within(projectTruth).getByText("项目目标")).toBeInTheDocument();
    expect(within(projectTruth).getByText("需求追溯")).toBeInTheDocument();
    const evaluationDisclosure = within(artifactCanvas).getByText("统一验收").closest<HTMLElement>("[data-workbench-disclosure]");
    expect(evaluationDisclosure).toHaveAttribute("data-expanded");

    fireEvent.click(within(conversation).getByRole("button", { name: "查看产品需求文档" }));
    expect(await within(artifactCanvas).findByRole("heading", { name: "产品需求文档" })).toBeInTheDocument();
  });

  it("guides prototype and task confirmation from the project conversation without starting work early", async () => {
    passPrototypeValidation();
    const fetchDefault = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith("/prototype/approve") && init?.method === "POST") return new Response(JSON.stringify({ ...prototypeFixture, status: "approved" }), { status: 200 });
      if (String(url).endsWith("/task/approve") && init?.method === "POST") return new Response(JSON.stringify({ ...taskPackageFixture, status: "approved" }), { status: 200 });
      return fetchDefault(url, init);
    });
    await renderApp();
    await openSavedFixture();
    const conversation = await screen.findByRole("region", { name: "项目对话时间线" });
    const decision = within(conversation).getByLabelText("项目下一步");
    expect(within(decision).getByText("确认原型 v1")).toBeInTheDocument();
    expect(within(decision).queryByRole("button", { name: "创建实施任务" })).not.toBeInTheDocument();
    expect(within(decision).getByRole("button", { name: "查看原型" })).toHaveClass("primary-button");
    expect(within(decision).getByRole("button", { name: "确认当前原型" })).toHaveClass("ghost-button");
    fireEvent.click(within(decision).getByRole("button", { name: "确认当前原型" }));
    expect(await within(decision).findByText("确认实施任务包 v1")).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalledWith("/api/projects/project_test/deliverables/task/agent-tasks", expect.anything());
    fireEvent.click(within(decision).getByRole("button", { name: "批准进入实施" }));
    expect(await within(decision).findByText("实施任务已确认")).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalledWith("/api/projects/project_test/deliverables/task/agent-tasks", expect.anything());
    fireEvent.click(within(decision).getByRole("button", { name: "创建实施任务" }));
    expect(await screen.findByRole("heading", { name: "项目执行" })).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/deliverables/task/agent-tasks", expect.objectContaining({ method: "POST", body: JSON.stringify({ implementationTarget: "auto" }) }));
  });

  it("keeps document version confirmation distinct from implementation approval", async () => {
    await renderApp();
    await openSavedFixture();
    const conversation = await screen.findByRole("region", { name: "项目对话时间线" });
    const decision = within(conversation).getByLabelText("项目下一步");
    expect(within(decision).getByText("先验收可运行原型")).toBeInTheDocument();
    expect(within(decision).queryByRole("button", { name: "确认当前原型" })).not.toBeInTheDocument();
    const navigation = await screen.findByRole("navigation", { name: "项目工作区导航" });
    fireEvent.click(within(navigation).getByText("项目文档"));
    fireEvent.click(within(navigation).getByText("需求说明"));
    expect(await screen.findByRole("button", { name: "确认文档版本" })).toBeInTheDocument();
    expect(screen.getByText(/仅表示你已确认当前文档版本/)).toBeInTheDocument();
  });

  it("reads new project documents by section while keeping older summaries available", async () => {
    const original = deliverableSet[0].lines;
    try {
      deliverableSet[0].lines = ["【目标与边界】项目面向管理员管理设备升级，同时明确首期不接入外部客户订单系统。", "【用户与权限】产品经理可提交发布草稿，管理员按产线范围批准，越权请求必须给出明确提示。"];
      await renderApp();
      await openSavedFixture();
      const navigation = await screen.findByRole("navigation", { name: "项目工作区导航" });
      fireEvent.click(within(navigation).getByText("项目文档"));
      fireEvent.click(within(navigation).getByText("需求说明"));
      expect(await screen.findByRole("heading", { name: "目标与边界" })).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "用户与权限" })).toBeInTheDocument();
      expect(screen.getByText(/项目面向管理员管理设备升级/)).toBeInTheDocument();
    } finally { deliverableSet[0].lines = original; }
  });

  it("adds readable project files in the conversation before asking the Agent to update deliverables", async () => {
    await renderApp();
    await openSavedFixture();
    const conversation = await screen.findByRole("region", { name: "项目对话时间线" });
    const input = within(conversation).getByLabelText("添加对话项目资料");
    expect(input).toHaveAttribute("accept", expect.stringContaining(".md"));
    expect(input).toHaveAttribute("accept", expect.stringContaining(".html"));
    expect(input).not.toHaveAttribute("accept", expect.stringContaining(".pdf"));

    fireEvent.click(within(conversation).getByRole("button", { name: "添加项目内容或操作" }));
    const menu = await screen.findByLabelText("项目消息操作");
    expect(within(menu).getAllByRole("button").map(item => item.textContent)).toEqual(["添加文件", "使用已有资源", "项目资料", "工具", "使用技能"]);
    const picker = vi.spyOn(input, "click");
    fireEvent.click(within(menu).getByRole("button", { name: "添加文件" }));
    expect(picker).toHaveBeenCalledOnce();
    picker.mockRestore();

    const file = new File(["# 新要求\n必须显示真实关卡进度。"], "game-rules.md", { type: "text/markdown" });
    fireEvent.change(input, { target: { files: [file] } });
    expect(await within(conversation).findByText("已加入项目 · game-rules.md")).toBeInTheDocument();
    expect(within(conversation).getByText("已接收 2 项项目资料")).toBeInTheDocument();

    changeControl(within(conversation).getByLabelText("继续修改项目"), { target: { value: "根据新增规则更新原型。" } });
    fireEvent.click(within(conversation).getByRole("button", { name: "发送项目消息" }));
    expect(await within(conversation).findByText("根据新增规则更新原型。")).toBeInTheDocument();

    const calls = vi.mocked(fetch).mock.calls;
    const uploadIndex = calls.findIndex(([url, init]) => url === "/api/projects/project_test/materials/upload" && init?.method === "POST");
    const revisionIndex = calls.findIndex(([url, init]) => url === "/api/projects/project_test/revisions" && init?.method === "POST");
    expect(uploadIndex).toBeGreaterThanOrEqual(0);
    expect(revisionIndex).toBeGreaterThan(uploadIndex);
    const uploadBody = calls[uploadIndex][1]!.body as FormData;
    expect(uploadBody.get("type")).toBe("document");
    expect(uploadBody.get("purpose")).toBe("constraint");
    expect(uploadBody.get("sourceKind")).toBe("document");
  });

  it("keeps unsupported binary files out of the conversation Agent context", async () => {
    await renderApp();
    await openSavedFixture();
    const conversation = await screen.findByRole("region", { name: "项目对话时间线" });
    const file = new File([new Uint8Array([1, 2, 3])], "brief.pdf", { type: "application/pdf" });
    fireEvent.change(within(conversation).getByLabelText("添加对话项目资料"), { target: { files: [file] } });
    expect(await within(conversation).findByRole("alert")).toHaveTextContent("这些文件还不能直接交给 Agent：brief.pdf");
    changeControl(within(conversation).getByLabelText("继续修改项目"), { target: { value: "根据这份资料更新原型。" } });
    expect(within(conversation).getByRole("button", { name: "发送项目消息" })).toBeDisabled();
    expect(vi.mocked(fetch).mock.calls.some(([url]) => url === "/api/projects/project_test/materials/upload")).toBe(false);
  });

  it("keeps library resources in the intake draft until the proposal is submitted", async () => {
    await renderApp();
    async function openPicker() {
      fireEvent.click(screen.getByRole("button", { name: "添加项目内容或操作" }));
      fireEvent.click(await screen.findByRole("button", { name: "使用已有资源" }));
      return screen.findByRole("region", { name: "项目资源选择器" });
    }
    const picker = await openPicker();
    const row = (await within(picker).findByText("益智游戏视觉方向.md")).closest("article")!;
    fireEvent.click(within(row).getByRole("button", { name: "选用" }));
    expect(await within(row).findByRole("button", { name: "已选" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "关闭使用已有资源" }));
    fireEvent.click(screen.getByRole("button", { name: "移除 益智游戏视觉方向.md" }));
    expect(screen.getByRole("button", { name: "发送需求" })).toBeDisabled();

    const next = await openPicker();
    fireEvent.click(within(next).getByRole("radio", { name: "内置素材" }));
    const asset = (await within(next).findByText("首页")).closest("article")!;
    fireEvent.click(within(asset).getByRole("button", { name: "选用" }));
    fireEvent.click(screen.getByRole("button", { name: "关闭使用已有资源" }));
    expect(screen.getByText("待随需求提交 · 1 份资料")).toBeInTheDocument();
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => (url === "/api/projects" || String(url).endsWith("/link")) && init?.method === "POST")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "发送需求" }));
    await screen.findByRole("heading", { name: "首版设计" });
    const request = vi.mocked(fetch).mock.calls.find(([url, init]) => url === "/api/projects" && init?.method === "POST");
    expect(JSON.parse(String(request?.[1]?.body))).toMatchObject({ resources: [{ kind: "official", id: "official_icon_home" }], materials: [] });
  });

  it("links an existing workspace material from the conversation before updating deliverables", async () => {
    await renderApp();
    await openSavedFixture();
    const conversation = await screen.findByRole("region", { name: "项目对话时间线" });
    fireEvent.click(within(conversation).getByRole("button", { name: "添加项目内容或操作" }));
    fireEvent.click(await screen.findByRole("button", { name: "使用已有资源" }));
    const picker = await screen.findByRole("region", { name: "项目资源选择器" });
    const materialRow = (await within(picker).findByText("益智游戏视觉方向.md")).closest("article")!;
    fireEvent.click(within(materialRow).getByRole("button", { name: "加入项目" }));
    expect(await within(conversation).findByText("已将「益智游戏视觉方向.md」加入项目上下文，发送修改要求后 Agent 会使用它。")).toBeInTheDocument();
    expect(within(materialRow).getByRole("button", { name: "已加入" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "关闭使用已有资源" }));
    changeControl(within(conversation).getByLabelText("继续修改项目"), { target: { value: "使用新增视觉方向调整原型。" } });
    fireEvent.click(within(conversation).getByRole("button", { name: "发送项目消息" }));
    expect(await within(conversation).findByText("使用新增视觉方向调整原型。")).toBeInTheDocument();

    const calls = vi.mocked(fetch).mock.calls;
    const linkIndex = calls.findIndex(([url, init]) => url === "/api/projects/project_test/materials/workspace_note/link" && init?.method === "POST");
    const revisionIndex = calls.findIndex(([url, init]) => url === "/api/projects/project_test/revisions" && init?.method === "POST");
    expect(linkIndex).toBeGreaterThanOrEqual(0);
    expect(revisionIndex).toBeGreaterThan(linkIndex);
    expect(JSON.parse(String(calls[linkIndex][1]!.body))).toEqual({ purpose: "reference" });
  });

  it("links a built-in asset from the conversation with its real file selection", async () => {
    await renderApp();
    await openSavedFixture();
    const conversation = await screen.findByRole("region", { name: "项目对话时间线" });
    fireEvent.click(within(conversation).getByRole("button", { name: "添加项目内容或操作" }));
    fireEvent.click(await screen.findByRole("button", { name: "使用已有资源" }));
    const picker = await screen.findByRole("region", { name: "项目资源选择器" });
    fireEvent.click(within(picker).getByRole("radio", { name: "内置素材" }));
    const iconRow = (await within(picker).findByText("首页")).closest("article")!;
    fireEvent.click(within(iconRow).getByRole("button", { name: "加入项目" }));
    expect(await within(conversation).findByText("已将「首页」加入项目上下文，发送修改要求后 Agent 会使用它。")).toBeInTheDocument();
    const call = vi.mocked(fetch).mock.calls.find(([url]) => url === "/api/projects/project_test/official-materials/official_icon_home/link")!;
    expect(JSON.parse(String(call[1]!.body))).toEqual({ purpose: "asset", filePaths: ["icon.svg"] });
  });

  it("shows only published design systems and applies one from the conversation", async () => {
    designSystemFixtures = [{ ...structuredClone(generatedDesignSystem), status: "published" }, { ...structuredClone(generatedDesignSystem), id: "design_system_draft", name: "未发布体系", status: "draft" }];
    await renderApp();
    await openSavedFixture();
    const conversation = await screen.findByRole("region", { name: "项目对话时间线" });
    fireEvent.click(within(conversation).getByRole("button", { name: "添加项目内容或操作" }));
    fireEvent.click(await screen.findByRole("button", { name: "使用已有资源" }));
    const picker = await screen.findByRole("region", { name: "项目资源选择器" });
    fireEvent.click(within(picker).getByRole("radio", { name: "设计体系" }));
    expect(await within(picker).findByText("Puzzle Focus")).toBeInTheDocument();
    expect(within(picker).queryByText("未发布体系")).not.toBeInTheDocument();
    const systemRow = within(picker).getByText("Puzzle Focus").closest("article")!;
    fireEvent.click(within(systemRow).getByRole("button", { name: "加入项目" }));
    expect(await within(conversation).findByText("已将「Puzzle Focus」加入项目上下文，发送修改要求后 Agent 会使用它。")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/design-systems/design_system_test/link", expect.objectContaining({ method: "POST" }));
  });

  it("keeps technical records out of the project conversation while retaining review decisions", async () => {
    const doneTask = agentStateFixture.tasks.find((task) => task.id === "task_done")!;
    doneTask.changes = [{ path: "app.ts", type: "modified", binary: false, diff: "@@ -1 +1 @@", review: "pending" }];
    doneTask.validations = [{ kind: "test", command: "pnpm test", status: "passed", output: ["passed"] }];
    projectReviewFixture = { projectId: "project_test", checks: { "项目目标和用户范围": true }, status: "pending", updatedAt: "2026-09-01T03:00:00.000Z" };
    await renderApp();
    await openSavedFixture();
    const conversation = await screen.findByRole("region", { name: "项目对话时间线" });

    expect(await within(conversation).findByText("项目检查已更新")).toBeInTheDocument();
    expect(within(conversation).queryByText("验证已完成")).toBeNull();
    expect(within(conversation).queryByRole("button", { name: "查看app.ts Diff" })).toBeNull();
    expect(within(conversation).queryByText("文件变更待审阅 · app.ts")).toBeNull();
  });

  it("keeps the project workspace in sync with Agent SSE state updates", async () => {
    taskPackageFixture.status = "approved";
    taskPackageFixture.executionStatus = "running";
    taskPackageFixture.linkedTaskIds = ["task_done"];
    const runningTask = agentStateFixture.tasks.find((task) => task.id === "task_done")!;
    runningTask.status = "running";
    runningTask.progress = 50;
    class TestEventSource {
      onmessage?: (event: MessageEvent) => void;
      onerror?: () => void;
      constructor() { latestEventSource = this; }
      close() {}
    }
    vi.stubGlobal("EventSource", TestEventSource);
    await renderApp();
    await openSavedFixture();
    const artifactCanvas = await screen.findByRole("region", { name: "真实制品区" });
    expect(within(artifactCanvas).getByRole("heading", { name: "Agent 正在持续实现项目" })).toBeInTheDocument();

    const nextState = structuredClone(agentStateFixture);
    nextState.tasks.find((task) => task.id === "task_done")!.status = "done";
    nextState.tasks.find((task) => task.id === "task_done")!.progress = 100;
    act(() => latestEventSource?.onmessage?.({ data: JSON.stringify(nextState) } as MessageEvent));
    expect(await within(artifactCanvas).findByRole("heading", { name: "实现任务已完成，验证待处理" })).toBeInTheDocument();
    const conversation = screen.getByRole("region", { name: "项目对话时间线" });
    expect(within(conversation).getByText("已完成 · 已完成")).toBeInTheDocument();
    vi.stubGlobal("EventSource", undefined);
  });

  it("keeps a manually selected task while realtime status changes", async () => {
    class TestEventSource {
      onmessage?: (event: MessageEvent) => void;
      onerror?: () => void;
      constructor() { latestEventSource = this; }
      close() {}
    }
    vi.stubGlobal("EventSource", TestEventSource);
    await renderApp();
    await openSavedFixture();
    await screen.findByRole("heading", { name: "完整项目工作区" });
    await openProjectOverviewAction("agent");
    await openExecutionRecord("tasks");
    await screen.findByRole("heading", { name: "项目执行" });
    const manuallySelectedTask = screen.getByRole("button", { name: /完成任务/ });
    fireEvent.click(manuallySelectedTask);
    const nextState = structuredClone(agentStateFixture);
    nextState.tasks.find((task) => task.id === "task_running")!.progress = 60;
    act(() => latestEventSource?.onmessage?.({ data: JSON.stringify(nextState) } as MessageEvent));
    expect(manuallySelectedTask).toHaveClass("selected");
    expect(screen.getAllByText("已完成").length).toBeGreaterThan(0);
    vi.stubGlobal("EventSource", undefined);
  });

  it("loads older task pages and keeps them visible across realtime updates", async () => {
    const originalTasks = structuredClone(agentStateFixture.tasks);
    class TestEventSource {
      onmessage?: (event: MessageEvent) => void;
      onerror?: () => void;
      constructor() { latestEventSource = this; }
      close() {}
    }
    vi.stubGlobal("EventSource", TestEventSource);
    agentStateFixture.tasks = Array.from({ length: 25 }, (_, index) => ({ id: `task_page_${index + 1}`, title: `分页任务 ${index + 1}`, agent: "Codex", status: "done" as const, progress: 100, detail: "已完成" }));
    try {
      await renderApp();
      await openSavedFixture();
      await screen.findByRole("heading", { name: "完整项目工作区" });
      await openProjectOverviewAction("agent");
      await screen.findByRole("heading", { name: "项目执行" });
      await openExecutionRecord("tasks");

      expect(screen.getByText("已加载 20 / 25 个任务")).toBeInTheDocument();
      expect(screen.queryByText("分页任务 25")).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "加载更早任务" }));
      expect(await screen.findByText("分页任务 25")).toBeInTheDocument();
      expect(screen.getByText("已加载 25 / 25 个任务")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "加载更早任务" })).not.toBeInTheDocument();

      act(() => latestEventSource?.onmessage?.({ data: JSON.stringify(agentWindowFixture()) } as MessageEvent));
      expect(screen.getByText("分页任务 25")).toBeInTheDocument();
      expect(screen.getByText("已加载 25 / 25 个任务")).toBeInTheDocument();
    } finally {
      agentStateFixture.tasks = originalTasks;
      vi.stubGlobal("EventSource", undefined);
    }
  });

  it("finds historical tasks through server status filters and title search", async () => {
    const originalTasks = structuredClone(agentStateFixture.tasks);
    agentStateFixture.tasks = [
      ...Array.from({ length: 24 }, (_, index) => ({ id: `task_recent_${index + 1}`, title: `常规完成任务 ${index + 1}`, agent: "Codex", status: "done" as const, progress: 100, detail: "已完成" })),
      { id: "task_historical_failure", title: "历史数据库迁移修复", agent: "Codex", status: "failed" as const, progress: 40, detail: "需要处理" }
    ];
    try {
      await renderApp();
      await openSavedFixture();
      await screen.findByRole("heading", { name: "完整项目工作区" });
      await openProjectOverviewAction("agent");
      await screen.findByRole("heading", { name: "项目执行" });
      await openExecutionRecord("tasks");

      expect(screen.queryByText("历史数据库迁移修复")).not.toBeInTheDocument();
      const filters = screen.getByRole("combobox", { name: "任务状态筛选" });
      changeControl(filters, { target: { value: "attention" } });
      expect((await screen.findAllByText("历史数据库迁移修复")).length).toBeGreaterThan(0);
      expect(screen.getByText("已加载 1 / 1 个匹配任务")).toBeInTheDocument();

      changeControl(filters, { target: { value: "all" } });
      expect(await screen.findByText("已加载 20 / 25 个任务")).toBeInTheDocument();
      changeControl(screen.getByRole("textbox", { name: "搜索任务标题" }), { target: { value: "数据库迁移" } });
      expect(await screen.findByText("已加载 1 / 1 个匹配任务")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /历史数据库迁移修复/ })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "清除任务搜索" }));
      expect(await screen.findByText("已加载 20 / 25 个任务")).toBeInTheDocument();
    } finally {
      agentStateFixture.tasks = originalTasks;
    }
  });

  it("shows a real completion state when the approved task package has finished", async () => {
    taskPackageFixture.status = "approved";
    taskPackageFixture.executionStatus = "completed";
    taskPackageFixture.linkedTaskIds = ["task_done"];
    readinessFixture = { ...readinessFixture, workspace: { path: "/tmp", status: "populated", fileCount: 3, message: "检测到 3 个项目文件" } };
    workspacePreviewFixture = { available: true, entryPath: "index.html", reason: "工作区静态入口可运行" };
    await renderApp();
    await openSavedFixture();
    const artifactCanvas = await screen.findByRole("region", { name: "真实制品区" });
    expect(within(artifactCanvas).getByRole("heading", { name: "实现任务已完成，验证待处理" })).toBeInTheDocument();
    expect(within(artifactCanvas).getByText("实施任务已经完成，最终结果还没有确认。")).toBeInTheDocument();
    const conversation = screen.getByRole("region", { name: "项目对话时间线" });
    expect(await within(conversation).findByRole("button", { name: "查看关联任务" })).toBeInTheDocument();
    expect(within(artifactCanvas).queryByRole("button", { name: "查看关联任务" })).not.toBeInTheDocument();
    expect(within(conversation).queryByText("其他实施方式")).not.toBeInTheDocument();
    expect(await within(artifactCanvas).findByRole("link", { name: "运行工作区页面" })).toHaveAttribute("href", "/api/projects/project_test/workspace-preview/files/index.html");
  });

  it("does not claim the final workspace is runnable when no static entry exists", async () => {
    taskPackageFixture.status = "approved";
    taskPackageFixture.executionStatus = "completed";
    taskPackageFixture.linkedTaskIds = ["task_done"];
    readinessFixture = { ...readinessFixture, workspace: { path: "/tmp", status: "populated", fileCount: 8, message: "检测到 8 个项目文件" } };
    workspacePreviewFixture = { available: false, reason: "工作区入口仍引用 TSX、JSX、Vue 或 Svelte 源码，请先完成项目构建" };
    await renderApp();
    await openSavedFixture();
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/workspace-preview", expect.objectContaining({ method: "GET" })));
    const artifactCanvas = screen.getByRole("region", { name: "真实制品区" });
    expect(within(artifactCanvas).queryByRole("link", { name: "运行工作区页面" })).not.toBeInTheDocument();
    expect(await within(artifactCanvas).findByText("工作区入口仍引用 TSX、JSX、Vue 或 Svelte 源码，请先完成项目构建")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "查看关联任务" }));
    expect(await screen.findByRole("tab", { name: /^任务/, selected: true })).toBeInTheDocument();
    expect(window.location.hash).toContain("tab=tasks");
    expect(screen.queryByRole("tab", { name: /运行与验证|文件与变更|日志/ })).toBeNull();
  });

  it("shows real deliverable review controls and handoff exports", async () => {
    await renderApp();
    await openSavedUnderstanding();
    fireEvent.click(await screen.findByRole("button", { name: "进入原型生成准备" }));
    fireEvent.click(await screen.findByRole("button", { name: /生成两个候选方案/ }));
    const projectNavigation = await screen.findByRole("navigation", { name: "项目工作区导航" });
    fireEvent.click(within(projectNavigation).getByText("项目文档"));
    expect(within(projectNavigation).getByText("技术方案")).toBeInTheDocument();
    expect(within(projectNavigation).getByText("开发任务")).toBeInTheDocument();
    fireEvent.click(within(projectNavigation).getByText("技术方案"));
    expect(await screen.findByRole("heading", { name: "技术实现方案" })).toBeInTheDocument();
    fireEvent.click(within(projectNavigation).getByText("项目文档"));
    fireEvent.click(within(projectNavigation).getByText("开发任务"));
    expect(await screen.findByRole("heading", { name: "Agent 任务包" })).toBeInTheDocument();
    fireEvent.click(within(projectNavigation).getByText("项目文档"));
    fireEvent.click(within(projectNavigation).getByText("需求说明"));
    expect(within(document.querySelector(".deliverable-review-panel")!).getByText("版本记录")).toBeInTheDocument();
    expect(screen.getByText("评审记录")).toBeInTheDocument();
    const reviewOpinion = screen.getByLabelText("产品需求文档评审意见");
    expect(reviewOpinion).toBeInTheDocument();
    expect(screen.queryByLabelText("产品需求文档退回原因")).not.toBeInTheDocument();
    changeControl(reviewOpinion, { target: { value: "缺少失败状态和验收边界" } });
    fireEvent.click(screen.getByRole("button", { name: "退回修改" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/deliverables/prd/request-changes", expect.objectContaining({ method: "POST", body: JSON.stringify({ reason: "缺少失败状态和验收边界" }) })));
    expect(await screen.findByText(/退回原因：缺少失败状态和验收边界/)).toBeInTheDocument();
    expect(within(projectNavigation).queryByLabelText("更多项目操作")).not.toBeInTheDocument();
    expect(within(projectNavigation).queryByRole("button", { name: "项目设置" })).not.toBeInTheDocument();
    expect(within(projectNavigation).queryByRole("link", { name: /Markdown|HTML|JSON/ })).not.toBeInTheDocument();
    fireEvent.click(within(projectNavigation).getByRole("button", { name: "导出项目" }));
    // rc-dialog uses a fixed title ID in jsdom, where another modal is retained during its exit animation.
    const exportDialog = (await screen.findByRole("heading", { name: "导出交付包" })).closest<HTMLElement>('[role="dialog"]')!;
    expect(within(exportDialog).getAllByRole("link")).toHaveLength(3);
    expect(within(exportDialog).getByRole("link", { name: "继续编辑 Markdown" })).toHaveAttribute("href", "/api/projects/project_test/export?format=markdown");
    expect(within(exportDialog).getByRole("link", { name: "离线阅读 HTML" })).toHaveAttribute("href", "/api/projects/project_test/export?format=html");
    expect(within(exportDialog).getByRole("link", { name: "程序读取 JSON" })).toHaveAttribute("href", "/api/projects/project_test/export?format=json");
  });

  it("keeps project library and settings as low-noise secondary navigation", async () => {
    await renderApp();
    const navigation = openMainNavigation();
    fireEvent.click(within(navigation).getByRole("menuitem", { name: "项目库" }));
    expect(screen.getByRole("heading", { name: "项目库" })).toBeInTheDocument();
    expect(document.querySelector(".project-progress")).not.toBeInTheDocument();
    fireEvent.click(within(navigation).getByRole("button", { name: "设置" }));
    expect(await screen.findByRole("heading", { name: "配置工作台。" })).toBeInTheDocument();
    fireEvent.click(screen.getByText("数据与迁移"));
    expect(screen.getByText("数据与迁移")).toBeInTheDocument();
    expect(screen.getByText("状态正常")).toBeInTheDocument();
    expect(screen.getByText("上一份有效备份").nextSibling).toHaveTextContent("可用");
    expect(screen.getByRole("link", { name: "导出资源包" })).toHaveAttribute("href", "/api/workspace/backup");
    expect(screen.getByText("我的素材、历史版本、设计体系、原型样板和交付流程模板")).toBeInTheDocument();
  });

  it("keeps integrations focused on MCP without duplicate execution-settings shortcuts", async () => {
    await renderApp();
    fireEvent.click(within(openMainNavigation()).getByRole("button", { name: "设置" }));
    await screen.findByRole("button", { name: "保存配置" });
    fireEvent.click(screen.getByRole("menuitem", { name: /集成与工具/ }));
    expect(await screen.findByText("MCP 服务")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "添加服务" })).toBeInTheDocument();
    expect(screen.queryByText("本地运行能力")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /管理 CLI|执行配置/ })).not.toBeInTheDocument();
    expect(screen.queryByText("CLI、浏览器和外部能力")).not.toBeInTheDocument();
    expect(screen.queryByText("外部 IDE · Antigravity / Cursor / Claude")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "生成 MCP 配置" })).not.toBeInTheDocument();
    expect(screen.getByText(/这里的配置不会自动同步到 Codex/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: /执行与模型/ }));
    expect(await screen.findByRole("button", { name: "保存配置" })).toBeInTheDocument();
    expect(screen.getByLabelText("默认测试命令")).toBeInTheDocument();
  });

  it("preserves the home draft across navigation without treating home as new project", async () => {
    await renderApp();
    changeControl(screen.getByLabelText("项目需求输入"), { target: { value: "尚未提交的需求" } });
    const nav = within(openMainNavigation());
    fireEvent.click(nav.getByRole("button", { name: "设置" }));
    await screen.findByRole("button", { name: "保存配置" });
    await act(async () => { fireEvent.click(nav.getByRole("menuitem", { name: "工作台" })); });
    expect(controlValue(screen.getByLabelText("项目需求输入"))).toBe("尚未提交的需求");
    expect(window.location.hash).toBe("#/home");
  });

  it("preserves settings draft and section on remount and closes to its caller", async () => {
    await renderApp();
    const nav = within(openMainNavigation());
    fireEvent.click(nav.getByRole("menuitem", { name: "项目库" }));
    fireEvent.click(nav.getByRole("button", { name: "设置" }));
    await screen.findByRole("button", { name: "保存配置" });
    changeControl(screen.getByLabelText("默认测试命令"), { target: { value: "pnpm test:pending" } });
    fireEvent.click(screen.getByRole("menuitem", { name: /数据与迁移/ }));
    fireEvent.click(screen.getByRole("button", { name: "关闭设置" }));
    expect(screen.getByRole("heading", { name: "项目库" })).toBeInTheDocument();
    fireEvent.click(nav.getByRole("button", { name: "设置" }));
    expect(await screen.findByRole("heading", { name: "工作区数据" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: /执行与模型/ }));
    expect(controlValue(screen.getByLabelText("默认测试命令"))).toBe("pnpm test:pending");
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await screen.findByText("设置已保存");
    const savedEvent = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(savedEvent);
    expect(savedEvent.defaultPrevented).toBe(false);
  });

  it("ignores late project navigation responses after leaving the initiating page", async () => {
    await renderApp();
    const originalFetch = vi.mocked(fetch).getMockImplementation()!;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (input === "/api/projects/project_test/deliverables" && init?.method === "GET") await pending;
      return originalFetch(input, init);
    });
    await openSavedFixture();
    expect(screen.getByRole("status")).toHaveTextContent("正在打开");
    fireEvent.click(within(openMainNavigation()).getByRole("button", { name: "设置" }));
    await screen.findByRole("button", { name: "保存配置" });
    await act(async () => { release(); await pending; });
    expect(screen.getByRole("heading", { name: "配置工作台。" })).toBeInTheDocument();
    expect(window.location.hash).toContain("#/settings");
    expect(screen.queryByRole("heading", { name: "完整项目工作区" })).not.toBeInTheDocument();
  });

  it("restores project deep links and history-selected artifact views", async () => {
    window.history.replaceState(null, "", "#/project?project=project_test&stage=delivery&tab=changes");
    render(<App />);
    await screen.findByRole("heading", { name: "完整项目工作区" });
    expect(document.querySelector(".change-history")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "项目概览" }));
    expect(window.location.hash).toContain("tab=overview");
    await act(async () => {
      window.history.replaceState(null, "", "#/project?project=project_test&stage=delivery&tab=changes");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(document.querySelector(".change-history")).toBeInTheDocument();
    expect(window.location.hash).toContain("tab=changes");
  });

  it("migrates a saved file review to an inline decision with the diff closed", async () => {
    const task = agentStateFixture.tasks.find((item) => item.id === "task_review")!;
    const secondPath = "src/界面 + 资料.tsx";
    task.changes = [
      { path: "src/first.ts", type: "modified", diff: "first change", binary: false, review: "pending" },
      { path: secondPath, type: "added", diff: "selected change", binary: false, review: "pending" }
    ];
    const entry = "#/agent?project=project_test&tab=files&task=task_review&file=src%2Ffirst.ts";
    window.history.replaceState(null, "", entry);
    const rendered = render(<App />);
    expect(await screen.findByRole("region", {name:"确认本次修改"})).toBeVisible();
    expect(window.location.hash).toContain("tab=tasks&task=task_review&file=src%2Ffirst.ts");
    expect(screen.queryByText("first change")).toBeNull();
    fireEvent.click(screen.getByRole("button", {name:"核对代码差异"}));
    expect(await screen.findByText("first change")).toBeVisible();
    rendered.unmount();
    render(<App />);
    expect(await screen.findByRole("region", {name:"确认本次修改"})).toBeVisible();
    expect(screen.queryByText("first change")).toBeNull();
  });

  it("normalizes execution links in place and returns to the unscoped chooser", async () => {
    const chooser = "#/agent";
    window.history.replaceState(null, "", chooser);
    window.history.pushState(null, "", "#/agent?tab=logs&project=project_test&file=orphan.ts");
    const length = window.history.length;
    render(<App />);
    expect(await screen.findByRole("region", { name: "执行概况" })).toBeVisible();
    expect(screen.getByRole("button", { name: "← 返回完整项目" })).toBeVisible();
    await waitFor(() => expect(window.location.hash).toBe("#/agent?project=project_test&tab=overview"));
    expect(window.history.length).toBe(length);
    await act(async () => {
      window.history.back();
      await new Promise<void>((resolve) => window.addEventListener("popstate", () => resolve(), { once: true }));
    });
    expect(await screen.findByRole("heading", { name: "选择执行项目" })).toBeVisible();
    expect(window.location.hash).toBe(chooser);
  });

  it("preserves resource search when navigating away and back", async () => {
    await renderApp();
    openSidebarResource("模板库");
    const search = await screen.findByLabelText("搜索官方原型模板");
    changeControl(search, { target: { value: "SaaS" } });
    fireEvent.click(within(openMainNavigation()).getByRole("menuitem", { name: "工作台" }));
    openSidebarResource("模板库");
    expect(controlValue(await screen.findByLabelText("搜索官方原型模板"))).toBe("SaaS");
  });

  it("returns missing project deep links to the library with a visible error", async () => {
    window.history.replaceState(null, "", "#/project?project=deleted&stage=delivery");
    render(<App />);
    expect(await screen.findByRole("heading", { name: "项目库" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeInTheDocument();
    await waitFor(() => expect(window.location.hash).toBe("#/projects"));
  });

  it("does not overwrite newer settings edits when a pending save completes", async () => {
    await renderApp();
    fireEvent.click(within(openMainNavigation()).getByRole("button", { name: "设置" }));
    await screen.findByRole("button", { name: "保存配置" });
    const originalFetch = vi.mocked(fetch).getMockImplementation()!;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (input === "/api/settings" && init?.method === "PUT") await pending;
      return originalFetch(input, init);
    });
    changeControl(screen.getByLabelText("默认测试命令"), { target: { value: "pnpm test:submitted" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    changeControl(screen.getByLabelText("默认测试命令"), { target: { value: "pnpm test:newer" } });
    await act(async () => { release(); await pending; });
    expect(controlValue(screen.getByLabelText("默认测试命令"))).toBe("pnpm test:newer");
    fireEvent.click(within(openMainNavigation()).getByRole("menuitem", { name: "项目库" }));
    fireEvent.click(within(openMainNavigation()).getByRole("button", { name: "设置" }));
    expect(controlValue(await screen.findByLabelText("默认测试命令"))).toBe("pnpm test:newer");
  });

  it("keeps a settings action slot and resets only content scroll when switching sections", async () => {
    await renderApp();
    fireEvent.click(within(openMainNavigation()).getByRole("button", { name: "设置" }));
    await screen.findByRole("button", { name: "保存配置" });
    const content = document.querySelector<HTMLDivElement>(".settings-view-content")!;
    const footer = document.querySelector(".settings-save");
    const categories = screen.getByRole("navigation", { name: "设置分类" });
    changeControl(screen.getByLabelText("默认测试命令"), { target: { value: "pnpm test:pending" } });
    content.scrollTop = 300;
    fireEvent.click(within(categories).getByRole("menuitem", { name: /规则与记忆/ }));
    expect(content.scrollTop).toBe(0);
    expect(document.querySelector(".settings-save")).toBe(footer);
    expect(screen.queryByRole("button", { name: "保存配置" })).not.toBeInTheDocument();
    content.scrollTop = 100;
    fireEvent.click(within(categories).getByRole("menuitem", { name: /执行与模型/ }));
    expect(content.scrollTop).toBe(0);
    expect(document.querySelector(".settings-save")).toBe(footer);
    expect(screen.getByRole("button", { name: "保存配置" })).toBeInTheDocument();
    expect(controlValue(screen.getByLabelText("默认测试命令"))).toBe("pnpm test:pending");
  });

  it("opens each design resource from a single settings row", async () => {
    const onOpenResources = vi.fn();
    render(<SettingsPageV2 onOpenResources={onOpenResources} />);
    await screen.findByRole("button", { name: "保存配置" });
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: /技能与设计体系/ })); });
    const resources = screen.getByRole("region", { name: "设计资源" });
    expect(within(resources).getAllByRole("button")).toHaveLength(3);
    for (const [name, target] of [["查看模板", "templates"], ["查看体系", "design-systems"], ["查看素材", "materials"]]) {
      fireEvent.click(within(resources).getByRole("button", { name }));
      expect(onOpenResources).toHaveBeenLastCalledWith(target);
    }
    expect(within(resources).queryByText("项目生成的视觉与结构基座")).not.toBeInTheDocument();
  });

  it("focuses execution settings on enabled agents and keeps other agents editable", async () => {
    readinessFixture.providers.push({ id: "claude", name: "Claude Code", enabled: false, available: true, diagnostics: [] });
    const originalFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const response = await originalFetch(input, init);
      if (input === "/api/settings" && init?.method !== "PUT") {
        const settings = await response.json();
        return { ...response, json: async () => ({ ...settings, agentProfiles: [...settings.agentProfiles, { id: "claude", name: "Claude Code", kind: "cli", enabled: false, command: "claude", capabilities: ["analysis", "planning", "implementation", "testing"] }] }) } as Response;
      }
      return response;
    });
    await renderApp();
    fireEvent.click(within(openMainNavigation()).getByRole("button", { name: "设置" }));
    await screen.findByText("当前 Agent");
    expect(screen.getByRole("button", { name: "测试 Codex" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "测试 Claude Code" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /管理其他 Agent/ }));
    const claude = screen.getByText("Claude Code").closest("article")!;
    fireEvent.click(within(claude).getByRole("checkbox"));
    expect(within(claude).getByRole("checkbox")).toBeChecked();
    expect(within(claude).getByRole("button", { name: "测试 Claude Code" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await screen.findByText("设置已保存");
    const put = [...vi.mocked(fetch).mock.calls].reverse().find(([input, init]) => input === "/api/settings" && init?.method === "PUT")!;
    expect(JSON.parse(String(put[1]?.body)).agentProfiles.find((profile: AgentProfile) => profile.id === "claude").enabled).toBe(true);
  });

  it("keeps the environment diagnostics visible below the agent without a disclosure", async () => {
    await renderApp();
    fireEvent.click(within(openMainNavigation()).getByRole("button", { name: "设置" }));
    const agent = await screen.findByText("当前 Agent");
    const diagnostics = await screen.findByRole("region", { name: "运行环境" });
    expect(diagnostics.closest("[data-workbench-disclosure]")).toBeNull();
    expect(within(diagnostics).getByRole("heading", { name: "运行环境" })).toBeVisible();
    expect(within(diagnostics).getByRole("button", { name: "重新检查" })).toBeVisible();
    expect(agent.compareDocumentPosition(diagnostics) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("lets an unavailable enabled CLI be disabled without showing it as ready", async () => {
    readinessFixture.status = "provider-unavailable";
    const codex = readinessFixture.providers.find((provider) => provider.id === "codex")!;
    codex.available = false;
    codex.reason = "命令未找到";
    await renderApp();
    fireEvent.click(within(openMainNavigation()).getByRole("button", { name: "设置" }));
    const test = await screen.findByRole("button", { name: "测试 Codex" });
    const card = test.closest("article")!;
    expect(test).toBeDisabled();
    expect(within(card).getByText("未就绪")).toBeInTheDocument();
    const enabled = within(card).getByRole("checkbox");
    expect(enabled).toBeChecked();
    fireEvent.click(enabled);
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await screen.findByText("设置已保存");
    const put = [...vi.mocked(fetch).mock.calls].reverse().find(([input, init]) => input === "/api/settings" && init?.method === "PUT")!;
    expect(JSON.parse(String(put[1]?.body)).agentProfiles.find((profile: AgentProfile) => profile.id === "codex").enabled).toBe(false);
  });

  it("shows the exact startup recovery command and refreshes the diagnostics", async () => {
    startupCheckFixture = { version: 1, status: "attention", checks: [{ id: "client-build", label: "客户端构建", status: "passed", detail: "已找到 dist/index.html。" }, { id: "state-directory", label: "状态目录", status: "passed", detail: "状态目录可用。" }, { id: "browser-runtime", label: "浏览器验收", status: "attention", detail: "Playwright 已安装，但 Chromium 浏览器文件尚未准备。", action: "pnpm exec playwright install chromium" }] };
    await renderApp();
    fireEvent.click(within(openMainNavigation()).getByRole("button", { name: "设置" }));
    const panel = await screen.findByRole("region", { name: "运行环境" });
    expect(within(panel).getByText("Playwright 已安装，但 Chromium 浏览器文件尚未准备。")).toBeInTheDocument();
    expect(within(panel).getByText("pnpm exec playwright install chromium")).toBeInTheDocument();
    expect(within(panel).getByText("需处理")).toBeInTheDocument();

    startupCheckFixture = { ...startupCheckFixture, status: "ready", checks: startupCheckFixture.checks.map((item) => item.id === "browser-runtime" ? { ...item, status: "passed", detail: "Playwright 与 Chromium 浏览器运行时已就绪。", action: undefined } : item) };
    fireEvent.click(within(panel).getByRole("button", { name: "重新检查" }));
    expect(await within(panel).findByText("Playwright 与 Chromium 浏览器运行时已就绪。")).toBeInTheDocument();
    expect(within(panel).queryByText("pnpm exec playwright install chromium")).not.toBeInTheDocument();
  });

  it("imports a workspace resource bundle from settings", async () => {
    await renderApp();
    fireEvent.click(within(openMainNavigation()).getByRole("button", { name: "设置" }));
    await screen.findByRole("heading", { name: "配置工作台。" });
    const file = new File([JSON.stringify({ format: "specpilot-workspace-resources", version: 1 })], "resources.specpilot-workspace.json", { type: "application/json" });
    fireEvent.change(document.querySelector("#workspace-resource-import")!, { target: { files: [file] } });
    expect(await screen.findByText("已导入：素材 2 项、历史版本 1 项、设计体系 1 套、交付流程模板 1 个")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/workspace/import", expect.objectContaining({ method: "POST", body: expect.any(FormData) }));
  });

  it("renames a real project without showing fake progress", async () => {
    await renderApp();
    fireEvent.click(within(openMainNavigation()).getByRole("menuitem", { name: "项目库" }));
    await screen.findByRole("heading", { name: "项目库" });
    expect(document.querySelector(".project-progress")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: `更多操作 ${project.name}` }));
    fireEvent.click(screen.getByRole("menuitem", { name: `重命名 ${project.name}` }));
    const nameInput = screen.getByLabelText(`${project.name}项目名称`);
    changeControl(nameInput, { target: { value: "医疗品牌项目" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText("项目名称已更新")).toBeInTheDocument();
    expect(screen.getByText("医疗品牌项目")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/projects/project_test", expect.objectContaining({ method: "PATCH", body: JSON.stringify({ name: "医疗品牌项目" }) }));
  });

  it("backs up and imports projects from the project library", async () => {
    await renderApp();
    fireEvent.click(within(openMainNavigation()).getByRole("menuitem", { name: "项目库" }));
    await screen.findByRole("heading", { name: "项目库" });
    fireEvent.click(screen.getByRole("button", { name: `更多操作 ${project.name}` }));
    expect(screen.getByRole("link", { name: `备份 ${project.name}` })).toHaveAttribute("href", "/api/projects/project_test/backup");
    fireEvent.keyDown(screen.getByRole("menu", { name: /项目操作/ }), { key: "Escape" });
    const file = new File([JSON.stringify({ format: "specpilot-project-backup", version: 1 })], "project.specpilot-project.json", { type: "application/json" });
    fireEvent.change(document.querySelector("#project-backup-import")!, { target: { files: [file] } });
    expect(await screen.findByText("已导入「医疗器械公司官网（导入）」的项目资料与历史记录；实施工作区代码需另行恢复，旧验证结果待重新验证。")).toBeInTheDocument();
    expect(screen.getByText("医疗器械公司官网（导入）")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/projects/import", expect.objectContaining({ method: "POST", body: expect.any(FormData) }));
  });

  it("deletes a project only after explicit confirmation", async () => {
    await renderApp();
    fireEvent.click(within(openMainNavigation()).getByRole("menuitem", { name: "项目库" }));
    await screen.findByRole("heading", { name: "项目库" });
    fireEvent.click(screen.getByRole("button", { name: `更多操作 ${project.name}` }));
    fireEvent.click(await screen.findByRole("menuitem", { name: `删除 ${project.name}` }));
    await waitFor(() => expect(screen.getByText(`删除「${project.name}」？项目、交付物、任务、评审和项目本地素材将一并删除。`)).toBeVisible());
    fireEvent.click(await screen.findByRole("button", { name: "确认操作" }));
    expect(await screen.findByText("项目已删除")).toBeInTheDocument();
    expect(screen.queryByText(project.name)).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/projects/project_test", expect.objectContaining({ method: "DELETE" }));
  });

  it("keeps a project when deletion confirmation is cancelled", async () => {
    await renderApp();
    fireEvent.click(within(openMainNavigation()).getByRole("menuitem", { name: "项目库" }));
    await screen.findByRole("heading", { name: "项目库" });
    fireEvent.click(screen.getByRole("button", { name: `更多操作 ${project.name}` }));
    fireEvent.click(await screen.findByRole("menuitem", { name: `删除 ${project.name}` }));
    fireEvent.click(await screen.findByRole("button", { name: /^取\s*消$/ }));
    expect(screen.getByText(project.name)).toBeInTheDocument();
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => url === "/api/projects/project_test" && init?.method === "DELETE")).toBe(false);
  });

  it("filters the Agent task queue by real task status", async () => {
    workspaceFilesFixtureEnabled = true;
    const targetedTask = agentStateFixture.tasks.find((task) => task.id === "task_done")!;
    targetedTask.sourceDeliverableId = "task";
    targetedTask.sourceDeliverableVersion = 2;
    targetedTask.implementationTarget = "react";
    readinessFixture = { ...readinessFixture, workspace: { path: "/tmp", status: "populated", fileCount: 3, message: "检测到 3 个项目文件" } };
    workspacePreviewFixture = { available: true, entryPath: "index.html", reason: "工作区静态入口可运行" };
    await renderApp();
    await openSavedFixture();
    await screen.findByRole("heading", { name: "完整项目工作区" });
    await openProjectOverviewAction("agent");
    await openExecutionRecord("tasks");
    expect(await screen.findByRole("heading", { name: "项目执行" })).toBeInTheDocument();
    const filters = screen.getByRole("combobox", { name: "任务状态筛选" });
    expect(controlValue(filters)).toBe("all");
    fireEvent.click(screen.getByRole("button", { name: /测试失败任务/ }));
    expect(screen.getByRole("button", { name: "从测试继续" })).toBeVisible();
    changeControl(filters, { target: { value: "attention" } });
    expect((await screen.findAllByText("测试失败任务")).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.queryByText("执行中的任务")).not.toBeInTheDocument());
    expect(controlValue(filters)).toBe("attention");
    changeControl(filters, { target: { value: "all" } });
    expect((await screen.findAllByText("执行中的任务")).length).toBeGreaterThan(0);
    expect(screen.getByText("排队任务")).toBeInTheDocument();
    changeControl(filters, { target: { value: "running" } });
    expect((await screen.findAllByText("执行中的任务")).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.queryByText("排队任务")).not.toBeInTheDocument());
    changeControl(filters, { target: { value: "review" } });
    expect((await screen.findAllByText("等待审阅任务")).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.queryByText("执行中的任务")).not.toBeInTheDocument());
    changeControl(filters, { target: { value: "done" } });
    expect((await screen.findAllByText("完成任务")).length).toBeGreaterThan(0);
    expect(controlValue(filters)).toBe("done");
    fireEvent.click(screen.getByText("执行上下文", { selector: ".workbench-disclosure-title, .workbench-disclosure-title *" }).closest(".workbench-disclosure-title")!);
    expect(screen.getByText("OpenCode (opencode)")).toBeVisible();
    expect(screen.getByText("开始时间")).toBeInTheDocument();
    expect(screen.getByText("结束时间")).toBeInTheDocument();
    expect(screen.getByText("执行耗时")).toBeInTheDocument();
    expect(screen.getByText("1.5 秒")).toBeInTheDocument();
    expect(screen.getAllByText("Agent 任务包 v2 · React").length).toBeGreaterThan(0);
    expect(screen.getByText("执行素材记录 0 项")).toBeInTheDocument();
    expect(screen.getByText("该历史任务未保留执行素材快照。")).toBeInTheDocument();
  });

  it("shows recovered process control without claiming verification has completed", async () => {
    const task = agentStateFixture.tasks.find(item => item.id === "task_running")!;
    task.process = { pid: 12345, runToken: "test", command: "provider", cwd: "/tmp", startedAt: new Date().toISOString(), status: "running", adoptedAt: new Date().toISOString(), lastProbedAt: new Date().toISOString() };
    await renderApp();
    await openSavedFixture();
    await screen.findByRole("heading", { name: "完整项目工作区" });
    await openProjectOverviewAction("agent");
    await openExecutionRecord("tasks");
    fireEvent.click((await screen.findByText("执行上下文", { selector: ".workbench-disclosure-title, .workbench-disclosure-title *" })).closest(".workbench-disclosure-title")!);
    expect(screen.getByText("重启后已恢复日志与控制")).toBeVisible();
    expect(screen.getByText("监督进程心跳")).toBeInTheDocument();
    expect(screen.getByText("12345")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "停止执行" })).toBeInTheDocument();
  });

  it("shows live Agent stage, heartbeat, silence and bounded deadline", async () => {
    const runningTask = agentStateFixture.tasks.find((task) => task.id === "task_running")!;
    const now = Date.now();
    runningTask.executionStage = "implementation";
    runningTask.stageStartedAt = new Date(now - 3 * 60_000).toISOString();
    runningTask.lastActivityAt = new Date(now - 2 * 60_000).toISOString();
    runningTask.lastHeartbeatAt = new Date(now).toISOString();
    runningTask.deadlineAt = new Date(now + 10 * 60_000).toISOString();
    await renderApp();
    await openSavedFixture();
    await screen.findByRole("heading", { name: "完整项目工作区" });
    await openProjectOverviewAction("agent");
    await openExecutionRecord("tasks");
    fireEvent.click((await screen.findByText("执行上下文", { selector: ".workbench-disclosure-title, .workbench-disclosure-title *" })).closest(".workbench-disclosure-title")!);
    expect(screen.getByText("当前阶段")).toBeVisible();
    expect(screen.getByText("Agent 实现")).toBeInTheDocument();
    expect(screen.getByText("执行心跳").nextSibling).toHaveTextContent(/正常/);
    expect(screen.getByText("最近输出").nextSibling).toHaveTextContent(/2 分/);
    expect(screen.getAllByText("执行器心跳正常，但暂时没有新输出；任务仍受阶段截止时间约束。").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "停止执行" })).toBeInTheDocument();
  });

  it("selects the running task when the queue advances past completed tasks", async () => {
    agentStateFixture.tasks.find((task) => task.id === "task_running")!.status = "done";
    const advancedTask = agentStateFixture.tasks.find((task) => task.id === "task_done")!;
    advancedTask.status = "running";
    advancedTask.progress = 30;
    advancedTask.detail = "正在实现下一项任务";
    await renderApp();
    await openSavedFixture();
    await screen.findByRole("heading", { name: "完整项目工作区" });
    await openProjectOverviewAction("agent");
    await openExecutionRecord("tasks");
    const runningTask = await screen.findByRole("button", { name: /完成任务/ });
    expect(runningTask).toHaveClass("selected");
    expect(screen.getAllByText("正在实现下一项任务").length).toBeGreaterThan(0);
  });

  it("does not offer a workspace rollback when a legacy record lacks checkpoint metadata", async () => {
    agentStateFixture.rollback = { version: "snapshot-legacy", checkedAt: "12:00:00", canRollback: true };
    await renderApp();
    await openSavedFixture();
    await screen.findByRole("heading", { name: "完整项目工作区" });
    await openProjectOverviewAction("agent", "tasks");
    expect(screen.queryByRole("button", {name:"恢复项目检查点"})).toBeNull();
  });

  it("confirms a real workspace rollback before synchronizing the task state", async () => {
    agentStateFixture.rollback = { version: "checkpoint_real", checkpointId: "checkpoint_real", workspacePath: "/tmp", checkedAt: "12:00:00", canRollback: true };
    await renderApp();
    await openSavedFixture();
    await screen.findByRole("heading", { name: "完整项目工作区" });
    await openProjectOverviewAction("agent", "tasks");
    fireEvent.click(await screen.findByRole("button", {name:"任务细节"}));
    const rollbackButton = await screen.findByRole("button", { name: "恢复项目检查点" });
    await waitFor(() => expect(rollbackButton).toBeEnabled());

    fireEvent.click(rollbackButton);
    const cancelButton = await screen.findByRole("button", { name: /^取\s*消$/ });
    const firstConfirmation = cancelButton.closest<HTMLElement>('[role="dialog"]')!;
    fireEvent.click(cancelButton);
    await waitFor(() => expect(firstConfirmation).not.toBeInTheDocument());
    expect(fetch).not.toHaveBeenCalledWith("/api/projects/project_test/agent/rollback", expect.anything());
    fireEvent.click(rollbackButton);
    const confirmationMessage = await screen.findByText("恢复执行前文件会撤销该检查点之后的工作区修改，并将关联任务转为可重新执行。是否继续？");
    const confirmation = confirmationMessage.closest<HTMLElement>('[role="dialog"]')!;
    await waitFor(() => expect(confirmation).toBeVisible());
    fireEvent.click(within(confirmation).getByRole("button", { name: "确认操作" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/agent/rollback", expect.objectContaining({ method: "POST" })));
    await waitFor(() => expect(screen.queryByRole("button", { name: "恢复项目检查点" })).toBeNull());
    await openExecutionRecord("tasks");
    fireEvent.click(await screen.findByRole("button", { name: /执行中的任务.*已取消/ }));
    expect(await screen.findByText("工作区已恢复到执行前状态，可重新执行任务")).toBeVisible();
  });

  it("shows the persisted prototype consistency review in the execution center", async () => {
    const doneTask = agentStateFixture.tasks.find((task) => task.id === "task_done")!;
    doneTask.sourcePrototypeVersion = 3;
    doneTask.prototypeReview = { overall: "attention", checks: { structure: { status: "passed", evidence: ["页面区域一致"], issues: [] }, interactions: { status: "attention", evidence: ["核心按钮存在"], issues: ["反馈动画较弱"] }, states: { status: "passed", evidence: ["成功状态存在"], issues: [] } }, evidence: ["已检查当前工作区"], issues: ["反馈动画较弱"], recommendations: ["增强操作反馈"], checkedAt: "2026-09-01T00:00:02.000Z", providerId: "opencode", providerName: "OpenCode" };
    await renderApp();
    await openSavedFixture();
    await screen.findByRole("heading", { name: "完整项目工作区" });
    await openProjectOverviewAction("agent");
    await openExecutionRecord("tasks");
    await screen.findByRole("heading", { name: "项目执行" });
    fireEvent.click(screen.getByRole("button", { name: /完成任务/ }));
    fireEvent.click(screen.getByText("任务细节", { selector: ".workbench-disclosure-title, .workbench-disclosure-title *" }).closest(".workbench-disclosure-title")!);
    expect(screen.getByText("原型一致性")).toBeVisible();
    expect(screen.getByText("需关注 · v3")).toBeInTheDocument();
    expect(screen.getByText("页面结构 · 通过")).toBeInTheDocument();
    expect(screen.getByText("核心交互 · 需关注")).toBeInTheDocument();
    expect(screen.getByText("反馈动画较弱")).toBeInTheDocument();
  });

  it("blocks project execution and routes to settings when its selected Agent is unavailable", async () => {
    readinessFixture = { status: "provider-unavailable", providers: [{ id: "codex", name: "Codex", enabled: true, available: false, reason: "登录检查失败", diagnostics: [{ id: "authentication", label: "登录状态", status: "failed", detail: "登录检查失败" }] }] };
    await renderApp();
    await openSavedFixture();
    await screen.findByRole("heading", { name: "完整项目工作区" });
    await openProjectOverviewAction("agent", "tasks");
    expect(await screen.findByText("项目 Agent 当前不可用")).toBeInTheDocument();
    expect(screen.getByText("Codex：登录检查失败")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "继续执行队列" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "配置 Agent" }));
    expect(await screen.findByRole("heading", { name: "配置工作台。" })).toBeInTheDocument();
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith("/agent/run"))).toBe(false);
  });

  it("blocks project execution when the configured workspace is missing", async () => {
    readinessFixture = { ...readinessFixture, workspace: { path: "/missing/specpilot-project", status: "missing", fileCount: 0, message: "工作区路径不存在" } };
    await renderApp();
    await openSavedFixture();
    await screen.findByRole("heading", { name: "完整项目工作区" });
    await openProjectOverviewAction("agent", "tasks");
    expect(await screen.findByText("项目工作区不可用 · 设置项目目录")).toBeInTheDocument();
    expect(screen.getByText("工作区路径不存在：/missing/specpilot-project")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "继续执行队列" })).toBeDisabled();
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith("/agent/run"))).toBe(false);
  });

  it("warns when completed tasks no longer have files in the configured workspace", async () => {
    readinessFixture = { ...readinessFixture, workspace: { path: "/tmp/empty-project", status: "empty", fileCount: 0, message: "工作区当前为空" } };
    await renderApp();
    await openSavedFixture();
    await screen.findByRole("heading", { name: "完整项目工作区" });
    await openProjectOverviewAction("agent", "tasks");
    expect(await screen.findByText("历史产物待确认")).toBeInTheDocument();
    expect(screen.getByText("完成任务的产物当前不在工作区中。")).toBeInTheDocument();
  });

  it("opens review and execution only in the selected project context", async () => {
    await renderApp();
    const navigation = openMainNavigation();
    fireEvent.click(within(navigation).getByText("资源与工具"));
    expect(within(navigation).queryByRole("button", { name: "评审" })).not.toBeInTheDocument();
    expect(within(navigation).queryByRole("button", { name: "Agent 执行" })).not.toBeInTheDocument();
    await openSavedFixture();
    await screen.findByRole("heading", { name: "完整项目工作区" });
    await openProjectOverviewAction("review");
    expect(await screen.findByText("完整交付批准状态")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /返回完整项目/ }));
    await screen.findByRole("heading", { name: "完整项目工作区" });
    await openProjectOverviewAction("agent");
    await openExecutionRecord("tasks");
    expect(await screen.findByRole("heading", { name: "项目执行" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "任务状态筛选" })).toBeInTheDocument();
  });

  it("puts project scope and the persisted human review in their overview sections", async () => {
    projectReviewFixture.status = "approved";
    await openJourneyProject();
    const currentResults = screen.getByRole("region", { name: "当前成果" });
    expect(await within(currentResults).findByRole("button", { name: "查看评审记录" })).toBeVisible();
    expect(within(currentResults).queryByRole("button", { name: "去评审" })).not.toBeInTheDocument();
    const scope = screen.getByRole("region", { name: "项目范围" });
    fireEvent.click(within(scope).getByRole("button", { name: "查看完整范围" }));
    expect(await screen.findByText("项目理解 · 已确认")).toBeVisible();
    expect(screen.queryByRole("region", { name: "当前理解待确认" })).toBeNull();
    expect(window.location.hash).toContain("project=project_test&stage=understanding");
  });

  it("opens the reviewable task and its pending Diff from the execution context", async () => {
    agentStateFixture.tasks.find(task => task.id === "task_running")!.status = "done";
    const review = agentStateFixture.tasks.find(task => task.id === "task_review")!;
    review.changes = [{ path: "src/pending.ts", type: "modified", diff: "+ready for review", binary: false, review: "pending" }];
    await openJourneyProject();
    const context = await screen.findByRole("region", { name: "实施与运行" });
    fireEvent.click(await within(context).findByRole("button", { name: "确认本次修改" }));
    await waitFor(() => expect(document.querySelector(".agent-page")).toHaveAttribute("data-execution-tab", "tasks"));
    expect(window.location.hash).toContain("tab=tasks&task=task_review&file=src%2Fpending.ts");
    expect(screen.queryByText("+ready for review")).toBeNull();
    fireEvent.click(await screen.findByRole("button", {name:"核对代码差异"}));
    expect(await screen.findByText("+ready for review")).toBeVisible();
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === "POST" || init?.method === "PUT")).toBe(false);
  });

  it("selects a default Agent and runs a real connection test", async () => {
    await renderApp();
    const navigation = openMainNavigation();
    fireEvent.click(within(navigation).getByRole("button", { name: "设置" }));
    const selector = await screen.findByLabelText("默认 Agent");
    expect(screen.getByText("已就绪 · Codex")).toBeInTheDocument();
    expect(screen.getAllByText("待验证").length).toBeGreaterThan(0);
    expect(screen.getByText("/usr/local/bin/codex")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    expect(await screen.findByText("设置已保存")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/settings", expect.objectContaining({ method: "PUT" }));
    changeControl(selector, { target: { value: "codex" } });
    expect(controlValue(selector)).toBe("codex");
    fireEvent.click(screen.getByRole("button", { name: "测试 Codex" }));
    expect(await screen.findByText("Codex 已完成真实请求 · 320ms")).toBeInTheDocument();
    expect(screen.getByText("已验证")).toBeInTheDocument();
    expect(screen.getByText("Agent 已返回内容")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/runtime/providers/codex/test", expect.objectContaining({ method: "POST" }));
  });

  it("approves project review only after every required check is selected", async () => {
    await renderApp();
    await openSavedFixture();
    await screen.findByRole("heading", { name: "完整项目工作区" });
    await openProjectOverviewAction("review");
    expect(await screen.findByText("完整交付批准状态")).toBeInTheDocument();
    expect(screen.getByText("人工任务门禁")).toBeInTheDocument();
    expect(within(document.querySelector(".review-execution-gate")!).getByText("待处理")).toBeInTheDocument();
    expect(within(document.querySelector(".review-deliverables")!).getAllByRole("button")).toHaveLength(5);
    expect(screen.getByText("0/5 已批准")).toBeInTheDocument();
    const checks = await screen.findAllByRole("checkbox");
    fireEvent.click(checks[0]);
    fireEvent.click(screen.getByRole("button", { name: "保存评审" }));
    expect(await screen.findByText("评审进度已保存")).toBeInTheDocument();
    checks.slice(1).forEach((checkbox) => fireEvent.click(checkbox));
    fireEvent.click(screen.getByRole("button", { name: "保存评审" }));
    expect(await screen.findByText("项目检查已完成；人工任务门禁仍有待处理项。")).toBeInTheDocument();
  });

  it("opens Agent execution when prototype and task package are approved independently of full delivery approval", async () => {
    passPrototypeValidation();
    prototypeFixture.status = "approved";
    taskPackageFixture.status = "approved";
    await renderApp();
    await openSavedFixture();
    await screen.findByRole("heading", { name: "完整项目工作区" });
    await openProjectOverviewAction("review");
    const gate = document.querySelector<HTMLElement>(".review-execution-gate")!;
    expect(await within(gate).findByText("已满足")).toBeInTheDocument();
    expect(within(gate).getAllByText("已批准")).toHaveLength(2);
    expect(screen.getByText("2/5 已批准")).toBeInTheDocument();
    expect(screen.getByText("五项批准用于完整交付与模板发布；正式实施至少要求任务包批准及当前原型批准、验收通过。")).toBeInTheDocument();
    fireEvent.click(within(gate).getByRole("button", { name: "进入执行中心" }));
    expect(await screen.findByRole("heading", { name: "项目执行" })).toBeInTheDocument();
  });

  it("creates implementation tasks with an explicit frontend technology target", async () => {
    passPrototypeValidation();
    prototypeFixture.status = "approved";
    taskPackageFixture.status = "approved";
    await renderApp();
    await openSavedFixture();
    const projectNavigation = await screen.findByRole("navigation", { name: "项目工作区导航" });
    fireEvent.click(within(projectNavigation).getByText("项目文档"));
    fireEvent.click(within(projectNavigation).getByText("开发任务"));
    const target = await screen.findByLabelText("目标前端技术栈");
    expect(controlValue(target)).toBe("auto");
    changeControl(target, { target: { value: "react" } });
    fireEvent.click(screen.getByRole("button", { name: "创建真实任务" }));
    expect(await screen.findByRole("heading", { name: "项目执行" })).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/deliverables/task/agent-tasks", expect.objectContaining({ method: "POST", body: JSON.stringify({ implementationTarget: "react" }) }));
  });

  it("keeps advanced routing and validation settings visible without a disclosure", async () => {
    await renderApp();
    fireEvent.click(within(openMainNavigation()).getByRole("button", { name: "设置" }));
    expect(await screen.findByLabelText("默认测试命令")).toBeInTheDocument();
    const advanced = screen.getByRole("region", { name: "高级配置" });
    expect(advanced.closest("[data-workbench-disclosure]")).toBeNull();
    expect(within(advanced).getByRole("heading", { name: "高级配置" })).toBeVisible();
    expect(screen.getByLabelText("默认 Lint 命令")).toBeInTheDocument();
    expect(screen.getByLabelText("默认类型检查命令")).toBeInTheDocument();
    expect(screen.getByLabelText("默认构建命令")).toBeInTheDocument();
    const routing = screen.getByLabelText("思考模型 Agent");
    const thinking = routing.closest<HTMLElement>(".agent-routing-card")!;
    const review = screen.getByLabelText("审查模型 Agent").closest<HTMLElement>(".agent-routing-card")!;
    expect(within(thinking).getByText("首页需求、项目对话和方案规划")).toBeVisible();
    expect(within(thinking).getByText("SpecPilot 内置 Agent · test-model")).toBeVisible();
    changeControl(routing, { target: { value: "embedded" } });
    expect(controlValue(routing)).toBe("embedded");
    expect(within(review).getByText("跟随思考模型")).toBeVisible();
    expect(within(review).getByText("SpecPilot 内置 Agent · test-model")).toBeVisible();
    await waitFor(() => expect(within(thinking).getByRole("button", { name: "重新读取" })).toBeEnabled());
  });

  it("clears only the selected stage model override when switching Agent and saves custom/default choices", async () => {
    await renderApp();
    fireEvent.click(within(openMainNavigation()).getByRole("button", { name: "设置" }));
    await screen.findByText("高级配置");
    changeControl(screen.getByLabelText("思考模型 Agent"),{target:{value:"codex"}});
    changeControl(screen.getByLabelText("思考模型模型选择"),{target:{value:"__specpilot_custom_model__"}});
    changeControl(screen.getByLabelText("思考模型模型"),{target:{value:"private-codex-model"}});
    changeControl(screen.getByLabelText("执行模型 Agent"),{target:{value:"codex"}});
    changeControl(screen.getByLabelText("执行模型模型选择"),{target:{value:"__specpilot_custom_model__"}});
    changeControl(screen.getByLabelText("执行模型模型"),{target:{value:"execution-custom"}});
    changeControl(screen.getByLabelText("思考模型 Agent"),{target:{value:"embedded"}});
    expect(controlValue(screen.getByLabelText("思考模型模型选择"))).toBe("");
    expect(screen.queryByLabelText("思考模型模型")).not.toBeInTheDocument();
    expect(controlValue(screen.getByLabelText("执行模型模型"))).toBe("execution-custom");
    const save = screen.getAllByRole("button",{name:/保存/}).find(button=>button.textContent?.includes("保存"))!;
    fireEvent.click(save);
    await waitFor(()=>expect(fetch).toHaveBeenCalledWith("/api/settings",expect.objectContaining({method:"PUT"})));
    const calls=vi.mocked(fetch).mock.calls.filter(([url,init])=>String(url)==="/api/settings"&&init?.method==="PUT");
    const settings=JSON.parse(String(calls.at(-1)![1]?.body));
    expect(settings.agentRouting.thinking).toMatchObject({providerId:"embedded",model:""});
    expect(settings.agentRouting.execution).toMatchObject({providerId:"codex",model:"execution-custom"});
    expect(settings.agentRouting.review).toEqual({ providerId: "" });
  });

  it("accumulates real source files, removes one and analyzes each remaining file exactly once", async () => {
    await renderApp();
    const documentFile = new File(["# 需求\n实现关卡流程"], "requirements.md", { type: "text/markdown", lastModified: 1 });
    const codeFile = new File(["export const game = true;"], "game.ts", { type: "text/typescript", lastModified: 2 });
    const prototypeFile = new File(["<svg><text>关卡原型</text></svg>"], "prototype.svg", { type: "image/svg+xml", lastModified: 3 });
    fireEvent.change(screen.getByLabelText("选择项目文件"), { target: { files: [documentFile] } });
    expect(await screen.findByText("requirements.md")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("选择项目文件"), { target: { files: [codeFile] } });
    expect(await screen.findByText("game.ts")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("选择项目文件"), { target: { files: [prototypeFile] } });
    expect(await screen.findByText("prototype.svg")).toBeInTheDocument();
    expect(screen.getByText("requirements.md")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "移除 requirements.md" }));
    expect(screen.queryByText("requirements.md")).not.toBeInTheDocument();
    changeControl(screen.getByLabelText("项目需求输入"), { target: { value: "做一个益智小游戏" } });
    fireEvent.click(screen.getByRole("button", { name: "发送需求" }));
    expect(await screen.findByRole("heading", { name: "首版设计" })).toBeInTheDocument();

    const analyzeCall = vi.mocked(fetch).mock.calls.find(([url, init]) => url === "/api/projects" && init?.method === "POST")!;
    const body = JSON.parse(String(analyzeCall[1]?.body));
    expect(body.projectType).toBe("auto");
    expect(body.materials).toHaveLength(2);
    expect(body.materials).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "game.ts", type: "code", sourceKind: "repository", content: "export const game = true;" }),
      expect.objectContaining({ name: "prototype.svg", type: "prototype", sourceKind: "prototype", content: "<svg><text>关卡原型</text></svg>" })
    ]));
    expect(body.materials.every((material: { contentBase64?: string }) => Boolean(material.contentBase64))).toBe(true);
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("/materials/upload"))).toBe(false);
  });

  it("starts from files alone and sends each selected material purpose to analysis", async () => {
    await renderApp();
    const requirements = new File(["# 客户列表\n包含搜索和状态筛选"], "requirements.md", { type: "text/markdown" });
    const prototype = new File(["<svg><text>客户列表</text></svg>"], "reference.svg", { type: "image/svg+xml" });
    const runnablePrototype = new File(["<main><button>筛选</button></main>"], "layout.html", { type: "text/html" });
    fireEvent.change(screen.getByLabelText("选择项目文件"), { target: { files: [requirements] } });
    await screen.findByText("requirements.md");
    fireEvent.change(screen.getByLabelText("选择项目文件"), { target: { files: [prototype, runnablePrototype] } });
    await screen.findByText("reference.svg");
    expect(controlValue(screen.getByLabelText("reference.svg 使用方式"))).toBe("reference");
    expect(screen.getByText("待随需求提交 · 3 份文件")).toBeInTheDocument();
    expect(controlValue(screen.getByLabelText("layout.html 用途"))).toBe("repository");
    changeControl(screen.getByLabelText("layout.html 用途"), { target: { value: "prototype" } });
    expect(controlValue(screen.getByLabelText("layout.html 使用方式"))).toBe("constraint");
    changeControl(screen.getByLabelText("requirements.md 使用方式"), { target: { value: "reference" } });
    fireEvent.click(screen.getByRole("button", { name: "发送需求" }));
    await screen.findByRole("heading", { name: "首版设计" });
    const analyzeCall = vi.mocked(fetch).mock.calls.find(([url, init]) => url === "/api/projects" && init?.method === "POST")!;
    const body = JSON.parse(String(analyzeCall[1]?.body));
    expect(body.idea).toContain("requirements.md");
    expect(body.materials).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "requirements.md", purpose: "reference" }),
      expect.objectContaining({ name: "reference.svg", purpose: "reference", sourceKind: "prototype" }),
      expect.objectContaining({ name: "layout.html", purpose: "constraint", sourceKind: "prototype" })
    ]));
  });

  it("starts from an image-only prototype and sends its bytes as visual input", async () => {
    await renderApp();
    const png = new File([Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1])], "screen.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("选择项目文件"), { target: { files: [png] } });
    expect(await screen.findByText("screen.png")).toBeInTheDocument();
    expect(screen.getByText("视觉输入 · 待分析")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "发送需求" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "发送需求" }));
    await screen.findByRole("heading", { name: "首版设计" });
    const analyzeCall = vi.mocked(fetch).mock.calls.find(([url, init]) => url === "/api/projects" && init?.method === "POST")!;
    const body = JSON.parse(String(analyzeCall[1]?.body));
    expect(body.materials).toEqual([expect.objectContaining({ name: "screen.png", type: "prototype", purpose: "reference", content: "", contentBase64: expect.any(String) })]);
  });

  it("rejects binary project inputs that the Agent cannot read", async () => {
    await renderApp();
    const pdfFile = new File(["%PDF-1.7 binary"], "requirements.pdf", { type: "application/pdf", lastModified: 3 });
    fireEvent.change(screen.getByLabelText("选择项目文件"), { target: { files: [pdfFile] } });
    expect(await screen.findByRole("alert")).toHaveTextContent("requirements.pdf 未加入：当前支持文本、HTML/CSS/SVG、源码与 PNG/JPEG/WebP 图片");
    expect(screen.queryByText("requirements.pdf")).not.toBeInTheDocument();
    expect(screen.getByLabelText("选择项目文件")).toHaveAttribute("accept", expect.not.stringContaining(".pdf"));
    expect(screen.getByLabelText("选择项目文件")).toHaveAttribute("accept", expect.not.stringContaining(".fig"));
    expect(screen.getByLabelText("选择项目文件")).toHaveAttribute("accept", expect.not.stringContaining(".zip"));
  });

  it("adds material sources with an explicit Agent usage purpose", async () => {
    await renderApp();
    changeControl(screen.getByLabelText("项目需求输入"), { target: { value: "我想做一个医疗器械公司的官网" } });
    fireEvent.click(screen.getByRole("button", { name: "发送需求" }));
    await screen.findByRole("heading", { name: "首版设计" });
    fireEvent.click(screen.getByRole("button", { name: "展开主导航" }));
    openSidebarResource("素材库");
    await act(async () => { fireEvent.click(screen.getByRole("tab", { name: /项目素材/ })); await Promise.resolve(); });
    expect(screen.getByText("添加项目素材")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /文字说明/ }));
    fireEvent.click(screen.getByRole("button", { name: /仅供参考/ }));
    changeControl(screen.getByLabelText("素材名称"), { target: { value: "视觉方向" } });
    changeControl(screen.getByLabelText("文字素材内容"), { target: { value: "参考暖白背景和低噪声布局" } });
    fireEvent.click(screen.getByRole("button", { name: "保存文字说明" }));
    expect(await screen.findByText("素材已保存到当前项目")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/materials", expect.objectContaining({ method: "POST", body: expect.stringContaining('"purpose":"reference"') }));
    expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/materials", expect.objectContaining({ body: expect.stringContaining('"sourceKind":"note"') }));
  });

  it("manages workspace materials without an open project", async () => {
    await renderApp();
    openSidebarResource("素材库");
    fireEvent.click(await screen.findByRole("tab", { name: /我的素材/ }));
    expect(screen.getByText("添加我的素材")).toBeInTheDocument();
    const intake = screen.getByText("添加我的素材").closest("section")!;
    fireEvent.click(within(intake).getByRole("button", { name: /文字说明/ }));
    fireEvent.click(within(intake).getByRole("button", { name: /仅供参考/ }));
    changeControl(screen.getByLabelText("素材名称"), { target: { value: "公共视觉原则" } });
    changeControl(screen.getByLabelText("文字素材内容"), { target: { value: "所有益智游戏使用清晰高对比反馈" } });
    fireEvent.click(screen.getByRole("button", { name: "保存文字说明" }));
    expect(await screen.findByText("素材已保存到我的素材")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/materials", expect.objectContaining({ method: "POST", body: expect.stringContaining('"sourceKind":"note"') }));
  });

  it("links a workspace material into the current project", async () => {
    await renderApp();
    changeControl(screen.getByLabelText("项目需求输入"), { target: { value: "做一个益智小游戏" } });
    fireEvent.click(screen.getByRole("button", { name: "发送需求" }));
    await screen.findByRole("heading", { name: "首版设计" });
    fireEvent.click(screen.getByRole("button", { name: "展开主导航" }));
    openSidebarResource("素材库");
    fireEvent.click(await screen.findByRole("tab", { name: /我的素材/ }));
    expect(await screen.findByText("益智游戏视觉方向.md")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "添加到项目" }));
    expect(await screen.findByText(/已引用到「做一个益智小游戏」/)).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/materials/workspace_note/link", expect.objectContaining({ method: "POST", body: expect.stringContaining('"purpose":"reference"') }));
  });

  it("shows individual built-in assets and adds a real file to the current project", async () => {
    await renderApp();
    changeControl(screen.getByLabelText("项目需求输入"), { target: { value: "做一个后台产品" } });
    fireEvent.click(screen.getByRole("button", { name: "发送需求" }));
    await screen.findByRole("heading", { name: "首版设计" });
    fireEvent.click(screen.getByRole("button", { name: "展开主导航" }));
    openSidebarResource("素材库");
    expect(await screen.findByRole("tab", { name: /内置素材/ })).toHaveAttribute("aria-selected", "true");
    const materialHeading = screen.getByRole("heading", { name: "素材库" });
    expect(materialHeading).toBeInTheDocument();
    expect(within(materialHeading.closest(".material-page-heading")!).getByText("4 项")).toBeInTheDocument();
    expect(screen.queryByText("2 套")).not.toBeInTheDocument();
    expect(screen.queryByText("挑选可以直接使用的视觉资源。")).not.toBeInTheDocument();
    expect(screen.queryByText(/每张卡片都是一个可以独立加入项目/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "全部 4" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "图片 2" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "按钮 1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "图标 1" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /素材包/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "查看首页" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "查看夜幕轨道背景" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "查看关卡地图插画" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "查看主操作按钮" })).toBeInTheDocument();
    expect(screen.queryByText("带轨道线和光点的深色背景。" )).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "查看夜幕轨道背景" }));
    const backgroundDialog = screen.getByRole("dialog", { name: "夜幕轨道背景详情" });
    expect(within(backgroundDialog).queryByText(/每张卡片/)).not.toBeInTheDocument();
    expect(within(backgroundDialog).queryByText("包含素材")).not.toBeInTheDocument();
    expect(within(backgroundDialog).queryByText("1项素材")).not.toBeInTheDocument();
    expect(within(backgroundDialog).getByRole("link", { name: "下载夜幕轨道背景" })).toHaveAttribute("href", "/api/official-materials/official_asset_night_orbit/files/background.svg");
    fireEvent.click(within(backgroundDialog).getByRole("button", { name: "关闭详情" }));
    fireEvent.click(screen.getByRole("button", { name: "查看首页" }));
    const materialDialog = screen.getByRole("dialog", { name: "首页详情" });
    expect(within(materialDialog).getByRole("link", { name: "下载首页图标" })).toHaveAttribute("href", "/api/official-materials/official_icon_home/files/icon.svg");
    fireEvent.click(within(materialDialog).getByRole("button", { name: "加入项目" }));
    expect(await screen.findByText("已将「首页」添加到「医疗器械公司官网」")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "已加入首页到项目" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "管理素材" })).not.toBeInTheDocument();
    openSidebarResource("设计体系");
    expect(await screen.findByRole("heading", { name: "设计体系" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /界面组件/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "查看主操作按钮" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "视觉体系 1" }));
    fireEvent.click(await screen.findByRole("button", { name: "查看清晰后台主题" }));
    expect(screen.getByRole("dialog", { name: "清晰后台主题详情" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "应用清晰后台主题" }));
    expect(await screen.findByText("已将「清晰后台主题」添加到「医疗器械公司官网」")).toBeInTheDocument();
  });

  it("filters individual built-in icons", async () => {
    await renderApp();
    openSidebarResource("素材库");
    fireEvent.click(await screen.findByRole("button", { name: "图标 1" }));
    expect(screen.getByRole("button", { name: "查看首页" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "查看夜幕轨道背景" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "查看主操作按钮" })).not.toBeInTheDocument();
  });

  it("generates, reviews, publishes and applies a project design system", async () => {
    await renderApp();
    changeControl(screen.getByLabelText("项目需求输入"), { target: { value: "做一个益智小游戏" } });
    fireEvent.click(screen.getByRole("button", { name: "发送需求" }));
    await screen.findByRole("heading", { name: "首版设计" }, { timeout: 4000 });
    fireEvent.click(screen.getByRole("button", { name: "展开主导航" }));
    openSidebarResource("设计体系");
    fireEvent.click(await screen.findByRole("tab", { name: /我的资源/ }));
    expect(await screen.findByText("当前还没有我的设计体系。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "从项目生成" }));

    const draftDialog = await screen.findByRole("dialog", { name: "Puzzle Focus设计体系" });
    expect(within(draftDialog).getByText("设计体系草稿 · 来自 医疗器械公司官网")).toBeInTheDocument();
    changeControl(within(draftDialog).getByLabelText("设计体系名称"), { target: { value: "Puzzle Focus Pro" } });
    fireEvent.click(within(draftDialog).getByRole("tab", { name: "Token" }));
    changeControl(within(draftDialog).getByLabelText("设计变量 CSS"), { target: { value: ":root{--color-primary:#ef5b2a;--surface:#fffaf5;--radius:14px}" } });
    fireEvent.click(within(draftDialog).getByRole("button", { name: "保存草稿" }));
    expect(await screen.findByText("设计体系草稿已保存")).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("dialog", { name: "Puzzle Focus Pro设计体系" })).getByRole("button", { name: "保存并发布" }));
    expect(await screen.findByText("「Puzzle Focus Pro」已发布")).toBeInTheDocument();
    const publishedDialog = screen.getByRole("dialog", { name: "Puzzle Focus Pro设计体系" });
    expect(within(publishedDialog).getByText(/已发布设计体系/)).toBeInTheDocument();
    fireEvent.click(within(publishedDialog).getByRole("button", { name: "应用到项目" }));
    expect(await screen.findByText("已将「Puzzle Focus Pro」应用到「医疗器械公司官网」")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/design-systems/design_system_test/link", expect.objectContaining({ method: "POST" }));
  });

  it("routes design-system generation to Agent configuration when no runtime is ready", async () => {
    readinessFixture = { status: "provider-unavailable", providers: [{ id: "codex", name: "Codex", enabled: true, available: false, reason: "连接检查失败", diagnostics: [] }] };
    await renderApp();
    openSidebarResource("设计体系");
    fireEvent.click(await screen.findByRole("button", { name: "配置 Agent" }));
    expect(await screen.findByRole("heading", { name: "配置工作台。" })).toBeInTheDocument();
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("/design-systems/generate"))).toBe(false);
  });

  it("lets users choose a real project when adding a built-in material", async () => {
    await renderApp();
    openSidebarResource("素材库");
    expect(screen.queryByLabelText("选择素材库项目")).not.toBeInTheDocument();
    expect(await screen.findByRole("tab", { name: "项目素材 1" })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "查看首页" }));
    const dialog = screen.getByRole("dialog", { name: "首页详情" });
    expect(controlValue(within(dialog).getByLabelText("选择资源目标项目"))).toBe("project_test");
    fireEvent.click(within(dialog).getByRole("button", { name: "加入项目" }));
    expect(await screen.findByText("已将「首页」添加到「医疗器械公司官网」")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/official-materials/official_icon_home/link", expect.objectContaining({ method: "POST", body: JSON.stringify({ purpose: "asset", filePaths: ["icon.svg"] }) }));
  });

  it("keeps prototype starters out of the delivery-flow template library", async () => {
    await renderApp();
    openSidebarResource("模板库");
    expect(await screen.findByRole("heading", { name: "模板库" })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("tab", { name: /我的模板/ }));
    expect(screen.getByText("我的原型模板")).toBeInTheDocument();
    expect(screen.getByText("我的交付流程模板")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "查看益智答题界面" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "查看夜幕轨道背景" })).not.toBeInTheDocument();
  });

  it("shows the SpecPilot official template and carries it into new-project generation", async () => {
    await renderApp();
    openSidebarResource("模板库");
    expect(await screen.findByRole("tab", { name: /SpecPilot 官方模板/ })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "SpecPilot 官方原型模板" })).toBeInTheDocument();
    expect(document.querySelectorAll(".official-material-card.category-page-kit img")).toHaveLength(1);
    expect(document.querySelectorAll(".official-material-card.category-page-kit iframe")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "查看益智答题界面" }).closest("article")?.querySelector("img")).toHaveAttribute("src", "/official-resources/templates/interactive-flow/thumbnail.png");
    expect(screen.getByRole("button", { name: "查看益智答题界面" }).closest("article")?.querySelector("iframe")).toBeNull();
    expect(screen.getByText("益智答题与互动流程")).toBeInTheDocument();
    expect(screen.getByText("答题 · 结果反馈")).toBeInTheDocument();
    expect(screen.queryByText("未加入当前项目")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "查看益智答题界面" }));
    const templateDialog = screen.getByRole("dialog", { name: "益智答题界面详情" });
    await waitFor(() => expect(templateDialog.querySelector(".official-template-modal")).toBeVisible());
    const templateFrame = within(templateDialog).getByTitle("益智答题界面预览");
    expect(templateFrame).toHaveAttribute("src", "/api/official-materials/official_template_interactive/files/template.html?inline=1");
    expect(within(templateDialog).getByText("正在加载预览…")).toBeInTheDocument();
    expect(within(templateDialog).getByText("模板定位")).toBeInTheDocument();
    expect(within(templateDialog).getByText("移动端与游戏")).toBeInTheDocument();
    expect(within(templateDialog).getByText("核心交互")).toBeInTheDocument();
    expect(within(templateDialog).getByRole("radiogroup", { name: "模板预览设备" })).toBeInTheDocument();
    fireEvent.click(within(templateDialog).getByRole("radio", { name: "手机" }));
    expect(templateFrame).toHaveAttribute("width", "390");
    expect(templateFrame).toHaveAttribute("height", "844");
    fireEvent.click(within(templateDialog).getByRole("radio", { name: "平板" }));
    expect(templateFrame).toHaveAttribute("width", "1024");
    expect(templateFrame).toHaveAttribute("height", "768");
    expect(within(templateDialog).getByRole("button", { name: "使用此模板" })).toBeInTheDocument();
    expect(within(templateDialog).queryByLabelText("益智答题界面项目用途")).not.toBeInTheDocument();
    fireEvent.click(within(templateDialog).getByRole("button", { name: "关闭详情" }));
    fireEvent.click(screen.getByRole("button", { name: "直接使用益智答题界面" }));
    expect(screen.getByText("已选模板 · 益智答题界面")).toBeInTheDocument();
    expect(screen.queryByLabelText("新项目公司模板")).not.toBeInTheDocument();
    changeControl(screen.getByLabelText("项目需求输入"), { target: { value: "做一个益智答题小游戏" } });
    const analyzeButton = screen.getByRole("button", { name: "发送需求" });
    await waitFor(() => expect(analyzeButton).toBeEnabled());
    fireEvent.click(analyzeButton);
    await screen.findByRole("heading", { name: "首版设计" });
    fireEvent.click(screen.getByRole("button", { name: "继续推进" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "生成界面原型" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/revisions", expect.objectContaining({
      method: "POST", body: expect.stringContaining('"starterId":"official_template_interactive"')
    })));
    await waitFor(() => expect(window.location.hash).toContain("tab=prototype"));
  });

  it("preserves draft idea and uploaded files when selecting or clearing a starter template from the tray", async () => {
    await renderApp();
    changeControl(screen.getByLabelText("项目需求输入"), { target: { value: "做一个带即时排行榜的双人益智网站" } });
    const briefFile = new File(["# 需求补充\n支持房间邀请"], "brief.md", { type: "text/markdown" });
    fireEvent.change(screen.getByLabelText("选择项目文件"), { target: { files: [briefFile] } });
    expect(await screen.findByText("brief.md")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "选用模板" }));
    fireEvent.click(await screen.findByRole("button", { name: "直接使用益智答题界面" }));
    expect(controlValue(screen.getByLabelText("项目需求输入"))).toBe("做一个带即时排行榜的双人益智网站");
    expect(screen.getByText("brief.md")).toBeInTheDocument();
    expect(screen.getByText("已选模板 · 益智答题界面")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "模板：益智答题界面" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "清除已选模板" }));
    expect(screen.queryByText("已选模板 · 益智答题界面")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "选用模板" })).toBeInTheDocument();
    expect(controlValue(screen.getByLabelText("项目需求输入"))).toBe("做一个带即时排行榜的双人益智网站");
    expect(screen.getByText("brief.md")).toBeInTheDocument();
  });

  it("shows fixed left conversation header in saved project workspace", async () => {
    const journey = await openJourneyProject();
    expect(journey).toBeInTheDocument();
    const header = document.querySelector(".conversation-pane-header");
    expect(header).toBeInTheDocument();
    expect(header).toHaveTextContent("项目沟通");
    expect(header).toBeVisible();
  });

  it("supports dragging/keyboard resizing of the workspace split divider and persists width", async () => {
    window.localStorage.removeItem("specpilot.workspace.splitLeftPercent");
    await openJourneyProject();
    const resizer = screen.getByRole("separator", { name: "拖动调整左右栏宽度" });
    const layout = document.querySelector(".project-workspace-layout") as HTMLElement;
    expect(resizer).toHaveAttribute("aria-valuenow", "48");
    fireEvent.keyDown(resizer, { key: "ArrowRight" });
    expect(layout.style.getPropertyValue("--sp-split-left-width")).toBe("50.00%");
    expect(window.localStorage.getItem("specpilot.workspace.splitLeftPercent")).toBe("50.00");
    fireEvent.doubleClick(resizer);
    expect(layout.style.getPropertyValue("--sp-split-left-width")).toBe("");
    expect(window.localStorage.getItem("specpilot.workspace.splitLeftPercent")).toBeNull();
  });

  it("keeps a failed official template iframe in a retryable error state", async () => {
    const originalFetch = globalThis.fetch;
    const previewUrl = "/api/official-materials/official_template_interactive/files/template.html?inline=1";
    let probes = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url === previewUrl && init?.method === "HEAD") return { ok: ++probes > 1, status: probes > 1 ? 200 : 404 };
      return originalFetch(url, init);
    }));
    await renderApp();
    openSidebarResource("模板库");
    fireEvent.click(await screen.findByRole("button", { name: "查看益智答题界面" }));
    const dialog = screen.getByRole("dialog", { name: "益智答题界面详情" });
    fireEvent.load(within(dialog).getByTitle("益智答题界面预览"));
    expect(await within(dialog).findByText("预览加载失败")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(probes).toBe(2));
    fireEvent.load(within(dialog).getByTitle("益智答题界面预览"));
    await waitFor(() => expect(within(dialog).queryByText("预览加载失败")).not.toBeInTheDocument());
  });

  it("ties official template usage to the current prototype project", async () => {
    const artifact = prototypeFixture.artifact!;
    const originalContext = artifact.generationContext;
    artifact.generationContext = { selectedAt: "2026-10-26T00:00:00.000Z", starter: { id: officialTemplate.id, source: "official", kind: "starter", label: officialTemplate.label, description: officialTemplate.description, version: officialTemplate.release, files: [] }, assetPacks: [] };
    try {
      await openJourneyProject();
      fireEvent.click(screen.getByRole("button", { name: "展开主导航" }));
      fireEvent.click(within(openMainNavigation()).getByText("资源与工具"));
      openSidebarResource("模板库");
      expect(await screen.findByText("医疗器械公司官网当前原型使用")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "查看益智答题界面" }));
      expect(within(screen.getByRole("dialog", { name: "益智答题界面详情" })).getByText("当前原型使用：医疗器械公司官网")).toBeInTheDocument();
    } finally {
      artifact.generationContext = originalContext;
    }
  });

  it("opens the named project linked to an official template", async () => {
    const originalMaterials = project.materials;
    project.materials = [...originalMaterials, { type: "asset", label: "益智答题界面", officialMaterialId: officialTemplate.id }];
    try {
      await renderApp();
      fireEvent.click(within(openMainNavigation()).getByText("资源与工具"));
      openSidebarResource("模板库");
      expect(await screen.findByText("已加入 医疗器械公司官网")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "查看益智答题界面" }));
      fireEvent.click(within(screen.getByRole("dialog", { name: "益智答题界面详情" })).getByRole("button", { name: "查看使用项目医疗器械公司官网" }));
      fireEvent.click(await screen.findByRole("button", { name: "项目概览" }));
      expect(await screen.findByLabelText("项目黄金路径")).toBeInTheDocument();
    } finally {
      project.materials = originalMaterials;
    }
  });

  it("filters official templates by project category and search together", async () => {
    await renderApp();
    openSidebarResource("模板库");
    expect(await screen.findByRole("group", { name: "模板库分类" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /移动端与游戏/ })).toHaveTextContent("1");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /移动端与游戏/ })); });
    expect(screen.getByRole("button", { name: "查看益智答题界面" })).toBeInTheDocument();
    await act(async () => { changeControl(screen.getByLabelText("搜索官方原型模板"), { target: { value: "答题" } }); });
    expect(screen.getByRole("button", { name: "查看益智答题界面" })).toBeInTheDocument();
    await act(async () => { changeControl(screen.getByLabelText("搜索官方原型模板"), { target: { value: "SaaS" } }); });
    expect(screen.queryByRole("button", { name: "查看益智答题界面" })).not.toBeInTheDocument();
    expect(screen.getByText("没有匹配的官方模板。")).toBeInTheDocument();
  });

  it("uses a versioned company source template from the library through prototype preparation", async () => {
    companyTemplateFixtures = [{ id: "company_template_test", name: "公司后台基座", version: 2, capability: "code", manifest: { framework: "React", preserve: ["技术栈与工程目录"], replace: ["示例业务"] }, files: [{ path: "src/App.tsx", label: "App.tsx", mimeType: "text/plain", role: "component", size: 8, content: "export {}" }], createdAt: "2026-10-21", updatedAt: "2026-10-21" }];
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "选用模板" }));
    fireEvent.click(await screen.findByRole("tab", { name: /我的模板/ }));
    expect(await screen.findByRole("heading", { name: "公司前端基座" })).toBeInTheDocument();
    fireEvent.click(await within(screen.getByLabelText("我的公司模板")).findByRole("button", { name: "用于新项目" }));
    expect(await screen.findByText("已选模板 · 公司后台基座")).toBeVisible();
    changeControl(screen.getByLabelText("项目需求输入"), { target: { value: "做一个设备管理后台" } });
    const analyzeButton = screen.getByRole("button", { name: "发送需求" });
    await waitFor(() => expect(analyzeButton).toBeEnabled()); fireEvent.click(analyzeButton);
    await screen.findByRole("heading", { name: "首版设计" });
    const call = vi.mocked(fetch).mock.calls.find(([url, init]) => url === "/api/projects" && init?.method === "POST")!;
    expect(JSON.parse(String(call[1]?.body)).companyTemplateId).toBe("company_template_test");
    fireEvent.click(screen.getByRole("button", { name: "继续推进" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "生成界面原型" }));
    await waitFor(() => expect(window.location.hash).toContain("tab=prototype"));
    const advance = vi.mocked(fetch).mock.calls.find(([url, init]) => String(url).endsWith("/revisions") && init?.method === "POST")!;
    expect(JSON.parse(String(advance[1]?.body))).toMatchObject({ nextOutcome: "prototype", capabilities: ["ui"], proposalVersion: 1 });
  });

  it("reviews, edits and publishes a user prototype starter without treating it as a delivery-flow template", async () => {
    prototypeStarterFixtures = [structuredClone(generatedPrototypeStarter) as unknown as Record<string, unknown>];
    await renderApp();
    openSidebarResource("模板库");
    fireEvent.click(await screen.findByRole("tab", { name: /我的模板/ }));
    fireEvent.click(await screen.findByRole("button", { name: "查看数字益智原型样板" }));
    const draft = await screen.findByRole("dialog", { name: "数字益智原型样板原型样板" });
    changeControl(within(draft).getByLabelText("原型样板名称"), { target: { value: "数字闯关样板" } });
    fireEvent.click(within(draft).getByRole("button", { name: "保存并发布" }));
    expect(await screen.findByText("「数字闯关样板」已发布，可在项目内生成原型时选择")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/prototype-starters/prototype_starter_test/publish", expect.objectContaining({ method: "POST" }));
  });

  it("generates, reviews, publishes and uses a project template", async () => {
    await renderApp();
    changeControl(screen.getByLabelText("项目需求输入"), { target: { value: "做一个益智小游戏" } });
    fireEvent.click(screen.getByRole("button", { name: "发送需求" }));
    await screen.findByRole("heading", { name: "首版设计" });
    fireEvent.click(screen.getByRole("button", { name: "展开主导航" }));
    openSidebarResource("模板库");
    fireEvent.click(await screen.findByRole("tab", { name: /我的模板/ }));
    expect(await screen.findByText("当前还没有我的交付流程模板。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "从项目发布" }));
    const draft = await screen.findByRole("dialog", { name: "益智游戏通用模板交付流程模板" });
    changeControl(within(draft).getByLabelText("交付流程模板名称"), { target: { value: "益智闯关模板" } });
    changeControl(within(draft).getByLabelText("模板创建提示"), { target: { value: "请填写具体玩法、目标玩家、平台、关卡数量、视觉风格、素材和验收标准。" } });
    fireEvent.click(within(draft).getByRole("button", { name: "保存并发布" }));
    expect(await screen.findByText("「益智闯关模板」已发布")).toBeInTheDocument();
    const published = screen.getByRole("dialog", { name: "益智闯关模板交付流程模板" });
    fireEvent.click(within(published).getByRole("button", { name: "使用此模板" }));
    expect(await screen.findByRole("heading", { name: "聊聊你的项目" })).toBeInTheDocument();
    expect(controlValue(screen.getByLabelText("项目需求输入"))).toBe("请填写具体玩法、目标玩家、平台、关卡数量、视觉风格、素材和验收标准。");
    expect(screen.queryByRole("button", { name: "小游戏" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "发送需求" }));
    expect(fetch).toHaveBeenCalledWith("/api/projects", expect.objectContaining({ method: "POST", body: JSON.stringify({ idea: "请填写具体玩法、目标玩家、平台、关卡数量、视觉风格、素材和验收标准。", agentWorkspace: true, nativeWorkspace: true, projectType: "auto", materials: [] }) }));
  });

  it("records a revision request in the delivery workspace", async () => {
    await renderApp();
    await openSavedUnderstanding();
    fireEvent.click(await screen.findByRole("button", { name: "进入原型生成准备" }));
    fireEvent.click(await screen.findByRole("button", { name: /生成两个候选方案/ }));
    await screen.findByRole("heading", { name: "完整项目工作区" });
    changeControl(await screen.findByLabelText("继续修改项目"), { target: { value: "首页要更突出客户案例。" } });
    fireEvent.click(screen.getByRole("button", { name: "发送项目消息" }));
    expect(await screen.findByText("首页要更突出客户案例。")).toBeInTheDocument();
  });

  it("restores persisted revision history when reopening a project", async () => {
    await renderApp();
    await openSavedFixture();
    await screen.findByRole("heading", { name: "完整项目工作区" });
    fireEvent.click(screen.getByRole("button", { name: "版本记录" }));
    expect(within(document.querySelector(".change-history")!).getByText(revisionFixture.request)).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/revisions", expect.objectContaining({ method: "GET" }));
  });

  it("routes missing information into the real revision form and shows the runnable prototype artifact", async () => {
    await renderApp();
    await openSavedUnderstanding();
    fireEvent.click(await screen.findByRole("button", { name: "进入原型生成准备" }));
    fireEvent.click(await screen.findByRole("button", { name: /生成两个候选方案/ }));
    const navigation = await screen.findByRole("navigation", { name: "项目工作区导航" }, { timeout: 4000 });
    fireEvent.click(within(navigation).getByRole("button", { name: /项目概览|交付总览/ }));
    fireEvent.click(await screen.findByText("查看项目进度与检查记录", { selector: ".workbench-disclosure-title, .workbench-disclosure-title *" }));
    const supplementButtons = await screen.findAllByRole("button", { name: "补充信息" });
    fireEvent.click(supplementButtons[0]);
    expect(screen.getByRole("heading", { name: "同步修改交付物" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "原型" }));
    await screen.findByRole("button", { name: "版本记录" });
    fireEvent.click(screen.getByText("交互检查与原型文件"));
    const preview = screen.getByTitle(/可运行原型$/) as HTMLIFrameElement;
    expect(preview).toHaveAttribute("src", "/api/projects/project_test/deliverables/prototype/artifact/files/index.html?runtime=1");
    expect(preview).toHaveAttribute("sandbox", "allow-scripts allow-forms allow-modals allow-popups allow-downloads");
    expect(screen.getByRole("radiogroup", { name: "原型预览尺寸" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "新窗口打开" })).toHaveAttribute("href", "/api/projects/project_test/deliverables/prototype/artifact/files/index.html");
    expect(screen.getByRole("link", { name: "下载原型" })).toHaveAttribute("href", "/api/projects/project_test/deliverables/prototype/artifact/files/index.html?download=1");
    expect(screen.getByText("核心交互验收")).toBeInTheDocument();
    expect(screen.getByText("进入核心流程")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "批准当前版本" })).toBeDisabled();
    await act(async () => { window.dispatchEvent(new MessageEvent("message", { source: preview.contentWindow, data: { source: "specpilot-runtime", type: "ready" } })); await Promise.resolve(); });
    const runButton = screen.getByRole("button", { name: "运行全部交互" });
    await waitFor(() => expect(runButton).toBeEnabled());
    fireEvent.click(runButton);
    await act(async () => { window.dispatchEvent(new MessageEvent("message", { source: preview.contentWindow, data: { source: "specpilot-runtime", type: "suite-complete", results: [{ interactionId: "enter-flow", status: "passed", message: "交互和结果断言通过" }] } })); await Promise.resolve(); });
    expect(await screen.findByText("核心交互验收通过，可以批准当前原型。")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/projects/project_test/deliverables/prototype/validate", expect.objectContaining({ method: "POST" }));
    expect(screen.getByRole("button", { name: "批准当前版本" })).toBeEnabled();
    await flushAsyncUpdates();
  });

  it("runs only interactions pending after a scoped repair", async () => {
    const previousInteractions = structuredClone(prototypeFixture.artifact!.interactions);
    const previousValidation = prototypeFixture.prototypeValidation;
    try {
      prototypeFixture.artifact!.interactions = [
        ...previousInteractions!,
        { id: "secondary", label: "查看详情", description: "打开详情", steps: [{ action: "click", selector: "#start" }], expected: { selector: "#status", text: "核心流程已进入" } }
      ];
      prototypeFixture.prototypeValidation = {
        version: prototypeFixture.version || 1,
        passed: false,
        checkedAt: "2026-09-10T00:00:00.000Z",
        results: [{ interactionId: "enter-flow", status: "passed", message: "继承自上一版本" }],
        pendingInteractionIds: ["secondary"],
        inheritedFromVersion: 1
      };
      await renderApp();
      await openSavedFixture();
      await screen.findByRole("heading", { name: "完整项目工作区" });
      fireEvent.click(screen.getByRole("button", { name: "原型" }));
      const preview = screen.getByTitle(/可运行原型$/) as HTMLIFrameElement;
      const postMessage = vi.spyOn(preview.contentWindow!, "postMessage");
      await act(async () => { window.dispatchEvent(new MessageEvent("message", { source: preview.contentWindow, data: { source: "specpilot-runtime", type: "ready" } })); await Promise.resolve(); });
      fireEvent.click(screen.getByText("交互检查与原型文件"));
      const button = await screen.findByRole("button", { name: "重验受影响交互（1）" });
      expect(screen.getByText(/1 条待重验/)).toBeInTheDocument();
      fireEvent.click(button);
      expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "run-suite", interactions: [expect.objectContaining({ id: "secondary" })] }), "*");
    } finally {
      prototypeFixture.artifact!.interactions = previousInteractions;
      prototypeFixture.prototypeValidation = previousValidation;
    }
  });

  it("shows the visual finding that blocks prototype approval", async () => {
    prototypeFixture.prototypeValidation = { version: 1, passed: true, checkedAt: "2026-09-08T00:00:00.000Z", results: [{ interactionId: "enter-flow", status: "passed", message: "通过" }] };
    prototypeFixture.artifact!.visualReview = {
      ...structuredClone(prototypePassedVisualReview),
      overall: "attention",
      issues: ["首屏主操作层级不足"],
      findings: [{ id: "hero-action", severity: "high", category: "hierarchy", viewport: "both", target: "main", evidence: "主操作与次要入口使用相同层级", issue: "首屏主操作不突出", recommendation: "提升主操作对比度和空间层级" }]
    };

    await renderApp();
    await openSavedFixture();
    await screen.findByRole("heading", { name: "完整项目工作区" });
    fireEvent.click(screen.getByRole("button", { name: "原型" }));

    expect(await screen.findByText("视觉评审还有 1 个高优先级问题：首屏主操作不突出。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "批准当前版本" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "查看视觉评审" }));
    await waitFor(() => expect(document.activeElement).toHaveClass("prototype-visual-evidence"));
  });

  it("labels post-interaction screenshots separately from initial viewport screenshots", async () => {
    prototypeFixture.artifact!.visualReview = {
      ...structuredClone(prototypePassedVisualReview),
      stateScreenshots: [{ viewport: "mobile", width: 390, height: 844, mimeType: "image/png", dataUrl: "data:image/png;base64,c", interactionId: "enter-flow", stateId: "success", label: "成功" }]
    };
    await renderApp();
    await openSavedFixture();
    await screen.findByRole("heading", { name: "完整项目工作区" });
    fireEvent.click(screen.getByRole("button", { name: "原型" }));
    expect(await screen.findByText("交互状态证据")).toBeInTheDocument();
    expect(screen.getByAltText("手机 成功状态截图")).toBeInTheDocument();
  });

  it("shows the Brief requirement and module linked to a visual finding", async () => {
    prototypeFixture.artifact!.brief = {
      version: 2, snapshotId: "brief-ui", createdAt: "now", productType: "website", audience: ["访客"], goal: "了解产品",
      pageMap: [{ id: "home", title: "首页", purpose: "了解产品", route: "/" }], states: [],
      visualDirection: { principles: [], palette: [], typography: [], layout: [], components: [] }, acceptanceCriteria: [], facts: [], assumptions: [],
      modules: [{ id: "module-home", pageId: "home", title: "首屏产品区", purpose: "了解产品" }],
      designSystem: { source: "project-derived", label: "项目生成", tokenFiles: [] }, assetBindings: [],
      interactionRequirements: [{ id: "requirement-learn", label: "了解核心产品" }],
      viewports: [{ id: "desktop", width: 1440, height: 900, acceptanceCriteria: [] }, { id: "mobile", width: 390, height: 844, acceptanceCriteria: [] }]
    };
    prototypeFixture.artifact!.visualReview = {
      ...structuredClone(prototypePassedVisualReview), overall: "attention", issues: ["信息层级不足"],
      findings: [{ id: "product", severity: "high", category: "hierarchy", requirementIds: ["requirement-learn"], moduleIds: ["module-home"], suggestedFilePaths: ["styles.css"], verificationCommands: ["pnpm test"], evidence: "产品入口不突出", issue: "产品信息层级不足", recommendation: "强化产品入口" }]
    };
    await renderApp();
    await openSavedFixture();
    await screen.findByRole("heading", { name: "完整项目工作区" });
    fireEvent.click(screen.getByRole("button", { name: "原型" }));
    expect(await screen.findByText("要求 · 了解核心产品")).toBeInTheDocument();
    expect(screen.getByText("模块 · 首屏产品区")).toBeInTheDocument();
    expect(screen.getByText("styles.css")).toBeInTheDocument();
    expect(screen.getByText("pnpm test")).toBeInTheDocument();
    prototypeFixture.artifact!.brief = undefined;
  });

  it("keeps repair comparison visible after all visual findings are resolved", async () => {
    prototypeFixture.artifact!.repair = { baseVersion: 1, reviewCheckedAt: prototypePassedVisualReview.checkedAt, findings: [], changedFiles: ["repaired.css"] };
    prototypeFixture.version = 2;
    await renderApp();
    await openSavedFixture();
    await screen.findByRole("heading", { name: "完整项目工作区" });
    fireEvent.click(screen.getByRole("button", { name: "原型" }));
    expect(await screen.findByText("repaired.css")).toBeInTheDocument();
    fireEvent.click(screen.getByText("视觉评审与定向修复"));
    expect(await screen.findByRole("radiogroup", { name: "截图对比尺寸" })).toBeInTheDocument();
    await flushAsyncUpdates();
  });

  it("returns to a fresh homepage input from the brand mark after a project is created", async () => {
    await renderApp();
    changeControl(screen.getByLabelText("项目需求输入"), { target: { value: "一个项目" } });
    fireEvent.click(screen.getByRole("button", { name: "发送需求" }));
    await waitFor(() => expect(screen.getByRole("heading", { name: "首版设计" })).toBeInTheDocument());
    fireEvent.click(within(openMainNavigation()).getByRole("button", { name: "SpecPilot 首页" }));
    expect(controlValue(screen.getByLabelText("项目需求输入"))).toBe("");
    expect(window.location.hash).toBe("#/home");
    expect(screen.queryByText("最近项目")).toBeNull();
  });
});

it("restores a project draft and a stopped historical message, then retries that Run while preserving the next draft", async () => {
  await renderApp();
  const fallback = vi.mocked(fetch).getMockImplementation()!;
  const runId = "historical-stopped";
  const recovery = { runId, message: "停止前的问题", status: "canceled", createdAt: new Date().toISOString(), reply: "停止前的公开部分", run: { id: runId, startedAt: Date.now(), finishedAt: Date.now(), tools: [] } };
  let finish!: (response: Response) => void;
  vi.mocked(fetch).mockImplementation((url, init) => {
    if (String(url).endsWith("/conversation/runs/history")) return Promise.resolve({ ok: true, json: async () => ({ items: [recovery] }) } as Response);
    if (String(url).endsWith(`/api/conversation/runs/${runId}`)) return Promise.resolve({ ok: true, json: async () => ({ ...recovery, projectId: project.id }) } as Response);
    if (String(url).endsWith("/conversation/runs") && init?.method === "POST") return Promise.resolve({ ok: true, json: async () => ({ runId: "historical-retry-new", status: "running" }) } as Response);
    if (String(url).includes("/historical-retry-new/events")) return new Promise(resolve => { finish = resolve; });
    return fallback(url, init);
  });
  await openSavedFixture();
  expect(await screen.findByText("停止前的公开部分")).toBeInTheDocument();
  const input = screen.getByLabelText("继续修改项目");
  changeControl(input, { target: { value: "下一条独立草稿" } });
  expect(JSON.parse(window.localStorage.getItem("specpilot:conversation-drafts:v1")!)[project.id]).toBe("下一条独立草稿");
  fireEvent.click(screen.getByRole("button", { name: "继续这条消息" }));
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  const post = vi.mocked(fetch).mock.calls.find(([url, init]) => String(url).endsWith("/conversation/runs") && init?.method === "POST")!;
  expect(JSON.parse(String(post[1]!.body))).toMatchObject({ message: recovery.message, retryOfRunId: runId });
  expect(controlValue(input)).toBe("下一条独立草稿");
  const revision = { id: "recovered-revision", projectId: project.id, kind: "discussion", request: recovery.message, reply: "继续后的完整回复", createdAt: new Date().toISOString(), affectedDeliverables: [] };
  await act(async () => finish(new Response(`data: ${JSON.stringify({ type: "complete", sequence: 1, result: { revision } })}\n\n`, { headers: { "Content-Type": "text/event-stream" } })));
  expect(await screen.findByText("继续后的完整回复")).toBeInTheDocument();
  expect(controlValue(input)).toBe("下一条独立草稿");
});

it("reconnects a disconnected subscription to its original Run and discovers cancellation without starting another inference", async () => {
  await renderApp();
  const fallback = vi.mocked(fetch).getMockImplementation()!;
  let reconnect = false;
  vi.mocked(fetch).mockImplementation((url, init) => {
    if (String(url).endsWith("/conversation/runs") && init?.method === "POST") return Promise.resolve({ ok: true, json: async () => ({ runId: "disconnected-only", status: "running" }) } as Response);
    if (String(url).includes("/disconnected-only/events")) return reconnect
      ? Promise.resolve(new Response('data: {"type":"error","sequence":1,"code":"AGENT_CANCELLED","message":"本轮已停止"}\n\n', { headers: { "Content-Type": "text/event-stream" } }))
      : Promise.reject(new TypeError("offline"));
    return fallback(url, init);
  });
  await openSavedFixture();
  const input = await screen.findByLabelText("继续修改项目");
  changeControl(input, { target: { value: "连接中断的问题" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await screen.findByRole("button", { name: "重新连接" }, { timeout: 5000 });
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  changeControl(input, { target: { value: "另一条草稿" } });
  reconnect = true;
  fireEvent.click(screen.getByRole("button", { name: "重新连接" }));
  expect(await screen.findByRole("button", { name: "继续这条消息" })).toBeInTheDocument();
  expect(controlValue(input)).toBe("另一条草稿");
  expect(vi.mocked(fetch).mock.calls.filter(([url, init]) => String(url).endsWith("/conversation/runs") && init?.method === "POST")).toHaveLength(1);
});

it("keeps delivered scope view read-only with a direct return to overview and summarizes JSON repair payloads", async () => {
  const previousRequest = revisionFixture.request;
  revisionFixture.request = `需求变更「局部修复原型 v12，只处理下面选中的视觉问题。修复范围（此 JSON 是唯一允许主动修改的 Brief/交互范围）：{"brief":{"version":1},"legacyUnscoped":true,"findings":[{"id":"HIERARCHY-001","issue":"货币符号与数值被拆成两行"}],"interactions":[{"id":"alert-desktop","label":"桌面端处理库存预警"}]}`;
  try {
    await openJourneyProject();
    const scope = screen.getByRole("region", { name: "项目范围" });
    fireEvent.click(within(scope).getByRole("button", { name: "查看完整范围" }));
    expect(await screen.findByRole("heading", { name: "已确认的项目范围与边界" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /重新输入需求/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /确认理解/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "← 返回项目概览" }));
    expect(await screen.findByRole("region", { name: "当前成果" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "版本记录" }));
    const history = document.querySelector(".change-history")!;
    expect(history).toHaveTextContent("局部修复原型 v12");
    expect(history).toHaveTextContent("视觉问题：货币符号与数值被拆成两行");
    expect(within(history as HTMLElement).getByText("查看原始指令")).toBeInTheDocument();
  } finally {
    revisionFixture.request = previousRequest;
  }
});

it("binds prototype preview thumbnails strictly by version and surfaces target-aware revision labels", async () => {
  const previousVersion = prototypeFixture.version;
  const previousValidation = prototypeFixture.prototypeValidation;
  const previousReview = prototypeFixture.artifact!.visualReview;
  prototypeFixture.version = 3;
  prototypeFixture.prototypeValidation = { version: 3, passed: true, checkedAt: "2026-09-10T00:00:00.000Z", results: [{ interactionId: "enter-flow", status: "passed", message: "通过" }] };
  prototypeFixture.artifact!.visualReview = {
    ...structuredClone(prototypePassedVisualReview),
    screenshots: [{ viewport: "desktop", width: 1440, height: 900, mimeType: "image/png", dataUrl: "data:image/png;base64,iVBORw0KGgo=" }]
  };
  try {
    await renderApp();
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((url, init) => {
      if (url === "/api/projects/project_test/deliverables/prototype/versions") {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            versions: [
              { ...structuredClone(prototypeFixture), version: 1, artifact: { ...structuredClone(prototypeFixture.artifact!), visualReview: undefined } },
              structuredClone(prototypeFixture)
            ]
          })
        } as Response);
      }
      if (url === "/api/projects/project_test/deliverables/prototype/comments") {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            comments: [{ id: "comment_v1", projectId: "project_test", deliverableId: "prototype", version: 1, body: "v1 的历史评审", createdAt: "2026-08-22T00:00:00.000Z" }]
          })
        } as Response);
      }
      return fallback(url, init);
    });

    await openSavedFixture();
    const conversation = await screen.findByRole("region", { name: "项目对话时间线" });

    expect(await within(conversation).findAllByRole("button", { name: "打开原型 v3" })).not.toHaveLength(0);
    expect(within(conversation).getByRole("button", { name: "查看原型 v1" })).toBeVisible();
    expect(within(conversation).queryByRole("button", { name: "打开原型 v1" })).not.toBeInTheDocument();

    expect(within(conversation).queryByRole("radio")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "项目文档" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /技术方案/ }));
    expect(within(conversation).queryByRole("radio")).toBeNull();
  } finally {
    prototypeFixture.version = previousVersion;
    prototypeFixture.prototypeValidation = previousValidation;
    prototypeFixture.artifact!.visualReview = previousReview;
  }
});

it("previews the selected historical prototype version in the main iframe and sends its exact target version on revision", async () => {
  const previousVersion = prototypeFixture.version;
  const previousValidation = prototypeFixture.prototypeValidation;
  const previousReview = prototypeFixture.artifact!.visualReview;
  const shot23 = { viewport: "desktop" as const, width: 1440, height: 900, mimeType: "image/png" as const, dataUrl: "data:image/png;base64,iVBORw0KGgo=" };
  prototypeFixture.version = 24;
  prototypeFixture.prototypeValidation = { version: 24, passed: true, checkedAt: "2026-09-12T00:00:00.000Z", results: [{ interactionId: "enter-flow", status: "passed", message: "通过" }] };
  prototypeFixture.artifact!.visualReview = { ...structuredClone(prototypePassedVisualReview), screenshots: [shot23] };
  try {
    await renderApp();
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((url, init) => {
      if (url === "/api/projects/project_test/deliverables/prototype/versions") {
        const v23 = {
          ...structuredClone(prototypeFixture),
          version: 23,
          title: "原型 v23 历史版本",
          artifact: { ...structuredClone(prototypeFixture.artifact!), generatedAt: "2026-09-11T00:00:00.000Z", visualReview: { ...structuredClone(prototypePassedVisualReview), screenshots: [shot23] } },
          prototypeValidation: { version: 23, passed: true, checkedAt: "2026-09-11T00:00:00.000Z", results: [{ interactionId: "enter-flow", status: "passed", message: "通过" }] }
        };
        return Promise.resolve({ ok: true, json: async () => ({ versions: [structuredClone(prototypeFixture), v23] }) } as Response);
      }
      if (url === "/api/projects/project_test/deliverables/prototype/comments") {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            comments: [{ id: "comment_v23", projectId: "project_test", deliverableId: "prototype", version: 23, body: "请参考 v23 按钮布局", createdAt: "2026-09-11T10:00:00.000Z" }]
          })
        } as Response);
      }
      if (url === "/api/projects/project_test/revisions" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        const nextVersion = body.scope === "cascade" ? 26 : body.request.includes("付款") ? 26 : 25;
        const nextDeliverables = deliverableSet.map((item) => item.id === "prototype"
          ? { ...structuredClone(prototypeFixture), version: nextVersion }
          : body.scope === "cascade" ? { ...structuredClone(item), version: (item.version || 1) + 1 } : structuredClone(item));
        const advisory = body.scope === "target-only" && body.request.includes("付款")
          ? { summary: "这项修改也涉及需求说明和开发任务", affectedDeliverables: ["prd", "task"], reason: "当前仅基于选定版本更新了原型，需求说明和开发任务仍保留原版本。" }
          : undefined;
        return Promise.resolve({
          ok: true,
          json: async () => ({
            revision: {
              id: `revision_${nextVersion}`,
              projectId: "project_test",
              request: body.request,
              target: body.target,
              scope: body.scope,
              resultVersion: nextVersion,
              ...(advisory ? { cascadeAdvisory: advisory } : {}),
              affectedDeliverables: body.scope === "cascade" ? ["prd", "prototype", "technical", "plan", "task"] : ["prototype"],
              createdAt: body.scope === "cascade" ? "2026-09-12T09:00:00.000Z" : "2026-09-12T08:00:00.000Z"
            },
            deliverables: nextDeliverables
          })
        } as Response);
      }
      return fallback(url, init);
    });

    await openSavedFixture();
    const conversation = await screen.findByRole("region", { name: "项目对话时间线" });

    fireEvent.click(await within(conversation).findByRole("button", { name: "打开原型 v23" }));
    const historicalFrame = await screen.findByTitle(/可运行原型 v23$/) as HTMLIFrameElement;
    expect(historicalFrame).toHaveAttribute("src", "/api/projects/project_test/deliverables/prototype/versions/23/artifact/files/index.html?runtime=1");
    expect(screen.getByText("历史原型 · v23（当前最新 v24）")).toBeVisible();

    changeControl(within(conversation).getByLabelText("继续修改项目"), { target: { value: "把这个按钮移到底部" } });
    fireEvent.click(within(conversation).getByRole("button", { name: "发送项目消息" }));

    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url, init]) => url === "/api/projects/project_test/revisions" && init?.method === "POST")).toBe(true));
    const postCall = vi.mocked(fetch).mock.calls.find(([url, init]) => url === "/api/projects/project_test/revisions" && init?.method === "POST")!;
    expect(JSON.parse(String(postCall[1]!.body))).toEqual({
      request: "把这个按钮移到底部",
      target: { deliverableId: "prototype", version: 23 },
      scope: "target-only"
    });
    expect(await within(conversation).findByText(/基于原型 v23/)).toBeInTheDocument();
    expect(await within(conversation).findByText(/已基于 v23 生成 v25/)).toBeInTheDocument();
    expect(within(conversation).getByRole("button", { name: "打开 v25" })).toBeVisible();
    expect(within(conversation).queryByRole("button", { name: "同步更新" })).not.toBeInTheDocument();

    changeControl(within(conversation).getByLabelText("继续修改项目"), { target: { value: "把原型中的预约流程改为必须先付款" } });
    fireEvent.click(within(conversation).getByRole("button", { name: "发送项目消息" }));

    expect(await within(conversation).findByText("这项修改也涉及需求说明和开发任务")).toBeInTheDocument();
    fireEvent.click(within(conversation).getByRole("button", { name: "同步更新" }));
    const cascadeCall = vi.mocked(fetch).mock.calls.filter(([url, init]) => url === "/api/projects/project_test/revisions" && init?.method === "POST").at(-1)!;
    expect(JSON.parse(String(cascadeCall[1]!.body))).toEqual(expect.objectContaining({
      request: "把原型中的预约流程改为必须先付款",
      scope: "cascade",
      cascadeFromRevisionId: "revision_26"
    }));
    expect(await within(conversation).findByText("已同步更新")).toBeInTheDocument();
  } finally {
    prototypeFixture.version = previousVersion;
    prototypeFixture.prototypeValidation = previousValidation;
    prototypeFixture.artifact!.visualReview = previousReview;
  }
});

it("routes a requirement edit from a prototype conversation only after the user commits to it", async () => {
  await renderApp();
  await openSavedFixture();
  const chat = await screen.findByRole("region", { name: "项目对话时间线" });
  const send = (value: string) => {
    changeControl(within(chat).getByLabelText("继续修改项目"), { target: { value } });
    fireEvent.click(within(chat).getByRole("button", { name: "发送项目消息" }));
  };
  const posts = () => vi.mocked(fetch).mock.calls.filter(([url, init]) => String(url).endsWith("/revisions") && init?.method === "POST");
  const fallback = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((url, init) => {
    if (String(url).endsWith("/conversation/runs") && init?.method === "POST") return Promise.resolve(new Response(JSON.stringify({ runId: "requirement-chat" })));
    if (String(url).includes("/requirement-chat/events")) return Promise.resolve(new Response('data: {"type":"complete","sequence":1,"result":{"revision":{"id":"talk","kind":"discussion","projectId":"project_test","request":"我觉得当前需求有点复杂","reply":"会员可以考虑二期再做。","affectedDeliverables":[],"createdAt":"2026-11-23"}}}\n\n', { headers: { "Content-Type": "text/event-stream" } }));
    return fallback(url, init);
  });
  send("我觉得当前需求有点复杂");
  expect(await within(chat).findByText("会员可以考虑二期再做。")).toBeVisible();
  expect(posts()).toHaveLength(0);
  send("那就把会员放到二期，更新需求说明");
  await waitFor(() => expect(posts()).toHaveLength(1));
  expect(JSON.parse(String(posts()[0][1]?.body))).toEqual({ request: "那就把会员放到二期，更新需求说明", target: { deliverableId: "prd", version: 2 }, scope: "target-only" });
});
