export function createProviderSilenceMonitor(report: (summary: string) => void, options?: {
  now?: () => number;
  thresholdMs?: number;
}): { activity(): void; check(): void };
