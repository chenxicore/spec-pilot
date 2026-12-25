import { Alert, Collapse, Flex, Spin, Tag } from "antd";
import { WorkbenchButton, WorkbenchCheckbox, WorkbenchInput, WorkbenchNumber, WorkbenchSelect, WorkbenchTextArea } from "./antd-controls";
import { AlertTriangle, CheckCircle2, PlugZap, RotateCcw, Send, ShieldAlert, X, XCircle } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { callMcpTool, getMcpServers, getProjectMcpPermissions, saveProjectMcpPermissions } from "./api";
import type { McpServerConfig, McpToolInputSchema, McpToolRisk, McpToolSummary } from "../../../src/domain/project/types";
import { AgentMcpConfirmation } from './AgentMcpConfirmation';

type ToolEntry = { server: McpServerConfig; tool: McpToolSummary };
type CallState = { status: "idle" | "running" | "passed" | "failed" | "cancelled"; message?: string; evidenceId?: string };
type FormValue = string | boolean;
type ConversationMcpToolsProps = { projectId: string; agentRunning?: boolean; onCallRecorded?: (entry: { server: McpServerConfig; tool: McpToolSummary; result: unknown; evidenceId?: string }) => void };

function verifiedServers(servers: McpServerConfig[]) {
  return servers.filter((server) => server.enabled && server.test?.status === "passed" && server.test.tools?.length);
}

function verifiedTools(servers: McpServerConfig[], allowedServerIds: string[] | null): ToolEntry[] {
  return verifiedServers(servers).filter((server) => allowedServerIds === null || allowedServerIds.includes(server.id)).flatMap((server) => (server.test?.tools || []).map((tool) => ({ server, tool })));
}

function formatResult(value: unknown) {
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
}

function riskLabel(risk: McpToolRisk | undefined) {
  return risk === "read" ? "只读" : risk === "destructive" ? "高风险" : risk === "write" ? "写入" : "需确认";
}

function schemaProperties(schema?: McpToolInputSchema) {
  return Object.entries(schema?.properties || {});
}

function initialFormValues(schema?: McpToolInputSchema): Record<string, FormValue> {
  return Object.fromEntries(schemaProperties(schema).map(([name, property]) => {
    const value = property.default;
    if (property.type === "boolean") return [name, value === true];
    if (value === undefined) return [name, ""];
    return [name, typeof value === "string" ? value : JSON.stringify(value)];
  }));
}

function hasStructuredSchema(tool: McpToolSummary) {
  return schemaProperties(tool.inputSchema).length > 0;
}

function buildStructuredArguments(tool: McpToolSummary, values: Record<string, FormValue>) {
  const properties = tool.inputSchema?.properties || {};
  const result: Record<string, unknown> = {};
  for (const [name, property] of Object.entries(properties)) {
    const raw = values[name];
    if (raw === "" || raw === undefined) {
      if (tool.inputSchema?.required?.includes(name)) throw new Error(`请填写必填参数：${property.title || name}`);
      continue;
    }
    if (property.type === "boolean") result[name] = raw === true;
    else if (property.type === "number" || property.type === "integer") {
      const value = Number(raw);
      if (!Number.isFinite(value)) throw new Error(`参数「${property.title || name}」必须是数字`);
      result[name] = value;
    } else if (property.type === "object" || property.type === "array") {
      try { result[name] = JSON.parse(String(raw)); } catch { throw new Error(`参数「${property.title || name}」需要有效 JSON`); }
    } else result[name] = raw;
  }
  return result;
}

