import { createHash } from "node:crypto";
import type { AgentTask, ExecutionControlBaseline, Project } from "../domain/project/types";
import type { PersistedState } from "../server/stateStore";
import { validationCommandsForTask } from "../server/validationCommands";
import { tryReadCheckpointManifest } from "../server/workspaceCheckpoint";
import {
  distillRuleProposals,
  experienceMatches,
  formatProposalsForSkillPrompt,
  type BenchmarkCohort,
  type EvolutionSample,
  type RecordedBenchmarkRun,
  type RuleDistillationProposal
} from "./evolutionDistillation";

export type { BenchmarkCohort };
export type BenchmarkRunRecord = RecordedBenchmarkRun;

export type CohortMetricsSummary = {
  runCount: number;
  successRate: number;
  firstPassRate: number;
  regressionRate: number;
  verificationPassRate: number;
  avgRepairAttempts: number;
  avgDurationMs: number;
};

export type UncontrolledCohortMismatch = {
  sampleId: string;
  mismatches: string[];
};

export type RsiCohortComparison = {
  comparisonStatus: "sufficient" | "paired-low-sample" | "insufficient-matched-samples";
  minMatchedPairs: number;
  matchedPairCount: number;
  matchedSampleIds: string[];
  uncontrolledSampleIds: string[];
  rejectedMismatches: UncontrolledCohortMismatch[];
  baseline: CohortMetricsSummary;
  rsi: CohortMetricsSummary;
  deltas: {
    successRateDelta: number;
    firstPassRateDelta: number;
    regressionRateDelta: number;
    avgRepairAttemptsDelta: number;
    avgDurationMsDelta: number;
  };
};

export type ProviderBenchmarkSummary = CohortMetricsSummary & {
  providerId: string;
  model?: string;
};

export type FixedRsiScenarioCheck = {
  id: string;
  projectKind: string;
  passed: boolean;
  detail: string;
};

export type RsiBenchmarkReport = {
  schemaVersion: 1;
  generatedAt: string;
  fixedMechanisms: {
    passedCount: number;
    totalCount: number;
    checks: FixedRsiScenarioCheck[];
  };
  cohortComparison: RsiCohortComparison;
  providers: ProviderBenchmarkSummary[];
};

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

export function summarizeCohortRuns(runs: BenchmarkRunRecord[]): CohortMetricsSummary {
  const count = runs.length;
  if (count === 0) {
    return {
      runCount: 0,
      successRate: 0,
      firstPassRate: 0,
      regressionRate: 0,
      verificationPassRate: 0,
      avgRepairAttempts: 0,
      avgDurationMs: 0
    };
  }
  const sum = runs.reduce(
    (acc, item) => ({
      success: acc.success + (item.success ? 1 : 0),
      firstPass: acc.firstPass + (item.firstPass ? 1 : 0),
      regressed: acc.regressed + (item.regressed ? 1 : 0),
      verified: acc.verified + (item.verificationPassed ? 1 : 0),
      repairs: acc.repairs + Math.max(0, item.repairAttempts),
      duration: acc.duration + Math.max(0, item.durationMs)
    }),
    { success: 0, firstPass: 0, regressed: 0, verified: 0, repairs: 0, duration: 0 }
  );
  return {
    runCount: count,
    successRate: round4(sum.success / count),
    firstPassRate: round4(sum.firstPass / count),
    regressionRate: round4(sum.regressed / count),
    verificationPassRate: round4(sum.verified / count),
    avgRepairAttempts: round4(sum.repairs / count),
    avgDurationMs: Math.round(sum.duration / count)
  };
}

export function missingControlFields(run: BenchmarkRunRecord): string[] {
  const missing: string[] = [];
  if (!run.sampleId?.trim()) missing.push("sampleId");
  if (!run.inputFingerprint?.trim()) missing.push("inputFingerprint");
  if (!run.codeBaseline?.trim()) missing.push("codeBaseline");
  if (!run.providerId?.trim() || run.providerId === "unknown") missing.push("providerId");
  if (!run.model?.trim()) missing.push("model");
  if (!run.acceptanceFingerprint?.trim()) missing.push("acceptanceFingerprint");
  return missing;
}

function controlKey(run: BenchmarkRunRecord): string {
  return [
    run.sampleId,
    run.inputFingerprint || "",
    run.codeBaseline || "",
    run.providerId,
    run.model || "",
    run.acceptanceFingerprint || ""
  ].join("::");
}

