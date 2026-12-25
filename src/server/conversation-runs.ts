import { interactionSafe } from "./process/workspace-interaction.mjs";
import { freezeMessageReferences } from "./conversation-input-context";
import { ConversationInbox } from "./conversation-inbox";
import type { ConversationInput } from "../domain/project/conversation-input";
import { readSteerReceipt } from "./process/steer-receipts.mjs";
import { createAgentMcpExecutor } from "./agent-mcp-tools";
import { existsSync, realpathSync } from "node:fs";
import { workspaceAgentCapabilities } from "../domain/project/workspace-agent-capabilities";
import { projectMemoryEvidence } from "../services/project-memory-context";
import type { MemoryMessage } from "../domain/project/project-memory";
import { nativeWorkspaceEvidence, nativeWorkspaceRoot, runNativeWorkspaceTurn, type NativeWorkspacePorts } from "./native-workspace-turn";
import { captureWorkspaceTurn, frozenWorkspaceFile, restoreWorkspaceTurn } from "./workspace-turn-files";
import { join, relative, isAbsolute, sep } from "node:path";
import { z } from "zod";
import type { ConversationActivity, ConversationRun } from "../domain/project/conversation-run";
import type { ProjectRevision } from "../domain/project/types";
import { applyConversationActivity } from "../domain/project/conversation-run";
import type { ProjectService } from "../services/projectService";
import { ProjectServiceError } from "../services/projectServiceHelpers";
import { createNativeDiscussionStream, discussionReplyText } from "../services/conversation-reply-stream";
import { providerCallSecrets } from "../services/provider-call-records";
import { redactAgentCallText } from "./process/agent-call-records.mjs";
import { cancelDurableProcess, claimDurableProcess, durableIsLive, ownsDurableProcess, readDurableEvents, readDurableRecord, steerDurableProcess } from "./process/durable-process";
import { ConversationRunStore, conversationIsTerminal, type ConversationResult, type ConversationRunRecord } from "./conversation-run-store";

type Ports = Pick<ProjectService, "get" | "revisions" | "discuss" | "recoverDiscussion" | "agentProcessRoot" | "isCurrentRuntime" | "settingsForProject"> & Partial<NativeWorkspacePorts & Pick<ProjectService, "markWorkspaceTurnReverted" | "acceptMemory" | "waitForEarlierMemory" | "mcpServers" | "callMcpTool">>;
const replySchema = z.object({ reply: z.string().trim().min(1).max(8000) });

