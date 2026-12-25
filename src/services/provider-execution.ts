import { embeddedProjectMemory, type EmbeddedContextOptions } from './embedded-context-compaction';
import { readWorkspaceTaskSource } from "../server/workspace-task-source";
import { providerCallSecrets } from "./provider-call-records";
import { existsSync, statSync } from "node:fs";
import type { AgentProfile, AgentRole, AgentRunState, AgentTask, AppSettings, Project, PrototypeConsistencyReview } from "../domain/project/types";
import { type DurableOptions } from "../server/process/durable-process";
import { compareWorkspaceManifests, inspectWorkspaceChangedPaths, workspaceManifest } from "../server/workspaceCheckpoint";
import { composeEnabledMcpInstructions } from "./mcpClient";
import { runEmbeddedModelAgent } from './provider-agent-loop';
import { type AgentLogHandler, type EmbeddedModelAgentOptions, createInitialAgentRunState, finishAgentRunState, isWorkspacePathAllowed } from './provider-agent-state';
import { providerProcessFailure, runCli, runCliJson } from './provider-cli';
import { providerAdapter } from './provider-adapters';
import { IMPLEMENTATION_CLI_TIMEOUT_MS, profileModel } from './provider-config';
import { callModelJson } from './provider-model-client';
import { implementationPrompt, prototypeReviewPrompt } from './provider-prompts';
import { secureCodingInstructions } from './secure-coding-policy';
import { prototypeConsistencySchema } from './provider-protocol';
import { resolveProvider } from './provider-readiness';
import { ProviderRuntimeError, throwIfCancelled } from './provider-runtime-error';
import { formatProcessLog, outputLines } from './provider-workspace-paths';
import { composeWorkflowInstructions, getWorkflowStageContext, projectSkillContext } from "./workflowRegistry";
import type { EmbeddedMcpContext } from './provider-mcp-tools';
import { startTaskCallRecord } from './provider-call-records';
import { implementationTaskContext, readTaskContextTool } from './implementation-task-context';
import { join } from 'node:path';
import { createToolOutputSpill, spillIdentitySegment } from './tool-output-spill';

export type AgentExecutionProvider = { providerId: AgentProfile["id"]; providerName: string; model?: string; role: AgentRole; routeReason: string };

export type AgentExecutionResult = { summary: string; logs: string[]; changedFiles: string[]; runState?: AgentRunState } & AgentExecutionProvider;