function diffControlFields(baselineRun: BenchmarkRunRecord, rsiRun: BenchmarkRunRecord): string[] {
  const fields: string[] = [];
  if ((baselineRun.inputFingerprint || "") !== (rsiRun.inputFingerprint || "")) fields.push("inputFingerprint");
  if ((baselineRun.codeBaseline || "") !== (rsiRun.codeBaseline || "")) fields.push("codeBaseline");
  if (baselineRun.providerId !== rsiRun.providerId) fields.push("providerId");
  if ((baselineRun.model || "") !== (rsiRun.model || "")) fields.push("model");
  if ((baselineRun.acceptanceFingerprint || "") !== (rsiRun.acceptanceFingerprint || "")) fields.push("acceptanceFingerprint");
  return fields;
}

export function compareRsiCohorts(
  runs: BenchmarkRunRecord[],
  options?: { minMatchedPairs?: number }
): RsiCohortComparison {
  const minMatchedPairs = Math.max(1, options?.minMatchedPairs ?? 5);
  const baselineRuns = runs.filter((item) => item.cohort === "baseline");
  const rsiRuns = runs.filter((item) => item.cohort === "rsi");
  // Missing control variables make a run uncomparable; never match on empty strings.
  const comparableBaseline = baselineRuns.filter((item) => missingControlFields(item).length === 0);
  const comparableRsi = rsiRuns.filter((item) => missingControlFields(item).length === 0);
  const baselineControlKeys = new Set(comparableBaseline.map(controlKey));
  const matchedControlKeys = new Set(comparableRsi.map(controlKey).filter((key) => baselineControlKeys.has(key)));
  const matchedBaselineScope = comparableBaseline.filter((item) => matchedControlKeys.has(controlKey(item)));
  const matchedRsiScope = comparableRsi.filter((item) => matchedControlKeys.has(controlKey(item)));
  const matchedSampleIds = [...new Set(matchedRsiScope.map((item) => item.sampleId))].sort();

  const rejectedMismatches: UncontrolledCohortMismatch[] = [];
  const rsiBySample = new Map<string, BenchmarkRunRecord[]>();
  for (const run of rsiRuns) {
    const list = rsiBySample.get(run.sampleId) || [];
    list.push(run);
    rsiBySample.set(run.sampleId, list);
  }
  const matchedSampleSet = new Set(matchedSampleIds);
  for (const [sampleId, sampleRsiRuns] of [...rsiBySample.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (matchedSampleSet.has(sampleId)) continue;
    const sampleBaselineRuns = baselineRuns.filter((item) => item.sampleId === sampleId);
    const mismatchSet = new Set<string>();
    for (const run of [...sampleBaselineRuns, ...sampleRsiRuns]) {
      for (const field of missingControlFields(run)) mismatchSet.add(`missing:${field}`);
    }
    for (const baseRun of sampleBaselineRuns) {
      for (const rsiRun of sampleRsiRuns) {
        if (missingControlFields(baseRun).length === 0 && missingControlFields(rsiRun).length === 0) {
          diffControlFields(baseRun, rsiRun).forEach((field) => mismatchSet.add(field));
        } else {
          for (const field of diffControlFields(baseRun, rsiRun)) {
            if (!mismatchSet.has(`missing:${field}`)) mismatchSet.add(field);
          }
        }
      }
    }
    if (mismatchSet.size > 0 && (sampleBaselineRuns.length > 0 || sampleRsiRuns.some((run) => missingControlFields(run).length > 0))) {
      rejectedMismatches.push({ sampleId, mismatches: [...mismatchSet].sort() });
    }
  }
  const uncontrolledSampleIds = rejectedMismatches.map((item) => item.sampleId);

  const hasMatched = matchedControlKeys.size > 0;
  const baseline = summarizeCohortRuns(hasMatched ? matchedBaselineScope : comparableBaseline);
  const rsi = summarizeCohortRuns(hasMatched ? matchedRsiScope : comparableRsi);
  const comparisonStatus = !hasMatched
    ? "insufficient-matched-samples"
    : matchedControlKeys.size < minMatchedPairs
      ? "paired-low-sample"
      : "sufficient";
  return {
    comparisonStatus,
    minMatchedPairs,
    matchedPairCount: matchedControlKeys.size,
    matchedSampleIds,
    uncontrolledSampleIds,
    rejectedMismatches,
    baseline,
    rsi,
    deltas: hasMatched
      ? {
          successRateDelta: round4(rsi.successRate - baseline.successRate),
          firstPassRateDelta: round4(rsi.firstPassRate - baseline.firstPassRate),
          regressionRateDelta: round4(rsi.regressionRate - baseline.regressionRate),
          avgRepairAttemptsDelta: round4(rsi.avgRepairAttempts - baseline.avgRepairAttempts),
          avgDurationMsDelta: Math.round(rsi.avgDurationMs - baseline.avgDurationMs)
        }
      : {
          successRateDelta: 0,
          firstPassRateDelta: 0,
          regressionRateDelta: 0,
          avgRepairAttemptsDelta: 0,
          avgDurationMsDelta: 0
        }
  };
}

export function summarizeProviderPerformance(runs: BenchmarkRunRecord[]): ProviderBenchmarkSummary[] {
  const grouped = new Map<string, BenchmarkRunRecord[]>();
  for (const run of runs) {
    const key = `${run.providerId}::${run.model || ""}`;
    const list = grouped.get(key) || [];
    list.push(run);
    grouped.set(key, list);
  }
  return [...grouped.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, groupRuns]) => ({
      providerId: groupRuns[0].providerId,
      ...(groupRuns[0].model ? { model: groupRuns[0].model } : {}),
      ...summarizeCohortRuns(groupRuns)
    }));
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function shortHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 12);
}

