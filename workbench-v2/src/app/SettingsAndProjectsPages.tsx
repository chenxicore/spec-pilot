import { Alert, Dropdown, Empty, Flex, Listy, Menu, Skeleton, Tag, Button } from "antd";
import { confirmWorkbenchAction, WorkbenchButton, WorkbenchCheckbox, WorkbenchDisclosure, WorkbenchInput, WorkbenchSelect, WorkbenchUpload, WorkbenchEmpty, WorkbenchSurface } from "./antd-controls";
import { ProviderModelPicker } from './ProviderModelPicker';
import {
  ArrowRight,
  BrainCircuit,
  Boxes,
  Bot,
  Check,
  CircleHelp,
  ClipboardList,
  Download,
  FilePenLine,
  FolderOpen,
  Languages,
  MoreHorizontal,
  Palette,
  PlugZap,
  Pencil,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { PageHeading } from "./page-heading";
import { projectHasUi } from "../../../src/domain/project/delivery-profile";
import { prototypeApprovalReadiness } from "../../../src/domain/project/prototypeReviewPolicy";
import {
  PROJECT_REVIEW_ITEMS,
  type AgentProfile,
  type AgentRole,
  type AppSettings,
  type Deliverable,
  type Project,
  type ProviderDiagnostic,
  type ProviderTestResult,
  type RuntimeReadiness,
  type StorageHealth,
} from "../../../src/domain/project/types";
import {
  deleteProject,
  getProjectReview,
  getRuntimeReadiness,
  getSettings,
  getStartupCheck,
  getStorageHealth,
  importProjectBackup,
  importWorkspaceResources,
  listProjects,
  projectBackupUrl,
  renameProject,
  saveProjectReview,
  saveSettings,
  testProvider as testProviderApi,
  workspaceResourceBackupUrl,
  type StartupCheck,
} from "./api";
import { deliverableStatusLabel } from "./materialHelpers";
import { CapabilityLibrary } from "./CapabilityLibrary";
import type { SettingsSection } from "./navigation";
import { useSessionViewState } from "./use-session-view-state";

export type DeliveryTab = "overview" | "prototype" | "prd" | "technical" | "plan" | "task" | "changes";

export function ProjectsPageV2({ onOpen, onProjectChange, onProjectDelete }: { onOpen: (project: Project) => void; onProjectChange: (project: Project) => void; onProjectDelete: (projectId: string) => void }) {
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [editingId, setEditingId] = useState("");
  const [editingName, setEditingName] = useState("");
  const [deletingId, setDeletingId] = useState("");
  const [isImporting, setIsImporting] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [openMenuId, setOpenMenuId] = useState("");
  const [projectQuery, setProjectQuery] = useSessionViewState<string>("projects:name-search", "");
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setIsLoading(true); setError("");
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    void listProjects(controller.signal).then((result) => {
      if (active) setProjects(Array.isArray(result.projects) ? result.projects : []);
    }).catch((requestError) => {
      if (active) setError(controller.signal.aborted ? "项目读取超时，请重试。" : requestError instanceof Error ? requestError.message : "项目读取失败");
    }).finally(() => {
      window.clearTimeout(timeout);
      if (active) setIsLoading(false);
    });
    return () => { active = false; controller.abort(); window.clearTimeout(timeout); };
  }, [loadAttempt]);
  useEffect(() => { setOpenMenuId(""); }, [projectQuery]);
  const normalizedQuery = projectQuery.trim().toLocaleLowerCase();
  const visibleProjects = normalizedQuery ? projects.filter((project) => project.name.toLocaleLowerCase().includes(normalizedQuery)) : projects;
  function startRename(project: Project) { setEditingId(project.id); setEditingName(project.name); setStatus(""); }
  async function saveRename(project: Project) {
    const name = editingName.trim();
    if (!name || name === project.name) { setEditingId(""); return; }
    setStatus("正在保存项目名称…");
    try {
      const updated = await renameProject(project.id, name);
      setProjects((items) => [updated, ...items.filter((item) => item.id !== updated.id)]);
      onProjectChange(updated);
      setEditingId(""); setStatus("项目名称已更新");
    } catch (requestError) { setStatus(requestError instanceof Error ? requestError.message : "项目名称保存失败"); }
  }
  async function remove(savedProject: Project) {
    if (!await confirmWorkbenchAction(`删除「${savedProject.name}」？项目、交付物、任务、评审和项目本地素材将一并删除。`)) return;
    setDeletingId(savedProject.id); setStatus("正在删除项目…");
    try {
      await deleteProject(savedProject.id);
      setProjects((items) => items.filter((item) => item.id !== savedProject.id));
      if (editingId === savedProject.id) setEditingId("");
      onProjectDelete(savedProject.id); setStatus("项目已删除");
    } catch (requestError) { setStatus(requestError instanceof Error ? requestError.message : "项目删除失败"); }
    finally { setDeletingId(""); }
  }
  async function importBackup(file: File | undefined) {
    if (!file) return;
    setIsImporting(true); setStatus("正在导入项目备份…"); setError("");
    try {
      const imported = await importProjectBackup(file);
      setProjects((items) => [imported, ...items]);
      setStatus(`已导入「${imported.name}」的项目资料与历史记录；实施工作区代码需另行恢复，旧验证结果待重新验证。`);
    } catch (requestError) { setStatus(requestError instanceof Error ? requestError.message : "项目备份导入失败"); }
    finally { setIsImporting(false); }
  }
  return <section className="simple-page projects-page">
    <PageHeading className="material-page-heading" title="项目库" meta={isLoading ? "读取中" : error ? "读取失败" : normalizedQuery ? `${visibleProjects.length} / ${projects.length} 个项目` : `${projects.length} 个项目`} actions={
      <div className="project-library-heading-actions">
        <div className="project-library-search">
          <Search size={14} aria-hidden="true" />
          <WorkbenchInput ref={searchInputRef} aria-label="搜索项目名称" value={projectQuery} onChange={(event) => setProjectQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") setProjectQuery(""); }} placeholder="搜索项目名称…" />
          {projectQuery && <WorkbenchButton type="button" aria-label="清空项目搜索" onClick={() => { setProjectQuery(""); searchInputRef.current?.focus(); }}><X size={14} /></WorkbenchButton>}
        </div>
        <WorkbenchUpload aria-label="导入项目备份文件" id="project-backup-import" accept=".json,.specpilot-project.json,application/json"
          disabled={isImporting || isLoading} onChange={(event) => { const file = event.target.files?.[0]; void importBackup(file); }}
          trigger={<WorkbenchButton type="button" className="ghost-button" title="导入项目资料与历史记录；实施工作区代码需另行恢复并重新验证" disabled={isImporting || isLoading}><Upload size={14} />{isImporting ? "导入中…" : "导入项目"}</WorkbenchButton>} />
      </div>
    } />
    {status && !error && <p className="settings-note" role="status">{status}</p>}
    {isLoading ? <div className="project-library-loading" role="status" aria-label="正在读取项目">
      <span className="sr-only">正在读取项目…</span>
      {Array.from({ length: 4 }, (_, index) => <div className="project-skeleton-row" aria-hidden="true" key={index}>
        <Skeleton avatar={{ size: 36, shape: "square" }} active title={{ width: "38%" }} paragraph={{ rows: 1, width: "70%" }} />
        <Skeleton.Input active size="small" className="project-skeleton-date" />
      </div>)}
    </div> : error ? <Alert className="project-library-error" type="error" title="项目列表暂时未加载" description={error}
      action={<WorkbenchButton type="button" className="ghost-button" onClick={() => setLoadAttempt((attempt) => attempt + 1)}><RefreshCw size={14} />重新加载项目</WorkbenchButton>}
    /> : projects.length === 0 ? <Empty className="materials-empty project-library-empty"
      image={<FolderOpen size={18} aria-hidden />} description="还没有已保存项目。先从首页创建一个项目。" />
      : visibleProjects.length === 0 ? <Empty className="materials-empty project-library-empty"
        image={<Search size={18} aria-hidden />} description={<span role="status">没有找到匹配的项目，试试其他名称。</span>} />
      : <Listy className="saved-projects" items={visibleProjects} rowKey="id" virtual={false} classNames={{ item: "saved-project" }} itemRender={(savedProject) => <>
        {editingId === savedProject.id ? <div className="project-rename">
          <WorkbenchInput aria-label={`${savedProject.name}项目名称`} maxLength={80} value={editingName} onChange={(event) => setEditingName(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void saveRename(savedProject); if (event.key === "Escape") setEditingId(""); }} autoFocus />
          <div><WorkbenchButton type="button" onClick={() => setEditingId("")}>取消</WorkbenchButton><WorkbenchButton type="button" className="primary" disabled={!editingName.trim()} onClick={() => void saveRename(savedProject)}>保存</WorkbenchButton></div>
        </div> : <>
          <WorkbenchButton type="button" className="saved-project-open" aria-label={`继续开发 ${savedProject.name}`} onClick={() => onOpen(savedProject)}>
            <div className="project-avatar"><FolderOpen size={18} /></div>
            <div className="saved-project-content">
              <div className="saved-project-title"><strong>{savedProject.name}</strong>{savedProject.role === "acceptance-fixture" && <Tag className="project-role-badge" variant="filled">验收样本</Tag>}</div>
              {savedProject.summary && <p>{savedProject.summary}</p>}
            </div>
            <div className="saved-project-meta">
              {savedProject.progressSummary && <span className="saved-project-progress">{savedProject.progressSummary}</span>}
              <time dateTime={savedProject.updatedAt || savedProject.createdAt} title={`更新于 ${new Date(savedProject.updatedAt || savedProject.createdAt).toLocaleString("zh-CN")}`}>{new Date(savedProject.updatedAt || savedProject.createdAt).toLocaleDateString("zh-CN")}</time>
            </div>
          </WorkbenchButton>
          <ProjectRowActions project={savedProject} open={openMenuId === savedProject.id} onToggle={() => setOpenMenuId((current) => current === savedProject.id ? "" : savedProject.id)} onClose={() => setOpenMenuId((current) => current === savedProject.id ? "" : current)} disabled={deletingId === savedProject.id} onRename={() => startRename(savedProject)} onDelete={() => void remove(savedProject)} />
        </>}
      </>} />}
  </section>;
}