/** Uses the same detached process identity and ownership fencing as task execution. */
export class ConversationRuns {
  readonly store: ConversationRunStore;
  readonly inbox: ConversationInbox;
  private readonly embeddedMessages = new Map<string, Array<{ id: string; message: string }>>();
  private readonly embeddedReads = new Set<string>();
  private readonly active = new Map<string, AbortController>();
  private readonly steering = new Set<string>();
  private readonly pending = new Set<string>();
  private readonly timer: ReturnType<typeof setInterval>;
  constructor(private readonly service: Ports, store?: ConversationRunStore, otherWriterActive: (projectId: string) => boolean = () => false) {
    this.store = store || new ConversationRunStore(join(service.agentProcessRoot(), "conversations"), id => {
      const run = this.store.get(id);
      const project = run && service.get(run.projectId);
      return project ? providerCallSecrets(service.settingsForProject(project)) : [];
    });
    this.inbox = new ConversationInbox(join(service.agentProcessRoot(), "conversation-inbox"), {
      current: () => service.isCurrentRuntime(),
      available: id => !otherWriterActive(id),
      prepare: item => {
        if (!service.downloadProjectMaterial) throw new ProjectServiceError('INVALID_DISCUSSION', '资料读取服务未启用');
        return freezeMessageReferences(service as Ports & Pick<ProjectService, 'downloadProjectMaterial'>, this.store, service.agentProcessRoot(), item.projectId, item.id, item.input);
      },
      secrets: id => {
        const project = service.get(id); if (!project) throw new ProjectServiceError("PROJECT_NOT_FOUND", "项目不存在");
        if (project.nativeWorkspace) {
          const location = relative(nativeWorkspaceRoot(project), realpathSync(service.agentProcessRoot()));
          if (!isAbsolute(location) && location !== '..' && !location.startsWith('..' + sep)) throw new ProjectServiceError('INVALID_DISCUSSION', '会话控制目录须位于业务工作区之外，请选择更具体的工作区');
        }
        return providerCallSecrets(service.settingsForProject(project));
      },
      active: id => {
        const run = this.store.activeForProject(id);
        return run && { id: run.id, providerId: run.provider?.providerId, model: run.provider?.model, effort: run.input?.effort, readOnly: run.input?.readOnly, ready: run.status === 'running' && !run.blockedByRunId && Boolean(run.provider), append: !run.input?.readOnly && Boolean(run.native) && (run.native?.embedded === true || workspaceAgentCapabilities(run.provider?.providerId).steer === 'in-turn') };
      },
      latest: id => this.store.latestForProject(id)?.id,
      terminal: id => { const run = this.store.get(id); return !run || conversationIsTerminal(run.status); },
      read: (runId, id) => this.embeddedReads.has(id) || Boolean(this.store.get(runId)?.native?.steeringMessages?.some(item => item.id === id && item.read)) || Boolean(this.store.get(runId)?.process?.recordPath && readSteerReceipt(this.store.get(runId)!.process!.recordPath!, id)),
      deliver: async item => {
        if (item.operation === 'steer' && item.targetRunId) { await this.steerWorkspace(item.targetRunId, item.message, item.id); return item.targetRunId; }
        const run = item.operation === 'restart' && item.targetRunId
          ? this.steer(item.targetRunId, { message: item.message, clientRequestId: item.id, input: item.input })
          : this.start(item.projectId, { message: item.message, clientRequestId: item.id, input: item.input });
        if (this.inbox.paused(item.projectId)) this.cancel(run.id);
        return run.id;
      }
    });
    for (const run of this.store.pendingRuns()) {
      // A newly created Bridge coordinator must rotate persisted native control
      // ownership even when the old token still matches the file on disk.
      if (service.isCurrentRuntime() && run.native && run.process?.recordPath?.startsWith(service.agentProcessRoot() + "/")) {
        const record = readDurableRecord(run.process);
        if (record?.status === "running" && ["codex-app-server", "claude-control", "antigravity-acp"].includes(record.transport || "") && record.run?.runId === run.id && record.run.projectId === run.projectId) {
          const process = claimDurableProcess(run.process);
          if (process) this.store.update(run.id, { process });
        }
      }
      this.pending.add(run.id);
      if (run.memorySource) this.recordMemoryInput(run);
    }
    this.recover();
    this.timer = setInterval(() => this.recover(), 250);
    this.timer.unref();
  }
  close() { clearInterval(this.timer); } // Closing subscriptions never cancels a detached Provider.
  private recordMemoryInput(run: ConversationRunRecord) {
    this.service.acceptMemory?.(run.projectId, { id: run.id, text: run.message, viewed: run.viewed });
  }
  private assertOwner() { if (!this.service.isCurrentRuntime()) throw new ProjectServiceError("AGENT_OWNER_CHANGED", "执行状态已由新 Bridge 接替"); }
  get(id: string) {
    const run = this.store.get(id);
    if (run && !(run.status === "completed" && run.result) && run.status !== "canceled" && run.status !== "canceling") {
      const revision = this.service.revisions(run.projectId).find(item => item.id === `conversation_${id}`);
      if (revision && !revision.workspaceTurn?.incomplete && this.service.isCurrentRuntime()) { this.complete(run, { revision }); return this.store.get(id); }
    }
    return run;
  }
  start(projectId: string, input: { message: string; clientRequestId: string; retryOfRunId?: string; viewed?: MemoryMessage["viewed"]; input?: ConversationInput }) {
    this.assertOwner();
    const project = this.service.get(projectId);
    if (!project) throw new ProjectServiceError("PROJECT_NOT_FOUND", "项目不存在");
    const secrets = providerCallSecrets(this.service.settingsForProject(project));
    if (input.input && !interactionSafe(input.input, secrets)) throw new ProjectServiceError('INVALID_DISCUSSION', '消息配置含敏感内容或控制字符');
    const message = redactAgentCallText(input.message.trim(), secrets);
    if (!message || message.length > (project.nativeWorkspace ? 50000 : 2000) || !/^[\w-]{8,128}$/.test(input.clientRequestId)) throw new ProjectServiceError("INVALID_DISCUSSION", "消息或请求标识不正确");
    const existing = this.store.findRequest(projectId, input.clientRequestId);
    if (existing) {
      if (existing.message !== message || existing.retryOfRunId !== input.retryOfRunId || JSON.stringify(existing.requestedInput || existing.input || {}) !== JSON.stringify(input.input || {}) || existing.replacesRunId) throw new ProjectServiceError("DISCUSSION_REQUEST_CONFLICT", "同一请求标识对应的消息已变化");
      return this.get(existing.id)!;
    }
    const retry = input.retryOfRunId ? this.get(input.retryOfRunId) : undefined;
    if (input.retryOfRunId && (!retry || retry.projectId !== projectId || retry.message !== message || !["failed", "canceled"].includes(retry.status))) throw new ProjectServiceError("INVALID_DISCUSSION", "重试来源与当前消息不匹配");
    if (retry) {
      const child = this.store.retryForRun(retry.id);
      if (child) return this.get(child.id)!;
      if (this.store.replacementForRun(retry.id)) throw new ProjectServiceError("DISCUSSION_REQUEST_CONFLICT", "本轮已由引导消息接续，请重试接续后的消息");
    }
    if (this.store.activeForProject(projectId)) throw new ProjectServiceError("DISCUSSION_RUNNING", "正在回复上一条消息，请稍后发送");
    const previous = this.store.latestForProject(projectId);
    const fork = input.input?.forkFromRunId ? this.store.get(input.input.forkFromRunId) : undefined;
    if (input.input?.forkFromRunId && (!fork || fork.projectId !== projectId || fork.status !== 'completed')) throw new ProjectServiceError('INVALID_DISCUSSION', '分支来源须为当前项目已完成的回合');
    const previousRunId = fork?.id || previous?.id;
    const branchId = fork ? input.clientRequestId : retry?.branchId || previous?.branchId;
    const branchFromRunId = fork?.id || retry?.branchFromRunId || previous?.branchFromRunId;
    const effectiveInput = retry ? { ...retry.input, ...input.input, attachments: input.input?.attachments ?? retry.input?.attachments } : input.input;
    const referenceRequestId = retry && !input.input?.attachments ? retry.referenceRequestId || retry.clientRequestId : undefined;
    const record = this.store.create({ projectId, message, clientRequestId: input.clientRequestId, input: effectiveInput, requestedInput: input.input || {}, referenceRequestId, branchId, branchFromRunId, mode: "discussion", previousRunId, acceptancePlan: structuredClone(project.workspaceAcceptance), memorySource: !retry, viewed: retry?.viewed || input.viewed,
      ...(project.nativeWorkspace ? { native: { previous: this.latestThread(projectId, undefined, branchId) } } : {}),
      ...(retry ? { retryOfRunId: retry.id, blockedByRunId: retry.id, interruptedMessages: retry.interruptedMessages } : {}) });
    this.pending.add(record.id);
    this.store.append(record.id, { type: "status", status: "sent" });
    if (!retry) {
      this.recordMemoryInput(record);
      void this.execute(record);
    }
    return this.store.get(record.id)!;
  }
  async steerWorkspace(id: string, message: string, requestId: string) {
    this.assertOwner();
    const run = this.store.get(id);
    const project = run && this.service.get(run.projectId);
    if (!run?.native || !project) throw new ProjectServiceError("RUN_NOT_ACTIVE", "当前回合未在执行");
    const clean = redactAgentCallText(message.trim(), providerCallSecrets(this.service.settingsForProject(project)));
    if (!clean || clean.length > 2000 || !/^[\w-]{8,128}$/.test(requestId)) throw new ProjectServiceError("INVALID_DISCUSSION", "消息或请求标识不正确");
    // An ACK can be lost immediately before turn completion. A replay of an
    // already delivered identity is read-only even on a terminal run.
    const delivered = run.native.steeringMessages?.find(item => item.id === requestId);
    if (delivered) {
      if (delivered.message !== clean) throw new ProjectServiceError("DISCUSSION_REQUEST_CONFLICT", "同一请求标识对应的引导消息已变化");
      return;
    }
    if (!["queued", "running"].includes(run.status) || this.steering.has(id)) throw new ProjectServiceError("RUN_NOT_ACTIVE", "当前回合未在执行");
    if (run.native.embedded && this.active.has(id)) {
      const pending = this.embeddedMessages.get(id) || [];
      const previous = pending.find(item => item.id === requestId);
      if (previous && previous.message !== clean) throw new ProjectServiceError('DISCUSSION_REQUEST_CONFLICT', '同一请求标识对应的引导消息已变化');
      if (!previous) {
        this.embeddedMessages.set(id, [...pending, { id: requestId, message: clean }]);
        this.service.acceptMemory?.(run.projectId, { id: requestId, text: clean, viewed: run.viewed });
        this.store.append(id, { type: 'step', kind: 'status', text: '你补充了要求：' + clean.slice(0, 360), at: Date.now() });
      }
      return;
    }
    if (run.provider && workspaceAgentCapabilities(run.provider.providerId).steer !== "in-turn") throw new ProjectServiceError("RUN_NOT_ACTIVE", "当前 Agent 不支持运行中插话，请先停止或等待本轮结束");
    this.steering.add(id);
    try {
      const deadline = Math.min(Date.parse(run.deadlineAt), Date.now() + 30000);
      let process = run.process;
      while (!process && Date.now() < deadline) {
        this.assertOwner();
        const current = this.store.get(id);
        if (!current || conversationIsTerminal(current.status) || current.status === "canceling") break;
        if (current.provider && workspaceAgentCapabilities(current.provider.providerId).steer !== "in-turn") {
          throw new ProjectServiceError("RUN_NOT_ACTIVE", "当前 Agent 不支持运行中插话，请先停止或等待本轮结束");
        }
        process = current.process;
        if (!process) await new Promise(resolve => setTimeout(resolve, 100));
      }
      const transport = process && readDurableRecord(process)?.transport;
      if (transport && !["codex-app-server", "claude-control", "pi-rpc"].includes(transport)) {
        throw new ProjectServiceError("RUN_NOT_ACTIVE", "当前 Agent 不支持运行中插话，请先停止或等待本轮结束");
      }
      if (!process || !await steerDurableProcess(process, { id: requestId, message: clean, deadline })) {
        throw new ProjectServiceError("RUN_NOT_ACTIVE", "本轮引导未送达，可以重新发送。");
      }
      this.assertOwner();
      const current = this.store.get(id);
      if (!current?.native || current.status !== "running") return;
      this.store.update(id, { native: { ...current.native, steeringMessages: [...(current.native.steeringMessages || []), { id: requestId, message: clean }] } });
      this.service.acceptMemory?.(run.projectId, { id: requestId, text: clean, viewed: run.viewed });
      this.store.append(id, { type: "step", kind: "status", text: "你补充了要求：" + clean.slice(0, 360), at: Date.now() });
    } finally { this.steering.delete(id); }
  }

