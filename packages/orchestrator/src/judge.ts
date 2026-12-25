// The renderer and runner must resolve an unspecified judge in the same order.
export function preferredJudge(
  eligible: readonly string[],
  entrants: readonly { provider: string }[],
  fallback?: string,
) {
  return eligible.find((id) => !entrants.some((n) => n.provider === id)) ??
    eligible.find((id) => id === fallback) ?? eligible[0];
}