type WorkspaceManifestLike = Record<string, { hash: string; binary: boolean }>;

function materialDigestEntries(project: Project, task: AgentTask) {
  const snapshots = task.materialSnapshots || [];
  const snapshotsById = new Map(snapshots.map((item) => [item.materialId, item]));
  const projectMaterialsById = new Map(
    (project.materials || []).filter((item) => item.id).map((item) => [item.id!, item])
  );
  const digestMaterial = (
    item: Partial<{
      materialId: string;
      id: string;
      version: number;
      purpose: string;
      sourceKind: string;
      sourceUrl: string;
      label: string;
      mimeType: string;
      size: number;
      storageKey: string;
      content: string;
      officialFiles: Array<{ path: string; role: string; mimeType: string; size: number; content: string }>;
    }>
  ) => ({
    id: item.materialId || item.id || "",
    version: item.version || 0,
    purpose: item.purpose || "",
    sourceKind: item.sourceKind || "",
    sourceUrl: item.sourceUrl || "",
    label: item.label || "",
    mimeType: item.mimeType || "",
    size: item.size || 0,
    storageKey: item.storageKey || "",
    contentHash: item.content !== undefined ? sha256Hex(item.content) : "",
    officialFiles: (item.officialFiles || [])
      .map((file) => ({
        path: file.path,
        role: file.role,
        mimeType: file.mimeType,
        size: file.size,
        contentHash: sha256Hex(file.content || "")
      }))
      .sort((a, b) => a.path.localeCompare(b.path))
  });

  if (task.materialIds?.length) {
    return [...task.materialIds]
      .sort()
      .map((id) => {
        const snapshot = snapshotsById.get(id);
        const material = projectMaterialsById.get(id);
        return snapshot ? digestMaterial(snapshot) : material ? digestMaterial(material) : { id };
      });
  }
  if (snapshots.length > 0) {
    return snapshots.map(digestMaterial).sort((a, b) => a.id.localeCompare(b.id));
  }
  return (project.materials || []).map(digestMaterial).sort((a, b) => a.id.localeCompare(b.id) || a.label.localeCompare(b.label));
}

type EffectiveValidationCommand = { kind: string; command: string };

