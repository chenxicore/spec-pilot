// @vitest-environment node
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentState, Project, PrototypeArtifact } from '../domain/project/types';
import { ProjectService } from '../services/projectService';
import { decodeStateArtifacts, encodeStateArtifacts } from './state-artifact-codec';
import { CURRENT_STATE_SCHEMA_VERSION, emptyState, StateStore } from './stateStore';

const roots: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });
const time = '2026-11-05T08:00:00Z';
function artifact(version = 1): PrototypeArtifact {
  return { kind: 'html', entryPath: 'index.html', files: [
    { path: 'index.html', mimeType: 'text/html', content: `<h1>版本${version} · 保留原文\n</h1>${'CONTENT'.repeat(10_000)}` },
    { path: 'icon.bin', mimeType: 'application/octet-stream', encoding: 'base64', content: 'AP+A' }
  ], interactions: [], generatedAt: time };
}
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'specpilot-artifact-dedup-')); roots.push(root);
  const file = join(root, 'state.json');
  const state = emptyState();
  const agent: AgentState = { projectId: 'p', tasks: Array.from({ length: 5 }, (_, i) => ({ id: `task-${i}`, title: 'Task', agent: 'test', status: 'done', progress: 100, detail: 'preserved', materialSnapshots: undefined, prototypeArtifact: artifact() })),
    timeline: [], logs: ['preserved'], logOffset: 0, tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: 'v1', checkedAt: time, canRollback: true } };
  state.agents.p = agent;
  state.agentCheckpoints.p = Array.from({ length: 3 }, () => structuredClone(agent));
  state.agentCheckpoints.p[0].tasks[0].prototypeArtifact = artifact(2);
  state.deliverables.p = [{ id: 'prototype', title: '原型', lines: ['正文'], artifact: artifact(), version: 1, status: 'draft' }];
  state.deliverableHistory.p = { prototype: [{ ...state.deliverables.p[0], artifact: artifact(2), version: 2 }] };
  return { root, file, state, store: new StateStore(file, { format: "snapshot" }) };
}

