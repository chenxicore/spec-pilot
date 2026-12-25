import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentState, Project } from '../domain/project/types';
import { StateStore, emptyState } from './stateStore';
import { StateRepository } from './state-repository';
import { encodeStateArtifacts } from './state-artifact-codec';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'specpilot-repository-')); roots.push(root);
  const file = join(root, 'state.json'); const store = new StateStore(file); const state = emptyState();
  state.projects = ['a', 'b'].map(id => ({ id, name: id, materials: [] } as unknown as Project));
  for (const id of ['a', 'b']) state.agents[id] = {
    projectId: id, tasks: [{ id: 'task', status: 'running', startedAt: 'now', title: 'work', agent: 'test', detail: 'running', progress: 1,
      process: { pid: 1234, runToken: 'token', command: 'test', cwd: root, status: 'running', startedAt: 'now', logOffset: 0 },
      prototypeArtifact: { kind: 'html', entryPath: 'index.html', generatedAt: 'now', files: [{ path: 'index.html', mimeType: 'text/html', content: 'same artifact'.repeat(1000) }] }
    }], logs: ['base'], logOffset: 0, timeline: [], tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: 'v1', checkedAt: 'now', canRollback: true }
  } as AgentState;
  state.agentCheckpoints.a = [structuredClone(state.agents.a)];
  store.write(state); store.claimWriter();
  return { root, file, store, state, manifest: () => JSON.parse(readFileSync(file, 'utf8')) };
}

