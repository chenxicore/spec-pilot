import { Segmented, Flex, Alert } from "antd";
import { WorkbenchButton, WorkbenchInput, WorkbenchEmpty } from "./antd-controls";
import { X } from "lucide-react";
import type { DesignSystem, Material, OfficialMaterial, ResourceReference } from "../../../src/domain/project/types";
import {
  materialDisplayName,
  materialPurposeLabel,
  materialSourceLabel,
  officialCategoryLabel
} from "./materialHelpers";

export type ConversationResourceTab = ResourceReference["kind"];

export function ConversationResourcePicker({ open, isSelected, draft, tab, setTab, query, setQuery, workspaceResources, officialResources, designSystems, loading, error, linkingResourceKey, onLink, onClose }: {
  open: boolean;
  isSelected: (kind: ConversationResourceTab, id: string) => boolean;
  draft: boolean;
  tab: ConversationResourceTab;
  setTab: (tab: ConversationResourceTab) => void;
  query: string;
  setQuery: (value: string) => void;
  workspaceResources: Material[];
  officialResources: OfficialMaterial[];
  designSystems: DesignSystem[];
  loading: boolean;
  error: string;
  linkingResourceKey: string;
  onLink: (kind: ConversationResourceTab, id: string) => void;
  onClose: () => void;
}) {
  if (!open) return null;
  const resourceCount = tab === "workspace" ? workspaceResources.length : tab === "official" ? officialResources.length : designSystems.length;
  const usageHint = tab === "workspace"
    ? "我的素材是你保存的文档、截图和图片等资料。加入后，后续在对话里提交修改要求时，Agent 会把它们作为项目背景。"
    : tab === "official"
      ? "内置素材是可复用的图片、图标和界面组件。加入后可作为当前项目的页面资源。"
      : "设计体系是一组颜色、字体、间距和组件规则。加入后会作为当前项目的视觉方向，生成原型时使用。";
  return <section className="conversation-resource-picker" aria-label="项目资源选择器">
    <Flex className="conversation-resource-head"><div><strong>{draft ? "待随需求提交" : "添加到当前项目"}</strong><span>{resourceCount} 项可选</span></div><WorkbenchButton type="button" aria-label="关闭项目资源选择器" onClick={onClose}><X size={13} /></WorkbenchButton></Flex>
    <Segmented<ConversationResourceTab> size="small" className="conversation-resource-tabs workbench-segmented" aria-label="项目资源范围"
      value={tab} onChange={setTab} options={[{ value: "workspace", label: "我的素材" }, { value: "official", label: "内置素材" }, { value: "design-system", label: "设计体系" }]} />
    <p className="conversation-resource-usage-hint">{draft ? "选中的资源会在提交需求时加入新项目。" : usageHint}</p>
    <WorkbenchInput aria-label="搜索项目资源" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索名称或标签…" />
    {error && <Alert className="conversation-resource-error" type="error" title={<>{error}</>} />}
    {loading ? <WorkbenchEmpty className="conversation-resource-empty" description={<>正在读取真实资源…</>} /> : <div className="conversation-resource-list">
      {tab === "workspace" && workspaceResources.map((material) => {
        const id = material.id!;
        const linked = isSelected("workspace", id);
        return <ConversationResourceRow draft={draft} key={id} label={materialDisplayName(material)} meta={`${materialSourceLabel(material.sourceKind)} · ${materialPurposeLabel(material.purpose)}`} linked={linked} busy={linkingResourceKey === `workspace:${id}`} onLink={() => onLink("workspace", id)} />;
      })}
      {tab === "official" && officialResources.map((material) => {
        const linked = isSelected("official", material.id);
        return <ConversationResourceRow draft={draft} key={material.id} label={material.label} meta={`${officialCategoryLabel(material.category)} · ${material.tags.slice(0, 2).join(" · ")}`} linked={linked} busy={linkingResourceKey === `official:${material.id}`} onLink={() => onLink("official", material.id)} />;
      })}
      {tab === "design-system" && designSystems.map((system) => {
        const linked = isSelected("design-system", system.id);
        return <ConversationResourceRow draft={draft} key={system.id} label={system.name} meta={`已发布 · 来自 ${system.sourceProjectName}`} linked={linked} busy={linkingResourceKey === `design-system:${system.id}`} onLink={() => onLink("design-system", system.id)} />;
      })}
      {resourceCount === 0 && <WorkbenchEmpty className="conversation-resource-empty" description={<>当前范围没有可加入的资源。</>} />}
    </div>}
  </section>;
}

function ConversationResourceRow({ draft, label, meta, linked, busy, onLink }: { draft: boolean; label: string; meta: string; linked: boolean; busy: boolean; onLink: () => void }) {
  return <article><span><strong>{label}</strong><small>{meta}</small></span><WorkbenchButton type="button" disabled={linked || busy} onClick={onLink}>{linked ? (draft ? "已选" : "已加入") : busy ? "加入中…" : draft ? "选用" : "加入项目"}</WorkbenchButton></article>;
}
