import { createRequire } from "node:module";
import type { PrototypeInteraction, PrototypeInteractionResult, ValidationResult } from "../domain/project/types";
import type { ProjectService } from "../services/projectService";
import { acceptanceCriterionId } from "../domain/project/acceptanceCriteria";
import { reviewTaskSecurity, verificationStatus } from "./agentRunner";
import { readPrototypeExpected, type PrototypeExpectedSnapshot } from "./prototypeText";
export { browserAutomationReadiness } from "./browserAutomationReadiness";

export type BrowserViewport = "desktop" | "mobile" | "tablet";
export type BrowserViewportTarget = { viewport: BrowserViewport; width: number; height: number };
export const BROWSER_VIEWPORT_TARGETS: BrowserViewportTarget[] = [
  { viewport: "desktop", width: 1440, height: 900 },
  { viewport: "mobile", width: 390, height: 844 },
  { viewport: "tablet", width: 768, height: 1024 }
];
const BROWSER_OPERATION_TIMEOUT_MS = 15_000;
const BROWSER_SUITE_TIMEOUT_MS = 120_000;

type LocatorLike = {
  count(): Promise<number>;
  first(): LocatorLike;
  isVisible(): Promise<boolean>;
  click(options?: { timeout?: number }): Promise<void>;
  fill(value: string, options?: { timeout?: number }): Promise<void>;
  selectOption(value: string, options?: { timeout?: number }): Promise<void>;
  evaluate(callback: typeof readPrototypeExpected, expected: PrototypeInteraction["expected"], options?: { timeout?: number }): Promise<PrototypeExpectedSnapshot>;
  inputValue(): Promise<string>;
  getAttribute(name: string): Promise<string | null>;
};
type PageLike = {
  goto(url: string, options?: { waitUntil?: string; timeout?: number }): Promise<unknown>;
  locator(selector: string): LocatorLike;
};
type BrowserContextLike = { newPage(): Promise<PageLike>; close(): Promise<void> };
type BrowserLike = { newContext(options: { viewport: { width: number; height: number } }): Promise<BrowserContextLike>; close(): Promise<void> };
export type BrowserAutomation = { chromium: { launch(options: { headless: boolean; timeout?: number }): Promise<BrowserLike>; executablePath?(): string } };

export type BrowserScenarioMapping = { interactionId: string; acceptanceCriterionIds: string[] };
export type BrowserValidationSuite = {
  results: PrototypeInteractionResult[];
  evidence: PrototypeInteractionResult[];
  checks: Array<{ viewport: BrowserViewport; width: number; height: number; passed: boolean; interactionIds: string[] }>;
  passed: boolean;
};

export class WorkspaceBrowserValidationError extends Error {
  constructor(public readonly code: "BROWSER_VALIDATION_UNAVAILABLE" | "BROWSER_RUNTIME_REQUIRED" | "BROWSER_INTERACTIONS_REQUIRED" | "BROWSER_CONTEXT_CHANGED", message: string) {
    super(message);
    this.name = "WorkspaceBrowserValidationError";
  }
}

