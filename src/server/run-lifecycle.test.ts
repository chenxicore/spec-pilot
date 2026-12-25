import { describe, expect, it, vi } from 'vitest';
import { RunLifecycle } from './run-lifecycle';
function setup(extra = {}) { return new RunLifecycle({ id: 'run', projectId: 'project', kind: 'generation' }, { isOwner: () => true, ownerError: () => new Error('owner changed'), cancelledError: () => new Error('cancelled'), ...extra }); }
describe('shared bounded run ownership', () => {
  it('isolates late progress and results after cancellation even when a provider ignores abort', async () => {
    const run = setup(); let resolve!: (value: string) => void;
    const execution = run.execute(() => new Promise<string>(done => { resolve = done; }));
    await Promise.resolve();
    expect(run.observe(sequence => expect(sequence).toBe(1))).toBe(true);
    run.cancel(); await expect(execution).rejects.toThrow('cancelled');
    resolve('late'); await Promise.resolve();
    expect(run.observe(() => { throw new Error('late update'); })).toBe(false);
    expect(run.finish('completed')).toBe(false); expect(run.terminal).toBe('cancelled');
  });
  it('enforces timeout, then clears the deadline and keeps a single terminal', async () => {
    vi.useFakeTimers();
    try {
      const run = setup({ timeoutMs: 100, timeoutError: () => new Error('deadline') });
      const failed = expect(run.execute(() => new Promise(() => {}))).rejects.toThrow('deadline');
      await vi.advanceTimersByTimeAsync(100); await failed;
      expect(run.signal.aborted).toBe(true); expect(run.terminal).toBe('failed');
      expect(run.finish('completed')).toBe(false); expect(vi.getTimerCount()).toBe(0);
      const completed = setup({ timeoutMs: 100 }); expect(await completed.execute(async () => 'candidate')).toBe('candidate');
      expect(completed.terminal).toBeUndefined(); // candidate validation/approval belongs to the application
      completed.finish('completed'); completed.dispose(); expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
  it('fences results on writer replacement and rejects future events after disposal', async () => {
    let owner = true; const run = setup({ isOwner: () => owner });
    await expect(run.execute(async () => { owner = false; return 'stale'; })).rejects.toThrow('owner changed');
    expect(run.observe(() => {})).toBe(false); run.dispose(); expect(run.terminal).toBe('interrupted');
    const disposed = setup(); disposed.dispose(); await expect(disposed.execute(async () => 'late')).rejects.toThrow('运行已结束');
  });
  it('disposes an in-flight operation and clears its timer/listener path', async () => {
    vi.useFakeTimers();
    try {
      const run = setup({ timeoutMs: 100 });
      const execution = expect(run.execute(() => new Promise(() => {}))).rejects.toThrow('运行已结束');
      await Promise.resolve(); run.dispose(); await execution;
      expect(run.signal.aborted).toBe(true); expect(run.terminal).toBe('interrupted');
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

});
