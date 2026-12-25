import { projectMemoryContext } from "./project-memory-context";
import { containsCredentialMarker } from "../server/process/credential-markers.mjs";
import { publicWorkspaceRevision } from "./workspace-evidence-output";
import { ProjectMemoryService } from "./project-memory-service";
import { extractProjectDecisions } from "./provider-project-memory";
import { providerCallSecrets } from "./provider-call-records";
import { redactAgentCallText } from "../server/process/agent-call-records.mjs";
import { shouldExtractProjectMemory, type MemoryMessage } from "../domain/project/project-memory";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { documentKind, isMarkdownDocumentId } from "../domain/project/proposal-markdown";
import { projectWantsProposal, type DeliveryProfile } from "../domain/project/delivery-profile";
import { prototypeApprovalReadiness } from "../domain/project/prototypeReviewPolicy";
import type { AgentTask, CompanyTemplate, CompanyTemplateInput, ImprovementRun, ImprovementRunTrigger, PrototypeRepairInput, PrototypeRepairJob } from "../domain/project/types";
import { type AgentProfile, type AgentState, type AgentTaskQueryFilter, type AppSettings, type Deliverable, type DeliverableComment, type DeliverableVersionComparison, type DesignSystem, type ImplementationTarget, type Material, type MaterialSnapshot, type MaterialStorageStats, type MaterialVersionComparison, type Project, type ProjectAcceptanceAudit, type ProjectEvaluation, type ProjectImplementationMode, type ProjectInput, type ProjectReleaseReadiness, type ProjectReview, type ProjectRevision, type ProjectRevisionImpact, type ProjectRevisionScope, type ProjectRevisionTarget, type ProjectRuntimeCheckResult, type ProjectRuntimeConfig, type ProjectTraceability, type ProjectTruth, type PrototypeGenerationContext, type PrototypeGenerationInput, type PrototypeInteraction, type PrototypeInteractionAcceptanceMapping, type PrototypeInteractionResult, type PrototypeStarter, type StorageHealth, type TaskPackageRebuildResult } from "../domain/project/types";
import { AGENT_CHECKPOINT_LOG_ENTRIES, trimAgentLogs } from "../server/agentLogs";
import { StateStore, materializeState, type PersistedPrototypeGenerationJob, type PersistedState } from "../server/stateStore";
import { backupProject, importProjectBackup } from './project-backup-service';
import { ProjectDeliverableService } from './project-deliverable-service';
import { ProjectImprovementService } from './project-improvement-service';
import { ProjectMaterialService } from './project-material-service';
import { ProjectMcpService } from './project-mcp-service';
import { ProjectPlanningService } from './project-planning-service';
import { ProjectPrototypeJobsService } from './project-prototype-jobs-service';
import { ProjectPrototypeRecoveryService } from './project-prototype-recovery-service';
import { ProjectPrototypeRepairService } from './project-prototype-repair-service';
import { ProjectPrototypeService } from './project-prototype-service';
import { ProjectReadModelService } from './project-read-model-service';
import { ProjectResourceService } from './project-resource-service';
import { ProjectResourceTransferService } from './project-resource-transfer-service';
import { ProjectRuntimeService } from './project-runtime-service';
import { ProjectStartupService } from './project-startup-service';
import { ProjectTaskService } from './project-task-service';
import { materialStorageRoot, ProjectServiceError, projectWorkspacePath, projectWorkspaceRoot, safeSegment, type DesignSystemContent, type ProjectBackup, type ProjectMaterialInput, type ProjectTemplateContent, type WorkspaceResourceBundle } from "./projectServiceHelpers";
import { repairPrototypeWithProvider, reviewPrototypeArtifactWithProvider } from "./providerRuntime";
export { ProjectServiceError, projectWorkspaceRoot, type ProjectBackup, type WorkspaceResourceBundle };

/** Compatibility facade: composition, ownership and persistence only. */
export class ProjectService {
  private readonly state: PersistedState;
  private readonly writerToken: string;
  readonly projectMemory: ProjectMemoryService;
  private readonly projectPlanningService: ProjectPlanningService;
  private readonly projectResourceTransferService: ProjectResourceTransferService;
  private readonly projectResourceService: ProjectResourceService;
  private readonly projectMaterialService: ProjectMaterialService;
  private readonly projectPrototypeService: ProjectPrototypeService;
  private readonly projectImprovementService: ProjectImprovementService;
  private readonly projectPrototypeJobsService: ProjectPrototypeJobsService;
  private readonly projectPrototypeRepairService: ProjectPrototypeRepairService;
  private readonly projectPrototypeRecoveryService: ProjectPrototypeRecoveryService;
  private readonly projectDeliverableService: ProjectDeliverableService;
  private readonly projectRuntimeService: ProjectRuntimeService;
  private readonly projectMcpService: ProjectMcpService;
  private readonly projectTaskService: ProjectTaskService;
  private readonly projectReadModelService: ProjectReadModelService;
  private readonly projectStartupService: ProjectStartupService;
  private readonly prototypeOperations = new Map<string, string>();
  private readonly lazyStartup: boolean;
  private readonly reconciledProjects = new Set<string>();
  private projectRemovalCleanup?: (projectId: string) => void;

