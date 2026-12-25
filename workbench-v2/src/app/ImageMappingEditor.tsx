import { Flex } from "antd";
import { WorkbenchButton, WorkbenchForm, WorkbenchInput, WorkbenchNumber, WorkbenchSelect } from "./antd-controls";
import { Save, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { ImageAssetMapping, Material, Project } from "../../../src/domain/project/types";
import { updateProjectImageMapping } from "./api";

export function ImageMappingEditor({ projectId, material, onUpdated }: { projectId: string; material: Material; onUpdated: (project: Project) => void }) {
  const [draft, setDraft] = useState<ImageAssetMapping>(material.imageMapping || { title: material.label, category: "", gallery: "", order: 0, alt: "", source: "", kind: "photograph" });
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  useEffect(() => {
    setDraft(material.imageMapping || { title: material.label, category: "", gallery: "", order: 0, alt: "", source: "", kind: "photograph" });
  }, [material.id, material.version]);
  async function save(mapping: ImageAssetMapping | null) {
    setBusy(true); setStatus("");
    try { onUpdated(await updateProjectImageMapping(projectId, material.id!, mapping)); setStatus(mapping ? "作品映射已保存" : "作品映射已移除"); }
    catch (error) { setStatus(error instanceof Error ? error.message : "作品映射保存失败"); }
    finally { setBusy(false); }
  }
  return <WorkbenchForm className="image-mapping-editor" aria-label="作品图片映射" onSubmit={event => { event.preventDefault(); void save(draft); }}>
    <header><strong>作品图片映射</strong><span>{material.name || material.label} · v{material.version || 1}</span></header>
    <fieldset disabled={busy}>
      {([['title', '作品名称', 120], ['category', '分类', 60], ['gallery', '组图名称', 120], ['alt', '图片替代文本', 300], ['source', '素材来源', 500]] as const).map(([field, label, maxLength]) => <label key={field}>{label}<WorkbenchInput required maxLength={maxLength} value={draft[field]} onChange={event => setDraft({ ...draft, [field]: event.target.value })} /></label>)}
      <label>组内顺序<WorkbenchNumber  min={0} max={9999} step={1} required value={draft.order} onChange={event => setDraft({ ...draft, order: event.target.valueAsNumber })} /></label>
      <label>图片类型<WorkbenchSelect value={draft.kind} onChange={event => setDraft({ ...draft, kind: event.target.value as ImageAssetMapping['kind'] })}><option value="photograph">摄影作品</option><option value="illustration">插画</option><option value="generated">生成图片</option></WorkbenchSelect></label>
    </fieldset>
    <Flex className="image-mapping-actions"><WorkbenchButton type="submit" className="primary-button" disabled={busy}><Save size={14} />{busy ? "保存中…" : "保存作品映射"}</WorkbenchButton>{material.imageMapping && <WorkbenchButton type="button" className="ghost-button" disabled={busy} onClick={() => void save(null)}><Trash2 size={14} />移除映射</WorkbenchButton>}<span role="status">{status}</span></Flex>
  </WorkbenchForm>;
}
