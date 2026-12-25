import { getOfficialMaterial } from "../domain/material/officialCatalog";
import type { DesignSystem, Material, OfficialMaterial, ResourceReference } from "../domain/project/types";
import type { PersistedState } from "../server/stateStore";
import { ProjectServiceError } from "./projectServiceHelpers";

export function workspaceLink(source: Material, id: string, purpose = source.purpose || "constraint", createdAt = new Date().toISOString()): Material {
  return { ...structuredClone(source), id, workspaceMaterialId: id, purpose, createdAt };
}

export function officialLink(source: OfficialMaterial, files: OfficialMaterial["files"], purpose = source.purpose || "reference", createdAt = new Date().toISOString()): Material {
  return { ...structuredClone(source), id: source.id, officialMaterialId: source.id, officialFiles: structuredClone(files), purpose, createdAt };
}

export function designSystemLink(source: DesignSystem, createdAt = new Date().toISOString()): Material {
  const preview = source.files.find(file => file.role === "preview");
  if (!preview) throw new ProjectServiceError("DESIGN_SYSTEM_INVALID", "设计体系缺少预览文件，请重新选择。");
  return {
    id: `design_system_material_${source.id}`, designSystemId: source.id, type: "prototype", purpose: "reference", sourceKind: "prototype",
    label: source.name, name: preview.path, mimeType: preview.mimeType, content: preview.content,
    size: source.files.reduce((total, file) => total + file.size, 0), version: 1,
    officialFiles: structuredClone(source.files), createdAt, updatedAt: source.updatedAt
  };
}

export function resolveDraftResources(refs: ResourceReference[], state: Pick<PersistedState, "workspaceMaterials" | "designSystems">): Material[] {
  const unique = new Map(refs.map(ref => [`${ref.kind}:${ref.id}`, ref]));
  return Array.from(unique.values(), ({ kind, id }) => {
    if (kind === "workspace") {
      const source = state.workspaceMaterials.find(item => item.id === id);
      if (source) return workspaceLink(source, id, source.purpose || (source.type === "asset" ? "asset" : "constraint"));
    } else if (kind === "official") {
      const source = getOfficialMaterial(id);
      if (source && ["image", "illustration", "ui-kit", "icon"].includes(source.category)) {
        const files = source.files.filter(file => file.role !== "preview");
        return officialLink(source, files.length ? files : source.files, "asset");
      }
    } else {
      const source = state.designSystems.find(item => item.id === id && item.status === "published");
      if (source) return designSystemLink(source);
    }
    throw new ProjectServiceError("RESOURCE_UNAVAILABLE", `所选资源已失效（${id}），请移除后重新选择。`);
  });
}