export async function runWorkspaceBrowserValidation(service: ProjectService, projectId: string, taskId: string, mappings: BrowserScenarioMapping[] = [], viewportNames: BrowserViewport[] = [], automation?: BrowserAutomation) {
  const project = service.get(projectId);
  const state = service.agentStatus(projectId);
  const task = state?.tasks.find((item) => item.id === taskId);
  const runtime = state?.runtime;
  if (!project || !state || !task) return undefined;
  service.assertAgentTaskPrototypeCurrent(projectId, task);
  if (runtime?.status !== "running" || !runtime.url) throw new WorkspaceBrowserValidationError("BROWSER_RUNTIME_REQUIRED", "请先启动项目运行时，再执行浏览器验收");
  const prototypeFallback = !task.prototypeArtifact && task.sourcePrototypeVersion
    ? service.getDeliverables(projectId)?.find((item) => item.id === "prototype" && (item.version || 1) === task.sourcePrototypeVersion)?.artifact
    : undefined;
  const interactions = task.prototypeArtifact?.interactions || prototypeFallback?.interactions || [];
  if (interactions.length === 0) throw new WorkspaceBrowserValidationError("BROWSER_INTERACTIONS_REQUIRED", "当前任务没有可执行的冻结原型交互契约");
  // The task package freezes its interaction-to-AC mapping at creation time.
  // Callers that do not provide a scope (the normal browser-check path) must
  // use that frozen contract rather than silently dropping AC evidence.
  const effectiveMappings: BrowserScenarioMapping[] = mappings.length
    ? mappings
    : (task.prototypeAcceptanceMappings || []);
  if (task.sourceDeliverableId === "task" && effectiveMappings.length === 0) {
    throw new WorkspaceBrowserValidationError("BROWSER_INTERACTIONS_REQUIRED", "当前任务尚未绑定原型交互，请先补充本任务映射，或运行该任务专用的浏览器测试");
  }
  const validCriterionIds = new Set((task.acceptanceCriteria || []).map((_, index) => acceptanceCriterionId(index)));
  const validInteractionIds = new Set(interactions.map((interaction) => interaction.id));
  const mappedInteractionIds = new Set(effectiveMappings.map((mapping) => mapping.interactionId));
  if (mappedInteractionIds.size !== effectiveMappings.length || effectiveMappings.some((mapping) => !validInteractionIds.has(mapping.interactionId)
    || mapping.acceptanceCriterionIds.length === 0 || mapping.acceptanceCriterionIds.some((id) => !validCriterionIds.has(id)))) {
    throw new WorkspaceBrowserValidationError("BROWSER_INTERACTIONS_REQUIRED", "浏览器验收映射无效，请选择当前原型中的交互及本任务的验收标准，每个交互只绑定一次");
  }
  const scopedInteractions = mappedInteractionIds.size ? interactions.filter((interaction) => mappedInteractionIds.has(interaction.id)) : interactions;
  if (scopedInteractions.length === 0) throw new WorkspaceBrowserValidationError("BROWSER_INTERACTIONS_REQUIRED", "当前任务的浏览器验收映射没有对应的原型交互");
  const contextSnapshot = () => {
    const prototype = service.getDeliverables(projectId)?.find(item => item.id === "prototype");
    const activeRuntime = state.runtime;
    return JSON.stringify({
      task: { status: task.status, sourcePrototypeVersion: task.sourcePrototypeVersion, prototypeArtifact: task.prototypeArtifact, acceptanceCriteria: task.acceptanceCriteria, acceptanceEvidenceMatrix: task.acceptanceEvidenceMatrix, mappings: task.prototypeAcceptanceMappings },
      prototype: { version: prototype?.version, files: prototype?.artifact?.files, interactions: prototype?.artifact?.interactions },
      runtime: { status: activeRuntime?.status, url: activeRuntime?.url, pid: activeRuntime?.pid, startedAt: activeRuntime?.startedAt, workspacePath: activeRuntime?.workspacePath }
    });
  };
  const snapshot = contextSnapshot();
  const suite = await executeWorkspaceBrowserSuite(runtime.url, scopedInteractions, viewportNames, automation);
  const latestState = service.agentStatus(projectId);
  const latestTask = latestState?.tasks.find(item => item.id === taskId);
  if (latestTask) service.assertAgentTaskPrototypeCurrent(projectId, latestTask);
  if (latestState !== state || latestTask !== task || contextSnapshot() !== snapshot) {
    throw new WorkspaceBrowserValidationError("BROWSER_CONTEXT_CHANGED", "浏览器验收期间任务、原型或运行环境已变化，结果未写回，请重新验收");
  }
  const mappingByInteraction = new Map(effectiveMappings.map((mapping) => [mapping.interactionId, mapping.acceptanceCriterionIds.filter((id) => validCriterionIds.has(id))]));
  const acceptanceCriterionIds = [...new Set(suite.results.filter((result) => result.status === "passed").flatMap((result) => mappingByInteraction.get(result.interactionId) || []))].sort();
  const acceptanceEvidence = acceptanceCriterionIds.map((criterionId) => ({ criterionId, evidenceKinds: ["browser" as const] }));
  const command = `specpilot browser-check ${task.id}`;
  const validation: ValidationResult = {
    evidenceScope: "implementation",
    kind: "test",
    command,
    status: suite.passed ? "passed" : "failed",
    output: [
      `[browser] ${suite.passed ? "passed" : "failed"}: ${suite.evidence.filter((result) => result.status === "passed").length}/${suite.evidence.filter((result) => result.status !== "skipped").length} viewport interaction results`,
      ...suite.evidence.map((result) => `${result.viewport || "unknown"} ${result.interactionId}: ${result.status} ${result.message}${result.status === "passed" && mappingByInteraction.get(result.interactionId)?.length ? ` [${mappingByInteraction.get(result.interactionId)!.join(", ")}]` : ""}`)
    ],
    ...(acceptanceCriterionIds.length ? { acceptanceCriterionIds, acceptanceEvidence } : {})
  };
  task.validations = [...(task.validations || []).filter((item) => item.command !== command), validation];
  task.tests = { passed: suite.passed ? 1 : 0, failed: suite.passed ? 0 : 1, skipped: suite.results.filter((result) => result.status === "skipped").length, coverage: 0 };
  task.verificationStatus = verificationStatus(task.validations, task.prototypeReview?.overall, task.acceptanceCriteria, task.acceptanceEvidenceMatrix, { taskId: task.id, results: state.runtime?.staleChecks ? [] : state.runtime?.checks?.results || [] });
  const blockedSecurity = task.securityReview && task.securityReview.status !== "passed";
  if (blockedSecurity) {
    task.verificationStatus = task.securityReview!.status === "failed" ? "failed" : "gaps";
    task.status = "failed";
    task.detail = task.securityReview!.summary;
  } else if (!suite.passed) {
    task.status = "failed";
    task.progress = Math.max(task.progress, 95);
    task.resumeFrom = "implementation";
    task.detail = "浏览器验收失败，需要修复实现与批准原型的交互差异";
  } else if (["failed", "interrupted", "cancelled", "awaiting-review", "done"].includes(task.status)
    && reviewTaskSecurity(state, task, task.workspacePath || runtime.workspacePath || project.runtimeConfig?.workspacePath || project.workspacePath)) {
    const pendingChanges = (task.changes || []).filter((change) => change.review === "pending");
    task.resumeFrom = undefined;
    if (pendingChanges.length > 0) {
      task.status = "awaiting-review";
      task.progress = 95;
      task.detail = `浏览器验收通过，等待逐文件审阅 ${pendingChanges.length} 项变更`;
    } else {
      task.status = "done";
      task.progress = 100;
      task.detail = task.verificationStatus === "gaps" ? "浏览器验收通过，仍有证据缺口" : "浏览器验收与文件审阅均已通过";
    }
  }
  state.validations = task.validations;
  state.tests = task.tests;
  service.updateAgentState(projectId, state);
  return { suite, validation, task };
}