function ProjectRowActions({ project, open, onToggle, onClose, disabled, onRename, onDelete }: { project: Project; open: boolean; onToggle: () => void; onClose: () => void; disabled: boolean; onRename: () => void; onDelete: () => void }) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = `project-actions-${project.id}`;
  const closeAndFocus = () => {
    onClose();
    triggerRef.current?.focus({ preventScroll: true });
  };
  return <Dropdown open={open} trigger={["click"]} placement="bottomRight" autoFocus
    onOpenChange={value => { if (value && !open) onToggle(); else if (!value && open) onClose(); }}
    menu={{
      id: menuId,
      "aria-label": `${project.name}项目操作`,
      selectable: false,
      onKeyDown: event => { if (event.key === "Escape") closeAndFocus(); },
      items: [
        { key: "backup", label: <a aria-label={`备份 ${project.name}`} title="备份项目资料、原型与历史记录；工作区源码请单独下载" href={projectBackupUrl(project.id)} download><Download size={15} />备份项目</a> },
        { key: "rename", label: <span aria-label={`重命名 ${project.name}`}><Pencil size={15} />重命名</span> },
        { key: "delete", danger: true, label: <span aria-label={`删除 ${project.name}`}><Trash2 size={15} />删除项目</span> }
      ],
      onClick: ({ key }) => {
        closeAndFocus();
        if (key === "rename") onRename();
        if (key === "delete") onDelete();
      }
    }}>
    <WorkbenchButton ref={triggerRef} type="button" className="project-more-button"
      title="更多项目操作" aria-label={`更多操作 ${project.name}`} aria-haspopup="menu" aria-expanded={open}
      aria-controls={open ? menuId : undefined} disabled={disabled}
      onKeyDown={event => {
        if (!open && ["ArrowDown", "ArrowUp"].includes(event.key)) {
          event.preventDefault();
          onToggle();
        }
      }}><MoreHorizontal size={18} /></WorkbenchButton>
  </Dropdown>;
}

export function ProjectEntryPage({ title, action, onOpen }: { title: string; action: string; onOpen: (project: Project) => void }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => { let active = true; listProjects().then((result) => { if (active) setProjects(result.projects || []); }).catch((requestError) => { if (active) setError(requestError instanceof Error ? requestError.message : "项目读取失败"); }).finally(() => { if (active) setIsLoading(false); }); return () => { active = false; }; }, []);
  return <section className="simple-page project-entry-page"><PageHeading className="material-page-heading" title={title} meta={isLoading ? "读取中" : `${projects.length} 项`} />{error ? <WorkbenchEmpty className="materials-empty" description={<>{error}</>} /> : !isLoading && projects.length === 0 ? <WorkbenchEmpty className="materials-empty" description={<><FolderOpen size={18} />还没有已保存项目。先从首页创建一个项目。</>} /> : <div className="saved-projects">{projects.map((savedProject) => <article className="saved-project" key={savedProject.id}><WorkbenchButton type="button" className="saved-project-open" aria-label={`${action} ${savedProject.name}`} onClick={() => onOpen(savedProject)}><div className="project-avatar">{savedProject.name.slice(0, 1)}</div><div><strong>{savedProject.name}</strong><span>{savedProject.type}</span></div><em>{action}</em><ArrowRight size={17} /></WorkbenchButton></article>)}</div>}</section>;
}

