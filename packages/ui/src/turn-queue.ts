import { useEffect, useRef, useState } from 'react';
import { api, type State } from './index';

// In-memory only. Capture turn options at enqueue, never the next draft or another tab's selection.
export type QueuedTurn = {
  id: string;
  graphId: string;
  workspaceId: string;
  text: string;
  provider: string;
  permission?: string;
  isolation: string;
  model?: string;
  effort?: string;
  orchestrationMode?: string;
  playbookId: string | null;
};
type Queue = { items: QueuedTurn[]; after: string; paused?: boolean; sending?: boolean; error?: string };

export function queueGate(state: State, graphId: string, after: string) {
  const graph = state.graphs.find((g) => g.id === graphId);
  const turns = state.nodes.filter((n) => n.graphId === graphId);
  const batch = turns.filter((n) => JSON.parse(n.detail || '{}').batch === after);
  // The POST response can precede the first SSE frame of the new turn.
  if (!graph || !batch.length) return 'wait';
  if (batch.at(-1) !== turns.at(-1) || batch.some((n) =>
    n.pending || JSON.parse(n.detail || '{}').queuePaused || ['waiting_approval', 'failed', 'cancelled', 'interrupted'].includes(n.status)))
    return 'pause';
  if (graph.status === 'running' || batch.some((n) => ['ready', 'pending', 'running'].includes(n.status)))
    return 'wait';
  const last = JSON.parse(batch.at(-1)!.detail || '{}');
  if (last.raceCleanupPending || !['done', 'passed'].includes(graph.status) || batch.some((n) => {
    const d = JSON.parse(n.detail || '{}');
    return d.race === 'candidate' && (d.files !== 0 || (d.raceResult && !last.autoClosed));
  })) return 'pause';
  if (state.graphs.some((g) => g.workspaceId === graph.workspaceId &&
      ['running', 'waiting_approval'].includes(g.status))) return 'wait';
  return 'send';
}

export function useTurnQueue(state: State, gid: string, busy: boolean) {
  const [queues, set] = useState<Record<string, Queue>>({});
  const sending = useRef(new Set<string>());
  const queue = queues[gid];
  function change(id: string, fn: (q: Queue) => Queue) {
    set((prev) => {
      const next = { ...prev };
      const q = fn(prev[id] ?? { after: '', items: [] });
      if (q.items.length) next[id] = q;
      else delete next[id];
      return next;
    });
  }
  function pause(id: string) {
    change(id, (q) => ({ ...q, paused: true }));
  }
  async function deliver(item: QueuedTurn, how: 'auto' | 'manual' | 'steer') {
    const id = item.graphId;
    if (sending.current.has(id)) return;
    sending.current.add(id);
    change(id, (q) => ({ ...q, sending: true, paused: false, error: undefined }));
    try {
      const after = queues[id].after;
      if (how === 'steer') {
        await api('tasks/' + id + '/steer', {
          idempotencyKey: item.id, text: item.text, runningBatch: after,
        });
      } else {
        await api('turns', { ...item, afterBatch: how === 'auto' ? after : undefined });
      }
      change(id, (q) => ({
        items: q.items.filter((i) => i.id !== item.id),
        after: how === 'steer' ? after : item.id,
        paused: q.paused,
      }));
    } catch (e) {
      change(id, (q) => ({ ...q, paused: true, sending: false, error: (e as Error).message }));
    } finally {
      sending.current.delete(id);
    }
  }
  useEffect(() => {
    for (const [id, q] of Object.entries(queues)) {
      if (q.paused || q.sending) continue;
      const gate = queueGate(state, id, q.after);
      if (gate === 'pause') pause(id);
      if (gate === 'send' && !busy) {
        void deliver(q.items[0], 'auto');
        break;
      }
    }
  }, [queues, state, busy]);
  return {
    queue,
    deliver,
    pause: () => pause(gid),
    add: (item: QueuedTurn, after: string) => change(gid, (q) => ({
      ...q, after: q.after || after, items: [...q.items, item],
    })),
    remove: (id?: string) => change(gid, (q) => ({
      ...q, items: id ? q.items.filter((i) => i.id !== id) : [],
    })),
  };
}