  /** Uniform steer semantics for every Provider: queue the next turn first,
   * cancel the current turn, then start the replacement after its terminal
   * state. Provider-specific native steer can sit behind this same boundary. */
  steer(id: string, input: { message: string; clientRequestId: string; input?: ConversationInput }) {
    this.assertOwner();
    const current = this.store.get(id);
    if (!current) throw new ProjectServiceError("RUN_NOT_FOUND", "运行不存在");
    const owner = this.service.get(current.projectId);
    if (!owner) throw new ProjectServiceError("PROJECT_NOT_FOUND", "项目不存在");
    const secrets = providerCallSecrets(this.service.settingsForProject(owner));
    if (input.input && !interactionSafe(input.input, secrets)) throw new ProjectServiceError('INVALID_DISCUSSION', '消息配置含敏感内容或控制字符');
    const message = redactAgentCallText(input.message.trim(), secrets);
    if (!message || message.length > 2000 || !/^[\w-]{8,128}$/.test(input.clientRequestId)) throw new ProjectServiceError("INVALID_DISCUSSION", "消息或请求标识不正确");
    const existing = this.store.findRequest(current.projectId, input.clientRequestId);
    if (existing) {
      if (existing.message !== message || existing.replacesRunId !== id) throw new ProjectServiceError("DISCUSSION_REQUEST_CONFLICT", "同一请求标识对应的引导消息已变化");
      return existing;
    }
    if (!this.service.get(current.projectId)) throw new ProjectServiceError("PROJECT_NOT_FOUND", "项目不存在");
    if (this.store.replacementForRun(id)) throw new ProjectServiceError("DISCUSSION_REQUEST_CONFLICT", "本轮已有引导消息，请等待接续后再发送");
    const active = this.store.activeForProject(current.projectId);
    if ((active && active.id !== id) || this.store.latestForProject(current.projectId)?.id !== id || current.blockedByRunId) throw new ProjectServiceError("DISCUSSION_RUNNING", "正在切换回复，请稍后发送");
    const fork = input.input?.forkFromRunId ? this.store.get(input.input.forkFromRunId) : undefined;
    if (input.input?.forkFromRunId && (!fork || fork.projectId !== current.projectId || fork.status !== 'completed')) throw new ProjectServiceError('INVALID_DISCUSSION', '分支来源须为当前项目已完成的回合');
    const replacement = this.store.create({ projectId: current.projectId, message, clientRequestId: input.clientRequestId, input: input.input, branchId: fork ? input.clientRequestId : current.branchId, branchFromRunId: fork?.id || current.branchFromRunId, mode: "discussion", previousRunId: fork?.id || current.id, acceptancePlan: structuredClone(owner.workspaceAcceptance), memorySource: true, viewed: current.viewed, ...(current.native ? { native: { previous: this.latestThread(current.projectId) } } : {}), blockedByRunId: current.id, replacesRunId: current.id,
      interruptedMessages: fork || conversationIsTerminal(current.status) && current.status === "completed" ? [] : [...(current.interruptedMessages || []), current.message].slice(-12) });
    this.pending.add(replacement.id);
    try { this.store.append(replacement.id, { type: "status", status: "sent" }); }
    catch { this.fail(replacement, "DISCUSSION_JOURNAL_FAILED", "引导消息记录失败，请重试"); return this.store.get(replacement.id)!; }
    this.recordMemoryInput(replacement);
    this.cancel(id);
    return this.store.get(replacement.id)!;
  }
  cancel(id: string) {
    this.assertOwner();
    let run = this.store.get(id);
    if (!run || conversationIsTerminal(run.status)) return run;
    if (run.status === "canceling") return run;
    run = this.store.update(id, { status: "canceling" })!;
    try { this.store.append(id, { type: "status", status: "canceling" }); }
    catch { /* Cancellation is independent of the public journal. */ }
    this.active.get(id)?.abort(new Error("AGENT_CANCELLED"));
    if (run.process) cancelDurableProcess(run.process);
    else if (!this.active.has(id)) this.fail(run, "AGENT_CANCELLED", "本轮已停止");
    return this.store.get(id);
  }
  cancelProject(projectId: string) { this.inbox.pause(projectId, true); for (const run of this.store.pendingRuns()) if (run.projectId === projectId) this.cancel(run.id); }
  private fail(run: ConversationRunRecord, code: string, message: string) {
    if (!this.service.isCurrentRuntime() || conversationIsTerminal(this.store.get(run.id)?.status || "failed")) return;
    const existing = this.service.revisions(run.projectId).find(item => item.id === `conversation_${run.id}`);
    if (existing && !existing.workspaceTurn?.incomplete && this.store.get(run.id)?.status !== "canceling") { this.complete(run, { revision: existing }); return; }
    const project = this.service.get(run.projectId);
    message = redactAgentCallText(message, project ? providerCallSecrets(this.service.settingsForProject(project)) : []).slice(0, 1000);
    const handle = this.store.get(run.id)?.process;
    if (handle && readDurableRecord(handle)?.status === "running") cancelDurableProcess(handle);
    // A failed provider pauses waiting intent, but an intentional replacement
    // must still proceed once its predecessor has fully exited.
    if (!this.store.replacementForRun(run.id) && this.inbox.hasPending(run.projectId)) this.inbox.pause(run.projectId, true);
    // Persist failure independently of the journal: the journal itself may be broken.
    const finishedAt = new Date().toISOString();
    this.store.update(run.id, { status: code === "AGENT_CANCELLED" ? "canceled" : "failed", finishedAt, error: { code, message }, publicSnapshot: this.store.publicSnapshot({ ...run, finishedAt }) });
    try {
      this.store.append(run.id, { type: "error", code, message });
      this.store.append(run.id, { type: "done" });
    } catch { /* readEvents replays the durable terminal error, preserving damaged evidence. */ }
    finally { this.pending.delete(run.id); this.store.release(run.id); }
  }

