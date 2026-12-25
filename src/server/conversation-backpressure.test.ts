// @vitest-environment node
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Express, Response } from 'express';
import { expect, it, vi } from 'vitest';
import type { ProjectService } from '../services/projectService';
import { registerConversationRoutes } from './conversation-routes';

it('pauses replay and heartbeats until drain and resumes exactly after the accepted frame', () => {
  vi.useFakeTimers();
  const root = mkdtempSync(join(tmpdir(), 'specpilot-sse-backpressure-'));
  const handlers = new Map<string, Function>();
  const app = { get: (path: string, handler: Function) => handlers.set(path, handler), post() {} } as unknown as Express;
  const service = { agentProcessRoot: () => root, isCurrentRuntime: () => true, get: () => ({}), revisions: () => [], settingsForProject: () => ({ agentProfiles: [] }) } as unknown as ProjectService;
  const runs = registerConversationRoutes(app, service);
  const response = new EventEmitter() as EventEmitter & Partial<Response>;
  response.status = () => response as Response; response.set = () => response as Response; response.flushHeaders = vi.fn();
  response.write = vi.fn().mockReturnValueOnce(false).mockReturnValue(true); response.end = vi.fn() as Response['end'];
  try {
    const run = runs.store.create({ projectId: 'project', message: 'msg', clientRequestId: 'request-backpressure', mode: 'discussion' });
    runs.store.update(run.id, { status: 'running' });
    runs.store.append(run.id, { type: 'delta', text: 'first', replace: true });
    runs.store.append(run.id, { type: 'delta', text: 'first second', replace: true });
    const read = vi.spyOn(runs.store, 'readEvents');
    handlers.get('/api/conversation/runs/:id/events')!({ params: { id: run.id }, query: {}, header: () => undefined }, response);
    expect(response.write).toHaveBeenCalledTimes(1);
    const initialReads = read.mock.calls.length;
    vi.advanceTimersByTime(12_000);
    expect(response.write).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(initialReads);
    response.emit('drain');
    const frames = vi.mocked(response.write).mock.calls.map(([frame]) => String(frame)).filter(frame => frame.startsWith('id:'));
    expect(frames.map(frame => JSON.parse(frame.split('data: ')[1]))).toEqual([
      expect.objectContaining({ sequence: 1, text: 'first', replace: false }),
      expect.objectContaining({ sequence: 2, text: ' second', replace: false })
    ]);
    expect(response.listenerCount('drain')).toBe(0);
    runs.store.update(run.id, { status: 'failed', error: { code: 'FIXTURE_END', message: 'done' } });
    vi.advanceTimersByTime(200);
    expect(response.end).toHaveBeenCalledTimes(1);
    expect(response.listenerCount('close')).toBe(0);
  } finally { response.emit('close'); runs.close(); vi.useRealTimers(); rmSync(root, { recursive: true, force: true }); }
});
