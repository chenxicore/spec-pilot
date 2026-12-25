import { ProjectService, ProjectServiceError } from '../services/projectService';
import { ProviderRuntimeError } from '../services/provider-runtime-error';
import type { PersistedPrototypeGenerationJob } from './stateStore';
import { RunLifecycle } from './run-lifecycle';
type PrototypeGenerationInputPayload = Parameters<ProjectService['generatePrototype']>[1];
type PrototypeGenerationJob = { id: string; projectId: string; status: "queued" | "running" | "completed" | "failed" | "cancelled" | "interrupted"; phase: "queued" | "planning" | "prototype" | "review" | "completed" | "failed" | "cancelled" | "interrupted"; startedAt: string; updatedAt: string; finishedAt?: string; workspace?: string; provider?: { defaultId?: string; thinking?: string; execution?: string; review?: string }; input: PrototypeGenerationInputPayload; run?: RunLifecycle; cancelRequested?: boolean; retryOf?: string; result?: Awaited<ReturnType<ProjectService["generatePrototype"]>>; error?: { code: string; message: string } };
export const PROTOTYPE_GENERATION_JOB_TIMEOUT_MS = 18 * 60 * 1000;
export function publicGenerationJob(job: PrototypeGenerationJob) {
  return { id: job.id, projectId: job.projectId, status: job.status, phase: job.phase, startedAt: job.startedAt, updatedAt: job.updatedAt, finishedAt: job.finishedAt, workspace: job.workspace, provider: job.provider, input: job.input, retryOf: job.retryOf, error: job.error, result: job.status === "completed" ? job.result : undefined };
}
function persistedGenerationJob(job: PrototypeGenerationJob): PersistedPrototypeGenerationJob {
  return {
    id: job.id,
    projectId: job.projectId,
    status: job.status,
    phase: job.phase,
    startedAt: job.startedAt,
    updatedAt: job.updatedAt,
    ...(job.finishedAt ? { finishedAt: job.finishedAt } : {}),
    ...(job.workspace ? { workspace: job.workspace } : {}),
    ...(job.provider ? { provider: job.provider } : {}),
    input: structuredClone(job.input) as Record<string, unknown>,
    ...(job.retryOf ? { retryOf: job.retryOf } : {}),
    ...(job.error ? { error: job.error } : {})
  };
}

