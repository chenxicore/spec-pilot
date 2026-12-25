import { authoritativeMemoryText, createEmbeddedContextCompactor } from './embedded-context-compaction';
import { FileMutationGuard, type FileReadObservation } from './file-mutation-guard';
import { existsSync, readFileSync, realpathSync } from "node:fs";
import type { AgentProfile, AgentRunState, AgentToolCallLedgerEntry, AppSettings } from "../domain/project/types";
import { compareWorkspaceManifests, workspaceManifest } from "../server/workspaceCheckpoint";
import { type AgentLogHandler, type EmbeddedModelAgentOptions, canonicalizeToolArguments, finishAgentRunState, completeRunStateStep, computeToolCallFingerprint, createInitialAgentRunState, formatAgentRunStateSummary, isWorkspacePathAllowed, recordRunStateStepEvidence } from './provider-agent-state';
import { tryJson } from './provider-json';
import { type ModelMessage, type ModelMessageContent, type ModelTool, requestModel } from './provider-model-client';
import { type ProcessOutputHandler, runProcess } from './provider-process';
import { ProviderRuntimeError, throwIfCancelled } from './provider-runtime-error';
import { listFiles, nowTime, safePath, safeWorkspacePath } from './provider-workspace-paths';
import { fileEditTool } from './provider-file-edit';
import { embeddedMcpTools } from './provider-mcp-tools';
import { executionSandboxModeFromEnvironment } from '../server/process/execution-sandbox';
import { secureCodingInstructions } from './secure-coding-policy';
import { boundedToolOutput, cleanToolOutput } from './tool-output-spill';
import { providerCallSecrets } from './provider-call-records';

