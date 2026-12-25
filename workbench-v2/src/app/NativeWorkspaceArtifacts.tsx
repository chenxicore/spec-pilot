import { WorkspaceDeliveryActions } from "./WorkspaceDeliveryActions";
import { WorkspaceRuntimeControls } from "./WorkspaceRuntimeControls";
import { Alert, Button, Empty, Modal, Select, Space, Tabs } from "antd";
import { useEffect, useState } from "react";
import { enableNativeWorkspace, getProjectWorkspacePreview, projectWorkspacePreviewFileUrl } from "./api";
import type { Project, ProjectRevision } from "../../../src/domain/project/types";
import { MarkdownContent } from "./MarkdownContent";

export function NativeWorkspaceArtifacts({ project, revisions, busy, onProjectChange, onRevisionChange, onOpenTasks }: {
  onOpenTasks?: (taskId: string) => void;
  project: Project;
  revisions: ProjectRevision[];
  busy: boolean;
  onProjectChange: (project: Project) => void;
  onRevisionChange: (revision: ProjectRevision) => void;
}) {
  const projectId = project.id;
  const [selection, select] = useState<string>();
  const [rollbackError, setRollbackError] = useState("");
  const turns = revisions.filter(({ workspaceTurn }) =>
    workspaceTurn && (workspaceTurn.files.length || workspaceTurn.commands?.completed || workspaceTurn.commands?.failed));
  const turn = turns.find(item => item.id === selection) || turns[0];
  const evidence = turn?.workspaceTurn;
  const id = turn?.id.replace(/^conversation_/, "");
  const prefix = "/api/projects/" + encodeURIComponent(projectId) + "/conversation/runs/" + encodeURIComponent(id || "");
  const fileUrl = (path: string) => prefix + "/files/" + path.split("/").map(encodeURIComponent).join("/");
  const [artifact, chooseArtifact] = useState<string>();
  const [markdown, setMarkdown] = useState("");
  const [documentError, setDocumentError] = useState(false);
  const preview = evidence?.previews.find(file => file.path === artifact) || (!artifact ? evidence?.previews[0] : undefined);
  const document = evidence?.documents.find(path => path === artifact) || (!artifact && !preview ? evidence?.documents[0] : undefined);
  const documentUrl = document ? fileUrl(document) : "";
  useEffect(() => {
    setMarkdown(""); setDocumentError(false);
    if (!documentUrl) return;
    const abort = new AbortController();
    void fetch(documentUrl, { signal: abort.signal }).then(response => {
      if (!response.ok) throw new Error("文档读取失败");
      return response.text();
    }).then(text => { if (!abort.signal.aborted) setMarkdown(text); }, () => { if (!abort.signal.aborted) setDocumentError(true); });
    return () => abort.abort();
  }, [documentUrl]);
  const newThread = project.nativeWorkspace && <Button type="text" disabled={busy} onClick={() => Modal.confirm({
    title: "开启新的工作区会话？", content: "保留工作区文件和工作台历史，下次请求使用新线程。",
    okText: "开启新会话", cancelText: "取消",
    onOk: async () => {
      setRollbackError("");
      try { onProjectChange((await enableNativeWorkspace(projectId, true)).project); }
      catch (error) { setRollbackError(error instanceof Error ? error.message : "开启会话失败"); }
    }
  })}>开启新会话</Button>;
  const onDemand = project.nativeWorkspace && <Button type="text" disabled={busy} onClick={() => Modal.confirm({
    title: "切换为按需交付？",
    content: "后续请求使用设置中的思考 Agent，现有文件和历史会话可继续查看。",
    okText: "切换", cancelText: "取消",
    onOk: async () => {
      try { onProjectChange((await enableNativeWorkspace(projectId, false, false)).project); }
      catch (error) { setRollbackError(error instanceof Error ? error.message : "切换失败"); }
    }
  })}>切换为按需交付</Button>;
  const [build, setBuild] = useState<{ projectId: string; path: string }>();
  useEffect(() => {
    let current = true;
    setBuild(undefined);
    if (!project.nativeWorkspace || busy) return;
    void getProjectWorkspacePreview(projectId).then(result => {
      if (current && result.available && result.entryPath && /^(?:dist|build|out)\//.test(result.entryPath)) {
        setBuild({ projectId, path: result.entryPath });
      }
    }).catch(() => {});
    return () => { current = false; };
  }, [projectId, project.nativeWorkspace, project.runtimeConfig?.workspacePath, busy, revisions[0]?.id]);
  const runtime = <>
    {build?.projectId === projectId && <a href={projectWorkspacePreviewFileUrl(projectId, build.path)} target="_blank" rel="noopener noreferrer">预览当前构建产物</a>}
    <WorkspaceRuntimeControls project={project} busy={busy} />
  </>;
  if (!turn || !evidence) return <>
    {runtime}
    {rollbackError && <Alert type="error" title={rollbackError} />}
    <Empty description={busy ? "Agent 正在处理本轮请求" : "本项目的文档、预览和文件变更会显示在这里"}><Space>{newThread}{onDemand}</Space></Empty>
  </>;
  const didRevert = evidence.reverted;
  const options = [
    ...evidence.previews.map(file => ({ value: file.path, label: "预览 · " + file.path })),
    ...evidence.documents.map(path => ({ value: path, label: "文档 · " + path })),
    { value: "diff:", label: "文件差异" }
  ];
  const rollback = () => Modal.confirm({
    title: "撤回本轮文件改动？",
    content: "只恢复该轮改动过的文件。文件后来发生变化时，撤回将停止。",
    okText: "撤回改动", cancelText: "取消",
    onOk: async () => {
      setRollbackError("");
      const response = await fetch(prefix + "/rollback", { method: "POST" });
      if (!response.ok) { setRollbackError((await response.json().catch(() => null))?.message || "撤回失败"); return; }
      const { revision } = await response.json() as { revision: ProjectRevision };
      onRevisionChange(revision);
    }
  });
  return <section className="native-workspace-artifacts" aria-label="本轮工作区成果">
    {runtime}
    <Space wrap style={{ marginBottom: 12 }}>
      <Select virtual={false} aria-label="成果回合" value={turn.id} options={turns.map(item => ({ value: item.id, label: new Date(item.createdAt).toLocaleString() }))} onChange={value => { select(value); chooseArtifact(undefined); }} />
      {evidence.files.length > 0 && <Button disabled={busy || didRevert} onClick={rollback}>{didRevert ? "已撤回" : "撤回本轮改动"}</Button>}
      {newThread}{onDemand}
    </Space>
    {rollbackError && <Alert type="error" title={rollbackError} />}
    {evidence.incomplete && <Alert type="warning" title="本轮在完成前停止。可核对或撤回已写入的改动。" />}
    {evidence.commands && (evidence.commands.completed + evidence.commands.failed > 0) && <p>命令退出结果 · {evidence.commands.completed} 成功 · {evidence.commands.failed} 失败</p>}
    {evidence.security !== "passed" && <Alert type="warning" title="文件检查需要处理，预览和差异正文已暂停展示。" />}
    {evidence.files.length > 0 && <Tabs activeKey={preview?.path || document || "diff:"} items={options.map(item => ({ key: item.value, label: item.label }))} onChange={chooseArtifact} />}
    <WorkspaceDeliveryActions key={turn.id + ":" + (preview?.path || document || "")} project={project} revision={turn} path={preview?.path || document} busy={busy} onProjectChange={onProjectChange} onRevisionChange={onRevisionChange} onOpenTasks={onOpenTasks} />
    {preview && <>
      <Alert type={preview.status === "passed" ? "info" : "warning"} title={evidence.acceptance ? preview.detail.replace("，业务交互待验收", "") : preview.detail} />
      <iframe title={preview.path} src={fileUrl(preview.path)} sandbox="allow-scripts allow-forms allow-same-origin" style={{ width: "100%", height: "68vh", border: 0 }} />
    </>}
    {document && (documentError ? <Alert type="error" title="文档读取失败" /> : <MarkdownContent text={markdown} />)}
    {(!preview && !document) && evidence.files.map(file => <details key={file.path}>
      <summary>{({ added: "新增", deleted: "删除", modified: "修改" })[file.type]} · {file.path}</summary>
      <pre style={{ overflow: "auto", maxHeight: "50vh" }}>{file.diff}</pre>
    </details>)}
  </section>;
}
