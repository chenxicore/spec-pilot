import { removeAgentProgress, restoreAgentProgress, writeAgentProgress } from "./agent-progress-store";
import { decodeStateArtifacts, encodeStateArtifacts } from "./state-artifact-codec";
import type { MarkdownDocumentKind } from "../domain/project/proposal-markdown";
import { prepareDocumentFiles, readDocumentFile, type PreparedDocumentFiles } from "./proposal-markdown-store";
import { StateRepository, type RepositoryGarbageStats, type RepositoryProjectSlice, type StateWriteScope } from "./state-repository";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { AgentRole, AgentRouting, AgentState, AppSettings, CompanyTemplate, Deliverable, DeliverableComment, DesignSystem, Material, Project, ProjectReview, ProjectRevision, ProjectRuntimeConfig, ProjectTemplate, PrototypeStarter, StorageHealth } from "../domain/project/types";
import type { ImprovementRun, PrototypeRepairJob } from "../domain/project/types";
import { compactProjectName } from "../domain/project/analyzeProject";
import { getDefaultProfiles } from "../services/provider-adapters";
import { trimAgentLogs } from "./agentLogs";

export type PersistedState = {
  schemaVersion: number;
  projects: Project[];
  prototypeRepairJobs: Record<string, PrototypeRepairJob[]>;
  improvementRuns: Record<string, ImprovementRun[]>;
  deliverables: Record<string, Deliverable[]>;
  agents: Record<string, AgentState>;
  agentCheckpoints: Record<string, AgentState[]>;
  revisions: Record<string, ProjectRevision[]>;
  deliverableHistory: Record<string, Record<string, Deliverable[]>>;
  deliverableComments: Record<string, Record<string, DeliverableComment[]>>;
  reviews: Record<string, ProjectReview>;
  materialHistory: Record<string, Record<string, Material[]>>;
  workspaceMaterials: Material[];
  workspaceMaterialHistory: Record<string, Material[]>;
  designSystems: DesignSystem[];
  projectTemplates: ProjectTemplate[];
  prototypeStarters: PrototypeStarter[];
  companyTemplates: CompanyTemplate[];
  prototypeGenerationJobs: Record<string, PersistedPrototypeGenerationJob>;
  settings: AppSettings;
};

/**
 * Durable metadata for an asynchronous prototype generation request. Provider
 * processes and in-memory results are deliberately excluded: a Bridge restart
 * turns an active record into an interrupted, recoverable terminal record.
 */
export type PersistedPrototypeGenerationJob = {
  id: string;
  projectId: string;
  status: "queued" | "running" | "completed" | "failed" | "cancelled" | "interrupted";
  phase: "queued" | "planning" | "prototype" | "review" | "completed" | "failed" | "cancelled" | "interrupted";
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  workspace?: string;
  provider?: { defaultId?: string; thinking?: string; execution?: string; review?: string };
  input: Record<string, unknown>;
  retryOf?: string;
  error?: { code: string; message: string };
};

export const CURRENT_STATE_SCHEMA_VERSION = 3;

export const defaultSettings: AppSettings = {
  modelEndpoint: "",
  modelName: "gpt-4.1-mini",
  modelApiKey: "",
  defaultProviderId: "",
  agentProfiles: getDefaultProfiles(),
  agentRouting: {
    thinking: { providerId: "" },
    execution: { providerId: "" },
    review: { providerId: "" }
  },
  workspacePath: process.cwd(),
  testCommand: "pnpm test -- --run",
  buildCommand: "pnpm run build",
  lintCommand: "",
  typecheckCommand: "",
  disabledSkillIds: [],
  mcpServers: [],
  mcpCallEvidence: []
};

export function emptyState(): PersistedState {
  return { schemaVersion: CURRENT_STATE_SCHEMA_VERSION, prototypeRepairJobs: {}, improvementRuns: {}, projects: [], deliverables: {}, agents: {}, agentCheckpoints: {}, revisions: {}, deliverableHistory: {}, deliverableComments: {}, reviews: {}, materialHistory: {}, workspaceMaterials: [], workspaceMaterialHistory: {}, designSystems: [], projectTemplates: [], prototypeStarters: [], companyTemplates: [], prototypeGenerationJobs: {}, settings: { ...defaultSettings } };
}

