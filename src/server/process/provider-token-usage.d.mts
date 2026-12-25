export type ProviderTokenUsage = { inputTokens: number; outputTokens: number; cachedInputTokens?: number; cacheWriteInputTokens?: number; contextWindow?: number };
export type AntigravityCounters = { input_tokens: number; output_tokens: number; cache_read_tokens?: number; thinking_tokens?: number };
export function tokenCount(value: unknown): value is number;
export function normalizedUsage(inputTokens: unknown, outputTokens: unknown, details?: Partial<Omit<ProviderTokenUsage,'inputTokens'|'outputTokens'>>): ProviderTokenUsage | undefined;
export function antigravityCounters(value: unknown): AntigravityCounters | undefined;
export function antigravityUsage(value: unknown, baseline?: AntigravityCounters, resumed?: boolean): ProviderTokenUsage | undefined;
