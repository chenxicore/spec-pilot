// Provider counters have different scopes. Only emit bounded per-request/turn
// values; a missing cache counter is unknown, not a reported zero.
export const tokenCount = value => Number.isSafeInteger(value) && value >= 0 && value < 1e12;
export function normalizedUsage(inputTokens, outputTokens, details = {}) {
  if (!tokenCount(inputTokens) || !tokenCount(outputTokens)) return;
  const usage = { inputTokens, outputTokens };
  for (const key of ['cachedInputTokens', 'cacheWriteInputTokens', 'contextWindow']) {
    if (details[key] !== undefined) {
      if (!tokenCount(details[key]) || key !== 'contextWindow' && details[key] > inputTokens) return;
      usage[key] = details[key];
    }
  }
  if ((usage.cachedInputTokens || 0) + (usage.cacheWriteInputTokens || 0) > inputTokens) return;
  return usage;
}
export function antigravityCounters(value) {
  if (!value || !['input_tokens', 'output_tokens'].every(key => tokenCount(value[key]))) return;
  const result = { input_tokens: value.input_tokens, output_tokens: value.output_tokens };
  for (const key of ['cache_read_tokens', 'thinking_tokens']) {
    if (value[key] !== undefined) { if (!tokenCount(value[key])) return; result[key] = value[key]; }
  }
  return result;
}
export function antigravityUsage(value, baseline, resumed = false) {
  const current = antigravityCounters(value), prior = baseline === undefined ? undefined : antigravityCounters(baseline);
  if (!current || baseline !== undefined && !prior || resumed && !prior) return;
  const delta = key => current[key] === undefined || prior && prior[key] === undefined ? undefined : current[key] - (prior?.[key] || 0);
  const input = delta('input_tokens'), output = delta('output_tokens'), cached = delta('cache_read_tokens');
  if (!tokenCount(input) || !tokenCount(output) || cached !== undefined && !tokenCount(cached)) return;
  // AGY's input counter excludes cache reads. Its counters accumulate across
  // conversation turns, unlike Codex last_token_usage's inclusive input count.
  const inclusive = input + (cached || 0);
  return normalizedUsage(inclusive, output, cached === undefined ? {} : { cachedInputTokens: cached });
}
