import type { EmbeddedContextOptions } from './embedded-context-compaction';
import { relative, resolve } from "node:path";
import type { AgentRunState, AgentRunStep } from "../domain/project/types";
import { safePath } from './provider-workspace-paths';
import type { EmbeddedMcpContext } from './provider-mcp-tools';
import type { AgentCallRecorder } from '../server/process/agent-call-records.mjs';
import type { ModelTool, ModelRequestOptions } from './provider-model-client';
import type { ToolOutputSpill } from './tool-output-spill';

export type AgentLogHandler = (entry: string) => void;

/** Probe a detached child without sending it a signal. EPERM still means the process exists. */


export type EmbeddedModelAgentOptions = EmbeddedContextOptions & {
  isCurrent?: () => boolean;
  readOnly?: boolean;
  reasoningEffort?: 'low' | 'medium' | 'high';
  readUserMessages?: () => Array<{ id: string; message: string }>;
  onUserMessagesRead?: (ids: string[]) => void;
  onContextPressure?: (pressure: { chars: number; bytes: number; estimatedTokens: number; budget: number }) => void;
  outputSpill?: ToolOutputSpill;
  outputInlineChars?: number;
  modelRetry?: Pick<ModelRequestOptions, "maxRetries" | "retryBaseMs" | "retryMaxDelayMs" | "idleTimeoutMs">;
  modelTimeoutMs?: number;
  commandTimeoutMs?: number;
  commandTerminationGraceMs?: number;
  deadlineAt?: string | number;
  commandRunner?: (command: string, environment: NodeJS.ProcessEnv, timeoutMs: number) => Promise<{ code: number | null; stdout: string; stderr: string }>;
  callRecorder?: AgentCallRecorder;
  objective?: string;
  nonGoals?: string[];
  acceptanceCriteria?: string[];
  allowedPaths?: string[];
  lastCheckpointId?: string;
  maxTurns?: number;
  maxToolCalls?: number;
  maxRepeatedCalls?: number;
  initialRunState?: AgentRunState;
  onRunStateChange?: (runState: AgentRunState) => void;
  readChangedPaths?: () => string[];
  mcp?: EmbeddedMcpContext;
  mode?: "workspace-conversation";
  taskContextReader?: ModelTool;
};

export function createInitialAgentRunState(options: EmbeddedModelAgentOptions = {}): AgentRunState {
  const now = new Date().toISOString();
  if (options.initialRunState) {
    const cloned = structuredClone(options.initialRunState);
    if (options.objective) cloned.objective = options.objective;
    if (options.nonGoals?.length) cloned.nonGoals = [...options.nonGoals];
    if (options.allowedPaths) cloned.allowedPaths = [...options.allowedPaths];
    if (options.lastCheckpointId) cloned.lastCheckpointId = options.lastCheckpointId;
    if (options.maxTurns) cloned.maxTurns = options.maxTurns;
    if (options.maxToolCalls) cloned.maxToolCalls = options.maxToolCalls;
    for (const step of cloned.plan) {
      if (step.status === "blocked") step.status = "running";
      if (step.status === "unreported") step.status = "pending";
    }
    const active = cloned.plan.find((step) => step.status === "running") || cloned.plan.find((step) => step.status === "pending") || cloned.plan[0];
    if (active) {
      if (active.status === "pending") active.status = "running";
      cloned.currentStep = active.id;
    }
    cloned.status = "running";
    cloned.pauseReason = undefined;
    cloned.updatedAt = now;
    return cloned;
  }
  const criteria = (options.acceptanceCriteria || []).map((item) => item.trim()).filter(Boolean);
  const plan: AgentRunStep[] = options.mode === "workspace-conversation" ? [] : [
    { id: "S1", title: "读取工作区与目标上下文", status: "running", evidence: [] },
    ...(criteria.length > 0
      ? [
          ...criteria.map((criterion, index) => ({
            id: `S${index + 2}`,
            title: `落实目标：${criterion}`,
            status: "pending" as const,
            evidence: [] as string[]
          })),
          {
            id: `S${criteria.length + 2}`,
            title: "运行验证命令并确认验收证据",
            status: "pending" as const,
            evidence: [] as string[]
          }
        ]
      : [
          { id: "S2", title: "按目标完成受控文件修改", status: "pending" as const, evidence: [] as string[] },
          { id: "S3", title: "运行验证命令并确认结果", status: "pending" as const, evidence: [] as string[] }
        ])
  ];
  return {
    objective: options.objective?.trim() || "完成工作区指定任务并通过验证",
    nonGoals: options.nonGoals?.length
      ? [...options.nonGoals]
      : [
          "不得访问或修改允许路径范围外的文件",
          "避免无进展循环；检查与重试命令按需重新执行",
          "不得偏离第 1 步原始目标增加无关特性"
        ],
    plan,
    currentStep: plan[0]?.id ?? "conversation",
    allowedPaths: options.allowedPaths ? [...options.allowedPaths] : [],
    turnCount: 0,
    maxTurns: options.maxTurns ?? 16,
    toolCallCount: 0,
    maxToolCalls: options.maxToolCalls ?? 48,
    workspaceRevision: 0,
    repeatedCalls: {},
    toolLedger: [],
    lastCheckpointId: options.lastCheckpointId,
    status: "running",
    updatedAt: now
  };
}

