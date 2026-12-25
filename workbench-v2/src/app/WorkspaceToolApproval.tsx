import { useEffect, useRef, useState } from "react";
import { Alert, Button, Input, Radio, Checkbox, Space } from "antd";
import type { WorkspaceInteraction } from "../../../src/domain/project/workspace-interaction";

const validQuestions = (items: unknown) => Array.isArray(items) && items.length > 0 && items.length <= 8 && items.every(q =>
  q && typeof q.id === 'string' && typeof q.header === 'string' && typeof q.question === 'string' && typeof q.isOther === 'boolean' && (q.multiSelect === undefined || typeof q.multiSelect === 'boolean') &&
  Array.isArray(q.options) && q.options.length <= 8 && q.options.every((o: {label?: unknown; description?: unknown}) => o && typeof o.label === 'string' && typeof o.description === 'string'));
type Pending = WorkspaceInteraction | { id: string; deadline: number; detail: string; kind?: undefined };
export function WorkspaceToolApproval({ runId }: { runId: string }) {
  // Remount all request/draft state synchronously when the target run changes.
  return <Interaction key={runId} runId={runId} />;
}
function Interaction({ runId }: { runId: string }) {
  const [pending, setPending] = useState<Pending>();
  const [draft, setDraft] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const locked = useRef(false), resolved = useRef(new Set<string>()), active = useRef<AbortController | null>(null);
  const [error, setError] = useState("");
  const url = "/api/conversation/runs/" + encodeURIComponent(runId) + "/approval";
  useEffect(() => {
    const controller = new AbortController(); active.current = controller;
    let timer: ReturnType<typeof setTimeout>;
    const update = async () => {
      try {
        const res = await fetch(url, { signal: controller.signal, cache: "no-store" });
        if (!res.ok) throw new Error();
        const { approval } = await res.json();
        if (!controller.signal.aborted && !locked.current) {
          const next = approval && typeof approval.id === 'string' && Number.isFinite(approval.deadline) && approval.deadline > Date.now() && !resolved.current.has(approval.id) &&
            (approval.kind === 'question' ? validQuestions(approval.questions) : typeof approval.detail === 'string') ? approval as Pending : undefined;
          setPending(previous => previous?.id === next?.id ? previous : next);
          setError(previous => previous.startsWith("交互状态读取") ? "" : previous);
        }
      } catch {
        if (!controller.signal.aborted) setError("交互状态读取失败，正在重连。");
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(update, 1000);
      }
    };
    void update();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [url]);
  useEffect(() => { if (pending) { setDraft({}); setOther({}); setError(""); } }, [pending?.id]);
  async function submit(positive: boolean) {
    if (!pending || locked.current || Date.now() >= pending.deadline) return;
    locked.current = true; setBusy(true);
    const controller = active.current;
    const request = pending.kind === 'question' ? { id: pending.id, kind: 'question', skipped: !positive,
      ...(positive ? { answers: Object.fromEntries(pending.questions.map(q => [q.id, { answers: [...draft[q.id]?.filter(value => value.trim()) || [], ...(q.multiSelect && other[q.id]?.trim() ? [other[q.id].trim()] : [])] }])) } : {}) }
      : { id: pending.id, ...(pending.kind ? { kind: 'approval' } : {}), approved: positive };
    try {
      const res = await fetch(url, { method: "POST", signal: controller?.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(request) });
      if (controller?.signal.aborted) return;
      if (res.status === 409) { resolved.current.add(pending.id); setPending(undefined); setError("这次请求已结束或过期。"); return; }
      if (!res.ok) throw new Error();
      resolved.current.add(pending.id); setPending(undefined); setError("");
    } catch { if (!controller?.signal.aborted) setError("回复未提交，请核对当前请求后重试。"); }
    finally { if (!controller?.signal.aborted) { locked.current = false; setBusy(false); } }
  }
  if (!pending) return error ? <span role="status">{error}</span> : null;
  const question = pending.kind === 'question';
  return <Alert type="warning" title={question ? "Agent 需要你的回复" : "Agent 请求执行一次工具操作"} description={<>
    {question ? pending.questions.map(q => <div key={q.id} style={{ marginBottom: 12 }}>
      <strong>{q.header}</strong><p id={pending.id + q.id}>{q.question}</p>
      {!!q.options.length && q.multiSelect && <Checkbox.Group aria-labelledby={pending.id + q.id} value={draft[q.id] || []} disabled={busy} onChange={values => setDraft(previous => ({ ...previous, [q.id]: values.map(String) }))}><Space orientation="vertical">{q.options.map(option => <Checkbox key={option.label} value={option.label}>{option.label}{option.description && `：${option.description}`}</Checkbox>)}</Space></Checkbox.Group>}
      {!!q.options.length && !q.multiSelect && <Radio.Group aria-labelledby={pending.id + q.id} value={draft[q.id]?.[0]} disabled={busy} onChange={event => setDraft(previous => ({ ...previous, [q.id]: [event.target.value] }))}>
        <Space orientation="vertical" wrap>{q.options.map(option => <Radio key={option.label} value={option.label} style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{option.label}{option.description && `：${option.description}`}</Radio>)}</Space>
      </Radio.Group>}
      {(!q.options.length || q.isOther) && <Input.TextArea aria-label={q.header + '回答'} value={q.multiSelect ? other[q.id] || '' : draft[q.id]?.[0] || ''} maxLength={2000} autoSize={{ minRows: 2, maxRows: 5 }} disabled={busy}
        onChange={event => q.multiSelect ? setOther(previous => ({ ...previous, [q.id]: event.target.value })) : setDraft(previous => ({ ...previous, [q.id]: [event.target.value] }))} />}
    </div>) : <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{pending.detail}</pre>}
    {error && <p role="alert">{error}</p>}
    <Space wrap><Button disabled={busy || Date.now() >= pending.deadline} onClick={() => void submit(false)}>{question ? '跳过' : '拒绝'}</Button>
      <Button type="primary" disabled={busy || Date.now() >= pending.deadline || question && pending.questions.some(q => (!draft[q.id]?.some(value => value.trim()) && !(q.multiSelect && other[q.id]?.trim()) || (draft[q.id]?.length || 0) + (q.multiSelect && other[q.id]?.trim() ? 1 : 0) > 8))} onClick={() => void submit(true)}>{question ? '提交回答' : '仅批准这一次'}</Button></Space>
  </>} />;
}
