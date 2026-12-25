import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import type { AppliedEvolutionRuleRecord } from "../domain/project/types";

export type EvolutionSampleSource =
  | "multi-attempt-repair"
  | "user-rejection"
  | "review-file-rejection";

export interface EvolutionSample {
  id: string;
  projectId: string;
  projectName?: string;
  targetKind: "prototype" | "task";
  targetIdentifier: string;
  source: EvolutionSampleSource;
  repairAttempts: number;
  initialErrors: string[];
  resolvedDiffSummary: string[];
  context: {
    skillName?: string;
    starterId?: string;
    projectKind?: string;
    capabilities?: string[];
  };
  capturedAt: string;
}

export interface RuleDistillationProposal {
  id: string;
  target: {
    type: "skill" | "starter";
    identifier: string;
  };
  category: "negative-constraint" | "contract-preservation" | "validation-prerequisite";
  rationale: string;
  suggestedRule: string;
  evidenceSampleIds: string[];
  status: "proposed" | "active" | "applied" | "dismissed";
  createdAt: string;
  applicability?: { projectKinds: string[]; capabilities: string[]; patternIndex: number };
}

export type ExperienceContext = { projectKind?: string; capabilities: string[]; failureText?: string };

export function evolutionDirectoryPath(root = process.env.SPECPILOT_DATA_DIR || ".specpilot"): string {
  return join(root, "evolution");
}

export function evolutionSamplesPath(evolutionDir = evolutionDirectoryPath()): string {
  return join(evolutionDir, "distillation-samples.json");
}

export type BenchmarkCohort = "baseline" | "rsi";

export type RecordedBenchmarkRun = {
  sampleId: string;
  taskId?: string;
  inputFingerprint?: string;
  codeBaseline?: string;
  acceptanceFingerprint?: string;
  projectKind: string;
  providerId: string;
  model?: string;
  cohort: BenchmarkCohort;
  appliedRuleIds?: string[];
  appliedRuleVersions?: string[];
  success: boolean;
  firstPass: boolean;
  regressed: boolean;
  repairAttempts: number;
  durationMs: number;
  verificationPassed: boolean;
  recordedAt?: string;
};

export function evolutionProposalsPath(evolutionDir = evolutionDirectoryPath()): string {
  return join(evolutionDir, "distillation-proposals.json");
}

export function evolutionBenchmarkRunsPath(evolutionDir = evolutionDirectoryPath()): string {
  return join(evolutionDir, "benchmark-runs.json");
}

function writeJsonAtomically(filePath: string, value: unknown) {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  chmodSync(temporaryPath, 0o600);
  renameSync(temporaryPath, filePath);
}

function evolutionSampleFingerprint(sample: Pick<EvolutionSample, "projectId" | "targetKind" | "targetIdentifier" | "source" | "initialErrors">) {
  return createHash("sha256")
    .update(JSON.stringify({
      projectId: sample.projectId,
      targetKind: sample.targetKind,
      targetIdentifier: sample.targetIdentifier,
      source: sample.source,
      initialErrors: [...sample.initialErrors]
        .map((error) => error.replace(/\s+/g, " ").trim().toLowerCase())
        .sort()
    }))
    .digest("hex");
}

export function readEvolutionSamples(samplesPath: string): EvolutionSample[] {
  try {
    if (!existsSync(samplesPath)) return [];
    const parsed = JSON.parse(readFileSync(samplesPath, "utf8")) as unknown;
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (item): item is EvolutionSample =>
          Boolean(
            item &&
              typeof item.id === "string" &&
              typeof item.projectId === "string" &&
              typeof item.targetKind === "string" &&
              Array.isArray(item.initialErrors)
          )
      );
    }
  } catch {
    // Malformed sample file resets cleanly without throwing
  }
  return [];
}

export function readEvolutionProposals(proposalsPath: string): RuleDistillationProposal[] {
  try {
    if (!existsSync(proposalsPath)) return [];
    const parsed = JSON.parse(readFileSync(proposalsPath, "utf8")) as unknown;
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (item): item is RuleDistillationProposal =>
          Boolean(
            item &&
              typeof item.id === "string" &&
              item.target &&
              typeof item.suggestedRule === "string"
          )
      );
    }
  } catch {
    // Malformed proposal file resets cleanly
  }
  return [];
}

export function isHighCostSample(
  sample: Pick<EvolutionSample, "repairAttempts" | "source">
): boolean {
  return (
    sample.repairAttempts >= 2 ||
    sample.source === "user-rejection" ||
    sample.source === "review-file-rejection"
  );
}

