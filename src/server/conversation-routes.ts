import { freezeMessageReferences } from "./conversation-input-context";
import { providerCallSecrets } from '../services/provider-call-records';
import { registerWorkspaceDeliveryRoutes } from "./workspace-delivery-routes";
import { frozenRunPreviewCsp } from "./local-request-boundary";
import { ProjectServiceError } from "../services/projectServiceHelpers";
import { memoryTarget } from "../domain/project/project-memory";
import { supportsNativeWorkspace } from "./native-workspace-turn";
import { pendingToolApproval, decideToolApproval, decideToolQuestion } from "./process/durable-process";
import { randomUUID } from "node:crypto";
import type { Express, Response } from "express";
import { z } from "zod";
import type { ProjectService } from "../services/projectService";
import { ConversationRuns } from "./conversation-runs";
import { conversationIsTerminal } from "./conversation-run-store";
import { resolveProjectMessageIntent } from "../services/project-message-intent";

const conversationInput = z.object({
  delivery: z.enum(['auto', 'steer', 'next', 'restart']).optional(),
  attachments: z.array(z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('material'), id: z.string().min(1).max(200), version: z.number().int().positive().optional() }).strict(),
    z.object({ kind: z.literal('workspace'), path: z.string().min(1).max(1000), startLine: z.number().int().positive().optional(), endLine: z.number().int().positive().optional() }).strict(),
    z.object({ kind: z.literal('message'), runId: z.string().uuid() }).strict(),
    z.object({ kind: z.literal('snippet'), label: z.string().trim().min(1).max(120), content: z.string().min(1).max(12000) }).strict()
  ])).max(6).optional(),
  providerId: z.string().regex(/^[\w-]{1,100}$/).optional(), model: z.string().trim().min(1).max(120).optional(),
  effort: z.enum(['low', 'medium', 'high']).optional(), readOnly: z.boolean().optional(),
  freshContext: z.boolean().optional(), forkFromRunId: z.string().uuid().optional()
}).strict();
const messageInput = z.object({ message: z.string().trim().min(1).max(2000), mode: z.literal("discussion").optional(), clientRequestId: z.string().regex(/^[\w-]{8,128}$/).optional() });
function errorResponse(response: Response, error: unknown) {
  const code = (error as { code?: string })?.code || "DISCUSSION_FAILED";
  return response.status(["PROJECT_NOT_FOUND", "RUN_NOT_FOUND"].includes(code) ? 404 : code === "INVALID_DISCUSSION" ? 400 : /RUNNING|CONFLICT|OWNER_CHANGED|RUN_NOT_ACTIVE/.test(code) ? 409 : 502).json({ code, message: error instanceof Error ? error.message : "回复失败" });
}