export function ReviewPage({ project, deliverables, onBack, onOpenDeliverable, onOpenAgent }: { project: Project | null; deliverables: Deliverable[]; onBack: () => void; onOpenDeliverable: (tab: DeliveryTab) => void; onOpenAgent: () => void }) {
  const [checks, setChecks] = useState<Record<string, boolean>>({});
  const [status, setStatus] = useState("");
  const hasUi = Boolean(project && projectHasUi(project));
  const executionPaused = project?.role === "acceptance-fixture";
  const reviewItems = PROJECT_REVIEW_ITEMS;
  const deliveryItems: Array<[Deliverable["id"], string, DeliveryTab]> = [["prd", "需求说明 (PRD)", "prd"], ...(hasUi ? [["prototype", "原型", "prototype"] as [Deliverable["id"], string, DeliveryTab]] : []), ["technical", "技术方案", "technical"], ["plan", "开发计划", "plan"], ["task", "开发任务 (任务包)", "task"]];
  const approvedDeliverables = deliveryItems.filter(([id]) => deliverables.find((item) => item.id === id)?.status === "approved").length;
  const deliverablesApproved = approvedDeliverables === deliveryItems.length;
  const prototype = deliverables.find((item) => item.id === "prototype");
  const taskPackage = deliverables.find((item) => item.id === "task");
  const prototypeQualityReadiness = prototype ? prototypeApprovalReadiness(prototype) : undefined;
  const prototypeReady = !prototype || (prototype.status === "approved" && prototypeQualityReadiness?.status === "ready");
  const taskPackageReady = taskPackage?.status === "approved";
  const executionReady = prototypeReady && taskPackageReady;
  const prototypeGate = !prototype
    ? { label: "无原型", detail: "当前项目不包含原型交付物" }
    : prototypeQualityReadiness?.status !== "ready"
      ? { label: "待验收", detail: prototypeQualityReadiness?.reason || "当前原型质量证据不完整" }
      : prototype.status !== "approved"
        ? { label: "待批准", detail: "质量门禁已通过，请批准当前原型版本" }
        : { label: "已批准", detail: `v${prototype.version || 1} · 交互、覆盖与视觉门禁已通过` };
  const taskPackageGate = !taskPackage ? { label: "未生成", detail: "当前项目没有开发任务包" } : taskPackage.status !== "approved" ? { label: "待批准", detail: "批准当前任务包版本" } : { label: "已批准", detail: `v${taskPackage.version || 1} · 可以创建实现任务` };
  useEffect(() => { if (project) void getProjectReview(project.id).then((review) => setChecks(review.checks)).catch(() => setStatus("评审状态读取失败")); }, [project?.id]);
  async function submit() { if (!project || executionPaused) return; setStatus("正在保存评审…"); try { const review = await saveProjectReview(project.id, checks); setChecks(review.checks); setStatus(review.status === "approved" ? executionReady ? "项目检查已完成；人工任务门禁已满足。" : "项目检查已完成；人工任务门禁仍有待处理项。" : "评审进度已保存"); } catch (error) { setStatus(error instanceof Error ? error.message : "评审保存失败"); } }
  const checksApproved = reviewItems.every((item) => checks[item]);
  if (!project) return <section className="simple-page review-page"><PageHeading title="评审" /><WorkbenchEmpty className="materials-empty" description={<><ClipboardList size={18} />打开一个项目后开始评审。</>} /></section>;
  const reviewStatus = status || (executionPaused ? "这是历史验收样本，仅支持查看评审状态。" : checksApproved ? executionReady ? "项目检查已完成；人工任务门禁已满足。" : "项目检查已完成；人工任务门禁仍有待处理项。" : "逐项确认项目上下文并保存检查结果。");
  return <section className="simple-page review-page"><PageHeading title="评审" meta={`${project.name} · 核对关键交付物批准状态并完成上线前人工检查`} actions={<WorkbenchButton type="button" className="back-link" onClick={onBack}>← 返回完整项目</WorkbenchButton>} /><Flex vertical className="review-page-content"><WorkbenchSurface className="review-execution-gate"><Flex className="panel-heading"><strong>人工任务门禁</strong><span className={executionReady ? "approved" : "pending"}>{executionReady ? "已满足" : "待处理"}</span></Flex>{hasUi && <WorkbenchButton type="button" onClick={() => onOpenDeliverable("prototype")}><span><strong>原型</strong><small>{prototypeGate.detail}</small></span><em className={prototypeReady ? "approved" : "pending"}>{prototypeGate.label}</em><ArrowRight size={14} /></WorkbenchButton>}<WorkbenchButton type="button" onClick={() => onOpenDeliverable("task")}><span><strong>开发任务 (任务包)</strong><small>{taskPackageGate.detail}</small></span><em className={taskPackageReady ? "approved" : "pending"}>{taskPackageGate.label}</em><ArrowRight size={14} /></WorkbenchButton><div className="review-gate-footer"><span>探索执行允许草稿并需人工审阅；正式交付要求项目检查、任务包批准{hasUi ? "及原型质量门禁通过" : ""}。</span>{executionReady && !executionPaused && <WorkbenchButton type="button" className="primary-button" onClick={onOpenAgent}><Bot size={15} />进入执行中心</WorkbenchButton>}</div></WorkbenchSurface><div className="review-deliverables"><Flex className="panel-heading"><strong>完整交付批准状态</strong><span className={deliverablesApproved ? "approved" : "pending"}>{approvedDeliverables}/{deliveryItems.length} 已批准</span></Flex>{deliveryItems.map(([id, label, target]) => { const deliverable = deliverables.find((item) => item.id === id); return <WorkbenchButton type="button" key={id} onClick={() => onOpenDeliverable(target)}><span><strong>{label}</strong><small>{deliverable ? `v${deliverable.version || 1}${deliverable.updatedAt ? ` · ${new Date(deliverable.updatedAt).toLocaleDateString("zh-CN")}` : ""}` : "尚未生成版本"}</small></span><em className={deliverable?.status === "approved" ? "approved" : "pending"}>{deliverable ? deliverableStatusLabel(deliverable.status) : "未生成"}</em><ArrowRight size={14} /></WorkbenchButton>; })}<p className="review-section-note">{hasUi ? "五项批准用于完整交付与模板发布；正式实施至少要求任务包批准及当前原型批准、验收通过。" : "当前无页面项目只批准适用的方案与任务；正式实施以任务包批准和代码测试为依据。"}</p></div><div className="review-card"><Flex className="panel-heading"><strong>项目检查</strong><span>{checksApproved ? "已完成" : "进行中"}</span></Flex>{reviewItems.map((item) => <WorkbenchCheckbox className="review-check" key={item} disabled={executionPaused} checked={Boolean(checks[item])} onChange={(event) => setChecks((current) => ({ ...current, [item]: event.target.checked }))} ><span>{item === "页面范围与核心路径" && !hasUi ? "模块范围与核心路径" : item}</span></WorkbenchCheckbox>)}<div className="review-footer"><span>{reviewStatus}</span>{!executionPaused && <WorkbenchButton type="button" className="primary-button" onClick={() => void submit()}><Check size={15} />保存评审</WorkbenchButton>}</div></div></Flex></section>;
}

const cliPresentation: Record<string, { vendor: string; mark: string }> = {
  claude: { vendor: "Anthropic official CLI", mark: "✦" },
  codex: { vendor: "OpenAI official CLI", mark: "⌁" },
  opencode: { vendor: "Open-source agent CLI", mark: "O" },
  grok: { vendor: "xAI coding CLI", mark: "×" },
  copilot: { vendor: "GitHub coding CLI", mark: "◉" },
  pi: { vendor: "Pi coding agent · RPC", mark: "π" },
  gemini: { vendor: "Google Gemini CLI", mark: "G" },
  hermes: { vendor: "Hermes · ACP", mark: "H" },
  kimi: { vendor: "Kimi CLI · ACP", mark: "K" },
  antigravity: { vendor: "Google Antigravity CLI", mark: "A" }
};

type SettingsSectionId = "execution" | "rules-memory" | "skills-design" | "integrations" | "workspace-data" | "preferences";

