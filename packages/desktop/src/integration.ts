import { tr } from '../../ui/src/i18n';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import type { Notice } from './index';

export async function openEditor(
  path: string,
  launch = async (command: string, args: string[]) => {
    await promisify(execFile)(command, args, { timeout: 8000 });
  },
  platform = process.platform,
  preferred = 'auto',
) {
  for (const [app, command] of [
    ['Antigravity', 'antigravity'],
    ['Cursor', 'cursor'],
    ['Visual Studio Code', 'code'],
  ]) {
    if (preferred !== 'auto' && preferred !== command) continue;
    // Finder-launched apps do not generally inherit shell PATH.
    if (platform === 'darwin') {
      try {
        await launch('/usr/bin/open', ['-a', app, path]);
        return;
      } catch {}
    }
    try {
      await launch(command, ['--new-window', path]);
      return;
    } catch {}
  }
  throw Error(tr('installAntigravityCursorOrVSCode'));
}

type Snapshot = { seq: number; nodes: { status: string; graphId: string; pending: string | null }[] };
export async function observe(
  options: {
    state: () => Promise<Snapshot>;
    connect: (after: number) => Promise<Response>;
    stopped: () => boolean;
    badge: (running: number, pending: number) => void;
    notify: (notice: Notice) => void;
    visual?: (id: string, workspaceId: string, path: string) => void;
    offline: () => void;
  },
  retry = 500,
) {
  const running = new Set<string>(),
    pending = new Set<string>();
  let cursor: number | undefined;
  let backoff = retry;
  while (!options.stopped()) {
    try {
      if (cursor === undefined) {
        const state = await options.state();
        for (const node of state.nodes)
          if (node.status === 'running') {
            running.add(node.graphId);
            if (node.pending) pending.add(node.graphId);
          }
        cursor = state.seq;
      }
      const stream = await options.connect(cursor);
      if (!stream.ok || !stream.body) {
        await stream.body?.cancel();
        throw Error(tr('sseDisconnected'));
      }
      options.badge(running.size, pending.size);
      let id = cursor;
      for await (const line of createInterface({
        input: Readable.fromWeb(stream.body as Parameters<typeof Readable.fromWeb>[0]),
      })) {
        if (line.startsWith('id: ')) id = Number(line.slice(4));
        if (!line.startsWith('data: ') || !Number.isSafeInteger(id) || id <= cursor) continue;
        const { graphId, type, pending: item, id: node, workspaceId, path } = JSON.parse(line.slice(6));
        cursor = id;
        backoff = retry;
        if (type === 'visual') {
          options.visual?.(node, workspaceId, path);
          continue;
        }
        if (type === 'waiting_approval') {
          running.delete(graphId);
          pending.add(graphId);
          options.notify({ graphId, title: 'SpecPilot', body: tr('taskAwaitingConfirmation') });
        } else if (type === 'running') running.add(graphId);
        else if (type === 'pending') {
          if (item) pending.add(graphId);
          else pending.delete(graphId);
        } else if (['done', 'failed', 'cancelled'].includes(type)) {
          running.delete(graphId);
          pending.delete(graphId);
        } else continue;
        if (item || type === 'done' || type === 'failed')
          options.notify({
            title: 'SpecPilot',
            graphId,
            body: item
              ? item.kind === 'question'
                ? tr('agentWaitingForYourReply')
                : tr('toolAwaitingApproval')
              : type === 'done'
                ? tr('taskCompleted')
                : tr('taskInterrupted'),
          });
        options.badge(running.size, pending.size);
      }
    } catch {
      /* Network errors and EOF both resume after the last delivered ID. */
    }
    if (options.stopped()) return;
    options.offline();
    await delay(backoff);
    backoff = Math.min(8000, backoff * 2);
  }
}