export async function runEmbeddedModelAgent(
  profile: AgentProfile,
  settings: AppSettings,
  workspace: string,
  prompt: string,
  signal?: AbortSignal,
  onProviderLog?: AgentLogHandler,
  imagePaths: string[] = [],
  options: EmbeddedModelAgentOptions = {}
): Promise<{ summary: string; logs: string[]; changedFiles: string[]; runState: AgentRunState }> {
  throwIfCancelled(signal);
  const secrets = providerCallSecrets(settings);
  const logs: string[] = [];
  const emitLog = (entry: string) => {
    const safe = cleanToolOutput(entry, secrets).text;
    logs.push(safe);
    onProviderLog?.(safe);
  };
  const runState = createInitialAgentRunState({
    ...options,
    objective: options.objective || prompt.split("\n")[0]?.slice(0, 200) || "完成指定任务"
  });
  // Historical ledgers may predate Spill. Bound and filter them before their
  // first publication; cached old outputs must not reintroduce large content.
  const projectOutput = (name: string, text: string) => boundedToolOutput(name, text, { store: options.outputSpill, secrets, inlineChars: options.outputInlineChars });
  for (const entry of runState.toolLedger) {
    entry.lastOutput = entry.toolName === "read_tool_output" ? cleanToolOutput(entry.lastOutput, secrets).text : projectOutput(entry.toolName, entry.lastOutput);
    entry.canonicalArgs = cleanToolOutput(entry.canonicalArgs, secrets).text;
  }
  const guard = new FileMutationGuard(workspace, signal, { deferReads: true, allowedPaths: runState.allowedPaths, onDrift: () => { runState.workspaceRevision += 1; } });
  const successfulEntries = new WeakSet<AgentToolCallLedgerEntry>();
  // File receipts are invocation-local; old repetition counts must not prevent
  // the mandatory fresh read when resuming a persisted run. Total budgets remain.
  const fileAttempts = new Map<string, number>();
  const readAttemptPaths = new Map<string, string>();
  const spillReads = new Map<string, FileReadObservation>();
  type VisibleRead = { observation: FileReadObservation; spans: Array<[number, number]>; restore?: boolean };
  const pendingReads: VisibleRead[] = [];
  const visibleReads = new WeakMap<ModelMessage, VisibleRead>();
  const compactor = createEmbeddedContextCompactor({ ...options, secrets, store: options.outputSpill });
  const maxRepeatedCalls = options.maxRepeatedCalls ?? 3;
  const baseline = workspaceManifest(workspace);
  const readChangedPaths = options.readChangedPaths || (() => compareWorkspaceManifests(baseline, workspaceManifest(workspace)));
  const conversation = options.mode === "workspace-conversation";
  const baseSystemPrompt = conversation
    ? "你是项目工作区助手。咨询可以直接回答，无需编辑或提交步骤；按本轮请求选用工具。工作区外仅通过 read_task_context 读取索引中的只读参考资料。\n" + secureCodingInstructions()
    : "你是 SpecPilot 内置 Coding Agent。只能在指定工作区内工作。" + (options.taskContextReader ? "工作区外仅通过 read_task_context 读取当前任务的冻结资料。" : "") + "按任务目标自主选择读取、修改和验证工具。complete_step 是可选进度报告，若使用则 evidence 引用真实成功工具记录；无需凑齐报告或遵循固定步骤才回复。说明实际产出、验证结果和未完成项；平台另行验收结果。\n\n" + secureCodingInstructions();
  // Do not publish arbitrary command chunks: credentials can cross chunks or
  // lines. The settled full result is filtered before any model/ledger output.
  let tools = embeddedTools(workspace, signal, undefined, options.commandRunner, secrets, guard, options);
  if (options.taskContextReader) tools.push(options.taskContextReader);
  if (!options.readOnly) tools.push(...embeddedMcpTools(settings, options.mcp, signal));
  if (options.readOnly) tools = tools.filter(tool => !["write_file", "edit_file", "run_command"].includes(tool.definition.function.name));
  if (options.outputSpill) tools.push(options.outputSpill.tool);
  if (!conversation) tools.push({
    definition: { type: "function", function: { name: "complete_step", description: "可选：按顺序报告当前步骤完成，引用本步骤成功工具记录；系统另行验证验收标准", parameters: { type: "object", properties: { stepId: { type: "string" }, evidence: { type: "string" } }, required: ["stepId", "evidence"], additionalProperties: false } } },
    execute: async input => completeRunStateStep(runState, input)
  });
  const fileGuardGuidance = '\n文件工具实行先读后改：read_file 支持 startLine/endLine。edit_file 只改完整已读的目标行；write_file 覆盖已有文件须完整读取。Spill 只展示头尾，不代表全文已读，请按 read_tool_output 的 nextOffset 分页或按行读齐。文件变化后重新 read_file；新建和成功修改后的内容可连续编辑。仅覆盖这些文件工具，命令/脚本/MCP 等仍按原隔离与变更核查。';
  const visualContent: ModelMessageContent = imagePaths.length
    ? [{ type: "text", text: `${prompt}\n\n工作区：${workspace}\n${conversation ? "" : "图片与 VISUAL-INPUTS.json 顺序一致；"}先观察图像的布局、层级、颜色和组件，再读取项目文件。` }, ...imagePaths.map((path) => ({ type: "image_url" as const, image_url: { url: `data:${path.toLowerCase().endsWith(".png") ? "image/png" : /\.jpe?g$/i.test(path) ? "image/jpeg" : "image/webp"};base64,${readFileSync(path).toString("base64")}` } }))]
    : `${prompt}\n\n工作区：${workspace}`;
  let messages: ModelMessage[] = [
    { role: "system", content: (conversation ? baseSystemPrompt : `${baseSystemPrompt}\n\n${formatAgentRunStateSummary(runState)}`) + fileGuardGuidance },
    { role: "user", content: visualContent }
  ];
  while (runState.turnCount < runState.maxTurns) {
    throwIfCancelled(signal);
    runState.turnCount += 1;
    runState.updatedAt = new Date().toISOString();
    const userMessages = options.readUserMessages?.() || [];
    for (const item of userMessages) messages.push({ role: 'user', content: cleanToolOutput(item.message, secrets).text });
    messages[0] = { role: "system", content: (conversation ? baseSystemPrompt : `${baseSystemPrompt}\n\n${formatAgentRunStateSummary(runState)}`) + fileGuardGuidance };
    const memory = options.readAuthoritativeMemory?.();
    if (memory) messages[0] = { ...messages[0], content: String(messages[0].content) + authoritativeMemoryText(memory, secrets) };
    const context = compactor.prepare(messages, tools.map(tool => tool.definition), runState.turnCount, imagePaths);
    messages = context.messages;
    const writes = new Set(context.retainedWrites.map(path => guard.contextKey(path)));
    for (const path of context.lostReads) {
      const key = guard.contextKey(path);
      if (!key || writes.has(key)) continue;
      const reads = context.retainedTools.map(message => visibleReads.get(message)).filter((read): read is VisibleRead => read?.observation.path === key);
      const fullyVisible = reads.some(({ observation: o, spans }) => o.validRange && o.sourceStart === 0 && o.bodyLength === o.version.chars && spans.some(([a, b]) => a <= o.bodyStart && b >= o.bodyStart + o.bodyLength));
      if (fullyVisible && guard.canReuse(key)) continue;
      guard.forgetContext(key);
      // A required fresh read after eviction must not be blocked by the old
      // context's identical-read budget; disk revision and audit rows stay intact.
      for (const [fingerprint, path] of readAttemptPaths) if (path === key) fileAttempts.delete(fingerprint);
      for (const read of reads) pendingReads.push({ ...read, restore: true });
    }
    if (context.pruned || context.compactedUnits || context.unloadedImages || context.after.chars >= (options.contextBudgetChars ?? 120000)) {
      emitLog(`上下文压力 ${context.before.chars}→${context.after.chars} 字符/${context.after.bytes} 字节，估算 ${context.after.estimatedTokens} tokens；裁剪 ${context.pruned}，摘要旧轮 ${context.compactedUnits}，卸载图片 ${context.unloadedImages}，记忆版本 ${memory?.version ?? '未配置'}（估算不代表账单）`);
    }
    options.onContextPressure?.({ ...context.after, budget: options.contextBudgetChars ?? 120000 });
    options.onRunStateChange?.(structuredClone(runState));
    const result = await requestModel(profile, settings, messages, tools.map((tool) => tool.definition), signal, options.modelTimeoutMs, options.callRecorder, undefined, undefined, {
      reasoningEffort: options.reasoningEffort, maxRetries: 2, ...options.modelRetry, deadlineAt: options.deadlineAt, isCurrent: options.isCurrent,
      onRetry: event => emitLog(`模型请求遇到瞬态错误（${event.code}），准备第 ${event.attempt}/${event.maxAttempts} 次尝试`)
    });
    if (options.isCurrent && !options.isCurrent()) throw new ProviderRuntimeError("AGENT_OWNER_CHANGED", "执行已由新的服务接管");
    throwIfCancelled(signal);
    // A parallel read/edit batch has not yet exposed its read results to the model.
    // Credit only outputs delivered by this successful model request, then check
    // their original disk versions again before permitting the returned writes.
    options.onUserMessagesRead?.(userMessages.map(item => item.id));
    for (const { observation, spans, restore } of pendingReads.splice(0)) { if (restore) guard.restoreContext(observation, spans); else guard.observe(observation, spans); }
    messages.push({ role: "assistant", content: result.content || null, ...(result.toolCalls.length ? { tool_calls: result.toolCalls.map((call) => ({ id: call.id, type: "function" as const, function: { name: call.name, arguments: call.arguments } })) } : {}) });
    compactor.assistant(messages.at(-1)!, runState.turnCount);
    if (result.toolCalls.length === 0) {
      if (options.readUserMessages?.().length) continue; // Followups arriving in flight enter the next request, never rerun completed tools.
      const files = readChangedPaths();
      if (runState.allowedPaths.length > 0) {
        const outOfScope = files.find((file) => !isWorkspacePathAllowed(workspace, file, runState.allowedPaths));
        if (outOfScope) {
          runState.status = "paused";
          runState.pauseReason = `任务已暂停：检测到范围外文件变更 "${outOfScope}"（允许范围：${runState.allowedPaths.join(", ")}）`;
          runState.updatedAt = new Date().toISOString();
          options.onRunStateChange?.(structuredClone(runState));
          throw new ProviderRuntimeError("AGENT_OUT_OF_SCOPE_PATH", runState.pauseReason);
        }
      }
      finishAgentRunState(runState, "completed");
      options.onRunStateChange?.(structuredClone(runState));
      return { summary: cleanToolOutput(result.content.trim(), secrets).text || "内置 Agent 已完成任务", logs: onProviderLog ? [] : logs, changedFiles: files, runState: structuredClone(runState) };
    }
    for (const call of result.toolCalls) {
      throwIfCancelled(signal);
      const tool = tools.find((item) => item.definition.function.name === call.name);
      if (!tool) throw new ProviderRuntimeError("AGENT_TOOL_NOT_FOUND", `模型请求了未知工具：${call.name}`);
      const parsedArgs = parseToolArguments(call.arguments);
      if (["read_file", "write_file", "edit_file", "list_files"].includes(call.name) && runState.allowedPaths.length > 0) {
        const targetCandidate = String(parsedArgs.path || (call.name === "list_files" ? "." : ""));
        if (call.name !== "list_files" || (targetCandidate !== "." && targetCandidate !== "")) {
          const editTarget = call.name === "edit_file" ? safePath(workspace, targetCandidate) : undefined;
          const editInScope = !editTarget || !existsSync(editTarget) || isWorkspacePathAllowed(realpathSync(workspace), realpathSync(editTarget), runState.allowedPaths);
          if (!isWorkspacePathAllowed(workspace, targetCandidate, runState.allowedPaths) || !editInScope) {
            const activeStep = runState.plan.find((item) => item.id === runState.currentStep);
            if (activeStep) {
              activeStep.status = "blocked";
              activeStep.evidence.push(`越界访问拦截：${call.name}(${targetCandidate})`);
            }
            runState.status = "paused";
            runState.pauseReason = `任务已暂停：工具 ${call.name} 尝试访问范围外路径 "${targetCandidate}"（允许范围：${runState.allowedPaths.join(", ")}）`;
            runState.updatedAt = new Date().toISOString();
            options.onRunStateChange?.(structuredClone(runState));
            throw new ProviderRuntimeError("AGENT_OUT_OF_SCOPE_PATH", runState.pauseReason);
          }
        }
      }
      runState.toolCallCount += 1;
      if (runState.toolCallCount > runState.maxToolCalls) {
        runState.status = "paused";
        runState.pauseReason = `任务已暂停：工具调用次数超过上限（${runState.maxToolCalls} 次）`;
        runState.updatedAt = new Date().toISOString();
        options.onRunStateChange?.(structuredClone(runState));
        throw new ProviderRuntimeError("AGENT_TOOL_BUDGET_EXCEEDED", runState.pauseReason);
      }
      const stepId = runState.currentStep;
      const canonicalArgs = canonicalizeToolArguments(parsedArgs);
      const fileTool = ["read_file", "write_file", "edit_file"].includes(call.name);
      const validReceipt = fileTool && guard.canReuse(String(parsedArgs.path || ""), call.name === "write_file");
      const fingerprint = computeToolCallFingerprint(call.name, parsedArgs, runState.currentStep, runState.workspaceRevision);
      if (call.name === "read_file") { const key = guard.contextKey(String(parsedArgs.path || "")); if (key) readAttemptPaths.set(fingerprint, key); }
      // Commands can observe clocks, services and external state without changing files. Never reuse their results.
      const attempts = (fileTool ? fileAttempts.get(fingerprint) || 0 : runState.repeatedCalls[fingerprint] || 0) + 1;
      const boundedRepetition = !["complete_step", "run_command", "read_tool_output"].includes(call.name) && !call.name.startsWith("mcp_");
      if (boundedRepetition && attempts > maxRepeatedCalls) {
        runState.status = "paused"; runState.pauseReason = `任务已暂停：工具 ${call.name} 在同一步骤与工作区版本下重复调用超过上限（${attempts} 次）`;
        options.onRunStateChange?.(structuredClone(runState)); throw new ProviderRuntimeError("AGENT_REPEATED_TOOL_CALL", runState.pauseReason);
      }
      const existingEntry = call.name === "read_file" || fileTool && !validReceipt || call.name === "complete_step" || call.name === "run_command" || call.name === "read_tool_output" || call.name.startsWith("mcp_") ? undefined : runState.toolLedger.find((entry) => {
        if (!successfulEntries.has(entry)) return false;
        if (entry.fingerprint === fingerprint) return true;
        if (call.name === "write_file" && entry.toolName === "write_file" && entry.canonicalArgs === canonicalArgs && entry.stepId === runState.currentStep) {
          const resolvedWritePath = safePath(workspace, String(parsedArgs.path || ""));
          if (resolvedWritePath && existsSync(resolvedWritePath)) {
            try {
              return readFileSync(resolvedWritePath, "utf8") === String(parsedArgs.content || "");
            } catch {
              return false;
            }
          }
        }
        return false;
      });
      if (existingEntry) {
        if (fileTool) fileAttempts.set(fingerprint, attempts);
        existingEntry.count += 1;
        existingEntry.lastTurn = runState.turnCount;
        runState.repeatedCalls[existingEntry.fingerprint] = existingEntry.count;
        runState.updatedAt = new Date().toISOString();
        options.onRunStateChange?.(structuredClone(runState));
        if (existingEntry.count > maxRepeatedCalls) {
          runState.status = "paused";
          runState.pauseReason = `任务已暂停：工具 ${call.name} 在同一步骤与工作区版本下重复调用超过上限（${existingEntry.count} 次）`;
          runState.updatedAt = new Date().toISOString();
          options.onRunStateChange?.(structuredClone(runState));
          throw new ProviderRuntimeError("AGENT_REPEATED_TOOL_CALL", runState.pauseReason);
        }
        emitLog(`[${nowTime()}] INFO 幂等复用工具结果（第 ${existingEntry.count} 次调用）：${call.name}`);
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: `[幂等复用上次结果 #${existingEntry.count}，底层工具未重复执行]\n${existingEntry.lastOutput}`
        });
        compactor.record(messages.at(-1)!, call.name, parsedArgs, false, runState.turnCount);
        continue;
      }
      emitLog(`[${nowTime()}] INFO 开始工具：${call.name}`);
      options.callRecorder?.tool(call.name);
      const beforeMutation = guard.mutationCount;
      const beforeCommand = call.name === "run_command" || call.name.startsWith("mcp_") ? workspaceManifest(workspace) : undefined;
      let output: string;
      let executionFailed = false;
      let visibleRead: VisibleRead | undefined;
      try {
        if (options.isCurrent && !options.isCurrent()) throw new ProviderRuntimeError("AGENT_OWNER_CHANGED", "执行已由新的服务接管");
        throwIfCancelled(signal);
        output = await tool.execute(parsedArgs);
      } catch (error) {
        executionFailed = true;
        output = `工具执行失败：${error instanceof Error ? error.message : "未知错误"}`;
      }
      throwIfCancelled(signal);
      if (options.isCurrent && !options.isCurrent()) throw new ProviderRuntimeError("AGENT_OWNER_CHANGED", "执行已由新的服务接管");
      if (call.name === "run_command" && !/^退出码：0\n/.test(output)) executionFailed = true;
      const pageResult = call.name === "read_tool_output" ? tryJson(output) : undefined;
      if (pageResult && typeof pageResult === "object" && "error" in pageResult) executionFailed = true;
      if (!executionFailed && call.name === "read_file" && guard.lastRead) {
        const observation = guard.lastRead;
        output = boundedToolOutput(call.name, output, { store: options.outputSpill, secrets, inlineChars: options.outputInlineChars, onProjection: projection => {
          if (projection.redacted || projection.text !== observation.output) return;
          visibleRead = { observation, spans: projection.visible };
          pendingReads.push(visibleRead);
          if (projection.handle && projection.storedChars !== undefined) spillReads.set(projection.handle, { ...observation, output: observation.output.slice(0, projection.storedChars) });
        } });
      } else if (call.name !== "read_tool_output") output = projectOutput(call.name, output);
      if (!executionFailed && pageResult && typeof pageResult === 'object') {
        const page = pageResult as Record<string, unknown>;
        const observation = typeof page.handle === 'string' ? spillReads.get(page.handle) : undefined;
        if (observation && page.redacted !== true && typeof page.content === 'string' && typeof page.offset === 'number' &&
            page.content === observation.output.slice(page.offset, page.offset + page.content.length)) { visibleRead = { observation, spans: [[page.offset, page.offset + page.content.length]], restore: true }; pendingReads.push(visibleRead); }
      }
      if (!executionFailed && call.name === "edit_file" && guard.lastMutation) visibleRead = guard.lastMutation;
      if (beforeCommand) { const changed = compareWorkspaceManifests(beforeCommand, workspaceManifest(workspace)); if (changed.length > 0) { runState.workspaceRevision += 1; guard.externalChanges(changed); } }
      if (guard.mutationCount !== beforeMutation) runState.workspaceRevision += 1;
      emitLog(`[${nowTime()}] ${executionFailed ? "WARN 工具失败" : "INFO 完成工具"}：${call.name}`);
      options.callRecorder?.tool(call.name, executionFailed ? 'failed' : 'done');
      const newEntry: AgentToolCallLedgerEntry = {
        fingerprint: ["run_command", "read_file", "write_file", "edit_file"].includes(call.name) ? computeToolCallFingerprint(call.name, parsedArgs, stepId, runState.workspaceRevision) : fingerprint,
        toolName: call.name,
        canonicalArgs: cleanToolOutput(canonicalArgs, secrets).text,
        stepId,
        workspaceRevision: runState.workspaceRevision,
        count: 1,
        lastOutput: output,
        firstTurn: runState.turnCount,
        lastTurn: runState.turnCount
      };
      runState.toolLedger.push(newEntry);
      if (!executionFailed) successfulEntries.add(newEntry);
      runState.repeatedCalls[newEntry.fingerprint] = boundedRepetition && newEntry.fingerprint === fingerprint ? attempts : 1;
      if (fileTool) fileAttempts.set(newEntry.fingerprint, runState.repeatedCalls[newEntry.fingerprint]);
      if (!executionFailed) {
        if (call.name !== "complete_step") recordRunStateStepEvidence(runState, call.name, parsedArgs);
      }
      if (beforeCommand && runState.allowedPaths.length > 0) {
        const files = readChangedPaths();
        const outOfScope = files.find((file) => !isWorkspacePathAllowed(workspace, file, runState.allowedPaths));
        if (outOfScope) {
          runState.status = "paused";
          runState.pauseReason = `任务已暂停：命令产生范围外文件变更 "${outOfScope}"（允许范围：${runState.allowedPaths.join(", ")}）`;
          runState.updatedAt = new Date().toISOString();
          options.onRunStateChange?.(structuredClone(runState));
          throw new ProviderRuntimeError("AGENT_OUT_OF_SCOPE_PATH", runState.pauseReason);
        }
      }
      runState.updatedAt = new Date().toISOString();
      options.onRunStateChange?.(structuredClone(runState));
      const toolMessage: ModelMessage = { role: "tool", tool_call_id: call.id, content: output };
      messages.push(toolMessage);
      compactor.record(toolMessage, call.name, parsedArgs, executionFailed, runState.turnCount, visibleRead?.observation.path);
      if (visibleRead) visibleReads.set(toolMessage, visibleRead);
    }
  }
  runState.status = "paused";
  runState.pauseReason = `内置 Agent 超过最大执行轮次（${runState.maxTurns} 轮）`;
  runState.updatedAt = new Date().toISOString();
  options.onRunStateChange?.(structuredClone(runState));
  throw new ProviderRuntimeError("AGENT_TURN_LIMIT", "内置 Agent 超过最大执行轮次");
}