/** Convert lazy collection proxies into ordinary cloneable records at a
 * transaction boundary (backup/import/export). Normal reads never need this. */
export function materializeState<T>(value: T): T {
  const visit = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(visit);
    if (item && typeof item === "object") return Object.fromEntries(Object.entries(item).map(([key, child]) => [key, visit(child)]));
    return item;
  };
  return visit(value) as T;
}

class UnsupportedStateSchemaError extends Error {
  constructor(version: number) {
    super(`状态文件格式 v${version} 高于当前支持的 v${CURRENT_STATE_SCHEMA_VERSION}，请使用更新版本的 SpecPilot。`);
    this.name = "UnsupportedStateSchemaError";
  }
}

function progressSnapshotHash(path: string, serialized: string) {
  const stat = statSync(path);
  // Atomic replacement gets a new identity even when rollback restores identical JSON.
  return createHash("sha256").update(serialized).update(JSON.stringify([stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs])).digest("hex");
}

export class StateStore {
  private preparedDocumentFiles: PreparedDocumentFiles = new WeakMap();
  private storageHealth: StorageHealth;
  private memoryWriter?: string;
  private progressBaseHash?: string;
  private readonly repository?: StateRepository;
  private writerToken?: string;

  constructor(private readonly filePath: string | null = process.env.NODE_ENV === "test" ? null : resolve(process.env.SPECPILOT_STATE_FILE || ".specpilot/state/app-state.json"), private readonly options: { format?: "snapshot" | "repository" } = {}) {
    this.storageHealth = { status: filePath ? "empty" : "memory", backupAvailable: Boolean(filePath && existsSync(`${filePath}.bak`)), schemaVersion: CURRENT_STATE_SCHEMA_VERSION };
    if (filePath) this.repository = new StateRepository(filePath);
  }

  read(options: { lazy?: boolean } = {}): PersistedState {
    const lazy = Boolean(options.lazy && this.options.format !== "snapshot" && this.repository);
    if (!this.filePath) return emptyState();
    const backupPath = `${this.filePath}.bak`;
    try {
      mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
      chmodSync(dirname(this.filePath), 0o700);
      if (existsSync(this.filePath)) chmodSync(this.filePath, 0o600);
      if (existsSync(backupPath)) chmodSync(backupPath, 0o600);
    } catch { /* Windows and read-only mounts are handled by normal I/O errors */ }
    if (!existsSync(this.filePath)) {
      if (!existsSync(backupPath)) { this.storageHealth = { status: "empty", backupAvailable: false, schemaVersion: CURRENT_STATE_SCHEMA_VERSION }; return emptyState(); }
      try {
        const recovered = this.readState(backupPath, lazy);
        mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
        try { chmodSync(dirname(this.filePath), 0o700); } catch { /* Windows */ }
        copyFileSync(backupPath, this.filePath);
        try { chmodSync(this.filePath, 0o600); chmodSync(backupPath, 0o600); } catch { /* Windows */ }
        this.progressBaseHash = progressSnapshotHash(this.filePath, readFileSync(this.filePath, "utf8"));
        this.migratePrimaryState(recovered);
        if (recovered.repository) this.write(recovered.state);
        this.storageHealth = { status: "recovered", backupAvailable: true, recoveredAt: new Date().toISOString(), schemaVersion: CURRENT_STATE_SCHEMA_VERSION, ...(recovered.sourceSchemaVersion < CURRENT_STATE_SCHEMA_VERSION ? { migratedFromVersion: recovered.sourceSchemaVersion } : {}) };
        return recovered.state;
      } catch (error) { throw new Error(`状态文件和备份均不可读取：${error instanceof Error ? error.message : String(error)}`); }
    }
    try {
      const state = this.readState(this.filePath, lazy);
      this.migratePrimaryState(state);
      if (!existsSync(backupPath)) { copyFileSync(this.filePath, backupPath); try { chmodSync(backupPath, 0o600); chmodSync(this.filePath, 0o600); } catch { /* Windows */ } }
      this.storageHealth = { status: "ok", backupAvailable: true, schemaVersion: CURRENT_STATE_SCHEMA_VERSION, ...(state.sourceSchemaVersion < CURRENT_STATE_SCHEMA_VERSION ? { migratedFromVersion: state.sourceSchemaVersion } : {}) };
      return state.state;
    } catch (primaryError) {
      if (primaryError instanceof UnsupportedStateSchemaError) throw primaryError;
      if (!existsSync(backupPath)) throw new Error(`状态文件已损坏且没有有效备份：${primaryError instanceof Error ? primaryError.message : String(primaryError)}`);
      try {
        const recovered = this.readState(backupPath, lazy);
        const corruptArchivePath = `${this.filePath}.corrupt-${Date.now()}`;
        copyFileSync(this.filePath, corruptArchivePath);
        copyFileSync(backupPath, this.filePath);
        try { chmodSync(corruptArchivePath, 0o600); chmodSync(this.filePath, 0o600); chmodSync(backupPath, 0o600); } catch { /* Windows */ }
        this.progressBaseHash = progressSnapshotHash(this.filePath, readFileSync(this.filePath, "utf8"));
        this.migratePrimaryState(recovered);
        if (recovered.repository) this.write(recovered.state);
        this.storageHealth = { status: "recovered", backupAvailable: true, recoveredAt: new Date().toISOString(), schemaVersion: CURRENT_STATE_SCHEMA_VERSION, ...(recovered.sourceSchemaVersion < CURRENT_STATE_SCHEMA_VERSION ? { migratedFromVersion: recovered.sourceSchemaVersion } : {}) };
        return recovered.state;
      } catch (backupError) {
        if (backupError instanceof UnsupportedStateSchemaError) throw backupError;
        throw new Error(`状态文件和备份均不可读取：${backupError instanceof Error ? backupError.message : String(backupError)}`);
      }
    }
  }

