// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createProviderSilenceMonitor } from './provider-silence.mjs';

describe('provider silence is distinct from a live process heartbeat', () => {
  it('reports a silent wait once without exposing provider diagnostics', () => {
    let time = 0;
    const notices: string[] = [];
    const monitor = createProviderSilenceMonitor(text => notices.push(text), { now: () => time });
    time = 59_999; monitor.check(); expect(notices).toEqual([]);
    time = 60_000; monitor.check();
    time = 180_000; monitor.check();
    expect(notices).toEqual(['Agent 已 60 秒没有新事件，执行进程仍在运行']);
  });

  it('resets after real provider progress and tolerates a backward clock', () => {
    let time = 0;
    const notices: string[] = [];
    const monitor = createProviderSilenceMonitor(text => notices.push(text), { now: () => time });
    time = 60_000; monitor.check();
    monitor.activity(); time = 30_000; monitor.check();
    time = 119_999; monitor.check(); expect(notices).toHaveLength(1);
    time = 120_000; monitor.check(); expect(notices).toHaveLength(2);
  });
});