describe('scoped project/run/artifact repository', () => {
  it('shares artifacts across projects and checkpoints while hydrating independent values', () => {
    const { file, state } = setup();
    expect(readdirSync(`${file}.objects/artifacts`)).toHaveLength(1);
    const loaded = new StateRepository(file).read(JSON.parse(readFileSync(file, 'utf8')));
    expect(loaded).toEqual(state);
    loaded.agents.a.tasks[0].prototypeArtifact!.files[0].content = 'edited';
    expect(loaded.agentCheckpoints.a[0].tasks[0].prototypeArtifact!.files[0].content).toContain('same artifact');
    expect(loaded.agents.b.tasks[0].prototypeArtifact!.files[0].content).toContain('same artifact');
  });

  it('commits one project without serializing another project payload or globals', () => {
    const { file, state, store, manifest } = setup(); const before = manifest();
    Object.defineProperty(state.agents.b.tasks[0], 'prototypeArtifact', { enumerable: true, get() { throw new Error('unrelated project serialized'); } });
    Object.defineProperty(state.settings, 'modelName', { enumerable: true, get() { throw new Error('globals serialized'); } });
    state.projects[0].name = 'renamed'; store.writeProject(state, 'a');
    const after = manifest();
    expect(after.collections.agents.b).toBe(before.collections.agents.b);
    expect(after.globals).toBe(before.globals);
    expect(store.repositoryWriteStats()).toMatchObject({ projectIds: ['a'], artifactsWritten: 0, recordsWritten: 1 });
    expect(new StateStore(file).read().projects[0].name).toBe('renamed');
  });

  it('saves global settings without serializing projects or invalidating their live observations', () => {
    const { file, state, store, manifest } = setup(); const before = manifest();
    const progress = structuredClone(state.agents.a); progress.logs.push('live'); store.writeAgentProgress(progress, store.claimWriter());
    Object.defineProperty(state.agents.b.tasks[0], 'prototypeArtifact', { enumerable: true, get() { throw new Error('project payload serialized'); } });
    state.settings.modelName = 'new model'; store.write(state, { projectIds: [], globals: true });
    expect(manifest().projects).toEqual(before.projects); expect(manifest().collections).toEqual(before.collections);
    const loaded = new StateStore(file).read(); expect(loaded.settings.modelName).toBe('new model'); expect(loaded.agents.a.logs).toEqual(['base', 'live']);
  });

  it('ignores unrelated project creation or deletion until that project commits', () => {
    const { file, state, store } = setup();
    state.projects = [state.projects[0], { id: 'c', name: 'uncommitted', materials: [] } as unknown as Project];
    store.writeProject(state, 'a');
    expect(new StateStore(file).read().projects.map(project => project.id)).toEqual(['a', 'b']);
    store.writeProject(state, 'c');
    expect(new StateStore(file).read().projects.map(project => project.id)).toEqual(['a', 'c', 'b']);
    store.writeProject(state, 'b');
    expect(new StateStore(file).read().projects.map(project => project.id)).toEqual(['a', 'c']);
  });

  it('deduplicates repeated long text across tasks/checkpoints and preserves exact text on reload', () => {
    const { file, store, state } = setup(); const text = 'historical complete diagnostic '.repeat(1500);
    state.agents.a.tasks[0].detail = text; state.agents.b.tasks[0].detail = text;
    state.agentCheckpoints.a[0].tasks[0].detail = text; store.write(state);
    expect(store.repositoryWriteStats()?.blobsWritten).toBe(1);
    expect(readdirSync(`${file}.objects/blobs`)).toHaveLength(1);
    const loaded = new StateStore(file).read();
    expect(loaded.agents.a.tasks[0].detail).toBe(text); expect(loaded.agentCheckpoints.a[0].tasks[0].detail).toBe(text);
    state.agents.a.tasks[0].progress = 70; store.writeProject(state, 'a');
    expect(store.repositoryWriteStats()?.blobsWritten).toBe(0);
    expect(store.repositoryWriteStats()!.bytesWritten).toBeLessThan(text.length / 4);
  });

  it('recovers the previous root when a newly referenced long-text blob is corrupt', () => {
    const { file, state, store } = setup();
    state.agents.a.tasks[0].detail = 'long diagnostic '.repeat(2000); store.writeProject(state, 'a');
    const blob = readdirSync(`${file}.objects/blobs`)[0]; writeFileSync(join(`${file}.objects/blobs`, blob), 'corrupt');
    const restored = new StateStore(file); expect(restored.read().agents.a.tasks[0].detail).toBe('running');
    expect(restored.health().status).toBe('recovered');
  });

  it('retains another project live progress, but invalidates observations when its own baseline commits', () => {
    const { file, state, store } = setup();
    const progress = structuredClone(state.agents.a); progress.logs.push('live');
    const token = store.claimWriter(); store.writeAgentProgress(progress, token);
    state.projects[1].name = 'other'; store.writeProject(state, 'b');
    expect(new StateStore(file).read().agents.a.logs).toEqual(['base', 'live']);
    store.writeProject(state, 'a');
    expect(new StateStore(file).read().agents.a.logs).toEqual(['base']);
  });

  it('keeps the last root usable when preparing a transaction fails', () => {
    const { file, state, store } = setup(); const before = readFileSync(file);
    state.projects[0].name = 'orphan record';
    Object.defineProperty(state.agents.a, 'logs', { enumerable: true, get() { throw new Error('interrupted'); } });
    expect(() => store.writeProject(state, 'a')).toThrow('interrupted');
    expect(readFileSync(file)).toEqual(before);
    expect(new StateStore(file).read().projects[0].name).toBe('a');
  });

  it('collects unreachable content-addressed objects while retaining current and backup roots', () => {
    const { file, store } = setup();
    const orphan = 'f'.repeat(64);
    writeFileSync(join(`${file}.objects/records`, `${orphan}.json`), '{}');
    expect(existsSync(join(`${file}.objects/records`, `${orphan}.json`))).toBe(true);
    const stats = store.collectRepositoryGarbage();
    expect(stats).toMatchObject({ removed: 1 });
    expect(existsSync(join(`${file}.objects/records`, `${orphan}.json`))).toBe(false);
    expect(new StateStore(file).read().projects.map(project => project.id)).toEqual(['a', 'b']);
  });

  it('hydrates a single project slice without decoding an unrelated project', () => {
    const { file, manifest } = setup();
    const root = manifest();
    const unrelated = root.projects.b;
    writeFileSync(join(`${file}.objects/records`, `${unrelated}.json`), 'corrupt');
    const slice = new StateRepository(file).readProject(root, 'a');
    expect(slice?.project.id).toBe('a');
    expect(slice?.collections.agents).toBeDefined();
    expect(() => new StateRepository(file).readProject(root, 'b')).toThrow(/哈希不匹配/);
  });

  it.each(['manifest', 'record', 'index'])('does not sweep any objects when a reachable %s is corrupt', kind => {
    const { file, store, manifest } = setup();
    const orphan = join(`${file}.objects/records`, `${'f'.repeat(64)}.json`);
    writeFileSync(orphan, '{}');
    if (kind === 'manifest') writeFileSync(`${file}.bak`, '{truncated');
    if (kind === 'record') writeFileSync(join(`${file}.objects/records`, `${manifest().collections.agents.a}.json`), '{truncated');
    if (kind === 'index') writeFileSync(`${file}.bak`, JSON.stringify({ ...manifest(), collections: {} }));
    const before = Object.fromEntries(['records', 'artifacts', 'blobs'].map(directory => [directory,
      existsSync(`${file}.objects/${directory}`) ? readdirSync(`${file}.objects/${directory}`) : []]));
    expect(() => store.collectRepositoryGarbage()).toThrow();
    for (const [directory, files] of Object.entries(before)) {
      expect(existsSync(`${file}.objects/${directory}`) ? readdirSync(`${file}.objects/${directory}`) : []).toEqual(files);
    }
    expect(existsSync(orphan)).toBe(true);
  });

  it('holds the state transaction lock throughout garbage collection', () => {
    const { file, store } = setup();
    const collect = StateRepository.prototype.collectGarbage;
    const spy = vi.spyOn(StateRepository.prototype, 'collectGarbage').mockImplementation(function (this: StateRepository, sources) {
      expect(existsSync(`${file}.lock`)).toBe(true);
      return collect.call(this, sources);
    });
    try { store.collectRepositoryGarbage(); }
    finally { spy.mockRestore(); }
    expect(existsSync(`${file}.lock`)).toBe(false);
  });

  it('blocks garbage collection by a replaced writer before deleting objects', () => {
    const { file, store } = setup();
    const orphan = join(`${file}.objects/records`, `${'f'.repeat(64)}.json`);
    writeFileSync(orphan, '{}');
    new StateStore(file).claimWriter();
    expect(() => store.collectRepositoryGarbage()).toThrow('仓储清理需要当前状态写入者');
    expect(existsSync(orphan)).toBe(true);
    expect(existsSync(`${file}.lock`)).toBe(false);
  });

  it('supports lazy startup hydration without decoding unrelated project records', () => {
    const { file, manifest } = setup();
    const root = manifest();
    const unrelatedProject = root.projects.b;
    const unrelatedAgent = root.collections.agents.b;
    writeFileSync(join(`${file}.objects/records`, `${unrelatedProject}.json`), 'corrupt');
    writeFileSync(join(`${file}.objects/records`, `${unrelatedAgent}.json`), 'corrupt');
    const store = new StateStore(file);
    expect(store.supportsLazyRead()).toBe(true);
    const loaded = store.read({ lazy: true });
    expect(loaded.projects.length).toBe(2);
    expect(loaded.projects[0].id).toBe('a');
    loaded.projects[0].name = 'changed in place';
    expect(loaded.projects[0].name).toBe('changed in place');
    expect(loaded.agents.a.tasks[0].title).toBe('work');
    expect(() => loaded.projects[1].id).toThrow(/哈希不匹配/);
    expect(() => loaded.agents.b.tasks).toThrow(/哈希不匹配/);
  });

  it('keeps unrelated prototype generation jobs lazy during startup', () => {
    const { file, state, manifest } = setup();
    state.prototypeGenerationJobs = {
      job_a: { id: 'job_a', projectId: 'a', status: 'completed', phase: 'completed', startedAt: 'now', updatedAt: 'now', input: {} },
      job_b: { id: 'job_b', projectId: 'b', status: 'completed', phase: 'completed', startedAt: 'now', updatedAt: 'now', input: {} }
    };
    const store = new StateStore(file);
    store.write(state);
    const root = manifest();
    const unrelated = root.generationJobs.job_b.hash;
    writeFileSync(join(`${file}.objects/records`, `${unrelated}.json`), 'corrupt');
    const loaded = new StateStore(file).read({ lazy: true });
    expect(loaded.prototypeGenerationJobs.job_a.id).toBe('job_a');
    expect(() => loaded.prototypeGenerationJobs.job_b.id).toThrow(/哈希不匹配/);
  });

  it('persists lazy job additions, replacements and deletions without decoding another project', () => {
    const { file, state, store, manifest } = setup();
    const job = (id: string, projectId: string) => ({ id, projectId, status: 'completed' as const, phase: 'completed' as const, startedAt: 'now', updatedAt: 'now', input: {} });
    state.prototypeGenerationJobs = { old_a: job('old_a', 'a'), job_b: job('job_b', 'b') };
    store.write(state);
    const original = manifest();
    writeFileSync(join(`${file}.objects/records`, `${original.generationJobs.job_b.hash}.json`), 'corrupt');
    const lazyStore = new StateStore(file);
    const lazy = lazyStore.read({ lazy: true });
    delete lazy.prototypeGenerationJobs.old_a;
    lazy.prototypeGenerationJobs.new_a = job('new_a', 'a');
    lazyStore.writeProject(lazy, 'a');
    expect(manifest().generationJobs.old_a).toBeUndefined();
    expect(manifest().generationJobs.job_b).toEqual(original.generationJobs.job_b);
    expect(new StateRepository(file).readProject(manifest(), 'a')!.generationJobs).toEqual({ new_a: job('new_a', 'a') });
    lazy.prototypeGenerationJobs.new_a = { ...job('new_a', 'a'), updatedAt: 'later' };
    lazyStore.writeProject(lazy, 'a');
    expect(new StateRepository(file).readProject(manifest(), 'a')!.generationJobs.new_a.updatedAt).toBe('later');
    delete lazy.prototypeGenerationJobs.new_a;
    lazyStore.writeProject(lazy, 'a');
    expect(manifest().generationJobs.new_a).toBeUndefined();
    expect(manifest().generationJobs.job_b).toEqual(original.generationJobs.job_b);
  });

  it('uses live job ownership after an in-place change', () => {
    const { file, state, store, manifest } = setup();
    state.prototypeGenerationJobs.job = { id: 'job', projectId: 'a', status: 'completed', phase: 'completed', startedAt: 'now', updatedAt: 'now', input: {} };
    store.write(state);
    const lazyStore = new StateStore(file);
    const lazy = lazyStore.read({ lazy: true });
    lazy.prototypeGenerationJobs.job.projectId = 'b';
    lazyStore.write(lazy, { projectIds: ['a', 'b'] });
    expect(manifest().generationJobs.job.projectId).toBe('b');
    expect(new StateStore(file).read().prototypeGenerationJobs.job.projectId).toBe('b');
  });

  it('rejects a lazy job whose identity differs from its manifest key', () => {
    const { file, state, store, manifest } = setup();
    state.prototypeGenerationJobs.job = { id: 'job', projectId: 'a', status: 'completed', phase: 'completed', startedAt: 'now', updatedAt: 'now', input: {} };
    store.write(state);
    const root = manifest();
    root.generationJobs.alias = root.generationJobs.job;
    const lazy = new StateRepository(file).readLazy(root);
    expect(() => lazy.prototypeGenerationJobs.alias).toThrow('仓储运行记录归属不匹配');
  });

  it.each(['record', 'artifact'] as const)('recovers the previous root after a corrupt newly referenced %s', kind => {
    const { file, store, state, manifest } = setup();
    state.agents.a.tasks[0].prototypeArtifact!.files[0].content = 'new artifact'; store.writeProject(state, 'a');
    const root = manifest(); const record = root.collections.agents.a;
    const digest = kind === 'record' ? record : JSON.parse(readFileSync(join(`${file}.objects/records`, `${record}.json`), 'utf8')).value.tasks[0].prototypeArtifact.$prototypeArtifact;
    writeFileSync(join(`${file}.objects/${kind === 'record' ? 'records' : 'artifacts'}`, `${digest}.json`), 'corrupt');
    const restored = new StateStore(file); const loaded = restored.read();
    expect(restored.health().status).toBe('recovered');
    expect(loaded.agents.a.tasks[0].prototypeArtifact!.files[0].content).toContain('same artifact');
  });

  it('migrates v2 once with a standalone rollback snapshot and exact portable content', () => {
    const { file, state } = setup(); const v2 = JSON.stringify(encodeStateArtifacts({ ...state, schemaVersion: 2 }));
    writeFileSync(file, v2); writeFileSync(`${file}.bak`, v2);
    const migrated = new StateStore(file); const loaded = migrated.read();
    expect(readFileSync(`${file}.pre-v3.bak`, 'utf8')).toBe(v2);
    expect(JSON.parse(JSON.stringify(loaded.agents))).toEqual(state.agents); expect(JSON.parse(JSON.stringify(loaded.agentCheckpoints))).toEqual(state.agentCheckpoints);
    expect(JSON.parse(readFileSync(file, 'utf8')).storageFormat).toBe('scoped-records-v1');
    expect(migrated.health().migratedFromVersion).toBe(2);
    new StateStore(file).read(); expect(readFileSync(`${file}.pre-v3.bak`, 'utf8')).toBe(v2);
  });

  it('rejects stale writes and removes only selected project references', () => {
    const { file, state, store, manifest } = setup(); const old = manifest();
    state.projects.shift(); delete state.agents.a; delete state.agentCheckpoints.a; store.writeProject(state, 'a');
    expect(manifest().projects.a).toBeUndefined();
    expect(manifest().collections.agents.b).toBe(old.collections.agents.b);
    expect(new StateStore(file).read().projects.map(p => p.id)).toEqual(['b']);
    new StateStore(file).claimWriter(); const before = readFileSync(file);
    expect(() => store.writeProject(state, 'b')).toThrow('状态写入者已变更'); expect(readFileSync(file)).toEqual(before);
    expect(existsSync(`${file}.objects`)).toBe(true);
  });
});