  write(state: PersistedState, scope?: StateWriteScope) {
    if (!this.filePath) { prepareDocumentFiles(null, state, this.preparedDocumentFiles, scope?.projectIds); return; }
    return this.withWriteLock(() => this.writeUnlocked(state, scope));
  }

  readDocumentMarkdownFile(item: Deliverable, kind: MarkdownDocumentKind) { return readDocumentFile(this.filePath, item, kind); }

  private writeUnlocked(state: PersistedState, scope?: StateWriteScope) {
    if (!this.filePath) return;
    if (this.writerToken && !this.isCurrentWriter(this.writerToken)) throw new Error("状态写入者已变更");
    mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
    try { chmodSync(dirname(this.filePath), 0o700); } catch { /* Windows */ }
    const temporaryPath = `${this.filePath}.${process.pid}.tmp`;
    const backupPath = `${this.filePath}.bak`;
    try {
      const currentState = { ...state, schemaVersion: CURRENT_STATE_SCHEMA_VERSION };
      prepareDocumentFiles(this.filePath, currentState, this.preparedDocumentFiles, scope?.projectIds);
      const manifest = this.options.format === "snapshot" ? undefined : this.repository!.prepare(currentState, scope);
      const serialized = `${JSON.stringify(manifest || encodeStateArtifacts(currentState), null, 2)}\n`;
      writeFileSync(temporaryPath, serialized, "utf8");
      try { chmodSync(temporaryPath, 0o600); } catch { /* Windows */ }
      const checked = JSON.parse(readFileSync(temporaryPath, "utf8"));
      if (!manifest) decodeStateArtifacts(checked);
      if (existsSync(this.filePath)) {
        JSON.parse(readFileSync(this.filePath, "utf8"));
        copyFileSync(this.filePath, backupPath);
        try { chmodSync(backupPath, 0o600); } catch { /* Windows */ }
      }
      // The writer lease is checked while the state-write lease is held. A
      // concurrent Bridge cannot replace .writer between this check and the
      // atomic rename because claimWriter uses the same lock.
      if (this.writerToken && !this.isCurrentWriter(this.writerToken)) throw new Error("状态写入者已变更");
      renameSync(temporaryPath, this.filePath);
      try { chmodSync(this.filePath, 0o600); } catch { /* Windows */ }
      if (manifest) this.repository!.committed(manifest);
      this.progressBaseHash = progressSnapshotHash(this.filePath!, serialized);
      if (!existsSync(backupPath)) { copyFileSync(this.filePath, backupPath); try { chmodSync(backupPath, 0o600); } catch { /* Windows */ } }
      this.storageHealth = { status: "ok", backupAvailable: existsSync(backupPath), schemaVersion: CURRENT_STATE_SCHEMA_VERSION };
    } finally {
      rmSync(temporaryPath, { force: true });
    }
  }