  constructor(private readonly store = new StateStore()) {
    // Repository-backed production state uses lazy collection proxies. The
    // compatibility snapshot format and in-memory tests keep the eager path.
    this.lazyStartup = Boolean((store as StateStore & { supportsLazyRead?: () => boolean }).supportsLazyRead?.());
    this.state = store.read({ lazy: this.lazyStartup });
    this.writerToken = store.claimWriter();
    this.projectPlanningService = new ProjectPlanningService(this.state, {
      addProjectMaterial: (...args) => this.addProjectMaterial(...args),
      acceptMemory: (id, message) => this.acceptMemory(id, message),
      waitForEarlierMemory: (id, sourceId, signal) => this.waitForEarlierMemory(id, sourceId, signal),
      persist: (...args) => this.persist(...args),
      get: (...args) => this.get(...args),
      settingsForProject: (...args) => this.settingsForProject(...args),
      getDeliverables: (...args) => this.getDeliverables(...args),
      isCurrentRuntime: (...args) => this.isCurrentRuntime(...args)
    });
    this.projectResourceTransferService = new ProjectResourceTransferService(this.state, {
      commitResources: (next) => { const merged = { ...this.state, ...next }; this.store.write(merged, { projectIds: [], globals: true }); }
    });
    this.projectResourceService = new ProjectResourceService(this.state, {
      persistGlobals: (...args) => this.persistGlobals(...args),
      get: (...args) => this.get(...args),
      settingsForProject: (...args) => this.settingsForProject(...args),
      persist: (...args) => this.persist(...args)
    });
    this.projectMaterialService = new ProjectMaterialService(this.state, {
      persistGlobals: (...args) => this.persistGlobals(...args),
      get: (...args) => this.get(...args),
      persist: (...args) => this.persist(...args),
      agentStatus: (...args) => this.agentStatus(...args)
    });
    this.projectPrototypeService = new ProjectPrototypeService(this.state, {
      get: (...args) => this.get(...args),
      resolvePrototypeGenerationContext: (...args) => this.resolvePrototypeGenerationContext(...args),
      linkOfficialMaterial: (...args) => this.linkOfficialMaterial(...args),
      linkDesignSystem: (...args) => this.linkDesignSystem(...args),
      settingsForProject: (...args) => this.settingsForProject(...args),
      persist: (...args) => this.persist(...args),
      markRevisionImpact: (...args) => this.markRevisionImpact(...args),
      getDeliverables: (...args) => this.getDeliverables(...args),
      acquirePrototypeOperation: (...args) => this.acquirePrototypeOperation(...args),
      releasePrototypeOperation: (...args) => this.releasePrototypeOperation(...args)
    });
    this.projectImprovementService = new ProjectImprovementService(this.state, {
      get: (...args) => this.get(...args)
    });
    this.projectPrototypeJobsService = new ProjectPrototypeJobsService(this.state, {
      repairPrototype: (...args) => this.repairPrototype(...args),
      reviewPrototypeVisuals: (...args) => this.reviewPrototypeVisuals(...args),
      ensureProjectReady: (projectId) => this.ensureProjectReady(projectId)
    });
    this.projectPrototypeRepairService = new ProjectPrototypeRepairService(this.state, {
      get: (...args) => this.get(...args),
      getDeliverables: (...args) => this.getDeliverables(...args),
      createImprovementRun: (...args) => this.createImprovementRun(...args),
      updateImprovementRun: (...args) => this.updateImprovementRun(...args),
      persist: (...args) => this.persist(...args),
      settingsForProject: (...args) => this.settingsForProject(...args),
      refreshPrototypeImprovement: (...args) => this.refreshPrototypeImprovement(...args),
      isCurrentRuntime: (...args) => this.isCurrentRuntime(...args),
      acquirePrototypeOperation: (...args) => this.acquirePrototypeOperation(...args),
      releasePrototypeOperation: (...args) => this.releasePrototypeOperation(...args),
      markRevisionImpact: (...args) => this.markRevisionImpact(...args)
    });
    this.projectPrototypeRecoveryService = new ProjectPrototypeRecoveryService(this.state, {
      get: (...args) => this.get(...args),
      getDeliverables: (...args) => this.getDeliverables(...args),
      settingsForProject: (...args) => this.settingsForProject(...args),
      markRevisionImpact: (...args) => this.markRevisionImpact(...args),
      persist: (...args) => this.persist(...args),
      updateImprovementRun: (...args) => this.updateImprovementRun(...args),
      refreshPrototypeImprovement: (...args) => this.refreshPrototypeImprovement(...args)
    });
    this.projectDeliverableService = new ProjectDeliverableService(this.state, {
      resolvePrototypeGenerationContext: (...args) => this.resolvePrototypeGenerationContext(...args),
      get: (...args) => this.get(...args),
      persist: projectId => this.persistDeliverableChange(projectId),
      refreshPrototypeImprovement: (...args) => this.refreshPrototypeImprovement(...args),
      updateImprovementRun: (...args) => this.updateImprovementRun(...args),
      getDeliverables: (...args) => this.getDeliverables(...args),
      settingsForProject: (...args) => this.settingsForProject(...args)
    });
    this.projectRuntimeService = new ProjectRuntimeService(this.state, {
      get: (...args) => this.get(...args),
      persist: (...args) => this.persist(...args),
      persistGlobals: (...args) => this.persistGlobals(...args)
    });
    this.projectMcpService = new ProjectMcpService(this.state, {
      get: (...args) => this.get(...args),
      isCurrentRuntime: () => this.isCurrentRuntime(),
      persist: (...args) => this.persist(...args),
      persistGlobals: (...args) => this.persistGlobals(...args)
    });
    this.projectTaskService = new ProjectTaskService(this.state, {
      get: (...args) => this.get(...args),
      persist: (...args) => this.persist(...args),
      getDeliverables: (...args) => this.getDeliverables(...args),
      projectRuntime: (...args) => this.projectRuntime(...args),
      review: (...args) => this.review(...args),
      assertTaskAcceptancePlan: (...args) => this.assertTaskAcceptancePlan(...args),
      isCurrentRuntime: (...args) => this.isCurrentRuntime(...args),
      writeProgress: (_projectId, state) => this.store.writeAgentProgress(state, this.writerToken)
    });
    this.projectReadModelService = new ProjectReadModelService(this.state, {
      get: (...args) => this.get(...args),
      getDeliverables: (...args) => this.getDeliverables(...args),
      prototypeQuality: (...args) => this.prototypeQuality(...args),
      projectReadiness: (...args) => this.projectReadiness(...args)
    });
    this.projectStartupService = new ProjectStartupService(this.state, {
      syncTaskDeliverableExecution: (...args) => this.syncTaskDeliverableExecution(...args)
    });
    this.projectMemory = new ProjectMemoryService({
      get: id => this.get(id),
      persist: id => this.persist(id),
      isCurrent: () => this.isCurrentRuntime(),
      extract: (project, message, signal) => extractProjectDecisions(project, message, { settings: this.settingsForProject(project), signal })
    });
    this.projectMemory.resume(this.state.projects);
    const interrupted = this.lazyStartup ? false : this.projectStartupService.reconcileInterruptedRuns();
    const officialChanged = this.lazyStartup ? false : this.syncOfficialMaterialLinks();
    const agentNamesChanged = this.lazyStartup ? false : this.syncLegacyAgentNames();
    const agentTaskRecordsChanged = this.lazyStartup ? false : this.syncLegacyAgentTaskRecords();
    const timedOutTaskResumesChanged = this.lazyStartup ? false : this.syncTimedOutAgentTaskResumes();
    const prototypeAcceptanceMappingsChanged = this.lazyStartup ? false : this.syncPrototypeAcceptanceMappings();
    const rejectedReviewsChanged = this.lazyStartup ? false : this.syncRejectedCompletedAgentTasks();
    const interruptedTasksChanged = this.lazyStartup ? false : this.interruptOrphanedAgentTasks();
    const projectTruthChanged = this.lazyStartup ? false : this.syncProjectTruth();
    if (interrupted || officialChanged || agentNamesChanged || agentTaskRecordsChanged || timedOutTaskResumesChanged || prototypeAcceptanceMappingsChanged || rejectedReviewsChanged || interruptedTasksChanged || projectTruthChanged) this.persist();
  }

  isCurrentRuntime() { return this.store.isCurrentWriter(this.writerToken); }

  prototypeOperationActive(projectId: string) { return this.prototypeOperations.has(projectId); }

  acquirePrototypeOperation(projectId: string, operationId: string) {
    if (!this.get(projectId)) throw new ProjectServiceError("PROJECT_NOT_FOUND", "项目不存在");
    const owner = this.prototypeOperations.get(projectId);
    if (owner && owner !== operationId) throw new ProjectServiceError("PROTOTYPE_OPERATION_RUNNING", "当前项目已有原型生成、评审或修复任务");
    this.prototypeOperations.set(projectId, operationId);
  }

  releasePrototypeOperation(projectId: string, operationId: string) {
    if (this.prototypeOperations.get(projectId) === operationId) this.prototypeOperations.delete(projectId);
  }

