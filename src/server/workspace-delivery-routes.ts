import { redactAgentCallText } from "./process/agent-call-records.mjs";
import { draftWorkspaceDelivery } from "../services/provider-workspace-delivery-draft";
import { workspaceTaskDraft } from "../domain/project/workspace-delivery-draft";
import { z } from "zod";
import type { Express } from "express";
import { nativeWorkspaceRoot } from "./native-workspace-turn";
import { frozenWorkspaceFiles } from "./workspace-turn-files";
import { checkWorkspaceAcceptance } from "./workspace-acceptance";
import { workspaceAcceptanceScenarios } from "../domain/project/workspace-acceptance";
import { containsCredentialMarker, containsCredentialValue } from "./process/credential-markers.mjs";
import { providerCallSecrets } from "../services/provider-call-records";
import { ProjectServiceError } from "../services/projectServiceHelpers";
import { readWorkspaceTaskSource, workspaceSourceDigest } from "./workspace-task-source";
import type { ConversationRuns } from "./conversation-runs";
import type { ProjectService } from "../services/projectService";

export function registerWorkspaceDeliveryRoutes(app: Express, service: ProjectService, runs: ConversationRuns, otherWriterActive: (id: string) => boolean) {
  const checking = new Set<string>();
  const base = "/api/projects/:id/conversation/runs/:runId";
  function source(projectId: string, runId: string) {
    const project = service.get(projectId), run = runs.get(runId);
    const revision = service.revisions(projectId).find(r => r.id === "conversation_" + runId);
    if (!project || run?.projectId !== projectId || !revision) throw new ProjectServiceError("WORKSPACE_SOURCE_INVALID", "成果不存在");
    if (run.status !== "completed" || revision.workspaceTurn?.security !== "passed" || revision.workspaceTurn.reverted || revision.workspaceTurn.incomplete ||
      run.native?.root !== nativeWorkspaceRoot(project)) throw new ProjectServiceError("WORKSPACE_SOURCE_STALE", "成果状态或工作区已变化，请重新选择");
    if (runs.store.activeForProject(projectId) || otherWriterActive(projectId)) throw new ProjectServiceError("WORKSPACE_RUNNING", "请等待当前工作区操作结束");
    return { project, run, revision, secrets: providerCallSecrets(service.settingsForProject(project)), directory: runs.store.directory(runId) };
  }
  const drafting = new Set<string>();
  app.post<{ id: string; runId: string }>(base + "/delivery-draft", async (req, res) => {
    const parsed = z.object({ kind: z.enum(["task", "acceptance"]), path: z.string().min(1).max(300), goal: z.string().trim().max(2000).optional() }).strict().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "请选择成果和草案类型" });
    const id = req.params.id;
    if (drafting.has(id)) return res.status(409).json({ message: "正在起草，请等待本次结果" });
    let draftSecrets: string[] = [];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60_000);
    const close = () => { if (!res.writableEnded) controller.abort(); };
    res.on("close", close);
    try {
      const { project, revision, secrets, directory } = source(id, req.params.runId);
      draftSecrets = secrets;
      const { path, kind, goal } = parsed.data;
      const evidence = revision.workspaceTurn!;
      if (!(kind === "task" && evidence.documents.includes(path)) && !evidence.previews.some(row => row.path === path)) throw new ProjectServiceError("WORKSPACE_SOURCE_INVALID", "请选择本回合文档或原型");
      if (containsCredentialMarker(goal || "", secrets)) throw new Error("草案要求含敏感信息");
      const files = frozenWorkspaceFiles(directory, secrets, [path], true);
      const memoryVersion = project.memory?.version ?? 0, acceptanceVersion = project.workspaceAcceptance?.version ?? 0;
      drafting.add(id);
      const draft = await draftWorkspaceDelivery({ project: structuredClone(project), settings: service.settingsForProject(project), files, path, kind, goal, signal: controller.signal });
      controller.signal.throwIfAborted();
      const current = source(id, req.params.runId).project;
      if (!service.isCurrentRuntime() || (current.memory?.version ?? 0) !== memoryVersion || (current.workspaceAcceptance?.version ?? 0) !== acceptanceVersion) throw new Error("项目依据已变化，请重新起草");
      return res.json({ draft, memoryVersion, acceptanceVersion });
    } catch (error) { return res.status(409).json({ message: redactAgentCallText(error instanceof Error ? error.message : "草案未完成，请重试或手动填写", draftSecrets) }); }
    finally { clearTimeout(timer); res.off("close", close); drafting.delete(id); }
  });
  app.post<{ id: string; runId: string }>(base + "/task", (req, res) => {
    const parsed = workspaceTaskDraft.extend({ path: z.string().min(1).max(300), memoryVersion: z.number().int().nonnegative() }).strict().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "请填写任务目标、验收标准和允许修改的相对路径" });
    try {
      const { project, run, revision, secrets, directory } = source(req.params.id, req.params.runId);
      const { path, title, criteria, allowedPaths, memoryVersion } = parsed.data;
      if (containsCredentialValue(parsed.data, secrets)) throw new ProjectServiceError("WORKSPACE_SOURCE_INVALID", "交接内容含敏感信息");
      const evidence = revision.workspaceTurn!;
      if (!evidence.documents.includes(path) && !evidence.previews.some(p => p.path === path)) throw new ProjectServiceError("WORKSPACE_SOURCE_INVALID", "请选择本回合文档或原型");
      const files = frozenWorkspaceFiles(directory, secrets, [path], true);
      const workspaceSource = { runId: run.id, root: run.native!.root!, entry: path, paths: files.map(f => f.path), digest: workspaceSourceDigest(files) };
      readWorkspaceTaskSource(project, { workspaceSource } as import("../domain/project/types").AgentTask, service.agentProcessRoot(), secrets, true);
      const task = service.startWorkspaceTask(project.id, workspaceSource, title, criteria, allowedPaths, memoryVersion);
      return res.status(201).json({ taskId: task.id, title: task.title });
    } catch (e) { return res.status(409).json({ message: e instanceof Error ? e.message : "交接失败" }); }
  });
  app.post<{ id: string; runId: string }>(base + "/acceptance", async (req, res) => {
    const parsed = z.object({ version: z.number().int().nonnegative(), scenarios: workspaceAcceptanceScenarios }).strict().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "请填写有效的验收步骤，并以结果断言结束" });
    const projectId = req.params.id;
    if (checking.has(projectId)) return res.status(409).json({ message: "当前项目正在验收" });
    try {
      const { project, secrets, directory } = source(projectId, req.params.runId);
      if (containsCredentialValue(parsed.data, secrets)) throw new ProjectServiceError("WORKSPACE_SOURCE_INVALID", "验收步骤含敏感信息");
      if (new Set(parsed.data.scenarios.map(s => s.path + "\0" + s.name)).size !== parsed.data.scenarios.length) throw new ProjectServiceError("WORKSPACE_SOURCE_INVALID", "同一页面的验收目标请使用不同名称");
      const files = frozenWorkspaceFiles(directory, secrets, parsed.data.scenarios.map(s => s.path), true);
      if (parsed.data.scenarios.some(s => !files.some(f => f.path === s.path))) throw new ProjectServiceError("WORKSPACE_SOURCE_INVALID", "验收入口不在当前冻结成果中");
      service.saveWorkspaceAcceptance(projectId, parsed.data.version, parsed.data.scenarios);
      const plan = structuredClone(project.workspaceAcceptance!);
      checking.add(projectId);
      const acceptance = await checkWorkspaceAcceptance(files, plan);
      source(projectId, req.params.runId);
      if (service.get(projectId)?.workspaceAcceptance?.version !== plan.version) throw new ProjectServiceError("WORKSPACE_CONFLICT", "验收配置已变化");
      const revision = service.recordWorkspaceAcceptance(projectId, req.params.runId, acceptance);
      // Keep historical replay and the visible revision on the same persisted result.
      runs.store.commitResult(req.params.runId, { revision });
      return res.json({ project, revision: service.publicRevisions(projectId, [revision])[0] });
    } catch (e) { return res.status(409).json({ message: e instanceof Error ? e.message : "验收未完成，请刷新项目状态" }); }
    finally { checking.delete(projectId); }
  });
}