  writeProject(state: PersistedState, projectId: string) { this.write(state, { projectIds: [projectId] }); }
  repositoryWriteStats() { return this.repository?.writeStats(); }
  collectRepositoryGarbage(): RepositoryGarbageStats | undefined {
    if (!this.repository) return undefined;
    return this.withWriteLock(() => {
      if (!this.writerToken || !this.isCurrentWriter(this.writerToken)) throw new Error("仓储清理需要当前状态写入者");
      this.preparedDocumentFiles = new WeakMap();
      return this.repository!.collectGarbage();
    });
  }
  restoreProjectAgentProgress(state: AgentState, projectId: string) {
    if (!this.filePath) return;
    const base = this.repository ? (id: string) => this.repository!.progressBase(id) : this.progressBaseHash;
    if (!base) return;
    restoreAgentProgress(this.filePath, base, { [projectId]: state }, [projectId]);
  }
  supportsLazyRead() {
    if (!this.filePath || !this.repository || this.options.format === "snapshot" || !existsSync(this.filePath)) return false;
    try { return JSON.parse(readFileSync(this.filePath, "utf8")).storageFormat === "scoped-records-v1"; } catch { return false; }
  }
  readProject(projectId: string): RepositoryProjectSlice | undefined {
    if (!this.filePath || !this.repository || this.options.format === "snapshot" || !existsSync(this.filePath)) {
      const state = this.read();
      const project = state.projects.find(item => item.id === projectId);
      if (!project) return undefined;
      return { project, collections: Object.fromEntries(Object.keys(state).filter(key => key !== "projects" && key !== "settings" && key !== "workspaceMaterials" && key !== "workspaceMaterialHistory" && key !== "designSystems" && key !== "projectTemplates" && key !== "prototypeStarters" && key !== "companyTemplates").flatMap(key => {
        const value = (state as unknown as Record<string, unknown>)[key];
        return value && typeof value === "object" && projectId in value ? [[key, (value as Record<string, unknown>)[projectId]]] : [];
      })), generationJobs: Object.fromEntries(Object.entries(state.prototypeGenerationJobs).filter(([, job]) => job.projectId === projectId)) };
    }
    return this.repository.readProject(JSON.parse(readFileSync(this.filePath, "utf8")), projectId);
  }

  writeAgentProgress(state: AgentState, writerToken: string) {
    if (!this.isCurrentWriter(writerToken)) throw new Error("运行进度写入者已变更");
    if (!this.filePath) return;
    const baseHash = this.repository?.progressBase(state.projectId) || this.progressBaseHash;
    if (!baseHash) throw new Error("运行进度缺少已保存的主状态快照");
    writeAgentProgress(this.filePath, baseHash, state, () => this.isCurrentWriter(writerToken));
  }

  removeAgentProgress(projectId: string, writerToken: string) {
    if (!this.isCurrentWriter(writerToken)) throw new Error("运行进度写入者已变更");
    if (this.filePath) removeAgentProgress(this.filePath, projectId);
  }

  claimWriter() {
    const token = randomUUID();
    return this.withWriteLock(() => {
      this.writerToken = token;
      if (!this.filePath) { this.memoryWriter = token; return token; }
      mkdirSync(dirname(this.filePath), { recursive: true });
      const path = `${this.filePath}.writer`;
      const temporary = `${path}.${token}.tmp`;
      writeFileSync(temporary, token, { mode: 0o600 });
      renameSync(temporary, path);
      return token;
    });
  }

  private withWriteLock<T>(operation: () => T): T {
    if (!this.filePath) return operation();
    mkdirSync(dirname(this.filePath), { recursive: true });
    const lockPath = `${this.filePath}.lock`;
    const token = `${process.pid}:${randomUUID()}`;
    let acquired = false;
    const waitBuffer = new Int32Array(new SharedArrayBuffer(4));
    for (let attempt = 0; attempt < 3000; attempt += 1) {
      try {
        writeFileSync(lockPath, token, { flag: "wx", mode: 0o600 });
        acquired = true;
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        try {
          if (Date.now() - statSync(lockPath).mtimeMs > 120_000) rmSync(lockPath, { force: true });
        } catch { /* another writer is creating or removing the lock */ }
        Atomics.wait(waitBuffer, 0, 0, 10);
      }
    }
    if (!acquired) throw new Error("状态写入繁忙，请稍后重试");
    try { return operation(); }
    finally {
      try { if (readFileSync(lockPath, "utf8") === token) rmSync(lockPath, { force: true }); }
      catch { rmSync(lockPath, { force: true }); }
    }
  }