  private complete(run: ConversationRunRecord, result: ConversationResult) {
    const current = this.store.get(run.id);
    if (!this.service.isCurrentRuntime() || !current || current.status === "canceled" || current.status === "canceling") return;
    if (current.status === "completed" && current.result) return;
    if (run.branchId && result.revision.conversationRun) result.revision.conversationRun.branchId = run.branchId;
    this.store.commitResult(run.id, result);
    if (conversationIsTerminal(current.status)) {
      // Reconcile historical terminal records without duplicating their journal.
      this.pending.delete(run.id); this.store.release(run.id); return;
    }
    // Event publication is recoverable. Never turn a committed reply into a
    // failed inference just because its replay journal stopped accepting writes.
    try {
      this.store.append(run.id, { type: "complete", result });
      this.store.append(run.id, { type: "done" });
    } catch { /* readEvents reconstructs missing terminal events from the record. */ }
    finally { this.pending.delete(run.id); this.store.release(run.id); }
  }
  private latestThread(projectId: string, binding?: string, branchId?: string) {
    const resetAt = [this.service.get(projectId)?.nativeWorkspaceThreadResetAt,
      ...this.service.revisions(projectId).map(item => item.workspaceTurn?.revertedAt)].filter(Boolean).sort().at(-1);
    const records = this.store.listProject(projectId);
    const last = records
      .filter(run => run.status === "completed" && run.branchId === branchId && run.native && (!resetAt || run.createdAt > resetAt))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    // Do not resurrect an older matching thread across a provider/model/skill
    // switch: only the latest completed native run can establish continuity.
    if (!last?.native?.completed || (binding && last.native.completed.binding !== binding)) return undefined;
    // Codex owns a mutable remote thread. A launched but uncommitted turn may
    // already have changed it, even if the final acknowledgement was lost.
    // Claude instead resumes a private copy of the last completed archive.
    if (records.some(run => run.createdAt > last.createdAt && run.status !== "completed" && run.process &&
      run.provider?.providerId === "codex" && run.native?.binding === last.native?.completed?.binding)) return undefined;
    return last?.native?.completed && { ...last.native.completed, revisionId: "conversation_" + last.id };
  }
  workspaceFile(projectId: string, id: string, path: string) {
    const record = this.store.get(id);
    const revision = this.service.get(projectId) && this.service.revisions(projectId).find(item => item.id === "conversation_" + id);
    if (record?.projectId !== projectId || record.status !== "completed" || !revision || revision.workspaceTurn?.security !== "passed" || !revision.workspaceTurn.files.length) return;
    return frozenWorkspaceFile(this.store.directory(id), path, providerCallSecrets(this.service.settingsForProject(this.service.get(projectId)!)));
  }
  rollback(projectId: string, id: string) {
    this.assertOwner();
    if (this.store.activeForProject(projectId)) throw new ProjectServiceError("DISCUSSION_RUNNING", "请先停止当前回合");
    const run = this.store.get(id), project = this.service.get(projectId);
    const revision = project && this.service.revisions(projectId).find(item => item.id === "conversation_" + id);
    if (!project || !run || run.projectId !== projectId || !run.native?.root || !revision || !revision.workspaceTurn?.files.length || revision.workspaceTurn.reverted) return;
    if (nativeWorkspaceRoot(project) !== run.native.root) throw new ProjectServiceError("WORKSPACE_STALE", "项目工作区已变化");
    restoreWorkspaceTurn(this.store.directory(id), run.native.root, providerCallSecrets(this.service.settingsForProject(project)));
    return this.service.markWorkspaceTurnReverted?.(projectId, id);
  }
  private async finishNative(run: ConversationRunRecord, result: { stdout: string; sessionId?: string; turnId?: string }, signal: AbortSignal, finishedAt: string, explicitSource?: ProjectRevision["source"]) {
    const project = this.service.get(run.projectId);
    const current = this.store.get(run.id);
    if (!project || !current?.native?.root || !current.native.binding || current.status !== "running" || nativeWorkspaceRoot(project) !== current.native.root) throw new ProjectServiceError("WORKSPACE_STALE", "回合工作区已变化");
    const providerId = explicitSource?.providerId || current.provider?.providerId || "codex";
    if (workspaceAgentCapabilities(providerId).sessionTransport === "app-server" && (!result.sessionId || !result.turnId)) throw new ProjectServiceError("AGENT_PROTOCOL_INVALID", "当前 Agent 未返回已完成的线程记录");
    const evidence = await nativeWorkspaceEvidence(this.store.directory(run.id), current.native.root, signal, providerCallSecrets(this.service.settingsForProject(project)), current.acceptancePlan);
    signal.throwIfAborted();
    this.assertOwner();
    if (this.store.get(run.id)?.status !== "running" || !this.service.get(run.projectId) || nativeWorkspaceRoot(project) !== current.native.root) throw new ProjectServiceError("WORKSPACE_STALE", "回合工作区已变化");
    let summary: ConversationRun = { id: run.id, startedAt: Date.parse(run.createdAt), finishedAt: Date.parse(finishedAt), tools: [], memory: current.memory };
    const events = this.store.readEvents(run.id, 0, true);
    for (const event of events) if (event.type === "usage" || event.type === "context" || event.type === "file" || event.type === "provider" || event.type === "step" || event.type === "tool" || event.type === "progress") summary = applyConversationActivity(summary, event as ConversationActivity);
    const commands = events.filter(event => event.type === "tool" && event.name === "commandExecution");
    evidence.commands = {
      completed: commands.filter(event => "status" in event && event.status === "done").length,
      failed: commands.filter(event => "status" in event && event.status === "failed").length
    };
    const sessionTransport = workspaceAgentCapabilities(providerId).sessionTransport;
    const agyArchiveToken = sessionTransport === "private-antigravity" && current.process?.recordPath && existsSync(join(current.process.recordPath, "antigravity-session.json")) ? current.process.runToken : undefined;
    const archiveToken = agyArchiveToken || (sessionTransport === "private-transcript" && current.process?.recordPath && existsSync(join(current.process.recordPath, "claude-session.json"))
      ? current.process.runToken : undefined);
    if ((sessionTransport === "app-server" || archiveToken) && result.sessionId) {
      this.store.update(run.id, { native: { ...current.native, completed: { ...(archiveToken ? { archiveToken } : {}), binding: current.native.binding, threadId: result.sessionId, ...(result.turnId ? { turnId: result.turnId } : {}) } } });
    }
    if (run.branchId) summary.branchId = run.branchId;
    const reply = redactAgentCallText(result.stdout, providerCallSecrets(this.service.settingsForProject(project))).slice(0, 40000);
    const source = explicitSource || { providerId, providerName: current.provider?.providerName || providerId, model: current.provider?.model, createdAt: finishedAt };
    return this.service.recoverDiscussion(run.projectId, { id: run.id, message: run.message, interruptedMessages: run.interruptedMessages, steeringMessages: current.native.steeringMessages?.map(item => item.message), reply: reply || "本轮已结束，可查看右侧成果。", workspaceTurn: evidence,
      source, run: summary });
  }