function computeTaskControlFingerprints(
  project: Project,
  task: AgentTask,
  manifest?: WorkspaceManifestLike,
  effectiveCommands?: EffectiveValidationCommand[]
) {
  const inputFingerprint = shortHash({
    projectId: project.id,
    sourceIdea: project.sourceIdea || "",
    summary: project.summary || "",
    scope: project.scope || [],
    missing: project.missing || [],
    plannedTaskId: task.plannedTaskId || "",
    title: task.title,
    sourceDeliverableId: task.sourceDeliverableId || "",
    sourceDeliverableVersion: task.sourceDeliverableVersion || 0,
    implementationMode: task.implementationMode || "",
    allowedPaths: (task.allowedPaths || []).slice().sort(),
    runtimeRepair: Boolean(task.runtimeRepair),
    materials: materialDigestEntries(project, task)
  });
  const verificationRequirements = (task.verificationRequirements || [])
    .map((req) => ({
      taskIndex: req.taskIndex,
      status: req.status,
      command: req.command?.trim() || "",
      instruction: req.instruction.trim(),
      evidenceKinds: [...(req.evidenceKinds || [])].sort()
    }))
    .sort((a, b) =>
      `${a.taskIndex}:${a.status}:${a.command}:${a.instruction}`.localeCompare(
        `${b.taskIndex}:${b.status}:${b.command}:${b.instruction}`
      )
    );
  const resolvedCommands = (
    effectiveCommands ??
    validationCommandsForTask(
      {
        testCommand: project.runtimeConfig?.testCommand || "",
        lintCommand: project.runtimeConfig?.lintCommand || "",
        typecheckCommand: project.runtimeConfig?.typecheckCommand || "",
        buildCommand: project.runtimeConfig?.buildCommand || ""
      },
      task.workspacePath || project.workspacePath,
      task.verificationRequirements
    )
  )
    .map((entry) => ({ kind: entry.kind, command: entry.command.trim() }))
    .sort((a, b) => a.kind.localeCompare(b.kind));
  const acceptanceFingerprint = shortHash({
    criteria: task.acceptanceCriteria || [],
    matrix: task.acceptanceEvidenceMatrix || [],
    verificationRequirements,
    validationCommands: resolvedCommands,
    runtimeChecks: {
      startCommand: project.runtimeConfig?.startCommand?.trim() || "",
      port: project.runtimeConfig?.port || 0,
      pageCheckPath: project.runtimeConfig?.pageCheckPath?.trim() || "",
      apiHealthCheckPath: project.runtimeConfig?.apiHealthCheckPath?.trim() || "",
      databaseCheckCommand: project.runtimeConfig?.databaseCheckCommand?.trim() || ""
    }
  });
  const codeBaseline = manifest
    ? shortHash({
        projectKind: project.analysis?.projectKind || project.type || "unknown",
        implementationTarget: task.implementationTarget || "auto",
        sourcePrototypeVersion: task.sourcePrototypeVersion || 0,
        companyTemplate: project.companyTemplate
          ? {
              name: project.companyTemplate.name,
              version: project.companyTemplate.version,
              files: (project.companyTemplate.files || [])
                .map((file) => ({ path: file.path, contentHash: sha256Hex(file.content || "") }))
                .sort((a, b) => a.path.localeCompare(b.path))
            }
          : "",
        contextVersions: (task.implementationContext || [])
          .map((item) => ({
            id: item.id,
            version: item.version,
            contentHash: sha256Hex(item.lines.join("\n"))
          }))
          .sort((a, b) => a.id.localeCompare(b.id)),
        workspaceFiles: Object.entries(manifest)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([path, entry]) => [path, entry.hash, Boolean(entry.binary)])
      })
    : undefined;
  return {
    inputFingerprint,
    ...(codeBaseline ? { codeBaseline } : {}),
    acceptanceFingerprint
  };
}

export function freezeTaskControlBaseline(
  project: Project,
  task: AgentTask,
  manifest: WorkspaceManifestLike,
  checkpointId?: string,
  options?: { effectiveCommands?: EffectiveValidationCommand[] }
): ExecutionControlBaseline {
  const fingerprints = computeTaskControlFingerprints(project, task, manifest, options?.effectiveCommands);
  return {
    inputFingerprint: fingerprints.inputFingerprint,
    codeBaseline: fingerprints.codeBaseline!,
    acceptanceFingerprint: fingerprints.acceptanceFingerprint,
    capturedAt: new Date().toISOString(),
    workspaceFileCount: Object.keys(manifest).length,
    ...(checkpointId ? { checkpointId } : {})
  };
}

export function taskControlFingerprints(
  project: Project,
  task: AgentTask,
  options?: { workspaceManifest?: WorkspaceManifestLike; effectiveCommands?: EffectiveValidationCommand[] }
) {
  if (task.controlBaseline && !options?.workspaceManifest && !options?.effectiveCommands) {
    return {
      inputFingerprint: task.controlBaseline.inputFingerprint,
      codeBaseline: task.controlBaseline.codeBaseline,
      acceptanceFingerprint: task.controlBaseline.acceptanceFingerprint
    };
  }
  const manifest = options?.workspaceManifest ?? tryReadCheckpointManifest(project.id, task.checkpointId);
  return computeTaskControlFingerprints(project, task, manifest, options?.effectiveCommands);
}