  isCurrentWriter(token: string) {
    if (!this.filePath) return token === this.memoryWriter;
    try { return readFileSync(`${this.filePath}.writer`, "utf8") === token; } catch { return false; }
  }

  agentProcessRoot() { return resolve(this.filePath ? dirname(this.filePath) : process.env.SPECPILOT_AGENT_PROCESS_DIR || ".specpilot/state", "agent-processes"); }

  health(): StorageHealth {
    return { ...this.storageHealth };
  }

  private readState(path: string, lazy = false): { state: PersistedState; sourceSchemaVersion: number; repository: boolean } {
    const serialized = readFileSync(path, "utf8");
    const stored = JSON.parse(serialized);
    const sourceSchemaVersion = stored.schemaVersion === undefined ? 0 : stored.schemaVersion;
    if (!Number.isInteger(sourceSchemaVersion) || sourceSchemaVersion < 0) throw new Error("状态文件 schemaVersion 必须是非负整数");
    if (sourceSchemaVersion > CURRENT_STATE_SCHEMA_VERSION) throw new UnsupportedStateSchemaError(sourceSchemaVersion);
    const repository = stored.storageFormat === "scoped-records-v1";
    const raw = (repository ? (lazy ? this.repository!.readLazy(stored) : this.repository!.read(stored)) : decodeStateArtifacts(stored)) as Partial<PersistedState>;
    const supportedProfiles = getDefaultProfiles();
    const configuredProfiles = new Map((Array.isArray(raw.settings?.agentProfiles) ? raw.settings.agentProfiles : []).map((profile) => [profile.id, profile]));
    const settings = {
      ...defaultSettings,
      ...(raw.settings || {}),
      defaultProviderId: isSupportedProviderId(raw.settings?.defaultProviderId) ? raw.settings.defaultProviderId : "",
      agentRouting: normalizeAgentRouting(raw.settings?.agentRouting),
      agentProfiles: supportedProfiles.map((profile) => ({ ...profile, ...(configuredProfiles.get(profile.id) || {}) }))
    };
    const result = { sourceSchemaVersion, repository, state: {
      schemaVersion: CURRENT_STATE_SCHEMA_VERSION,
      projects: lazy ? normalizeLazyProjects(raw.projects || [], (project) => normalizeProject(project, settings)) : (raw.projects || []).map((project) => normalizeProject(project, settings)),
      prototypeRepairJobs: raw.prototypeRepairJobs || {},
      improvementRuns: raw.improvementRuns || {},
      prototypeGenerationJobs: raw.prototypeGenerationJobs || {},
      deliverables: raw.deliverables || {},
      agents: lazy ? normalizeLazyMap(raw.agents || {}, normalizeAgentState) : normalizeAgents(raw.agents || {}),
      agentCheckpoints: lazy ? normalizeLazyMap(raw.agentCheckpoints || {}, checkpoints => checkpoints.map((checkpoint) => normalizeAgentState(checkpoint))) : Object.fromEntries(Object.entries(raw.agentCheckpoints || {}).map(([projectId, checkpoints]) => [projectId, checkpoints.map((checkpoint) => normalizeAgentState(checkpoint))])),
      revisions: raw.revisions || {},
      deliverableHistory: raw.deliverableHistory || {},
      deliverableComments: raw.deliverableComments || {},
      reviews: raw.reviews || {},
      materialHistory: lazy ? normalizeLazyMap(raw.materialHistory || {}, histories => normalizeLazyMap(histories, versions => versions.map((material) => normalizeMaterial(material)))) : Object.fromEntries(Object.entries(raw.materialHistory || {}).map(([projectId, histories]) => [projectId, Object.fromEntries(Object.entries(histories).map(([materialId, versions]) => [materialId, versions.map((material) => normalizeMaterial(material))]))])),
      workspaceMaterials: (raw.workspaceMaterials || []).map((material) => normalizeMaterial(material)),
      workspaceMaterialHistory: Object.fromEntries(Object.entries(raw.workspaceMaterialHistory || {}).map(([materialId, versions]) => [materialId, versions.map((material) => normalizeMaterial(material))])),
      designSystems: raw.designSystems || [],
      projectTemplates: raw.projectTemplates || [],
      prototypeStarters: raw.prototypeStarters || [],
      companyTemplates: raw.companyTemplates || [],
      settings
    } };
    this.progressBaseHash = progressSnapshotHash(path, serialized);
    // Restoring progress requires decoding active Agent records. Lazy startup
    // defers that work to the first project read rather than hydrating every
    // historical project during Bridge boot.
    if (this.filePath && path === this.filePath && !lazy) restoreAgentProgress(this.filePath, repository ? id => this.repository!.progressBase(id) : this.progressBaseHash, result.state.agents);
    return result;
  }

