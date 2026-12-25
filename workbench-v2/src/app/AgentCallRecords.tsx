import { Tag } from "antd";
import { WorkbenchButton, WorkbenchDisclosure } from "./antd-controls";
import { useEffect, useRef, useState } from 'react';
import type { AgentCallRecord, AgentCallStatus, AgentTask } from '../../../src/domain/project/types';
import { getAgentTaskCalls } from './api';
import './agent-call-records.css';
const statusLabels: Record<AgentCallStatus, string> = { running: '正在执行', succeeded: '已收到完整回复', failed: '调用失败', cancelled: '已取消', 'timed-out': '已超时', interrupted: '连接已中断' };
function requestText(call: AgentCallRecord['calls'][number]) {
  if (call.format === 'messages') { try { return JSON.stringify(JSON.parse(call.request), null, 2); } catch { /* truncated request stays readable */ } }
  return call.request;
}
function timestamp(value: string) { const date = new Date(value); return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('zh-CN', { hour12: false }); }
export function AgentCallRecords({ projectId, task }: { projectId: string; task: AgentTask }) {
  const [open, setOpen] = useState(false);
  const [record, setRecord] = useState<AgentCallRecord | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [retry, setRetry] = useState(0);
  const identityRef = useRef('');
  const running = task.status === 'running';
  useEffect(() => {
    const identity = `${projectId}/${task.id}/${task.callRecordId || ''}`;
    if (identity !== identityRef.current) { identityRef.current = identity; setRecord(null); setError(''); }
    if (!open) return;
    let disposed = false, timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const load = async () => {
      setLoading(true);
      try {
        const result = await getAgentTaskCalls(projectId, task.id, controller.signal);
        if (!disposed) { setRecord(result.record); setError(''); }
      } catch (reason) { if (!disposed) setError(reason instanceof Error ? reason.message : '读取调用记录失败'); }
      finally { if (!disposed) { setLoading(false); if (running) timer = setTimeout(load, 1500); } }
    };
    void load();
    return () => { disposed = true; controller.abort(); if (timer) clearTimeout(timer); };
  }, [open, projectId, task.id, task.callRecordId, running, retry]);
  return <WorkbenchDisclosure className="agent-call-records" onToggle={event => setOpen(event.currentTarget.open)} summary={<>调用记录 <span>发送内容与 Agent 回复</span></>}>
    {open && <div className="agent-call-records-body">
      <p className="agent-call-note">展示 SpecPilot 提交的内容与 Agent 返回的公开文本，已处理识别到的密钥。调用成功仍需通过任务验收。</p>
      {error && <div role="alert">{error} <WorkbenchButton type="button" className="ghost-button" onClick={() => setRetry(value => value + 1)}>重试读取</WorkbenchButton></div>}
      {!record?.calls.length && !error && <p role="status">{loading ? '正在读取调用记录…' : running ? '等待本次调用记录…' : '此任务暂无调用记录。记录功能启用后的新执行会显示在这里。'}</p>}
      {Boolean(record?.omittedCalls) && <p className="agent-call-note">仅保留最近 8 次调用，另有 {record?.omittedCalls} 次较早调用。</p>}
      {record?.calls.map((call, index) => <article key={call.id} className="agent-call-entry">
        <header><strong>{call.providerName || call.providerId || 'Agent'}{call.model ? ` · ${call.model}` : ''}</strong><Tag variant="filled" className={`agent-call-status ${call.status}`} role="status">{statusLabels[call.status]}</Tag></header>
        <small>第 {index + 1 + (record.omittedCalls || 0)} 次调用 · {timestamp(call.startedAt)}{call.finishedAt ? ` → ${timestamp(call.finishedAt)}` : ''}</small>
        <WorkbenchDisclosure className="agent-call-message" summary={<>发送内容{call.requestTruncated ? ' · 内容已截断' : ''}</>}><pre aria-label="发送给 Agent 的内容">{requestText(call)}</pre></WorkbenchDisclosure>
        <section className="agent-call-message" aria-label="Agent 回复"><strong>Agent 回复{call.replyTruncated ? ' · 内容已截断' : ''}</strong>{call.reply ? <pre>{call.reply}</pre> : <p>{call.status === 'running' ? '正在等待公开回复…' : '本次调用未收到公开文本回复。'}</p>}</section>
        {call.detail && <p className="agent-call-note">{call.detail}</p>}
        {call.tools.length > 0 && <WorkbenchDisclosure className="agent-call-message" summary={<>工具活动 · {call.tools.length}</>}><ul>{call.tools.map((tool, toolIndex) => <li key={toolIndex}><span>{tool.name}</span><span>{['DONE', 'done', 'completed'].includes(tool.status) ? '已完成' : ['ERROR', 'failed', 'error'].includes(tool.status) ? '失败' : call.status === 'running' ? '执行中' : '未收到完成事件'}</span></li>)}</ul></WorkbenchDisclosure>}
      </article>)}
    </div>}
  </WorkbenchDisclosure>;
}