export function recordEvolutionSample(
  samplesPath: string,
  sampleInput: Omit<EvolutionSample, "id" | "capturedAt"> & {
    id?: string;
    capturedAt?: string;
  },
  maxSamples = 50
): EvolutionSample | undefined {
  if (!isHighCostSample(sampleInput)) {
    return undefined;
  }
  const current = readEvolutionSamples(samplesPath);
  const now = sampleInput.capturedAt || new Date().toISOString();
  const id =
    sampleInput.id ||
    `sample_${Date.now()}_${createHash("sha256")
      .update(`${sampleInput.projectId}:${sampleInput.targetIdentifier}:${now}`)
      .digest("hex")
      .slice(0, 8)}`;

  const cleanSample: EvolutionSample = {
    id,
    projectId: sampleInput.projectId,
    projectName: sampleInput.projectName?.trim() || undefined,
    targetKind: sampleInput.targetKind,
    targetIdentifier: sampleInput.targetIdentifier,
    source: sampleInput.source,
    repairAttempts: Math.max(1, sampleInput.repairAttempts),
    initialErrors: sampleInput.initialErrors
      .map((e) => e.trim())
      .filter(Boolean)
      .slice(0, 10),
    resolvedDiffSummary: sampleInput.resolvedDiffSummary
      .map((f) => f.trim())
      .filter(Boolean)
      .slice(0, 20),
    context: {
      skillName: sampleInput.context.skillName?.trim() || undefined,
      starterId: sampleInput.context.starterId?.trim() || undefined,
      projectKind: sampleInput.context.projectKind?.trim() || undefined,
      capabilities: sampleInput.context.capabilities?.slice(0, 10)
    },
    capturedAt: now
  };

  const fingerprint = evolutionSampleFingerprint(cleanSample);
  const duplicate = current.find((sample) => evolutionSampleFingerprint(sample) === fingerprint);
  if (duplicate) return duplicate;

  const nextList = [...current, cleanSample].slice(-Math.max(1, maxSamples));
  writeJsonAtomically(samplesPath, nextList);
  return cleanSample;
}

type PatternRule = {
  predicate: (text: string) => boolean;
  category: RuleDistillationProposal["category"];
  ruleTemplate: (targetName: string) => string;
  rationaleTemplate: (count: number) => string;
};

const PATTERN_RULES: PatternRule[] = [
  {
    predicate: (text) =>
      /selector|选择器|interactions|specpilot-interactions|找不到元素|契约丢失/i.test(text),
    category: "contract-preservation",
    ruleTemplate: () =>
      "所有交互契约必须仅绑定入口页中真实存在的稳定选择器；禁止在多页面场景中跨页面引用子页专属 DOM 或覆写现有交互契约 ID。",
    rationaleTemplate: (count) =>
      `在 ${count} 次高代价修复样本中，交互选择器脱节或契约丢失导致多轮复试。`
  },
  {
    predicate: (text) =>
      /overflow|横向溢出|移动端|390|viewports?|破损|布局错位/i.test(text),
    category: "negative-constraint",
    ruleTemplate: () =>
      "复核移动端（390×844）的页面级横向溢出；按既有设计体系选择换行、自适应网格或局部滚动，保留画布、代码和表格等有意设置的滚动容器，不用全局 overflow:hidden 掩盖问题。",
    rationaleTemplate: (count) =>
      `在 ${count} 次高代价修复样本中，移动端横向溢出或视口自适应失效导致了重试修复。`
  },
  {
    predicate: (text) =>
      /ESM|export|import|未导出|SyntaxError|Cannot find module|node:test/i.test(text),
    category: "validation-prerequisite",
    ruleTemplate: () =>
      "沿用已有模块系统并验证公共入口实际可导入；存在 package.json 时核对 exports/main 与实现一致。以真实调用、返回值和错误路径测试证明导出契约，不通过新增无关框架来修复模块错误。",
    rationaleTemplate: (count) =>
      `在 ${count} 次高代价修复样本中，ESM 导出缺失或模块引用错误阻断了自动化测试。`
  },
  {
    predicate: (text) =>
      /用户退回|人工拒绝|reviewReason|业务不符|缺少需求/i.test(text),
    category: "contract-preservation",
    ruleTemplate: () =>
      "生成的交付物与代码实现严禁偏离已冻结的需求范围；涉及业务边界变更时必须在 PRD/方案中声明，不得擅自替用户做未确认的业务假设。",
    rationaleTemplate: (count) =>
      `在 ${count} 次人工审阅退回样本中，业务边界或需求偏离导致交付物被用户拒绝。`
  }
];

