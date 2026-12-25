import { claimDurableProcess, durableIsLive, readDurableRecord, reapDurableTaskContext } from "../server/process/durable-process";
import { type PersistedState } from "../server/stateStore";
import type { ProjectTaskService } from './project-task-service';
import { agentResumeStageLabel, buildPrototypeAcceptanceMappings, interruptedResumeStage, nowTime } from "./projectServiceHelpers";

export type ProjectStartupServiceState = Pick<PersistedState, "projects" | "settings" | "agents" | "deliverables" | "prototypeRepairJobs" | "improvementRuns">;
export type ProjectStartupServicePorts = Pick<ProjectTaskService, "syncTaskDeliverableExecution">;

/** Select keys before reading values so a scoped reconciliation preserves lazy records. */
function scopedEntries<T>(records: Record<string, T>, projectId?: string): Array<[string, T]> {
  return (projectId ? [projectId] : Object.keys(records)).flatMap(id => {
    const value = records[id];
    return value === undefined ? [] : [[id, value] as [string, T]];
  });
}

export class ProjectStartupService {
  reconcileInterruptedRuns(projectId?: string) {
    let repairsInterrupted = false;
    let runtimesInterrupted = false;
    scopedEntries(this.state.agents, projectId).forEach(([, agent]) => {
      if (!agent.runtime || !["starting", "running"].includes(agent.runtime.status)) return;
      agent.runtime = { ...agent.runtime, status: "stopped", pid: undefined, finishedAt: new Date().toISOString(), error: "服务重启，旧运行进程已失效，请重新启动" };
      agent.runtime.staleChecks = agent.runtime.checks ? { staleAt: new Date().toISOString(), reason: "服务重启后运行进程已失效", revisionId: "runtime-restart" } : agent.runtime.staleChecks;
      runtimesInterrupted = true;
    });
    for (const job of scopedEntries(this.state.prototypeRepairJobs, projectId).flatMap(([, jobs]) => jobs)) {
      if (job.status !== "running") continue;
      job.status = "interrupted";
      job.finishedAt = job.updatedAt = new Date().toISOString();
      job.error = { code: "PROTOTYPE_REPAIR_INTERRUPTED", message: "服务重启导致任务中断，请检查当前版本后重新提交；未自动重试" };
      repairsInterrupted = true;
    }
    for (const run of scopedEntries(this.state.improvementRuns, projectId).flatMap(([, runs]) => runs)) {
      if (run.status !== "running" && run.status !== "queued") continue;
      run.status = "interrupted";
      run.finishedAt = run.updatedAt = new Date().toISOString();
      run.error = { code: "IMPROVEMENT_RUN_INTERRUPTED", message: "服务重启导致改进轮次中断，请检查当前版本后重新提交" };
      repairsInterrupted = true;
    }

    return repairsInterrupted || runtimesInterrupted;
  }

  constructor(private readonly state: ProjectStartupServiceState, private readonly ports: ProjectStartupServicePorts) {}

  syncLegacyAgentNames(projectId?: string) {
    let changed = false;
    this.state.projects.filter((project) => !projectId || project.id === projectId).forEach((project) => {
      const profile = this.state.settings.agentProfiles.find((item) => item.id === project.runtimeConfig?.providerId);
      const fallback = profile?.name || project.analysis?.source.providerName;
      this.state.agents[project.id]?.tasks.forEach((task) => {
        if (!fallback || task.status === "queued" || !["selected-agent", "auto"].includes(task.agent)) return;
        task.agent = fallback;
        changed = true;
      });
    });
    return changed;
  }

  syncLegacyAgentTaskRecords(projectId?: string) {
    let changed = false;
    scopedEntries(this.state.agents, projectId).forEach(([, state]) => {
      state.tasks.forEach((task) => {
        if (task.status !== "done" || !task.detail.includes("等待查看变更") || task.changes !== undefined && task.validations !== undefined) return;
        const missing = [task.changes === undefined ? "文件变更" : "", task.validations === undefined ? "验证结果" : ""].filter(Boolean).join("和");
        task.detail = `任务已完成；历史执行未保留结构化${missing}记录`;
        changed = true;
      });
    });
    return changed;
  }

  syncTimedOutAgentTaskResumes(projectId?: string) {
    let changed = false;
    scopedEntries(this.state.agents, projectId).forEach(([currentProjectId, state]) => {
      const project = this.state.projects.find((item) => item.id === currentProjectId);
      if (!project) return;
      const runtime = project.runtimeConfig;
      const hasValidation = [runtime?.testCommand ?? this.state.settings.testCommand, runtime?.lintCommand ?? this.state.settings.lintCommand, runtime?.typecheckCommand ?? this.state.settings.typecheckCommand, runtime?.buildCommand ?? this.state.settings.buildCommand].some((command) => command.trim());
      if (!hasValidation) return;
      state.tasks.forEach((task) => {
        if (task.status !== "failed" || task.resumeFrom !== "implementation" || !task.detail.includes("执行超时") || !task.checkpointId || state.rollback.checkpointId !== task.checkpointId || state.changes.length === 0) return;
        task.changes = structuredClone(state.changes.map((change) => ({ ...change, review: "pending" as const })));
        task.resumeFrom = "test";
        task.verificationStatus = "pending";
        task.progress = 75;
        task.detail = `${task.detail}；已保留 ${task.changes.length} 个文件变更，可从测试继续`;
        state.timeline.unshift({ id: `event_${Date.now()}_timeout_resume`, color: "orange", title: "Provider 超时，变更已保留", detail: task.title, time: nowTime() });
        state.logs.push(`[${nowTime()}] INFO 已将超时任务调整为从测试继续：${task.title} · ${task.changes.length} 个文件变更`);
        this.ports.syncTaskDeliverableExecution(currentProjectId);
        changed = true;
      });
    });
    return changed;
  }

