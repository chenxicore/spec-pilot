const idleMs = 300_000;
const hardMs = 900_000;

// Persist the absolute limit with the supervisor so adoption cannot extend it.
export function turnDeadline(timeout = idleMs) {
  return Date.now() + (timeout === idleMs ? hardMs : Math.min(timeout, hardMs));
}

export function turnClock(deadline: number, expire: () => void) {
  const remaining = deadline - Date.now();
  const hard = setTimeout(expire, remaining);
  let idle: NodeJS.Timeout | undefined;
  function activity(pending = false) {
    clearTimeout(idle);
    if (!pending && deadline - Date.now() > idleMs) idle = setTimeout(expire, idleMs);
  }
  activity();
  return {
    activity,
    clear() {
      clearTimeout(hard);
      clearTimeout(idle);
    },
  };
}