/** Per-Bridge application service; HTTP owns validation and response mapping only. */
export class PrototypeGenerationJobs {
  readonly jobs = new Map<string, PrototypeGenerationJob>();
  constructor(private readonly service: ProjectService) {
    let changed = false;
    const now = new Date().toISOString();
    for (const stored of Object.values(service.prototypeGenerationJobs())) {
      const job: PrototypeGenerationJob = { ...stored, input: stored.input as PrototypeGenerationInputPayload };
      if (job.status === 'queued' || job.status === 'running') {
        Object.assign(job, { status: 'interrupted', phase: 'interrupted', finishedAt: now, updatedAt: now, error: { code: 'PROTOTYPE_GENERATION_INTERRUPTED', message: 'Bridge 重启导致原型生成中断；可重试本次配置或恢复保留工作区' } });
        changed = true;
      }
      this.jobs.set(job.id, job);
    }
    if (changed) this.persist();
  }
  private persist() {
    if (!this.service.isCurrentRuntime()) return;
    for (const [id, job] of this.jobs) if (!this.service.get(job.projectId)) this.jobs.delete(id);
    this.service.savePrototypeGenerationJobs(Object.fromEntries([...this.jobs].map(([id, job]) => [id, persistedGenerationJob(job)])));
  }
  cancel(job: PrototypeGenerationJob) {
    const error = new ProviderRuntimeError('PROTOTYPE_GENERATION_CANCELLED', '已停止原型生成，当前制品版本保持不变');
    job.cancelRequested = true;
    job.status = 'cancelled'; job.phase = 'cancelled'; job.result = undefined;
    job.error = { code: error.code, message: error.message };
    job.finishedAt = job.updatedAt = new Date().toISOString();
    job.run?.cancel(error); this.persist();
  }
  cancelProject(projectId: string) {
    for (const job of this.jobs.values()) {
      if (job.projectId === projectId && ["queued", "running"].includes(job.status)) this.cancel(job);
    }
  }
  start(projectId: string, input: PrototypeGenerationInputPayload, retryOf?: string) {
    if (this.jobs.size >= 100) [...this.jobs.values()].filter(job => !['queued', 'running'].includes(job.status)).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt)).slice(0, this.jobs.size - 99).forEach(job => this.jobs.delete(job.id));
    const now = new Date().toISOString();
    const job: PrototypeGenerationJob = { id: `prototype_generation_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, projectId, status: 'queued', phase: 'queued', startedAt: now, updatedAt: now, provider: this.service.getRuntimeProviderSummary(projectId), input: structuredClone(input), ...(retryOf ? { retryOf } : {}) };
    const run = new RunLifecycle({ id: job.id, projectId, kind: 'generation' }, {
      isOwner: () => this.service.isCurrentRuntime() && Boolean(this.service.get(projectId)) && this.jobs.get(job.id) === job,
      ownerError: () => new ProviderRuntimeError('AGENT_OWNER_CHANGED', '执行状态已由新 Bridge 接替'),
      cancelledError: () => new ProviderRuntimeError('PROTOTYPE_GENERATION_CANCELLED', '已停止原型生成，当前制品版本保持不变'),
      timeoutMs: PROTOTYPE_GENERATION_JOB_TIMEOUT_MS,
      timeoutError: () => new ProviderRuntimeError('PROTOTYPE_GENERATION_TIMEOUT', '原型生成超过 18 分钟，已取消生成；当前制品版本保持不变')
    });
    job.run = run; this.jobs.set(job.id, job); this.persist();
    const heartbeat = setInterval(() => run.observe(() => { job.updatedAt = new Date().toISOString(); }), 10_000); heartbeat.unref();
    void (async () => {
      try {
        job.status = 'running'; job.phase = 'planning'; this.persist();
        job.phase = 'prototype'; this.persist();
        job.result = await run.execute(signal => {
          const generation = this.service.generatePrototype(projectId, input, signal, progress => run.observe(() => {
            job.phase = progress.phase;
            if (progress.workspace && job.workspace !== progress.workspace) { job.workspace = progress.workspace; this.persist(); }
            job.updatedAt = new Date().toISOString();
          }), Date.parse(job.startedAt) + PROTOTYPE_GENERATION_JOB_TIMEOUT_MS);
          // Retain cleanup diagnostics for this run only; terminal payloads/progress stay fenced.
          void generation.catch(error => {
            if (error instanceof ProviderRuntimeError && error.workspace && this.service.isCurrentRuntime() && this.jobs.get(job.id) === job) {
              job.workspace = error.workspace; this.persist();
            }
          });
          return generation;
        });
        run.finish('completed'); job.status = 'completed'; job.phase = 'completed';
      } catch (error) {
        job.result = undefined;
        if (job.cancelRequested) { job.status = 'cancelled'; job.phase = 'cancelled'; }
        else {
          job.status = 'failed'; job.phase = 'failed';
          job.workspace = error instanceof ProviderRuntimeError ? error.workspace || job.workspace : job.workspace;
          job.error = { code: error instanceof ProjectServiceError || error instanceof ProviderRuntimeError ? error.code : 'PROTOTYPE_GENERATION_FAILED', message: error instanceof Error ? error.message : '原型生成失败' };
        }
        run.finish(job.cancelRequested ? 'cancelled' : 'failed');
      } finally {
        run.dispose(); clearInterval(heartbeat); job.run = undefined;
        job.finishedAt ||= new Date().toISOString(); job.updatedAt = job.finishedAt; this.persist();
      }
    })();
    return job;
  }
}
