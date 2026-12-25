import { workspaceLink } from "./project-resource-links";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { isRasterImage } from "../domain/material/imageMapping";
import { imageMappingSchema } from "../domain/material/imageMappingSchema";
import { type Material, type MaterialSnapshot, type MaterialStorageStats, type MaterialVersionComparison } from "../domain/project/types";
import { publishAgentState } from "../server/agentEventBus";
import { type PersistedState } from "../server/stateStore";
import type { ProjectOperations } from './project-service-ports';
import type { ProjectTaskService } from './project-task-service';
import { compareMaterialVersions, defaultMaterialSourceKind, extractMaterialContent, materialStorageStats, ProjectServiceError, readMaterialContent, removeStoredMaterial, safeFileName, safeSegment, storedMaterialPath, type ProjectMaterialInput } from "./projectServiceHelpers";

export type ProjectMaterialServiceState = Pick<PersistedState, "workspaceMaterials" | "workspaceMaterialHistory" | "projects" | "agents" | "materialHistory">;
export type ProjectMaterialServicePorts = Pick<ProjectOperations, "persistGlobals" | "get" | "persist"> & Pick<ProjectTaskService, "agentStatus">;

export class ProjectMaterialService {
  constructor(private readonly state: ProjectMaterialServiceState, private readonly ports: ProjectMaterialServicePorts) {}

  workspaceMaterials() { return [...this.state.workspaceMaterials].sort((left, right) => (right.updatedAt || right.createdAt || "").localeCompare(left.updatedAt || left.createdAt || "")); }

