export const defaultIdleMs = 300_000;

export function turnDeadline(timeout = defaultIdleMs) {
  return Date.now() + timeout;
}

// The stored deadline is the end of the current silence window, not a turn budget.
export function turnClock(
  persistedDeadline: number,
  expire: () => void,
  timeout = defaultIdleMs,
  persist?: (deadline: number) => void,
) {
  const interval = Math.min(5000, Math.max(50, Math.floor(timeout / 4)));
  let pending = false;
  let timer: NodeJS.Timeout | undefined = setTimeout(expire, persistedDeadline - Date.now());
  return {
    activity(pendingUntil?: number, replaying = false) {
      const wasPending = pending;
      pending = pendingUntil !== undefined;
      // Restore the approval state for the next live decision, never renew from replay.
      if (replaying) return;
      clearTimeout(timer);
      const next = (pendingUntil ?? Date.now()) + timeout;
      timer = pending ? undefined : setTimeout(expire, next - Date.now());
      if (pending !== wasPending || next - persistedDeadline >= interval) {
        persist?.(next);
        persistedDeadline = next;
      }
    },
    clear() {
      clearTimeout(timer);
    },
  };
}