  /** Register host-owned process cancellation before a project is removed. */
  registerProjectRemovalCleanup(cleanup: (projectId: string) => void) {
    this.projectRemovalCleanup = cleanup;
  }

  private persist(projectId?: string, globals = false) {
    if (!projectId && globals) { this.persistGlobals(); return; }
    if (!this.isCurrentRuntime()) throw new ProjectServiceError("AGENT_OWNER_CHANGED", "执行状态已由新 Bridge 接替");
    this.state.projects.filter(project => !projectId || project.id === projectId).forEach((project) => { project.truth = this.buildProjectTruth(project); });
    const agentIds = projectId ? [projectId] : Object.keys(this.state.agents);
    for (const id of agentIds) { const state = this.state.agents[id]; if (state) trimAgentLogs(state); }
    const checkpointIds = projectId ? [projectId] : Object.keys(this.state.agentCheckpoints);
    for (const id of checkpointIds) this.state.agentCheckpoints[id]?.forEach((state) => trimAgentLogs(state, AGENT_CHECKPOINT_LOG_ENTRIES));
    this.store.write(this.state, projectId ? { projectIds: [projectId], globals } : undefined);
  }

  private persistGlobals(projectIds: readonly string[] = []) {
    if (!this.isCurrentRuntime()) throw new ProjectServiceError("AGENT_OWNER_CHANGED", "执行状态已由新 Bridge 接替");
    this.state.projects.filter(project => projectIds.includes(project.id)).forEach(project => { project.truth = this.buildProjectTruth(project); });
    this.store.write(this.state, { projectIds, globals: true });
  }

  private persistDeliverableChange(projectId?: string) {
    try {
      this.persist(projectId);
    } catch (error) {
      // The version services edit their working state before committing. Restore
      // a rejected proposal change from the durable root, including its history.
      if (projectId) {
        const current = this.state.projects.find(project => project.id === projectId);
        const committed = current && this.store.readProject(projectId);
        if (current && committed) {
          current.updatedAt = committed.project.updatedAt;
          current.truth = committed.project.truth;
          current.analysis.deliveryProfile = committed.project.analysis.deliveryProfile;
          for (const key of ["deliverables", "deliverableHistory", "reviews", "revisions"] as const) {
            const saved = committed.collections[key];
            const collection: Record<string, unknown> = this.state[key];
            if (saved === undefined) delete collection[projectId];
            else collection[projectId] = saved;
          }
        }
      }
      throw error;
    }
  }

  storageHealth(): StorageHealth { return this.store.health(); }

  prototypeGenerationJobs(): Record<string, PersistedPrototypeGenerationJob> {
    if (this.lazyStartup) for (const job of Object.values(this.state.prototypeGenerationJobs || {})) this.ensureProjectReady(job.projectId);
    return structuredClone(materializeState(this.state.prototypeGenerationJobs || {}));
  }

  savePrototypeGenerationJobs(jobs: Record<string, PersistedPrototypeGenerationJob>) {
    if (!this.isCurrentRuntime()) throw new ProjectServiceError("AGENT_OWNER_CHANGED", "执行状态已由新 Bridge 接替");
    const previous = this.state.prototypeGenerationJobs;
    const changed = new Set(Object.keys({ ...previous, ...jobs }).flatMap(id => JSON.stringify(previous[id]) !== JSON.stringify(jobs[id]) ? [previous[id]?.projectId, jobs[id]?.projectId].filter((value): value is string => Boolean(value)) : []));
    this.state.prototypeGenerationJobs = structuredClone(jobs);
    if (changed.size) this.store.write(this.state, { projectIds: [...changed] });
  }

