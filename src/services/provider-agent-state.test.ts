// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createInitialAgentRunState, finishAgentRunState, formatAgentRunStateSummary } from './provider-agent-state';

describe('execution reports at terminal boundaries', () => {
  it('preserves reported completion and evidence without inventing completion for CLI steps', () => {
    const state = createInitialAgentRunState();
    state.plan[0].status = 'done';
    state.plan[0].evidence = ['read_file(index.ts)'];
    state.plan[1].status = 'running';
    state.currentStep = 'S2';
    finishAgentRunState(state, 'completed');
    expect(state.plan.map(step => step.status)).toEqual(['done', 'unreported', 'unreported']);
    expect(state.plan[0].evidence).toEqual(['read_file(index.ts)']);
    expect(state.plan.slice(1).every(step => step.evidence.length === 0)).toBe(true);
    expect(formatAgentRunStateSummary(state)).toContain('[未上报] S2');
    expect(formatAgentRunStateSummary(state)).not.toContain('当前步骤 (Current Step)');
    // A subsequent execution must not treat missing reports as completed work.
    const resumed = createInitialAgentRunState({ initialRunState: state });
    expect(resumed.currentStep).toBe('S2');
    expect(resumed.plan.map(step => step.status)).toEqual(['done', 'running', 'pending']);
    expect(state.plan[1].status).toBe('unreported');
  });

  it.each(['paused', 'failed'] as const)('stops active steps on %s while retaining a resumable cursor', status => {
    const state = createInitialAgentRunState();
    state.plan[0].evidence.push('read_file(index.ts)');
    state.pauseReason = 'interrupted';
    finishAgentRunState(state, status);
    expect(state).toMatchObject({ status, currentStep: 'S1', pauseReason: 'interrupted' });
    expect(state.plan.map(step => step.status)).toEqual(['blocked', 'pending', 'pending']);
    const resumed = createInitialAgentRunState({ initialRunState: state });
    expect(resumed.plan[0]).toMatchObject({ status: 'running', evidence: ['read_file(index.ts)'] });
    expect(resumed.pauseReason).toBeUndefined();
  });

  it('renders historical terminal runs truthfully without rewriting persisted evidence', () => {
    const state = createInitialAgentRunState();
    state.status = 'completed';
    const before = structuredClone(state);
    const text = formatAgentRunStateSummary(state);
    expect(text).toContain('[未上报] S1');
    expect(text).not.toContain('[running]');
    expect(text).toContain('当前无步骤运行');
    expect(state).toEqual(before);
  });
});
