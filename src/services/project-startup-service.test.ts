// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { emptyState } from '../server/stateStore';
import { createAgentState } from './projectServiceHelpers';
import { ProjectStartupService } from './project-startup-service';

function fixture() {
  const state = emptyState();
  state.agents.a = createAgentState('a');
  state.agents.a.tasks = [];
  state.prototypeRepairJobs.a = [];
  state.improvementRuns.a = [];
  for (const records of [state.agents, state.prototypeRepairJobs, state.improvementRuns, state.deliverables]) {
    Object.defineProperty(records, 'b', { enumerable: true, get() { throw new Error('unrelated project decoded'); } });
  }
  const service = new ProjectStartupService(state, { syncTaskDeliverableExecution: vi.fn() });
  return { state, service };
}

describe('scoped startup reconciliation', () => {
  it('does not decode unrelated agents, repair jobs or improvement runs', () => {
    const { state, service } = fixture();
    state.agents.a.runtime = { status: 'running', logs: [] };
    expect(service.reconcileProject('a')).toBe(true);
    expect(state.agents.a.runtime.status).toBe('stopped');
    expect(service.reconcileProject('a')).toBe(false);
  });

  it('does not read any other project for a missing scoped project', () => {
    const { service } = fixture();
    expect(service.reconcileProject('missing')).toBe(false);
  });
});
