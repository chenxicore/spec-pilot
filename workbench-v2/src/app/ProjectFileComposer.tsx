import { AgentMcpConfirmation } from "./AgentMcpConfirmation";
import { Tag } from "antd";
import { ComposerResourceActions, type ComposerResource } from "./ComposerResourceActions";
import { useId, useState, type ChangeEvent } from "react";
import { FolderOpen, Wrench } from "lucide-react";
import type { Project } from "../../../src/domain/project/types";
import { WorkbenchUpload } from "./antd-controls";
import { linkDesignSystem, linkOfficialMaterial, linkWorkspaceMaterial, uploadProjectMaterial } from "./api";
import { intakeSourceForFile, isReadableProjectInput, materialUploadTypeForSource, projectIntakeAccept } from "./materialHelpers";
import { ComposerToolAction } from "./ComposerToolDialog";
import { ConversationMcpTools } from "./ConversationMcpTools";
import { ProjectContextSources } from "./ProjectContextSources";
import { ProjectMessageComposer, type ProjectMessageComposerProps } from "./ProjectDiscussion";

export function ProjectFileComposer({ project, messageComposer, agentRunning, onProjectChange, onCallRecorded }: {
  project: Project;
  messageComposer: ProjectMessageComposerProps;
  agentRunning?: boolean;
  onProjectChange: (project: Project) => void;
  onCallRecorded?: () => void;
}) {
  const inputId = useId();
  const isBusy = messageComposer.busy;
  const [isUploadingMaterials, setIsUploadingMaterials] = useState(false);
  const [materialUploadStatus, setMaterialUploadStatus] = useState<{ tone: "success" | "error"; message: string } | null>(null);
  async function uploadConversationMaterials(event: Pick<ChangeEvent<HTMLInputElement>, "target" | "currentTarget">) {
    const input = event.currentTarget;
    const files = Array.from(input.files || []);
    input.value = "";
    if (!files.length) return;
    const unreadable = files.filter((file) => !isReadableProjectInput(file));
    if (unreadable.length) {
      setMaterialUploadStatus({ tone: "error", message: `这些文件还不能直接交给 Agent：${unreadable.map((file) => file.name).join("、")}` });
      return;
    }
    setIsUploadingMaterials(true); setMaterialUploadStatus(null);
    let uploaded = 0;
    const knownIds = new Set(project.materials.map(item => item.id));
    const attachments = [...messageComposer.input?.attachments || []];
    try {
      for (const file of files) {
        const sourceKind = intakeSourceForFile(file.name, file.type);
        const nextProject = await uploadProjectMaterial(project.id, file, materialUploadTypeForSource(sourceKind), "constraint", sourceKind);
        uploaded++;
        onProjectChange(nextProject);
        const added = nextProject.materials.find(item => !knownIds.has(item.id));
        if (added?.id) { knownIds.add(added.id); attachments.push({ kind: 'material', id: added.id, version: added.version || 1 }); messageComposer.onInputChange?.({ ...messageComposer.input, attachments: attachments.slice(0, 6) }); }
      }
      setMaterialUploadStatus({ tone: "success", message: `已加入项目 · ${files.length === 1 ? files[0].name : `${uploaded} 个文件`}` });
    } catch (requestError) {
      const reason = requestError instanceof Error ? requestError.message : "上传失败";
      const saved = uploaded ? `已加入项目 ${uploaded} 个文件。` : "";
      setMaterialUploadStatus({ tone: "error", message: `${saved}${files[uploaded].name} 上传失败（${reason}）` });
    } finally {
      setIsUploadingMaterials(false);
    }
  }
  async function linkResource(item: ComposerResource) {
    setMaterialUploadStatus(null);
    try {
      const updated = item.kind === "workspace" ? await linkWorkspaceMaterial(project.id, item.id, item.purpose)
        : item.kind === "official" ? await linkOfficialMaterial(project.id, item.id, "asset", item.paths)
        : await linkDesignSystem(project.id, item.id);
      onProjectChange(updated);
      setMaterialUploadStatus({ tone: "success", message: `已将「${item.label}」加入项目上下文，发送修改要求后 Agent 会使用它。` });
    } catch (error) {
      setMaterialUploadStatus({ tone: "error", message: error instanceof Error ? error.message : "项目资源加入失败" });
      throw error;
    }
  }
  const selectedTemplate = project.selectedStarter?.label || project.companyTemplate?.name;
  return <>
    {(agentRunning || messageComposer.pending) && <AgentMcpConfirmation key={project.id} projectId={project.id} />}
    <div className="conversation-composer">{selectedTemplate && <div className="composer-active-context" aria-label="当前项目上下文"><Tag className="composer-template-tag">已选模板 · {selectedTemplate}</Tag></div>}<ProjectMessageComposer {...messageComposer} blocked={messageComposer.blocked || isUploadingMaterials || materialUploadStatus?.tone === "error"} attachments={<>
      <ComposerResourceActions fileInputId={inputId} disabled={isBusy || isUploadingMaterials} onSelect={linkResource}
        isSelected={(kind, id) => project.materials.some(item => (kind === "workspace" ? item.workspaceMaterialId : kind === "official" ? item.officialMaterialId : item.designSystemId) === id)} />
      <ComposerToolAction title="项目资料" icon={<FolderOpen size={15} />}><ProjectContextSources project={project} onProjectChange={onProjectChange} disabled={isBusy || messageComposer.pending || isUploadingMaterials} /></ComposerToolAction>
      <ComposerToolAction title="工具" icon={<Wrench size={15} />}><ConversationMcpTools projectId={project.id} onCallRecorded={onCallRecorded} /></ComposerToolAction>
    </>} /><WorkbenchUpload id={inputId} aria-label="添加对话项目资料" className="sr-only"  accept={projectIntakeAccept()} multiple disabled={isBusy || isUploadingMaterials} onChange={(event) => void uploadConversationMaterials(event)} />{materialUploadStatus && <p className={`composer-upload-status ${materialUploadStatus.tone}`} role={materialUploadStatus.tone === "error" ? "alert" : "status"}>{materialUploadStatus.message}</p>}</div>
  </>;
}
