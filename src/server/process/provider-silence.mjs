/** Heartbeats prove process ownership, not provider progress. No raw diagnostics
 * are needed to make a long wait visible. Report once until new progress arrives. */
export function createProviderSilenceMonitor(report, { now = Date.now, thresholdMs = 60_000 } = {}) {
  let lastActivity = now();
  let reported = false;
  return {
    activity() { lastActivity = now(); reported = false; },
    check() {
      const elapsed = now() - lastActivity;
      if (reported || elapsed < thresholdMs) return;
      reported = true;
      report(`Agent 已 ${Math.floor(elapsed / 1000)} 秒没有新事件，执行进程仍在运行`);
    }
  };
}