const settingsSections: Array<{ id: SettingsSectionId; label: string; description: string; icon: typeof SlidersHorizontal }> = [
  { id: "execution", label: "执行与模型", description: "Agent、模型和阶段路由", icon: SlidersHorizontal },
  { id: "rules-memory", label: "规则与记忆", description: "当前项目和跨项目经验", icon: BrainCircuit },
  { id: "skills-design", label: "技能与设计体系", description: "Starter、技能和视觉基座", icon: Boxes },
  { id: "integrations", label: "集成与工具", description: "MCP 服务与外部工具", icon: PlugZap },
  { id: "workspace-data", label: "数据与迁移", description: "备份、恢复和工作区验证", icon: ShieldCheck },
  { id: "preferences", label: "界面偏好", description: "语言、外观和通知", icon: Palette },
];

function SettingsNavigation({ activeSection, onSelect }: {
  activeSection: SettingsSectionId;
  onSelect: (id: SettingsSectionId) => void;
}) {
  return <nav className="settings-nav" aria-label="设置分类">
    <div className="settings-nav-heading"><strong>设置</strong><span>工作台能力与默认值</span></div>
    <Menu className="settings-antd-menu" mode="inline" inlineIndent={11} selectedKeys={[activeSection]}
      onClick={({ key }) => onSelect(key as SettingsSectionId)}
      items={settingsSections.map(({ id, label, description, icon: Icon }) => ({
        key: id, icon: <Icon size={17} />,
        label: <span className="settings-menu-copy" aria-current={activeSection === id ? "page" : undefined}>
          <strong>{label}</strong><small>{description}</small>
        </span>
      }))}
    />
  </nav>;
}

const SETTINGS_CACHE_TTL = 30_000;
const SETTINGS_REQUEST_TIMEOUT = 8_000;
// Keep the browser fast between visits, but never let one jsdom test leak
// readiness data into the next test case.
const SETTINGS_CACHE_ENABLED = typeof window === "undefined" || !window.navigator.userAgent.toLowerCase().includes("jsdom");
type SettingsCacheEnvelope<T> = { savedAt: number; value: T };
const settingsCacheKeys = {
  settings: "specpilot:settings-cache:settings:v1",
  readiness: "specpilot:settings-cache:readiness:v1",
  storageHealth: "specpilot:settings-cache:storage-health:v1",
  startupCheck: "specpilot:settings-cache:startup-check:v1",
} as const;
function readSettingsCache<T>(key: string): SettingsCacheEnvelope<T> | null {
  if (!SETTINGS_CACHE_ENABLED || typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SettingsCacheEnvelope<T>;
    return typeof parsed.savedAt === "number" && parsed.value ? parsed : null;
  } catch {
    return null;
  }
}
function writeSettingsCache<T>(key: string, value: T, savedAt = Date.now()) {
  if (!SETTINGS_CACHE_ENABLED || typeof window === "undefined") return;
  try { window.localStorage.setItem(key, JSON.stringify({ savedAt, value } satisfies SettingsCacheEnvelope<T>)); } catch { /* storage is optional */ }
}
const persistedSettings = readSettingsCache<AppSettings>(settingsCacheKeys.settings);
const isSettingsSnapshot = (value: AppSettings | null | undefined): value is AppSettings => Boolean(value && Array.isArray(value.agentProfiles));
let settingsCache: AppSettings | null = isSettingsSnapshot(persistedSettings?.value) ? persistedSettings.value : null;
let settingsCacheAt = persistedSettings?.savedAt || 0;
const persistedReadiness = readSettingsCache<RuntimeReadiness>(settingsCacheKeys.readiness);
const persistedStorageHealth = readSettingsCache<StorageHealth>(settingsCacheKeys.storageHealth);
const persistedStartupCheck = readSettingsCache<StartupCheck>(settingsCacheKeys.startupCheck);
let readinessCache: RuntimeReadiness | null = persistedReadiness?.value || null;
let readinessCacheAt = persistedReadiness?.savedAt || 0;
let storageHealthCache: StorageHealth | null = persistedStorageHealth?.value || null;
let storageHealthCacheAt = persistedStorageHealth?.savedAt || 0;
let startupCheckCache: StartupCheck | null = persistedStartupCheck?.value || null;
let startupCheckCacheAt = persistedStartupCheck?.savedAt || 0;
const cacheFresh = (timestamp: number) => Date.now() - timestamp < SETTINGS_CACHE_TTL;
function cacheReadiness(value: RuntimeReadiness) { const savedAt = Date.now(); readinessCache = value; readinessCacheAt = savedAt; writeSettingsCache(settingsCacheKeys.readiness, value, savedAt); }
function cacheStorageHealth(value: StorageHealth) { const savedAt = Date.now(); storageHealthCache = value; storageHealthCacheAt = savedAt; writeSettingsCache(settingsCacheKeys.storageHealth, value, savedAt); }
function cacheStartupCheck(value: StartupCheck) { const savedAt = Date.now(); startupCheckCache = value; startupCheckCacheAt = savedAt; writeSettingsCache(settingsCacheKeys.startupCheck, value, savedAt); }

