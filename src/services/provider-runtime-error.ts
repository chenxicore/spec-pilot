export class ProviderRuntimeError extends Error {
  constructor(public readonly code: string, message: string, public readonly workspace?: string, public readonly diagnostic?: string) {
    super(message);
    this.name = "ProviderRuntimeError";
  }
}

export function throwIfCancelled(signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason instanceof ProviderRuntimeError ? signal.reason : new ProviderRuntimeError("AGENT_CANCELLED", "Agent 执行已取消");
}