export async function executeWorkspaceBrowserSuite(url: string, interactions: PrototypeInteraction[], viewportNames: BrowserViewport[] = [], automation?: BrowserAutomation): Promise<BrowserValidationSuite> {
  const playwright = automation || loadBrowserAutomation();
  const selectedViewports = viewportNames.length ? BROWSER_VIEWPORT_TARGETS.filter((target) => viewportNames.includes(target.viewport)) : BROWSER_VIEWPORT_TARGETS.filter((target) => target.viewport !== "tablet");
  const deadline = Date.now() + BROWSER_SUITE_TIMEOUT_MS;
  const browser = await withTimeout(playwright.chromium.launch({ headless: true, timeout: BROWSER_OPERATION_TIMEOUT_MS }), BROWSER_OPERATION_TIMEOUT_MS, "浏览器启动超时");
  const evidence: PrototypeInteractionResult[] = [];
  const checks: BrowserValidationSuite["checks"] = [];
  try {
    for (const target of selectedViewports) {
      if (Date.now() >= deadline) throw new WorkspaceBrowserValidationError("BROWSER_VALIDATION_UNAVAILABLE", "浏览器验收超过时间预算，已停止本轮执行");
      const viewportResults: PrototypeInteractionResult[] = [];
      for (const interaction of interactions) {
        if (interaction.viewports && !interaction.viewports.includes(target.viewport)) {
          const result = { interactionId: interaction.id, status: "skipped" as const, message: "当前视口不适用", viewport: target.viewport, phase: "applicability" as const, resetState: "not-run" as const };
          evidence.push(result); viewportResults.push(result); continue;
        }
        const context = await withTimeout(browser.newContext({ viewport: { width: target.width, height: target.height } }), BROWSER_OPERATION_TIMEOUT_MS, "浏览器上下文创建超时");
        try {
          const page = await withTimeout(context.newPage(), BROWSER_OPERATION_TIMEOUT_MS, "浏览器页面创建超时");
          await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15_000 });
          const result = await executeInteraction(page, interaction, target.viewport);
          evidence.push(result); viewportResults.push(result);
        } finally { await withTimeout(context.close(), BROWSER_OPERATION_TIMEOUT_MS, "浏览器上下文关闭超时").catch(() => undefined); }
      }
      const applicableResults = viewportResults.filter((result) => result.status !== "skipped");
      checks.push({ viewport: target.viewport, width: target.width, height: target.height, passed: applicableResults.length > 0 && applicableResults.every((result) => result.status === "passed"), interactionIds: applicableResults.map((result) => result.interactionId) });
    }
  } finally { await withTimeout(browser.close(), BROWSER_OPERATION_TIMEOUT_MS, "浏览器关闭超时").catch(() => undefined); }
  const results = interactions.map((interaction) => {
    const applicable = evidence.filter((result) => result.interactionId === interaction.id && result.status !== "skipped");
    return applicable.find((result) => result.status === "failed") || applicable[0] || { interactionId: interaction.id, status: "failed" as const, message: "缺少适用视口的浏览器证据", phase: "applicability" as const, resetState: "not-run" as const };
  });
  return { results, evidence, checks, passed: results.length > 0 && results.every((result) => result.status === "passed") };
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new WorkspaceBrowserValidationError("BROWSER_VALIDATION_UNAVAILABLE", message)), timeoutMs); })
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