/** Process termination never substitutes for per-step completion evidence. */
export function finishAgentRunState(runState: AgentRunState, status: Exclude<AgentRunState["status"], "running">) {
  runState.status = status;
  for (const step of runState.plan) {
    if (status === "completed" && (step.status === "running" || step.status === "pending")) step.status = "unreported";
    else if (step.status === "running") step.status = "blocked";
  }
  runState.updatedAt = new Date().toISOString();
}

export function formatAgentRunStateSummary(runState: AgentRunState): string {
  // Old persisted runs may still contain active steps after their process ended.
  const snapshot = structuredClone(runState);
  if (snapshot.status !== "running") finishAgentRunState(snapshot, snapshot.status);
  runState = snapshot;
  const planLines = runState.plan
    .map((step) => `- [${step.status === "unreported" ? "未上报" : step.status}] ${step.id}: ${step.title}${step.evidence.length ? `（工具记录：${step.evidence.slice(-3).join("；")}）` : ""}`)
    .join("\n");
  const allowedLine = runState.allowedPaths.length ? runState.allowedPaths.join(", ") : "工作区内全部文件";
  return [
    "【Agent Run State 持久化状态摘要（原始目标、范围与执行预算）】",
    `- 原始目标 (Objective): ${runState.objective}`,
    `- 禁止事项 (Non-Goals): ${runState.nonGoals.join("；")}`,
    `- 允许路径 (Allowed Paths): ${allowedLine}`,
    `- ${runState.status === "running" ? "当前步骤 (Current Step)" : "最后步骤位置（当前无步骤运行）"}: ${runState.currentStep}`,
    `- 预算进度 (Budget): 轮次 ${runState.turnCount}/${runState.maxTurns} · 工具调用 ${runState.toolCallCount}/${runState.maxToolCalls} · 工作区版本 v${runState.workspaceRevision}`,
    "- 可选进度报告与已有证据 (Plan):",
    planLines,
    "未上报表示没有逐步完成报告，不代表成功或失败；步骤报告不等于系统验收通过。"
  ].join("\n");
}

export function canonicalizeToolArguments(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalizeToolArguments(item)).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => {
      const normalized = key === "path" && typeof item === "string"
        ? item.trim().replace(/\\/g, "/").replace(/^\.\//, "") || "."
        : item;
      return `${JSON.stringify(key)}:${canonicalizeToolArguments(normalized)}`;
    }).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function computeToolCallFingerprint(toolName: string, args: Record<string, unknown>, stepId: string, workspaceRevision: number): string {
  return `${toolName}::${canonicalizeToolArguments(args)}::${stepId}::v${workspaceRevision}`;
}

export function isWorkspacePathAllowed(workspace: string, candidatePath: string, allowedPaths?: string[]): boolean {
  const resolved = safePath(workspace, candidatePath);
  if (!resolved) return false;
  if (!allowedPaths || allowedPaths.length === 0) return true;
  const rel = relative(resolve(workspace), resolved).replace(/\\/g, "/");
  if (!rel || rel === ".") return true;
  return allowedPaths.some((pattern) => {
    const norm = pattern.trim().replace(/\\/g, "/").replace(/^\.\//, "");
    if (!norm || norm === "." || norm === "**" || norm === "**/*") return true;
    if (norm.endsWith("/**")) {
      const prefix = norm.slice(0, -3).replace(/\/+$/, "");
      return rel === prefix || rel.startsWith(`${prefix}/`);
    }
    if (norm.endsWith("/*")) {
      const prefix = norm.slice(0, -2).replace(/\/+$/, "");
      if (!rel.startsWith(`${prefix}/`)) return false;
      return !rel.slice(prefix.length + 1).includes("/");
    }
    if (norm.includes("*")) {
      const regexSource = `^${norm.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, ".*").replace(/\*/g, "[^/]*")}$`;
      return new RegExp(regexSource).test(rel);
    }
    const prefix = norm.replace(/\/+$/, "");
    return rel === prefix || rel.startsWith(`${prefix}/`);
  });
}

export function completeRunStateStep(runState: AgentRunState, input: Record<string, unknown>) {
  const step = runState.plan.find(item => item.id === runState.currentStep);
  if (!step || input.stepId !== step.id || step.status !== "running") throw new Error("只可报告当前运行步骤完成，禁止跳过待完成步骤");
  if (typeof input.evidence !== "string" || !step.evidence.includes(input.evidence)) throw new Error("完成报告必须引用当前步骤的一条成功工具记录");
  if (step === runState.plan.at(-1) && !step.evidence.some(item => item.startsWith("run_command("))) throw new Error("最后步骤需要成功执行验证命令的记录");
  step.status = "done";
  const next = runState.plan.find(item => item.status !== "done");
  if (next) { next.status = "running"; runState.currentStep = next.id; }
  return `已记录 ${step.id} 完成报告；${next ? `下一步骤 ${next.id}` : "步骤报告已齐全，等待系统验收"}`;
}

export function recordRunStateStepEvidence(runState: AgentRunState, toolName: string, parsedArgs: Record<string, unknown>) {
  const target = String(parsedArgs.path || parsedArgs.command || ".").slice(0, 120);
  const entry = `${toolName}(${target})`;
  const step = runState.plan.find((item) => item.id === runState.currentStep) || runState.plan[0];
  if (step && !step.evidence.includes(entry)) {
    step.evidence.push(entry);
  }
}
