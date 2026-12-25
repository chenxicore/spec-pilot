export class AgentTaskDetailCache<T> {
  private readonly values = new Map<string, { expiresAt: number; value: T }>();
  private readonly requests = new Map<string, { generation: number; promise: Promise<T> }>();
  private readonly generations = new Map<string, number>();

  constructor(private readonly ttlMs = 30_000) {}

  get(key: string, loader: () => Promise<T>, now = Date.now()) {
    const cached = this.values.get(key);
    if (cached && cached.expiresAt > now) return Promise.resolve(cached.value);
    const generation = this.generations.get(key) || 0;
    const pending = this.requests.get(key);
    if (pending && pending.generation === generation) return pending.promise;
    const request = loader().then((value) => {
      if ((this.generations.get(key) || 0) === generation && this.requests.get(key)?.promise === request) this.values.set(key, { value, expiresAt: Date.now() + this.ttlMs });
      return value;
    }).finally(() => {
      if (this.requests.get(key)?.promise === request) this.requests.delete(key);
    });
    this.requests.set(key, { generation, promise: request });
    return request;
  }

  peek(key: string, now = Date.now()) {
    const cached = this.values.get(key);
    if (!cached || cached.expiresAt <= now) return undefined;
    return cached.value;
  }

  invalidateTask(taskId: string) {
    for (const key of new Set([...this.values.keys(), ...this.requests.keys()])) if (key.startsWith(`${taskId}:`)) {
      this.values.delete(key);
      this.generations.set(key, (this.generations.get(key) || 0) + 1);
    }
  }

  clear() {
    this.values.clear();
    for (const key of this.requests.keys()) this.generations.set(key, (this.generations.get(key) || 0) + 1);
    this.requests.clear();
  }
}