  addWorkspaceMaterial(input: ProjectMaterialInput) {
    const { contentBase64, storageKey: providedStorageKey, ...materialInput } = input;
    const existing = this.state.workspaceMaterials.find((material) => Boolean(input.name && material.name === input.name));
    const id = existing?.id || `workspace_material_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const now = new Date().toISOString();
    const version = existing ? (existing.version || 1) + 1 : 1;
    if (existing) this.state.workspaceMaterialHistory[id] = [...(this.state.workspaceMaterialHistory[id] || []), structuredClone(existing)].slice(-20);
    let storageKey = providedStorageKey || existing?.storageKey;
    if (providedStorageKey) storedMaterialPath(providedStorageKey);
    if (contentBase64) {
      storageKey = join("_workspace", `${id}-v${version}-${safeFileName(input.name || input.label)}`);
      const storagePath = storedMaterialPath(storageKey);
      mkdirSync(resolve(storagePath, ".."), { recursive: true });
      writeFileSync(storagePath, Buffer.from(contentBase64, "base64"));
    }
    const material: Material = { ...existing, ...materialInput, purpose: materialInput.purpose || existing?.purpose || "constraint", sourceKind: materialInput.sourceKind || existing?.sourceKind || defaultMaterialSourceKind(materialInput.type), id, createdAt: existing?.createdAt || now, updatedAt: now, version, ...(storageKey ? { storageKey } : {}) };
    this.state.workspaceMaterials = existing ? this.state.workspaceMaterials.map((item) => item.id === id ? material : item) : [material, ...this.state.workspaceMaterials];
    this.ports.persistGlobals(this.syncWorkspaceMaterialLinks(material));
    return material;
  }

  addUploadedWorkspaceMaterial(input: Omit<ProjectMaterialInput, "content" | "contentBase64" | "storageKey">, storageKey: string) {
    const path = storedMaterialPath(storageKey);
    if (!existsSync(path)) return undefined;
    const content = extractMaterialContent(path, input.name || input.label, input.mimeType || "", input.size);
    return this.addWorkspaceMaterial({ ...input, content, storageKey });
  }

  linkWorkspaceMaterial(projectId: string, workspaceMaterialId: string, purpose?: Material["purpose"]) {
    const project = this.ports.get(projectId);
    const source = this.state.workspaceMaterials.find((material) => material.id === workspaceMaterialId);
    if (!project || !source?.id) return undefined;
    const existing = project.materials.find((material) => material.workspaceMaterialId === workspaceMaterialId);
    const linked = workspaceLink(source, workspaceMaterialId, purpose || existing?.purpose, existing?.createdAt);
    project.materials = existing ? project.materials.map((material) => material.workspaceMaterialId === workspaceMaterialId ? linked : material) : [linked, ...project.materials];
    project.updatedAt = new Date().toISOString();
    this.ports.persist(projectId);
    return project;
  }

  workspaceMaterialReferences(workspaceMaterialId: string) {
    if (!this.state.workspaceMaterials.some((material) => material.id === workspaceMaterialId)) return undefined;
    return this.state.projects.filter((project) => project.materials.some((material) => material.workspaceMaterialId === workspaceMaterialId)).map((project) => ({ id: project.id, name: project.name }));
  }

  workspaceMaterialVersions(materialId: string) {
    const current = this.state.workspaceMaterials.find((material) => material.id === materialId);
    if (!current) return undefined;
    return [...(this.state.workspaceMaterialHistory[materialId] || []), current].sort((left, right) => (right.version || 1) - (left.version || 1));
  }

  downloadWorkspaceMaterial(materialId: string, version?: number) {
    const material = version === undefined ? this.state.workspaceMaterials.find((item) => item.id === materialId) : this.workspaceMaterialVersions(materialId)?.find((item) => (item.version || 1) === version);
    return material ? readMaterialContent(material) : undefined;
  }

  compareWorkspaceMaterialVersions(materialId: string, fromVersion: number, toVersion: number) {
    return compareMaterialVersions(this.workspaceMaterialVersions(materialId), fromVersion, toVersion);
  }

  restoreWorkspaceMaterialVersion(materialId: string, version: number) {
    const current = this.state.workspaceMaterials.find((material) => material.id === materialId);
    const source = this.state.workspaceMaterialHistory[materialId]?.find((material) => (material.version || 1) === version);
    if (!current || !source) return undefined;
    const restored = this.restoreMaterialRecord("_workspace", materialId, current, source);
    this.state.workspaceMaterialHistory[materialId] = [...(this.state.workspaceMaterialHistory[materialId] || []), structuredClone(current)].slice(-20);
    this.state.workspaceMaterials = this.state.workspaceMaterials.map((material) => material.id === materialId ? restored : material);
    this.ports.persistGlobals(this.syncWorkspaceMaterialLinks(restored));
    return { material: restored, versions: this.workspaceMaterialVersions(materialId)! };
  }

  removeWorkspaceMaterialVersion(materialId: string, version: number) {
    const current = this.state.workspaceMaterials.find((material) => material.id === materialId);
    if (!current) return undefined;
    if ((current.version || 1) === version) return { code: "CURRENT_VERSION" as const };
    const history = this.state.workspaceMaterialHistory[materialId] || [];
    const removed = history.find((material) => (material.version || 1) === version);
    if (!removed) return undefined;
    this.state.workspaceMaterialHistory[materialId] = history.filter((material) => (material.version || 1) !== version);
    if (removed.storageKey && !this.allAgentSnapshotStorageKeys().has(removed.storageKey) && !this.workspaceStorageKeyInUse(removed.storageKey) && !this.allProjectStorageKeyInUse(removed.storageKey)) removeStoredMaterial(removed.storageKey);
    this.ports.persistGlobals();
    return { versions: this.workspaceMaterialVersions(materialId)! };
  }

  removeWorkspaceMaterial(materialId: string) {
    const material = this.state.workspaceMaterials.find((item) => item.id === materialId);
    if (!material) return undefined;
    const references = this.workspaceMaterialReferences(materialId) || [];
    if (references.length > 0) return { code: "WORKSPACE_MATERIAL_IN_USE" as const, references };
    const versions = [...(this.state.workspaceMaterialHistory[materialId] || []), material];
    const snapshotKeys = this.allAgentSnapshotStorageKeys();
    versions.forEach((item) => { if (item.storageKey && !snapshotKeys.has(item.storageKey)) removeStoredMaterial(item.storageKey); });
    this.state.workspaceMaterials = this.state.workspaceMaterials.filter((item) => item.id !== materialId);
    delete this.state.workspaceMaterialHistory[materialId];
    this.ports.persistGlobals();
    return { materials: this.workspaceMaterials() };
  }

  workspaceMaterialStorageStats(): MaterialStorageStats {
    const history = Object.values(this.state.workspaceMaterialHistory).flat();
    const ids = new Set(this.state.workspaceMaterials.flatMap((material) => material.id ? [material.id] : []));
    const snapshots = Object.values(this.state.agents).flatMap((state) => state.tasks).flatMap((task) => task.materialSnapshots || []).filter((snapshot) => ids.has(snapshot.materialId));
    return materialStorageStats([...this.state.workspaceMaterials, ...history, ...snapshots], this.state.workspaceMaterials.length, history.length, snapshots.length);
  }

  addProjectMaterial(projectId: string, input: ProjectMaterialInput) {
    const project = this.ports.get(projectId);
    if (!project) return undefined;
    const { contentBase64, storageKey: providedStorageKey, ...materialInput } = input;
    const existing = project.materials.find((material) => !material.workspaceMaterialId && !material.officialMaterialId && Boolean(input.name && material.name === input.name));
    const isHydratingInitialMaterial = Boolean(existing && !existing.id);
    const id = existing?.id || `material_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const now = new Date().toISOString();
    const createdAt = existing?.createdAt || now;
    const version = isHydratingInitialMaterial ? existing?.version || 1 : existing ? (existing.version || 1) + 1 : 1;
    if (existing && !isHydratingInitialMaterial) {
      const history = this.state.materialHistory[projectId] ||= {};
      history[id] = [...(history[id] || []), structuredClone({ ...existing, id, version: existing.version || 1, updatedAt: existing.updatedAt || existing.createdAt })].slice(-20);
    }
    let storageKey = providedStorageKey || existing?.storageKey;
    if (providedStorageKey) storedMaterialPath(providedStorageKey);
    if (contentBase64) {
      storageKey = join(safeSegment(projectId), `${id}-v${version}-${safeFileName(input.name || input.label)}`);
      const storagePath = storedMaterialPath(storageKey);
      mkdirSync(resolve(storagePath, ".."), { recursive: true });
      writeFileSync(storagePath, Buffer.from(contentBase64, "base64"));
    }
    const material = { ...existing, ...materialInput, purpose: materialInput.purpose || existing?.purpose || "constraint", sourceKind: materialInput.sourceKind || existing?.sourceKind || defaultMaterialSourceKind(materialInput.type), id, createdAt, updatedAt: now, version, ...(storageKey ? { storageKey } : {}) };
    project.materials = existing ? project.materials.map((item) => item.id === existing.id ? material : item) : [...project.materials, material];
    project.updatedAt = now;
    this.ports.persist(projectId);
    return project;
  }