export function SettingsPageV2({ onOpenResources, onClose, draft, onDraftChange, section, onSectionChange }: { onOpenResources?: (target?: "materials" | "design-systems" | "templates") => void; onClose?: () => void; draft?: AppSettings | null; onDraftChange?: (draft: AppSettings | null, savedDraft?: AppSettings) => void; section?: SettingsSection; onSectionChange?: (section: SettingsSection) => void }) {
  const [settings, setSettings] = useState<AppSettings | null>(() => draft || (SETTINGS_CACHE_ENABLED ? settingsCache : null));
  const dirty = useRef(Boolean(draft));
  const latestSettings = useRef(settings);
  latestSettings.current = settings;
  function updateDraft(updater: (current: AppSettings | null) => AppSettings | null) {
    const next = updater(settings);
    dirty.current = true;
    latestSettings.current = next;
    setSettings(next);
    setStatus("有未保存的修改");
    onDraftChange?.(next);
  }
  const [readiness, setReadiness] = useState<RuntimeReadiness | null>(null);
  const [startupCheck, setStartupCheck] = useState<StartupCheck | null>(null);
  const [storageHealth, setStorageHealth] = useState<StorageHealth | null>(null);
  const [status, setStatus] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [isRefreshingStartupCheck, setIsRefreshingStartupCheck] = useState(false);
  const [isRefreshingReadiness, setIsRefreshingReadiness] = useState(false);
  const [showAllCli, setShowAllCli] = useState(false);
  const [isImportingResources, setIsImportingResources] = useState(false);
  const [resourceStatus, setResourceStatus] = useState("");
  const [settingsLoadError, setSettingsLoadError] = useState("");
  const [settingsLoadAttempt, setSettingsLoadAttempt] = useState(0);
  const [localSection, setLocalSection] = useState<SettingsSectionId>("execution");
  const activeSection = section || localSection;
  function setActiveSection(next: SettingsSectionId) { setLocalSection(next); onSectionChange?.(next); }
  const contentRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [activeSection]);
  const [providerTests, setProviderTests] = useState<Partial<Record<AgentProfile["id"], { status: "testing" | "success" | "error"; message: string; latencyMs?: number; diagnostics?: ProviderDiagnostic[] }>>>({});
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), SETTINGS_REQUEST_TIMEOUT);
    const hasSettings = SETTINGS_CACHE_ENABLED && Boolean(settingsCache && cacheFresh(settingsCacheAt));
    const hasReadiness = SETTINGS_CACHE_ENABLED && Boolean(readinessCache);
    const hasStorageHealth = SETTINGS_CACHE_ENABLED && Boolean(storageHealthCache);
    const hasStartupCheck = SETTINGS_CACHE_ENABLED && Boolean(startupCheckCache);
    const refreshReadinessInBackground = !hasReadiness || !cacheFresh(readinessCacheAt);
    const refreshStorageInBackground = !hasStorageHealth || !cacheFresh(storageHealthCacheAt);
    const refreshStartupInBackground = !hasStartupCheck || !cacheFresh(startupCheckCacheAt);
    if (hasSettings && !dirty.current) setSettings(settingsCache);
    if (hasReadiness) setReadiness(readinessCache);
    if (hasStorageHealth) setStorageHealth(storageHealthCache);
    if (hasStartupCheck) setStartupCheck(startupCheckCache);
    const settingsRequest = hasSettings ? Promise.resolve(settingsCache) : getSettings(controller.signal).then((nextSettings) => {
      if (!isSettingsSnapshot(nextSettings)) throw new Error("INVALID_SETTINGS_RESPONSE");
      if (SETTINGS_CACHE_ENABLED) { settingsCache = nextSettings; settingsCacheAt = Date.now(); writeSettingsCache(settingsCacheKeys.settings, nextSettings, settingsCacheAt); }
      return nextSettings;
    });
    settingsRequest.then((nextSettings) => { if (active && nextSettings) { if (!dirty.current) setSettings(nextSettings); setSettingsLoadError(""); } }).catch((error) => { if (!active) return; if (settingsCache) { if (!dirty.current) setSettings(settingsCache); setSettingsLoadError("设置服务暂时未响应，保留当前配置。"); } else { setSettingsLoadError(error?.name === "AbortError" ? "设置读取超时，请重试。" : "设置读取失败，请重试。"); } }).finally(() => window.clearTimeout(timeout));
    const readinessRequest = refreshReadinessInBackground ? getRuntimeReadiness().then((nextReadiness) => { cacheReadiness(nextReadiness); return nextReadiness; }) : Promise.resolve(readinessCache);
    readinessRequest.then((nextReadiness) => { if (active && nextReadiness) setReadiness(nextReadiness); }).catch(() => { if (active) setStatus("CLI 状态读取失败"); });
    const storageRequest = refreshStorageInBackground ? getStorageHealth().then((nextStorageHealth) => { cacheStorageHealth(nextStorageHealth); return nextStorageHealth; }) : Promise.resolve(storageHealthCache);
    storageRequest.then((nextStorageHealth) => { if (active && nextStorageHealth) setStorageHealth(nextStorageHealth); }).catch(() => { if (active) setStatus("存储状态读取失败"); });
    const startupRequest = refreshStartupInBackground ? getStartupCheck().then((nextStartupCheck) => { cacheStartupCheck(nextStartupCheck); return nextStartupCheck; }) : Promise.resolve(startupCheckCache);
    startupRequest.then((nextStartupCheck) => { if (active && nextStartupCheck) setStartupCheck(nextStartupCheck); }).catch(() => { if (active) setStatus("启动检查读取失败"); });
    return () => { active = false; controller.abort(); window.clearTimeout(timeout); };
  }, [settingsLoadAttempt]);
  async function refreshReadiness() { setIsRefreshingReadiness(true); try { const next = await getRuntimeReadiness(); cacheReadiness(next); setReadiness(next); } catch (error) { setStatus(error instanceof Error ? error.message : "CLI 扫描失败"); } finally { setIsRefreshingReadiness(false); } }
  async function refreshStartupCheck() { setIsRefreshingStartupCheck(true); try { const next = await getStartupCheck(); cacheStartupCheck(next); setStartupCheck(next); } catch (error) { setStatus(error instanceof Error ? error.message : "首次启动检查失败"); } finally { setIsRefreshingStartupCheck(false); } }
  function acceptSavedSettings(next: AppSettings, submitted: AppSettings) {
    settingsCache = next; settingsCacheAt = Date.now(); writeSettingsCache(settingsCacheKeys.settings, next, settingsCacheAt);
    if (latestSettings.current === submitted) { setSettings(next); dirty.current = false; }
    onDraftChange?.(null, submitted);
  }
  async function submit() { if (!settings || isSaving) return; setIsSaving(true); setStatus("正在保存…"); try { const next = await saveSettings(settings); acceptSavedSettings(next, settings); setSettingsLoadError(""); setStatus(dirty.current ? "已保存提交的配置，仍有新修改待保存" : "设置已保存"); } catch (error) { setStatus(error instanceof Error ? error.message : "设置保存失败"); } finally { setIsSaving(false); } }
  async function testConnection(providerId: AgentProfile["id"]) {
    if (!settings) return;
    setProviderTests((current) => ({ ...current, [providerId]: { status: "testing", message: "正在发送真实测试请求…" } }));
    try {
      const nextSettings = await saveSettings(settings);
      acceptSavedSettings(nextSettings, settings);
      const result: ProviderTestResult = await testProviderApi(providerId);
      setProviderTests((current) => ({ ...current, [providerId]: { status: "success", message: result.message, latencyMs: result.latencyMs, diagnostics: result.diagnostics } }));
      const nextReadiness = await getRuntimeReadiness(); cacheReadiness(nextReadiness); setReadiness(nextReadiness);
    } catch (error) {
      setProviderTests((current) => ({ ...current, [providerId]: { status: "error", message: error instanceof Error ? error.message : "连接测试失败" } }));
      setReadiness(await getRuntimeReadiness().then((next) => { cacheReadiness(next); return next; }).catch(() => readiness));
    }
  }
  async function importResources(file: File | undefined) {
    if (!file) return;
    setIsImportingResources(true); setResourceStatus("正在导入工作区资源…");
    try {
      const result = await importWorkspaceResources(file);
      setResourceStatus(`已导入：素材 ${result.materials} 项、历史版本 ${result.materialVersions} 项、设计体系 ${result.designSystems} 套、交付流程模板 ${result.projectTemplates} 个`);
      const nextStorageHealth = await getStorageHealth(); cacheStorageHealth(nextStorageHealth); setStorageHealth(nextStorageHealth);
    } catch (error) { setResourceStatus(error instanceof Error ? error.message : "工作区资源导入失败"); }
    finally { setIsImportingResources(false); }
  }
  const update = (key: keyof AppSettings, value: string) => updateDraft((current) => current ? ({ ...current, [key]: value }) : current);
  function updateRouting(role: AgentRole, key: "providerId" | "model", value: string) {
    updateDraft((current) => current ? ({ ...current, agentRouting: { ...defaultAgentRouting, ...(current.agentRouting || {}), [role]: { ...defaultAgentRouting[role], ...(current.agentRouting?.[role] || {}), [key]: value, ...(key === "providerId" ? { model: "" } : {}) } } }) : current);
  }
  function toggleProfile(id: AgentProfile["id"]) { updateDraft((current) => { if (!current) return current; const profile = current.agentProfiles.find((item) => item.id === id); const enabled = !profile?.enabled; return { ...current, defaultProviderId: !enabled && current.defaultProviderId === id ? "" : current.defaultProviderId, agentProfiles: current.agentProfiles.map((item) => item.id === id ? { ...item, enabled } : item) }; }); }
  function selectSection(id: SettingsSectionId) { setActiveSection(id); }
  if (!settings) return <section className="simple-page settings-page">
    <PageHeading className="settings-workspace-heading" title="配置工作台。" actions={onClose && <WorkbenchButton type="button" className="settings-close-button" aria-label="关闭设置" title="返回工作台" onClick={onClose}><X size={18} /></WorkbenchButton>} />
    <Flex className="settings-layout settings-loading-layout">
      <SettingsNavigation activeSection={activeSection} onSelect={selectSection} />
      <main className="settings-form settings-loading-content"><div className="settings-view-heading"><div><span className="eyebrow">{settingsSections[0].label}</span><h2>{settingsLoadError ? "设置暂时不可用" : "正在准备执行设置"}</h2><p>{settingsLoadError || "设置数据加载完成后会自动填充，不需要重新打开页面。"}</p>{settingsLoadError && <WorkbenchButton type="button" className="primary-button settings-retry-button" onClick={() => { setSettingsLoadError(""); setSettingsLoadAttempt((attempt) => attempt + 1); }}>重新读取设置</WorkbenchButton>}</div><span className="settings-view-index">1 / {settingsSections.length}</span></div>{settingsLoadError ? <Alert className="settings-load-error" type="error" title={<><strong>没有丢失你的配置</strong><span>可以重试；如果服务刚启动，几秒后再读取即可。</span></>} /> : <Skeleton active aria-label="设置加载中" title={false}
        paragraph={{ rows: 4, width: "100%" }}
        style={{ paddingTop: 24 }}
        styles={{ paragraph: { marginBlock: 0 } }} />}</main>
    </Flex>
  </section>;
  const defaultAgentRouting = { thinking: { providerId: "" as const }, execution: { providerId: "" as const }, review: { providerId: "" as const } };
  const currentAgentRouting = { ...defaultAgentRouting, ...(settings.agentRouting || {}) };
  const embeddedProfileEnabled = settings.agentProfiles.some((profile) => profile.id === "embedded" && profile.enabled);
  const routingRoles: Array<[AgentRole, string, string]> = [["thinking", "思考模型", "首页需求、项目对话和方案规划"], ["execution", "执行模型", "写代码、改文件和常规实现"], ["review", "审查模型", "原型检查、结果审查和复杂失败分析"]];
  const enabledProfiles = settings.agentProfiles.filter((profile) => profile.enabled);
  const defaultProviderId = settings.defaultProviderId || readiness?.providers.find((provider) =>
    provider.enabled && provider.available && enabledProfiles.some((profile) => profile.id === provider.id)
  )?.id;
  const showProviderSelector = enabledProfiles.length > 1;
  const cliProviders = readiness?.providers.filter((provider) => provider.id !== "embedded") || [];
  const enabledCliProviders = cliProviders.filter((provider) => settings.agentProfiles.find((profile) => profile.id === provider.id)?.enabled ?? provider.enabled);
  const visibleCliProviders = showAllCli || !enabledProfiles.length ? cliProviders : enabledCliProviders;
  const otherCliCount = cliProviders.length - enabledCliProviders.length;
  const executionView = <>
      <WorkbenchSurface className="settings-section settings-status-section">
        <Flex className="panel-heading"><div><strong>当前 Agent</strong><span>{enabledProfiles.length ? `已启用 ${enabledProfiles.length} 个，可测试连接或调整启用状态` : "选择一个 Agent 并启用，开始项目工作"}</span></div><div className="settings-status-summary">{showProviderSelector && <label className="cli-default-selector">执行引擎<WorkbenchSelect aria-label="默认 Agent" value={settings.defaultProviderId} onChange={(event) => update("defaultProviderId", event.target.value)}><option value="">自动选择第一可用 Agent</option>{settings.agentProfiles.map((profile) => <option key={profile.id} value={profile.id} disabled={!profile.enabled}>{profile.name}{profile.enabled ? "" : "（未启用）"}</option>)}</WorkbenchSelect></label>}<span className={readiness?.status === "ready" ? "test-good" : readiness ? "" : "settings-loading-label"}>{readiness?.status === "ready" ? `已就绪 · ${readiness.activeProviderName}` : readiness?.status === "provider-unavailable" ? "默认 Agent 不可用" : readiness ? "未就绪" : "正在扫描…"}</span><WorkbenchButton type="button" className="text-button" onClick={() => void refreshReadiness()} disabled={isRefreshingReadiness}>{isRefreshingReadiness ? "扫描中…" : "↻ 重新扫描"}</WorkbenchButton></div></Flex>
        <div className="cli-detected-list" id="settings-cli-providers">
          {!readiness && <div className="settings-inline-loading">正在扫描本机 CLI，扫描完成后会显示启用和测试操作。</div>}
          {visibleCliProviders.map((provider) => {
            const profile = settings.agentProfiles.find((item) => item.id === provider.id);
            const testState = providerTests[provider.id];
            const verified = testState?.status === "success";
            const command = provider.diagnostics.find((item) => item.id === "command")?.detail;
            const version = provider.diagnostics.find((item) => item.id === "version")?.detail;
            const presentation = cliPresentation[provider.id] || { vendor: "本地代码 Agent", mark: "CLI" };
            const enabled = profile?.enabled ?? provider.enabled;
            return <article className={`cli-detected-card ${provider.available ? "detected" : "missing"}`} key={provider.id}>
              <div className={`cli-provider-mark cli-provider-${provider.id}`}>{presentation.mark}</div>
              <div className="cli-provider-copy"><strong>{provider.name}</strong><span>{presentation.vendor}{provider.protocol ? ` · ${provider.protocol}` : ""}</span>{command && <small>{command}</small>}{version && <small>{version}</small>}{!command && !version && <small>{provider.reason || "未在本机检测到"}</small>}{testState?.diagnostics && <ProviderDiagnostics diagnostics={testState.diagnostics} />}</div>
              <div className="cli-provider-action">{provider.available || enabled ? <><WorkbenchCheckbox className="cli-enable-toggle" checked={enabled} onChange={() => toggleProfile(provider.id)} ><span>{enabled ? "已启用" : "启用"}</span></WorkbenchCheckbox><Tag variant="filled" className={`provider-status ${provider.available && (verified || enabled) ? "ready" : ""}`}>{!provider.available ? "未就绪" : verified ? "已验证" : enabled ? "待验证" : "已检测"}</Tag><WorkbenchButton type="button" className="ghost-button" aria-label={testState?.status === "testing" ? `${provider.name} 测试中` : `测试 ${provider.name}`} disabled={!provider.available || !enabled || testState?.status === "testing"} onClick={() => void testConnection(provider.id)}>{testState?.status === "testing" ? "测试中…" : "测试"}</WorkbenchButton></> : <Tag variant="filled" className="provider-status">未安装</Tag>}</div>
              {testState && <div className={`provider-test-result ${testState.status}`}><span>{testState.status === "success" ? "✓" : testState.status === "error" ? "!" : "…"}</span><p>{testState.message}{testState.latencyMs !== undefined ? ` · ${testState.latencyMs}ms` : ""}</p></div>}
            </article>;
          })}
        </div>
        {readiness?.providers.some((provider) => provider.id === "embedded" && provider.enabled) && <div className="provider-status-card embedded-status-card"><div className="provider-row"><div><strong>SpecPilot 内置 Agent</strong><small>模型接口状态</small></div><Tag variant="filled" className="provider-status ready">{readiness.activeProviderId === "embedded" ? "就绪" : "已配置"}</Tag></div></div>}
        {enabledProfiles.length > 0 && otherCliCount > 0 && <WorkbenchButton type="button" className="text-button" aria-expanded={showAllCli} aria-controls="settings-cli-providers" onClick={() => setShowAllCli((current) => !current)}>{showAllCli ? "仅显示已启用 Agent" : `管理其他 Agent（${otherCliCount}）`}</WorkbenchButton>}
      </WorkbenchSurface>
      <StartupCheckPanel check={startupCheck} busy={isRefreshingStartupCheck} onRefresh={() => void refreshStartupCheck()} />
      <section className="settings-advanced-section" aria-labelledby="settings-advanced-title">
        <h3 id="settings-advanced-title">高级配置</h3>
        <WorkbenchSurface className="settings-section settings-routing-section">
          <Flex className="panel-heading"><strong>模型路由</strong></Flex>
          <p className="settings-note">模型覆盖仅用于当前阶段。切换 Agent 会重置该阶段的模型选择。</p>
          <div className="settings-routing-grid">
            {routingRoles.map(([role, title, description]) => {
              const config = currentAgentRouting[role];
              const selectedProfile = settings.agentProfiles.find((profile) => profile.id === config.providerId);
              const inheritedThinking = role === "review" && currentAgentRouting.thinking.providerId ? currentAgentRouting.thinking : undefined;
              const inheritedProfile = settings.agentProfiles.find((profile) => profile.id === (inheritedThinking?.providerId || defaultProviderId));
              const inheritedModel = inheritedThinking?.model?.trim() || inheritedProfile?.model?.trim()
                || (inheritedProfile?.kind === "model" ? settings.modelName.trim() : "");
              const inheritedLabel = inheritedThinking ? "跟随思考模型" : "跟随默认 Agent";
              return <div className="agent-routing-card" key={role}>
                <div className="agent-routing-title"><strong>{title}</strong><small>{description}</small></div>
                <label>{title} Agent<WorkbenchSelect aria-label={`${title} Agent`} value={config.providerId} onChange={(event) => updateRouting(role, "providerId", event.target.value)}>
                  <option value="">{inheritedLabel}</option>
                  {settings.agentProfiles.map((profile) => <option key={profile.id} value={profile.id} disabled={!profile.enabled}>{profile.name}{profile.enabled ? "" : "（未启用）"}</option>)}
                </WorkbenchSelect></label>
                {selectedProfile ? <ProviderModelPicker key={`${role}/${selectedProfile.id}`} profile={selectedProfile} label={`${title}模型`} value={config.model || ""} fallbackModel={settings.modelName} onChange={(value) => updateRouting(role, "model", value)} /> :
                  <span className="agent-routing-note">{inheritedProfile
                    ? `${inheritedProfile.name}${inheritedProfile.enabled ? "" : "（未启用）"} · ${inheritedModel || (inheritedProfile.kind === "cli" ? "Agent 默认模型" : "尚未配置模型")}`
                    : readiness ? "默认 Agent 尚未就绪" : "正在读取默认 Agent…"}</span>}
              </div>;
            })}
          </div>
        </WorkbenchSurface>
        {embeddedProfileEnabled && <WorkbenchSurface className="settings-section settings-model-section"><Flex className="panel-heading"><strong>内置 Agent 模型</strong><span>OpenAI-compatible</span></Flex><label>接口地址<WorkbenchInput value={settings.modelEndpoint} onChange={(event) => update("modelEndpoint", event.target.value)} placeholder="http://127.0.0.1:11434/v1/chat/completions" /></label><div className="settings-two"><label>模型名称<WorkbenchInput value={settings.modelName} onChange={(event) => update("modelName", event.target.value)} /></label><label>API Key<WorkbenchInput type="password" value={settings.modelApiKey} onChange={(event) => update("modelApiKey", event.target.value)} placeholder="本地模型通常可留空" /></label></div><p className="settings-note">Ollama、LM Studio、vLLM 等服务需开启 OpenAI-compatible 接口，再点击上方“测试 SpecPilot 内置 Agent”。</p></WorkbenchSurface>}
        <WorkbenchSurface className="settings-section settings-workspace-section"><Flex className="panel-heading"><strong>工作区与验证</strong><span>执行边界</span></Flex><label>Provider 测试工作区<WorkbenchInput value={settings.workspacePath} onChange={(event) => update("workspacePath", event.target.value)} placeholder="/path/to/project" /></label><div className="settings-two"><label>测试命令<WorkbenchInput aria-label="默认测试命令" value={settings.testCommand} onChange={(event) => update("testCommand", event.target.value)} /></label><label>Lint 命令<WorkbenchInput aria-label="默认 Lint 命令" value={settings.lintCommand} onChange={(event) => update("lintCommand", event.target.value)} /></label><label>类型检查命令<WorkbenchInput aria-label="默认类型检查命令" value={settings.typecheckCommand} onChange={(event) => update("typecheckCommand", event.target.value)} /></label><label>构建命令<WorkbenchInput aria-label="默认构建命令" value={settings.buildCommand} onChange={(event) => update("buildCommand", event.target.value)} /></label></div></WorkbenchSurface>
      </section>
    </>;
  const rulesView = <WorkbenchSurface className="settings-section settings-capability-section"><Flex className="panel-heading"><div><strong>规则与记忆</strong><span>这些约束会自动进入项目理解、生成和执行上下文</span></div><Tag variant="filled" className="settings-readonly-badge">当前生效</Tag></Flex><div className="settings-capability-grid"><article><FilePenLine size={17} /><div><strong>工作区规则</strong><small>AGENTS.md 和平台级质量边界，约束所有项目。</small></div><em>全局</em></article><article><ClipboardList size={17} /><div><strong>项目规则</strong><small>项目理解页中的能力范围、交付目标和明确不做项。</small></div><em>当前项目</em></article><article><ShieldCheck size={17} /><div><strong>任务规则</strong><small>允许文件、验收命令和回滚边界，随任务包冻结。</small></div><em>当前任务</em></article><article><BrainCircuit size={17} /><div><strong>RSI 记忆</strong><small>L1 失败账本、L2 激活规则、L3 脱敏 Starter 经验。</small></div><em>已接入</em></article></div><p className="settings-note">这是当前上下文的只读汇总。工作区规则来自 `AGENTS.md`，项目规则在项目对话中确认，任务规则随任务包冻结，不在这里重复维护。</p></WorkbenchSurface>;
  const skillsView = <>
    <CapabilityLibrary initialTab="skills" mode="skills" />
    <section className="settings-design-resources" aria-labelledby="settings-design-resources-title">
      <h3 id="settings-design-resources-title">设计资源</h3>
      <div className="settings-resource-links">
        <WorkbenchButton type="button" aria-label="查看模板" disabled={!onOpenResources} onClick={() => onOpenResources?.("templates")}>
          <Boxes size={18} /><span><strong>项目模板</strong><small>项目结构、页面和交互的起点</small></span><ArrowRight size={16} />
        </WorkbenchButton>
        <WorkbenchButton type="button" aria-label="查看体系" disabled={!onOpenResources} onClick={() => onOpenResources?.("design-systems")}>
          <Palette size={18} /><span><strong>设计体系</strong><small>颜色、字体、组件与布局规范</small></span><ArrowRight size={16} />
        </WorkbenchButton>
        <WorkbenchButton type="button" aria-label="查看素材" disabled={!onOpenResources} onClick={() => onOpenResources?.("materials")}>
          <FolderOpen size={18} /><span><strong>素材</strong><small>图片、图标、字体与项目资料</small></span><ArrowRight size={16} />
        </WorkbenchButton>
      </div>
    </section>
  </>;
  const integrationsView = <CapabilityLibrary initialTab="mcp" mode="mcp" />;

  const dataView = <WorkbenchDisclosure open className="settings-section settings-storage-section settings-data-section" summary={<><span><strong>状态恢复与资源包</strong><small>资源导入导出与状态恢复</small></span><em>自动恢复已启用</em></>}><div className="settings-data-body"><Flex className="panel-heading"><strong>状态恢复</strong><span className={storageHealth?.status === "recovered" ? "storage-recovered" : storageHealth ? "test-good" : "settings-loading-label"}>{!storageHealth ? "读取中…" : storageHealth.status === "memory" ? "测试内存" : storageHealth.status === "empty" ? "尚无数据" : storageHealth.status === "recovered" ? "已自动恢复" : "状态正常"}</span></Flex><p className="settings-note">{!storageHealth ? "正在读取工作区状态，资源导入导出仍可使用。" : storageHealth.status === "recovered" ? `主状态文件异常，已从上一份有效备份恢复${storageHealth.recoveredAt ? ` · ${new Date(storageHealth.recoveredAt).toLocaleString("zh-CN")}` : ""}。损坏文件已保留用于排查。` : storageHealth.status === "empty" ? "首次保存项目或设置后，会使用原子写入并保留上一份有效备份。" : "状态更新使用临时文件原子替换，并保留上一份有效状态用于异常恢复。"}</p><div className="storage-health-row"><span>上一份有效备份</span><strong>{storageHealth?.backupAvailable ? "可用" : storageHealth ? "尚未生成" : "读取中…"}</strong></div><div className="workspace-resource-backup"><div><strong>工作区资源</strong><small>我的素材、历史版本、设计体系、原型样板和交付流程模板</small></div><div className="workspace-resource-actions"><Button className="ghost-button" href={workspaceResourceBackupUrl()} download><Download size={14} />导出资源包</Button><label className="ghost-button" htmlFor="workspace-resource-import"><Upload size={14} />{isImportingResources ? "导入中…" : "导入资源包"}</label></div></div>{resourceStatus && <p className="settings-note workspace-resource-status" aria-live="polite">{resourceStatus}</p>}</div></WorkbenchDisclosure>;
  const preferencesView = <WorkbenchSurface className="settings-section settings-preferences-section"><Flex className="panel-heading"><div><strong>界面偏好</strong><span>保持工作台安静，重要状态仍在项目上下文中显示</span></div><Tag variant="filled" className="settings-readonly-badge"><Languages size={13} />当前版本固定</Tag></Flex><div className="settings-preference-grid"><div><strong>界面语言</strong><small>当前版本</small><span>简体中文</span></div><div><strong>外观</strong><small>当前版本</small><span>浅色工作台</span></div><div><strong>通知</strong><small>执行完成、需要审阅和失败时</small><span>跟随项目状态提示</span></div></div><p className="settings-note">语言、主题和通知后端尚未开放，所以这里明确标记为只读，不再让用户误以为点击后会改变设置。</p></WorkbenchSurface>;
  const activeView = activeSection === "execution" ? executionView : activeSection === "rules-memory" ? rulesView : activeSection === "skills-design" ? skillsView : activeSection === "integrations" ? integrationsView : activeSection === "workspace-data" ? dataView : preferencesView;
  const activeMeta = settingsSections.find((section) => section.id === activeSection) || settingsSections[0];
  const activeTitle = activeSection === "workspace-data" ? "工作区数据" : activeMeta.label;
  const canSave = activeSection === "execution";
  return <section className="simple-page settings-page">
    <PageHeading className="settings-workspace-heading" title="配置工作台。" actions={onClose && <WorkbenchButton type="button" className="settings-close-button" aria-label="关闭设置" title="返回工作台" onClick={onClose}><X size={18} /></WorkbenchButton>} />
    <Flex className={`settings-layout settings-layout-${activeSection}`}>
      <SettingsNavigation activeSection={activeSection} onSelect={selectSection} />
      <main className="settings-form" aria-live="polite"><WorkbenchUpload id="workspace-resource-import" className="sr-only"  accept=".json,.specpilot-workspace.json,application/json" disabled={isImportingResources} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; void importResources(file); }} /><div className="settings-view-heading"><div><h2>{activeTitle}</h2><p>{activeMeta.description}</p></div></div><div className="settings-view-content" ref={contentRef}>{activeView}</div><div className={`settings-save${canSave ? "" : " settings-save-status"}`}><span role="status" title={settingsLoadError || status || resourceStatus}>{settingsLoadError || status || resourceStatus}</span>{canSave && <WorkbenchButton type="button" className="primary-button" disabled={isSaving} onClick={() => void submit()}><Check size={15} />{isSaving ? "保存中…" : "保存配置"}</WorkbenchButton>}</div></main>
    </Flex>
  </section>;
}

