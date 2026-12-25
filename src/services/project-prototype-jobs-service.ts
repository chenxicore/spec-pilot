import type { PrototypeRepairInput } from "../domain/project/types";
import { type PersistedState } from "../server/stateStore";
import type { ProjectPrototypeRepairService } from './project-prototype-repair-service';

export type ProjectPrototypeJobsServiceState = Pick<PersistedState, "prototypeRepairJobs">;
export type ProjectPrototypeJobsServicePorts = Pick<ProjectPrototypeRepairService, "repairPrototype" | "reviewPrototypeVisuals"> & { ensureProjectReady?: (projectId: string) => void };

export class ProjectPrototypeJobsService {
  constructor(private readonly state: ProjectPrototypeJobsServiceState, private readonly ports: ProjectPrototypeJobsServicePorts) {}

  prototypeRepairJobs(projectId: string) {
    this.ports.ensureProjectReady?.(projectId);
    return structuredClone(this.state.prototypeRepairJobs[projectId] || []);
  }

  startPrototypeRepair(projectId: string, input: PrototypeRepairInput) {
    // repairPrototype creates and persists its job before the first await.
    // Both sync and async routes share the same lock and failure recording.
    const previousId = this.state.prototypeRepairJobs[projectId]?.[0]?.id;
    const execution = this.ports.repairPrototype(projectId, input);
    const job = this.state.prototypeRepairJobs[projectId]?.[0];
    if (!job || job.id === previousId) return execution.then(() => undefined);
    void execution.catch(() => { /* Failure is persisted by repairPrototype. */ });
    return Promise.resolve(structuredClone(job));
  }

  startPrototypeVisualReview(projectId: string, version: number) {
    const previousId = this.state.prototypeRepairJobs[projectId]?.[0]?.id;
    const execution = this.ports.reviewPrototypeVisuals(projectId, version);
    const job = this.state.prototypeRepairJobs[projectId]?.[0];
    if (!job || job.id === previousId) return execution.then(() => undefined);
    void execution.catch(() => { /* Failure is persisted by reviewPrototypeVisuals. */ });
    return Promise.resolve(structuredClone(job));
  }
}