  updateProjectImageMapping(projectId: string, materialId: string, input: unknown) {
    const project = this.ports.get(projectId);
    const current = project?.materials.find((item) => item.id === materialId);
    if (!project || !current) return undefined;
    if (!isRasterImage(current.mimeType) || !current.storageKey || current.purpose !== "asset" || current.workspaceMaterialId || current.officialMaterialId) {
      throw new ProjectServiceError("IMAGE_MAPPING_NOT_SUPPORTED", "请选择项目上传的 JPEG、PNG 或 WebP 图片，并将用途设为最终直接使用");
    }
    const parsed = input === null ? { success: true as const, data: undefined } : imageMappingSchema.safeParse(input);
    if (!parsed.success) throw new ProjectServiceError("INVALID_IMAGE_MAPPING", "作品映射字段不完整或排序超出范围");
    const history = this.state.materialHistory[projectId] ||= {};
    history[materialId] = [...(history[materialId] || []), structuredClone(current)].slice(-20);
    current.imageMapping = parsed.data;
    current.version = (current.version || 1) + 1;
    current.updatedAt = new Date().toISOString();
    project.updatedAt = current.updatedAt;
    this.ports.persist(projectId);
    return project;
  }

  addUploadedProjectMaterial(projectId: string, input: Omit<ProjectMaterialInput, "content" | "contentBase64" | "storageKey">, storageKey: string) {
    const path = storedMaterialPath(storageKey);
    if (!existsSync(path)) return undefined;
    const content = extractMaterialContent(path, input.name || input.label, input.mimeType || "", input.size);
    return this.addProjectMaterial(projectId, { ...input, content, storageKey });
  }