export function embeddedTools(workspace: string, signal?: AbortSignal, onOutput?: ProcessOutputHandler, commandRunner?: EmbeddedModelAgentOptions["commandRunner"], secrets: readonly string[] = [], guard = new FileMutationGuard(workspace, signal), commandOptions: Pick<EmbeddedModelAgentOptions, "commandTimeoutMs" | "deadlineAt" | "commandTerminationGraceMs"> = {}): ModelTool[] {
  const readFileTool: ModelTool = {
    definition: { type: "function", function: { name: "read_file", description: "读取工作区文本；可用 1-based startLine/endLine 读行范围。Spill 预览只算已见部分，分页或分段补齐后再覆盖全文。", parameters: { type: "object", properties: { path: { type: "string" }, startLine: { type: "integer", minimum: 1 }, endLine: { type: "integer", minimum: 1 } }, required: ["path"], additionalProperties: false } } },
    execute: async params => guard.read(params)
  };
  const listFilesTool: ModelTool = {
    definition: { type: "function", function: { name: "list_files", description: "列出工作区内的文件", parameters: { type: "object", properties: { path: { type: "string" } }, additionalProperties: false } } },
    execute: async (params) => {
      const path = safeWorkspacePath(workspace, String(params.path || "."));
      if (!path || !existsSync(path)) throw new Error("目录不存在或不在工作区内");
      return listFiles(path).join("\n");
    }
  };
  const writeFileTool: ModelTool = {
    definition: { type: "function", function: { name: "write_file", description: "写入工作区内的文本文件", parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"], additionalProperties: false } } },
    execute: async params => {
      if (typeof params.path !== 'string' || typeof params.content !== 'string' || Object.keys(params).some(key => !['path', 'content'].includes(key))) throw new Error('write_file 需要 path 和 content 字符串');
      return guard.write(params.path, params.content);
    }
  };
  const runCommandTool: ModelTool = {
    definition: { type: "function", function: { name: "run_command", description: "在工作区执行测试或构建命令", parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"], additionalProperties: false } } },
    execute: async (params) => {
      const command = String(params.command || "").trim();
      if (!command || command.length > 4000 || /(?:^|[\s;&|])(?:env|printenv)(?:\s|$)/.test(command) || /\.\.(?:[/\\]|$)/.test(command) || /(?:^|[\s"'=;(])(?:~|\/(?:private|Users|var|tmp|etc|proc|System))(?:[\s"';&|)\/]|$)/.test(command)) throw new Error("命令包含工作区外路径、环境读取或超过长度上限，已拦截");
      const configuredTimeout = commandOptions.commandTimeoutMs ?? 120000;
      if (!Number.isFinite(configuredTimeout) || configuredTimeout <= 0) throw new Error('命令超时配置无效');
      const deadline = commandOptions.deadlineAt === undefined ? Infinity : typeof commandOptions.deadlineAt === 'number' ? commandOptions.deadlineAt : Date.parse(commandOptions.deadlineAt);
      const timeoutMs = Math.min(configuredTimeout, deadline - Date.now());
      if (Number.isNaN(timeoutMs) || timeoutMs <= 0) throw new ProviderRuntimeError('AGENT_TIMEOUT', '命令启动前已达到运行总期限');
      throwIfCancelled(signal);
      const environment = { PATH: process.env.PATH || "/usr/bin:/bin", HOME: workspace, TMPDIR: workspace, LANG: process.env.LANG || "C", NODE_ENV: process.env.NODE_ENV || "test" };
      const result = commandRunner ? await commandRunner(command, environment, timeoutMs) : await runProcess("sh", ["-lc", command], workspace, timeoutMs, signal, environment, onOutput, undefined, undefined, executionSandboxModeFromEnvironment(), undefined, undefined, undefined, undefined, undefined, undefined, { terminationGraceMs: commandOptions.commandTerminationGraceMs });
      const stdout = cleanToolOutput(result.stdout, secrets).text, stderr = cleanToolOutput(result.stderr, secrets).text;
      const content = stdout && stderr ? `stdout:\n${stdout}\n\nstderr:\n${stderr}` : stdout || stderr;
      return `退出码：${result.code}\n${content}`;
    }
  };
  return [readFileTool, listFilesTool, writeFileTool, fileEditTool(workspace, signal, guard), runCommandTool];
}

export function parseToolArguments(value: string) { const parsed = tryJson(value || "{}"); if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new ProviderRuntimeError("AGENT_TOOL_ARGUMENTS_INVALID", "模型工具参数不是有效对象"); return parsed as Record<string, unknown>; }