export async function executeWithProvider(project: Project, task: AgentTask, settings: AppSettings, signal?: AbortSignal, onProviderResolved?: (provider: AgentExecutionProvider) => void, onProviderLog?: AgentLogHandler, durable?: DurableOptions, onRunStateChange?: (runState: AgentRunState) => void, mcp?: EmbeddedMcpContext, embeddedContext: Omit<EmbeddedContextOptions, "readAuthoritativeMemory"> & { readProject?: () => Project | undefined } = {}): Promise<AgentExecutionResult> {
  throwIfCancelled(signal);
  const provider = await resolveProvider(settings, "implementation", "execution");
  const executionProvider = { providerId: provider.id, providerName: provider.name, model: provider.model || (provider.kind === "model" ? profileModel(provider, settings) : undefined), role: provider.routeRole, routeReason: provider.routeReason };
  onProviderResolved?.(executionProvider);
  const workspace = project.workspacePath || settings.workspacePath;
  if (!workspace || !existsSync(workspace) || !statSync(workspace).isDirectory()) throw new ProviderRuntimeError("WORKSPACE_INVALID", "工作区路径不存在或不是目录");
  const stage = task.runtimeRepair ? "repair" : "implementation";
  const workflow = task.workflow || getWorkflowStageContext(stage, projectSkillContext(project, stage), settings).snapshot;
  if (task.workspaceSource && !durable) throw new ProviderRuntimeError("WORKSPACE_SOURCE_INVALID", "工作区交接任务需要持久执行记录");
  const frozen = implementationTaskContext(task, task.workspaceSource ? readWorkspaceTaskSource(project, task, durable!.root, providerCallSecrets(settings)) : []);
  const taskPrompt = implementationPrompt(provider.kind === "model" ? { ...project, memory: undefined } : project, task, workspace, frozen.index)
    + composeWorkflowInstructions(workflow) + composeEnabledMcpInstructions(settings);
  const call = durable ? startTaskCallRecord(durable.root, project, task, provider, settings) : undefined;
  const { readProject, ...contextOptions } = embeddedContext;
  const runStateOptions: EmbeddedModelAgentOptions = {
    ...contextOptions,
    readAuthoritativeMemory: () => {
      const latest = readProject ? readProject() : project;
      if (!latest) throw new ProviderRuntimeError('PROJECT_NOT_FOUND', '项目不存在');
      return embeddedProjectMemory(latest, providerCallSecrets(settings), undefined, task);
    },
    callRecorder: call?.recorder,
    deadlineAt: [durable?.deadlineAt, task.deadlineAt].filter((value): value is string => Boolean(value)).sort((a, b) => Date.parse(a) - Date.parse(b))[0],
    isCurrent: durable?.isCurrent,
    outputSpill: provider.kind === "model" && durable ? createToolOutputSpill({
      directory: join(durable.root, "task-spills", spillIdentitySegment(project.id), spillIdentitySegment(task.id)),
      workspace, projectId: project.id, runId: task.id, secrets: providerCallSecrets(settings)
    }) : undefined,
    mcp: mcp ? { ...mcp, allowedServerIds: project.mcpAllowedServerIds } : undefined,
    objective: task.title,
    acceptanceCriteria: task.acceptanceCriteria,
    allowedPaths: task.allowedPaths,
    taskContextReader: frozen.files.size && provider.kind === "model" ? readTaskContextTool(frozen.files) : undefined,
    lastCheckpointId: task.checkpointId,
    initialRunState: task.runState,
    readChangedPaths: task.checkpointId ? () => inspectWorkspaceChangedPaths(project.id, task.checkpointId!, workspace) : undefined,
    onRunStateChange: (nextState) => {
      task.runState = nextState;
      onRunStateChange?.(nextState);
    }
  };
  if (provider.kind === "model") return { ...(await runEmbeddedModelAgent(provider, settings, workspace, taskPrompt, signal, onProviderLog, [], runStateOptions)), ...executionProvider };
  const prompt = secureCodingInstructions() + "\n\n" + taskPrompt;
  if (!frozen.files.size) call?.recorder.begin(prompt);
  const cliRunState = createInitialAgentRunState(runStateOptions);
  const baseline = workspaceManifest(workspace);
  cliRunState.turnCount += 1;
  runStateOptions.onRunStateChange?.(structuredClone(cliRunState));
  const inspectCliChanges = () => {
    const files = runStateOptions.readChangedPaths?.() || compareWorkspaceManifests(baseline, workspaceManifest(workspace));
    if (cliRunState.allowedPaths.length > 0) {
      const outOfScope = files.find((file) => !isWorkspacePathAllowed(workspace, file, cliRunState.allowedPaths));
      if (outOfScope) {
        finishAgentRunState(cliRunState, "paused");
        cliRunState.pauseReason = `任务已暂停：检测到范围外文件变更 "${outOfScope}"（允许范围：${cliRunState.allowedPaths.join(", ")}）`;
        cliRunState.updatedAt = new Date().toISOString();
        runStateOptions.onRunStateChange?.(structuredClone(cliRunState));
        throw new ProviderRuntimeError("AGENT_OUT_OF_SCOPE_PATH", cliRunState.pauseReason);
      }
    }
    return files;
  };
  let result: Awaited<ReturnType<typeof runCli>>;
  try {
    result = await runCli(provider, workspace, prompt, "workspace-write", IMPLEMENTATION_CLI_TIMEOUT_MS, signal, (stream, line) => {
      onProviderLog?.(formatProcessLog(stream, line));
    }, undefined, undefined, durable ? { ...durable, run: { runId: task.id, projectId: project.id, kind: "implementation" }, ...(call ? { callRecord: { id: call.id, secrets: call.secrets } } : {}) } : undefined, [], providerAdapter(provider.id).capabilities.resumableSession ? task.providerSessionId : undefined,
    undefined, undefined, undefined, undefined, frozen.files.size ? { files: frozen.files, onPrompt: text => call?.recorder.begin(text) } : undefined);
  } catch (error) {
    if ((error as { code?: string })?.code !== 'AGENT_OWNER_CHANGED') call?.recorder.finish(signal?.aborted ? 'cancelled' : (error as { code?: string })?.code === 'AGENT_TIMEOUT' ? 'timed-out' : 'failed', (error as { code?: string })?.code || 'AGENT_EXECUTION_FAILED', true);
    // A failed or cancelled process may already have changed files.
    if (!(error instanceof ProviderRuntimeError && error.code === "AGENT_OWNER_CHANGED")) {
      finishAgentRunState(cliRunState, signal?.aborted || (error as { code?: string })?.code === "AGENT_CANCELLED" ? "paused" : "failed");
      runStateOptions.onRunStateChange?.(structuredClone(cliRunState));
      inspectCliChanges();
    }
    throw error;
  }
  const files = inspectCliChanges();
  if (result.sessionId && providerAdapter(provider.id).capabilities.resumableSession) task.providerSessionId = result.sessionId;
  if (result.code !== 0) {
    finishAgentRunState(cliRunState, "failed");
    runStateOptions.onRunStateChange?.(structuredClone(cliRunState));
    throw providerProcessFailure(provider.name, result.stderr);
  }
  // A CLI exit is execution evidence, not evidence that each planned step passed.
  finishAgentRunState(cliRunState, "completed");
  runStateOptions.onRunStateChange?.(structuredClone(cliRunState));
  return { summary: result.stdout.trim().split("\n").slice(-1)[0] || `${provider.name} 已完成任务`, logs: onProviderLog ? [] : outputLines(result.stdout, result.stderr), changedFiles: files, runState: structuredClone(cliRunState), ...executionProvider };
}

export async function reviewPrototypeWithProvider(project: Project, task: AgentTask, settings: AppSettings, signal?: AbortSignal): Promise<PrototypeConsistencyReview> {
  const provider = await resolveProvider(settings, "testing", "review");
  const prompt = prototypeReviewPrompt(project, task) + composeWorkflowInstructions(getWorkflowStageContext("verification", projectSkillContext(project, "verification"), settings).snapshot) + composeEnabledMcpInstructions(settings);
  const result = provider.kind === "model"
    ? await callModelJson(provider, settings, prompt, signal)
    : await runCliJson(provider, settings, prompt, "read-only", signal);
  const parsed = prototypeConsistencySchema.safeParse(result);
  if (!parsed.success) {
    const detail = parsed.error.issues.slice(0, 3).map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`).join("；");
    throw new ProviderRuntimeError("PROTOTYPE_REVIEW_INVALID", `Agent 返回的原型一致性检查协议不完整：${detail}`);
  }
  return { ...parsed.data, checkedAt: new Date().toISOString(), providerId: provider.id, providerName: provider.name, model: provider.model || (provider.kind === "model" ? profileModel(provider, settings) : undefined), role: provider.routeRole, routeReason: provider.routeReason };
}
