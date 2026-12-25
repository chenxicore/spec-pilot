import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { materializeState, type PersistedState } from "../server/stateStore";
import { type WorkspaceResourceBundle, importedResourceName, parseWorkspaceResourceBundle, remapWorkspaceBundleMaterial, safeFileName, storedMaterialPath, uniqueImportedId } from "./projectServiceHelpers";

export type ProjectResourceTransferServiceState = Pick<PersistedState, "workspaceMaterials" | "workspaceMaterialHistory" | "designSystems" | "projectTemplates" | "prototypeStarters" | "companyTemplates">;
export type ProjectResourceTransferServicePorts = { commitResources(next: ProjectResourceTransferServiceState): void };

export class ProjectResourceTransferService {
  constructor(private readonly state: ProjectResourceTransferServiceState, private readonly ports: ProjectResourceTransferServicePorts) {}

  backupWorkspaceResources(): WorkspaceResourceBundle {
    const records = [...this.state.workspaceMaterials, ...Object.values(this.state.workspaceMaterialHistory).flat()];
    const files: WorkspaceResourceBundle["files"] = {};
    records.forEach((record) => {
      if (!record.storageKey || files[record.storageKey]) return;
      const path = storedMaterialPath(record.storageKey);
      if (!existsSync(path)) throw new Error(`工作区素材文件已丢失：${record.name || record.label}`);
      files[record.storageKey] = { name: record.name || record.label, mimeType: record.mimeType || "application/octet-stream", contentBase64: readFileSync(path).toString("base64") };
    });
    return { format: "specpilot-workspace-resources", version: 1, exportedAt: new Date().toISOString(), workspaceMaterials: structuredClone(materializeState(this.state.workspaceMaterials)), workspaceMaterialHistory: structuredClone(materializeState(this.state.workspaceMaterialHistory)), designSystems: structuredClone(materializeState(this.state.designSystems)), projectTemplates: structuredClone(materializeState(this.state.projectTemplates)), prototypeStarters: structuredClone(materializeState(this.state.prototypeStarters)), companyTemplates: structuredClone(materializeState(this.state.companyTemplates)), files };
  }

  importWorkspaceResources(input: unknown) {
    const bundle = parseWorkspaceResourceBundle(input);
    const next = structuredClone({ workspaceMaterials: this.state.workspaceMaterials, workspaceMaterialHistory: this.state.workspaceMaterialHistory, designSystems: this.state.designSystems, projectTemplates: this.state.projectTemplates, prototypeStarters: this.state.prototypeStarters, companyTemplates: this.state.companyTemplates });
    const materialIdMap = new Map<string, string>();
    const storageMap = new Map<string, string>();
    const writtenPaths: string[] = [];
    const allMaterialRecords = [...bundle.workspaceMaterials, ...Object.values(bundle.workspaceMaterialHistory).flat()];
    allMaterialRecords.forEach((material) => { if (material.id && !materialIdMap.has(material.id)) materialIdMap.set(material.id, `workspace_material_${Date.now()}_${materialIdMap.size}_${Math.random().toString(36).slice(2, 8)}`); });
    Object.keys(bundle.files).forEach((oldKey, index) => storageMap.set(oldKey, join("_workspace", `import-${Date.now()}-${index + 1}-${safeFileName(bundle.files[oldKey].name)}`)));
    try {
      storageMap.forEach((newKey, oldKey) => {
        const file = bundle.files[oldKey];
        const path = storedMaterialPath(newKey); mkdirSync(resolve(path, ".."), { recursive: true }); writeFileSync(path, Buffer.from(file.contentBase64, "base64")); writtenPaths.push(path);
      });
      const importedMaterials = bundle.workspaceMaterials.map((material) => remapWorkspaceBundleMaterial(material, materialIdMap, storageMap));
      const importedHistory = Object.fromEntries(Object.entries(bundle.workspaceMaterialHistory).map(([oldId, versions]) => [materialIdMap.get(oldId) || oldId, versions.map((material) => remapWorkspaceBundleMaterial(material, materialIdMap, storageMap))]));
      const designSystemIds = new Set(next.designSystems.map((item) => item.id));
      const templateIds = new Set(next.projectTemplates.map((item) => item.id));
      const starterIds = new Set(next.prototypeStarters.map((item) => item.id));
      const companyIds = new Set(next.companyTemplates.map((item) => item.id));
      const designSystemNames = next.designSystems.map((item) => item.name);
      const templateNames = next.projectTemplates.map((item) => item.name);
      const importedDesignSystems = bundle.designSystems.map((item) => ({ ...structuredClone(item), id: uniqueImportedId(item.id, "design_system", designSystemIds), name: importedResourceName(item.name, designSystemNames) }));
      const importedTemplates = bundle.projectTemplates.map((item) => ({ ...structuredClone(item), id: uniqueImportedId(item.id, "project_template", templateIds), name: importedResourceName(item.name, templateNames) }));
      const importedStarters = bundle.prototypeStarters.map((item) => ({ ...structuredClone(item), id: uniqueImportedId(item.id, "prototype_starter", starterIds), name: importedResourceName(item.name, next.prototypeStarters.map((starter) => starter.name)) }));
      const importedCompanyTemplates = bundle.companyTemplates.map((item) => ({ ...structuredClone(item), id: uniqueImportedId(item.id, "company_template", companyIds), name: importedResourceName(item.name, next.companyTemplates.map((template) => template.name)) }));
      next.workspaceMaterials = [...importedMaterials, ...next.workspaceMaterials];
      next.workspaceMaterialHistory = { ...next.workspaceMaterialHistory, ...importedHistory };
      next.designSystems = [...importedDesignSystems, ...next.designSystems];
      next.projectTemplates = [...importedTemplates, ...next.projectTemplates];
      next.prototypeStarters = [...importedStarters, ...next.prototypeStarters];
      next.companyTemplates = [...importedCompanyTemplates, ...next.companyTemplates];
      this.ports.commitResources(next); Object.assign(this.state, next);
      return { materials: importedMaterials.length, materialVersions: Object.values(importedHistory).flat().length, designSystems: importedDesignSystems.length, projectTemplates: importedTemplates.length, companyTemplates: importedCompanyTemplates.length };
    } catch (error) { writtenPaths.forEach((path) => rmSync(path, { force: true })); throw error; }
  }
}