  removeProjectMaterial(projectId: string, materialId: string) {
    const project = this.ports.get(projectId);
    if (!project || !project.materials.some((material) => material.id === materialId)) return undefined;
    const material = project.materials.find((item) => item.id === materialId);
    if (material?.workspaceMaterialId || material?.officialMaterialId) {
      project.materials = project.materials.filter((item) => item.id !== materialId);
      if (this.state.materialHistory[projectId]) delete this.state.materialHistory[projectId][materialId];
      project.updatedAt = new Date().toISOString();
      this.ports.persist(projectId);
      return project;
    }
    const snapshotStorageKeys = this.agentSnapshotStorageKeys(projectId);
    const versions = [...(this.state.materialHistory[projectId]?.[materialId] || []), ...(material ? [material] : [])];
    versions.forEach((item) => { if (item.storageKey && !snapshotStorageKeys.has(item.storageKey)) removeStoredMaterial(item.storageKey); });
    project.materials = project.materials.filter((item) => item.id !== materialId);
    if (this.state.materialHistory[projectId]) delete this.state.materialHistory[projectId][materialId];
    project.updatedAt = new Date().toISOString();
    this.ports.persist(projectId);
    return project;
  }

  downloadProjectMaterial(projectId: string, materialId: string) {
    const material = this.ports.get(projectId)?.materials.find((item) => item.id === materialId);
    return material ? readMaterialContent(material) : undefined;
  }

  downloadProjectMaterialFile(projectId: string, materialId: string, filePath: string) {
    const file = this.ports.get(projectId)?.materials.find((item) => item.id === materialId)?.officialFiles?.find((item) => item.path === filePath);
    return file ? { content: Buffer.from(file.content, file.encoding || "utf8"), mimeType: file.mimeType, name: basename(file.path) } : undefined;
  }

  projectMaterialVersions(projectId: string, materialId: string) {
    const current = this.ports.get(projectId)?.materials.find((item) => item.id === materialId);
    if (!current) return undefined;
    return [...(this.state.materialHistory[projectId]?.[materialId] || []), current].sort((left, right) => (right.version || 1) - (left.version || 1));
  }

  downloadProjectMaterialVersion(projectId: string, materialId: string, version: number) {
    const material = this.projectMaterialVersions(projectId, materialId)?.find((item) => (item.version || 1) === version);
    return material ? readMaterialContent(material) : undefined;
  }

  projectMaterialStorageStats(projectId: string): MaterialStorageStats | undefined {
    const project = this.ports.get(projectId);
    if (!project) return undefined;
    const history = Object.values(this.state.materialHistory[projectId] || {}).flat();
    const snapshots = (this.state.agents[projectId]?.tasks || []).flatMap((task) => task.materialSnapshots || []);
    return materialStorageStats([...project.materials, ...history, ...snapshots], project.materials.length, history.length, snapshots.length);
  }

