export type RunTerminal = 'completed' | 'failed' | 'cancelled' | 'interrupted';
export type RunIdentity = { id: string; projectId: string; kind: 'generation' | 'repair' | 'implementation' };
type RunOptions = RunIdentity & { isOwner: () => boolean; ownerError: () => Error; cancelledError: () => Error; timeoutMs?: number; timeoutError?: () => Error };

/** Execution ownership only; completed execution never implies deliverable approval. */
export class RunLifecycle {
  readonly controller = new AbortController();
  private terminalState?: RunTerminal;
  private eventSequence = 0;
  private disposed = false;
  constructor(readonly identity: RunIdentity, private readonly options: Omit<RunOptions, keyof RunIdentity>) {}
  get signal() { return this.controller.signal; }
  get terminal() { return this.terminalState; }
  get sequence() { return this.eventSequence; }

  acceptsUpdates() { return !this.disposed && !this.terminalState && !this.signal.aborted && this.options.isOwner(); }
  observe(update: (sequence: number) => void) {
    if (!this.acceptsUpdates()) return false;
    update(++this.eventSequence);
    return true;
  }
  assertCurrent() {
    if (!this.options.isOwner()) throw this.options.ownerError();
    if (this.signal.aborted) throw this.signal.reason instanceof Error ? this.signal.reason : this.options.cancelledError();
    if (this.disposed || this.terminalState) throw new Error('运行已结束，迟到结果已隔离');
  }
  finish(status: RunTerminal) {
    if (this.terminalState) return false;
    this.terminalState = status;
    return true;
  }
  cancel(reason = this.options.cancelledError()) {
    if (!this.finish('cancelled')) return false;
    this.controller.abort(reason);
    return true;
  }
  async execute<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    this.assertCurrent();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let rejectAbort: (() => void) | undefined;
    const stopped = new Promise<never>((_, reject) => {
      rejectAbort = () => reject(this.signal.reason instanceof Error ? this.signal.reason : this.options.cancelledError());
      this.signal.addEventListener('abort', rejectAbort, { once: true });
      if (this.options.timeoutMs !== undefined) timer = setTimeout(() => {
        const error = this.options.timeoutError?.() || new Error('运行超过时间预算');
        this.finish('failed');
        this.controller.abort(error);
      }, this.options.timeoutMs);
    });
    try {
      const result = await Promise.race([Promise.resolve().then(() => { this.assertCurrent(); return operation(this.signal); }), stopped]);
      this.assertCurrent();
      return result;
    } finally {
      if (timer) clearTimeout(timer);
      if (rejectAbort) this.signal.removeEventListener('abort', rejectAbort);
    }
  }
  dispose() {
    if (!this.terminalState) { this.finish('interrupted'); this.controller.abort(new Error('运行已结束，迟到结果已隔离')); }
    this.disposed = true;
  }
}
