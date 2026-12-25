import { useState } from "react";
import { LibraryBig, Paperclip } from "lucide-react";
import type { Material, MaterialPurpose, DesignSystem, OfficialMaterial, ResourceReference } from "../../../src/domain/project/types";
import { WorkbenchButton } from "./antd-controls";
import { ComposerToolDialog } from "./ComposerToolDialog";
import { ConversationResourcePicker, type ConversationResourceTab } from "./ConversationResourcePicker";
import { getWorkspaceMaterials, getOfficialMaterials, getDesignSystems } from "./api";
import { materialDisplayName, materialPurposeLabel, materialSourceLabel } from "./materialHelpers";

export type ComposerResource = ResourceReference & { label: string; purpose?: MaterialPurpose; paths?: string[] };

export function ComposerResourceActions({ fileInputId, disabled, draft = false, isSelected, onSelect }: {
  fileInputId: string;
  disabled: boolean;
  draft?: boolean;
  isSelected: (kind: ConversationResourceTab, id: string) => boolean;
  onSelect: (item: ComposerResource) => void | Promise<void>;
}) {
  const [resourcePickerOpen, setResourcePickerOpen] = useState(false);
  const [resourcePickerTab, setResourcePickerTab] = useState<ConversationResourceTab>("workspace");
  const [resourcePickerQuery, setResourcePickerQuery] = useState("");
  const [workspaceResources, setWorkspaceResources] = useState<Material[] | null>(null);
  const [officialResources, setOfficialResources] = useState<OfficialMaterial[] | null>(null);
  const [designSystemResources, setDesignSystemResources] = useState<DesignSystem[] | null>(null);
  const [resourcePickerError, setResourcePickerError] = useState("");
  const [isLoadingResources, setIsLoadingResources] = useState(false);
  const [linkingResourceKey, setLinkingResourceKey] = useState("");
  async function openResourcePicker() {
    if (resourcePickerOpen) { setResourcePickerOpen(false); return; }
    setResourcePickerOpen(true); setResourcePickerError("");
    if (workspaceResources && officialResources && designSystemResources) return;
    setIsLoadingResources(true);
    try {
      const [workspaceResult, officialResult, designSystemResult] = await Promise.all([getWorkspaceMaterials(), getOfficialMaterials(), getDesignSystems()]);
      setWorkspaceResources(workspaceResult.materials.filter((material) => Boolean(material.id)));
      setOfficialResources(officialResult.materials.filter((material) => ["image", "illustration", "ui-kit", "icon"].includes(material.category)));
      setDesignSystemResources(designSystemResult.designSystems.filter((system) => system.status === "published"));
    } catch (requestError) {
      setResourcePickerError(requestError instanceof Error ? requestError.message : "项目资源读取失败");
    } finally {
      setIsLoadingResources(false);
    }
  }
  async function select(kind: ConversationResourceTab, id: string) {
    if (linkingResourceKey || disabled || isSelected(kind, id)) return;
    setLinkingResourceKey(`${kind}:${id}`);
    setResourcePickerError("");
    try {
      if (kind === "workspace") {
        const material = workspaceResources?.find(item => item.id === id);
        if (material) await onSelect({ kind, id, label: materialDisplayName(material), purpose: material.purpose || (material.type === "asset" ? "asset" : "constraint") });
      } else if (kind === "official") {
        const material = officialResources?.find(item => item.id === id);
        if (material) {
          const files = material.files.filter(file => file.role !== "preview");
          await onSelect({ kind, id, label: material.label, paths: (files.length ? files : material.files).map(file => file.path) });
        }
      } else {
        const system = designSystemResources?.find(item => item.id === id);
        if (system) await onSelect({ kind, id, label: system.name });
      }
    } catch (error) {
      setResourcePickerError(error instanceof Error ? error.message : "项目资源加入失败");
    } finally {
      setLinkingResourceKey("");
    }
  }
  const normalizedResourceQuery = resourcePickerQuery.trim().toLowerCase();
  const visibleWorkspaceResources = (workspaceResources || []).filter((material) => `${materialDisplayName(material)} ${materialSourceLabel(material.sourceKind)} ${materialPurposeLabel(material.purpose)}`.toLowerCase().includes(normalizedResourceQuery));
  const visibleOfficialResources = (officialResources || []).filter((material) => `${material.label} ${material.description} ${material.tags.join(" ")}`.toLowerCase().includes(normalizedResourceQuery));
  const visibleDesignSystems = (designSystemResources || []).filter((system) => `${system.name} ${system.description} ${system.tags.join(" ")}`.toLowerCase().includes(normalizedResourceQuery));
  return <>
    <WorkbenchButton type="button" data-composer-action disabled={disabled} onClick={() => document.getElementById(fileInputId)?.click()}><Paperclip size={15} />添加文件</WorkbenchButton>
    <WorkbenchButton type="button" data-composer-action aria-expanded={resourcePickerOpen} disabled={disabled} onClick={() => void openResourcePicker()}><LibraryBig size={15} />使用已有资源</WorkbenchButton>
    <ComposerToolDialog title="使用已有资源" open={resourcePickerOpen} onClose={() => setResourcePickerOpen(false)}><ConversationResourcePicker open={resourcePickerOpen} draft={draft} isSelected={isSelected} tab={resourcePickerTab} setTab={setResourcePickerTab} query={resourcePickerQuery} setQuery={setResourcePickerQuery} workspaceResources={visibleWorkspaceResources} officialResources={visibleOfficialResources} designSystems={visibleDesignSystems} loading={isLoadingResources} error={resourcePickerError} linkingResourceKey={linkingResourceKey} onLink={(kind, id) => void select(kind, id)} onClose={() => setResourcePickerOpen(false)} /></ComposerToolDialog>
  </>;
}
