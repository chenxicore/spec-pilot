import { Alert, Button, Form, Input, Modal, Select, Space } from "antd";
import { useEffect, useRef, useState } from "react";
import type { Project, ProjectRevision } from "../../../src/domain/project/types";
import type { WorkspaceAcceptanceScenario } from "../../../src/domain/project/workspace-acceptance";

const actions = [
  { value: "click", label: "点击" }, { value: "fill", label: "填写" }, { value: "select", label: "选择选项" },
  { value: "reload", label: "刷新页面" }, { value: "text", label: "断言包含文字" },
  { value: "value", label: "断言字段值" }, { value: "visible", label: "断言元素可见" }
];
async function post(url: string, body: unknown, signal?: AbortSignal) {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message || "操作未完成");
  return result;
}
export function WorkspaceDeliveryActions({ project, revision, path, busy, onProjectChange, onRevisionChange, onOpenTasks }: {
  project: Project; revision: ProjectRevision; path?: string; busy: boolean;
  onProjectChange: (project: Project) => void; onRevisionChange: (revision: ProjectRevision) => void; onOpenTasks?: (taskId: string) => void;
}) {
  const [mode, setMode] = useState<"task" | "acceptance">();
  const [drafting, setDrafting] = useState(false);
  const [goal, setGoal] = useState("");
  const [versions, setVersions] = useState({ memory: project.memory?.version ?? 0, acceptance: project.workspaceAcceptance?.version ?? 0 });
  const draftRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    setMode(undefined); setError(""); setCreated(undefined); setDrafting(false); setGoal("");
    return () => draftRequest.current?.abort();
  }, [project.id, revision.id, path]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [created, setCreated] = useState<{ id: string; title: string }>();
  const [taskForm] = Form.useForm();
  const [checksForm] = Form.useForm();
  const root = "/api/projects/" + encodeURIComponent(project.id) + "/conversation/runs/" + encodeURIComponent(revision.id.replace(/^conversation_/, ""));
  const evidence = revision.workspaceTurn!;
  const disabled = busy || saving || evidence.reverted || evidence.incomplete || evidence.security !== "passed";
  const makeDraft = async (kind: "task" | "acceptance") => {
    draftRequest.current?.abort();
    const controller = new AbortController(); draftRequest.current = controller;
    setDrafting(true); setError("");
    try {
      const result = await post(root + "/delivery-draft", { kind, path: kind === "acceptance" ? evidence.previews.find(p => p.path === path)?.path || evidence.previews[0]?.path : path, goal }, controller.signal);
      if (controller.signal.aborted) return;
      if (kind === "task") taskForm.setFieldsValue({ title: result.draft.title, criteria: result.draft.criteria.join("\n"), paths: result.draft.allowedPaths.join("\n") });
      else checksForm.setFieldsValue({ scenarios: result.draft.scenarios });
      setVersions({ memory: result.memoryVersion, acceptance: result.acceptanceVersion });
    } catch (e) { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "草案未完成，可重试或手动填写"); }
    finally { if (draftRequest.current === controller) setDrafting(false); }
  };
  const open = (kind: "task" | "acceptance") => {
    setError(""); setMode(kind);
    setVersions({ memory: project.memory?.version ?? 0, acceptance: project.workspaceAcceptance?.version ?? 0 });
    if (kind === "task") { taskForm.resetFields(); void makeDraft(kind); }
    else if (project.workspaceAcceptance?.scenarios.length) checksForm.setFieldsValue({ scenarios: project.workspaceAcceptance.scenarios });
    else {
      checksForm.setFieldsValue({ scenarios: [{ name: "", path: evidence.previews[0]?.path, steps: [{ action: "text", selector: "", value: "" }] }] });
      void makeDraft(kind);
    }
  };
  const close = () => { if (!saving) { draftRequest.current?.abort(); setDrafting(false); setMode(undefined); } };
  const draftControls = <div style={{ marginBottom: 16 }}>
    <Input.TextArea aria-label="草案补充要求" placeholder="可选：说明要实现或验证的业务目标" value={goal} disabled={drafting || saving} onChange={e => setGoal(e.target.value)} maxLength={2000} rows={2} />
    <Button loading={drafting} disabled={saving} onClick={() => mode && void makeDraft(mode)}>让 Agent 起草</Button>
    <p>{drafting ? "Agent 正在读取所选成果起草…" : "以下内容仅为草案。请核对目标、预期结果和修改范围，确认后才生效；也可直接编辑。"}</p>
  </div>;
  const saveTask = async () => {
    try {
      const values = await taskForm.validateFields();
      setSaving(true); setError("");
      const lines = (text: string) => text.split("\n").map(v => v.trim()).filter(Boolean);
      const result = await post(root + "/task", { path, title: values.title, criteria: lines(values.criteria), allowedPaths: lines(values.paths), memoryVersion: versions.memory });
      setCreated({ id: result.taskId, title: result.title }); setMode(undefined);
    } catch (e) { if (e instanceof Error) setError(e.message); }
    finally { setSaving(false); }
  };
  const saveChecks = async () => {
    try {
      const values = await checksForm.validateFields();
      const scenarios = values.scenarios.map((scenario: WorkspaceAcceptanceScenario) => ({ ...scenario, steps: scenario.steps.map(step =>
        step.action === "reload" ? { action: step.action } : ["fill", "select", "text", "value"].includes(step.action)
          ? { ...(step.label ? { label: step.label } : {}), action: step.action, selector: "selector" in step ? step.selector : "", value: "value" in step ? step.value ?? "" : "" }
          : { ...(step.label ? { label: step.label } : {}), action: step.action, selector: "selector" in step ? step.selector : "" }) }));
      setSaving(true); setError("");
      const result = await post(root + "/acceptance", { version: versions.acceptance, scenarios });
      onProjectChange(result.project); onRevisionChange(result.revision); setMode(undefined);
    } catch (e) {
      if (e instanceof Error) setError(e.message);
      // A bounded check can outlive the HTTP connection after its plan was saved.
      try {
        const response = await fetch("/api/projects/" + encodeURIComponent(project.id));
        if (response.ok) onProjectChange(await response.json());
      } catch { /* retain the editable draft */ }
    } finally { setSaving(false); }
  };
  const clearChecks = () => Modal.confirm({
    title: "清除后续自动验收步骤？", content: "历史结果保留，后续生成不再运行这组步骤。",
    okText: "清除步骤", cancelText: "取消",
    onOk: async () => {
      const result = await post(root + "/acceptance", { version: versions.acceptance, scenarios: [] });
      onProjectChange(result.project); onRevisionChange(result.revision); setMode(undefined);
    }
  });
  const acceptance = evidence.acceptance;
  const stale = acceptance && project.workspaceAcceptance?.version !== acceptance.version;
  return <>
    <Space wrap style={{ marginBottom: 12 }}>
      {path && <Button disabled={disabled} onClick={() => open("task")}>交接为开发任务</Button>}
      {evidence.previews.length > 0 && <Button disabled={disabled} onClick={() => open("acceptance")}>业务验收</Button>}
    </Space>
    {created && <Alert type="success" title={"已创建任务：" + created.title} description="已冻结所选成果，任务等待启动。" action={onOpenTasks && <Button onClick={() => onOpenTasks(created.id)}>查看任务</Button>} />}
    {acceptance && <Alert type={acceptance.status === "passed" && !stale ? "success" : "warning"}
      title={"业务验收 · " + (stale ? "待重新验收" : ({ passed: "通过", failed: "未通过", unverified: "未验证" })[acceptance.status])}
      description={<>
        <span>依据步骤 v{acceptance.version}{project.workspaceAcceptance?.version !== acceptance.version ? "（配置已有更新，请重新验收）" : ""}，视觉质量仍需审阅。</span>
        {acceptance.results.map((row, i) => <div key={i}>{row.name} · {row.viewport === "desktop" ? "桌面" : "手机"}：{row.detail}</div>)}
      </>} />}
    <Modal open={mode === "task"} title="把所选成果交接为开发任务" okText="创建任务" cancelText="取消" confirmLoading={saving} okButtonProps={{ disabled: drafting }}
      onOk={() => void saveTask()} onCancel={close}>
      <p>依据：{path} · {new Date(revision.createdAt).toLocaleString()}。创建后在任务入口启动执行。</p>
      {error && <Alert type="error" title={error} />}
      {draftControls}
      <Form form={taskForm} layout="vertical" disabled={drafting || saving}>
        <Form.Item name="title" label="要实现什么" rules={[{ required: true, whitespace: true }]}><Input maxLength={300} /></Form.Item>
        <Form.Item name="criteria" label="验收标准（每行一条）" rules={[{ required: true, whitespace: true }]}><Input.TextArea rows={4} /></Form.Item>
        <Form.Item name="paths" label="允许修改的相对路径（每行一个文件或目录）" rules={[{ required: true, whitespace: true }]}><Input.TextArea placeholder={"src\ntests\npackage.json"} rows={3} /></Form.Item>
      </Form>
    </Modal>
    <Modal open={mode === "acceptance"} title="业务验收" width={760} okText="保存并验收" cancelText="取消" confirmLoading={saving} okButtonProps={{ disabled: drafting }}
      onOk={() => void saveChecks()} onCancel={close}>
      <p>定义操作和预期结果，在当前冻结成果的桌面、手机上执行。后续生成会自动复跑；每个场景独立开始，最后一步须为断言。刷新步骤可验证数据保留。</p>
      {error && <Alert type="error" title={error} />}
      {Boolean(project.workspaceAcceptance?.scenarios.length) && <Button disabled={saving} onClick={clearChecks}>清除验收步骤</Button>}
      {draftControls}
      <Form form={checksForm} layout="vertical" disabled={drafting || saving}>
        <Form.List name="scenarios">{(scenes, { add, remove }) => <>
          {scenes.map(scene => <section key={scene.key} style={{ borderBottom: "1px solid #ddd", marginBottom: 16 }}>
            <Form.Item name={[scene.name, "name"]} label="验收目标" rules={[{ required: true, whitespace: true }]}><Input maxLength={120} /></Form.Item>
            <Form.Item name={[scene.name, "path"]} label="页面入口" rules={[{ required: true }]}><Select options={evidence.previews.map(p => ({ value: p.path, label: p.path }))} /></Form.Item>
            <Form.Item noStyle shouldUpdate>{() => <ol aria-label="验收步骤摘要">{(checksForm.getFieldValue(["scenarios", scene.name, "steps"]) || []).map((step: { action: string; value?: string; label?: string; selector?: string }, i: number) => <li key={i}>{actions.find(a => a.value === step.action)?.label}{step.label || step.selector ? " · " + (step.label || step.selector) : ""}{step.value ? "：" + step.value : ""}</li>)}</ol>}</Form.Item>
            <details><summary>调整操作与元素定位（高级）</summary>
            <Form.List name={[scene.name, "steps"]}>{(steps, handlers) => <>
              {steps.map(step => <div key={step.key} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <Form.Item name={[step.name, "action"]} rules={[{ required: true }]}><Select aria-label="验收操作" style={{ width: 150 }} options={actions} /></Form.Item>
                <Form.Item noStyle shouldUpdate>{() => {
                  const action = checksForm.getFieldValue(["scenarios", scene.name, "steps", step.name, "action"]);
                  return <>
                    {action !== "reload" && <Form.Item name={[step.name, "label"]}><Input aria-label="操作对象名称" placeholder="如：保存按钮" maxLength={120} /></Form.Item>}
                    {action !== "reload" && <Form.Item name={[step.name, "selector"]} rules={[{ required: true, whitespace: true }]}><Input aria-label="元素定位" placeholder="CSS 定位，如 #save" /></Form.Item>}
                    {["fill", "select", "text", "value"].includes(action) && <Form.Item name={[step.name, "value"]}><Input aria-label="操作值或预期值" placeholder="输入值 / 预期值" /></Form.Item>}
                  </>;
                }}</Form.Item>
                <Button aria-label="移除步骤" disabled={steps.length === 1} onClick={() => handlers.remove(step.name)}>移除</Button>
              </div>)}
              <Button disabled={steps.length >= 24} onClick={() => handlers.add({ action: "click", selector: "" })}>添加步骤</Button>
            </>}</Form.List>
            </details>
            <Button type="text" disabled={scenes.length === 1} onClick={() => remove(scene.name)}>移除场景</Button>
          </section>)}
          <Button disabled={scenes.length >= 8} onClick={() => add({ name: "", path, steps: [{ action: "text", selector: "", value: "" }] })}>添加场景</Button>
        </>}</Form.List>
      </Form>
    </Modal>
  </>;
}