  private async preserveInterruptedFiles(run: ConversationRunRecord) {
    const current = this.store.get(run.id);
    const project = this.service.get(run.projectId);
    if (!project || !current?.native?.root || (!current.process && !current.native.embedded) || (current.process && readDurableRecord(current.process)?.status !== "exited")) return;
    try {
      if (nativeWorkspaceRoot(project) !== current.native.root) return;
      const evidence = await captureWorkspaceTurn(this.store.directory(run.id), current.native.root, undefined, true, providerCallSecrets(this.service.settingsForProject(project)));
      this.assertOwner();
      if (!evidence.files.length) return;
      const time = Date.now();
      this.service.recoverDiscussion(run.projectId, { id: run.id, message: run.message,
        reply: "本轮未完成。可以在右侧核对已写入的文件或撤回改动。",
        source: { providerId: current.provider?.providerId ?? "unknown", providerName: current.provider?.providerName ?? "工作区 Agent", model: current.provider?.model, createdAt: new Date(time).toISOString() },
        run: { id: run.id, startedAt: Date.parse(run.createdAt), finishedAt: time, tools: [], memory: current.memory }, workspaceTurn: evidence });
    } catch { /* A failed snapshot does not override the original terminal error. */ }
  }

  private previousWorkspaceFiles(projectId: string, root: string) {
    const previous = this.store.listProject(projectId)
      .filter(item => item.native?.root === root && item.status === "completed")
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (!previous) return;
    const cutoff = previous.finishedAt ?? previous.createdAt;
    const rollbacks = this.service.revisions(projectId)
      .filter(item => item.workspaceTurn?.reverted && item.workspaceTurn.revertedAt && item.workspaceTurn.revertedAt >= cutoff)
      .sort((a, b) => a.workspaceTurn!.revertedAt!.localeCompare(b.workspaceTurn!.revertedAt!))
      .flatMap(item => {
        const id = item.id.replace(/^conversation_/, "");
        const record = this.store.get(id);
        if (record?.projectId !== projectId || record.native?.root !== root || !item.workspaceTurn?.files?.length) return [];
        return [{ directory: this.store.directory(id), paths: item.workspaceTurn.files.map(file => file.path) }];
      });
    return { root, directory: this.store.directory(previous.id), rollbacks };
  }

