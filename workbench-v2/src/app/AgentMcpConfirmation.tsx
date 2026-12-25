import { Alert } from "antd";
import { WorkbenchButton } from "./antd-controls";
import { useEffect, useState } from 'react';
import type { McpServerConfig } from '../../../src/domain/project/types';
import { decideAgentMcpRequest, getMcpServers, getAgentMcpRequests, type AgentMcpRequest } from './api';

/** Uses the existing project tool area; parameters belong to one immutable request. */
export function AgentMcpConfirmation({ projectId, servers }: { projectId: string; servers?: McpServerConfig[] }) {
  const [loadedServers, setLoadedServers] = useState<McpServerConfig[]>([]);
  useEffect(() => {
    if (servers) return;
    let active = true;
    void (async () => { try { const result = await getMcpServers(); if (active) setLoadedServers(Array.isArray(result.servers) ? result.servers : []); } catch { /* Unknown risk still requires explicit confirmation. */ } })();
    return () => { active = false; };
  }, [projectId, servers]);
  const [requests, setRequests] = useState<AgentMcpRequest[]>([]);
  const [busy, setBusy] = useState('');
  const [confirming, setConfirming] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = await getAgentMcpRequests(projectId, controller.signal);
        if (!controller.signal.aborted && Array.isArray(result.requests)) { setRequests(result.requests); }
      } catch { /* Existing task state/logs remain available if this poll fails. */ }
      if (!controller.signal.aborted) timer = setTimeout(poll, 1500);
    };
    setRequests([]); setMessage(''); setConfirming('');
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [projectId]);

  async function decide(item: AgentMcpRequest, approved: boolean) {
    setBusy(item.id); setMessage('');
    try {
      await decideAgentMcpRequest(projectId, item.id, approved);
      setRequests(current => current.filter(request => request.id !== item.id));
      setConfirming('');
      setMessage(approved ? '本次调用已确认，执行结果将记入任务日志和工具证据。' : '已拒绝本次调用。');
    } catch (error) { setMessage(error instanceof Error ? error.message : '操作失败，请查看任务状态'); }
    finally { setBusy(''); }
  }

  if (!requests.length && !message) return null;
  return <div className="conversation-mcp-list" aria-label="Agent 工具调用确认">
    {requests.map(item => {
      const server = (servers ?? loadedServers).find(server => server.id === item.serverId);
      const risk = server?.test?.tools?.find(tool => tool.name === item.toolName)?.risk;
      return <article className="conversation-mcp-tool" key={item.id}>
        <div className="conversation-mcp-tool-body">
          <strong>Agent 请求调用：{server?.label || item.serverId} / {item.toolName}</strong>
          <p className="conversation-mcp-description">请核对本次参数。确认有效至 {new Date(item.expiresAt).toLocaleTimeString()}；任务取消后请求立即失效。</p>
          <pre className="conversation-mcp-feedback">{JSON.stringify(item.arguments, null, 2)}</pre>
          {confirming === item.id && <Alert type="error" title={<>这是高风险工具，请再次确认本次参数及影响。</>} />}
          <div className="conversation-mcp-actions">
            <WorkbenchButton type="button" className="secondary-button" disabled={!!busy} onClick={() => void decide(item, false)}>拒绝本次调用</WorkbenchButton>
            <WorkbenchButton type="button" className="secondary-button" disabled={!!busy} onClick={() => (!server || !risk || risk === 'destructive') && confirming !== item.id ? setConfirming(item.id) : void decide(item, true)}>{busy === item.id ? '正在提交…' : confirming === item.id ? '再次确认 Agent 调用' : '确认 Agent 调用'}</WorkbenchButton>
          </div>
        </div>
      </article>;
    })}
    {message && <p role="status" className="conversation-mcp-feedback">{message}</p>}
  </div>;
}
