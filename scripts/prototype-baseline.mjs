import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { classifyDeliveryBaseline, classifyPrototypeBaseline, summarizeBaseline } from "./prototype-baseline-status.mjs";

const baseUrl = process.env.SPECPILOT_API || "http://127.0.0.1:4317";
const configPath = resolve(process.env.SPECPILOT_BASELINE_FIXTURES || "scripts/prototype-baseline-fixtures.json");
const outputPath = resolve(process.env.SPECPILOT_BASELINE_OUTPUT || "reports/prototype-baseline.json");
const previousPath = process.env.SPECPILOT_BASELINE_PREVIOUS ? resolve(process.env.SPECPILOT_BASELINE_PREVIOUS) : undefined;
const strict = process.argv.includes("--strict") || process.env.SPECPILOT_BASELINE_STRICT === "1";
const requestedProject = process.env.SPECPILOT_BASELINE_PROJECT?.trim();
const configuredFixtures = JSON.parse(readFileSync(configPath, "utf8"));
async function fetchWithRetry(url) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok || response.status < 500) return response;
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) { lastError = error; }
    if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw lastError;
}
const projectsResponse = await fetchWithRetry(`${baseUrl}/api/projects`);
if (!projectsResponse.ok) throw new Error(`Projects HTTP ${projectsResponse.status}`);
const projects = new Map((await projectsResponse.json()).projects.map((project) => [project.id, project]));
const configuredMatches = requestedProject
  ? configuredFixtures.filter((fixture) => fixture.projectId === requestedProject || fixture.fixtureType === requestedProject)
  : configuredFixtures;
const fixtures = requestedProject && configuredMatches.length === 0 && projects.has(requestedProject)
  ? [{ fixtureType: projects.get(requestedProject)?.analysis?.projectKind || "custom", projectId: requestedProject }]
  : configuredMatches;
if (requestedProject && fixtures.length === 0) throw new Error(`未找到基线项目：${requestedProject}`);

function parseContractResult(stdout) {
  const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try { return JSON.parse(lines[index]); } catch { /* Continue to the preceding line. */ }
  }
  return undefined;
}

function summarizeVisualReview(review) {
  if (!review) return { status: "missing", overall: "missing", findings: { code: 0, asset: 0, preference: 0, unclassified: 0 }, blocking: 0 };
  const findings = { code: 0, asset: 0, preference: 0, unclassified: 0 };
  for (const finding of review.findings || []) findings[finding.resolution || "unclassified"] += 1;
  return {
    status: review.overall === "passed" ? "passed" : "attention",
    overall: review.overall,
    findings,
    blocking: (review.findings || []).filter((finding) => finding.severity === "blocker" || finding.severity === "high").length,
    checkedAt: review.checkedAt
  };
}

const report = {
  schemaVersion: 2,
  checkedAt: new Date().toISOString(),
  source: baseUrl,
  criteria: {
    viewports: ["desktop:1440x900", "mobile:390x844"],
    prototypeStatus: {
      failed: "运行器错误、缺少可运行入口/交互契约、静态质量失败、交互失败、横向溢出或坏图",
      attention: "原型运行通过，但视觉评审缺失、未通过或仍有高优先级问题",
      passed: "原型运行、交互、布局、图片、静态质量和视觉评审全部通过"
    },
    deliveryStatus: {
      failed: "原型失败，或原型到代码的实施任务、验收矩阵、映射和浏览器证据尚有缺口",
      attention: "原型需视觉关注，且下游验收覆盖已通过",
      passed: "原型质量和下游实施验收覆盖全部通过"
    }
  },
  ...(requestedProject ? { filter: requestedProject } : {}),
  fixtures: []
};