export function StartupCheckPanel({ check, busy, onRefresh }: { check: StartupCheck | null; busy: boolean; onRefresh: () => void }) {
  const labels = { passed: "通过", attention: "需处理" } as const;
  return <section className={`settings-section startup-check-panel ${check?.status || "loading"}`} aria-labelledby="settings-runtime-title">
    <Flex className="panel-heading">
      <div>
        <h3 id="settings-runtime-title">运行环境</h3>
        {check && <span>{check.status === "ready" ? `${check.checks.length} 项检查通过` : "有运行条件需要处理"}</span>}
      </div>
      <WorkbenchButton type="button" className="text-button" onClick={onRefresh} disabled={busy}>{busy ? "检查中…" : "重新检查"}</WorkbenchButton>
    </Flex>
    {!check ? <p className="settings-note">正在检查本地运行条件…</p> : <div className="startup-check-list">{check.checks.map((item) => <div className={`startup-check-item ${item.status}`} key={item.id}><span className="startup-check-mark">{item.status === "passed" ? <Check size={13} /> : <CircleHelp size={13} />}</span><div><strong>{item.label}</strong><small>{item.detail}</small>{item.action && <code>{item.action}</code>}</div><em>{labels[item.status]}</em></div>)}</div>}
  </section>;
}

export function ProviderDiagnostics({ diagnostics }: { diagnostics: ProviderDiagnostic[] }) {
  return <div className="provider-diagnostics">{diagnostics.map((item, index) => <div key={`${item.id}-${index}`}><span className={`diagnostic-mark ${item.status}`}>{item.status === "passed" ? "✓" : item.status === "failed" ? "!" : "·"}</span><strong>{item.label}</strong><small>{item.detail}</small></div>)}</div>;
}
