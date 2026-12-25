import { Alert } from "antd";
import { WorkbenchButton, WorkbenchDisclosure, WorkbenchUpload } from "./antd-controls";
import { useState, type InputHTMLAttributes } from "react";
import type { Project } from "../../../src/domain/project/types";
import { uploadProjectMaterial } from "./api";
import { prepareDirectoryContext, type DirectoryContextSnapshot } from "./directory-context";

export function ProjectContextSources({ project, onProjectChange, disabled = false }: { project: Project; onProjectChange: (project: Project) => void; disabled?: boolean }) {
  const [snapshot, setSnapshot] = useState<DirectoryContextSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const directoryAttributes = { webkitdirectory: "", directory: "" } as InputHTMLAttributes<HTMLInputElement>;
  async function select(files: File[]) {
    if (!files.length) return;
    setBusy(true); setError(""); setSnapshot(null);
    try { const next = await prepareDirectoryContext(files); if (!next.paths.length) throw new Error("未找到可导入的文本文件，请选择包含 README、代码或文档的目录。"); setSnapshot(next); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "读取目录失败"); }
    finally { setBusy(false); }
  }
  async function save() {
    if (!snapshot || busy || disabled) return;
    setBusy(true); setError("");
    try { onProjectChange(await uploadProjectMaterial(project.id, new File([snapshot.content], snapshot.name, { type: "text/plain" }), "code", "constraint", "repository")); setSnapshot(null); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "导入目录资料失败"); }
    finally { setBusy(false); }
  }
  return <div className="project-context-sources">
    <WorkbenchDisclosure summary={<>{project.materials.length ? `已导入 ${project.materials.length} 项资料` : "尚未导入文件资料"}</>}><p>导入资料作为快照保留。对话中可指定本地文本文件路径，含空格的路径请用引号包住；相对路径从项目工作区读取。工程问题会按需读取工作区根文档，读取来源和节选情况显示在本轮详情中，不递归扫描其他目录。</p>{project.materials.length > 0 && <ul>{project.materials.map((item, index) => <li key={item.id || index}>{item.name || item.label}{item.content ? "" : " · 无内嵌文本"}</li>)}</ul>}</WorkbenchDisclosure>
    <label className={`context-directory-button${busy || disabled ? " busy" : ""}`}>{busy ? "处理中…" : "导入目录资料"}<WorkbenchUpload aria-label="选择项目资料目录"  className="sr-only" multiple directory disabled={busy || disabled} onChange={event => { const files = Array.from(event.currentTarget.files || []); event.currentTarget.value = ""; void select(files); }} /></label>
    {snapshot && <section className="context-snapshot-preview" aria-label="目录资料导入预览"><strong>将导入 {snapshot.paths.length} 个文件的文本快照</strong><p>跳过 {snapshot.skipped} 个文件；{snapshot.truncated.length} 个文件仅取节选。请核对内容后导入。</p><WorkbenchDisclosure summary={<>查看来源和内容</>}><pre>{snapshot.content}</pre></WorkbenchDisclosure><WorkbenchButton type="button" className="ghost-button" disabled={busy} onClick={() => setSnapshot(null)}>取消</WorkbenchButton><WorkbenchButton type="button" className="ghost-button" disabled={busy || disabled} onClick={() => void save()}>确认导入资料</WorkbenchButton></section>}
    {error && <Alert type="error" title={<>{error}</>} />}
  </div>;
}