for (const fixture of fixtures) {
  try {
    const response = await fetchWithRetry(`${baseUrl}/api/projects/${fixture.projectId}/deliverables`);
    if (!response.ok) throw new Error(`Deliverables HTTP ${response.status}`);
    const payload = await response.json();
    const project = projects.get(fixture.projectId);
    const prototype = payload.deliverables.find((item) => item.id === "prototype");
    const qualityResponse = await fetchWithRetry(`${baseUrl}/api/projects/${fixture.projectId}/deliverables/prototype/quality`);
    const quality = qualityResponse.ok ? await qualityResponse.json() : undefined;
    const auditResponse = await fetchWithRetry(`${baseUrl}/api/projects/${fixture.projectId}/acceptance-audit`);
    const acceptanceAudit = auditResponse.ok ? await auditResponse.json() : undefined;
    const run = spawnSync(process.execPath, [resolve("scripts/prototype-contract-check.mjs"), fixture.projectId], {
      cwd: process.cwd(), encoding: "utf8", env: { ...process.env, SPECPILOT_API: baseUrl }, timeout: 420000
    });
    const contract = parseContractResult(run.stdout) || { checked: 0, passed: 0, layout: [], failures: [] };
    const runnerError = run.status === 0 ? undefined : (run.error?.message || run.stderr.trim().split(/\r?\n/).filter(Boolean).slice(-4).join(" | ") || `Contract check exited ${run.status}`);
    const prototypeStatus = classifyPrototypeBaseline(prototype, contract, runnerError, quality);
    const deliveryStatus = classifyDeliveryBaseline(prototypeStatus, acceptanceAudit);
    report.fixtures.push({
      fixtureType: fixture.fixtureType,
      projectId: fixture.projectId,
      project: project ? { name: project.name, type: project.type, role: project.role } : undefined,
      prototype: prototype ? { version: prototype.version || 1, status: prototype.status || "draft", briefProductType: prototype.artifact?.brief?.productType, interactionCount: prototype.artifact?.interactions?.length || 0 } : undefined,
      prototypeStatus,
      deliveryStatus,
      status: deliveryStatus,
      runtime: { checked: contract.checked, skipped: contract.skipped || 0, passed: contract.passed, failures: contract.failures || [], viewports: contract.layout || [] },
      visual: summarizeVisualReview(prototype?.artifact?.visualReview),
      quality: quality ? { version: quality.version, passed: quality.passed, issues: quality.issues || [] } : { passed: false, issues: ["静态质量报告不可用"] },
      acceptanceAudit: acceptanceAudit ? { status: acceptanceAudit.status, summary: acceptanceAudit.summary, gapCount: acceptanceAudit.gaps?.length || 0, gaps: (acceptanceAudit.gaps || []).slice(0, 12) } : { status: "gap", summary: undefined, gapCount: 1, gaps: ["验收覆盖审计不可用"] },
      ...(runnerError ? { runnerError } : {})
    });
  } catch (error) {
    report.fixtures.push({ ...fixture, prototypeStatus: "failed", deliveryStatus: "failed", status: "failed", runnerError: error instanceof Error ? error.message : "Baseline collection failed" });
  }
}

report.prototypeSummary = summarizeBaseline(report.fixtures, "prototypeStatus");
report.deliverySummary = summarizeBaseline(report.fixtures, "deliveryStatus");
report.summary = report.deliverySummary;
if (previousPath) {
  try {
    const previous = JSON.parse(readFileSync(previousPath, "utf8"));
    const previousByKey = new Map((previous.fixtures || []).map((item) => [item.projectId || item.fixtureType, item]));
    report.comparison = {
      previousPath,
      previousCheckedAt: previous.checkedAt,
      fixtures: report.fixtures.map((item) => {
        const before = previousByKey.get(item.projectId || item.fixtureType);
        const beforeFailures = (before?.runtime?.failures?.length || 0) + (before?.quality?.issues?.length || 0) + (before?.acceptanceAudit?.gapCount || before?.acceptanceAudit?.gaps?.length || 0) + (before?.runnerError ? 1 : 0);
        const afterFailures = (item.runtime?.failures?.length || 0) + (item.quality?.issues?.length || 0) + (item.acceptanceAudit?.gapCount || item.acceptanceAudit?.gaps?.length || 0) + (item.runnerError ? 1 : 0);
        return {
          fixtureType: item.fixtureType,
          projectId: item.projectId,
          beforePrototypeStatus: before?.prototypeStatus || "unknown",
          prototypeStatus: item.prototypeStatus,
          beforeDeliveryStatus: before?.deliveryStatus || before?.status || "missing",
          deliveryStatus: item.deliveryStatus,
          beforeStatus: before?.status || "missing",
          status: item.status,
          beforeFailures,
          afterFailures,
          failureDelta: afterFailures - beforeFailures
        };
      })
    };
  } catch (error) {
    report.comparison = { previousPath, error: error instanceof Error ? error.message : "无法读取对比基线" };
  }
}
writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ output: outputPath, prototypeSummary: report.prototypeSummary, deliverySummary: report.deliverySummary, comparison: report.comparison, fixtures: report.fixtures.map((item) => ({ fixtureType: item.fixtureType, projectId: item.projectId, prototypeStatus: item.prototypeStatus, deliveryStatus: item.deliveryStatus, failures: item.runtime?.failures?.length || 0, runnerError: item.runnerError })) }));
if (strict && report.deliverySummary.failed > 0) process.exitCode = 1;