function taskRunCohort(task: AgentTask): BenchmarkCohort {
  return (task.appliedEvolutionRules?.length || 0) > 0 ? "rsi" : "baseline";
}

export function buildTaskBenchmarkRun(
  project: Project,
  task: AgentTask,
  samples: EvolutionSample[] = []
): BenchmarkRunRecord {
  const projectKind = project.analysis?.projectKind || project.type || "unknown";
  const sampleMatches = samples.filter(
    (sample) => sample.projectId === project.id && (sample.targetIdentifier === task.id || sample.targetIdentifier === task.title)
  );
  const repairAttempts = sampleMatches.reduce((max, sample) => Math.max(max, sample.repairAttempts), task.runtimeRepair ? 1 : 0);
  const verificationPassed = task.verificationStatus === "passed";
  const success = task.status === "done" && verificationPassed;
  const regressed = Boolean(task.stale) || task.status === "failed" || task.verificationStatus === "failed";
  const appliedRules = task.appliedEvolutionRules || [];
  const fingerprints = taskControlFingerprints(project, task);
  return {
    sampleId: `${project.id}:${task.plannedTaskId || task.title.split("｜")[0] || task.id}`,
    taskId: task.id,
    ...fingerprints,
    projectKind,
    providerId: task.providerId || "unknown",
    ...(task.model ? { model: task.model } : {}),
    cohort: taskRunCohort(task),
    ...(appliedRules.length ? {
      appliedRuleIds: appliedRules.map((item) => item.id),
      appliedRuleVersions: appliedRules.map((item) => `${item.id}@${item.ruleVersion}`)
    } : {}),
    success,
    firstPass: success && repairAttempts === 0,
    regressed,
    repairAttempts,
    durationMs: task.durationMs || 0,
    verificationPassed,
    recordedAt: task.finishedAt || new Date().toISOString()
  };
}

export function mergeBenchmarkRuns(
  persisted: BenchmarkRunRecord[],
  extracted: BenchmarkRunRecord[]
): BenchmarkRunRecord[] {
  const byKey = new Map<string, BenchmarkRunRecord>();
  const keyFor = (run: BenchmarkRunRecord) =>
    run.taskId ? `${run.cohort}::${run.taskId}` : `${run.cohort}::${controlKey(run)}::${run.recordedAt || ""}`;
  for (const run of extracted) byKey.set(keyFor(run), run);
  for (const run of persisted) byKey.set(keyFor(run), run);
  return [...byKey.values()];
}

export function extractTaskBenchmarkRuns(
  state: Pick<PersistedState, "projects" | "agents">,
  samples: EvolutionSample[] = []
): BenchmarkRunRecord[] {
  const projectById = new Map(state.projects.map((project) => [project.id, project]));
  const runs: BenchmarkRunRecord[] = [];
  for (const [projectId, agentState] of Object.entries(state.agents || {})) {
    const project = projectById.get(projectId);
    if (!project) continue;
    for (const task of agentState.tasks || []) {
      if (task.status === "queued" || task.status === "running") continue;
      runs.push(buildTaskBenchmarkRun(project, task, samples));
    }
  }
  return runs;
}