  /**
   * Repair task records created before interaction mappings were persisted.
   * Only current task-package/prototype versions are eligible; historical
   * records remain evidence and are never rewritten into the current run.
   */
  syncPrototypeAcceptanceMappings(projectId?: string) {
    let changed = false;
    scopedEntries(this.state.agents, projectId).forEach(([currentProjectId, state]) => {
      const deliverables = this.state.deliverables[currentProjectId] || [];
      const prototype = deliverables.find((item) => item.id === "prototype");
      const taskPackage = deliverables.find((item) => item.id === "task");
      if (!prototype?.artifact || !taskPackage) return;
      const prototypeVersion = prototype.version || 1;
      const taskPackageVersion = taskPackage.version || 1;
      state.tasks.forEach((task) => {
        if (task.sourceDeliverableId !== "task" || (task.sourceDeliverableVersion || 1) !== taskPackageVersion || task.sourcePrototypeVersion !== prototypeVersion || task.prototypeAcceptanceMappings !== undefined) return;
        const artifact = task.prototypeArtifact || prototype.artifact;
        if (!artifact) return;
        const mappings = buildPrototypeAcceptanceMappings(artifact.interactions || [], task.requirementIds || [], `${task.title} ${(task.acceptanceCriteria || []).join(" ")}`);
        if (!mappings.length) return;
        task.prototypeAcceptanceMappings = mappings;
        state.logs.push(`[${nowTime()}] INFO 已补齐当前任务的原型交互验收映射：${task.title} · ${mappings.length} 条`);
        changed = true;
      });
    });
    return changed;
  }

  syncRejectedCompletedAgentTasks(projectId?: string) {
    let changed = false;
    scopedEntries(this.state.agents, projectId).forEach(([currentProjectId, state]) => {
      let projectChanged = false;
      state.tasks.forEach((task) => {
        if (task.status !== "done" || !task.changes?.some((change) => change.review === "rejected")) return;
        task.status = "failed";
        task.resumeFrom = "implementation";
        task.detail = "历史审阅包含被拒绝文件，需要重新执行任务";
        state.logs.push(`[${nowTime()}] WARN 修正历史审阅状态：${task.title}`);
        state.timeline.unshift({ id: `event_${Date.now()}_${task.id}_review`, color: "orange", title: "历史审阅待重做", detail: task.title, time: nowTime() });
        changed = true;
        projectChanged = true;
      });
      if (projectChanged) this.ports.syncTaskDeliverableExecution(currentProjectId);
    });
    return changed;
  }

  interruptOrphanedAgentTasks(projectId?: string) {
    let changed = false;
    scopedEntries(this.state.agents, projectId).forEach(([currentProjectId, state]) => {
      let projectChanged = false;
      state.tasks.forEach((task) => {
        if (task.status !== "running") return;
        const now = new Date().toISOString();
        const record = task.process?.recordPath ? readDurableRecord(task.process) : undefined;
        const claimed = record ? claimDurableProcess(task.process!) : undefined;
        if (claimed) task.process = claimed;
        if (claimed && record && task.process?.status === "running" && task.executionStage === "implementation" && (record.result || durableIsLive(record))) {
            task.process = claimed;
            task.lastHeartbeatAt = record.heartbeatAt;
            task.detail = "Bridge 已恢复执行订阅，正在续接日志和退出结果";
            state.logs.push(`[${nowTime()}] INFO ${task.detail}`);
            state.timeline.unshift({ id: `event_${Date.now()}_${task.id}_adopted`, color: "blue", title: "Agent 执行订阅已恢复", detail: task.detail, time: nowTime() });
            changed = true; projectChanged = true;
            return;
        }
        task.status = "interrupted";
        task.resumeFrom = interruptedResumeStage(task);
        task.detail = `服务已重启，可从${agentResumeStageLabel(task.resumeFrom)}继续`;
        task.deadlineAt = undefined;
        task.failure = { code: "AGENT_PROCESS_INTERRUPTED", stage: task.executionStage || task.resumeFrom, message: task.detail, occurredAt: now };
        if (task.process) {
          reapDurableTaskContext(task.process, record);
          task.process = { ...task.process, status: "exited", lastProbedAt: now, exitedAt: task.process.exitedAt || now, exitReason: record?.result?.reason || task.process.exitReason || "interrupted" };
        }
        state.logs.push(`[${nowTime()}] WARN 服务重启中断任务：${task.title}`);
        state.timeline.unshift({ id: `event_${Date.now()}_${task.id}`, color: "orange", title: "任务因服务重启中断", detail: task.detail, time: nowTime() });
        changed = true; projectChanged = true;
      });
      if (projectChanged) this.ports.syncTaskDeliverableExecution(currentProjectId);
    });
    return changed;
  }

  /** Reconcile only one project after a lazy startup read hydrates it. */
  reconcileProject(projectId: string) {
    return [
      this.reconcileInterruptedRuns(projectId),
      this.syncLegacyAgentNames(projectId),
      this.syncLegacyAgentTaskRecords(projectId),
      this.syncTimedOutAgentTaskResumes(projectId),
      this.syncPrototypeAcceptanceMappings(projectId),
      this.syncRejectedCompletedAgentTasks(projectId),
      this.interruptOrphanedAgentTasks(projectId)
    ].some(Boolean);
  }
}