describe('content-addressed prototypes in self-contained snapshots', () => {
  it('stores each exact version once across tasks, checkpoints and deliverable history without changing the caller', () => {
    const { state, file, store } = fixture(); const before = JSON.stringify(state);
    store.write(state);
    const text = readFileSync(file, 'utf8'); const disk = JSON.parse(text);
    expect(Object.keys(disk.prototypeArtifactPool)).toHaveLength(2);
    expect(disk.agents.p.tasks[0].prototypeArtifact).toEqual({ $prototypeArtifact: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(text.length).toBeLessThan(before.length / 5);
    expect(decodeStateArtifacts(disk)).toEqual(JSON.parse(before));
    expect(JSON.stringify(state)).toBe(before);
    expect(new StateStore(file, { format: "snapshot" }).read().agentCheckpoints).toEqual(state.agentCheckpoints);
    expect(new StateStore(file, { format: "snapshot" }).read().deliverableHistory).toEqual(state.deliverableHistory);
  });

  it('hydrates independently mutable task, version and checkpoint artifacts', () => {
    const { state, file, store } = fixture(); store.write(state);
    const loaded = new StateStore(file, { format: "snapshot" }).read();
    loaded.agents.p.tasks[0].prototypeArtifact!.files[0].content = 'edited';
    expect(loaded.agents.p.tasks[1].prototypeArtifact).toEqual(artifact());
    expect(loaded.agentCheckpoints.p[1].tasks[0].prototypeArtifact).toEqual(artifact());
    expect(loaded.deliverables.p[0].artifact).toEqual(artifact());
    expect(loaded.agentCheckpoints.p[0].tasks[0].prototypeArtifact).toEqual(artifact(2));
  });

  it('migrates v1 once, keeps an exact original backup, and retains all artifact bytes and identities', () => {
    const { state, file } = fixture();
    const legacy = `${JSON.stringify({ ...state, schemaVersion: 1 }, null, 2)}\n`; writeFileSync(file, legacy);
    const store = new StateStore(file, { format: "snapshot" }); const loaded = store.read();
    expect(loaded.agents).toEqual(state.agents);
    expect(loaded.agentCheckpoints).toEqual(state.agentCheckpoints);
    expect(loaded.deliverables).toEqual(state.deliverables);
    expect(loaded.schemaVersion).toBe(CURRENT_STATE_SCHEMA_VERSION);
    expect(store.health().migratedFromVersion).toBe(1);
    expect(readFileSync(`${file}.pre-v${CURRENT_STATE_SCHEMA_VERSION}.bak`, 'utf8')).toBe(legacy);
    const primary = readFileSync(file, 'utf8'); new StateStore(file, { format: "snapshot" }).read();
    expect(readFileSync(file, 'utf8')).toBe(primary);
    expect(readFileSync(`${file}.pre-v${CURRENT_STATE_SCHEMA_VERSION}.bak`, 'utf8')).toBe(legacy);
  });

  it.each(['hash', 'missing-reference', 'extra-reference-field', 'missing-pool'] as const)('recovers a self-contained backup after %s corruption', failure => {
    const { state, file, store } = fixture(); store.write(state);
    state.settings.modelName = 'next'; store.write(state);
    const disk = JSON.parse(readFileSync(file, 'utf8'));
    const hash = Object.keys(disk.prototypeArtifactPool)[0];
    if (failure === 'hash') disk.prototypeArtifactPool[hash].files[0].content = 'corrupt';
    if (failure === 'missing-reference') disk.agents.p.tasks[0].prototypeArtifact.$prototypeArtifact = '0'.repeat(64);
    if (failure === 'extra-reference-field') disk.agents.p.tasks[0].prototypeArtifact.status = 'approved';
    if (failure === 'missing-pool') delete disk.prototypeArtifactPool;
    writeFileSync(file, JSON.stringify(disk));
    const recoveredStore = new StateStore(file, { format: "snapshot" }); const restored = recoveredStore.read();
    expect(recoveredStore.health().status).toBe('recovered');
    expect(restored.settings.modelName).not.toBe('next');
    expect(restored.agents.p.tasks[0].prototypeArtifact).toEqual(artifact());
    expect(restored.agentCheckpoints).toEqual(state.agentCheckpoints);
    expect(readdirSync(join(file, '..')).some(name => name.includes('.corrupt-'))).toBe(true);
  });

  it('leaves an unreadable referenced snapshot untouched when no valid backup exists', () => {
    const { file, state } = fixture(); const disk = encodeStateArtifacts(state);
    disk.prototypeArtifactPool = {}; const text = JSON.stringify(disk); writeFileSync(file, text);
    expect(() => new StateStore(file, { format: "snapshot" }).read()).toThrow('原型引用');
    expect(readFileSync(file, 'utf8')).toBe(text);
  });

  it('rebuilds the pool from retained versions rather than accumulating unused artifacts', () => {
    const { state, store, file } = fixture(); store.write(state);
    delete state.agentCheckpoints.p; delete state.deliverableHistory.p;
    store.write(state);
    expect(Object.keys(JSON.parse(readFileSync(file, 'utf8')).prototypeArtifactPool)).toHaveLength(1);
    const restored = new StateStore(file, { format: "snapshot" }).read();
    expect(restored.agents.p.tasks[0].prototypeArtifact).toEqual(artifact());
    expect(restored.deliverables.p[0].artifact).toEqual(artifact());
  });

  it('preserves non-artifact user metadata and rejects accidentally saving unresolved references', () => {
    const input = { schemaVersion: 2, memo: { $prototypeArtifact: 'user-content' }, deliverables: { p: [{ artifact: artifact() }] } };
    expect(decodeStateArtifacts(encodeStateArtifacts(input))).toEqual(input);
    expect(() => encodeStateArtifacts({ artifact: { $prototypeArtifact: '0'.repeat(64) } })).toThrow('尚未展开');
  });

  it('exports a portable project after reload, imports without storage references, and rolls back the exact retained version', () => {
    const { state, file, store, root } = fixture();
    vi.stubEnv('SPECPILOT_PROJECT_WORKSPACE_DIR', join(root, 'workspaces'));
    vi.stubEnv('SPECPILOT_MATERIAL_DIR', join(root, 'materials'));
    const project: Project = { id: 'p', name: '保留版本', type: '网站', summary: '保留版本', scope: [], missing: [], materials: [], createdAt: time,
      analysis: { projectKind: 'website', projectType: '网站', summary: '保留版本', coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, source: { providerId: 'test', providerName: 'Test', createdAt: time } } };
    state.projects = [project]; store.write(state);
    const service = new ProjectService(new StateStore(file, { format: "snapshot" }));
    const backup = service.backupProject('p')!;
    expect(JSON.stringify(backup)).not.toContain('$prototypeArtifact');
    expect(backup.agentCheckpoints[0].tasks[0].prototypeArtifact).toEqual(artifact(2));
    const imported = service.importProjectBackup(JSON.parse(JSON.stringify(backup)));
    service.rollbackAgentState(imported.id);
    const reloaded = new StateStore(file, { format: "snapshot" }).read();
    expect(reloaded.agents[imported.id].tasks[0].prototypeArtifact).toEqual(artifact(2));
    expect(reloaded.agents.p.tasks[0].prototypeArtifact).toEqual(artifact());
    expect(Object.keys(JSON.parse(readFileSync(file, 'utf8')).prototypeArtifactPool)).toHaveLength(2);
  });
});