export function evaluateFixedRsiScenarios(): FixedRsiScenarioCheck[] {
  const uiSamples: EvolutionSample[] = [
    {
      id: "bench_s1",
      projectId: "proj_website_1",
      targetKind: "prototype",
      targetIdentifier: "interactive-prototype",
      source: "multi-attempt-repair",
      repairAttempts: 2,
      initialErrors: ["移动端 390px 存在横向溢出 (overflow)"],
      resolvedDiffSummary: ["styles.css"],
      context: { skillName: "interactive-prototype", projectKind: "website", capabilities: ["ui"] },
      capturedAt: "2026-11-10T00:00:00.000Z"
    },
    {
      id: "bench_s2",
      projectId: "proj_saas_1",
      targetKind: "prototype",
      targetIdentifier: "interactive-prototype",
      source: "multi-attempt-repair",
      repairAttempts: 3,
      initialErrors: ["390 视口布局错位与横向溢出"],
      resolvedDiffSummary: ["layout.css"],
      context: { skillName: "interactive-prototype", projectKind: "saas", capabilities: ["ui", "http-api"] },
      capturedAt: "2026-11-10T01:00:00.000Z"
    },
    {
      id: "bench_s3",
      projectId: "proj_tool_1",
      targetKind: "task",
      targetIdentifier: "fullstack-implementation",
      source: "multi-attempt-repair",
      repairAttempts: 2,
      initialErrors: ["SyntaxError: Cannot find module / ESM export 缺失"],
      resolvedDiffSummary: ["src/index.ts", "package.json"],
      context: { skillName: "fullstack-implementation", projectKind: "cli", capabilities: ["cli", "library"] },
      capturedAt: "2026-11-10T02:00:00.000Z"
    },
    {
      id: "bench_s4",
      projectId: "proj_lib_2",
      targetKind: "task",
      targetIdentifier: "fullstack-implementation",
      source: "multi-attempt-repair",
      repairAttempts: 2,
      initialErrors: ["ESM import 未导出公共入口"],
      resolvedDiffSummary: ["src/index.ts"],
      context: { skillName: "fullstack-implementation", projectKind: "library", capabilities: ["library"] },
      capturedAt: "2026-11-10T03:00:00.000Z"
    }
  ];

  const distilled = distillRuleProposals(uiSamples);
  const singleProjectOnly = distillRuleProposals([uiSamples[0]]);
  const gatedBeforeActivation = formatProposalsForSkillPrompt(distilled, "interactive-prototype", 3, {
    projectKind: "website",
    capabilities: ["ui"]
  });

  const activated: RuleDistillationProposal[] = distilled.map((proposal) => ({ ...proposal, status: "active" }));
  const websitePrompt = formatProposalsForSkillPrompt(activated, "interactive-prototype", 3, {
    projectKind: "website",
    capabilities: ["ui"]
  });
  const saasPrompt = formatProposalsForSkillPrompt(activated, "interactive-prototype", 3, {
    projectKind: "saas",
    capabilities: ["ui", "http-api"]
  });
  const toolPrompt = formatProposalsForSkillPrompt(activated, "interactive-prototype", 3, {
    projectKind: "cli",
    capabilities: ["cli"]
  });
  const nonUiImplPrompt = formatProposalsForSkillPrompt(activated, "fullstack-implementation", 3, {
    projectKind: "library",
    capabilities: ["library"]
  });

  const uiRule = activated.find((item) => item.target.identifier === "interactive-prototype");
  const headlessNoUiLeak = uiRule ? !experienceMatches(uiRule, { projectKind: "library", capabilities: ["library"] }) : false;

  return [
    {
      id: "recurrence-threshold",
      projectKind: "cross-product",
      passed: singleProjectOnly.length === 0 && distilled.length >= 2,
      detail: `单样本提炼 ${singleProjectOnly.length} 条，双独立样本提炼 ${distilled.length} 条`
    },
    {
      id: "governance-gate",
      projectKind: "cross-product",
      passed: gatedBeforeActivation === "" && websitePrompt.includes("历史高代价经验反哺规则"),
      detail: "未批准规则零注入；激活后进入对应上下文"
    },
    {
      id: "ui-scoping-website-saas",
      projectKind: "website+saas",
      passed: websitePrompt.includes("390") && saasPrompt.includes("390") && toolPrompt === "",
      detail: "移动端溢出规则仅匹配 website/saas UI，不注入 CLI"
    },
    {
      id: "non-ui-esm-isolation",
      projectKind: "tool-app+non-ui",
      passed: nonUiImplPrompt.includes("模块系统") && headlessNoUiLeak,
      detail: "ESM 模块规则命中 tool/non-ui 实现，且 UI 规则零泄漏到无界面任务"
    }
  ];
}

export function runRsiBenchmark(
  runs: BenchmarkRunRecord[],
  options?: { minMatchedPairs?: number }
): RsiBenchmarkReport {
  const checks = evaluateFixedRsiScenarios();
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    fixedMechanisms: {
      passedCount: checks.filter((item) => item.passed).length,
      totalCount: checks.length,
      checks
    },
    cohortComparison: compareRsiCohorts(runs, options),
    providers: summarizeProviderPerformance(runs)
  };
}
