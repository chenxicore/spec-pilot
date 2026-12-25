import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentState } from '../domain/project/types';
import { emptyState, StateStore } from './stateStore';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'specpilot-progress-store-')); roots.push(root);
  const file = join(root, 'state.json');
  const store = new StateStore(file);
  const state = emptyState();
  const agent: AgentState = {
    projectId: 'project', tasks: [{ id: 'task', title: 'Implement', agent: 'test', status: 'running', progress: 30, detail: 'running', startedAt: '2026-11-05T01:00:00Z', executionStage: 'implementation', lastHeartbeatAt: '2026-11-05T01:00:00Z',
      process: { pid: 1234, runToken: 'run-token', command: 'provider', cwd: root, startedAt: '2026-11-05T01:00:00Z', status: 'running', logOffset: 1 },
      prototypeArtifact: { kind: 'html', entryPath: 'index.html', files: [{ path: 'index.html', mimeType: 'text/html', content: 'LARGE_ARTIFACT'.repeat(10_000) }], generatedAt: 'now' }
    }], timeline: [], logs: ['base log'], logOffset: 0, tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: 'baseline', checkedAt: 'now', canRollback: true }
  };
  state.agents.project = structuredClone(agent);
  state.agentCheckpoints.project = [structuredClone(agent)];
  store.write(state);
  const token = store.claimWriter();
  const progress = (text = 'live log') => {
    const next = structuredClone(agent); next.logs.push(text);
    next.tasks[0].lastHeartbeatAt = '2026-11-05T01:00:10Z'; next.tasks[0].lastActivityAt = '2026-11-05T01:00:09Z';
    next.tasks[0].process!.logOffset = 20;
    return next;
  };
  const recordFile = () => join(`${file}.runtime`, readdirSync(`${file}.runtime`).find(name => name.endsWith('.json'))!);
  return { store, state, file, token, progress, recordFile };
}

describe('snapshot-bound Agent progress persistence', () => {
  it('writes small observations without rewriting checkpoint/artifact data and restores the matching run', () => {
    const { store, state, file, token, progress, recordFile } = fixture();
    const before = readFileSync(file); const backup = readFileSync(`${file}.bak`);
    store.writeAgentProgress(progress(), token);
    expect(readFileSync(file)).toEqual(before);
    expect(readFileSync(`${file}.bak`)).toEqual(backup);
    const serialized = readFileSync(recordFile(), 'utf8');
    expect(serialized.length).toBeLessThan(2000);
    expect(serialized).not.toMatch(/LARGE_ARTIFACT|prototypeArtifact|rollback|validations/);
    const restored = new StateStore(file).read();
    expect(restored.agents.project.logs).toEqual(['base log', 'live log']);
    expect(restored.agents.project.tasks[0]).toMatchObject({ status: 'running', progress: 30, lastHeartbeatAt: '2026-11-05T01:00:10Z', process: { pid: 1234, runToken: 'run-token', logOffset: 20 } });
    expect(restored.agentCheckpoints).toEqual(state.agentCheckpoints);
  });

  it.each(['terminal', 'rollback', 'same-content'] as const)('invalidates prior observations after a full %s save', mode => {
    const { store, state, file, token, progress } = fixture();
    store.writeAgentProgress(progress('old run log'), token);
    if (mode === 'terminal') state.agents.project.tasks[0].status = 'cancelled';
    if (mode === 'rollback') state.settings.modelName = 'restored-model';
    store.write(state);
    const restored = new StateStore(file).read();
    expect(restored.agents.project.logs).toEqual(['base log']);
    expect(restored.agents.project.tasks[0].process!.logOffset).toBe(1);
    expect(restored.agents.project.tasks[0].status).toBe(mode === 'terminal' ? 'cancelled' : 'running');
  });

  it('recovers the last valid progress backup and tolerates loss of optional progress', () => {
    const { store, file, token, progress, recordFile } = fixture();
    store.writeAgentProgress(progress('first log'), token);
    store.writeAgentProgress(progress('second log'), token);
    writeFileSync(recordFile(), '{broken');
    expect(new StateStore(file).read().agents.project.logs).toEqual(['base log', 'first log']);
    writeFileSync(`${recordFile()}.bak`, '{also broken');
    expect(new StateStore(file).read().agents.project.logs).toEqual(['base log']);
  });

  it('rejects a stale writer without touching the current progress record', () => {
    const { store, file, token, progress, recordFile } = fixture();
    store.writeAgentProgress(progress(), token);
    const before = readFileSync(recordFile());
    new StateStore(file).claimWriter();
    expect(() => store.writeAgentProgress(progress('stale'), token)).toThrow('运行进度写入者已变更');
    expect(readFileSync(recordFile())).toEqual(before);
  });

  it.each(['status', 'task', 'process'] as const)('does not apply an injected or mismatched %s patch', mode => {
    const { store, file, token, progress, recordFile } = fixture();
    store.writeAgentProgress(progress(), token);
    const record = JSON.parse(readFileSync(recordFile(), 'utf8'));
    if (mode === 'status') record.tasks[0].status = 'done';
    if (mode === 'task') record.tasks[0].id = 'other-task';
    if (mode === 'process') record.tasks[0].processRunToken = 'other-run';
    writeFileSync(recordFile(), JSON.stringify(record)); writeFileSync(`${recordFile()}.bak`, '{}');
    const restored = new StateStore(file).read();
    expect(restored.agents.project.logs).toEqual(['base log']);
    expect(restored.agents.project.tasks[0].status).toBe('running');
  });

  it('removes only the selected project records and interrupted temporary files', () => {
    const { store, file, token, progress, recordFile } = fixture();
    store.writeAgentProgress(progress(), token);
    const record = recordFile();
    writeFileSync(`${record}.interrupted.tmp`, 'partial progress');
    writeFileSync(join(`${file}.runtime`, 'other-project.json'), '{}');
    store.removeAgentProgress('project', token);
    expect(readdirSync(`${file}.runtime`)).toEqual(['other-project.json']);
  });

  it('keeps main-state backup recovery independent of optional progress records', () => {
    const { store, state, file, token, progress } = fixture();
    store.writeAgentProgress(progress('old'), token);
    state.settings.modelName = 'new snapshot'; store.write(state);
    writeFileSync(file, '{broken');
    const restoredStore = new StateStore(file); const restored = restoredStore.read();
    expect(restored.settings.modelName).not.toBe('new snapshot');
    expect(restored.agents.project.logs).toEqual(['base log']);
    const newToken = restoredStore.claimWriter(); restoredStore.writeAgentProgress(progress('after recovery'), newToken);
    expect(new StateStore(file).read().agents.project.logs).toEqual(['base log', 'after recovery']);
  });
});