  removeProjectMaterialVersion(projectId: string, materialId: string, version: number) {
    const project = this.ports.get(projectId);
    const current = project?.materials.find((material) => material.id === materialId);
    if (!project || !current) return undefined;
    if ((current.version || 1) === version) return { code: "CURRENT_VERSION" as const };
    const history = this.state.materialHistory[projectId]?.[materialId] || [];
    const removed = history.find((material) => (material.version || 1) === version);
    if (!removed) return undefined;
    this.state.materialHistory[projectId][materialId] = history.filter((material) => (material.version || 1) !== version);
    if (removed.storageKey && !this.agentSnapshotStorageKeys(projectId).has(removed.storageKey) && !this.projectStorageKeyInUse(projectId, removed.storageKey) && !this.workspaceStorageKeyInUse(removed.storageKey)) removeStoredMaterial(removed.storageKey);
    project.updatedAt = new Date().toISOString();
    this.ports.persist(projectId);
    return { project, versions: this.projectMaterialVersions(projectId, materialId)! };
  }

  restoreProjectMaterialVersion(projectId: string, materialId: string, version: number) {
    const project = this.ports.get(projectId);
    const current = project?.materials.find((material) => material.id === materialId);
    const source = this.state.materialHistory[projectId]?.[materialId]?.find((material) => (material.version || 1) === version);
    if (!project || !current || !source) return undefined;
    const sourceBytes = source.storageKey ? (() => { const path = storedMaterialPath(source.storageKey!); return existsSync(path) ? readFileSync(path) : undefined; })() : undefined;
    if (source.storageKey && !sourceBytes) return undefined;
    const nextVersion = (current.version || 1) + 1;
    const now = new Date().toISOString();
    const history = this.state.materialHistory[projectId] ||= {};
    history[materialId] = [...(history[materialId] || []), structuredClone(current)].slice(-20);
    let storageKey: string | undefined;
    if (sourceBytes) {
      storageKey = join(safeSegment(projectId), `${materialId}-v${nextVersion}-${safeFileName(source.name || source.label)}`);
      const targetPath = storedMaterialPath(storageKey);
      mkdirSync(resolve(targetPath, ".."), { recursive: true });
      writeFileSync(targetPath, sourceBytes);
    }
    const restored: Material = { ...source, id: materialId, workspaceMaterialId: undefined, officialMaterialId: undefined, createdAt: current.createdAt, updatedAt: now, version: nextVersion, ...(storageKey ? { storageKey } : { storageKey: undefined }) };
    project.materials = project.materials.map((material) => material.id === materialId ? restored : material);
    project.updatedAt = now;
    this.ports.persist(projectId);
    return { project, versions: this.projectMaterialVersions(projectId, materialId)! };
  }

  compareProjectMaterialVersions(projectId: string, materialId: string, fromVersion: number, toVersion: number): MaterialVersionComparison | undefined {
    return compareMaterialVersions(this.projectMaterialVersions(projectId, materialId), fromVersion, toVersion);
  }

  captureAgentTaskMaterials(projectId: string, taskId: string): MaterialSnapshot[] | undefined {
    const project = this.ports.get(projectId);
    const state = this.ports.agentStatus(projectId);
    const task = state?.tasks.find((item) => item.id === taskId);
    if (!project || !state || !task) return undefined;
    const materials = task.materialIds !== undefined ? project.materials.filter((material) => material.id && task.materialIds?.includes(material.id)) : project.materials;
    const capturedAt = new Date().toISOString();
    task.materialSnapshots = materials.flatMap((material) => material.id ? [{ materialId: material.id, version: material.version || 1, type: material.type, purpose: material.purpose || "constraint", sourceKind: material.sourceKind || defaultMaterialSourceKind(material.type), sourceUrl: material.sourceUrl, label: material.label, name: material.name, size: material.size, mimeType: material.mimeType, content: material.content, storageKey: material.storageKey, imageMapping: material.imageMapping ? structuredClone(material.imageMapping) : undefined, officialFiles: material.officialFiles ? structuredClone(material.officialFiles) : undefined, capturedAt }] : []);
    this.ports.persist(projectId);
    publishAgentState(projectId, state);
    return task.materialSnapshots;
  }

