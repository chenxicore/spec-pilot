import { mergeStep } from './steps';
import { tr } from './i18n';
import { api, refreshSession, type State, type Turn, type Graph } from './index';
import type { Live } from '../../core-runtime/src/pool';

type Frame = { attempt?: string; planVersion?: number; id: string; graphId: string } & (
  | Live
  | { type: 'running'; graph: Graph; node: Turn; tree?: NonNullable<State['trees']>[number] }
  | { type: 'done' | 'failed' | 'cancelled' | 'mailbox' | 'sidebar' }
);
type Apply = (update: (old: State) => State) => void;

function patch(old: State, frame: Frame, seq: number): State {
  if (old.seq >= seq) return old;
  if (frame.type === 'running') {
    if (frame.node?.id !== frame.id || frame.graph?.id !== frame.graphId) return old;
    return {
      ...old,
      seq,
      trees: frame.tree
        ? [...(old.trees ?? []).filter((t) => t.id !== frame.tree?.id), frame.tree]
        : old.trees,
      graphs: [frame.graph, ...old.graphs.filter((g) => g.id !== frame.graphId)].sort(
        (a, b) => (b.pinned ?? 0) - (a.pinned ?? 0) || (b.updated ?? 0) - (a.updated ?? 0),
      ),
      nodes: old.nodes.some((n) => n.id === frame.id)
        ? old.nodes.map((n) => (n.id === frame.id ? frame.node : n))
        : [...old.nodes, frame.node],
    };
  }
  const nodes = old.nodes.map((node) => {
    if (node.id !== frame.id || node.graphId !== frame.graphId || node.status !== 'running') return node;
    if (frame.attempt && (frame.attempt !== node.attempt || frame.planVersion !== node.planVersion))
      return node;
    switch (frame.type) {
      case 'delta':
        return { ...node, reply: frame.replace ? frame.text : node.reply + frame.text };
      case 'tool':
      case 'progress': {
        const tools: string[] = JSON.parse(node.tools);
        mergeStep(tools, frame.text, frame.type === 'progress' && frame.replace, frame.stepId);
        return { ...node, tools: JSON.stringify(tools) };
      }
      case 'pending':
        return { ...node, pending: frame.pending ? JSON.stringify(frame.pending) : null };
      default:
        return node;
    }
  });
  return { ...old, seq, nodes };
}

// Serialize snapshots with incoming frames. Events arriving while a terminal
// refresh is in flight are applied only if not already in the returned state.
export function subscribe(set: Apply, ready: () => void, warn: (message: string) => void,
  unauthorized?: () => void) {
  let active = true,
    source: EventSource | undefined,
    opened = false,
    cursor = 0;
  const sync = async () => {
    if (!active) return;
    const snapshot = await api<State>('state', undefined, 'GET', unauthorized ? AbortSignal.timeout(15000) : undefined);
    if (!active) return;
    cursor = snapshot.seq;
    set(() => snapshot);
    ready();
  };
  const resume = async () => {
    if (active && unauthorized && source) await refreshSession();
    await sync();
  };
  let timer: ReturnType<typeof setTimeout>;
  let chain: Promise<void> = Promise.resolve();
  const fail = (error: Error & { status?: number }) => {
    if (!active) return;
    if (error.status === 401 && unauthorized) {
      stop();
      unauthorized();
    } else warn(error.message);
  };
  function watch() {
    if (!unauthorized || !active) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      source?.close();
      refresh();
    }, 35000);
  }
  function connect() {
    if (!active) return;
    const stream = new EventSource('/api/events?after=' + cursor);
    source = stream;
    if (unauthorized) stream.addEventListener('ping', watch);
    stream.onerror = () => {
      if (!active || stream !== source) return;
      warn(tr('disconnectedReconnecting'));
      // EventSource does not expose HTTP status. Probe the authenticated API
      // before retrying; leave normal transient reconnects to EventSource.
      if (unauthorized) chain = chain.then(sync).catch(fail);
    };
    stream.onopen = () => {
      if (!active || stream !== source) return;
      watch();
      warn('');
      if (opened) chain = chain.then(resume).catch(fail);
      opened = true;
    };
    stream.onmessage = (event) => {
      if (!active || stream !== source) return;
      watch();
      chain = chain
        .then(async () => {
          const seq = Number(event.lastEventId);
          if (!active || !Number.isSafeInteger(seq) || seq <= cursor) return;
          const frame: Frame = JSON.parse(event.data);
          if (frame.type === 'mailbox') {
            const update = await api<Pick<State, 'participants' | 'messages'>>(
              'tasks/' + encodeURIComponent(frame.graphId) + '/mailbox', undefined, 'GET', unauthorized ? AbortSignal.timeout(15000) : undefined,
            );
            if (!active) return;
            cursor = seq;
            set((old) =>
              old.seq >= seq
                ? old
                : {
                    ...old,
                    seq,
                    participants: [
                      ...(old.participants ?? []).filter((p) => p.graphId !== frame.graphId),
                      ...(update.participants ?? []),
                    ],
                    messages: [
                      ...(old.messages ?? []).filter((m) => m.graphId !== frame.graphId),
                      ...(update.messages ?? []),
                    ],
                  },
            );
            return;
          }
          if (['done', 'failed', 'cancelled', 'waiting_approval', 'sidebar'].includes(frame.type)) {
            await sync();
            return;
          }
          cursor = seq;
          set((old) => patch(old, frame, seq));
        })
        .catch(fail);
    };
  }
  function refresh() {
    if (!active) return;
    watch();
    chain = chain.then(resume).then(() => {
      if (!source || source.readyState === EventSource.CLOSED) {
        opened = false;
        connect();
      }
    }).catch(fail);
  }
  function foreground() {
    if (document.visibilityState === 'visible') refresh();
  }
  if (unauthorized) {
    document.addEventListener('visibilitychange', foreground);
    window.addEventListener('pageshow', foreground);
  }
  refresh();
  function stop() {
    active = false;
    clearTimeout(timer);
    source?.close();
    if (unauthorized) {
      document.removeEventListener('visibilitychange', foreground);
      window.removeEventListener('pageshow', foreground);
    }
  }
  return stop;
}
