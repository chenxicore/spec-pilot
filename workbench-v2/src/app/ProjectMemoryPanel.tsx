import { Button, Drawer, Popconfirm } from "antd";
import { useEffect, useState } from "react";
import type { MemoryScope } from "../../../src/domain/project/project-memory";
import { ApiError, dismissProjectMemoryFailures, getProjectMemory, updateProjectMemory, type ProjectMemoryView } from "./api";
import "./project-memory.css";

const deliverableNames = { prd: "方案", technical: "技术方案", plan: "开发计划", prototype: "原型", task: "开发任务" };

function scopeLabel(scope: MemoryScope) {
  if (scope.kind === "project") return "整个项目";
  return [deliverableNames[scope.id], scope.version && "v" + scope.version, scope.page].filter(Boolean).join(" · ");
}

export function ProjectMemoryPanel({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState(false);
  const [memory, setMemory] = useState<ProjectMemoryView>();
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!open || editing) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        const next = await getProjectMemory(projectId, controller.signal);
        if (controller.signal.aborted) return;
        setMemory(next);
      } catch {
        if (!controller.signal.aborted) setError("读取项目记忆失败");
      }
      if (!controller.signal.aborted) timer = setTimeout(read, 2500);
    };
    void read();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [projectId, open, editing, reload]);

  async function update(apply: (current: ProjectMemoryView) => Promise<ProjectMemoryView>) {
    if (!memory || editing) return;
    setEditing(true);
    setError("");
    try { setMemory(await apply(memory)); }
    catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "记忆操作失败");
      setReload(value => value + 1);
    } finally { setEditing(false); }
  }

  function change(id: string, action: "revoke" | "delete") {
    return update(current => updateProjectMemory(projectId, id, action, current.version));
  }

  const active = memory?.decisions.filter(item => item.status === "active") || [];
  const history = memory?.decisions.filter(item => item.status !== "active") || [];
  const items = (decisions: ProjectMemoryView["decisions"]) => <ul className="project-memory-list">{decisions.map(item => <li key={item.id}>
    <strong>{item.text}</strong>
    <small>{scopeLabel(item.scope)}{item.status !== "active" && (item.status === "revoked" ? " · 已撤销" : " · 已替代")}</small>
    <blockquote>{item.source.quote}</blockquote>
    {item.reason && <p>{item.reason}</p>}
    <div className="project-memory-actions">
      {item.status === "active" && <Button size="small" disabled={editing} onClick={() => void change(item.id, "revoke")}>撤销决定</Button>}
      <Popconfirm title="删除这条记忆？" description="原始对话记录仍会保留。" okText="删除" cancelText="取消" onConfirm={() => change(item.id, "delete")}>
        <Button size="small" type="text" danger disabled={editing}>删除记忆</Button>
      </Popconfirm>
    </div>
  </li>)}</ul>;

  return <>
    <Button type="text" size="small" onClick={() => { setError(""); setOpen(true); }}>项目记忆</Button>
    <Drawer title="项目记忆" open={open} onClose={() => setOpen(false)} size="default">
      {error && <p role="alert">{error}</p>}
      {!!memory?.pending && <p role="status">正在整理最近的决定</p>}
      {!!memory?.failed && <div className="project-memory-actions">
        <p>有 {memory.failed} 条消息未完成记忆整理。可在对话中重新说明要保留的决定。</p>
        <Button size="small" disabled={editing} onClick={() => void update(current => dismissProjectMemoryFailures(projectId, current.failureCursor))}>关闭提示</Button>
      </div>}
      {!memory && !error && <p role="status">正在读取项目记忆</p>}
      {memory && (active.length ? items(active) : <p>暂无生效的项目决定</p>)}
      {!!history.length && <details><summary>已替代或撤销的决定（{history.length}）</summary>{items(history)}</details>}
    </Drawer>
  </>;
}
