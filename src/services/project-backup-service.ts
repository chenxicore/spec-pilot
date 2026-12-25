import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Material, MaterialSnapshot, Project, ProjectTruth } from '../domain/project/types';
import { materializeState, type PersistedState } from '../server/stateStore';
import { normalizeCompanyTemplateFiles } from '../domain/project/companyTemplate';
import { parseProjectBackup, projectBackupStorageKeys, remapBackupProject, remapBackupAgent, remapBackupImprovementRun, remapMaterialHistory, importedProjectName, materialStorageRoot, projectWorkspacePath, safeSegment, safeFileName, storedMaterialPath, type ProjectBackup } from './projectServiceHelpers';
type BackupContext = { state: PersistedState; get: (projectId: string) => Project | undefined; buildTruth: (project: Project, state: PersistedState) => ProjectTruth; commit: (state: PersistedState, projectId: string) => void };

export function backupProject(context: BackupContext, projectId: string): ProjectBackup | undefined {
    const project = context.get(projectId);
    if (!project) return undefined;
    const agent = context.state.agents[projectId];
    const agentCheckpoints = context.state.agentCheckpoints[projectId] || [];
    const materialHistory = context.state.materialHistory[projectId] || {};
    const records: Array<Material | MaterialSnapshot> = [
      ...project.materials,
      ...Object.values(materialHistory).flat(),
      ...(agent?.tasks || []).flatMap((task) => task.materialSnapshots || []),
      ...agentCheckpoints.flatMap((checkpoint) => checkpoint.tasks).flatMap((task) => task.materialSnapshots || [])
    ];
    const files: ProjectBackup["files"] = {};
    for (const record of records) {
      if (!record.storageKey || files[record.storageKey]) continue;
      const path = storedMaterialPath(record.storageKey);
      if (!existsSync(path)) throw new Error(`项目素材文件已丢失：${record.name || record.label}`);
      files[record.storageKey] = { name: record.name || record.label, mimeType: record.mimeType || "application/octet-stream", contentBase64: readFileSync(path).toString("base64") };
    }
    return {
      format: "specpilot-project-backup",
      version: 1,
      exportedAt: new Date().toISOString(),
      project: structuredClone(materializeState(project)),
      deliverables: structuredClone(materializeState(context.state.deliverables[projectId] || [])),
      agent: agent ? structuredClone(materializeState(agent)) : undefined,
      agentCheckpoints: structuredClone(materializeState(agentCheckpoints)),
      revisions: structuredClone(materializeState(context.state.revisions[projectId] || [])),
      deliverableHistory: structuredClone(materializeState(context.state.deliverableHistory[projectId] || {})),
      deliverableComments: structuredClone(materializeState(context.state.deliverableComments[projectId] || {})),
      review: context.state.reviews[projectId] ? structuredClone(materializeState(context.state.reviews[projectId])) : undefined,
      improvementRuns: structuredClone(materializeState(context.state.improvementRuns[projectId] || [])),
      materialHistory: structuredClone(materializeState(materialHistory)),
      files
    };
  }

export function importProjectBackup(context: BackupContext, input: unknown) {
    const backup = parseProjectBackup(input);
    const newProjectId = `project_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const workspacePath = projectWorkspacePath(newProjectId);
    const storageMap = new Map<string, string>();
    const referencedKeys = projectBackupStorageKeys(backup);
    for (const storageKey of referencedKeys) {
      if (!backup.files[storageKey]) throw new Error(`备份缺少素材文件：${storageKey}`);
      storageMap.set(storageKey, join(safeSegment(newProjectId), `${storageMap.size + 1}-${safeFileName(backup.files[storageKey].name)}`));
    }
    const projectDirectory = join(materialStorageRoot(), safeSegment(newProjectId));
    try {
      mkdirSync(workspacePath, { recursive: true });
      for (const [oldKey, newKey] of storageMap) {
        const file = backup.files[oldKey];
        const path = storedMaterialPath(newKey);
        mkdirSync(resolve(path, ".."), { recursive: true });
        writeFileSync(path, Buffer.from(file.contentBase64, "base64"));
      }
      const next = materializeState(context.state);
      const now = new Date().toISOString();
      const project = remapBackupProject(backup.project, newProjectId, storageMap, importedProjectName(backup.project.name, next.projects.map((item) => item.name)), now, workspacePath);
      if (project.companyTemplate?.capability === "code") {
        for (const file of normalizeCompanyTemplateFiles(project.companyTemplate.files)) {
          const target = join(workspacePath, file.path);
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, Buffer.from(file.content, file.encoding || "utf8"));
        }
      }
      next.projects = [project, ...next.projects];
      if (backup.deliverables.length) next.deliverables[newProjectId] = structuredClone(backup.deliverables).map(item => item.id === "task" ? { ...item, linkedTaskIds: [], executionStatus: "idle" } : item);
      if (backup.agent) next.agents[newProjectId] = remapBackupAgent(backup.agent, newProjectId, storageMap, workspacePath);
      if (backup.agentCheckpoints.length) next.agentCheckpoints[newProjectId] = backup.agentCheckpoints.map((checkpoint) => remapBackupAgent(checkpoint, newProjectId, storageMap, workspacePath));
      if (backup.revisions.length) next.revisions[newProjectId] = backup.revisions.map((revision) => ({ ...structuredClone(revision), projectId: newProjectId }));
      if (Object.keys(backup.deliverableHistory).length) next.deliverableHistory[newProjectId] = structuredClone(backup.deliverableHistory);
      if (Object.keys(backup.deliverableComments).length) next.deliverableComments[newProjectId] = structuredClone(backup.deliverableComments);
      if (backup.review) next.reviews[newProjectId] = { ...structuredClone(backup.review), projectId: newProjectId };
      if (backup.improvementRuns?.length) next.improvementRuns[newProjectId] = backup.improvementRuns.map((run) => remapBackupImprovementRun(run, newProjectId));
      if (Object.keys(backup.materialHistory).length) next.materialHistory[newProjectId] = remapMaterialHistory(backup.materialHistory, storageMap);
      project.truth = context.buildTruth(project, next);
      context.commit(next, newProjectId);
      Object.assign(context.state, next);
      return project;
    } catch (error) {
      rmSync(projectDirectory, { recursive: true, force: true });
      rmSync(workspacePath, { recursive: true, force: true });
      throw error;
    }
  }