export function distillRuleProposals(samples: EvolutionSample[]): RuleDistillationProposal[] {
  const highCost = samples.filter(isHighCostSample);
  if (!highCost.length) return [];

  const proposals: RuleDistillationProposal[] = [];
  const groups = new Map<string, EvolutionSample[]>();

  for (const sample of highCost) {
    // A sample can teach both a general skill and the selected Starter. Keep
    // both projections so Starter-specific regressions are not swallowed by
    // the broader skill bucket.
    const keys = [
      sample.context.skillName ? `skill:${sample.context.skillName}` : undefined,
      sample.context.starterId ? `starter:${sample.context.starterId}` : undefined
    ].filter((key): key is string => Boolean(key));
    if (!keys.length) {
      keys.push(sample.targetKind === "prototype" ? "skill:interactive-prototype" : "skill:fullstack-implementation");
    }
    for (const key of keys) {
      const existing = groups.get(key) || [];
      existing.push(sample);
      groups.set(key, existing);
    }
  }

  for (const [key, groupSamples] of groups.entries()) {
    const [targetTypeStr, identifier] = key.split(":");
    const targetType = targetTypeStr === "starter" ? ("starter" as const) : ("skill" as const);
    for (const pattern of PATTERN_RULES) {
      const matchingSamples = groupSamples.filter((s) =>
        s.initialErrors.some((e) => pattern.predicate(e))
      );
      // A single failure is evidence, not a reusable rule. Require recurrence
      // across two independent projects before creating a proposal.
      const independentSamples = matchingSamples.filter(
        (sample, index, list) => list.findIndex((candidate) => candidate.projectId === sample.projectId) === index
      );
      if (independentSamples.length < 2) continue;

      const ruleText = pattern.ruleTemplate(identifier);
      const applicability = {
        projectKinds: [...new Set(matchingSamples.flatMap((sample) => sample.context.projectKind ? [sample.context.projectKind] : []))].sort(),
        capabilities: [...new Set(matchingSamples.flatMap((sample) => sample.context.capabilities || []))].sort(),
        patternIndex: PATTERN_RULES.indexOf(pattern)
      };
      const proposalHash = createHash("sha256")
        .update(JSON.stringify({ key, category: pattern.category, ruleText, applicability }))
        .digest("hex")
        .slice(0, 10);

      proposals.push({
        id: `prop_${proposalHash}`,
        target: {
          type: targetType,
          identifier
        },
        category: pattern.category,
        rationale: pattern.rationaleTemplate(independentSamples.length),
        suggestedRule: ruleText,
        evidenceSampleIds: independentSamples.map((s) => s.id),
        status: "proposed",
        applicability,
        createdAt: new Date().toISOString()
      });
    }
  }

  return proposals;
}

export function saveEvolutionProposals(
  proposalsPath: string,
  proposals: RuleDistillationProposal[]
): RuleDistillationProposal[] {
  const previous = readEvolutionProposals(proposalsPath);
  const previousById = new Map(previous.map((proposal) => [proposal.id, proposal]));
  const merged = proposals.map((proposal) => {
    const existing = previousById.get(proposal.id);
    return existing ? { ...proposal, status: existing.status, createdAt: existing.createdAt } : proposal;
  });
  const currentIds = new Set(merged.map((proposal) => proposal.id));
  // A new applicability scope needs review, but must not erase a previously
  // approved narrower scope or the user's dismissal decision.
  merged.push(...previous.filter((proposal) => !currentIds.has(proposal.id) && proposal.status !== "proposed"));
  writeJsonAtomically(proposalsPath, merged);
  return merged;
}

/** Explicit governance transition; proposed rules never affect a prompt. */
export function setEvolutionProposalStatus(
  proposalsPath: string,
  proposalId: string,
  status: RuleDistillationProposal["status"]
): RuleDistillationProposal | undefined {
  const proposals = readEvolutionProposals(proposalsPath);
  const target = proposals.find((proposal) => proposal.id === proposalId);
  if (!target) return undefined;
  target.status = status;
  writeJsonAtomically(proposalsPath, proposals);
  return target;
}

export function evolutionProposalVersion(proposal: RuleDistillationProposal): string {
  return createHash("sha256")
    .update(JSON.stringify({
      id: proposal.id,
      target: proposal.target,
      category: proposal.category,
      suggestedRule: proposal.suggestedRule,
      applicability: proposal.applicability || null
    }))
    .digest("hex")
    .slice(0, 12);
}

