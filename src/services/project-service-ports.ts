import type { AgentState, Deliverable, Project } from '../domain/project/types';
/** Persistence and lookup operations shared by business services. No service locator. */
export interface ProjectOperations {
  get(projectId: string): Project | undefined;
  getDeliverables(projectId: string): Deliverable[] | undefined;
  persist(projectId?: string, globals?: boolean): void;
  persistGlobals(projectIds?: readonly string[]): void;
  isCurrentRuntime(): boolean;
}
export interface ProjectProgressWriter { writeProgress(projectId: string, state: AgentState): void; }
