import { Tag, Button, Segmented, Skeleton, Tabs, Flex, Typography, Upload as FileUpload, type UploadRef } from "antd";
import { DeferredPanel, WorkbenchButton, WorkbenchViewport, WorkbenchCheckbox, WorkbenchInput, WorkbenchModal, WorkbenchSelect, WorkbenchTextArea, confirmWorkbenchAction, WorkbenchEmpty, WorkbenchSurface } from "./antd-controls";
import {
  ArrowRight,
  Check,
  Code2,
  Download,
  FileText,
  FolderOpen,
  LayoutTemplate,
  Plus,
  Settings2,
  Share2,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { lazy, useEffect, useRef, useState } from "react";
import { useSessionViewState, useViewScroll } from "./use-session-view-state";
import { PageHeading } from "./page-heading";
import {
  addProjectMaterial,
  addWorkspaceMaterial,
  compareProjectMaterialVersions,
  compareWorkspaceMaterialVersions,
  deleteDesignSystem,
  deleteProjectTemplate,
  deletePrototypeStarter,
  generateDesignSystem,
  generateProjectTemplate,
  getDesignSystems,
  getOfficialMaterials,
  getProjectMaterialReferences,
  getProjectMaterialStorageStats,
  getProjectMaterialVersions,
  getProjectTemplateReadiness,
  getProjectTemplates,
  getPrototypeStarters,
  getRuntimeReadiness,
  getWorkspaceMaterialReferences,
  getWorkspaceMaterials,
  getWorkspaceMaterialStorageStats,
  getWorkspaceMaterialVersions,
  linkDesignSystem,
  linkOfficialMaterial,
  linkWorkspaceMaterial,
  listProjects,
  publishDesignSystem,
  publishProjectTemplate,
  publishPrototypeStarter,
  removeProjectMaterial,
  removeProjectMaterialVersion,
  removeWorkspaceMaterial,
  removeWorkspaceMaterialVersion,
  restoreProjectMaterialVersion,
  restoreWorkspaceMaterialVersion,
  updateDesignSystem,
  updateProjectTemplate,
  updatePrototypeStarter,
  uploadProjectMaterial,
  uploadWorkspaceMaterial,
} from "./api";
import type {
  CompanyTemplate,
  Deliverable,
  DesignSystem,
  Material,
  MaterialPurpose,
  MaterialSourceKind,
  MaterialStorageStats,
  MaterialType,
  MaterialVersionComparison,
  OfficialMaterial,
  OfficialMaterialCategory,
  Project,
  ProjectTemplate,
  ProjectType,
  PrototypeStarter,
  RuntimeReadiness,
} from "../../../src/domain/project/types";
import { isRasterImage } from "../../../src/domain/material/imageMapping";
import { ImageMappingEditor } from "./ImageMappingEditor";
import {
  type DesignSystemEditor,
  type ProjectTemplateEditor,
  type PrototypeStarterEditor,
  designSystemEditorInput,
  designSystemEditorValue,
  designSystemFileUrl,
  formatBytes,
  materialAccept,
  materialDisplayName,
  materialPurposeLabel,
  materialPurposeOptions,
  materialSourceLabel,
  materialSourceOptions,
  materialTypeForSource,
  materialUploadTypeForSource,
  officialFileRoleLabel,
  officialFileUrl,
  officialMaterialMeta,
  officialThumbnailUrl,
  projectTemplateEditorInput,
  projectTemplateEditorValue,
  prototypeStarterEditorInput,
  prototypeStarterEditorValue,
  prototypeStarterFileUrl,
} from "./materialHelpers";

const LazyCompanyTemplateLibrary = lazy(() => import("./CompanyTemplateLibrary").then(({ CompanyTemplateLibrary }) => ({ default: CompanyTemplateLibrary })));


export type MaterialLibraryScope = "official" | "workspace" | "project";
export type ResourceLibraryScope = MaterialLibraryScope | "user";
export type ResourceLibraryKind = "materials" | "design-systems" | "templates";
export type OfficialTemplateCategory = "website" | "saas" | "data" | "collaboration" | "commerce" | "mobile" | "ai";
export type OfficialResourceFilter = { id: string; label: string; categories?: OfficialMaterialCategory[]; templateCategory?: OfficialTemplateCategory };

export const officialTemplateCategoryOptions: Array<{ id: OfficialTemplateCategory; label: string }> = [
  { id: "website", label: "官网与营销" },
  { id: "saas", label: "SaaS 与后台" },
  { id: "data", label: "数据与运营" },
  { id: "collaboration", label: "协作与研发" },
  { id: "commerce", label: "电商与交易" },
  { id: "mobile", label: "移动端与游戏" },
  { id: "ai", label: "AI 与工具" }
];

export function officialTemplateCategory(material: OfficialMaterial): OfficialTemplateCategory {
  if (material.templateProfile?.category) return material.templateProfile.category;
  const haystack = `${material.id} ${material.label} ${material.description} ${material.tags.join(" ")}`.toLowerCase();
  if (/(ai|agent|智能体|llm|对话)/i.test(haystack)) return "ai";
  if (/(电商|商城|购物车|结算|交易)/i.test(haystack)) return "commerce";
  if (/(移动端|app|小程序|游戏|益智|答题|闯关|打卡)/i.test(haystack)) return "mobile";
  if (/(官网|品牌|作品集|摄影|产品介绍|首页|定价|套餐|转化)/i.test(haystack)) return "website";
  if (/(github|研发|版本|文档|知识库|api手册|notion|协作|wiki|看板|项目管理)/i.test(haystack)) return "collaboration";
  if (/(数据|bi|统计|分析|指标|监控|大盘|okr|目标|经营|运营)/i.test(haystack)) return "data";
  return "saas";
}

export const resourceLibraryConfig: Record<ResourceLibraryKind, { title: string; categories: OfficialMaterialCategory[]; searchLabel: string; searchPlaceholder: string; filters: OfficialResourceFilter[] }> = {
  materials: { title: "素材库", categories: ["image", "illustration", "ui-kit", "icon"], searchLabel: "搜索内置素材", searchPlaceholder: "搜索图片、按钮或图标", filters: [{ id: "all", label: "全部" }, { id: "images", label: "图片", categories: ["image", "illustration"] }, { id: "buttons", label: "按钮", categories: ["ui-kit"] }, { id: "icons", label: "图标", categories: ["icon"] }] },
  "design-systems": { title: "设计体系", categories: ["theme-kit"], searchLabel: "搜索设计体系", searchPlaceholder: "搜索视觉体系", filters: [{ id: "all", label: "全部" }, { id: "theme-kit", label: "视觉体系", categories: ["theme-kit"] }] },
  templates: { title: "模板库", categories: ["page-kit"], searchLabel: "搜索官方原型模板", searchPlaceholder: "搜索模板名称、场景或标签", filters: [{ id: "all", label: "全部" }, ...officialTemplateCategoryOptions.map((option) => ({ id: option.id, label: option.label, templateCategory: option.id }))] }
};

export function MaterialsPage({ kind, project, currentStarterId, onProjectChange, onOpenProject, onCreateProject, onConfigureAgent, onUseOfficialTemplate, onUseCompanyTemplate, onUseProjectTemplate }: { kind: ResourceLibraryKind; project: Project | null; currentStarterId?: string; onProjectChange: (project: Project) => void; onOpenProject?: (project: Project) => void; onCreateProject: () => void; onConfigureAgent?: () => void; onUseOfficialTemplate?: (template: OfficialMaterial) => void; onUseCompanyTemplate?: (template: CompanyTemplate) => void; onUseProjectTemplate?: (template: ProjectTemplate) => void }) {
  const library = resourceLibraryConfig[kind];
  const managesUserMaterials = kind === "materials";
  const [scope, setScope] = useSessionViewState<MaterialLibraryScope>(`${kind}:scope`, "official");
  const [officialMaterials, setOfficialMaterials] = useState<OfficialMaterial[]>([]);
  const [officialCategory, setOfficialCategory] = useSessionViewState<string>(`${kind}:category`, "all");
  const [officialTemplateSort, setOfficialTemplateSort] = useSessionViewState<"recommended" | "name">(`${kind}:sort`, "recommended");
  const [officialSearch, setOfficialSearch] = useSessionViewState<string>(`${kind}:search`, "");
  const [selectedOfficialId, setSelectedOfficialId] = useState("");
  const [officialDetailTab, setOfficialDetailTab] = useState<"preview" | "files">("preview");
  const [officialPreviewViewport, setOfficialPreviewViewport] = useState<"desktop" | "tablet" | "mobile">("desktop");
  const [designSystems, setDesignSystems] = useState<DesignSystem[]>([]);
  const [selectedDesignSystemId, setSelectedDesignSystemId] = useState("");
  const [designSystemTab, setDesignSystemTab] = useState<"preview" | "html" | "tokens" | "spec">("preview");
  const [designSystemEditor, setDesignSystemEditor] = useState<DesignSystemEditor | null>(null);
  const [designSystemReadiness, setDesignSystemReadiness] = useState<RuntimeReadiness | null>(null);
  const [projectTemplates, setProjectTemplates] = useState<ProjectTemplate[]>([]);
  const [selectedProjectTemplateId, setSelectedProjectTemplateId] = useState("");
  const [projectTemplateEditor, setProjectTemplateEditor] = useState<ProjectTemplateEditor | null>(null);
  const [projectTemplateReadiness, setProjectTemplateReadiness] = useState<{ status: "ready" | "not-ready"; reason?: string } | null>(null);
  const [prototypeStarters, setPrototypeStarters] = useState<PrototypeStarter[]>([]);
  const [selectedPrototypeStarterId, setSelectedPrototypeStarterId] = useState("");
  const [prototypeStarterEditor, setPrototypeStarterEditor] = useState<PrototypeStarterEditor | null>(null);
  const [availableProjects, setAvailableProjects] = useState<Project[]>([]);
  const [targetProjectId, setTargetProjectId] = useState("");
  const [resourceScope, setResourceScope] = useSessionViewState<"official" | "user">(`${kind}:resource-scope`, "official");
  const [workspaceMaterials, setWorkspaceMaterials] = useState<Material[]>([]);
  const [workspaceReferences, setWorkspaceReferences] = useState<Record<string, Array<{ id: string; name: string }>>>({});
  const [linkPurposes, setLinkPurposes] = useState<Record<string, MaterialPurpose>>({});
  const [status, setStatus] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  const [search, setSearch] = useSessionViewState<string>(`${kind}:user-search`, "");
  const [filter, setFilter] = useSessionViewState<"all" | MaterialType>(`${kind}:filter`, "all");
  const [purposeFilter, setPurposeFilter] = useSessionViewState<"all" | MaterialPurpose>(`${kind}:purpose`, "all");
  const [sort, setSort] = useSessionViewState<"recent" | "name">(`${kind}:user-sort`, "recent");
  const [selectedMaterialKey, setSelectedMaterialKey] = useState("");
  const [checkedMaterialIds, setCheckedMaterialIds] = useState<string[]>([]);
  const [materialVersions, setMaterialVersions] = useState<Material[]>([]);
  const [workspaceStats, setWorkspaceStats] = useState<MaterialStorageStats | null>(null);
  const [projectStats, setProjectStats] = useState<MaterialStorageStats | null>(null);
  const [comparison, setComparison] = useState<MaterialVersionComparison | null>(null);
  const materialProject = project || availableProjects.find((item) => item.id === targetProjectId) || null;
  const viewRef = useViewScroll(`${kind}:${scope}:${resourceScope}`, officialMaterials.length > 0);

  async function refreshOfficial(selectedId?: string) {
    const { materials } = await getOfficialMaterials();
    setOfficialMaterials(materials);
    setLinkPurposes((current) => Object.fromEntries([...Object.entries(current), ...materials.map((material) => [material.id, current[material.id] || material.purpose || "reference"])]));
    if (selectedId) setSelectedOfficialId(selectedId);
  }

  async function refreshWorkspace(selectedId?: string) {
    const [{ materials }, stats] = await Promise.all([getWorkspaceMaterials(), getWorkspaceMaterialStorageStats()]);
    const referencePairs = await Promise.all(materials.flatMap((material) => material.id ? [getWorkspaceMaterialReferences(material.id).then(({ references }) => [material.id!, references] as const).catch(() => [material.id!, []] as const)] : []));
    setWorkspaceMaterials(materials);
    setWorkspaceStats(stats);
    setWorkspaceReferences(Object.fromEntries(referencePairs));
    setLinkPurposes((current) => Object.fromEntries(materials.flatMap((material) => material.id ? [[material.id, current[material.id] || material.purpose || "constraint"]] : [])));
    if (selectedId) setSelectedMaterialKey(selectedId);
  }

  useEffect(() => {
    void refreshOfficial().catch((error) => setStatus(error instanceof Error ? error.message : "公共素材读取失败"));
    void refreshWorkspace().catch((error) => setStatus(error instanceof Error ? error.message : "我的素材读取失败"));
    if (kind === "design-systems") {
      void getDesignSystems().then(({ designSystems: items }) => setDesignSystems(items)).catch((error) => setStatus(error instanceof Error ? error.message : "设计体系读取失败"));
      void getRuntimeReadiness().then(setDesignSystemReadiness).catch(() => setDesignSystemReadiness({ status: "provider-unavailable", providers: [] }));
    }
    if (kind === "templates") {
      void getProjectTemplates().then(({ templates }) => setProjectTemplates(templates)).catch((error) => setStatus(error instanceof Error ? error.message : "交付流程模板读取失败"));
      void getPrototypeStarters().then(({ starters }) => setPrototypeStarters(starters)).catch((error) => setStatus(error instanceof Error ? error.message : "原型样板读取失败"));
      void getRuntimeReadiness().then(setDesignSystemReadiness).catch(() => setDesignSystemReadiness({ status: "provider-unavailable", providers: [] }));
    }
    void listProjects().then(({ projects }) => {
      const items = Array.isArray(projects) ? projects : [];
      setAvailableProjects(items);
      setTargetProjectId((current) => current || items[0]?.id || "");
    }).catch(() => setAvailableProjects([]));
  }, []);
  useEffect(() => {
    if (!selectedOfficialId && !selectedDesignSystemId && !selectedProjectTemplateId && !selectedPrototypeStarterId) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") { setSelectedOfficialId(""); setSelectedDesignSystemId(""); setDesignSystemEditor(null); setSelectedProjectTemplateId(""); setProjectTemplateEditor(null); setSelectedPrototypeStarterId(""); setPrototypeStarterEditor(null); } };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [selectedOfficialId, selectedDesignSystemId, selectedProjectTemplateId, selectedPrototypeStarterId]);
  useEffect(() => { setSelectedMaterialKey(""); setCheckedMaterialIds([]); setComparison(null); }, [scope]);
  useEffect(() => {
    if (!materialProject) { setProjectStats(null); return; }
    void getProjectMaterialStorageStats(materialProject.id).then(setProjectStats).catch(() => setProjectStats(null));
  }, [materialProject?.id, materialProject?.updatedAt]);
  useEffect(() => {
    if (kind !== "templates") return;
    const sourceProjectId = materialProject?.id;
    if (!sourceProjectId) { setProjectTemplateReadiness(null); return; }
    void getProjectTemplateReadiness(sourceProjectId).then(setProjectTemplateReadiness).catch(() => setProjectTemplateReadiness({ status: "not-ready", reason: "项目读取失败" }));
  }, [kind, materialProject?.id, materialProject?.updatedAt]);

  const files = scope === "workspace" ? workspaceMaterials : scope === "project" ? materialProject?.materials || [] : [];
  const materialKey = (file: Material) => file.id || `${file.type}-${file.label}`;
  const visibleFiles = files.filter((file) => filter === "all" || file.type === filter).filter((file) => purposeFilter === "all" || (file.purpose || "constraint") === purposeFilter).filter((file) => `${file.name || ""} ${file.label} ${file.mimeType || ""} ${materialSourceLabel(file.sourceKind)} ${materialPurposeLabel(file.purpose)}`.toLowerCase().includes(search.trim().toLowerCase())).sort((left, right) => sort === "name" ? (left.name || left.label).localeCompare(right.name || right.label, "zh-CN") : (right.updatedAt || right.createdAt || "").localeCompare(left.updatedAt || left.createdAt || ""));
  const selectedMaterial = visibleFiles.find((file) => materialKey(file) === selectedMaterialKey) || visibleFiles[0];
  const activeStats = scope === "workspace" ? workspaceStats : projectStats;
  const inlineUrl = selectedMaterial?.id ? scope === "workspace" ? `/api/materials/${encodeURIComponent(selectedMaterial.id)}/download?inline=1` : materialProject ? `/api/projects/${materialProject.id}/materials/${encodeURIComponent(selectedMaterial.id)}/download?inline=1` : "" : "";
  const versionDownloadUrl = (materialId: string, version: number) => scope === "workspace" ? `/api/materials/${encodeURIComponent(materialId)}/versions/${version}/download` : `/api/projects/${materialProject!.id}/materials/${encodeURIComponent(materialId)}/versions/${version}/download`;
  const isImage = Boolean(selectedMaterial?.mimeType?.startsWith("image/"));
  const isPdf = selectedMaterial?.mimeType === "application/pdf" || /\.pdf$/i.test(selectedMaterial?.name || selectedMaterial?.label || "");
  const isHtml = selectedMaterial?.mimeType === "text/html" || /\.html?$/i.test(selectedMaterial?.name || "");

  useEffect(() => {
    setComparison(null);
    if (scope === "official" || !selectedMaterial?.id || (scope === "project" && !materialProject)) { setMaterialVersions([]); return; }
    const request = scope === "workspace" ? getWorkspaceMaterialVersions(selectedMaterial.id) : getProjectMaterialVersions(materialProject!.id, selectedMaterial.id);
    void request.then((result) => setMaterialVersions(Array.isArray(result.versions) ? result.versions : [])).catch(() => setMaterialVersions([]));
  }, [scope, materialProject?.id, selectedMaterial?.id, selectedMaterial?.version]);

  async function remove(materialId: string) {
    setIsBusy(true); setStatus(scope === "workspace" ? "正在删除工作区素材…" : "正在移除项目素材…");
    try {
      if (scope === "workspace") {
        if (!await confirmWorkbenchAction("删除工作区素材会同时删除其历史版本。被项目引用时系统会阻止删除。是否继续？")) return;
        const result = await removeWorkspaceMaterial(materialId);
        setWorkspaceMaterials(result.materials); setSelectedMaterialKey("");
        setWorkspaceStats(await getWorkspaceMaterialStorageStats());
        setStatus("工作区素材已删除");
      } else if (materialProject) {
        const { references } = await getProjectMaterialReferences(materialProject.id, materialId);
        if (references.length > 0 && !await confirmWorkbenchAction(`该素材被 ${references.length} 个任务引用：\n${references.map((task) => `• ${task.title}`).join("\n")}\n\n继续移除会保留任务快照。`)) { setStatus("已保留被任务引用的素材"); return; }
        onProjectChange(await removeProjectMaterial(materialProject.id, materialId, references.length > 0));
        setCheckedMaterialIds((current) => current.filter((id) => id !== materialId));
        if (files.find((file) => file.id === materialId)?.workspaceMaterialId) await refreshWorkspace();
        setStatus("项目素材已移除，工作区原素材不受影响");
      }
    } catch (error) { setStatus(error instanceof Error ? error.message : "素材删除失败"); }
    finally { setIsBusy(false); }
  }

  async function removeSelected() {
    if (!materialProject || checkedMaterialIds.length === 0 || scope !== "project") return;
    setIsBusy(true); setStatus("正在批量移除项目素材…");
    try {
      const referenceGroups = await Promise.all(checkedMaterialIds.map(async (materialId) => ({ materialId, references: (await getProjectMaterialReferences(materialProject.id, materialId)).references })));
      const referencedTasks = [...new Map(referenceGroups.flatMap((group) => group.references).map((task) => [task.id, task])).values()];
      if (referencedTasks.length > 0 && !await confirmWorkbenchAction(`选中的素材被 ${referencedTasks.length} 个任务引用。继续移除会保留任务快照。`)) { setStatus("已保留被任务引用的素材"); return; }
      let nextProject = materialProject;
      for (const materialId of checkedMaterialIds) nextProject = await removeProjectMaterial(materialProject.id, materialId, referenceGroups.some((group) => group.materialId === materialId && group.references.length > 0));
      onProjectChange(nextProject); setCheckedMaterialIds([]); await refreshWorkspace(); setStatus("已移除选中的项目素材");
    } catch (error) { setStatus(error instanceof Error ? error.message : "批量移除失败"); }
    finally { setIsBusy(false); }
  }

  async function linkToProject(material: Material) {
    if (!materialProject || !material.id) return;
    setIsBusy(true); setStatus("正在引用到当前项目…");
    try {
      const nextProject = await linkWorkspaceMaterial(materialProject.id, material.id, linkPurposes[material.id] || material.purpose || "constraint");
      onProjectChange(nextProject); await refreshWorkspace(material.id); setStatus(`已引用到「${materialProject.name}」，后续工作区更新会同步到项目`);
    } catch (error) { setStatus(error instanceof Error ? error.message : "素材引用失败"); }
    finally { setIsBusy(false); }
  }

  async function linkOfficialToProject(material: OfficialMaterial, filePaths?: string[]) {
    const destinationId = materialProject?.id;
    if (!destinationId) return;
    setIsBusy(true); setStatus("正在添加内置素材…");
    try {
      const purpose = kind === "materials" ? "asset" : linkPurposes[material.id] || material.purpose || "reference";
      const selectableFiles = material.files.filter((file) => file.role !== "preview");
      const resolvedFilePaths = kind === "materials" ? filePaths?.length ? filePaths : selectableFiles.map((file) => file.path) : filePaths;
      const nextProject = await linkOfficialMaterial(destinationId, material.id, purpose, resolvedFilePaths);
      onProjectChange(nextProject);
      setAvailableProjects((items) => items.map((item) => item.id === nextProject.id ? nextProject : item));
      setStatus(`已将「${material.label}」添加到「${nextProject.name}」`);
      if (kind === "materials") setSelectedOfficialId("");
    } catch (error) { setStatus(error instanceof Error ? error.message : "内置素材添加失败"); }
    finally { setIsBusy(false); }
  }

  function openDesignSystem(system: DesignSystem) {
    setSelectedOfficialId("");
    setSelectedDesignSystemId(system.id);
    setDesignSystemTab("preview");
    setDesignSystemEditor(designSystemEditorValue(system));
  }

  async function generateUserDesignSystem() {
    const sourceProjectId = materialProject?.id;
    if (!sourceProjectId) return;
    setIsBusy(true); setStatus("正在由 Agent 提取设计体系…");
    try {
      const designSystem = await generateDesignSystem(sourceProjectId);
      setDesignSystems((items) => [designSystem, ...items.filter((item) => item.id !== designSystem.id)]);
      openDesignSystem(designSystem); setStatus(`已生成「${designSystem.name}」草稿，请审阅后发布`);
    } catch (error) { setStatus(error instanceof Error ? error.message : "设计体系生成失败"); }
    finally { setIsBusy(false); }
  }

  async function saveUserDesignSystem(system: DesignSystem) {
    if (!designSystemEditor) return undefined;
    const input = designSystemEditorInput(designSystemEditor);
    setIsBusy(true); setStatus("正在保存设计体系草稿…");
    try {
      const updated = await updateDesignSystem(system.id, input);
      setDesignSystems((items) => items.map((item) => item.id === updated.id ? updated : item));
      setDesignSystemEditor(designSystemEditorValue(updated)); setStatus("设计体系草稿已保存");
      return updated;
    } catch (error) { setStatus(error instanceof Error ? error.message : "设计体系保存失败"); return undefined; }
    finally { setIsBusy(false); }
  }

  async function publishUserDesignSystem(system: DesignSystem) {
    const saved = await saveUserDesignSystem(system);
    if (!saved) return;
    setIsBusy(true); setStatus("正在发布设计体系…");
    try {
      const published = await publishDesignSystem(saved.id);
      setDesignSystems((items) => items.map((item) => item.id === published.id ? published : item));
      setDesignSystemEditor(designSystemEditorValue(published)); setStatus(`「${published.name}」已发布`);
    } catch (error) { setStatus(error instanceof Error ? error.message : "设计体系发布失败"); }
    finally { setIsBusy(false); }
  }

  async function removeUserDesignSystem(system: DesignSystem) {
    if (!await confirmWorkbenchAction(`删除设计体系草稿「${system.name}」？`)) return;
    setIsBusy(true); setStatus("正在删除设计体系草稿…");
    try {
      await deleteDesignSystem(system.id);
      setDesignSystems((items) => items.filter((item) => item.id !== system.id));
      setSelectedDesignSystemId(""); setDesignSystemEditor(null); setStatus("设计体系草稿已删除");
    } catch (error) { setStatus(error instanceof Error ? error.message : "设计体系删除失败"); }
    finally { setIsBusy(false); }
  }

  async function applyUserDesignSystem(system: DesignSystem) {
    const destinationId = materialProject?.id;
    if (!destinationId) return;
    setIsBusy(true); setStatus("正在应用设计体系…");
    try {
      const nextProject = await linkDesignSystem(destinationId, system.id);
      onProjectChange(nextProject); setAvailableProjects((items) => items.map((item) => item.id === nextProject.id ? nextProject : item));
      setStatus(`已将「${system.name}」应用到「${nextProject.name}」`);
    } catch (error) { setStatus(error instanceof Error ? error.message : "设计体系应用失败"); }
    finally { setIsBusy(false); }
  }

  function openProjectTemplate(template: ProjectTemplate) {
    setSelectedOfficialId(""); setSelectedPrototypeStarterId(""); setPrototypeStarterEditor(null); setSelectedProjectTemplateId(template.id); setProjectTemplateEditor(projectTemplateEditorValue(template));
  }

  function openPrototypeStarter(starter: PrototypeStarter) {
    setSelectedOfficialId(""); setSelectedProjectTemplateId(""); setProjectTemplateEditor(null); setSelectedPrototypeStarterId(starter.id); setPrototypeStarterEditor(prototypeStarterEditorValue(starter));
  }

  async function savePrototypeStarter(starter: PrototypeStarter) {
    if (!prototypeStarterEditor) return undefined;
    setIsBusy(true); setStatus("正在保存原型样板草稿…");
    try { const updated = await updatePrototypeStarter(starter.id, prototypeStarterEditorInput(prototypeStarterEditor)); setPrototypeStarters((items) => items.map((item) => item.id === updated.id ? updated : item)); setPrototypeStarterEditor(prototypeStarterEditorValue(updated)); setStatus("原型样板草稿已保存"); return updated; }
    catch (error) { setStatus(error instanceof Error ? error.message : "原型样板保存失败"); return undefined; }
    finally { setIsBusy(false); }
  }

  async function publishUserPrototypeStarter(starter: PrototypeStarter) {
    const saved = await savePrototypeStarter(starter); if (!saved) return;
    setIsBusy(true); setStatus("正在发布原型样板…");
    try { const published = await publishPrototypeStarter(saved.id); setPrototypeStarters((items) => items.map((item) => item.id === published.id ? published : item)); setPrototypeStarterEditor(prototypeStarterEditorValue(published)); setStatus(`「${published.name}」已发布，可在项目内生成原型时选择`); }
    catch (error) { setStatus(error instanceof Error ? error.message : "原型样板发布失败"); }
    finally { setIsBusy(false); }
  }

  async function removeUserPrototypeStarter(starter: PrototypeStarter) {
    if (!await confirmWorkbenchAction(`删除原型样板草稿「${starter.name}」？`)) return;
    setIsBusy(true); setStatus("正在删除原型样板草稿…");
    try { await deletePrototypeStarter(starter.id); setPrototypeStarters((items) => items.filter((item) => item.id !== starter.id)); setSelectedPrototypeStarterId(""); setPrototypeStarterEditor(null); setStatus("原型样板草稿已删除"); }
    catch (error) { setStatus(error instanceof Error ? error.message : "原型样板删除失败"); }
    finally { setIsBusy(false); }
  }

  async function generateUserProjectTemplate() {
    const sourceProjectId = materialProject?.id;
    if (!sourceProjectId) return;
    setIsBusy(true); setStatus("正在由 Agent 提取交付流程模板…");
    try {
      const template = await generateProjectTemplate(sourceProjectId);
      setProjectTemplates((items) => [template, ...items.filter((item) => item.id !== template.id)]);
      openProjectTemplate(template); setStatus(`已生成「${template.name}」草稿，请审阅后发布`);
    } catch (error) { setStatus(error instanceof Error ? error.message : "交付流程模板生成失败"); }
    finally { setIsBusy(false); }
  }

  async function saveUserProjectTemplate(template: ProjectTemplate) {
    if (!projectTemplateEditor) return undefined;
    setIsBusy(true); setStatus("正在保存交付流程模板草稿…");
    try {
      const updated = await updateProjectTemplate(template.id, projectTemplateEditorInput(projectTemplateEditor));
      setProjectTemplates((items) => items.map((item) => item.id === updated.id ? updated : item));
      setProjectTemplateEditor(projectTemplateEditorValue(updated)); setStatus("交付流程模板草稿已保存"); return updated;
    } catch (error) { setStatus(error instanceof Error ? error.message : "交付流程模板保存失败"); return undefined; }
    finally { setIsBusy(false); }
  }

  async function publishUserProjectTemplate(template: ProjectTemplate) {
    const saved = await saveUserProjectTemplate(template);
    if (!saved) return;
    setIsBusy(true); setStatus("正在发布交付流程模板…");
    try {
      const published = await publishProjectTemplate(saved.id);
      setProjectTemplates((items) => items.map((item) => item.id === published.id ? published : item));
      setProjectTemplateEditor(projectTemplateEditorValue(published)); setStatus(`「${published.name}」已发布`);
    } catch (error) { setStatus(error instanceof Error ? error.message : "交付流程模板发布失败"); }
    finally { setIsBusy(false); }
  }

  async function removeUserProjectTemplate(template: ProjectTemplate) {
    if (!await confirmWorkbenchAction(`删除交付流程模板草稿「${template.name}」？`)) return;
    setIsBusy(true); setStatus("正在删除交付流程模板草稿…");
    try {
      await deleteProjectTemplate(template.id); setProjectTemplates((items) => items.filter((item) => item.id !== template.id));
      setSelectedProjectTemplateId(""); setProjectTemplateEditor(null); setStatus("交付流程模板草稿已删除");
    } catch (error) { setStatus(error instanceof Error ? error.message : "交付流程模板删除失败"); }
    finally { setIsBusy(false); }
  }

  async function compareVersion(version: number) {
    if (!selectedMaterial?.id || (scope === "project" && !materialProject)) return;
    setIsBusy(true); setStatus(`正在比较 v${version} 与当前版本…`);
    try {
      const result = scope === "workspace" ? await compareWorkspaceMaterialVersions(selectedMaterial.id, version, selectedMaterial.version || 1) : await compareProjectMaterialVersions(materialProject!.id, selectedMaterial.id, version, selectedMaterial.version || 1);
      setComparison(result); setStatus(result.summary);
    } catch (error) { setStatus(error instanceof Error ? error.message : "素材版本比较失败"); }
    finally { setIsBusy(false); }
  }

  async function restoreVersion(version: number) {
    if (!selectedMaterial?.id || (scope === "project" && !materialProject)) return;
    const message = scope === "workspace" ? `恢复 v${version} 会生成新的工作区版本，并同步所有项目引用。是否继续？` : selectedMaterial.workspaceMaterialId ? `恢复 v${version} 会把此项目引用转为项目本地副本，后续不再随工作区更新。是否继续？` : `恢复 v${version} 会生成新的项目版本。是否继续？`;
    if (!await confirmWorkbenchAction(message)) return;
    setIsBusy(true); setStatus(`正在恢复 v${version}…`);
    try {
      if (scope === "workspace") {
        const result = await restoreWorkspaceMaterialVersion(selectedMaterial.id, version);
        setMaterialVersions(result.versions); await refreshWorkspace(selectedMaterial.id);
      } else {
        const result = await restoreProjectMaterialVersion(materialProject!.id, selectedMaterial.id, version);
        onProjectChange(result.project); setMaterialVersions(result.versions);
      }
      setComparison(null); setStatus(`已将 v${version} 恢复为新的当前版本`);
    } catch (error) { setStatus(error instanceof Error ? error.message : "素材版本恢复失败"); }
    finally { setIsBusy(false); }
  }

  async function removeVersion(version: number) {
    if (!selectedMaterial?.id || (scope === "project" && !materialProject) || !await confirmWorkbenchAction(`删除历史版本 v${version}？已固化的任务快照不受影响。`)) return;
    setIsBusy(true); setStatus(`正在删除历史版本 v${version}…`);
    try {
      if (scope === "workspace") {
        const result = await removeWorkspaceMaterialVersion(selectedMaterial.id, version); setMaterialVersions(result.versions); await refreshWorkspace(selectedMaterial.id);
      } else {
        const result = await removeProjectMaterialVersion(materialProject!.id, selectedMaterial.id, version); onProjectChange(result.project); setMaterialVersions(result.versions);
      }
      if (comparison?.fromVersion === version || comparison?.toVersion === version) setComparison(null);
      setStatus(`历史版本 v${version} 已删除`);
    } catch (error) { setStatus(error instanceof Error ? error.message : "历史版本删除失败"); }
    finally { setIsBusy(false); }
  }

  const projectMissing = scope === "project" && !materialProject;
  const libraryOfficialMaterials = officialMaterials.filter((material) => library.categories.includes(material.category)).sort((left, right) => library.categories.indexOf(left.category) - library.categories.indexOf(right.category));
  const activeOfficialFilter = library.filters.find((filterOption) => filterOption.id === officialCategory);
  const visibleOfficialMaterials = libraryOfficialMaterials.filter((material) => {
    if (officialCategory === "all") return true;
    if (kind === "templates") return activeOfficialFilter?.templateCategory === officialTemplateCategory(material);
    return activeOfficialFilter?.categories?.includes(material.category) ?? false;
  }).filter((material) => `${material.label} ${material.description} ${material.tags.join(" ")} ${material.files.map((file) => file.label).join(" ")}`.toLowerCase().includes(officialSearch.trim().toLowerCase())).sort((left, right) => kind === "templates" && officialTemplateSort === "name" ? left.label.localeCompare(right.label, "zh-CN") : libraryOfficialMaterials.indexOf(left) - libraryOfficialMaterials.indexOf(right));
  const visibleBuiltInDesignSystems = visibleOfficialMaterials.filter((material) => material.category === "theme-kit");
  const visibleDesignSystems = designSystems.filter((system) => `${system.name} ${system.description} ${system.tags.join(" ")} ${system.sourceProjectName}`.toLowerCase().includes(officialSearch.trim().toLowerCase()));
  const selectedOfficialMaterial = libraryOfficialMaterials.find((material) => material.id === selectedOfficialId);
  const selectedOfficialIsImage = Boolean(selectedOfficialMaterial?.mimeType?.startsWith("image/"));
  const selectedOfficialIsHtml = selectedOfficialMaterial?.mimeType === "text/html";
  const selectedOfficialFiles = selectedOfficialMaterial ? kind === "materials" ? selectedOfficialMaterial.files.filter((file) => file.role !== "preview") : selectedOfficialMaterial.files : [];
  const officialDestinationProject = kind === "templates" ? project : materialProject;
  const selectedOfficialAdded = Boolean(selectedOfficialMaterial && officialDestinationProject?.materials.some((item) => item.officialMaterialId === selectedOfficialMaterial.id));
  const selectedOfficialLinkedProjects = selectedOfficialMaterial ? availableProjects.filter((item) => item.materials.some((entry) => entry.officialMaterialId === selectedOfficialMaterial.id)) : [];
  const selectedDesignSystem = designSystems.find((item) => item.id === selectedDesignSystemId);
  const selectedProjectTemplate = projectTemplates.find((item) => item.id === selectedProjectTemplateId);
  const selectedPrototypeStarter = prototypeStarters.find((item) => item.id === selectedPrototypeStarterId);
  const designSystemDestinationProject = materialProject;
  const selectedDesignSystemApplied = Boolean(selectedDesignSystem && designSystemDestinationProject?.materials.some((item) => item.designSystemId === selectedDesignSystem.id));
  const activeScope: ResourceLibraryScope = managesUserMaterials ? scope : resourceScope;
  const scopeCount = activeScope === "official" ? libraryOfficialMaterials.length : activeScope === "user" ? kind === "design-systems" ? designSystems.length : prototypeStarters.length + projectTemplates.length : activeScope === "workspace" ? workspaceMaterials.length : materialProject?.materials.length || 0;
  const scopeUnit = activeScope === "official" && kind === "templates" ? "个" : "项";
  function openOfficialMaterial(material: OfficialMaterial, tab: "preview" | "files" = "preview") {
    setSelectedDesignSystemId(""); setDesignSystemEditor(null);
    setSelectedOfficialId(material.id);
    setOfficialDetailTab(tab);
    setOfficialPreviewViewport("desktop");
  }
  function renderOfficialMaterialCard(material: OfficialMaterial) {
    const destinationProject = kind === "templates" ? project : materialProject;
    const usedByCurrentPrototype = Boolean(project && project.id === destinationProject?.id && currentStarterId === material.id);
    const added = Boolean(destinationProject?.materials.some((item) => item.officialMaterialId === material.id));
    const linkedProjects = availableProjects.filter((item) => item.materials.some((entry) => entry.officialMaterialId === material.id));
    const addLabel = kind === "design-systems" ? "应用" : kind === "templates" ? "直接使用" : "加入项目";
    const addedLabel = kind === "design-systems" ? "已应用" : kind === "templates" ? `已加入${destinationProject?.name || "当前项目"}` : "已加入";
    const downloadableFile = material.files.find((file) => file.role !== "preview") || material.files[0];
    return <article key={material.id} className="workbench-card-item"><WorkbenchSurface className={`official-material-card category-${material.category}${added ? " is-added" : ""}`}>
      {kind === "templates" ? <div className="official-material-preview-button">
        <OfficialMaterialThumbnail material={material} />
        {kind === "templates" && <span className="official-thumbnail-caption">首屏缩略图 · v{material.release}</span>}
        <Tag variant="filled" className="official-card-category">{officialMaterialMeta(material)}</Tag>
        <strong>{material.label}</strong>
        {kind === "templates" && <><span className="official-template-card-facts"><b>{officialTemplateCategoryOptions.find((option) => option.id === officialTemplateCategory(material))?.label}</b><em>{material.files.filter((file) => file.mimeType === "text/html").length} 页</em><em>{material.templateProfile?.mobileSupport ? "支持手机" : "桌面"}</em></span><span className="official-template-card-usecase">{material.templateProfile?.useCase || material.description}</span><span className="official-template-card-interactions">{material.templateProfile?.interactionFocus.join(" · ") || material.tags.slice(0, 2).join(" · ")}</span>{usedByCurrentPrototype ? <span className="official-template-project-status">{destinationProject?.name}当前原型使用</span> : added ? <span className="official-template-project-status">{addedLabel}</span> : linkedProjects.length ? <span className="official-template-project-status">已加入 {linkedProjects.map((item) => item.name).join("、")}</span> : destinationProject ? <span className="official-template-project-status muted">未加入当前项目</span> : null}</>}
      </div> : <button type="button" className="official-material-preview-button"
        aria-label={`查看${material.label}`} onClick={() => openOfficialMaterial(material)}>
        <OfficialMaterialThumbnail material={material} />
        <Tag variant="filled" className="official-card-category">{officialMaterialMeta(material)}</Tag>
        <strong>{material.label}</strong>
      </button>}
      <div className={`official-material-card-actions${kind === "materials" ? " material-actions" : ""}`}>
        {kind !== "materials" && <WorkbenchButton type="button" aria-label={`${kind === "templates" ? "查看" : "预览"}${material.label}`} onClick={() => openOfficialMaterial(material, "preview")}>{kind === "templates" ? "查看模板" : "预览"}</WorkbenchButton>}
        {kind === "materials" && downloadableFile && <a aria-label={`下载${material.label}`} href={officialFileUrl(material.id, downloadableFile.path)} download={downloadableFile.path}><Download size={13} />下载</a>}
        <WorkbenchButton type="button" aria-label={`${added ? addedLabel : addLabel}${material.label}${kind === "materials" ? "到项目" : ""}`} disabled={isBusy || (kind !== "templates" && added)} onClick={() => kind === "templates" ? onUseOfficialTemplate?.(material) : destinationProject ? void linkOfficialToProject(material) : openOfficialMaterial(material)}>{kind === "templates" ? addLabel : added ? addedLabel : addLabel}</WorkbenchButton>
      </div>
    </WorkbenchSurface></article>;
  }
  return <section className="simple-page materials-page" ref={viewRef}>
    <PageHeading className="material-page-heading" title={library.title} meta={kind === "templates" && activeScope === "user" ? undefined : `${scopeCount} ${scopeUnit}`} actions={kind === "design-systems" && materialProject ? <Flex className="design-system-heading-actions">{designSystemReadiness?.status === "ready" ? <WorkbenchButton type="button" className="primary-button design-system-generate" disabled={isBusy} onClick={() => void generateUserDesignSystem()}><Plus size={14} />{isBusy ? "处理中…" : "从项目生成"}</WorkbenchButton> : <WorkbenchButton type="button" className="primary-button design-system-generate" disabled={!designSystemReadiness} onClick={onConfigureAgent}><Settings2 size={14} />{designSystemReadiness ? "配置 Agent" : "检查 Agent…"}</WorkbenchButton>}</Flex> : kind === "templates" && materialProject ? <Flex className="design-system-heading-actions">{designSystemReadiness?.status !== "ready" ? <WorkbenchButton type="button" className="primary-button design-system-generate" disabled={!designSystemReadiness} onClick={onConfigureAgent}><Settings2 size={14} />{designSystemReadiness ? "配置 Agent" : "检查 Agent…"}</WorkbenchButton> : projectTemplateReadiness?.status === "ready" ? <WorkbenchButton type="button" className="primary-button design-system-generate" disabled={isBusy} onClick={() => void generateUserProjectTemplate()}><Plus size={14} />{isBusy ? "处理中…" : "从项目发布"}</WorkbenchButton> : <span className="template-readiness-note" role="status">{projectTemplateReadiness?.reason || "检查项目…"}</span>}</Flex> : undefined} />
    {!managesUserMaterials && <Tabs className="material-scope-tabs resource-scope-tabs"
      activeKey={activeScope} onChange={key => setResourceScope(key === "official" ? "official" : "user")}
      items={[
        { key: "official", label: <>{kind === "templates" ? "SpecPilot 官方模板" : "公共资源"}<small>{libraryOfficialMaterials.length}</small></> },
        { key: "user", label: <>{kind === "templates" ? "我的模板" : "我的资源"}{kind === "design-systems" && <small>{designSystems.length}</small>}</> }
      ]} />}
    {managesUserMaterials && <><Tabs className="material-scope-tabs" activeKey={scope}
      onChange={key => setScope(key === "official" ? "official" : key === "workspace" ? "workspace" : "project")}
      items={[
        { key: "official", label: <>内置素材<small>{libraryOfficialMaterials.length}</small></> },
        { key: "workspace", label: <>我的素材<small>{workspaceMaterials.length}</small></> },
        { key: "project", label: <>项目素材<small>{materialProject?.materials.length || 0}</small></> }
      ]} />{scope !== "official" && <div className="material-project-context"><span>当前项目</span>{project ? <strong>{project.name}</strong> : availableProjects.length > 0 ? <WorkbenchSelect aria-label="选择素材库项目" value={targetProjectId} onChange={(event) => setTargetProjectId(event.target.value)}>{availableProjects.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}</WorkbenchSelect> : <WorkbenchButton type="button" onClick={onCreateProject}>创建项目</WorkbenchButton>}</div>}</>}
      {activeScope === "official" || activeScope === "user" ? <div className="official-library">
      {activeScope === "official" && <Flex className="official-library-toolbar"><WorkbenchInput aria-label={library.searchLabel} value={officialSearch} onChange={(event) => setOfficialSearch(event.target.value)} placeholder={library.searchPlaceholder} />{library.filters.length > 0 && <div role="group" aria-label={`${library.title}分类`}>{library.filters.map((filterOption) => { const count = filterOption.id === "all" ? libraryOfficialMaterials.length : kind === "templates" ? libraryOfficialMaterials.filter((material) => filterOption.templateCategory === officialTemplateCategory(material)).length : libraryOfficialMaterials.filter((material) => filterOption.categories?.includes(material.category)).length; return <WorkbenchButton type="button" key={filterOption.id} className={officialCategory === filterOption.id ? "active" : ""} onClick={() => setOfficialCategory(filterOption.id)}>{filterOption.label}<small>{count}</small></WorkbenchButton>; })}</div>}{kind === "templates" && <WorkbenchSelect className="official-template-sort" aria-label="模板排序" value={officialTemplateSort} onChange={(event) => setOfficialTemplateSort(event.target.value as "recommended" | "name")}><option value="recommended">推荐排序</option><option value="name">按名称</option></WorkbenchSelect>}</Flex>}
      {kind === "templates" && activeScope === "user" && <DeferredPanel label="正在加载我的模板…"><LazyCompanyTemplateLibrary onUse={(template) => onUseCompanyTemplate?.(template)} /></DeferredPanel>}
      {status && <p className="settings-note official-library-status" aria-live="polite">{status}</p>}
      {kind === "design-systems" && activeScope === "user" && <section className="user-design-systems"><Flex className="official-resource-group-heading"><h2>我的设计体系</h2><span>{visibleDesignSystems.length}</span></Flex>{visibleDesignSystems.length ? <div className="official-material-grid">{visibleDesignSystems.map((system) => { const applied = Boolean(designSystemDestinationProject?.materials.some((item) => item.designSystemId === system.id)); return <article key={system.id} className="workbench-card-item"><WorkbenchSurface className={`official-material-card user-design-system-card${applied ? " is-added" : ""}`}><button type="button" className="official-material-preview-button" aria-label={`查看${system.name}`} onClick={() => openDesignSystem(system)}><iframe title={`${system.name}缩略图`} src={designSystemFileUrl(system.id, "preview.html", true)} sandbox="" /><Tag variant="filled" className="official-card-category">{system.status === "published" ? "我的资源" : "草稿"}</Tag><strong>{system.name}</strong><p>{system.description}</p></button><Flex className="official-material-card-actions"><WorkbenchButton type="button" onClick={() => openDesignSystem(system)}>{system.status === "draft" ? "审阅" : "查看"}</WorkbenchButton><WorkbenchButton type="button" disabled={isBusy || system.status !== "published" || applied || !designSystemDestinationProject} onClick={() => void applyUserDesignSystem(system)}>{applied ? "已应用" : system.status === "published" ? designSystemDestinationProject ? "应用" : "先创建项目" : "发布后使用"}</WorkbenchButton></Flex></WorkbenchSurface></article>; })}</div> : <WorkbenchEmpty className="materials-empty design-system-empty" description={<>{designSystems.length ? "没有匹配的我的设计体系。" : "当前还没有我的设计体系。"}</>} />}</section>}
      {kind === "templates" && activeScope === "user" && <><section className="user-design-systems user-prototype-starters"><Flex className="official-resource-group-heading"><h2>我的原型模板</h2><span>{prototypeStarters.length}</span></Flex><p className="template-library-note">这里保存由已验收原型沉淀的可运行模板；源码和原型图可在新项目创建时作为原始资料上传，不会被强制转换或覆盖。</p>{prototypeStarters.length ? <div className="official-material-grid">{prototypeStarters.map((starter) => <article key={starter.id} className="workbench-card-item"><WorkbenchSurface className="official-material-card user-prototype-starter-card"><button type="button" className="official-material-preview-button" aria-label={`查看${starter.name}`} onClick={() => openPrototypeStarter(starter)}><iframe title={`${starter.name}缩略图`} src={prototypeStarterFileUrl(starter.id, starter.artifact.entryPath, true)} sandbox="allow-scripts" /><Tag variant="filled" className="official-card-category">{starter.status === "published" ? "我的模板" : "草稿"}{starter.isSanitized ? " · 已脱敏" : ""}</Tag><strong>{starter.name}</strong><p>{starter.description}</p></button><Flex className="official-material-card-actions"><WorkbenchButton type="button" onClick={() => openPrototypeStarter(starter)}>{starter.status === "draft" ? "审阅" : "查看"}</WorkbenchButton><span>{starter.status === "published" ? "项目内可选" : "发布后可选"}</span></Flex></WorkbenchSurface></article>)}</div> : <WorkbenchEmpty className="materials-empty design-system-empty" description={<>还没有可复用的原型模板；可先上传源码或原型图创建项目，验收通过后再沉淀为模板。</>} />}</section><section className="user-design-systems user-project-templates"><Flex className="official-resource-group-heading"><h2>我的交付流程模板</h2><span>{projectTemplates.length}</span></Flex><p className="template-library-note">用于复用新项目提示、范围和交付物骨架；不包含原型代码。若要参考界面，请选择原型模板。</p>{projectTemplates.length ? <div className="official-material-grid">{projectTemplates.map((template) => <article key={template.id} className="workbench-card-item"><WorkbenchSurface className="official-material-card user-project-template-card"><button type="button" className="official-material-preview-button" aria-label={`查看${template.name}`} onClick={() => openProjectTemplate(template)}><div className="project-template-cover"><strong>{template.projectType === "game" ? "GAME" : template.projectType.toUpperCase()}</strong><span>{template.scope.slice(0, 3).map((item) => <i key={item}>{item}</i>)}</span></div><Tag variant="filled" className="official-card-category">{template.status === "published" ? "我的模板" : "草稿"}</Tag><strong>{template.name}</strong><p>{template.description}</p></button><Flex className="official-material-card-actions"><WorkbenchButton type="button" onClick={() => openProjectTemplate(template)}>{template.status === "draft" ? "审阅" : "查看"}</WorkbenchButton><WorkbenchButton type="button" disabled={template.status !== "published"} onClick={() => onUseProjectTemplate?.(template)}>{template.status === "published" ? "使用流程模板" : "发布后使用"}</WorkbenchButton></Flex></WorkbenchSurface></article>)}</div> : <WorkbenchEmpty className="materials-empty design-system-empty" description={<>当前还没有我的交付流程模板。</>} />}</section></>}
      {activeScope === "official" && <>{kind === "templates" ? visibleOfficialMaterials.length ? <><Flex className="official-resource-group-heading template-official-heading"><h2>SpecPilot 官方原型模板</h2><span>{visibleOfficialMaterials.length} 套 · 用于新项目原型生成</span></Flex><div className="official-material-grid">{visibleOfficialMaterials.map(renderOfficialMaterialCard)}</div></> : <WorkbenchEmpty className="materials-empty official-library-empty" description={<><FileText size={18} />没有匹配的官方模板。</>} /> : visibleOfficialMaterials.length ? kind === "design-systems" ? <div className="official-resource-groups">{visibleBuiltInDesignSystems.length > 0 && <section className="official-resource-group"><Flex className="official-resource-group-heading"><h2>产品内置设计体系</h2><span>{visibleBuiltInDesignSystems.length}</span></Flex><div className="official-material-grid">{visibleBuiltInDesignSystems.map(renderOfficialMaterialCard)}</div></section>}</div> : <div className={`official-material-grid${kind === "materials" ? ` official-asset-grid${officialCategory === "icons" ? " official-icon-grid" : ""}` : ""}`}>{visibleOfficialMaterials.map(renderOfficialMaterialCard)}</div> : <WorkbenchEmpty className="materials-empty official-library-empty" description={<><FileText size={18} />没有匹配的公共资源。</>} />}</>}
      {selectedOfficialMaterial && <WorkbenchModal label={`${selectedOfficialMaterial.label}详情`} className={`official-material-modal${kind === "materials" ? " official-asset-modal" : ""}${selectedOfficialMaterial.category === "page-kit" ? " official-template-modal" : ""}`} onClose={() => setSelectedOfficialId("")}>
          <header><div><span>{officialMaterialMeta(selectedOfficialMaterial)} · 版本 {selectedOfficialMaterial.release}</span><h2>{selectedOfficialMaterial.label}</h2></div><WorkbenchButton type="button" aria-label="关闭详情" onClick={() => setSelectedOfficialId("")}><X size={18} /></WorkbenchButton></header>
          <div className="official-material-modal-body">
            {kind === "materials" ? <>
              <div className="official-modal-preview official-asset-detail">
                {selectedOfficialIsImage ? <img className="official-asset-preview" src={officialFileUrl(selectedOfficialMaterial.id, selectedOfficialMaterial.previewPath, true)} alt={selectedOfficialMaterial.label} /> : selectedOfficialIsHtml ? <iframe className="official-asset-preview official-asset-preview-frame" title={`${selectedOfficialMaterial.label}预览`} src={officialFileUrl(selectedOfficialMaterial.id, selectedOfficialMaterial.previewPath, true)} sandbox="allow-scripts allow-same-origin" /> : <pre>{selectedOfficialMaterial.content}</pre>}
                {selectedOfficialFiles[0] && <a className="official-single-asset-download" aria-label={`下载${selectedOfficialFiles[0].label}`} href={officialFileUrl(selectedOfficialMaterial.id, selectedOfficialFiles[0].path)} download={selectedOfficialFiles[0].path}><Download size={14} />下载原文件 · {formatBytes(selectedOfficialFiles[0].size)}</a>}
              </div>
              <aside>
                <span className="official-material-tags">{selectedOfficialMaterial.tags.map((tag) => <em key={tag}>{tag}</em>)}</span>
                {!project && availableProjects.length > 0 && <label>目标项目<WorkbenchSelect aria-label="选择资源目标项目" value={targetProjectId} onChange={(event) => setTargetProjectId(event.target.value)}>{availableProjects.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}</WorkbenchSelect></label>}
                {materialProject ? <WorkbenchButton type="button" className="primary-button" disabled={isBusy || selectedOfficialAdded} onClick={() => void linkOfficialToProject(selectedOfficialMaterial)}>{selectedOfficialAdded ? "已加入项目" : "加入项目"}</WorkbenchButton> : <WorkbenchButton type="button" className="primary-button" onClick={onCreateProject}>创建项目</WorkbenchButton>}
              </aside>
            </> : <>
              <div className="official-modal-preview"><Segmented<"preview" | "files"> block className="official-detail-tabs workbench-segmented" aria-label="资源详情"
                value={officialDetailTab} onChange={setOfficialDetailTab} options={[{ value: "preview", label: "预览" }, { value: "files", label: `资源文件 ${selectedOfficialFiles.length}` }]} />{officialDetailTab === "preview" ? <>{kind === "templates" && <Flex className="official-template-preview-toolbar"><span>完整{officialPreviewViewport === "desktop" ? "桌面" : officialPreviewViewport === "tablet" ? "平板" : "手机"}预览 · {officialPreviewViewport === "desktop" ? "1440 × 900" : officialPreviewViewport === "tablet" ? "1024 × 768" : "390 × 844"}</span><WorkbenchViewport label="模板预览设备" value={officialPreviewViewport} onChange={setOfficialPreviewViewport} devices={["desktop", "tablet", "mobile"]} /></Flex>}{selectedOfficialIsImage ? <img src={officialFileUrl(selectedOfficialMaterial.id, selectedOfficialMaterial.previewPath, true)} alt={selectedOfficialMaterial.label} /> : selectedOfficialIsHtml ? selectedOfficialMaterial.category === "page-kit" ? <OfficialTemplatePreviewFrame className="official-template-detail-frame" title={`${selectedOfficialMaterial.label}预览`} src={officialFileUrl(selectedOfficialMaterial.id, selectedOfficialMaterial.previewPath, true)} viewport={officialPreviewViewport} /> : <iframe className="official-detail-frame" title={selectedOfficialMaterial.label} src={officialFileUrl(selectedOfficialMaterial.id, selectedOfficialMaterial.previewPath, true)} sandbox="allow-scripts allow-same-origin" /> : <pre>{selectedOfficialMaterial.content}</pre>}</> : <div className="official-resource-files">{selectedOfficialFiles.map((file) => <div key={file.path}><span><strong>{file.label}</strong><small>{file.path} · {officialFileRoleLabel(file.role)} · {formatBytes(file.size)}</small></span><a href={officialFileUrl(selectedOfficialMaterial.id, file.path)} download={file.path}><Download size={13} />下载</a></div>)}</div>}</div>
              {kind === "templates" ? <aside className="official-template-aside">
                <p className="official-template-detail-summary">{selectedOfficialMaterial.description}</p>
                <dl className="official-template-facts">
                  <div><dt>模板定位</dt><dd>{officialTemplateCategoryOptions.find((option) => option.id === officialTemplateCategory(selectedOfficialMaterial))?.label || "官方原型起点"}</dd></div>
                  <div><dt>入口文件</dt><dd>{selectedOfficialMaterial.previewPath}</dd></div>
                  <div><dt>页面与资源</dt><dd>{selectedOfficialMaterial.files.length} 个文件 · {selectedOfficialMaterial.files.filter((file) => file.mimeType === "text/html").length} 个页面</dd></div>
                  <div><dt>适合场景</dt><dd>{selectedOfficialMaterial.templateProfile?.useCase || selectedOfficialMaterial.tags.slice(0, 3).join(" · ") || "按需求定制"}</dd></div>
                  <div><dt>核心交互</dt><dd>{selectedOfficialMaterial.templateProfile?.interactionFocus.join(" · ") || "查看页面"}</dd></div>
                  <div><dt>响应式</dt><dd>{selectedOfficialMaterial.templateProfile?.mobileSupport ? "桌面 / 平板 / 手机" : "桌面"}</dd></div>
                </dl>
                <span className="official-material-tags">{selectedOfficialMaterial.tags.map((tag) => <em key={tag}>{tag}</em>)}</span>
                {project && currentStarterId === selectedOfficialMaterial.id ? <p className="official-template-project-status">当前原型使用：{project.name}</p> : selectedOfficialAdded && <p className="official-template-project-status">已加入项目：{officialDestinationProject?.name}</p>}
                {selectedOfficialLinkedProjects.length > 0 && onOpenProject && <div className="official-template-linked-projects"><strong>关联项目</strong>{selectedOfficialLinkedProjects.map((item) => <WorkbenchButton type="button" key={item.id} aria-label={`查看使用项目${item.name}`} onClick={() => onOpenProject(item)}>{item.name}<ArrowRight size={13} /></WorkbenchButton>)}</div>}
                <div className="official-template-action-bar"><WorkbenchButton type="button" className="primary-button" onClick={() => onUseOfficialTemplate?.(selectedOfficialMaterial)}>使用此模板</WorkbenchButton></div>
              </aside> : <aside>
                <p className="official-template-detail-summary">{selectedOfficialMaterial.description}</p>
                <span className="official-material-tags">{selectedOfficialMaterial.tags.map((tag) => <em key={tag}>{tag}</em>)}</span>
                {!project && availableProjects.length > 0 && <label>目标项目<WorkbenchSelect aria-label="选择资源目标项目" value={targetProjectId} onChange={(event) => setTargetProjectId(event.target.value)}>{availableProjects.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}</WorkbenchSelect></label>}
                <label>项目用途<WorkbenchSelect aria-label={`${selectedOfficialMaterial.label}项目用途`} value={linkPurposes[selectedOfficialMaterial.id] || selectedOfficialMaterial.purpose || "reference"} onChange={(event) => setLinkPurposes((current) => ({ ...current, [selectedOfficialMaterial.id]: event.target.value as MaterialPurpose }))}><option value="constraint">必须遵守</option><option value="asset">最终直接使用</option><option value="reference">仅供参考</option></WorkbenchSelect></label>
                {materialProject ? <WorkbenchButton type="button" className="primary-button" disabled={isBusy} onClick={() => void linkOfficialToProject(selectedOfficialMaterial)}>{selectedOfficialAdded ? "已加入项目" : "加入项目"}</WorkbenchButton> : <WorkbenchButton type="button" className="primary-button" onClick={onCreateProject}>创建项目</WorkbenchButton>}
              </aside>}
            </>}
          </div>
        </WorkbenchModal>}
      {selectedDesignSystem && designSystemEditor && <DesignSystemModal system={selectedDesignSystem} editor={designSystemEditor} onEditorChange={setDesignSystemEditor} tab={designSystemTab} onTabChange={setDesignSystemTab} projects={availableProjects} targetProjectId={materialProject?.id || ""} onTargetProjectChange={setTargetProjectId} hasCurrentProject={Boolean(materialProject)} busy={isBusy} applied={selectedDesignSystemApplied} onSave={() => void saveUserDesignSystem(selectedDesignSystem)} onPublish={() => void publishUserDesignSystem(selectedDesignSystem)} onDelete={() => void removeUserDesignSystem(selectedDesignSystem)} onApply={() => void applyUserDesignSystem(selectedDesignSystem)} onClose={() => { setSelectedDesignSystemId(""); setDesignSystemEditor(null); }} />}
      {selectedProjectTemplate && projectTemplateEditor && <ProjectTemplateModal template={selectedProjectTemplate} editor={projectTemplateEditor} onEditorChange={setProjectTemplateEditor} busy={isBusy} onSave={() => void saveUserProjectTemplate(selectedProjectTemplate)} onPublish={() => void publishUserProjectTemplate(selectedProjectTemplate)} onDelete={() => void removeUserProjectTemplate(selectedProjectTemplate)} onUse={() => onUseProjectTemplate?.(selectedProjectTemplate)} onClose={() => { setSelectedProjectTemplateId(""); setProjectTemplateEditor(null); }} />}
      {selectedPrototypeStarter && prototypeStarterEditor && <PrototypeStarterModal starter={selectedPrototypeStarter} editor={prototypeStarterEditor} onEditorChange={setPrototypeStarterEditor} busy={isBusy} onSave={() => void savePrototypeStarter(selectedPrototypeStarter)} onPublish={() => void publishUserPrototypeStarter(selectedPrototypeStarter)} onDelete={() => void removeUserPrototypeStarter(selectedPrototypeStarter)} onClose={() => { setSelectedPrototypeStarterId(""); setPrototypeStarterEditor(null); }} />}
    </div> : projectMissing ? <WorkbenchEmpty className="materials-empty" description={<><FolderOpen size={18} />先打开或创建一个项目；内置素材和我的素材仍可浏览。</>} /> : <>
      <MaterialIntakePanel scope={scope} project={materialProject} onProjectChange={onProjectChange} onWorkspaceChange={refreshWorkspace} onCreated={setSelectedMaterialKey} onStatus={setStatus} />
      {scope === "project" && materialProject && selectedMaterial?.id && selectedMaterial.storageKey && isRasterImage(selectedMaterial.mimeType) && selectedMaterial.purpose === "asset" && !selectedMaterial.workspaceMaterialId && !selectedMaterial.officialMaterialId && <ImageMappingEditor key={`${materialProject.id}:${selectedMaterial.id}`} projectId={materialProject.id} material={selectedMaterial} onUpdated={onProjectChange} />}
      <div className="material-storage-stats"><div><strong>{activeStats?.materialCount ?? "—"}</strong><span>{scope === "workspace" ? "我的素材" : "当前项目素材"}</span></div><div><strong>{activeStats?.historyVersions ?? "—"}</strong><span>历史版本</span></div><div><strong>{activeStats?.taskSnapshots ?? "—"}</strong><span>任务快照</span></div><div><strong>{activeStats ? formatBytes(activeStats.totalBytes) : "—"}</strong><span>{activeStats ? `${activeStats.storedFiles} 个本地文件` : "存储占用"}</span></div></div>
      <div className="materials-toolbar"><WorkbenchInput aria-label="搜索素材" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索名称、来源或用途" /><WorkbenchSelect aria-label="素材类型筛选" value={filter} onChange={(event) => setFilter(event.target.value as "all" | MaterialType)}><option value="all">全部类型</option><option value="document">文档</option><option value="prototype">原型</option><option value="asset">设计资产</option><option value="code">代码</option><option value="idea">说明</option></WorkbenchSelect><WorkbenchSelect aria-label="素材用途筛选" value={purposeFilter} onChange={(event) => setPurposeFilter(event.target.value as "all" | MaterialPurpose)}><option value="all">全部用途</option><option value="constraint">必须遵守</option><option value="asset">最终直接使用</option><option value="reference">仅供参考</option></WorkbenchSelect><WorkbenchSelect aria-label="素材排序" value={sort} onChange={(event) => setSort(event.target.value as "recent" | "name")}><option value="recent">最近更新</option><option value="name">文件名称</option></WorkbenchSelect>{scope === "project" && checkedMaterialIds.length > 0 && <WorkbenchButton type="button" className="ghost-button danger" disabled={isBusy} onClick={() => void removeSelected()}><Trash2 size={14} />移除 {checkedMaterialIds.length} 项</WorkbenchButton>}</div>
      <div className="materials-workspace"><div className="materials-list"><Flex className="panel-heading"><strong>{scope === "workspace" ? "我的素材" : "当前项目素材"}</strong><span>{visibleFiles.length} / {files.length} 项</span></Flex>{visibleFiles.length === 0 ? <WorkbenchEmpty className="materials-empty" description={<><FileText size={18} />当前范围没有符合条件的真实素材。</>} /> : visibleFiles.map((file) => { const alreadyLinked = Boolean(materialProject && file.id && materialProject.materials.some((material) => material.workspaceMaterialId === file.id)); const referenceCount = file.id ? workspaceReferences[file.id]?.length || 0 : 0; const displayName = materialDisplayName(file); const sourceDescription = file.designSystemId ? "设计体系" : file.officialMaterialId ? `内置素材${file.name ? ` · ${file.name}` : ""}` : materialSourceLabel(file.sourceKind); return <div className={selectedMaterial && materialKey(file) === materialKey(selectedMaterial) ? "material-row selected" : "material-row"} key={materialKey(file)}>{scope === "project" && file.id && <WorkbenchCheckbox aria-label={`选择${displayName}`}  checked={checkedMaterialIds.includes(file.id)} onChange={() => setCheckedMaterialIds((current) => current.includes(file.id!) ? current.filter((id) => id !== file.id) : [...current, file.id!])} />}<WorkbenchButton type="button" className="material-main" onClick={() => setSelectedMaterialKey(materialKey(file))}><span className="material-file-icon"><FileText size={15} /></span><span><strong>{displayName}</strong><small>{sourceDescription} · {file.size ? `${Math.max(1, Math.round(file.size / 1024))}KB` : file.mimeType || "文字素材"} · v{file.version || 1}{scope === "workspace" ? ` · ${referenceCount} 个项目引用` : ""}</small><span className="material-badges"><em className={`material-purpose purpose-${file.purpose || "constraint"}`}>{materialPurposeLabel(file.purpose)}</em>{scope === "project" && file.workspaceMaterialId && <em className="shared-material-badge">我的素材引用</em>}{scope === "project" && file.officialMaterialId && <Tag variant="filled" className="official-material-badge">内置素材</Tag>}{scope === "project" && file.designSystemId && <Tag variant="filled" className="official-material-badge">设计体系</Tag>}</span></span></WorkbenchButton>{scope === "workspace" && materialProject && file.id && <div className="material-link-action"><WorkbenchSelect aria-label={`${displayName}项目用途`} value={linkPurposes[file.id] || file.purpose || "constraint"} onChange={(event) => setLinkPurposes((current) => ({ ...current, [file.id!]: event.target.value as MaterialPurpose }))}><option value="constraint">必须遵守</option><option value="asset">最终直接使用</option><option value="reference">仅供参考</option></WorkbenchSelect><WorkbenchButton type="button" disabled={isBusy} onClick={() => void linkToProject(file)}>{alreadyLinked ? "更新用途" : "添加到项目"}</WorkbenchButton></div>}{file.id && <a className="icon-button" aria-label={`下载${displayName}`} href={scope === "workspace" ? `/api/materials/${encodeURIComponent(file.id)}/download` : `/api/projects/${materialProject!.id}/materials/${encodeURIComponent(file.id)}/download`} download={file.name || file.label}><Download size={15} /></a>}{file.id ? <WorkbenchButton type="button" className="icon-button" aria-label={`${scope === "workspace" ? "删除" : "移除"}${displayName}`} disabled={isBusy} onClick={() => void remove(file.id!)}><Trash2 size={15} /></WorkbenchButton> : <Check size={15} />}</div>; })}</div>
        <WorkbenchSurface className="material-preview panel-surface"><Flex className="panel-heading"><strong>素材预览</strong><span>{selectedMaterial ? `v${selectedMaterial.version || 1} · ${materialDisplayName(selectedMaterial)}` : "未选择"}</span></Flex>{selectedMaterial ? <>{selectedMaterial.sourceUrl && <a className="material-source-link" href={selectedMaterial.sourceUrl} target="_blank" rel="noreferrer">打开来源链接 <ArrowRight size={13} /></a>}{isImage && inlineUrl ? <img src={inlineUrl} alt={materialDisplayName(selectedMaterial)} /> : (isPdf || isHtml) && inlineUrl ? <iframe title={materialDisplayName(selectedMaterial)} src={inlineUrl} sandbox={isHtml ? (selectedMaterial.officialMaterialId || selectedMaterial.designSystemId ? "allow-scripts allow-same-origin" : "allow-scripts") : undefined} /> : selectedMaterial.content && !selectedMaterial.content.startsWith("[二进制文件") ? <pre>{selectedMaterial.content}</pre> : <WorkbenchEmpty className="execution-empty" description={<>当前文件使用下载方式查看原始内容。</>} />}{scope === "workspace" && selectedMaterial.id && <Flex className="workspace-reference-list"><strong>项目引用</strong>{(workspaceReferences[selectedMaterial.id] || []).length ? (workspaceReferences[selectedMaterial.id] || []).map((reference) => <span key={reference.id}>{reference.name}</span>) : <small>尚未被项目引用</small>}</Flex>}</> : <WorkbenchEmpty className="execution-empty" description={<>选择一项素材查看预览。</>} />}{selectedMaterial?.id && <div className="material-version-list"><strong>版本历史</strong>{materialVersions.map((version) => { const versionNumber = version.version || 1; const current = versionNumber === (selectedMaterial.version || 1); return <div className={current ? "material-version-row current" : "material-version-row"} key={versionNumber}><span>v{versionNumber}</span><small>{version.updatedAt ? new Date(version.updatedAt).toLocaleString("zh-CN") : "初始版本"}{current ? " · 当前" : ""}</small><Flex className="material-version-actions"><a aria-label={`下载版本 v${versionNumber}`} href={versionDownloadUrl(selectedMaterial.id!, versionNumber)} download={version.name || version.label}><Download size={13} /></a>{!current && <><WorkbenchButton type="button" disabled={isBusy} onClick={() => void compareVersion(versionNumber)}>对比</WorkbenchButton><WorkbenchButton type="button" disabled={isBusy} onClick={() => void restoreVersion(versionNumber)}>恢复</WorkbenchButton><WorkbenchButton type="button" className="danger" aria-label={`删除版本 v${versionNumber}`} disabled={isBusy} onClick={() => void removeVersion(versionNumber)}><Trash2 size={12} /></WorkbenchButton></>}</Flex></div>; })}{comparison && <div className="material-comparison"><div><strong>v{comparison.fromVersion} → v{comparison.toVersion}</strong><span>{comparison.summary}</span></div><pre>{comparison.diff}</pre></div>}</div>}</WorkbenchSurface>
      </div>
      {status && <p className="settings-note">{status}</p>}
    </>}
  </section>;
}

export function DesignSystemModal({ system, editor, onEditorChange, tab, onTabChange, projects, targetProjectId, onTargetProjectChange, hasCurrentProject, busy, applied, onSave, onPublish, onDelete, onApply, onClose }: { system: DesignSystem; editor: DesignSystemEditor; onEditorChange: (value: DesignSystemEditor) => void; tab: "preview" | "html" | "tokens" | "spec"; onTabChange: (value: "preview" | "html" | "tokens" | "spec") => void; projects: Project[]; targetProjectId: string; onTargetProjectChange: (value: string) => void; hasCurrentProject: boolean; busy: boolean; applied: boolean; onSave: () => void; onPublish: () => void; onDelete: () => void; onApply: () => void; onClose: () => void }) {
  const draft = system.status === "draft";
  const update = (key: keyof DesignSystemEditor, value: string) => onEditorChange({ ...editor, [key]: value });
  return <WorkbenchModal label={`${system.name}设计体系`} className="official-material-modal design-system-editor-modal" onClose={onClose}><header><div><span>{draft ? "设计体系草稿" : "已发布设计体系"} · 来自 {system.sourceProjectName}</span><h2>{system.name}</h2></div><WorkbenchButton type="button" aria-label="关闭设计体系" onClick={onClose}><X size={18} /></WorkbenchButton></header><div className="official-material-modal-body"><div className="official-modal-preview"><Tabs className="design-system-detail-tabs" activeKey={tab} size="small"
    onChange={key => onTabChange(key as typeof tab)}
    items={[
      { key: "preview", label: "预览" },
      ...(draft ? [{ key: "html", label: "预览代码" }] : []),
      { key: "tokens", label: "Token" },
      { key: "spec", label: "DESIGN.md" },
    ]} />{tab === "preview" ? <iframe className="official-detail-frame" title={`${system.name}预览`} srcDoc={editor.previewHtml} sandbox="" /> : tab === "html" ? <WorkbenchTextArea aria-label="预览 HTML" className="design-system-code-editor" value={editor.previewHtml} onChange={(event) => update("previewHtml", event.target.value)} /> : tab === "tokens" ? draft ? <WorkbenchTextArea aria-label="设计变量 CSS" className="design-system-code-editor" value={editor.tokensCss} onChange={(event) => update("tokensCss", event.target.value)} /> : <pre>{editor.tokensCss}</pre> : draft ? <WorkbenchTextArea aria-label="设计规范 Markdown" className="design-system-code-editor" value={editor.designMarkdown} onChange={(event) => update("designMarkdown", event.target.value)} /> : <pre>{editor.designMarkdown}</pre>}</div><aside>{draft ? <><label>名称<WorkbenchInput aria-label="设计体系名称" value={editor.name} maxLength={60} onChange={(event) => update("name", event.target.value)} /></label><label>说明<WorkbenchTextArea aria-label="设计体系说明" value={editor.description} maxLength={300} onChange={(event) => update("description", event.target.value)} /></label><label>标签<WorkbenchInput aria-label="设计体系标签" value={editor.tags} onChange={(event) => update("tags", event.target.value)} placeholder="使用逗号分隔" /></label><div className="design-system-draft-actions"><WorkbenchButton type="button" className="danger" disabled={busy} onClick={onDelete}>删除草稿</WorkbenchButton><WorkbenchButton type="button" disabled={busy} onClick={onSave}>保存草稿</WorkbenchButton></div><WorkbenchButton type="button" className="primary-button" disabled={busy} onClick={onPublish}>保存并发布</WorkbenchButton></> : <><p>{system.description}</p><span className="official-material-tags">{system.tags.map((tag) => <em key={tag}>{tag}</em>)}</span><div className="design-system-downloads"><a href={designSystemFileUrl(system.id, "preview.html")} download><Download size={13} />预览 HTML</a><a href={designSystemFileUrl(system.id, "tokens.css")} download><Download size={13} />Token</a><a href={designSystemFileUrl(system.id, "DESIGN.md")} download><Download size={13} />DESIGN.md</a></div>{!hasCurrentProject && projects.length > 0 && <label>目标项目<WorkbenchSelect aria-label="选择设计体系目标项目" value={targetProjectId} onChange={(event) => onTargetProjectChange(event.target.value)}>{projects.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}</WorkbenchSelect></label>}{projects.length > 0 || hasCurrentProject ? <WorkbenchButton type="button" className="primary-button" disabled={busy || applied || !targetProjectId} onClick={onApply}>{applied ? "已应用" : "应用到项目"}</WorkbenchButton> : null}</>}</aside></div></WorkbenchModal>;
}

export function PrototypeStarterModal({ starter, editor, onEditorChange, busy, onSave, onPublish, onDelete, onClose }: { starter: PrototypeStarter; editor: PrototypeStarterEditor; onEditorChange: (value: PrototypeStarterEditor) => void; busy: boolean; onSave: () => void; onPublish: () => void; onDelete: () => void; onClose: () => void }) {
  const draft = starter.status === "draft";
  return <WorkbenchModal label={`${starter.name}原型样板`} className="official-material-modal prototype-starter-modal" onClose={onClose}><header><div><span>{draft ? "原型样板草稿" : "已发布原型样板"}{starter.isSanitized ? " · 已自动脱敏提炼" : ""} · 来自 {starter.sourceProjectName}</span><h2>{starter.name}</h2></div><WorkbenchButton type="button" aria-label="关闭原型样板" onClick={onClose}><X size={18} /></WorkbenchButton></header><div className="official-material-modal-body"><div className="official-modal-preview"><iframe className="official-detail-frame" title={`${starter.name}预览`} src={prototypeStarterFileUrl(starter.id, starter.artifact.entryPath, true)} sandbox="allow-scripts" /><div className="prototype-starter-files"><strong>样板制品文件</strong>{starter.artifact.files.map((file) => <a key={file.path} href={prototypeStarterFileUrl(starter.id, file.path)} download={file.path}><Code2 size={13} />{file.path}<small>{file.mimeType}</small></a>)}</div></div><aside>{draft ? <><label>名称<WorkbenchInput aria-label="原型样板名称" value={editor.name} maxLength={60} onChange={(event) => onEditorChange({ ...editor, name: event.target.value })} /></label><label>说明<WorkbenchTextArea aria-label="原型样板说明" value={editor.description} maxLength={300} onChange={(event) => onEditorChange({ ...editor, description: event.target.value })} /></label><label>标签<WorkbenchInput aria-label="原型样板标签" value={editor.tags} onChange={(event) => onEditorChange({ ...editor, tags: event.target.value })} placeholder="使用逗号分隔" /></label>{starter.sanitizationSummary && <p className="template-library-note">已脱敏处理 {starter.sanitizationSummary.replacedTermsCount} 处项目私有标识并生成 STARTER.md。</p>}<div className="design-system-draft-actions"><WorkbenchButton type="button" className="danger" disabled={busy} onClick={onDelete}>删除草稿</WorkbenchButton><WorkbenchButton type="button" disabled={busy} onClick={onSave}>保存草稿</WorkbenchButton></div><WorkbenchButton type="button" className="primary-button" disabled={busy} onClick={onPublish}>保存并发布</WorkbenchButton></> : <><p>{starter.description}</p><span className="official-material-tags">{starter.tags.map((tag) => <em key={tag}>{tag}</em>)}</span><p className="template-library-note">已发布样板会在项目内“基于样板生成”中出现。</p></>}</aside></div></WorkbenchModal>;
}

export function ProjectTemplateModal({ template, editor, onEditorChange, busy, onSave, onPublish, onDelete, onUse, onClose }: { template: ProjectTemplate; editor: ProjectTemplateEditor; onEditorChange: (value: ProjectTemplateEditor) => void; busy: boolean; onSave: () => void; onPublish: () => void; onDelete: () => void; onUse: () => void; onClose: () => void }) {
  const draft = template.status === "draft";
  const updateDeliverable = (id: Deliverable["id"], value: string) => onEditorChange({ ...editor, deliverables: editor.deliverables.map((item) => item.id === id ? { ...item, lines: value.split("\n").map((line) => line.trim()).filter(Boolean) } : item) });
  return <WorkbenchModal label={`${template.name}交付流程模板`} className="official-material-modal project-template-modal" onClose={onClose}><header><div><span>{draft ? "交付流程模板草稿" : "已发布交付流程模板"} · 来自 {template.sourceProjectName}</span><h2>{template.name}</h2></div><WorkbenchButton type="button" aria-label="关闭交付流程模板" onClick={onClose}><X size={18} /></WorkbenchButton></header><div className="official-material-modal-body"><div className="project-template-editor-body"><label>创建提示<WorkbenchTextArea aria-label="模板创建提示" readOnly={!draft} value={editor.starterPrompt} onChange={(event) => onEditorChange({ ...editor, starterPrompt: event.target.value })} /></label><label>项目范围<WorkbenchTextArea aria-label="模板项目范围" readOnly={!draft} value={editor.scope} onChange={(event) => onEditorChange({ ...editor, scope: event.target.value })} /></label><div className="project-template-deliverables">{editor.deliverables.map((item) => <label key={item.id}>{item.title}<WorkbenchTextArea aria-label={`${item.title}模板内容`} readOnly={!draft} value={item.lines.join("\n")} onChange={(event) => updateDeliverable(item.id, event.target.value)} /></label>)}</div></div><aside>{draft ? <><label>名称<WorkbenchInput aria-label="交付流程模板名称" value={editor.name} onChange={(event) => onEditorChange({ ...editor, name: event.target.value })} /></label><label>说明<WorkbenchTextArea aria-label="交付流程模板说明" value={editor.description} onChange={(event) => onEditorChange({ ...editor, description: event.target.value })} /></label><label>标签<WorkbenchInput aria-label="交付流程模板标签" value={editor.tags} onChange={(event) => onEditorChange({ ...editor, tags: event.target.value })} /></label><label>项目类型<WorkbenchSelect aria-label="交付流程模板类型" value={editor.projectType} onChange={(event) => onEditorChange({ ...editor, projectType: event.target.value as ProjectType })}><option value="auto">自动识别</option><option value="website">官网</option><option value="saas">SaaS 后台</option><option value="mobile">移动应用</option><option value="game">小游戏</option><option value="existing">已有项目</option></WorkbenchSelect></label><div className="design-system-draft-actions"><WorkbenchButton type="button" className="danger" disabled={busy} onClick={onDelete}>删除草稿</WorkbenchButton><WorkbenchButton type="button" disabled={busy} onClick={onSave}>保存草稿</WorkbenchButton></div><WorkbenchButton type="button" className="primary-button" disabled={busy} onClick={onPublish}>保存并发布</WorkbenchButton></> : <><p>{template.description}</p><span className="official-material-tags">{template.tags.map((tag) => <em key={tag}>{tag}</em>)}</span><WorkbenchButton type="button" className="primary-button" disabled={busy} onClick={onUse}>使用此模板</WorkbenchButton></>}</aside></div></WorkbenchModal>;
}

export function OfficialMaterialThumbnail({ material }: { material: OfficialMaterial }) {
  const previewUrl = officialFileUrl(material.id, material.previewPath, true);
  if (material.mimeType?.startsWith("image/")) return <img className={`official-material-thumb-image image-${material.category}`} src={previewUrl} alt="" loading="lazy" decoding="async" />;
  if (material.category === "page-kit" && material.thumbnailPath) return <img className="official-material-thumb-image official-template-thumbnail" src={officialThumbnailUrl(material)} alt="" loading="lazy" decoding="async" />;
  if (material.category === "page-kit") return <div className="official-material-thumb official-template-cover-fallback" aria-hidden="true"><LayoutTemplate size={23} /><span>模板预览图暂不可用</span></div>;
  if (material.category === "ui-kit") return <iframe className="official-material-thumb official-material-thumb-frame" title={`${material.label}缩略图`} src={previewUrl} sandbox="" scrolling="no" tabIndex={-1} />;
  if (material.id === "official_component_primary_button") return <div className="official-material-thumb thumb-ui thumb-ui-button" aria-hidden="true"><span>主要行动</span><b>确认操作</b></div>;
  if (material.id === "official_component_text_field") return <div className="official-material-thumb thumb-ui thumb-ui-field" aria-hidden="true"><span>项目名称</span><b>新项目</b><em>填写一个便于识别的名称</em></div>;
  if (material.id === "official_component_status_badges") return <div className="official-material-thumb thumb-ui thumb-ui-status" aria-hidden="true"><i>已完成</i><i>待审阅</i><i>执行失败</i><i>草稿</i></div>;
  if (material.id === "official_component_metric_card") return <div className="official-material-thumb thumb-ui thumb-ui-metric" aria-hidden="true"><span>本月活跃用户</span><strong>12,840</strong><em>↑ 8.2%</em></div>;
  if (material.id === "official_component_data_table") return <div className="official-material-thumb thumb-ui thumb-ui-table" aria-hidden="true"><span><b>最近项目</b><em>共 3 项</em></span><i /><i /><i /></div>;
  if (material.id === "official_component_controls") return <div className="official-material-thumb thumb-controls" aria-hidden="true"><span className="thumb-title" /><div className="thumb-button-row"><i /><i /><i /></div><div className="thumb-field"><i /><b /></div><div className="thumb-switch-row"><i /><i /><i /></div></div>;
  if (material.id === "official_component_data_display") return <div className="official-material-thumb thumb-data" aria-hidden="true"><div className="thumb-metrics"><i /><i /><i /></div><div className="thumb-data-body"><span><i /><i /><i /><i /><i /></span><b><i /><i /><i /></b></div></div>;
  if (material.id === "official_template_marketing_home") return <div className="official-material-thumb thumb-marketing" aria-hidden="true"><div className="thumb-page-nav"><i /><span /><span /><b /></div><div className="thumb-page-hero"><span><i /><i /><b /></span><em /></div><div className="thumb-page-cards"><i /><i /><i /></div></div>;
  if (material.id === "official_template_interactive") return <div className="official-material-thumb thumb-interactive" aria-hidden="true"><div className="thumb-game-head"><i /><span /></div><div className="thumb-game-card"><i /><b /><span><em /><em /><em /></span></div><div className="thumb-game-progress"><i /></div></div>;
  const systemTone = material.id.replace("official_design_", "").replace("clear_", "");
  return <div className={`official-material-thumb thumb-system system-${systemTone}`} aria-hidden="true"><div className="thumb-system-nav"><i /><span /><span /><b /></div><div className="thumb-system-hero"><span><i /><i /><b /></span><em /></div><div className="thumb-system-grid"><i /><i /><i /></div></div>;
}

export function OfficialTemplatePreviewFrame({ src, title, className, viewport = "desktop" }: { src: string; title: string; className: string; viewport?: "desktop" | "tablet" | "mobile" }) {
  const frameShell = useRef<HTMLDivElement>(null);
  const dimensions = viewport === "desktop" ? { width: 1440, height: 900 } : viewport === "tablet" ? { width: 1024, height: 768 } : { width: 390, height: 844 };
  const [shellWidth, setShellWidth] = useState(1440);
  const scale = Math.min(1, shellWidth / dimensions.width);
  const [retryKey, setRetryKey] = useState(0);
  const previewKey = `${src}:${retryKey}`;
  const [probe, setProbe] = useState<{ key: string; ok: boolean } | null>(null);
  const [frameState, setFrameState] = useState<{ key: string; status: "loaded" | "error" } | null>(null);
  const status = (probe?.key === previewKey && !probe.ok) || (frameState?.key === previewKey && frameState.status === "error")
    ? "error" : probe?.key === previewKey && probe.ok && frameState?.key === previewKey && frameState.status === "loaded" ? "ready" : "loading";
  useEffect(() => {
    const controller = new AbortController();
    void fetch(src, { method: "HEAD", cache: "no-store", signal: controller.signal })
      .then((response) => { if (!controller.signal.aborted) setProbe({ key: previewKey, ok: response.ok }); })
      .catch(() => { if (!controller.signal.aborted) setProbe({ key: previewKey, ok: false }); });
    return () => controller.abort();
  }, [src, previewKey]);
  useEffect(() => {
    const shell = frameShell.current;
    if (!shell || typeof ResizeObserver === "undefined") return;
    const updateWidth = () => setShellWidth(shell.clientWidth);
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(shell);
    return () => observer.disconnect();
  }, [src]);
  return <div ref={frameShell} className={`official-html-preview ${className} preview-${status}`} style={{ height: `${dimensions.height * scale}px` }}>
    <iframe key={retryKey} title={title} src={src} width={dimensions.width} height={dimensions.height} loading="eager" style={{ left: `${Math.max(0, (shellWidth - dimensions.width * scale) / 2)}px`, transform: `scale(${scale})` }} sandbox="allow-scripts allow-same-origin" scrolling="no" onLoad={() => setFrameState({ key: previewKey, status: "loaded" })} onError={() => setFrameState({ key: previewKey, status: "error" })} />
    {status !== "ready" && <div className="official-preview-state" role="status" aria-live="polite">
      {status === "error" ? <>
        <span>预览加载失败</span>
        <WorkbenchButton type="button" onClick={() => setRetryKey((key) => key + 1)}>重新加载</WorkbenchButton>
      </> : <>
        <Skeleton active aria-hidden title={false} paragraph={{ rows: 3, width: ["100%", "78%", "56%"] }}
          style={{ width: "min(220px, 62%)" }} styles={{ paragraph: { marginBlock: 0 } }} />
        <span>正在加载预览…</span>
      </>}
    </div>}
  </div>;
}

export function MaterialIntakePanel({ scope, project, onProjectChange, onWorkspaceChange, onCreated, onStatus }: { scope: MaterialLibraryScope; project: Project | null; onProjectChange: (project: Project) => void; onWorkspaceChange: (materialId?: string) => Promise<void> | void; onCreated: (materialId: string) => void; onStatus: (status: string) => void }) {
  const [sourceKind, setSourceKind] = useState<MaterialSourceKind>("document");
  const [purpose, setPurpose] = useState<MaterialPurpose>("constraint");
  const [title, setTitle] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const upload = useRef<UploadRef>(null);

  async function uploadFiles(files: readonly File[]) {
    setIsSaving(true); onStatus("正在保存素材…");
    try {
      if (scope === "workspace") {
        let lastMaterial: Material | undefined;
        for (const file of files) lastMaterial = await uploadWorkspaceMaterial(file, materialUploadTypeForSource(sourceKind), purpose, sourceKind);
        if (lastMaterial?.id) { await onWorkspaceChange(lastMaterial.id); onCreated(lastMaterial.id); }
        onStatus(`已保存 ${files.length} 项到我的素材`);
      } else if (project) {
        let nextProject = project;
        for (const file of files) nextProject = await uploadProjectMaterial(project.id, file, materialUploadTypeForSource(sourceKind), purpose, sourceKind);
        onProjectChange(nextProject);
        const lastMaterial = nextProject.materials.at(-1);
        if (lastMaterial?.id) onCreated(lastMaterial.id);
        onStatus(`已保存 ${files.length} 项到当前项目`);
      }
    } catch (error) { onStatus(error instanceof Error ? error.message : "素材保存失败"); }
    finally { setIsSaving(false); }
  }

  async function saveTextSource() {
    const cleanTitle = title.trim();
    const cleanUrl = sourceUrl.trim();
    const cleanNotes = notes.trim();
    if (!cleanTitle || (sourceKind === "note" ? !cleanNotes : !cleanUrl)) return;
    setIsSaving(true); onStatus("正在保存素材…");
    try {
      const content = sourceKind === "note" ? cleanNotes : `${cleanTitle}\n${cleanUrl}${cleanNotes ? `\n\n${cleanNotes}` : ""}`;
      const input = {
        type: materialTypeForSource(sourceKind), purpose, sourceKind, sourceUrl: sourceKind === "note" ? undefined : cleanUrl,
        label: cleanTitle, name: sourceKind === "note" ? `${cleanTitle}.md` : cleanTitle,
        content, size: new TextEncoder().encode(content).length, mimeType: sourceKind === "note" ? "text/markdown" : "text/uri-list"
      };
      if (scope === "workspace") {
        const created = await addWorkspaceMaterial(input);
        if (created.id) { await onWorkspaceChange(created.id); onCreated(created.id); }
        onStatus("素材已保存到我的素材");
      } else if (project) {
        const nextProject = await addProjectMaterial(project.id, input);
        onProjectChange(nextProject);
        const created = nextProject.materials.find((material) => material.name === input.name);
        if (created?.id) onCreated(created.id);
        onStatus("素材已保存到当前项目");
      }
      setTitle(""); setSourceUrl(""); setNotes("");
    } catch (error) { onStatus(error instanceof Error ? error.message : "素材保存失败"); }
    finally { setIsSaving(false); }
  }

  const acceptsFiles = ["document", "repository", "prototype", "asset"].includes(sourceKind);
  return <section className="material-intake panel-surface"><Flex className="panel-heading"><strong>{scope === "workspace" ? "添加我的素材" : "添加项目素材"}</strong><span>{scope === "workspace" ? "保存后可以跨项目复用，添加到项目时可重新选择用途" : "先选来源，再标明 Agent 应如何使用"}</span></Flex><div className="material-source-options">{materialSourceOptions.map((option) => <WorkbenchButton type="button" className={sourceKind === option.id ? "selected" : ""} key={option.id} onClick={() => setSourceKind(option.id)}><span>{option.id === "repository" ? <Code2 size={15} /> : option.id === "prototype" ? <LayoutTemplate size={15} /> : option.id === "asset" ? <Sparkles size={15} /> : option.id === "link" ? <Share2 size={15} /> : <FileText size={15} />}</span><strong>{option.title}</strong><small>{option.description}</small></WorkbenchButton>)}</div><div className="material-purpose-selector"><div><strong>{scope === "workspace" ? "默认用途" : "这项素材的用途"}</strong><span>{scope === "workspace" ? "添加到项目时可以重新选择" : "用途会直接写入 Agent 上下文"}</span></div>{materialPurposeOptions.map((option) => <WorkbenchButton type="button" className={purpose === option.id ? `selected purpose-${option.id}` : ""} key={option.id} onClick={() => setPurpose(option.id)}><strong>{option.title}</strong><small>{option.description}</small></WorkbenchButton>)}</div>
    {(sourceKind === "repository" || sourceKind === "link") && <div className="material-link-form"><label>名称<WorkbenchInput aria-label="素材名称" value={title} onChange={(event) => setTitle(event.target.value)} placeholder={sourceKind === "repository" ? "例如：前端代码仓库" : "例如：竞品页面"} /></label><label>地址<WorkbenchInput aria-label="素材地址" type="url" value={sourceUrl} onChange={(event) => setSourceUrl(event.target.value)} placeholder="https://…" /></label><label className="wide">补充说明<WorkbenchTextArea aria-label="素材补充说明" value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="说明需要关注的目录、页面、风格或限制（可选）" /></label><WorkbenchButton type="button" className="primary-button" disabled={isSaving || !title.trim() || !sourceUrl.trim()} onClick={() => void saveTextSource()}>{isSaving ? "保存中…" : sourceKind === "repository" ? "保存仓库地址" : "保存外部链接"}</WorkbenchButton></div>}
    {sourceKind === "note" && <div className="material-link-form"><label>名称<WorkbenchInput aria-label="素材名称" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="例如：项目限制补充" /></label><label className="wide">说明内容<WorkbenchTextArea aria-label="文字素材内容" value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="填写 Agent 必须知道的事实、限制或参考方向" /></label><WorkbenchButton type="button" className="primary-button" disabled={isSaving || !title.trim() || !notes.trim()} onClick={() => void saveTextSource()}>{isSaving ? "保存中…" : "保存文字说明"}</WorkbenchButton></div>}
    {acceptsFiles && <FileUpload.Dragger
      ref={upload}
      id={`materials-upload-${sourceKind}`}
      aria-label="上传素材文件"
      accept={materialAccept(sourceKind)}
      multiple
      disabled={isSaving}
      showUploadList={false}
      openFileDialogOnClick={false}
      hasControlInside
      styles={{ trigger: { marginTop: 12 } }}
      beforeUpload={(file, batch) => {
        if (file === batch[0]) void uploadFiles(batch);
        return FileUpload.LIST_IGNORE;
      }}
    >
      <Flex vertical align="center" gap={8}>
        <Typography.Text type="warning"><Upload size={21} aria-hidden /></Typography.Text>
        <Typography.Text strong>
          {sourceKind === "repository" ? "上传本地代码、压缩包或关键文件" : `上传${materialSourceLabel(sourceKind)}`}
        </Typography.Text>
        <Typography.Text type="secondary">原始文件保存在本地，单文件上限 50MB</Typography.Text>
        <Button type="primary" disabled={isSaving}
          onClick={() => upload.current?.nativeElement?.querySelector("input")?.click()}>
          {isSaving ? "处理中…" : "选择文件"}
        </Button>
      </Flex>
    </FileUpload.Dragger>}
  </section>;
}
