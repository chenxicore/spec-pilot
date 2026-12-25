import { randomUUID } from 'node:crypto';

export type AgentMcpRequest = {
  id: string;
  projectId: string;
  taskId: string;
  serverId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  requestedAt: string;
  expiresAt: string;
};

type Pending = { request: AgentMcpRequest; isCurrent: () => boolean; finish: (error?: Error) => void };

/** Live approvals are scoped to this host instance; a restart never replays one. */
export class AgentMcpApprovalQueue {
  private readonly pending = new Map<string, Pending>();

  list(projectId: string): AgentMcpRequest[] {
    for (const item of this.pending.values()) if (!item.isCurrent()) item.finish(new Error('MCP 请求所属任务已结束'));
    return [...this.pending.values()].filter(item => item.request.projectId === projectId).map(item => structuredClone(item.request));
  }

  request(input: Omit<AgentMcpRequest, 'id' | 'requestedAt' | 'expiresAt'>, options: { signal?: AbortSignal; isCurrent: () => boolean; timeoutMs?: number }): Promise<void> {
    if (options.signal?.aborted || !options.isCurrent()) return Promise.reject(new Error('MCP 请求所属任务已取消或结束'));
    const timeoutMs = options.timeoutMs ?? 120_000;
    const request = { ...structuredClone(input), id: randomUUID(), requestedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + timeoutMs).toISOString() };
    return new Promise((resolve, reject) => {
      const finish = (error?: Error) => {
        if (!this.pending.delete(request.id)) return;
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', abort);
        if (error) reject(error); else resolve();
      };
      const abort = () => finish(new Error('MCP 调用已取消'));
      const timer = setTimeout(() => finish(new Error('MCP 调用确认已超时')), timeoutMs);
      timer.unref();
      this.pending.set(request.id, { request, isCurrent: options.isCurrent, finish });
      options.signal?.addEventListener('abort', abort, { once: true });
    });
  }

  decide(projectId: string, requestId: string, approved: boolean): boolean {
    const item = this.pending.get(requestId);
    if (!item || item.request.projectId !== projectId) return false;
    if (!item.isCurrent()) { item.finish(new Error('MCP 请求所属任务已结束')); return false; }
    item.finish(approved ? undefined : new Error('用户已拒绝本次 MCP 调用'));
    return true;
  }
}

const queues = new WeakMap<object, AgentMcpApprovalQueue>();
export function agentMcpApprovals(owner: object) {
  let queue = queues.get(owner);
  if (!queue) { queue = new AgentMcpApprovalQueue(); queues.set(owner, queue); }
  return queue;
}
