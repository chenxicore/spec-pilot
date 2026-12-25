import { Radio, Alert, Flex } from "antd";
import { WorkbenchSurface, WorkbenchButton, WorkbenchCheckbox, WorkbenchDisclosure, WorkbenchModal, WorkbenchTextArea } from "./antd-controls";
import { Check, Eye, FileText, Image, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { getPrototypeResources } from "./api";
import type { DesignSystem, OfficialMaterial, OfficialMaterialFile, PrototypeGenerationInput, PrototypeGenerationResource } from "../../../src/domain/project/types";

type DesignEntry = { source: "official"; item: OfficialMaterial } | { source: "design-system"; item: DesignSystem };
type PreviewItem = { id: string; source: "official" | "design-system" | "starter" | "company-template"; projectId?: string; label: string; description: string; files: OfficialMaterialFile[]; previewPath: string };
export type PrototypeGenerationSelectionSummary = {
  visualMode: string;
  starter: string;
  designSystem: string;
  assetPacks: string[];
  assetFileCount: number;
};

export function PrototypeGenerationPicker({ isBusy, onGenerate, presentation = "compact", onSelectionSummaryChange, onSelectionDetailsChange, initialStarterId, initialInput, projectId }: { projectType: string; projectId?: string; isBusy: boolean; onGenerate: (input: PrototypeGenerationInput) => void; presentation?: "compact" | "preparation"; onSelectionSummaryChange?: (summary: string) => void; onSelectionDetailsChange?: (details: PrototypeGenerationSelectionSummary) => void; initialStarterId?: string; initialInput?: PrototypeGenerationInput }) {
  const [resources, setResources] = useState<{ starters: PrototypeGenerationResource[]; designSystems: DesignEntry[]; assetPacks: OfficialMaterial[] } | null>(null);
  const [loadError, setLoadError] = useState("");
  const [starterId, setStarterId] = useState(initialInput?.starterId || initialStarterId || "");
  const [visualMode, setVisualMode] = useState<NonNullable<PrototypeGenerationInput["visualMode"]>>(initialInput?.visualMode || "auto");
  const [designSystemKey, setDesignSystemKey] = useState(initialInput?.designSystem ? `${initialInput.designSystem.source}:${initialInput.designSystem.id}` : "");
  const [assetPackIds, setAssetPackIds] = useState<string[]>(initialInput?.assetPackIds || []);
  const [assetPackFilePaths, setAssetPackFilePaths] = useState<Record<string, string[]>>(initialInput?.assetPackFilePaths || {});
  const [request, setRequest] = useState(initialInput?.request || "");
  const [preview, setPreview] = useState<PreviewItem | null>(null);

  useEffect(() => {
    let active = true;
    void getPrototypeResources(projectId).then((result) => { if (active) setResources(result); }).catch((error) => { if (active) setLoadError(error instanceof Error ? error.message : "原型资源读取失败"); });
    return () => { active = false; };
  }, [projectId]);

  useEffect(() => {
    if (!initialInput) return;
    if (initialInput.starterId) setStarterId(initialInput.starterId);
    if (initialInput.visualMode) setVisualMode(initialInput.visualMode);
    if (initialInput.designSystem) setDesignSystemKey(`${initialInput.designSystem.source}:${initialInput.designSystem.id}`);
    if (initialInput.assetPackIds) {
      setAssetPackIds(initialInput.assetPackIds);
      if (initialInput.assetPackFilePaths) {
        setAssetPackFilePaths(initialInput.assetPackFilePaths);
      } else if (resources) {
        const nextPaths: Record<string, string[]> = {};
        for (const packId of initialInput.assetPackIds) {
          const pack = resources.assetPacks.find((item) => item.id === packId);
          if (pack) nextPaths[packId] = pack.files.map((file) => file.path);
        }
        setAssetPackFilePaths(nextPaths);
      }
    }
    if (initialInput.request !== undefined) setRequest(initialInput.request);
  }, [initialInput, resources]);

  useEffect(() => {
    if (!initialInput?.starterId && initialStarterId && resources?.starters.some((starter) => starter.id === initialStarterId)) setStarterId(initialStarterId);
  }, [initialInput?.starterId, initialStarterId, resources]);

  const designSystem = useMemo(() => resources?.designSystems.find((entry) => `${entry.source}:${entry.item.id}` === designSystemKey), [resources, designSystemKey]);
  const selectedFileCount = Object.values(assetPackFilePaths).reduce((total, files) => total + files.length, 0);
  const selectedStarter = resources?.starters.find((starter) => starter.id === starterId);
  const fixedCompanyStarter = resources?.starters.find((starter) => starter.source === "company-template");
  const selectedPacks = resources?.assetPacks.filter((pack) => assetPackIds.includes(pack.id)) || [];
  const designSystemLabel = designSystem ? (designSystem.source === "official" ? designSystem.item.label : designSystem.item.name) : "";

  function togglePack(pack: OfficialMaterial) {
    const selected = assetPackIds.includes(pack.id);
    setAssetPackIds((items) => selected ? items.filter((id) => id !== pack.id) : [...items, pack.id]);
    setAssetPackFilePaths((items) => {
      if (selected) { const { [pack.id]: _removed, ...remaining } = items; return remaining; }
      return { ...items, [pack.id]: pack.files.map((file) => file.path) };
    });
  }

  function togglePackFile(pack: OfficialMaterial, path: string) {
    if (!assetPackIds.includes(pack.id)) return;
    setAssetPackFilePaths((items) => ({ ...items, [pack.id]: (items[pack.id] || []).includes(path) ? (items[pack.id] || []).filter((item) => item !== path) : [...(items[pack.id] || []), path] }));
  }

  function selectPreview(item: PreviewItem) {
    if (item.source === "starter" || item.source === "company-template" || (item.source === "official" && resources?.starters.some((starter) => starter.id === item.id))) { setStarterId(item.id); return; }
    if (item.source === "design-system" || resources?.designSystems.some((entry) => entry.item.id === item.id && entry.source === "official")) {
      const entry = resources?.designSystems.find((candidate) => candidate.item.id === item.id && candidate.source === item.source);
      if (entry) setDesignSystemKey(`${entry.source}:${entry.item.id}`);
      return;
    }
    const pack = resources?.assetPacks.find((candidate) => candidate.id === item.id);
    if (pack && !assetPackIds.includes(pack.id)) togglePack(pack);
  }

  const hasPartialAssetSelection = resources ? assetPackIds.some((id) => (assetPackFilePaths[id] || []).length !== resources.assetPacks.find((pack) => pack.id === id)?.files.length) : false;
  const visualModeLabel = { auto: "自动视觉方向", editorial: "编辑式构图", product: "产品工作台构图", expressive: "主题表达式构图" }[visualMode];
  const selectedPackLabels = selectedPacks.map((pack) => pack.label).join("|");
  const selectionSummary = [visualModeLabel, selectedStarter?.label, designSystemLabel, ...selectedPacks.map((pack) => pack.label), selectedFileCount && `${selectedFileCount} 个资源文件`].filter(Boolean).join(" · ") || "按项目需求生成";
  useEffect(() => { onSelectionSummaryChange?.(selectionSummary); }, [onSelectionSummaryChange, selectionSummary]);
  useEffect(() => { onSelectionDetailsChange?.({ visualMode: visualModeLabel, starter: selectedStarter?.label || "按需求设计，不套样板", designSystem: designSystemLabel || (selectedStarter ? "随所选样板" : "按项目需要设计"), assetPacks: selectedPacks.map((pack) => pack.label), assetFileCount: selectedFileCount }); }, [onSelectionDetailsChange, visualModeLabel, selectedStarter?.label, designSystemLabel, selectedPackLabels, selectedFileCount]);
  const generate = (variantCount: 1 | 2) => onGenerate({
    variantCount,
    ...(visualMode !== "auto" ? { visualMode } : {}),
    ...(starterId ? { starterId } : {}),
    ...(designSystem ? { designSystem: { source: designSystem.source, id: designSystem.item.id } } : {}),
    ...(assetPackIds.length ? { assetPackIds, ...(hasPartialAssetSelection ? { assetPackFilePaths } : {}) } : {}),
    ...(request.trim() ? { request: request.trim() } : {})
  });
  return <section className={`prototype-generation-picker${presentation === "preparation" ? " preparation-mode" : ""}`} aria-label={resources || loadError ? "原型生成设置" : "正在读取原型资源"}>
    <div className="prototype-generation-picker-head"><div><span className="label">{presentation === "preparation" ? "生成配置" : "高保真原型"}</span><h2>{presentation === "preparation" ? "选择视觉方向与复用资源" : "生成可运行原型"}</h2><p>{presentation === "preparation" ? "从视觉构图开始，继续选择页面样板、设计体系和本次需要使用的素材。" : "可以直接生成一版，也可以生成两版比较。"}</p></div><span>{resources ? "生成配置已就绪" : "正在读取资源…"}</span></div>
    {loadError ? <Alert className="error-message" type="error" title={<>{loadError}</>} /> : resources && <>
      <WorkbenchDisclosure className="prototype-advanced-options" summary={<><span><strong>{presentation === "preparation" ? "生成选项" : "高级：指定生成方向"}</strong><small>{selectionSummary}</small></span><em>{presentation === "preparation" ? "展开选择" : "展开选择"}</em></>}>
        <ContextSection title="1. 视觉构图" description="先选产品表达方式，Agent 会据此安排首屏、内容节奏、层级和组件密度；默认按项目类型自动判断。">
          <Radio.Group className="prototype-visual-mode-grid" aria-label="原型视觉构图" value={visualMode} onChange={event => setVisualMode(event.target.value)}>
            {([
              ["auto", "自动判断", "按项目类型、Brief 和资料选择最合适的构图。"],
              ["editorial", "编辑式", "强调展示节奏、标题层级、留白和视觉锚点。"],
              ["product", "产品工作台", "强调主任务、状态、信息密度和操作反馈。"],
              ["expressive", "主题表达", "围绕项目主题建立独特但克制的视觉概念。"]
            ] as const).map(([id, title, description]) => (
              <Radio className="prototype-visual-mode" key={id} value={id}>
                <strong>{title}</strong>
                <small>{description}</small>
              </Radio>
            ))}
          </Radio.Group>
        </ContextSection>
        <ContextSection title="2. 原型样板（页面基座）" description={fixedCompanyStarter ? "公司模板：公司已有源码、组件和工程约束；原型优先沿用这套基座，其他视觉方向仍可调整。" : "可选。需要复用页面结构时选一个样板；留空则按项目需求设计。"}>
          {(fixedCompanyStarter ? [fixedCompanyStarter] : resources.starters).map((item) => <ResourceCard key={item.id} item={{ ...item, projectId, previewPath: item.files.find((file) => file.role === "template")?.path || item.files[0]?.path || "" }} selected={starterId === item.id} selectLabel={starterId === item.id ? "已选择" : "选择样板"} onSelect={() => { if (!fixedCompanyStarter) setStarterId((value) => value === item.id ? "" : item.id); }} onPreview={() => setPreview({ ...item, projectId, previewPath: item.files.find((file) => file.role === "template")?.path || item.files[0]?.path || "" })} />)}
        </ContextSection>
        <ContextSection title="3. 设计体系（视觉规则 · 更多设置）" description="颜色、字体、间距、组件视觉规则；预览组件和规范后再选择。">
          {resources.designSystems.map((entry) => { const item = entry.item; const key = `${entry.source}:${item.id}`; const label = entry.source === "official" ? entry.item.label : entry.item.name; const files = entry.item.files; const previewItem = { id: item.id, source: entry.source, label, description: item.description, files, previewPath: files.find((file) => file.role === "preview")?.path || files[0]?.path || "" } as PreviewItem; return <ResourceCard key={key} item={previewItem} selected={designSystemKey === key} selectLabel={designSystemKey === key ? "已选择" : entry.source === "official" ? "内置体系" : "我的体系"} onSelect={() => setDesignSystemKey((value) => value === key ? "" : key)} onPreview={() => setPreview(previewItem)} />; })}
        </ContextSection>
        <ContextSection title="4. 素材包（最终素材 · 更多设置）" description="生成结果可以直接使用的图片、图标、音频；选包后在卡片内勾选本次真正进入原型和前端的文件。">
          {resources.assetPacks.map((pack) => <article key={pack.id} className="workbench-card-item"><WorkbenchSurface className={`prototype-context-card asset-pack${assetPackIds.includes(pack.id) ? " selected" : ""}`}>
            <img src={officialFileUrl(pack.id, pack.previewPath)} alt="" /><div className="prototype-card-actions"><WorkbenchButton type="button" className="card-select card-select-name" aria-pressed={assetPackIds.includes(pack.id)} onClick={() => togglePack(pack)}>{assetPackIds.includes(pack.id) ? <Check size={13} /> : null}<strong>{pack.label}</strong><span>{assetPackIds.includes(pack.id) ? "已加入" : "加入资源包"}</span></WorkbenchButton><WorkbenchButton type="button" className="card-preview" aria-label={`预览${pack.label}`} onClick={() => setPreview({ id: pack.id, source: "official", label: pack.label, description: pack.description, files: pack.files, previewPath: pack.previewPath })}><Eye size={14} />预览</WorkbenchButton></div><small>{pack.description}</small>{assetPackIds.includes(pack.id) && <div className="prototype-pack-files" aria-label={`${pack.label}文件选择`}>{pack.files.map((file) => <WorkbenchCheckbox key={file.path} checked={(assetPackFilePaths[pack.id] || []).includes(file.path)} onChange={() => togglePackFile(pack, file.path)} ><span>{file.label}</span><em>{file.role === "asset" ? "资源" : "预览"}</em></WorkbenchCheckbox>)}</div>}</WorkbenchSurface></article>)}
        </ContextSection>
        <label className="prototype-generation-request">本次补充要求<WorkbenchTextArea aria-label="原型补充要求" value={request} onChange={(event) => setRequest(event.target.value)} placeholder="例如：强调任务拖拽、详情弹窗和统计图表切换。" maxLength={2000} /></label>
      </WorkbenchDisclosure>
      <div className="prototype-generation-submit">
        <div><strong>{selectionSummary}</strong><span>需要比较不同方向时，可生成两版。</span></div>
        <Flex gap="small" wrap>
          <WorkbenchButton type="button" className="primary-button large" disabled={isBusy} onClick={() => generate(1)}>{isBusy ? "正在生成…" : "生成一版原型"}</WorkbenchButton>
          <WorkbenchButton type="button" disabled={isBusy} onClick={() => generate(2)}>生成两个候选方案</WorkbenchButton>
        </Flex>
      </div>
    </>}
    {preview && <PreviewModal item={preview} selected={starterId === preview.id || designSystemKey.endsWith(`:${preview.id}`) || assetPackIds.includes(preview.id)} onSelect={() => { selectPreview(preview); setPreview(null); }} onClose={() => setPreview(null)} />}
  </section>;
}

function ContextSection({ title, description, children }: { title: string; description: string; children: React.ReactNode }) { return <section className="prototype-context-section"><div><strong>{title}</strong><span>{description}</span></div><div className="prototype-context-grid">{children}</div></section>; }
function ResourceCard({ item, selected, selectLabel, onSelect, onPreview }: { item: PreviewItem; selected: boolean; selectLabel: string; onSelect: () => void; onPreview: () => void }) { return <article className="workbench-card-item"><WorkbenchSurface className={`prototype-context-card${selected ? " selected" : ""}`}><PreviewThumb item={item} /><div className="prototype-card-actions"><WorkbenchButton type="button" className="card-select card-select-name" aria-pressed={selected} onClick={onSelect}>{selected ? <Check size={13} /> : null}<strong>{item.label}</strong><span>{selectLabel}</span></WorkbenchButton><WorkbenchButton type="button" className="card-preview" aria-label={`预览${item.label}`} onClick={onPreview}><Eye size={14} />预览</WorkbenchButton></div><small>{item.description}</small><em>{item.files.length} 个真实文件</em></WorkbenchSurface></article>; }
function PreviewThumb({ item }: { item: PreviewItem }) { const file = item.files.find((candidate) => candidate.path === item.previewPath) || item.files[0]; if (!file) return <div className="prototype-thumb-empty"><FileText size={20} /></div>; const isTrusted = item.source === "official" || item.source === "design-system"; return /^image\//.test(file.mimeType) ? <img src={resourceFileUrl(item, file.path)} alt="" /> : <iframe title={`${item.label}预览`} src={resourceFileUrl(item, file.path)} sandbox={isTrusted ? "allow-scripts allow-same-origin" : "allow-scripts"} />; }
function PreviewModal({ item, selected, onSelect, onClose }: { item: PreviewItem; selected: boolean; onSelect: () => void; onClose: () => void }) { const [filePath, setFilePath] = useState(item.previewPath); const file = item.files.find((candidate) => candidate.path === filePath) || item.files[0]; const isTrusted = item.source === "official" || item.source === "design-system"; return <WorkbenchModal label={`${item.label}预览`} className="prototype-resource-modal" onClose={onClose}><header><div><span>原型资源预览</span><h2>{item.label}</h2></div><WorkbenchButton type="button" aria-label="关闭预览" onClick={onClose}><X size={18} /></WorkbenchButton></header><div className="prototype-resource-modal-body"><div className="prototype-resource-preview">{file && (/^image\//.test(file.mimeType) ? <img src={resourceFileUrl(item, file.path)} alt={file.label} /> : /^text\/html/.test(file.mimeType) ? <iframe title={`${item.label} · ${file.label}`} src={resourceFileUrl(item, file.path)} sandbox={isTrusted ? "allow-scripts allow-same-origin" : "allow-scripts"} /> : <pre>{file.content}</pre>)}</div><aside><p>{item.description}</p><div className="prototype-resource-file-list">{item.files.map((candidate) => <WorkbenchButton type="button" key={candidate.path} className={candidate.path === file?.path ? "active" : ""} onClick={() => setFilePath(candidate.path)}><FileText size={13} /><span>{candidate.label}</span><small>{candidate.path}</small></WorkbenchButton>)}</div><WorkbenchButton type="button" className="primary-button" onClick={onSelect}>{selected ? "当前已选择" : "选择此项"}</WorkbenchButton></aside></div></WorkbenchModal>; }
function officialFileUrl(id: string, path: string) { return `/api/official-materials/${encodeURIComponent(id)}/files/${path.split("/").map(encodeURIComponent).join("/")}?inline=1`; }
function resourceFileUrl(item: PreviewItem, path: string) { if (item.source === "company-template" && item.projectId) return `/api/projects/${encodeURIComponent(item.projectId)}/company-template/files/${path.split("/").map(encodeURIComponent).join("/")}?inline=1`; if (item.source === "starter") return `/api/prototype-starters/${encodeURIComponent(item.id)}/files/${path.split("/").map(encodeURIComponent).join("/")}?inline=1`; if (item.source === "design-system") return `/api/design-systems/${encodeURIComponent(item.id)}/files/${path.split("/").map(encodeURIComponent).join("/")}?inline=1`; return officialFileUrl(item.id, path); }