  private migratePrimaryState(result: { state: PersistedState; sourceSchemaVersion: number; repository: boolean }) {
    if (!this.filePath || result.sourceSchemaVersion >= CURRENT_STATE_SCHEMA_VERSION && (result.repository || this.options.format === "snapshot")) return;
    const migrationBackupPath = `${this.filePath}.pre-v${CURRENT_STATE_SCHEMA_VERSION}.bak`;
    if (!existsSync(migrationBackupPath)) { copyFileSync(this.filePath, migrationBackupPath); try { chmodSync(migrationBackupPath, 0o600); } catch { /* Windows */ } }
    this.write(result.state);
  }
}

function isSupportedProviderId(value: unknown): value is ProjectRuntimeConfig["providerId"] {
  return value === "" || value === "embedded" || value === "codex" || value === "claude" || value === "opencode" || value === "grok" || value === "copilot" || value === "gemini" || value === "hermes" || value === "kimi" || value === "pi" || value === "antigravity";
}

function normalizeAgentRouting(value: unknown): AgentRouting {
  const source = value && typeof value === "object" ? value as Partial<Record<AgentRole, unknown>> : {};
  return {
    thinking: normalizeAgentRoleConfig(source.thinking),
    execution: normalizeAgentRoleConfig(source.execution),
    review: normalizeAgentRoleConfig(source.review)
  };
}

function normalizeAgentRoleConfig(value: unknown) {
  const source = value && typeof value === "object" ? value as { providerId?: unknown; model?: unknown } : {};
  return {
    providerId: isSupportedProviderId(source.providerId) ? source.providerId : "",
    ...(typeof source.model === "string" && source.model.trim() ? { model: source.model.trim() } : {})
  };
}

function normalizeMaterial<T extends Material>(material: T): T {
  return { ...material, purpose: material.purpose || "constraint", sourceKind: material.sourceKind || legacySourceKind(material.type), version: material.version || 1, updatedAt: material.updatedAt || material.createdAt };
}

function legacySourceKind(type: Material["type"]): NonNullable<Material["sourceKind"]> {
  if (type === "idea") return "note";
  if (type === "code") return "repository";
  if (type === "prototype") return "prototype";
  if (type === "asset") return "asset";
  return "document";
}

function normalizeAgents(agents: PersistedState["agents"]) {
  return Object.fromEntries(Object.entries(agents).map(([projectId, state]) => [projectId, normalizeAgentState(state)]));
}

function normalizeLazyMap<T>(source: Record<string, T>, normalize: (value: T) => T): Record<string, T> {
  const cache = new Map<string, T>();
  return new Proxy(source, {
    get(target, property, receiver) {
      if (typeof property !== "string" || !Object.hasOwn(target, property)) return Reflect.get(target, property, receiver);
      if (!cache.has(property)) cache.set(property, normalize(Reflect.get(target, property, receiver) as T));
      return cache.get(property);
    },
    getOwnPropertyDescriptor(target, property) {
      if (typeof property === "string" && Object.hasOwn(target, property)) return { enumerable: true, configurable: true, get: () => { if (!cache.has(property)) cache.set(property, normalize(target[property])); return cache.get(property); } };
      return Reflect.getOwnPropertyDescriptor(target, property);
    },
    set(target, property, value) { if (typeof property !== "string") return false; cache.set(property, value as T); Object.defineProperty(target, property, { value, enumerable: true, configurable: true, writable: true }); return true; },
    deleteProperty(target, property) { cache.delete(String(property)); return Reflect.deleteProperty(target, property); }
  });
}