async function executeInteraction(page: PageLike, interaction: PrototypeInteraction, viewport: BrowserViewport): Promise<PrototypeInteractionResult> {
  let phase: "action" | "assertion" = "action";
  try {
    for (const step of interaction.steps) {
      phase = step.action === "assert" ? "assertion" : "action";
      if (step.action === "assert") {
        if (!step.expected || step.value !== undefined) throw new Error("assert 必须提供 expected 且只读取状态");
        await assertExpected(page, step.expected);
        continue;
      }
      if (step.action === "click" && step.value !== undefined) throw new Error("click 不接受 value");
      const locator = await visibleLocator(page, step.selector);
      if (step.action === "click") await locator.click({ timeout: 5_000 });
      else if (step.action === "input") await locator.fill(step.value || "", { timeout: 5_000 });
      else if (step.action === "select") await locator.selectOption(step.value || "", { timeout: 5_000 });
      else throw new Error("未知 action：" + step.action);
      if (step.expected) { phase = "assertion"; await assertExpected(page, step.expected); }
    }
    phase = "assertion";
    await assertExpected(page, interaction.expected);
    return { interactionId: interaction.id, status: "passed", message: "浏览器交互和结果断言通过", viewport, phase: "complete", resetState: "fresh-page" };
  } catch (error) {
    return { interactionId: interaction.id, status: "failed", message: error instanceof Error ? error.message : "浏览器交互失败", viewport, phase, resetState: "fresh-page", classification: "page" };
  }
}

async function assertExpected(page: PageLike, assertion: PrototypeInteraction["expected"]) {
    await waitForAssertion(async () => {
      const expected = await visibleLocator(page, assertion.selector, assertion.hidden === true);
      const visible = await expected.isVisible();
      if (assertion.attribute && await expected.getAttribute(assertion.attribute.name) !== assertion.attribute.value) throw new Error(`结果属性不等于：${assertion.attribute.name}=${assertion.attribute.value}`);
      if (assertion.hidden === true) {
        if (visible) throw new Error(`结果仍然显示：${assertion.selector}`);
      } else if (!visible) throw new Error(`结果尚未显示：${assertion.selector}`);
      if (assertion.text !== undefined && !(await expected.evaluate(readPrototypeExpected, assertion, { timeout: 500 })).textMatches) throw new Error(`结果文字不包含：${assertion.text}`);
      if (assertion.value !== undefined && await expected.inputValue() !== assertion.value) throw new Error(`结果值不等于：${assertion.value}`);
    });
}

async function waitForAssertion(assertion: () => Promise<void>, timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try { return await assertion(); }
    catch (error) {
      if (Date.now() >= deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

async function visibleLocator(page: PageLike, selector: string, allowHidden = false, timeoutMs = 3_000) {
  const locator = page.locator(selector).first();
  await waitForAssertion(async () => {
    if (await locator.count() === 0) throw new Error(`未找到元素：${selector}`);
    if (!allowHidden && !await locator.isVisible()) throw new Error(`元素不可见：${selector}`);
  }, timeoutMs);
  return locator;
}

function loadBrowserAutomation(): BrowserAutomation {
  const require = createRequire(import.meta.url);
  const candidates = [process.env.PLAYWRIGHT_MODULE, "playwright"].filter(Boolean) as string[];
  for (const candidate of candidates) {
    try { return require(candidate) as BrowserAutomation; } catch { /* try the next configured runtime */ }
  }
  throw new WorkspaceBrowserValidationError("BROWSER_VALIDATION_UNAVAILABLE", "未找到 Playwright 浏览器运行时");
}
