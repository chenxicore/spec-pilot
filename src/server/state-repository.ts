import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { PersistedState } from './stateStore';
import { decodeStateArtifacts, encodeStateArtifacts } from './state-artifact-codec';

const projectCollections = ['prototypeRepairJobs', 'improvementRuns', 'deliverables', 'agents', 'agentCheckpoints', 'revisions', 'deliverableHistory', 'deliverableComments', 'reviews', 'materialHistory'] as const;
const hashPattern = /^[a-f0-9]{64}$/;
type ObjectMap = Record<string, unknown>;
type ObjectKind = 'records' | 'artifacts' | 'blobs';
type TextReference = { path: string[]; hash: string };
const LAZY_PROJECT_IDS = Symbol("lazyProjectIds");
export type StateWriteScope = { projectIds: readonly string[]; globals?: boolean };
export type RepositoryManifest = {
  schemaVersion: number;
  storageFormat: 'scoped-records-v1';
  commitId: string;
  globals: string;
  projects: Record<string, string>;
  projectOrder: string[];
  collections: Record<string, Record<string, string>>;
  generationJobs: Record<string, { projectId: string; hash: string }>;
  projectEpochs: Record<string, string>;
};
export type RepositoryWriteStats = { projectIds: string[]; recordsWritten: number; artifactsWritten: number; blobsWritten: number; bytesWritten: number };
export type RepositoryGarbageStats = { scanned: number; removed: number; kept: number };
export type RepositoryProjectSlice = { project: PersistedState['projects'][number]; collections: Partial<Record<typeof projectCollections[number], unknown>>; generationJobs: PersistedState['prototypeGenerationJobs'] };