export function selectActiveProposals(
  proposals: RuleDistillationProposal[],
  targetType: "skill" | "starter",
  identifier: string,
  maxItems = 3,
  context?: ExperienceContext
): RuleDistillationProposal[] {
  return proposals
    .filter(
      (p) =>
        p.status === "active" &&
        p.target.type === targetType &&
        p.target.identifier === identifier &&
        experienceMatches(p, context)
    )
    .sort((a, b) => a.id.localeCompare(b.id))
    .slice(0, Math.max(0, Math.min(3, maxItems)));
}

export function collectAppliedEvolutionRules(
  proposals: RuleDistillationProposal[],
  targets: Array<{ targetType: "skill" | "starter"; identifier: string; maxItems?: number }>,
  context?: ExperienceContext,
  appliedAt = new Date().toISOString()
): AppliedEvolutionRuleRecord[] {
  const seen = new Set<string>();
  const records: AppliedEvolutionRuleRecord[] = [];
  for (const target of targets) {
    for (const proposal of selectActiveProposals(proposals, target.targetType, target.identifier, target.maxItems ?? 3, context)) {
      const key = `${proposal.target.type}:${proposal.target.identifier}:${proposal.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      records.push({
        id: proposal.id,
        targetType: proposal.target.type,
        targetId: proposal.target.identifier,
        category: proposal.category,
        ruleVersion: evolutionProposalVersion(proposal),
        appliedAt
      });
    }
  }
  return records;
}

export function readEvolutionBenchmarkRuns(filePath = evolutionBenchmarkRunsPath()): RecordedBenchmarkRun[] {
  if (!existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    return Array.isArray(parsed) ? (parsed as RecordedBenchmarkRun[]) : [];
  } catch {
    return [];
  }
}

export function appendEvolutionBenchmarkRun(
  filePath = evolutionBenchmarkRunsPath(),
  run: RecordedBenchmarkRun
): RecordedBenchmarkRun[] {
  const runs = readEvolutionBenchmarkRuns(filePath).filter(
    (item) => !(run.taskId && item.taskId === run.taskId && item.cohort === run.cohort)
  );
  runs.push({ ...run, recordedAt: run.recordedAt || new Date().toISOString() });
  writeJsonAtomically(filePath, runs.slice(-500));
  return runs;
}

export function formatProposalsForSkillPrompt(
  proposals: RuleDistillationProposal[],
  skillName: string,
  maxItems = 3,
  context?: ExperienceContext
): string {
  const active = selectActiveProposals(proposals, "skill", skillName, maxItems, context);
  if (!active.length) return "";
  const lines = active.map(
    (p, idx) => `${idx + 1}. [防错经验反哺 ${p.id}@${evolutionProposalVersion(p)}] ${p.suggestedRule.slice(0, 600)}（样本：${p.evidenceSampleIds.slice(0, 4).join(", ")}）`
  );
  return `\n\n## 历史高代价经验反哺规则（基于多次跨项目修复沉淀）：\n${lines.join("\n")}`;
}

export function formatProposalsForStarterPrompt(
  proposals: RuleDistillationProposal[],
  starterId: string,
  maxItems = 3,
  context?: ExperienceContext
): string {
  const active = selectActiveProposals(proposals, "starter", starterId, maxItems, context);
  if (!active.length) return "";
  const lines = active.map(
    (p, idx) => `${idx + 1}. [样板防错约束 ${p.id}@${evolutionProposalVersion(p)}] ${p.suggestedRule.slice(0, 600)}（样本：${p.evidenceSampleIds.slice(0, 4).join(", ")}）`
  );
  return `\n\n## 样板高代价经验防错（基于多次跨项目修复沉淀）：\n${lines.join("\n")}`;
}

/** Unknown legacy scope is retained for review, not broadcast to every job. */
export function experienceMatches(proposal: RuleDistillationProposal, context?: ExperienceContext): boolean {
  if (!context) return true; // Read-only legacy formatting; runtime always passes context.
  const scope = proposal.applicability;
  if (!scope || !Number.isInteger(scope.patternIndex) || !PATTERN_RULES[scope.patternIndex]) return false;
  if (scope.projectKinds.length && !scope.projectKinds.includes(context.projectKind || "")) return false;
  if (scope.capabilities.length && !scope.capabilities.some((item) => context.capabilities.includes(item))) return false;
  // Selector/layout experiences never belong to a headless task, even when a
  // historical mixed sample omitted its capability metadata.
  if ([0, 1].includes(scope.patternIndex) && !context.capabilities.includes("ui")) return false;
  if (context.failureText?.trim() && !PATTERN_RULES[scope.patternIndex].predicate(context.failureText)) return false;
  return new Set(proposal.evidenceSampleIds).size >= 2;
}