  private branchHistory(run: ConversationRunRecord) {
    if (!run.branchId) return undefined;
    const ids = new Set(this.store.listProject(run.projectId).filter(item => item.branchId === run.branchId && item.status === 'completed').map(item => item.id));
    let cursor = run.branchFromRunId;
    for (let i = 0; cursor && i < 1000; i++) {
      if (ids.has(cursor)) break;
      const ancestor = this.store.get(cursor);
      if (!ancestor || ancestor.projectId !== run.projectId) break;
      ids.add(cursor); cursor = ancestor.previousRunId;
    }
    return [...ids];
  }
  private async execute(run: ConversationRunRecord) {
    const controller = new AbortController();
    this.active.set(run.id, controller);
    const timeout = setTimeout(() => controller.abort(new Error("AGENT_TIMEOUT")), Math.max(0, Date.parse(run.deadlineAt) - Date.now()));
    timeout.unref();
    const publishable = () => this.service.isCurrentRuntime() && !controller.signal.aborted && this.store.get(run.id)?.status === "running";
    const project = this.service.get(run.projectId)!;
    const secrets = providerCallSecrets(this.service.settingsForProject(project));
    const clean = (text: string) => redactAgentCallText(text, secrets);
    try {
      this.store.update(run.id, { status: "running", blockedByRunId: undefined });
      this.store.append(run.id, { type: "status", status: "replying" });
      const sourceId = run.retryOfRunId ?? run.id;
      const waiting = this.service.waitForEarlierMemory?.(run.projectId, sourceId, controller.signal);
      if (waiting) await waiting;
      controller.signal.throwIfAborted();
      const currentProject = this.service.get(run.projectId);
      if (!currentProject) throw new ProjectServiceError("PROJECT_NOT_FOUND", "项目不存在");
      this.store.update(run.id, { memory: projectMemoryEvidence(currentProject, run.viewed) });
      if (run.native) {
        const { downloadProjectMaterial, prototypeGenerationOptions } = this.service;
        if (!downloadProjectMaterial || !prototypeGenerationOptions) throw new ProjectServiceError("AGENT_REQUIRED", "工作区会话未启用");
        const native = { ...run.native, previous: run.input?.freshContext || run.input?.forkFromRunId ? undefined : this.latestThread(run.projectId, undefined, run.branchId) };
        const previousFiles = this.previousWorkspaceFiles(run.projectId, nativeWorkspaceRoot(project));
        const result = await runNativeWorkspaceTurn({ service: {
          get: id => this.service.get(id), revisions: id => this.service.revisions(id), settingsForProject: project => this.service.settingsForProject(project),
          downloadProjectMaterial: downloadProjectMaterial.bind(this.service), prototypeGenerationOptions: prototypeGenerationOptions.bind(this.service)
        }, run: { ...run, native }, directory: this.store.directory(run.id), signal: controller.signal,
          mcp: this.service.mcpServers && this.service.callMcpTool ? {
            allowedServerIds: currentProject.mcpAllowedServerIds,
            execute: createAgentMcpExecutor(this.service as Ports & Pick<ProjectService, "mcpServers" | "callMcpTool">, {
              projectId: run.projectId, taskId: run.id, isCurrent: publishable,
              log: text => { if (publishable()) this.store.append(run.id, { type: "progress", text: clean(text), at: Date.now() }); }
            })
          } : undefined,
          prepared: (root, binding, embedded, pendingContext) => {
            this.store.update(run.id, { native: { ...native, root, binding, embedded, pendingContext } });
          },
          historyRunIds: this.branchHistory(run), previousFiles, previousThread: binding => run.input?.freshContext || run.input?.forkFromRunId ? undefined : this.latestThread(run.projectId, binding, run.branchId),
          messages: () => this.embeddedMessages.get(run.id) || [],
          messagesRead: ids => {
            const consumed = (this.embeddedMessages.get(run.id) || []).filter(item => ids.includes(item.id));
            this.embeddedMessages.set(run.id, (this.embeddedMessages.get(run.id) || []).filter(item => !ids.includes(item.id)));
            ids.forEach(id => this.embeddedReads.add(id));
            const record = this.store.get(run.id);
            if (record?.native) this.store.update(run.id, { native: { ...record.native, steeringMessages: [...(record.native.steeringMessages || []), ...consumed.map(item => ({ ...item, read: true }))] } });
          },
          reply: (text, replace) => { if (publishable()) this.store.append(run.id, { type: "delta", text: clean(text), replace }); },
          activity: event => {
            if (!publishable()) return;
            if (event.type === "provider") this.store.update(run.id, { provider: event });
            this.store.append(run.id, event);
          },
          durable: { root: this.service.agentProcessRoot(), deadlineAt: run.deadlineAt, isCurrent: () => this.service.isCurrentRuntime(),
            run: { runId: run.id, projectId: run.projectId, kind: "conversation", clientRequestId: run.clientRequestId },
          onStart: process => {
            const durableRecord = readDurableRecord(process);
            this.store.update(run.id, { process, native: { ...this.store.get(run.id)?.native, root: process.cwd, binding: durableRecord?.sessionBinding || this.store.get(run.id)?.native?.binding } });
          },
          onProgress: () => {},
          onEvent: (process, event) => { if (this.service.isCurrentRuntime()) {
            this.store.update(run.id, { process: structuredClone(process) });
            if (event.type === 'usage' && Number.isSafeInteger(event.inputTokens) && Number.isSafeInteger(event.outputTokens)) this.store.append(run.id, { type: 'usage', inputTokens: event.inputTokens!, outputTokens: event.outputTokens!, contextWindow: event.contextWindow, cachedInputTokens: event.cachedInputTokens, cacheWriteInputTokens: event.cacheWriteInputTokens, at: Date.parse(event.at) });
          } }
        }
      });
      if (publishable()) {
        const currentRun = this.store.get(run.id);
        if (currentRun && !currentRun.native?.binding) {
          this.store.update(run.id, { native: { ...native, root: result.root, binding: result.binding } });
        }
        this.complete(run, await this.finishNative(run, result.result, controller.signal, result.source.createdAt || new Date().toISOString(), result.source));
      }
      return;
      }
      const result = await this.service.discuss(run.projectId, { message: run.message, mode: "discussion" }, (text, replace) => {
        if (publishable()) this.store.append(run.id, { type: "delta", text: clean(text), replace });
      }, event => {
        if (!publishable()) return;
        if (event.type === "provider") this.store.update(run.id, { provider: event });
        this.store.append(run.id, event);
      }, {
        signal: controller.signal, runId: run.id, interruptedMessages: run.interruptedMessages, viewed: run.viewed,
        durable: {
          root: this.service.agentProcessRoot(), previousConversationId: run.previousRunId, deadlineAt: run.deadlineAt, isCurrent: () => this.service.isCurrentRuntime(),
          run: { runId: run.id, projectId: run.projectId, kind: "conversation", clientRequestId: run.clientRequestId },
          onStart: process => { this.store.update(run.id, { process: structuredClone(process) }); },
          onProgress: () => {},
          onEvent: (process) => { if (this.service.isCurrentRuntime()) this.store.update(run.id, { process: structuredClone(process) }); }
        }
      });
      if (!result) throw new ProjectServiceError("PROJECT_NOT_FOUND", "项目不存在");
      if (publishable()) this.complete(run, result);
    } catch (error) {
      if (!this.service.isCurrentRuntime() || (error as { code?: string })?.code === "AGENT_OWNER_CHANGED") return;
      const canceled = this.store.get(run.id)?.status === "canceling";
      if (run.native) await this.preserveInterruptedFiles(run);
      const code = canceled ? "AGENT_CANCELLED" : controller.signal.aborted ? "AGENT_TIMEOUT" : (error as { code?: string })?.code || "DISCUSSION_FAILED";
      this.fail(run, code, canceled ? "本轮已停止" : code === "AGENT_TIMEOUT" ? "本轮回复超时，可重试" : clean(error instanceof Error ? error.message : "回复失败").slice(0, 1000));
    } finally { clearTimeout(timeout); this.active.delete(run.id); }
  }
  private recover() {
    if (!this.service.isCurrentRuntime()) {
      for (const [id, controller] of this.active) if (this.store.get(id)?.native?.embedded) controller.abort(new Error("AGENT_OWNER_CHANGED"));
      return;
    }
    void this.inbox.tick();
    // Persisted replacement intent fences the predecessor before recovery can
    // publish its detached result, regardless of directory iteration order.
    for (const id of this.pending) {
      const queued = this.store.get(id);
      if (queued?.status === "queued" && queued.blockedByRunId) this.cancel(queued.blockedByRunId);
    }
    for (const id of this.pending) {
      const original = this.store.get(id);
      if (!original || conversationIsTerminal(original.status)) { this.pending.delete(id); continue; }
      if (this.active.has(original.id)) continue;
      if (original.blockedByRunId && original.status === "queued") {
        try { this.resumeReplacement(original); }
        catch (error) { this.fail(original, "DISCUSSION_RECOVERY_FAILED", error instanceof Error ? error.message : "引导恢复失败"); }
        continue;
      }
      try { this.recoverRun(original); }
      catch (error) { this.fail(original, "DISCUSSION_RECOVERY_FAILED", error instanceof Error ? error.message.slice(0, 500) : "运行恢复失败"); }
    }
  }
  private resumeReplacement(run: ConversationRunRecord) {
    const blocker = this.store.get(run.blockedByRunId!);
    if (!blocker) { this.fail(run, "STEER_BLOCKER_MISSING", "上一轮运行记录不存在"); return; }
    if (Date.now() >= Date.parse(run.deadlineAt)) { this.fail(run, "AGENT_TIMEOUT", "等待上一轮停止超时，可重试"); return; }
    // Recover the crash window after replacement persistence but before cancel.
    if (!conversationIsTerminal(blocker.status)) { this.cancel(blocker.id); return; }
    if (this.active.has(blocker.id)) return;
    if (blocker.process) {
      const record = readDurableRecord(blocker.process);
      // A terminal conversation alone does not prove the Provider has exited.
      if (!record) { this.fail(run, "STEER_PROCESS_UNCONFIRMED", "上一轮进程状态缺失，请检查运行记录"); return; }
      if (record.status !== "exited") {
        const handle = ownsDurableProcess(blocker.process) ? blocker.process : claimDurableProcess(blocker.process);
        if (handle) cancelDurableProcess(handle);
        return;
      }
    }
    if (!this.service.get(run.projectId)) { this.fail(run, "PROJECT_NOT_FOUND", "项目不存在"); return; }
    void this.execute(run);
  }
  private recoverRun(original: ConversationRunRecord) {
    let run = original;
    // Reconcile the small crash window between revision commit and Run completion.
    const existing = this.service.revisions(run.projectId).find(item => item.id === `conversation_${run.id}`);
    if (existing && !existing.workspaceTurn?.incomplete && run.status !== "canceling") { this.complete(run, { revision: existing }); return; }
    if (run.native?.embedded) {
      if (run.process) {
        const handle = ownsDurableProcess(run.process) ? run.process : claimDurableProcess(run.process);
        if (!handle) throw new ProjectServiceError("DISCUSSION_RECOVERY_FAILED", "内置模型的命令记录缺失，请核对执行状态");
        const record = readDurableRecord(handle);
        if (record?.status !== "exited") { cancelDurableProcess(handle); return; }
      }
      const controller = new AbortController();
      this.active.set(run.id, controller);
      void this.preserveInterruptedFiles(run).finally(() => {
        this.fail(run, run.status === "canceling" ? "AGENT_CANCELLED" : "DISCUSSION_INTERRUPTED",
          "内置模型回合已中断，已写入文件保留供核对或撤回；重试会重新发起请求。");
        this.active.delete(run.id);
      });
      return;
    }
    if (!run.process) { this.fail(run, "DISCUSSION_INTERRUPTED", "运行在 Provider 启动前中断，请重试"); return; }
    if (!run.process.recordPath?.startsWith(this.service.agentProcessRoot() + "/")) { this.fail(run, "DISCUSSION_RECOVERY_FAILED", "运行记录路径不匹配"); return; }
    if (!ownsDurableProcess(run.process)) {
      const process = claimDurableProcess(run.process);
      if (!process) { this.fail(run, "DISCUSSION_INTERRUPTED", "监督进程记录已中断"); return; }
      run = this.store.update(run.id, { process })!;
    }
    const handle = run.process!;
    const record = readDurableRecord(handle);
    if (!this.service.get(run.projectId) || run.status === "canceling") {
      cancelDurableProcess(handle);
      if (record?.status === "exited" || !record || !durableIsLive(record)) this.fail(run, "AGENT_CANCELLED", "本轮已停止");
      return;
    }
    if (!record || record.status === "running" && !durableIsLive(record)) { this.fail(run, "DISCUSSION_INTERRUPTED", "监督进程已中断，可重试"); return; }
    const streamReply = createNativeDiscussionStream((text, replace) => this.store.append(run.id, { type: "delta", text, replace }));
    const events = readDurableEvents(handle);
    for (const event of events.events) {
      if (event.type === 'usage' && Number.isSafeInteger(event.inputTokens) && Number.isSafeInteger(event.outputTokens)) this.store.append(run.id, { type: 'usage', inputTokens: event.inputTokens!, outputTokens: event.outputTokens!, contextWindow: event.contextWindow, cachedInputTokens: event.cachedInputTokens, cacheWriteInputTokens: event.cacheWriteInputTokens, at: Date.parse(event.at) });
      if (event.type === "reply" && typeof event.text === "string") streamReply(event.text, event.replace);
      if (event.type === "progress" && typeof event.text === "string") this.store.append(run.id, { type: "progress", text: event.text, at: Date.parse(event.at) });
      if (event.type === "activity" && typeof event.summary === "string") this.store.append(run.id, { type: "step", kind: "status", text: event.summary, at: Date.parse(event.at), started: true });
      if (event.type === "tool" && event.name) this.store.append(run.id, { type: "tool", name: event.name, status: /fail|error/i.test(event.status || "") ? "failed" : /done|complete|success/i.test(event.status || "") ? "done" : "running", at: Date.parse(event.at) });
    }
    handle.eventOffset = events.cursor;
    this.store.update(run.id, { process: handle });
    if (record.status !== "exited") return;
    const result = record.result;
    if (!result || result.reason !== "exit" || result.code !== 0 || result.protocolError) {
      this.fail(run, result?.reason === "cancelled" ? "AGENT_CANCELLED" : result?.reason === "timeout" ? "AGENT_TIMEOUT" : "DISCUSSION_FAILED", "本轮回复未完成，可重试"); return;
    }
    if (run.native) {
      const controller = new AbortController();
      this.active.set(run.id, controller);
      void this.finishNative(run, result, controller.signal, record.finishedAt || new Date().toISOString()).then(
        finished => this.complete(run, finished),
        error => this.fail(run, controller.signal.aborted ? "AGENT_CANCELLED" : "DISCUSSION_RECOVERY_FAILED", error instanceof Error ? error.message : "工作区回合恢复失败")
      ).finally(() => this.active.delete(run.id));
      return;
    }
    const project = this.service.get(run.projectId)!;
    const reply = redactAgentCallText(replySchema.parse({ reply: discussionReplyText(result.stdout) }).reply, providerCallSecrets(this.service.settingsForProject(project)));
    let summary: ConversationRun = { id: run.id, startedAt: Date.parse(run.createdAt), finishedAt: Date.parse(record.finishedAt!), tools: [], memory: run.memory };
    for (const event of this.store.readEvents(run.id, 0, true)) if (event.type === "usage" || event.type === "context" || event.type === "file" || event.type === "provider" || event.type === "step" || event.type === "tool" || event.type === "progress") summary = applyConversationActivity(summary, event as ConversationActivity);
    const source = { providerId: run.provider?.providerId || "recovered", providerName: run.provider?.providerName || "Agent", model: run.provider?.model, createdAt: record.finishedAt! };
    this.complete(run, this.service.recoverDiscussion(run.projectId, { id: run.id, message: run.message, interruptedMessages: run.interruptedMessages, reply, source, run: summary }));
  }
}