  list() { return [...this.state.projects].sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt)); }

  listSummaries(): Project[] {
    return this.list().map((project) => {
      const progressSummary = this.projectProgressSummary(project);
      return progressSummary ? { ...project, progressSummary } : project;
    });
  }

  private projectProgressSummary(project: Project): string | undefined {
    const activeJob = Object.values(this.state.prototypeGenerationJobs || {})
      .find((job) => job.projectId === project.id && ["queued", "running"].includes(job.status));
    if (activeJob) return "原型生成中";

    const agent = this.state.agents[project.id];
    const tasks = agent?.tasks || [];
    if (tasks.length > 0) {
      if (tasks.some((task) => task.status === "running")) return "Agent 执行中";
      if (tasks.some((task) => task.status === "awaiting-review")) return "执行结果待审阅";
      if (tasks.some((task) => ["failed", "interrupted"].includes(task.status))) return "执行任务需处理";
      if (tasks.every((task) => task.status === "done")) return "实施已完成";
      return "实施已创建";
    }

    const deliverables = this.state.deliverables[project.id] || [];
    if (!deliverables.length) return undefined;

    const statusLabel = (status?: Deliverable["status"]) =>
      status === "approved" ? "已批准" : status === "changes-requested" ? "已退回" : status === "review" ? "待审阅" : "草案";

    const prototype = deliverables.find((item) => item.id === "prototype");
    if (prototype?.artifact && !projectWantsProposal(project)) {
      const readiness = prototypeApprovalReadiness(prototype);
      const label = prototype.status === "approved" && readiness.status === "ready"
        ? "已批准"
        : prototype.status === "changes-requested"
          ? "已退回"
          : readiness.status !== "ready"
            ? "待验收"
            : "待批准";
      return `原型 v${prototype.version || 1} · ${label}`;
    }

    const prd = deliverables.find((item) => item.id === "prd");
    if (prd) {
      const label = projectWantsProposal(project) ? "项目方案" : "需求说明";
      return `${label} v${prd.version || 1} · ${statusLabel(prd.status)}`;
    }

    const first = deliverables[0];
    return `${first.title} v${first.version || 1} · ${statusLabel(first.status)}`;
  }

  get(projectId: string) {
    const project = this.state.projects.find((item) => item.id === projectId);
    if (project) this.ensureProjectReady(projectId);
    return project;
  }

  private ensureProjectReady = (projectId: string) => {
    if (!this.lazyStartup || this.reconciledProjects.has(projectId)) return;
    // Reconciliation can reach get() again through task/deliverable ports.
    // Fence re-entry before invoking them, and permit a retry after failure.
    this.reconciledProjects.add(projectId);
    try {
      const agent = this.state.agents[projectId];
      if (agent) this.store.restoreProjectAgentProgress(agent, projectId);
      const officialChanged = this.syncOfficialMaterialLinks(projectId);
      const startupChanged = this.projectStartupService.reconcileProject(projectId);
      const truthChanged = this.syncProjectTruth(projectId);
      if (officialChanged || startupChanged || truthChanged) this.persist(projectId);
    } catch (error) {
      this.reconciledProjects.delete(projectId);
      throw error;
    }
  };

  private backupContext() {
    return { state: this.state, get: (id: string) => this.get(id),
      buildTruth: (project: Project, state: PersistedState) => this.buildProjectTruth(project, state),
      commit: (state: PersistedState, projectId: string) => {
        if (!this.isCurrentRuntime()) throw new ProjectServiceError("AGENT_OWNER_CHANGED", "执行状态已由新 Bridge 接替");
        this.store.writeProject(state, projectId);
      }
    };
  }

  backupProject(projectId: string) {
    const backup = backupProject(this.backupContext(), projectId);
    return backup && { ...backup, revisions: this.publicRevisions(projectId, backup.revisions) };
  }

  importProjectBackup(input: unknown) { return importProjectBackup(this.backupContext(), input); }

  renameProject(projectId: string, name: string) {
    const project = this.get(projectId);
    if (!project) return undefined;
    project.name = name.trim();
    project.updatedAt = new Date().toISOString();
    this.persist(projectId);
    return project;
  }

  removeProject(projectId: string) {
    const project = this.get(projectId);
    if (!project) return undefined;
    // Stop external work before deleting the state it reports into. This
    // prevents late provider/runtime/browser callbacks from becoming orphaned
    // processes or writing into a different project's records.
    this.projectRemovalCleanup?.(projectId);
    this.projectPrototypeRepairService.cancelProject(projectId);
    const managedWorkspacePath = projectWorkspacePath(projectId);
    this.state.projects = this.state.projects.filter((project) => project.id !== projectId);
    delete this.state.deliverables[projectId];
    delete this.state.agents[projectId];
    delete this.state.agentCheckpoints[projectId];
    delete this.state.revisions[projectId];
    delete this.state.deliverableHistory[projectId];
    delete this.state.deliverableComments[projectId];
    delete this.state.reviews[projectId];
    delete this.state.improvementRuns[projectId];
    delete this.state.prototypeRepairJobs[projectId];
    this.prototypeOperations.delete(projectId);
    for (const [id, job] of Object.entries(this.state.prototypeGenerationJobs)) if (job.projectId === projectId) delete this.state.prototypeGenerationJobs[id];
    delete this.state.materialHistory[projectId];
    this.persist(projectId);
    this.store.removeAgentProgress(projectId, this.writerToken);
    rmSync(join(materialStorageRoot(), safeSegment(projectId)), { recursive: true, force: true });
    if (project.workspacePath && resolve(project.workspacePath) === managedWorkspacePath) rmSync(managedWorkspacePath, { recursive: true, force: true });
    return { projectId };
  }

  getDeliverables(projectId: string) { return this.state.deliverables[projectId]; }
  documentMarkdownFile(projectId: string, deliverableId: string, version?: number) {
    const project = this.get(projectId);
    if (!project || !isMarkdownDocumentId(deliverableId)) return undefined;
    const item = version === undefined
      ? this.state.deliverables[projectId]?.find(value => value.id === deliverableId)
      : this.deliverableVersions(projectId, deliverableId)?.find(value => (value.version ?? 1) === version);
    if (!item) return undefined;
    const kind = documentKind(item, projectWantsProposal(project));
    return kind ? this.store.readDocumentMarkdownFile(item, kind) : undefined;
  }

  /** Compatibility for integrations that request only a first-stage proposal. */
  proposalMarkdownFile(projectId: string, version?: number) {
    const file = this.documentMarkdownFile(projectId, "prd", version);
    return file?.kind === "proposal" ? file : undefined;
  }

  agentProcessRoot() { return this.store.agentProcessRoot(); }

  backupWorkspaceResources(): WorkspaceResourceBundle { return this.projectResourceTransferService.backupWorkspaceResources(); }
  importWorkspaceResources(input: unknown) { return this.projectResourceTransferService.importWorkspaceResources(input); }
  companyTemplates() { return this.projectResourceService.companyTemplates(); }
  saveCompanyTemplate(input: CompanyTemplateInput): CompanyTemplate { return this.projectResourceService.saveCompanyTemplate(input); }
  removeCompanyTemplate(templateId: string) { return this.projectResourceService.removeCompanyTemplate(templateId); }
  analyze(input: ProjectInput) { return this.projectPlanningService.analyze(input); }
  createProposalProject(input: Parameters<ProjectPlanningService["createProposalProject"]>[0]) { return this.projectPlanningService.createProposalProject(input); }
  updateDeliveryProfile(projectId: string, input: DeliveryProfile) { return this.projectPlanningService.updateDeliveryProfile(projectId, input); }
  generateAsync(projectId: string, runId?: string): Promise<{ project: Project; deliverables: Deliverable[] } | undefined> { return this.projectPlanningService.generateAsync(projectId, runId); }
  acceptMemory(projectId: string, input: MemoryMessage) {
    const project = this.get(projectId);
    if (!project) return;
    const secrets = providerCallSecrets(this.settingsForProject(project));
    const text = redactAgentCallText(input.text, secrets);
    if (!shouldExtractProjectMemory(text)) return;
    const previousReply = this.revisions(projectId).find(item => item.kind === "discussion" && !item.workspaceTurn?.incomplete && !item.workspaceTurn?.reverted)?.reply?.slice(-1200);
    // Only the orchestrator stores the candidate. It has its own lifetime and
    // never inherits the main generation's cancel signal.
    this.projectMemory.accept(projectId, { ...input, text, previousReply: previousReply && redactAgentCallText(previousReply, secrets) });
  }

  waitForEarlierMemory(projectId: string, sourceId: string, signal?: AbortSignal) {
    return this.projectMemory.waitForEarlier(projectId, sourceId, signal);
  }

  runWorkbenchTurn(...args: Parameters<ProjectPlanningService["runWorkbenchTurn"]>) { return this.projectPlanningService.runWorkbenchTurn(...args); }
  planningProgress(projectId: string) { return this.projectPlanningService.planningProgress(projectId); }
  prototypeGenerationOptions(projectId?: string) { return this.projectResourceService.prototypeGenerationOptions(projectId); }
  generatePrototype(
    projectId: string,
    input: PrototypeGenerationInput,
    signal?: AbortSignal,
    onProgress?: (progress: { phase: "planning" | "prototype" | "review"; workspace?: string }) => void,
    deadlineAt?: number
  ): Promise<{ project: Project; deliverables: Deliverable[]; generationContext: PrototypeGenerationContext } | undefined> { return this.projectPrototypeService.generatePrototype(projectId, input, signal, onProgress, deadlineAt); }
  prototypeRepairJobs(projectId: string) { return this.projectPrototypeJobsService.prototypeRepairJobs(projectId); }
  improvementRuns(projectId: string) { return this.projectImprovementService.improvementRuns(projectId); }
  improvementRun(projectId: string, runId: string) { return this.projectImprovementService.improvementRun(projectId, runId); }
  private createImprovementRun(input: {
    projectId: string;
    baseVersion: number;
    candidateVersion?: number;
    trigger: ImprovementRunTrigger;
    findingIds: string[];
    allowedFiles: string[];
    acceptanceChecks: string[];
    jobId?: string;
    timeoutMs?: number;
  }) { return this.projectImprovementService.createImprovementRun(input); }
  private updateImprovementRun(projectId: string, runId: string | undefined, patch: Partial<ImprovementRun>) { return this.projectImprovementService.updateImprovementRun(projectId, runId, patch); }
  private refreshPrototypeImprovement(projectId: string, candidate: Deliverable) { return this.projectImprovementService.refreshPrototypeImprovement(projectId, candidate); }
  startPrototypeRepair(projectId: string, input: PrototypeRepairInput) { return this.projectPrototypeJobsService.startPrototypeRepair(projectId, input); }
  startPrototypeVisualReview(projectId: string, version: number) { return this.projectPrototypeJobsService.startPrototypeVisualReview(projectId, version); }
  reviewPrototypeVisuals(projectId: string, version: number, review = reviewPrototypeArtifactWithProvider) { return this.projectPrototypeRepairService.reviewPrototypeVisuals(projectId, version, review); }
  private failPrototypeJob(job: PrototypeRepairJob, error: unknown) { return this.projectPrototypeRepairService.failPrototypeJob(job, error); }
  repairPrototype(projectId: string, input: PrototypeRepairInput, generate = repairPrototypeWithProvider, options?: { timeoutMs?: number }) { return this.projectPrototypeRepairService.repairPrototype(projectId, input, generate, options); }
  recoverPrototypeGeneration(projectId: string, workspace?: string) { return this.projectPrototypeRecoveryService.recoverPrototypeGeneration(projectId, workspace); }
  recoverPrototypeRepair(projectId: string, jobId: string) { return this.projectPrototypeRecoveryService.recoverPrototypeRepair(projectId, jobId); }
  updatePrototypeInteractionContract(projectId: string, version: number, interactions: PrototypeInteraction[]) { return this.projectPrototypeService.updatePrototypeInteractionContract(projectId, version, interactions); }
  adoptPrototypeVisualBase(projectId: string, version: number, source: "starter" | "design-system", resourceId: string) { return this.projectPrototypeService.adoptPrototypeVisualBase(projectId, version, source, resourceId); }
  selectPrototypeVariant(projectId: string, variantId: string) { return this.projectPrototypeService.selectPrototypeVariant(projectId, variantId); }
  projectTruth(projectId: string) { return this.projectReadModelService.projectTruth(projectId); }
  projectTraceability(projectId: string): ProjectTraceability | undefined { return this.projectReadModelService.projectTraceability(projectId); }
  projectVerificationImpact(projectId: string, changedFiles?: string[]) { return this.projectReadModelService.projectVerificationImpact(projectId, changedFiles); }
  projectEvaluation(projectId: string): ProjectEvaluation | undefined { return this.projectReadModelService.projectEvaluation(projectId); }
  projectAcceptanceAudit(projectId: string): ProjectAcceptanceAudit | undefined { return this.projectReadModelService.projectAcceptanceAudit(projectId); }
  rebuildTaskPackage(projectId: string, expectedPrototypeVersion?: number): Promise<TaskPackageRebuildResult | undefined> { return this.projectPlanningService.rebuildTaskPackage(projectId, expectedPrototypeVersion); }
  projectReleaseReadiness(projectId: string): Promise<ProjectReleaseReadiness | undefined> { return this.projectReadModelService.projectReleaseReadiness(projectId); }
  prototypeQuality(projectId: string) { return this.projectPrototypeService.prototypeQuality(projectId); }
  private fileWithoutCredentials<T extends { name: string; content: Buffer }>(projectId: string, path: string, file: T | undefined) {
    if (!file) return;
    const project = this.get(projectId);
    if (!project) return;
    const secrets = providerCallSecrets(this.settingsForProject(project));
    if (!containsCredentialMarker(path, secrets) && !containsCredentialMarker(file.name, secrets)
      && !containsCredentialMarker(file.content.toString("utf8"), secrets)) return file;
  }
  downloadPrototypeArtifactFile(projectId: string, filePath: string, version?: number) {
    return this.fileWithoutCredentials(projectId, filePath, this.projectPrototypeService.downloadPrototypeArtifactFile(projectId, filePath, version));
  }
  downloadAgentTaskPrototypeFile(projectId: string, taskId: string, filePath: string) {
    return this.fileWithoutCredentials(projectId, filePath, this.projectPrototypeService.downloadAgentTaskPrototypeFile(projectId, taskId, filePath));
  }
  designSystems() { return this.projectResourceService.designSystems(); }
  generateDesignSystem(projectId: string) { return this.projectResourceService.generateDesignSystem(projectId); }
  createDesignSystemDraft(project: Project, input: DesignSystemContent & { source: DesignSystem["source"] }) { return this.projectResourceService.createDesignSystemDraft(project, input); }
  updateDesignSystem(designSystemId: string, input: DesignSystemContent) { return this.projectResourceService.updateDesignSystem(designSystemId, input); }
  publishDesignSystem(designSystemId: string) { return this.projectResourceService.publishDesignSystem(designSystemId); }
  removeDesignSystem(designSystemId: string) { return this.projectResourceService.removeDesignSystem(designSystemId); }
  downloadDesignSystemFile(designSystemId: string, filePath: string) { return this.projectResourceService.downloadDesignSystemFile(designSystemId, filePath); }
  linkDesignSystem(projectId: string, designSystemId: string) { return this.projectResourceService.linkDesignSystem(projectId, designSystemId); }
  projectTemplates() { return this.projectResourceService.projectTemplates(); }
  prototypeStarters() { return this.projectResourceService.prototypeStarters(); }
  prototypeStarterReadiness(projectId: string) { return this.projectResourceService.prototypeStarterReadiness(projectId); }
  createPrototypeStarter(projectId: string) { return this.projectResourceService.createPrototypeStarter(projectId); }
  updatePrototypeStarter(starterId: string, input: Pick<PrototypeStarter, "name" | "description" | "tags">) { return this.projectResourceService.updatePrototypeStarter(starterId, input); }
  publishPrototypeStarter(starterId: string) { return this.projectResourceService.publishPrototypeStarter(starterId); }
  removePrototypeStarter(starterId: string) { return this.projectResourceService.removePrototypeStarter(starterId); }
  downloadPrototypeStarterFile(starterId: string, filePath: string) { return this.projectResourceService.downloadPrototypeStarterFile(starterId, filePath); }
  projectTemplateReadiness(projectId: string) { return this.projectResourceService.projectTemplateReadiness(projectId); }
  generateProjectTemplate(projectId: string) { return this.projectResourceService.generateProjectTemplate(projectId); }
  updateProjectTemplate(templateId: string, input: ProjectTemplateContent) { return this.projectResourceService.updateProjectTemplate(templateId, input); }
  publishProjectTemplate(templateId: string) { return this.projectResourceService.publishProjectTemplate(templateId); }
  removeProjectTemplate(templateId: string) { return this.projectResourceService.removeProjectTemplate(templateId); }
  officialMaterials() { return this.projectResourceService.officialMaterials(); }
  private resolvePrototypeGenerationContext(input: PrototypeGenerationInput, project?: Project): PrototypeGenerationContext | undefined { return this.projectResourceService.resolvePrototypeGenerationContext(input, project); }
  downloadOfficialMaterial(materialId: string, filePath?: string) { return this.projectResourceService.downloadOfficialMaterial(materialId, filePath); }
  linkOfficialMaterial(projectId: string, officialMaterialId: string, purpose?: Material["purpose"], filePaths?: string[]) { return this.projectResourceService.linkOfficialMaterial(projectId, officialMaterialId, purpose, filePaths); }
  workspaceMaterials() { return this.projectMaterialService.workspaceMaterials(); }
  addWorkspaceMaterial(input: ProjectMaterialInput) { return this.projectMaterialService.addWorkspaceMaterial(input); }
  addUploadedWorkspaceMaterial(input: Omit<ProjectMaterialInput, "content" | "contentBase64" | "storageKey">, storageKey: string) { return this.projectMaterialService.addUploadedWorkspaceMaterial(input, storageKey); }
  linkWorkspaceMaterial(projectId: string, workspaceMaterialId: string, purpose?: Material["purpose"]) { return this.projectMaterialService.linkWorkspaceMaterial(projectId, workspaceMaterialId, purpose); }
  workspaceMaterialReferences(workspaceMaterialId: string) { return this.projectMaterialService.workspaceMaterialReferences(workspaceMaterialId); }
  workspaceMaterialVersions(materialId: string) { return this.projectMaterialService.workspaceMaterialVersions(materialId); }
  downloadWorkspaceMaterial(materialId: string, version?: number) { return this.projectMaterialService.downloadWorkspaceMaterial(materialId, version); }
  compareWorkspaceMaterialVersions(materialId: string, fromVersion: number, toVersion: number) { return this.projectMaterialService.compareWorkspaceMaterialVersions(materialId, fromVersion, toVersion); }
  restoreWorkspaceMaterialVersion(materialId: string, version: number) { return this.projectMaterialService.restoreWorkspaceMaterialVersion(materialId, version); }
  removeWorkspaceMaterialVersion(materialId: string, version: number) { return this.projectMaterialService.removeWorkspaceMaterialVersion(materialId, version); }
  removeWorkspaceMaterial(materialId: string) { return this.projectMaterialService.removeWorkspaceMaterial(materialId); }
  workspaceMaterialStorageStats(): MaterialStorageStats { return this.projectMaterialService.workspaceMaterialStorageStats(); }
  addProjectMaterial(projectId: string, input: ProjectMaterialInput) { return this.projectMaterialService.addProjectMaterial(projectId, input); }
  updateProjectImageMapping(projectId: string, materialId: string, input: unknown) { return this.projectMaterialService.updateProjectImageMapping(projectId, materialId, input); }
  addUploadedProjectMaterial(projectId: string, input: Omit<ProjectMaterialInput, "content" | "contentBase64" | "storageKey">, storageKey: string) { return this.projectMaterialService.addUploadedProjectMaterial(projectId, input, storageKey); }
  removeProjectMaterial(projectId: string, materialId: string) { return this.projectMaterialService.removeProjectMaterial(projectId, materialId); }
  downloadProjectMaterial(projectId: string, materialId: string) { return this.projectMaterialService.downloadProjectMaterial(projectId, materialId); }
  downloadProjectMaterialFile(projectId: string, materialId: string, filePath: string) { return this.projectMaterialService.downloadProjectMaterialFile(projectId, materialId, filePath); }
  projectMaterialVersions(projectId: string, materialId: string) { return this.projectMaterialService.projectMaterialVersions(projectId, materialId); }
  downloadProjectMaterialVersion(projectId: string, materialId: string, version: number) { return this.projectMaterialService.downloadProjectMaterialVersion(projectId, materialId, version); }
  projectMaterialStorageStats(projectId: string): MaterialStorageStats | undefined { return this.projectMaterialService.projectMaterialStorageStats(projectId); }
  removeProjectMaterialVersion(projectId: string, materialId: string, version: number) { return this.projectMaterialService.removeProjectMaterialVersion(projectId, materialId, version); }
  restoreProjectMaterialVersion(projectId: string, materialId: string, version: number) { return this.projectMaterialService.restoreProjectMaterialVersion(projectId, materialId, version); }
  compareProjectMaterialVersions(projectId: string, materialId: string, fromVersion: number, toVersion: number): MaterialVersionComparison | undefined { return this.projectMaterialService.compareProjectMaterialVersions(projectId, materialId, fromVersion, toVersion); }
  captureAgentTaskMaterials(projectId: string, taskId: string): MaterialSnapshot[] | undefined { return this.projectMaterialService.captureAgentTaskMaterials(projectId, taskId); }
  downloadAgentTaskMaterial(projectId: string, taskId: string, materialId: string) { return this.projectMaterialService.downloadAgentTaskMaterial(projectId, taskId, materialId); }
  downloadAgentTaskMaterialFile(projectId: string, taskId: string, materialId: string, filePath: string) { return this.projectMaterialService.downloadAgentTaskMaterialFile(projectId, taskId, materialId, filePath); }
  updateDeliverable(projectId: string, deliverableId: Deliverable["id"], input: { title: string; lines: string[] }) { return this.projectDeliverableService.updateDeliverable(projectId, deliverableId, input); }
  private assertTaskAcceptancePlan(projectId: string, deliverable: Deliverable) { return this.projectDeliverableService.assertTaskAcceptancePlan(projectId, deliverable); }
  approveDeliverable(projectId: string, deliverableId: Deliverable["id"], expectedVersion?: number) { return this.projectDeliverableService.approveDeliverable(projectId, deliverableId, expectedVersion); }
  recordPrototypeValidation(projectId: string, version: number, results: PrototypeInteractionResult[], checks?: import("../domain/project/types").PrototypeValidationChecks, evidence: PrototypeInteractionResult[] = []) { return this.projectDeliverableService.recordPrototypeValidation(projectId, version, results, checks, evidence); }
  deliverableVersions(projectId: string, deliverableId: Deliverable["id"]) { return this.projectDeliverableService.deliverableVersions(projectId, deliverableId); }
  compareDeliverableVersions(projectId: string, deliverableId: Deliverable["id"], fromVersion: number, toVersion: number): DeliverableVersionComparison | undefined { return this.projectDeliverableService.compareDeliverableVersions(projectId, deliverableId, fromVersion, toVersion); }
  restoreDeliverableVersion(projectId: string, deliverableId: Deliverable["id"], version: number, expectedCurrentVersion?: number) { return this.projectDeliverableService.restoreDeliverableVersion(projectId, deliverableId, version, expectedCurrentVersion); }
  requestDeliverableChanges(projectId: string, deliverableId: Deliverable["id"], reason: string) { return this.projectDeliverableService.requestDeliverableChanges(projectId, deliverableId, reason); }
  deliverableComments(projectId: string, deliverableId: Deliverable["id"]): DeliverableComment[] | undefined { return this.projectDeliverableService.deliverableComments(projectId, deliverableId); }
  addDeliverableComment(projectId: string, deliverableId: Deliverable["id"], body: string) { return this.projectDeliverableService.addDeliverableComment(projectId, deliverableId, body); }
  exportProject(projectId: string, format: "markdown" | "html" | "json") { return this.projectDeliverableService.exportProject(projectId, format); }
  review(projectId: string): ProjectReview | undefined { return this.projectDeliverableService.review(projectId); }
  updateReview(projectId: string, checks: Record<string, boolean>) { return this.projectDeliverableService.updateReview(projectId, checks); }
  revise(...args: Parameters<ProjectDeliverableService["revise"]>) { return this.projectDeliverableService.revise(...args); }
  discuss(...args: Parameters<ProjectPlanningService["discuss"]>) { return this.projectPlanningService.discuss(...args); }
  enableNativeWorkspace(projectId: string, resetThread = false, enabled = true) {
    const project = this.get(projectId);
    if (!project) return;
    if (project.role === "acceptance-fixture") throw new ProjectServiceError("ACCEPTANCE_FIXTURE_PAUSED", "验收样本已暂停");
    const switchedMode = Boolean(project.nativeWorkspace) !== enabled;
    project.nativeWorkspace = enabled;
    project.agentWorkspace = true;
    if (resetThread || switchedMode) project.nativeWorkspaceThreadResetAt = new Date().toISOString();
    this.persist(projectId);
    return project;
  }
  markWorkspaceTurnReverted(projectId: string, runId: string) { return this.projectPlanningService.markWorkspaceTurnReverted(projectId, runId); }
  recoverDiscussion(...args: Parameters<ProjectPlanningService["recoverDiscussion"]>) { return this.projectPlanningService.recoverDiscussion(...args); }
  revisions(projectId: string) { return this.projectDeliverableService.revisions(projectId); }
  publicRevisions(projectId: string, revisions = this.revisions(projectId)) {
    const project = this.get(projectId);
    const secrets = project ? providerCallSecrets(this.settingsForProject(project)) : [];
    return revisions.map(revision => publicWorkspaceRevision(revision, secrets));
  }
  readiness() { return this.projectRuntimeService.readiness(); }
  projectReadiness(projectId: string) { return this.projectRuntimeService.projectReadiness(projectId); }
  workspacePreview(projectId: string) { return this.projectRuntimeService.workspacePreview(projectId); }
  workspacePreviewFile(projectId: string, filePath: string) {
    return this.fileWithoutCredentials(projectId, filePath, this.projectRuntimeService.workspacePreviewFile(projectId, filePath));
  }
  workspaceFiles(projectId: string) { return this.projectRuntimeService.workspaceFiles(projectId); }
  workspaceArchiveFiles(projectId: string) { return this.projectRuntimeService.workspaceArchiveFiles(projectId); }
  workspaceFile(projectId: string, filePath: string) {
    return this.fileWithoutCredentials(projectId, filePath, this.projectRuntimeService.workspaceFile(projectId, filePath));
  }
  testProvider(providerId: AgentProfile["id"]) { return this.projectRuntimeService.testProvider(providerId); }
  agentStatus(projectId: string): AgentState | undefined { return this.projectTaskService.agentStatus(projectId); }
  savedAgentRuntime(projectId: string) { return this.state.agents[projectId]?.runtime; }
  agentStates() { return this.projectTaskService.agentStates(); }
  currentAgentTasks(projectId: string) { return this.projectTaskService.currentAgentTasks(projectId); }
  agentStatusView(projectId: string, includeTaskId?: string) { return this.projectTaskService.agentStatusView(projectId, includeTaskId); }
  agentTasks(projectId: string, after?: string, limit?: number, filter?: AgentTaskQueryFilter, query?: string) { return this.projectTaskService.agentTasks(projectId, after, limit, filter, query); }
  agentTaskView(projectId: string, taskId: string) { return this.projectTaskService.agentTaskView(projectId, taskId); }
  agentTaskChange(projectId: string, taskId: string, filePath: string) { return this.projectTaskService.agentTaskChange(projectId, taskId, filePath); }
  agentTaskChanges(projectId: string, taskId: string) { return this.projectTaskService.agentTaskChanges(projectId, taskId); }
  agentTaskValidations(projectId: string, taskId: string) { return this.projectTaskService.agentTaskValidations(projectId, taskId); }
  agentLogs(projectId: string, before?: number, limit?: number) { return this.projectTaskService.agentLogs(projectId, before, limit); }
  searchAgentLogs(projectId: string, query: string, limit?: number) { return this.projectTaskService.searchAgentLogs(projectId, query, limit); }
  saveWorkspaceAcceptance(projectId: string, version: number, scenarios: import("../domain/project/workspace-acceptance").WorkspaceAcceptanceScenario[]) {
    const project = this.get(projectId);
    if (!project || !this.isCurrentRuntime()) throw new ProjectServiceError("PROJECT_NOT_FOUND", "项目不存在或当前服务已交接");
    if ((project.workspaceAcceptance?.version ?? 0) !== version) throw new ProjectServiceError("WORKSPACE_CONFLICT", "验收步骤已更新，请重新打开");
    project.workspaceAcceptance = { version: version + 1, scenarios: structuredClone(scenarios) };
    this.persist(projectId);
    return project;
  }
  recordWorkspaceAcceptance(projectId: string, runId: string, acceptance: import("../domain/project/workspace-acceptance").WorkspaceAcceptanceResult) {
    const revision = this.revisions(projectId).find(r => r.id === "conversation_" + runId);
    if (!this.isCurrentRuntime() || !revision?.workspaceTurn || revision.workspaceTurn.reverted || revision.workspaceTurn.incomplete) throw new ProjectServiceError("WORKSPACE_CONFLICT", "成果状态已变化，请重新验收");
    revision.workspaceTurn.acceptance = acceptance;
    this.persist(projectId);
    return revision;
  }
  startWorkspaceTask(projectId: string, source: NonNullable<AgentTask["workspaceSource"]>, title: string, criteria: string[], allowedPaths: string[], memoryVersion: number) {
    const project = this.get(projectId);
    if (!project || project.role === "acceptance-fixture") throw new ProjectServiceError("PROJECT_NOT_FOUND", "项目不可交接");
    if ((project.memory?.version ?? 0) !== memoryVersion) throw new ProjectServiceError("WORKSPACE_CONFLICT", "项目决定已更新，请重新核对交接");
    const existing = this.agentStatus(projectId)?.tasks.find(t => t.workspaceSource?.runId === source.runId && t.workspaceSource?.digest === source.digest && t.workspaceSource?.entry === source.entry && t.decisionSnapshot?.version === memoryVersion && t.title === title &&
      JSON.stringify(t.allowedPaths) === JSON.stringify(allowedPaths) && JSON.stringify(t.acceptanceCriteria?.slice(0, criteria.length)) === JSON.stringify(criteria));
    if (existing) return existing;
    const state = this.projectTaskService.startAgentTask(projectId, title, [], criteria, allowedPaths, {
      workspaceSource: structuredClone(source),
      decisionSnapshot: { version: memoryVersion, ids: projectMemoryContext(project).decisions.map(d => d.id) }
    })!;
    return state.tasks[0];
  }
  startAgentTask(projectId: string, title: string, materialIds?: string[], acceptanceCriteria?: string[], allowedPaths?: string[]) { return this.projectTaskService.startAgentTask(projectId, title, materialIds, acceptanceCriteria, allowedPaths); }
  createRuntimeRepairTask(projectId: string, failedChecks: ProjectRuntimeCheckResult[], attempt: number, maxAttempts: number) { return this.projectTaskService.createRuntimeRepairTask(projectId, failedChecks, attempt, maxAttempts); }
  createAgentTasksFromDeliverable(projectId: string, deliverableId: Deliverable["id"], materialIds?: string[], implementationTarget: ImplementationTarget = "auto") { return this.projectTaskService.createAgentTasksFromDeliverable(projectId, deliverableId, materialIds, implementationTarget); }
  startProjectImplementation(projectId: string, implementationTarget: ImplementationTarget = "auto", implementationMode?: ProjectImplementationMode) { return this.projectTaskService.startProjectImplementation(projectId, implementationTarget, implementationMode); }
  private createTasksFromDeliverable(projectId: string, deliverableId: Deliverable["id"], materialIds: string[] | undefined, implementationTarget: ImplementationTarget, requireApproval: boolean, reviewMode: "manual" | "automatic", implementationMode: ProjectImplementationMode = reviewMode === "automatic" ? "delivery" : "explore") { return this.projectTaskService.createTasksFromDeliverable(projectId, deliverableId, materialIds, implementationTarget, requireApproval, reviewMode, implementationMode); }
  retryAgentTask(projectId: string, taskId: string) { return this.projectTaskService.retryAgentTask(projectId, taskId); }
  updateAgentTaskMaterials(projectId: string, taskId: string, materialIds: string[]) { return this.projectTaskService.updateAgentTaskMaterials(projectId, taskId, materialIds); }
  assertAgentTaskPrototypeCurrent(projectId: string, task: AgentTask) { return this.projectTaskService.assertAgentTaskPrototypeCurrent(projectId, task); }
  updateAgentTaskPrototypeMappings(projectId: string, taskId: string, mappings: PrototypeInteractionAcceptanceMapping[]) { return this.projectTaskService.updateAgentTaskPrototypeMappings(projectId, taskId, mappings); }
  materialTaskReferences(projectId: string, materialId: string) { return this.projectTaskService.materialTaskReferences(projectId, materialId); }
  cancelAgentTask(projectId: string, taskId: string) { return this.projectTaskService.cancelAgentTask(projectId, taskId); }
  updateAgentProgress(projectId: string, state: AgentState) { return this.projectTaskService.updateAgentProgress(projectId, state); }
  updateAgentState(projectId: string, state: AgentState) { return this.projectTaskService.updateAgentState(projectId, state); }
  checkpointAgentState(projectId: string) { return this.projectTaskService.checkpointAgentState(projectId); }
  rollbackAgentState(projectId: string) { return this.projectTaskService.rollbackAgentState(projectId); }
  settings() { return this.projectRuntimeService.settings(); }
  rawSettings() { return this.projectRuntimeService.rawSettings(); }
  getRuntimeProviderSummary(projectId: string) { return this.projectRuntimeService.getRuntimeProviderSummary(projectId); }
  settingsForProject(project: Project) { return this.projectRuntimeService.settingsForProject(project); }
  projectRuntime(projectId: string) { return this.projectRuntimeService.projectRuntime(projectId); }
  updateProjectRuntime(projectId: string, input: ProjectRuntimeConfig) { return this.projectRuntimeService.updateProjectRuntime(projectId, input); }
  updateSettings(input: Partial<AppSettings>) { return this.projectRuntimeService.updateSettings(input); }
  workflowSkills() { return this.projectRuntimeService.workflowSkills(); }
  workflowSkill(id: string) { return this.projectRuntimeService.workflowSkill(id); }
  saveWorkflowSkill(input: { id?: string; name: string; description?: string; body: string; source?: "built-in" | "user"; applicability?: import("../domain/project/types").SkillApplicability }) { return this.projectRuntimeService.saveWorkflowSkill(input); }
  cloneWorkflowSkill(id: string, name?: string) { return this.projectRuntimeService.cloneWorkflowSkill(id, name); }
  deleteWorkflowSkill(id: string) { return this.projectRuntimeService.deleteWorkflowSkill(id); }
  setWorkflowSkillEnabled(id: string, enabled: boolean) { return this.projectRuntimeService.setWorkflowSkillEnabled(id, enabled); }
  mcpServers() { return this.projectMcpService.mcpServers(); }
  projectMcpPermissions(projectId: string) { return this.projectMcpService.projectMcpPermissions(projectId); }
  updateProjectMcpPermissions(projectId: string, serverIds: string[] | null) { return this.projectMcpService.updateProjectMcpPermissions(projectId, serverIds); }
  updateMcpServers(servers: import("../domain/project/types").McpServerConfig[]) { return this.projectMcpService.updateMcpServers(servers); }
  testMcpServer(id: string) { return this.projectMcpService.testMcpServer(id); }
  mcpCallEvidence() { return this.projectMcpService.mcpCallEvidence(); }
  callMcpTool(id: string, toolName: string, args: Record<string, unknown>, confirmed: boolean, projectId?: string, signal?: AbortSignal) { return this.projectMcpService.callMcpTool(id, toolName, args, confirmed, projectId, signal); }
  private syncWorkspaceMaterialLinks(material: Material) { return this.projectMaterialService.syncWorkspaceMaterialLinks(material); }
  private syncOfficialMaterialLinks(projectId?: string) { return this.projectResourceService.syncOfficialMaterialLinks(projectId); }
  private syncLegacyAgentNames() { return this.projectStartupService.syncLegacyAgentNames(); }
  private syncLegacyAgentTaskRecords() { return this.projectStartupService.syncLegacyAgentTaskRecords(); }
  private syncTimedOutAgentTaskResumes() { return this.projectStartupService.syncTimedOutAgentTaskResumes(); }
  private syncPrototypeAcceptanceMappings() { return this.projectStartupService.syncPrototypeAcceptanceMappings(); }
  private syncRejectedCompletedAgentTasks() { return this.projectStartupService.syncRejectedCompletedAgentTasks(); }
  private interruptOrphanedAgentTasks() { return this.projectStartupService.interruptOrphanedAgentTasks(); }
  private restoreMaterialRecord(namespace: string, materialId: string, current: Material, source: Material) { return this.projectMaterialService.restoreMaterialRecord(namespace, materialId, current, source); }
  private agentSnapshotStorageKeys(projectId: string) { return this.projectMaterialService.agentSnapshotStorageKeys(projectId); }
  private projectStorageKeyInUse(projectId: string, storageKey: string) { return this.projectMaterialService.projectStorageKeyInUse(projectId, storageKey); }
  private workspaceStorageKeyInUse(storageKey: string) { return this.projectMaterialService.workspaceStorageKeyInUse(storageKey); }
  private allProjectStorageKeyInUse(storageKey: string) { return this.projectMaterialService.allProjectStorageKeyInUse(storageKey); }
  private allAgentSnapshotStorageKeys() { return this.projectMaterialService.allAgentSnapshotStorageKeys(); }
  private syncTaskDeliverableExecution(projectId: string) { return this.projectTaskService.syncTaskDeliverableExecution(projectId); }
  private syncProjectTruth(projectId?: string) { return this.projectReadModelService.syncProjectTruth(projectId); }
  private buildProjectTruth(project: Project, state = this.state): ProjectTruth { return this.projectReadModelService.buildProjectTruth(project, state); }
  private markRevisionImpact(projectId: string, revision: ProjectRevision, previousDeliverables: Deliverable[], updatedDeliverables: Deliverable[]): ProjectRevisionImpact { return this.projectDeliverableService.markRevisionImpact(projectId, revision, previousDeliverables, updatedDeliverables); }
  private defaultProjectRuntime(workspacePath?: string, projectId?: string): ProjectRuntimeConfig { return this.projectRuntimeService.defaultProjectRuntime(workspacePath, projectId); }
}
