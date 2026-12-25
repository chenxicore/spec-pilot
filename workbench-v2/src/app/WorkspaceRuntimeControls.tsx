import { Alert, Button, Space } from "antd";
import { useEffect, useState } from "react";
import type { Project, ProjectRuntimeProcess } from "../../../src/domain/project/types";
import { checkProjectRuntime, getProjectRuntimeProcess, startProjectRuntime, stopProjectRuntime } from "./api";

export function WorkspaceRuntimeControls({ project, busy }: { project: Project; busy: boolean }) {
  const id = project.id;
  const [runtime, setRuntime] = useState<ProjectRuntimeProcess>();
  const [action, setAction] = useState("");
  const [error, setError] = useState("");
  const enabled = Boolean(project.runtimeConfig?.startCommand?.trim());
  useEffect(() => {
    if (!enabled || action) return;
    let current = true;
    const update = () => void getProjectRuntimeProcess(id).then(result => { if (current) setRuntime(result); }).catch(() => {});
    update();
    const timer = window.setInterval(update, 2000);
    return () => { current = false; window.clearInterval(timer); };
  }, [id, enabled, action]);
  if (!enabled) return null;

  const perform = async (label: string, work: (projectId: string) => Promise<ProjectRuntimeProcess>) => {
    setAction(label);
    setError("");
    try { setRuntime(await work(id)); }
    catch (problem) { setError(problem instanceof Error ? problem.message : label + "失败"); }
    finally { setAction(""); }
  };
  const running = runtime?.status === "running";
  const starting = runtime?.status === "starting";
  const target = runtime?.url && /^http:\/\/127\.0\.0\.1:\d+$/.test(runtime.url) ? runtime.url : undefined;
  return <section aria-label="项目运行">
    <Space wrap>
      {running || starting ? <>
        <Button disabled={Boolean(action)} onClick={() => void perform("停止项目", stopProjectRuntime)}>停止项目</Button>
        <Button disabled={busy || !running || Boolean(action)} onClick={() => void perform("运行检查", checkProjectRuntime)}>运行检查</Button>
        {running && target && <a href={target} target="_blank" rel="noopener noreferrer">打开本地应用</a>}
      </> : <Button disabled={busy || Boolean(action)} onClick={() => void perform("启动项目", startProjectRuntime)}>启动项目</Button>}
      {(action || starting) && <span role="status">{action || "正在启动"}…</span>}
    </Space>
    {(error || runtime?.error) && <Alert type="error" title={error || runtime?.error} />}
    {runtime?.staleChecks && <Alert type="info" title="已有检查结果来自旧配置，请重新检查。" />}
    {runtime?.checks?.results.map(result => <p key={result.kind}>
      {result.label} · {result.status === "passed" ? "通过" : result.status === "failed" ? "失败" : "跳过"} · {result.message}
    </p>)}
  </section>;
}