export function ConversationMcpTools({ projectId, agentRunning = false, onCallRecorded }: ConversationMcpToolsProps) {
  const [servers, setServers] = useState<McpServerConfig[]>([]);
  const [allowedServerIds, setAllowedServerIds] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [savingPermission, setSavingPermission] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [jsonArguments, setJsonArguments] = useState<Record<string, string>>({});
  const [formArguments, setFormArguments] = useState<Record<string, Record<string, FormValue>>>({});
  const [calls, setCalls] = useState<Record<string, CallState>>({});
  const [confirming, setConfirming] = useState<Record<string, boolean>>({});
  const callControllers = useRef<Record<string, AbortController>>({});

  useEffect(() => () => {
    Object.values(callControllers.current).forEach((controller) => controller.abort());
    callControllers.current = {};
  }, [projectId]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([getMcpServers(), getProjectMcpPermissions(projectId)])
      .then(([serverResult, permissionResult]) => { if (active) { setServers(serverResult.servers || []); setAllowedServerIds(permissionResult.serverIds); setLoadError(""); } })
      .catch((error) => { if (active) { setServers([]); setLoadError(error instanceof Error ? error.message : "已验证 MCP 工具读取失败"); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [projectId]);

  const availableServers = useMemo(() => verifiedServers(servers), [servers]);
  const tools = useMemo(() => verifiedTools(servers, allowedServerIds), [servers, allowedServerIds]);
  if (loading) return <section className="conversation-mcp-tools" aria-label="已验证 MCP 工具"><Flex className="conversation-mcp-head"><div><strong>已验证工具</strong><span>正在读取当前项目允许的 MCP 能力…</span></div><Spin size="small" aria-hidden /></Flex></section>;
  if (loadError) return <section className="conversation-mcp-tools" aria-label="已验证 MCP 工具"><Flex className="conversation-mcp-head"><div><strong>已验证工具</strong><span>暂时读取失败，不影响项目对话。</span></div><AlertTriangle size={15} /></Flex><Alert className="conversation-mcp-feedback error" type="error" title={<>{loadError}</>} /></section>;
  if (!availableServers.length) return null;

  async function setServerPermission(serverId: string, enabled: boolean) {
    const current = allowedServerIds === null ? availableServers.map((server) => server.id) : allowedServerIds;
    const next = enabled ? [...new Set([...current, serverId])] : current.filter((id) => id !== serverId);
    setSavingPermission(serverId);
    try {
      const result = await saveProjectMcpPermissions(projectId, next);
      setAllowedServerIds(result.serverIds);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "项目 MCP 权限保存失败");
    } finally { setSavingPermission(""); }
  }

  function getFormValues(key: string, tool: McpToolSummary) {
    return formArguments[key] || initialFormValues(tool.inputSchema);
  }

  async function runTool(entry: ToolEntry, key: string) {
    let args: Record<string, unknown>;
    try {
      args = hasStructuredSchema(entry.tool) ? buildStructuredArguments(entry.tool, getFormValues(key, entry.tool)) : JSON.parse(jsonArguments[key]?.trim() || "{}");
      if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("参数必须是 JSON 对象，例如 {}。");
    } catch (error) {
      setCalls((current) => ({ ...current, [key]: { status: "failed", message: error instanceof Error ? error.message : "参数无效" } }));
      return;
    }
    setCalls((current) => ({ ...current, [key]: { status: "running" } }));
    const controller = new AbortController();
    callControllers.current[key] = controller;
    try {
      const response = await callMcpTool(entry.server.id, entry.tool.name, args, projectId, controller.signal);
      setConfirming((current) => ({ ...current, [key]: false }));
      setCalls((current) => ({ ...current, [key]: { status: "passed", message: formatResult(response.result), evidenceId: response.evidence?.id } }));
      onCallRecorded?.({ server: entry.server, tool: entry.tool, result: response.result, evidenceId: response.evidence?.id });
    } catch (error) {
      setConfirming((current) => ({ ...current, [key]: false }));
      setCalls((current) => ({ ...current, [key]: controller.signal.aborted ? { status: "cancelled", message: "调用已取消" } : { status: "failed", message: error instanceof Error ? error.message : "工具调用失败" } }));
      onCallRecorded?.({ server: entry.server, tool: entry.tool, result: undefined });
    } finally {
      delete callControllers.current[key];
    }
  }

  function cancelTool(key: string) { callControllers.current[key]?.abort(); }

  return <section className="conversation-mcp-tools" aria-label="已验证 MCP 工具">
    <Flex className="conversation-mcp-head"><div><strong><PlugZap size={14} />项目工具</strong><span>只显示连接测试通过的服务；项目权限可单独调整。</span></div><em>{tools.length} 个可用工具</em></Flex>
    {agentRunning && <AgentMcpConfirmation key={projectId} projectId={projectId} servers={servers} />}
    <Flex className="conversation-mcp-permissions"><span>允许此项目使用</span>{availableServers.map((server) => { const enabled = allowedServerIds === null || allowedServerIds.includes(server.id); return <WorkbenchCheckbox key={server.id} checked={enabled} disabled={savingPermission === server.id} onChange={(event) => void setServerPermission(server.id, event.target.checked)} ><span>{server.label}</span></WorkbenchCheckbox>; })}</Flex>
    {!tools.length ? <p className="conversation-mcp-feedback">项目当前没有允许的 MCP 服务。</p> : <Collapse
      ghost
      className="conversation-mcp-list"
      expandIconPlacement="end"
      activeKey={expanded ? [expanded] : []}
      onChange={keys => setExpanded(keys.find(key => key !== expanded) ?? null)}
      styles={{ header: { padding: "6px 9px", minHeight: 36 }, body: { padding: 0 } }}
      items={tools.map((entry) => {
        const key = `${entry.server.id}:${entry.tool.name}`;
        const call = calls[key];
        const isOpen = expanded === key;
        const schemaFields = schemaProperties(entry.tool.inputSchema);
        const risk = entry.tool.risk || "unknown";
        const needsSecondConfirmation = risk === "destructive";
        const riskColor = risk === "read" ? "success" : risk === "write" ? "warning" : risk === "destructive" ? "error" : "default";
        return {
          key,
          className: "conversation-mcp-tool",
          label: <Flex component="span" className="conversation-mcp-tool-label" align="center" gap={6}>
            <CheckCircle2 size={14} aria-hidden />
            <strong>{entry.tool.name}</strong>
            <small>{entry.server.label}</small>
            <Tag variant="filled" color={riskColor}>{riskLabel(risk)}</Tag>
          </Flex>,
          children: isOpen && <div className="conversation-mcp-tool-body">
            {entry.tool.description && <p className="conversation-mcp-description">{entry.tool.description}</p>}
            {schemaFields.length ? <div className="conversation-mcp-form">{schemaFields.map(([name, property]) => { const values = getFormValues(key, entry.tool); const value = values[name] ?? (property.type === "boolean" ? false : ""); const required = entry.tool.inputSchema?.required?.includes(name); return <label key={name}>{property.title || name}{required ? " *" : ""}{property.description && <small>{property.description}</small>}{property.enum?.length ? <WorkbenchSelect aria-label={property.title || name} value={String(value)} onChange={(event) => setFormArguments((current) => ({ ...current, [key]: { ...values, [name]: event.target.value } }))}><option value="">请选择</option>{property.enum.map((option) => <option key={String(option)} value={String(option)}>{String(option)}</option>)}</WorkbenchSelect> : property.type === "boolean" ? <WorkbenchCheckbox aria-label={property.title || name}  checked={value === true} onChange={(event) => setFormArguments((current) => ({ ...current, [key]: { ...values, [name]: event.target.checked } }))} /> : property.type === "number" || property.type === "integer" ? <WorkbenchNumber
                aria-label={property.title || name} value={String(value)} step={property.type === "integer" ? 1 : undefined}
                onChange={event => setFormArguments(current => ({ ...current, [key]: { ...values, [name]: event.target.value } }))} />
              : <WorkbenchInput aria-label={property.title || name} value={String(value)}
                onChange={event => setFormArguments(current => ({ ...current, [key]: { ...values, [name]: event.target.value } }))}
                placeholder={property.type === "object" || property.type === "array" ? "JSON" : ""} />}</label>; })}</div> : <label>调用参数（JSON）<WorkbenchTextArea aria-label={`调用参数 ${entry.server.label} ${entry.tool.name}`} value={jsonArguments[key] || "{}"} onChange={(event) => setJsonArguments((current) => ({ ...current, [key]: event.target.value }))} spellCheck={false} /></label>}
            {needsSecondConfirmation && confirming[key] && <div className="conversation-mcp-danger"><ShieldAlert size={14} /><span>这是高风险工具。确认后会向外部服务发送写入或破坏性请求，请再次确认。</span></div>}
            <Flex className="conversation-mcp-confirmation"><span>{risk === "read" ? "只读调用；结果会记录为项目证据。" : "调用前需要确认；参数不会写入项目状态。"}</span>{call?.status === "running" ? <WorkbenchButton type="button" className="conversation-mcp-cancel" onClick={() => cancelTool(key)}><X size={13} />取消调用</WorkbenchButton> : <WorkbenchButton type="button" className="primary-button" onClick={() => { if (needsSecondConfirmation && !confirming[key]) { setConfirming((current) => ({ ...current, [key]: true })); return; } void runTool(entry, key); }}>{needsSecondConfirmation && confirming[key] ? <><ShieldAlert size={14} />再次确认并执行</> : call?.status === "failed" || call?.status === "cancelled" ? <><RotateCcw size={14} />重新调用</> : <><Send size={14} />确认调用</>}</WorkbenchButton>}</Flex>
            {call?.status === "passed" && <div className="conversation-mcp-result passed" role="status"><div><CheckCircle2 size={14} /><strong>调用成功</strong>{call.evidenceId && <small>证据 {call.evidenceId}</small>}</div><pre>{call.message}</pre></div>}
            {call?.status === "failed" && <Alert className="conversation-mcp-result failed" type="error" title={<><div><XCircle size={14} /><strong>调用未完成</strong></div><p>{call.message}</p></>} />}
            {call?.status === "cancelled" && <div className="conversation-mcp-result cancelled" role="status"><div><X size={14} /><strong>调用已取消</strong></div><p>外部请求已终止，项目状态未被修改。可以重新调用。</p></div>}
          </div>
        };
      })}
    />}
  </section>;
}