function hash(text: string) { return createHash('sha256').update(text).digest('hex'); }
function object(value: unknown): value is ObjectMap { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function set<T>(map: Record<string, T>, key: string, value: T) { Object.defineProperty(map, key, { value, enumerable: true, writable: true, configurable: true }); }

/** A map whose records are decoded only when the owning project is touched. */
function lazyRecordMap(refs: Record<string, string>, read: (digest: string, id: string) => unknown, projectIds?: Record<string, string>): Record<string, unknown> {
  refs = { ...refs };
  const target: Record<string, unknown> = {};
  const cache = new Map<string, unknown>();
  // Derive ownership from live keys and already loaded values. Assignments,
  // deletions and in-place edits must not leave the manifest's startup index
  // stale, and consulting this index must never decode an unrelated record.
  Object.defineProperty(target, LAZY_PROJECT_IDS, { enumerable: false, get: () => projectIds && Object.fromEntries(
    [...new Set([...Object.keys(refs), ...Object.keys(target)])].map(id => {
      const value = Object.hasOwn(target, id) ? target[id] : cache.get(id);
      return [id, object(value) && typeof value.projectId === 'string' ? value.projectId : projectIds[id]];
    })
  ) });
  return new Proxy(target, {
    get(current, property, receiver) {
      if (typeof property !== 'string' || !Object.hasOwn(refs, property)) return Reflect.get(current, property, receiver);
      if (Object.hasOwn(current, property)) return Reflect.get(current, property, receiver);
      if (!cache.has(property)) cache.set(property, read(refs[property], property));
      return cache.get(property);
    },
    has(current, property) { return typeof property === 'string' && Object.hasOwn(refs, property) || Reflect.has(current, property); },
    ownKeys(current) { return [...new Set([...Reflect.ownKeys(current), ...Object.keys(refs)])]; },
    getOwnPropertyDescriptor(current, property) {
      if (Object.hasOwn(current, property)) return Reflect.getOwnPropertyDescriptor(current, property);
      if (typeof property === 'string' && Object.hasOwn(refs, property)) return { enumerable: true, configurable: true, get: () => (cache.has(property) ? cache.get(property) : (cache.set(property, read(refs[property], property)), cache.get(property))) };
      return Reflect.getOwnPropertyDescriptor(current, property);
    },
    set(current, property, value) { if (typeof property !== 'string') return false; cache.set(property, value); refs[property] = refs[property] || ""; Object.defineProperty(current, property, { value, enumerable: true, configurable: true, writable: true }); return true; },
    deleteProperty(current, property) { cache.delete(String(property)); if (typeof property === 'string') delete refs[property]; return Reflect.deleteProperty(current, property); }
  });
}

/** An array-shaped project index whose records are decoded only when read. */
function lazyProjectList(refs: Record<string, string>, order: readonly string[], read: (digest: string, id: string) => unknown): PersistedState['projects'] {
  const target: PersistedState['projects'] = [];
  const cache = new Map<number, PersistedState['projects'][number]>();
  target.length = order.length;
  order.forEach((id, index) => {
    Object.defineProperty(target, index, {
      enumerable: true,
      configurable: true,
      get: () => {
        if (!cache.has(index)) {
          const project = read(refs[id], id) as PersistedState['projects'][number];
          if (!object(project) || project.id !== id) throw new Error('仓储项目归属不匹配');
          cache.set(index, project);
        }
        return cache.get(index);
      },
      set: (value: PersistedState['projects'][number]) => { cache.set(index, value); }
    });
  });
  return target;
}

/** Immutable records are committed before their small atomic root manifest. */
export class StateRepository {
  private verified = new Set<string>();
  private manifest?: RepositoryManifest;
  private readCache = new Map<string, unknown>();
  private stats: RepositoryWriteStats = { projectIds: [], recordsWritten: 0, artifactsWritten: 0, blobsWritten: 0, bytesWritten: 0 };

  constructor(private readonly statePath: string) {}

  writeStats() { return structuredClone(this.stats); }
  progressBase(projectId: string) {
    const epoch = this.manifest?.projectEpochs[projectId];
    return epoch ? hash(`${epoch}:${this.manifest?.collections.agents[projectId] || ''}`) : undefined;
  }

  private path(kind: ObjectKind, digest: string) {
    if (!hashPattern.test(digest)) throw new Error('仓储内容引用格式错误');
    return join(`${this.statePath}.objects`, kind, `${digest}.json`);
  }

  private readObject(kind: ObjectKind, digest: string) {
    const key = `${kind}/${digest}`;
    if (kind !== 'records' && this.readCache.has(key)) return this.readCache.get(key);
    const text = readFileSync(this.path(kind, digest), 'utf8');
    if (hash(text) !== digest) throw new Error('仓储内容哈希不匹配');
    const value: unknown = JSON.parse(text);
    if (kind !== 'records') this.readCache.set(key, value);
    return value;
  }

  private put(kind: ObjectKind, value: unknown) {
    const text = JSON.stringify(value);
    const digest = hash(text);
    const key = `${kind}/${digest}`;
    if (this.verified.has(key)) return digest;
    const path = this.path(kind, digest);
    if (existsSync(path)) {
      if (hash(readFileSync(path, 'utf8')) !== digest) throw new Error('既有仓储内容已损坏，原事务保持');
    } else {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const temporary = `${path}.${randomUUID()}.tmp`;
      try { writeFileSync(temporary, text, { mode: 0o600 }); renameSync(temporary, path); }
      finally { rmSync(temporary, { force: true }); }
      this.stats.bytesWritten += Buffer.byteLength(text);
      if (kind === 'records') this.stats.recordsWritten++; else if (kind === 'artifacts') this.stats.artifactsWritten++; else this.stats.blobsWritten++;
    }
    this.verified.add(key);
    return digest;
  }

  private putRecord(value: unknown) {
    const encoded = encodeStateArtifacts({ value });
    const pool = encoded.prototypeArtifactPool as ObjectMap;
    for (const [digest, artifact] of Object.entries(pool)) {
      if (this.put('artifacts', artifact) !== digest) throw new Error('原型内容引用不一致');
    }
    delete encoded.prototypeArtifactPool;
    const textBlobs: TextReference[] = [];
    const extract = (item: unknown, path: string[]): unknown => {
      if (typeof item === 'string' && item.length >= 8192) {
        textBlobs.push({ path, hash: this.put('blobs', item) });
        return null;
      }
      if (Array.isArray(item)) return item.map((value, index) => extract(value, [...path, String(index)]));
      if (object(item)) return Object.fromEntries(Object.entries(item).map(([key, value]) => [key, extract(value, [...path, key])]));
      return item;
    };
    const body = extract(encoded, []) as ObjectMap;
    return this.put('records', { ...body, textBlobs });
  }

  private readRecord(digest: string): unknown {
    const raw = this.readObject('records', digest);
    if (!object(raw) || (raw.textBlobs !== undefined && !Array.isArray(raw.textBlobs))) throw new Error('仓储文本索引格式错误');
    for (const reference of (raw.textBlobs || []) as TextReference[]) {
      if (!object(reference) || !Array.isArray(reference.path) || !reference.path.length || reference.path.some(key => typeof key !== 'string') || typeof reference.hash !== 'string') throw new Error('仓储文本引用格式错误');
      const value = this.readObject('blobs', reference.hash);
      if (typeof value !== 'string') throw new Error('仓储文本内容格式错误');
      let target: unknown = raw;
      for (const key of reference.path.slice(0, -1)) {
        if ((!object(target) && !Array.isArray(target)) || !Object.hasOwn(target, key)) throw new Error('仓储文本路径缺失');
        target = (target as ObjectMap)[key];
      }
      const leaf = reference.path.at(-1)!;
      if ((!object(target) && !Array.isArray(target)) || !Object.hasOwn(target, leaf) || (target as ObjectMap)[leaf] !== null) throw new Error('仓储文本目标格式错误');
      set<unknown>(target as ObjectMap, leaf, value);
    }
    delete raw.textBlobs;
    const pool: ObjectMap = {};
    const visit = (value: unknown, key = '') => {
      if (object(value) && ['artifact', 'prototypeArtifact'].includes(key) && '$prototypeArtifact' in value) {
        const reference = value.$prototypeArtifact;
        if (typeof reference !== 'string' || !hashPattern.test(reference)) throw new Error('仓储原型引用格式错误');
        if (!Object.hasOwn(pool, reference)) set(pool, reference, this.readObject('artifacts', reference));
      } else if (Array.isArray(value)) value.forEach(item => visit(item));
      else if (object(value)) Object.entries(value).forEach(([name, item]) => visit(item, name));
    };
    visit(raw);
    return decodeStateArtifacts({ ...raw, schemaVersion: 2, prototypeArtifactPool: pool }).value;
  }

  read(raw: unknown): PersistedState {
    this.readCache.clear();
    if (!object(raw) || raw.storageFormat !== 'scoped-records-v1' || typeof raw.commitId !== 'string' || typeof raw.globals !== 'string' || !object(raw.projects) || !object(raw.collections) || !object(raw.generationJobs) || !object(raw.projectEpochs) || !Array.isArray(raw.projectOrder) || raw.projectOrder.some(id => typeof id !== 'string')) throw new Error('仓储事务清单格式错误');
    if (Object.values(raw.projectEpochs).some(epoch => typeof epoch !== 'string' || !epoch)) throw new Error('仓储运行基线格式错误');
    const manifest = raw as unknown as RepositoryManifest;
    const global = this.readRecord(manifest.globals);
    if (!object(global)) throw new Error('仓储全局记录格式错误');
    const state = { ...global, schemaVersion: manifest.schemaVersion } as unknown as PersistedState;
    state.projects = manifest.projectOrder.map(id => {
      const project = this.readRecord(manifest.projects[id]);
      if (!object(project) || project.id !== id) throw new Error('仓储项目归属不匹配');
      return project as unknown as PersistedState['projects'][number];
    });
    if (Object.keys(manifest.projects).length !== manifest.projectOrder.length || new Set(manifest.projectOrder).size !== manifest.projectOrder.length) throw new Error('仓储项目索引不一致');
    for (const collection of projectCollections) {
      const refs = manifest.collections[collection];
      if (!object(refs)) throw new Error('仓储项目记录索引缺失');
      (state as unknown as ObjectMap)[collection] = Object.fromEntries(Object.entries(refs).map(([id, digest]) => [id, this.readRecord(digest)]));
    }
    state.prototypeGenerationJobs = Object.fromEntries(Object.entries(manifest.generationJobs).map(([id, ref]) => {
      if (!object(ref) || typeof ref.projectId !== 'string' || typeof ref.hash !== 'string') throw new Error('仓储运行记录引用错误');
      const job = this.readRecord(ref.hash) as PersistedState['prototypeGenerationJobs'][string];
      if (job.id !== id || job.projectId !== ref.projectId) throw new Error('仓储运行记录归属不匹配');
      return [id, job];
    }));
    this.manifest = manifest;
    return state;
  }

  /**
   * Read the manifest, globals and project index without hydrating any
   * project-owned record. Collection values are lazy proxies and retain the
   * normal Record API, so existing callers can migrate incrementally.
   */
  readLazy(raw: unknown): PersistedState {
    this.readCache.clear();
    if (!object(raw) || raw.storageFormat !== 'scoped-records-v1' || typeof raw.commitId !== 'string' || typeof raw.globals !== 'string' || !object(raw.projects) || !object(raw.collections) || !object(raw.generationJobs) || !object(raw.projectEpochs) || !Array.isArray(raw.projectOrder) || raw.projectOrder.some(id => typeof id !== 'string')) throw new Error('仓储事务清单格式错误');
    const manifest = raw as unknown as RepositoryManifest;
    if (Object.values(manifest.projectEpochs).some(epoch => typeof epoch !== 'string' || !epoch)) throw new Error('仓储运行基线格式错误');
    if (Object.keys(manifest.projects).length !== manifest.projectOrder.length || new Set(manifest.projectOrder).size !== manifest.projectOrder.length) throw new Error('仓储项目索引不一致');
    if (manifest.projectOrder.some(id => typeof manifest.projects[id] !== 'string' || !hashPattern.test(manifest.projects[id]))) throw new Error('仓储项目记录索引错误');
    const global = this.readRecord(manifest.globals);
    if (!object(global)) throw new Error('仓储全局记录格式错误');
    const state = { ...global, schemaVersion: manifest.schemaVersion } as unknown as PersistedState;
    state.projects = lazyProjectList(manifest.projects, manifest.projectOrder, (digest) => this.readRecord(digest));
    for (const collection of projectCollections) {
      const refs = manifest.collections[collection];
      if (!object(refs)) throw new Error('仓储项目记录索引缺失');
      (state as unknown as ObjectMap)[collection] = lazyRecordMap(refs as Record<string, string>, digest => this.readRecord(digest));
    }
    const jobs = Object.entries(manifest.generationJobs);
    for (const [, ref] of jobs) if (!object(ref) || typeof ref.projectId !== 'string' || typeof ref.hash !== 'string' || !hashPattern.test(ref.hash)) throw new Error('仓储运行记录引用错误');
    state.prototypeGenerationJobs = lazyRecordMap(Object.fromEntries(jobs.map(([id, ref]) => [id, ref.hash])), (digest, id) => {
      const job = this.readRecord(digest) as PersistedState['prototypeGenerationJobs'][string];
      if (!object(job) || job.id !== id || manifest.generationJobs[id].projectId !== job.projectId) throw new Error('仓储运行记录归属不匹配');
      return job;
    }, Object.fromEntries(jobs.map(([id, ref]) => [id, ref.projectId]))) as PersistedState['prototypeGenerationJobs'];
    this.manifest = manifest;
    return state;
  }

  /** Hydrate one project and its owned records without decoding unrelated projects. */
  readProject(raw: unknown, projectId: string): RepositoryProjectSlice | undefined {
    if (!object(raw) || raw.storageFormat !== 'scoped-records-v1' || typeof raw.globals !== 'string' || !object(raw.projects) || !object(raw.collections) || !object(raw.generationJobs)) throw new Error('仓储事务清单格式错误');
    const manifest = raw as unknown as RepositoryManifest;
    const projectDigest = manifest.projects[projectId];
    if (!projectDigest) return undefined;
    const project = this.readRecord(projectDigest) as PersistedState['projects'][number];
    const collections = Object.fromEntries(projectCollections.flatMap(collection => {
      const digest = manifest.collections[collection]?.[projectId];
      return digest ? [[collection, this.readRecord(digest)]] : [];
    })) as RepositoryProjectSlice['collections'];
    const generationJobs = Object.fromEntries(Object.entries(manifest.generationJobs).flatMap(([id, ref]) => {
      if (ref.projectId !== projectId) return [];
      return [[id, this.readRecord(ref.hash) as PersistedState['prototypeGenerationJobs'][string]]];
    }));
    return { project, collections, generationJobs };
  }

  prepare(state: PersistedState, scope?: StateWriteScope): RepositoryManifest {
    this.verified.clear();
    this.stats = { projectIds: [], recordsWritten: 0, artifactsWritten: 0, blobsWritten: 0, bytesWritten: 0 };
    const previous = this.manifest;
    const full = !scope || !previous;
    const manifest: RepositoryManifest = previous ? structuredClone(previous) : { schemaVersion: state.schemaVersion, storageFormat: 'scoped-records-v1', commitId: '', globals: '', projects: {}, projectOrder: [], collections: Object.fromEntries(projectCollections.map(key => [key, {}])), generationJobs: {}, projectEpochs: {} };
    manifest.schemaVersion = state.schemaVersion;
    manifest.commitId = randomUUID();
    if (full || scope?.globals) {
      const global = Object.fromEntries(Object.entries(state).filter(([key]) => key !== 'projects' && key !== 'prototypeGenerationJobs' && !projectCollections.includes(key as typeof projectCollections[number])));
      manifest.globals = this.putRecord(global);
    }
    const ids = full ? new Set([...state.projects.map(project => project.id), ...projectCollections.flatMap(key => Object.keys(state[key]))]) : new Set(scope!.projectIds);
    this.stats.projectIds = [...ids];
    for (const id of ids) {
      set(manifest.projectEpochs, id, randomUUID());
      const project = state.projects.find(item => item.id === id);
      if (project) set(manifest.projects, id, this.putRecord(project)); else delete manifest.projects[id];
      for (const key of projectCollections) {
        const value = state[key][id];
        if (value !== undefined) set(manifest.collections[key], id, this.putRecord(value)); else delete manifest.collections[key][id];
      }
    }
    if (full) {
      for (const id of Object.keys(manifest.projects)) if (!state.projects.some(project => project.id === id)) delete manifest.projects[id];
      for (const key of projectCollections) for (const id of Object.keys(manifest.collections[key])) if (!Object.hasOwn(state[key], id)) delete manifest.collections[key][id];
    }
    const order = state.projects.map(project => project.id).filter(id => Object.hasOwn(manifest.projects, id));
    manifest.projectOrder = [...order, ...manifest.projectOrder.filter(id => !order.includes(id) && Object.hasOwn(manifest.projects, id))];
    for (const [id, ref] of Object.entries(manifest.generationJobs)) if ((full || ids.has(ref.projectId)) && !state.prototypeGenerationJobs[id]) delete manifest.generationJobs[id];
    const lazyJobProjects = (state.prototypeGenerationJobs as unknown as Record<symbol, Record<string, string>>)[LAZY_PROJECT_IDS];
    const generationJobIds = full ? Object.keys(state.prototypeGenerationJobs) : lazyJobProjects ? Object.keys(lazyJobProjects).filter(id => ids.has(lazyJobProjects[id])) : Object.keys(state.prototypeGenerationJobs).filter(id => ids.has(state.prototypeGenerationJobs[id].projectId));
    for (const id of generationJobIds) { const job = state.prototypeGenerationJobs[id]; set(manifest.generationJobs, id, { projectId: job.projectId, hash: this.putRecord(job) }); }
    return manifest;
  }

  committed(manifest: RepositoryManifest) { this.manifest = manifest; }

  /** Remove content-addressed objects not reachable from the current root or its backup. */
  collectGarbage(manifestSources: readonly string[] = [this.statePath, `${this.statePath}.bak`]): RepositoryGarbageStats {
    const keep: Record<ObjectKind | 'markdown', Set<string>> = { records: new Set(), artifacts: new Set(), blobs: new Set(), markdown: new Set() };
    const manifests = [this.manifest, ...manifestSources.flatMap(path => {
      let text: string;
      try { text = readFileSync(path, 'utf8'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
      const value: unknown = JSON.parse(text);
      if (!object(value)) throw new Error('仓储清理已停止：清单格式错误');
      if (value.storageFormat === 'scoped-records-v1') return [value as unknown as RepositoryManifest];
      // Legacy snapshots own embedded content rather than v3 object references.
      if (value.schemaVersion === 1 || value.schemaVersion === 2) return [];
      throw new Error('仓储清理已停止：未知清单格式');
    })].filter((value): value is RepositoryManifest => Boolean(value));
    if (!manifests.length) throw new Error('仓储清理已停止：缺少有效根清单');
    const recordRefs = new Set<string>();
    for (const manifest of manifests) {
      if (!object(manifest.projects) || !object(manifest.collections) || !object(manifest.generationJobs) || projectCollections.some(key => !object(manifest.collections[key]))) throw new Error('仓储清理已停止：根索引不完整');
      recordRefs.add(manifest.globals);
      Object.values(manifest.projects).forEach(value => recordRefs.add(value));
      Object.values(manifest.collections).forEach(collection => {
        if (!object(collection)) throw new Error('仓储清理已停止：集合索引错误');
        Object.values(collection).forEach(value => recordRefs.add(value as string));
      });
      Object.values(manifest.generationJobs).forEach(value => {
        if (!object(value) || typeof value.hash !== 'string') throw new Error('仓储清理已停止：运行索引错误');
        recordRefs.add(value.hash);
      });
    }
    const visitRecord = (digest: string) => {
      if (typeof digest !== 'string' || !hashPattern.test(digest)) throw new Error('仓储清理已停止：记录引用错误');
      if (keep.records.has(digest)) return;
      keep.records.add(digest);
      const text = readFileSync(this.path('records', digest), 'utf8');
      if (hash(text) !== digest) throw new Error('仓储清理已停止：记录哈希不匹配');
      const raw: unknown = JSON.parse(text);
      if (!object(raw) || raw.textBlobs !== undefined && !Array.isArray(raw.textBlobs)) throw new Error('仓储清理已停止：记录格式错误');
      const mark = (kind: 'artifacts' | 'blobs' | 'markdown', reference: unknown) => {
        if (typeof reference !== 'string' || !hashPattern.test(reference)) throw new Error('仓储清理已停止：内容引用错误');
        keep[kind].add(reference);
      };
      for (const reference of raw.textBlobs || []) {
        if (!object(reference)) throw new Error('仓储清理已停止：文本引用错误');
        mark('blobs', reference.hash);
      }
      const visit = (value: unknown, key = '') => {
        if (object(value) && ['artifact', 'prototypeArtifact'].includes(key) && '$prototypeArtifact' in value) mark('artifacts', value.$prototypeArtifact);
        else if (object(value) && key === 'markdownFile') mark('markdown', value.sha256);
        else if (Array.isArray(value)) value.forEach(item => visit(item));
        else if (object(value)) Object.entries(value).forEach(([name, item]) => visit(item, name));
      };
      visit(raw);
    };
    recordRefs.forEach(visitRecord);
    const stats: RepositoryGarbageStats = { scanned: 0, removed: 0, kept: 0 };
    for (const kind of ['records', 'artifacts', 'blobs', 'markdown'] as const) {
      const directory = join(`${this.statePath}.objects`, kind);
      if (!existsSync(directory)) continue;
      for (const name of readdirSync(directory)) {
        const extension = kind === 'markdown' ? '.md' : '.json';
        if (!name.endsWith(extension)) continue;
        stats.scanned += 1;
        const digest = name.slice(0, -extension.length);
        if (keep[kind].has(digest)) { stats.kept += 1; continue; }
        rmSync(join(directory, name), { force: true }); stats.removed += 1;
      }
    }
    return stats;
  }
}