  downloadAgentTaskMaterial(projectId: string, taskId: string, materialId: string) {
    const snapshot = this.ports.agentStatus(projectId)?.tasks.find((task) => task.id === taskId)?.materialSnapshots?.find((item) => item.materialId === materialId);
    return snapshot ? readMaterialContent(snapshot) : undefined;
  }

  downloadAgentTaskMaterialFile(projectId: string, taskId: string, materialId: string, filePath: string) {
    const file = this.ports.agentStatus(projectId)?.tasks.find((task) => task.id === taskId)?.materialSnapshots?.find((item) => item.materialId === materialId)?.officialFiles?.find((item) => item.path === filePath);
    return file ? { content: Buffer.from(file.content, file.encoding || "utf8"), mimeType: file.mimeType, name: basename(file.path) } : undefined;
  }

  restoreMaterialRecord(namespace: string, materialId: string, current: Material, source: Material) {
    const sourceBytes = source.storageKey ? (() => { const path = storedMaterialPath(source.storageKey!); return existsSync(path) ? readFileSync(path) : undefined; })() : undefined;
    if (source.storageKey && !sourceBytes) throw new Error("素材历史文件已丢失");
    const nextVersion = (current.version || 1) + 1;
    const now = new Date().toISOString();
    let storageKey: string | undefined;
    if (sourceBytes) {
      storageKey = join(namespace, `${materialId}-v${nextVersion}-${safeFileName(source.name || source.label)}`);
      const targetPath = storedMaterialPath(storageKey);
      mkdirSync(resolve(targetPath, ".."), { recursive: true });
      writeFileSync(targetPath, sourceBytes);
    }
    return { ...structuredClone(source), id: materialId, createdAt: current.createdAt, updatedAt: now, version: nextVersion, ...(storageKey ? { storageKey } : { storageKey: undefined }) };
  }

  agentSnapshotStorageKeys(projectId: string) {
    return new Set((this.state.agents[projectId]?.tasks || []).flatMap((task) => task.materialSnapshots || []).flatMap((snapshot) => snapshot.storageKey ? [snapshot.storageKey] : []));
  }

  projectStorageKeyInUse(projectId: string, storageKey: string) {
    const current = this.ports.get(projectId)?.materials || [];
    const history = Object.values(this.state.materialHistory[projectId] || {}).flat();
    return [...current, ...history].some((material) => material.storageKey === storageKey);
  }

  workspaceStorageKeyInUse(storageKey: string) {
    return [...this.state.workspaceMaterials, ...Object.values(this.state.workspaceMaterialHistory).flat()].some((material) => material.storageKey === storageKey);
  }

  allProjectStorageKeyInUse(storageKey: string) {
    const current = this.state.projects.flatMap((project) => project.materials);
    const history = Object.values(this.state.materialHistory).flatMap((projectHistory) => Object.values(projectHistory).flat());
    return [...current, ...history].some((material) => material.storageKey === storageKey);
  }

  allAgentSnapshotStorageKeys() {
    return new Set(Object.values(this.state.agents).flatMap((state) => state.tasks).flatMap((task) => task.materialSnapshots || []).flatMap((snapshot) => snapshot.storageKey ? [snapshot.storageKey] : []));
  }

  syncWorkspaceMaterialLinks(material: Material) {
    const changed: string[] = [];
    if (!material.id) return changed;
    this.state.projects.forEach((project) => {
      const link = project.materials.find((item) => item.workspaceMaterialId === material.id);
      if (!link) return;
      if ((link.version || 1) !== (material.version || 1)) {
        const history = this.state.materialHistory[project.id] ||= {};
        history[link.id!] = [...(history[link.id!] || []), structuredClone(link)].slice(-20);
      }
      project.materials = project.materials.map((item) => item.workspaceMaterialId === material.id ? { ...structuredClone(material), id: item.id, workspaceMaterialId: material.id, purpose: item.purpose || material.purpose || "constraint", createdAt: item.createdAt || material.createdAt } : item);
      project.updatedAt = material.updatedAt;
      changed.push(project.id);
    });
    return changed;
  }
}