export function registerConversationRoutes(app: Express, service: ProjectService, otherWriterActive: (projectId: string) => boolean = () => false) {
  const runs = new ConversationRuns(service, undefined, otherWriterActive);
  registerWorkspaceDeliveryRoutes(app, service, runs, otherWriterActive);
  const assertWorkspaceAvailable = (projectId: string) => {
    if (service.get(projectId)?.nativeWorkspace && otherWriterActive(projectId)) {
      throw new ProjectServiceError("WORKSPACE_RUNNING", "当前项目正在执行其他写入操作。");
    }
  };
  app.get('/api/projects/:id/conversation/inbox', (request, response) => {
    try { return response.set('Cache-Control', 'no-store').json(runs.inbox.view(request.params.id)); }
    catch (error) { return errorResponse(response, error); }
  });
  app.post('/api/projects/:id/conversation/inbox', async (request, response) => {
    const parsed = z.object({ message: z.string().trim().min(1).max(2000), clientRequestId: z.string().uuid(), input: conversationInput.default({}) }).strict().safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ code: 'INVALID_DISCUSSION', message: '消息配置有误' });
    try {
      assertWorkspaceAvailable(request.params.id);
      const item = runs.inbox.enqueue(request.params.id, parsed.data.message, parsed.data.input, parsed.data.clientRequestId, Boolean(parsed.data.input.attachments?.length));
      await runs.inbox.prepare(item.id);
      return response.status(202).json({ item: runs.inbox.get(item.id) });
    } catch (error) { return errorResponse(response, error); }
  });
  app.patch('/api/projects/:id/conversation/inbox/:itemId', (request, response) => {
    const parsed = z.discriminatedUnion('action', [
      z.object({ action: z.literal('edit'), revision: z.number().int().positive(), message: z.string().trim().min(1).max(2000) }).strict(),
      z.object({ action: z.literal('remove'), revision: z.number().int().positive() }).strict(),
      z.object({ action: z.literal('send-now'), revision: z.number().int().positive() }).strict()
    ]).safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ code: 'INVALID_DISCUSSION', message: '队列操作有误' });
    try {
      const { id, itemId } = request.params, value = parsed.data;
      if (value.action === 'remove') return response.json({ item: runs.inbox.remove(id, itemId, value.revision) });
      const item = value.action === 'send-now' ? runs.inbox.promote(id, itemId, value.revision) : runs.inbox.edit(id, itemId, value.revision, value.message);
      return response.json({ item });
    } catch (error) { return errorResponse(response, error); }
  });
  app.post('/api/projects/:id/conversation/inbox/control', (request, response) => {
    const parsed = z.object({ paused: z.boolean(), stopActive: z.boolean().optional() }).strict().refine(value => !value.stopActive || value.paused).safeParse(request.body);
    if (!parsed.success || !service.get(request.params.id)) return response.status(400).json({ code: 'INVALID_DISCUSSION', message: '队列状态有误' });
    try { if (parsed.data.stopActive) runs.cancelProject(request.params.id); else runs.inbox.pause(request.params.id, parsed.data.paused); return response.json(runs.inbox.view(request.params.id)); }
    catch (error) { return errorResponse(response, error); }
  });
  app.get("/api/projects/:id/memory", (request, response) => {
    const memory = service.projectMemory.view(request.params.id);
    return memory ? response.set("Cache-Control", "no-store").json(memory) : response.sendStatus(404);
  });
  app.post("/api/projects/:id/memory/dismiss-failures", (request, response) => {
    const input = z.object({ cursor: z.number().int().nonnegative().safe() }).safeParse(request.body);
    if (!input.success) return response.status(400).json({ message: "记忆操作无效" });
    try {
      const memory = service.projectMemory.dismissFailures(request.params.id, input.data.cursor);
      return memory ? response.json(memory) : response.sendStatus(404);
    } catch (error) { return errorResponse(response, error); }
  });
  app.patch("/api/projects/:id/memory/:decisionId", (request, response) => {
    const input = z.object({ action: z.enum(["revoke", "delete"]), version: z.number().int().nonnegative() }).safeParse(request.body);
    if (!input.success) return response.status(400).json({ message: "记忆操作无效" });
    try {
      const memory = service.projectMemory.remove(request.params.id, request.params.decisionId, input.data.action, input.data.version);
      return memory ? response.json(memory) : response.sendStatus(404);
    } catch (error) { return errorResponse(response, error); }
  });
  const intentInput = z.object({
    message: messageInput.shape.message,
    viewed: z.object({ deliverableId: z.enum(["prd", "prototype", "technical", "plan", "task"]), version: z.number().int().positive() }).optional(),
    clarification: z.object({ original: messageInput.shape.message, question: z.string().max(240) }).optional()
  });
  app.post("/api/projects/:id/conversation/intent", async (request, response) => {
    const parsed = intentInput.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ message: "请检查项目消息" });
    const project = service.get(request.params.id);
    if (!project) return response.status(404).json({ message: "项目不存在" });
    const controller = new AbortController();
    const close = () => controller.abort();
    response.once("close", close);
    try {
      const history = service.revisions(project.id).slice(0, 4).reverse().map(item => ({
        request: item.request.slice(0, 2000), reply: item.reply?.slice(-3000)
      }));
      const deliverables = (service.getDeliverables(project.id) || []).map(({ id, title }) => ({ id, title }));
      const intent = await resolveProjectMessageIntent({ ...parsed.data, history, deliverables }, service.settingsForProject(project), AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]));
      return response.json(intent);
    } catch (error) { return errorResponse(response, error); }
    finally { response.off("close", close); }
  });
  const view = (id: string) => { const run = runs.get(id); return run && service.get(run.projectId) ? { runId: run.id, projectId: run.projectId, clientRequestId: run.clientRequestId, status: run.status, message: run.message, createdAt: run.createdAt, finishedAt: run.finishedAt, error: run.error, replacesRunId: run.replacesRunId, blockedByRunId: run.blockedByRunId, retryOfRunId: run.retryOfRunId, interruptedMessages: run.interruptedMessages, input: run.input, branchId: run.branchId, branchFromRunId: run.branchFromRunId } : undefined; };
  const subscribe = (id: string, after: number, response: Response, legacy = false) => {
    response.status(200).set({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    response.flushHeaders();
    let cursor = after, closed = false, blocked = false, lastHeartbeat = Date.now();
    let timer: ReturnType<typeof setInterval> | undefined;
    const drained = () => { blocked = false; tick(); };
    const close = () => { closed = true; if (timer) clearInterval(timer); response.off("close", close); response.off("drain", drained); };
    response.on("close", close);
    const tick = () => {
      if (closed || blocked) return;
      try {
        if (!service.isCurrentRuntime()) { close(); response.end(); return; }
        for (const event of runs.store.readEvents(id, cursor, !legacy)) {
          const { sequence, at, ...payload } = event;
          const data = (event.type === "tool" || event.type === "progress") ? { ...payload, at } : payload;
          const frame = legacy ? `data: ${JSON.stringify(data)}\n\n` : `id: ${sequence}\ndata: ${JSON.stringify({ ...data, sequence })}\n\n`;
          cursor = sequence;
          if (!response.write(frame)) { blocked = true; response.once("drain", drained); return; }
        }
        const run = runs.store.get(id);
        if (!run || conversationIsTerminal(run.status)) { close(); response.end(); return; }
        if (Date.now() - lastHeartbeat >= 10_000) { if (!response.write(": heartbeat\n\n")) { blocked = true; response.once("drain", drained); } lastHeartbeat = Date.now(); }
      } catch { close(); response.end(); }
    };
    timer = setInterval(tick, 200); timer.unref(); tick();
  };
  app.post("/api/projects/:id/conversation/runs", async (request, response) => {
    const parsed = messageInput.extend({ message: z.string().trim().min(1).max(50000), clientRequestId: z.string().regex(/^[\w-]{8,128}$/), retryOfRunId: z.string().uuid().optional(), viewed: memoryTarget.optional(), input: conversationInput.optional() }).safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ code: "INVALID_DISCUSSION", message: "消息或请求标识不正确" });
    try {
      const id = request.params.id;
      assertWorkspaceAvailable(id);
      if (parsed.data.input?.attachments?.length) await freezeMessageReferences(service, runs.store, service.agentProcessRoot(), id, parsed.data.clientRequestId, parsed.data.input);
      const run = runs.start(id, parsed.data);
      return response.status(202).json(view(run.id));
    }
    catch (error) { return errorResponse(response, error); }
  });
  app.post("/api/projects/:id/conversation/workspace", async (request, response) => {
    const parsed = z.object({ resetThread: z.boolean().default(false), enabled: z.boolean().default(true) }).safeParse(request.body || {});
    if (!parsed.success) return response.status(400).json({ message: "会话设置无效" });
    const id = request.params.id;
    const current = service.get(id);
    if (!current) return response.sendStatus(404);
    if (runs.store.activeForProject(id) || otherWriterActive(id)) {
      return response.status(409).json({ message: "请等运行中的任务结束" });
    }
    try {
      if (parsed.data.enabled && !await supportsNativeWorkspace(service.settingsForProject(current))) {
        return response.status(409).json({ code: "WORKSPACE_PROVIDER_UNSUPPORTED", message: "请先在设置中启用并连接一个可用的 Agent 或模型服务。" });
      }
      if (runs.store.activeForProject(id) || otherWriterActive(id)) return response.status(409).json({ message: "请等运行中的任务结束" });
      return response.json({ project: service.enableNativeWorkspace(id, parsed.data.resetThread, parsed.data.enabled) });
    }
    catch (error) { return errorResponse(response, error); }
  });
  app.get("/api/projects/:id/conversation/runs/:runId/files/*", (request, response) => {
    try {
      const marker = "/files/";
      const path = decodeURIComponent(request.path.slice(request.path.indexOf(marker) + marker.length));
      const file = runs.workspaceFile(request.params.id, request.params.runId, path);
      if (!file) return response.sendStatus(404);
      response.set({ "Content-Type": file.mime, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": frozenRunPreviewCsp(response.locals.previewIsolatedOrigin === true) });
      return response.send(file.bytes);
    } catch { return response.sendStatus(404); }
  });
  app.post("/api/projects/:id/conversation/runs/:runId/rollback", (request, response) => {
    try {
      if (otherWriterActive(request.params.id)) return response.status(409).json({ message: "等当前工作区操作结束后再撤回。" });
      const revision = runs.rollback(request.params.id, request.params.runId);
      return revision ? response.json({ revision: service.publicRevisions(request.params.id, [revision])[0] }) : response.sendStatus(404);
    } catch (error) { return errorResponse(response, error); }
  });
  app.get("/api/projects/:id/conversation/runs/active", (request, response) => {
    if (!service.get(request.params.id)) return response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
    const run = runs.store.activeForProject(request.params.id);
    return response.json({ run: run ? view(run.id) : null });
  });
  app.get("/api/projects/:id/conversation/runs/history", (request, response) => {
    if (!service.get(request.params.id)) return response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
    const cursor = z.string().uuid().optional().safeParse(request.query.before);
    if (!cursor.success || cursor.data && runs.store.get(cursor.data)?.projectId !== request.params.id) return response.status(400).json({ code: "INVALID_EVENT_CURSOR", message: "历史游标不正确" });
    return response.json(runs.store.recoveryHistory(request.params.id, cursor.data));
  });
  app.get("/api/conversation/runs/:id", (request, response) => { const run = view(request.params.id); return run ? response.json(run) : response.status(404).json({ code: "RUN_NOT_FOUND", message: "运行不存在" }); });
  app.get("/api/conversation/runs/:id/approval", (request, response) => {
    const run = runs.store.get(request.params.id);
    const project = run && service.get(run.projectId);
    const approval = service.isCurrentRuntime() && project && run?.status === "running" && run.native && run.process && pendingToolApproval(run.process, run.id, run.projectId, providerCallSecrets(service.settingsForProject(project)));
    return response.json({ approval: approval || null });
  });
  app.post("/api/conversation/runs/:id/approval", (request, response) => {
    const input = z.union([
      z.object({ id: z.string().uuid(), kind: z.literal('approval').optional(), approved: z.boolean() }).strict(),
      z.object({ id: z.string().uuid(), kind: z.literal('question'), skipped: z.boolean(), answers: z.record(z.string(), z.object({ answers: z.array(z.string().max(2000)).min(1).max(8) }).strict()).optional() }).strict()
        .refine(value => value.skipped ? value.answers === undefined : value.answers !== undefined)
    ]).safeParse(request.body);
    if (!input.success) return response.status(400).json({ message: "审批参数有误" });
    const run = runs.store.get(request.params.id);
    const project = run && service.get(run.projectId);
    const secrets = project ? providerCallSecrets(service.settingsForProject(project)) : [];
    if (!service.isCurrentRuntime() || !project || run?.status !== "running" || !run.native || !run.process ||
        !(input.data.kind === 'question' ? decideToolQuestion(run.process, run.id, input.data.id, input.data, run.projectId, secrets)
          : decideToolApproval(run.process, run.id, input.data.id, input.data.approved, run.projectId, secrets))) {
      return response.status(409).json({ message: "操作已结束或审批已过期" });
    }
    return response.json({ ok: true });
  });
  app.post("/api/conversation/runs/:id/cancel", (request, response) => {
    if (!view(request.params.id)) return response.status(404).json({ code: "RUN_NOT_FOUND", message: "运行不存在" });
    try { const run = runs.get(request.params.id); if (run) runs.inbox.pause(run.projectId, true); runs.cancel(request.params.id); return response.json(view(request.params.id)); } catch (error) { return errorResponse(response, error); }
  });
  app.post("/api/conversation/runs/:id/steer-workspace", async (request, response) => {
    const input = messageInput.extend({ clientRequestId: z.string().uuid() }).safeParse(request.body);
    if (!input.success) return response.status(400).json({ message: "引导消息不完整" });
    try {
      await runs.steerWorkspace(request.params.id, input.data.message, input.data.clientRequestId);
      return response.json({ ok: true });
    } catch (error) { return errorResponse(response, error); }
  });
  app.post("/api/conversation/runs/:id/steer", (request, response) => {
    const parsed = messageInput.extend({ clientRequestId: z.string().regex(/^[\w-]{8,128}$/) }).safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ code: "INVALID_DISCUSSION", message: "消息或请求标识不正确" });
    try { const run = runs.steer(request.params.id, parsed.data); return response.status(202).json(view(run.id)); }
    catch (error) { return errorResponse(response, error); }
  });
  app.get("/api/conversation/runs/:id/events", (request, response) => {
    if (!view(request.params.id)) return response.status(404).json({ code: "RUN_NOT_FOUND", message: "运行不存在" });
    const raw = request.query.after ?? request.header("Last-Event-ID") ?? "0";
    if (typeof raw !== "string" || !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) return response.status(400).json({ code: "INVALID_EVENT_CURSOR", message: "事件游标不正确" });
    subscribe(request.params.id, Number(raw), response);
  });
  // Compatibility wrapper: old clients also use the durable Run, never a second Provider request.
  app.post("/api/projects/:id/conversation/events", (request, response) => {
    const parsed = messageInput.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ code: "INVALID_DISCUSSION", message: "请输入 1 到 2000 个字符的消息" });
    try { assertWorkspaceAvailable(request.params.id); const run = runs.start(request.params.id, { ...parsed.data, clientRequestId: parsed.data.clientRequestId || randomUUID() }); subscribe(run.id, 0, response, true); }
    catch (error) { return errorResponse(response, error); }
  });
  app.post("/api/projects/:id/conversation", async (request, response) => {
    const parsed = z.object({ message: z.string().trim().min(1).max(2000), mode: z.enum(["discussion", "understanding"]).default("discussion"), clientRequestId: z.string().regex(/^[\w-]{8,128}$/).optional() }).safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ code: "INVALID_DISCUSSION", message: "请输入 1 到 2000 个字符的消息" });
    response.setHeader("Cache-Control", "no-store");
    try {
      if (parsed.data.mode === "understanding") {
        if (runs.store.activeForProject(request.params.id)) return response.status(409).json({ code: "DISCUSSION_RUNNING", message: "正在回复上一条消息，请稍后发送" });
        const result = await service.discuss(request.params.id, parsed.data);
        return result ? response.status(201).json(result) : response.status(404).json({ code: "PROJECT_NOT_FOUND", message: "项目不存在" });
      }
      assertWorkspaceAvailable(request.params.id);
      const run = runs.start(request.params.id, { message: parsed.data.message, clientRequestId: parsed.data.clientRequestId || randomUUID() });
      // Only wait for this HTTP response. The Run survives a closed response.
      let cursor = 0;
      while (!response.destroyed && service.isCurrentRuntime()) {
        const events = runs.store.readEvents(run.id, cursor, true);
        cursor = events.at(-1)?.sequence || cursor;
        const complete = events.find(event => event.type === "complete");
        if (complete?.type === "complete") return response.status(201).json(complete.result);
        const error = events.find(event => event.type === "error");
        if (error?.type === "error") return errorResponse(response, Object.assign(new Error(error.message), { code: error.code }));
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    } catch (error) { return errorResponse(response, error); }
    return undefined;
  });
  return runs;
}