function normalizeLazyProjects(source: PersistedState["projects"], normalize: (value: PersistedState["projects"][number]) => PersistedState["projects"][number]): PersistedState["projects"] {
  const target: PersistedState["projects"] = [];
  const cache = new Map<number, PersistedState["projects"][number]>();
  target.length = source.length;
  for (let index = 0; index < source.length; index += 1) {
    Object.defineProperty(target, index, {
      enumerable: true,
      configurable: true,
      get: () => {
        if (!cache.has(index)) cache.set(index, normalize(source[index]));
        return cache.get(index);
      },
      set: (value) => { Object.defineProperty(target, index, { value, enumerable: true, configurable: true, writable: true }); }
    });
  }
  return target;
}

function normalizeProject(project: PersistedState["projects"][number], settings: AppSettings) {
  const normalized = {
    ...project,
    role: project.role === "acceptance-fixture" ? "acceptance-fixture" as const : "primary-product" as const,
    name: !project.analysis?.projectName && typeof project.name === "string" && project.name.length > 40 ? compactProjectName(project.name, project.type) : project.name || "未命名项目",
    materials: (project.materials || []).map((material) => normalizeMaterial(material)),
    runtimeConfig: project.runtimeConfig || {
      providerId: settings.defaultProviderId as ProjectRuntimeConfig["providerId"],
      workspacePath: project.workspacePath || "",
      startCommand: "",
      pageCheckPath: "/",
      apiHealthCheckPath: "",
      databaseCheckCommand: "",
      testCommand: "",
      buildCommand: "",
      lintCommand: settings.lintCommand,
      typecheckCommand: settings.typecheckCommand
    }
  };
  return {
    ...normalized,
    runtimeConfig: {
      ...normalized.runtimeConfig!,
      providerId: isSupportedProviderId(normalized.runtimeConfig?.providerId) ? normalized.runtimeConfig!.providerId : "",
      startCommand: normalized.runtimeConfig?.startCommand || "",
      pageCheckPath: normalized.runtimeConfig?.pageCheckPath ?? "/",
      apiHealthCheckPath: normalized.runtimeConfig?.apiHealthCheckPath || "",
      databaseCheckCommand: normalized.runtimeConfig?.databaseCheckCommand || "",
      lintCommand: normalized.runtimeConfig?.lintCommand ?? settings.lintCommand,
      typecheckCommand: normalized.runtimeConfig?.typecheckCommand ?? settings.typecheckCommand
    }
  };
}

function normalizeAgentState(state: AgentState): AgentState {
  const runtimeWasActive = state.runtime?.status === "running" || state.runtime?.status === "starting";
  const runtime = state.runtime ? { ...state.runtime, logs: state.runtime.logs || [], checks: state.runtime.checks ? { ...state.runtime.checks, results: state.runtime.checks.results || [], ...(state.runtime.checks.status === "running" ? { status: "failed" as const, finishedAt: state.runtime.checks.finishedAt || new Date().toISOString() } : {}) } : undefined, repair: state.runtime.repair ? { ...state.runtime.repair, ...(state.runtime.repair.status === "running" ? { status: "failed" as const, message: "服务重启中断了自动修复", finishedAt: state.runtime.repair.finishedAt || new Date().toISOString() } : {}) } : undefined, ...(runtimeWasActive ? { status: "stopped" as const, pid: undefined, finishedAt: state.runtime.finishedAt || new Date().toISOString(), error: "服务重启，旧运行进程已失效，请重新启动", ...(state.runtime.checks ? { staleChecks: state.runtime.staleChecks || { staleAt: new Date().toISOString(), reason: "服务重启后运行进程已失效", revisionId: "runtime-restart" } } : {}) } : {}) } : undefined;
  return trimAgentLogs({ ...state, logOffset: state.logOffset || 0, ...(runtime ? { runtime } : {}), tasks: (state.tasks || []).map((task) => ({ ...task, materialSnapshots: task.materialSnapshots?.map((snapshot) => normalizeMaterial(snapshot)) })) });
}
