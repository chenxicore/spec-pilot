import { Tabs, Flex } from "antd";
import { confirmWorkbenchAction, WorkbenchButton, WorkbenchCheckbox, WorkbenchDisclosure, WorkbenchInput, WorkbenchSelect, WorkbenchTextArea, WorkbenchEmpty } from "./antd-controls";
import { Check, ChevronDown, Copy, Plus, PlugZap, Save, Sparkles, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { McpServerConfig, SkillApplicability, WorkflowSkillDetail, WorkflowSkillSummary } from "../../../src/domain/project/types";
import { cloneWorkflowSkill, createWorkflowSkill, deleteWorkflowSkill, getMcpServers, getWorkflowSkill, getWorkflowSkills, saveMcpServers, setWorkflowSkillEnabled, testMcpServer, updateWorkflowSkill } from "./api";

type Tab = "skills" | "mcp";
type CapabilityLibraryMode = Tab | "both";
const emptySkill = { name: "", description: "", body: "", applicability: { stages: ["implementation"], capabilities: [] } as SkillApplicability };
const emptyMcp = (): McpServerConfig => ({ id: `mcp-${Date.now().toString(36)}`, label: "", transport: "stdio", enabled: true, command: "", args: [] });

export function CapabilityLibrary({ initialTab = "skills", mode = "both" }: { initialTab?: Tab; mode?: CapabilityLibraryMode }) {
  const [tab, setTab] = useState<Tab>(initialTab);
  useEffect(() => { setTab(initialTab); }, [initialTab]);
  const activeTab = mode === "both" ? tab : mode;
  return <section className="capability-library">
    {mode === "both" && <Tabs className="capability-tabs" activeKey={tab}
      items={[
        { key: "skills", label: <><Sparkles size={15} />技能</> },
        { key: "mcp", label: <><PlugZap size={15} />MCP 服务</> }
      ]}
      onChange={key => setTab(key === "mcp" ? "mcp" : "skills")} />}
    {activeTab === "skills" ? <SkillsManager /> : <McpManager />}
  </section>;
}

function SkillsManager() {
  const [skills, setSkills] = useState<WorkflowSkillSummary[]>([]);
  const [kind, setKind] = useState<"all" | "stage" | "specialist">("specialist");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [detail, setDetail] = useState<WorkflowSkillDetail | null>(null);
  const [draft, setDraft] = useState(emptySkill);
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  async function refresh() { const result = await getWorkflowSkills(); setSkills(result.skills); }
  useEffect(() => { void refresh().catch((error) => setStatus(error instanceof Error ? error.message : "技能读取失败")); }, []);
  async function open(skill: WorkflowSkillSummary) { setExpanded(skill.id); try { const next = await getWorkflowSkill(skill.id); setDetail(next); setDraft({ applicability: next.applicability || { stages: [], capabilities: [] }, name: next.name, description: next.description, body: next.body.replace(/^---[\s\S]*?---\s*/, "") }); } catch (error) { setStatus(error instanceof Error ? error.message : "技能读取失败"); } }
  async function save() { if (!draft.name.trim() || !draft.body.trim() || !draft.applicability.stages.length) { setStatus("请填写名称、技能正文并选择适用阶段"); return; } setSaving(true); try { const next = creating ? await createWorkflowSkill(draft) : await updateWorkflowSkill(detail!.id, draft); setDetail(next); setCreating(false); setStatus(`已保存「${next.name}」v${next.version}`); await refresh(); } catch (error) { setStatus(error instanceof Error ? error.message : "技能保存失败"); } finally { setSaving(false); } }
  async function toggle(skill: WorkflowSkillSummary) { try { await setWorkflowSkillEnabled(skill.id, !(skill.enabled ?? true)); setSkills((current) => current.map((item) => item.id === skill.id ? { ...item, enabled: !(skill.enabled ?? true) } : item)); } catch (error) { setStatus(error instanceof Error ? error.message : "技能状态保存失败"); } }
  async function clone(skill: WorkflowSkillSummary) { try { const next = await cloneWorkflowSkill(skill.id); await refresh(); await open(next); setStatus(`已复制为「${next.name}」`); } catch (error) { setStatus(error instanceof Error ? error.message : "技能复制失败"); } }
  async function remove(skill: WorkflowSkillSummary) { if (!await confirmWorkbenchAction(`删除「${skill.name}」？`)) return; try { await deleteWorkflowSkill(skill.id); setExpanded(null); setDetail(null); await refresh(); setStatus("技能已删除"); } catch (error) { setStatus(error instanceof Error ? error.message : "技能删除失败"); } }
  return <div className="capability-manager"><Flex className="capability-manager-head"><div><strong>技能库</strong><small>写代码时始终应用安全规则。专项与自定义技能在原生会话中按需读取，在旧阶段流程中按任务自动选择。</small></div><WorkbenchButton type="button" className="primary-button" onClick={() => { setCreating(true); setExpanded("new"); setDetail(null); setDraft(emptySkill); }}><Plus size={14} />新建技能</WorkbenchButton></Flex>{status && <p className="settings-note" role="status">{status}</p>}<div className="capability-tabs" role="group" aria-label="技能分类">{([["specialist", "专项技能"], ["stage", "流程技能"], ["all", "全部"]] as const).map(([id, label]) => <WorkbenchButton type="button" key={id} className={kind === id ? "active" : ""} aria-pressed={kind === id} onClick={() => setKind(id)}>{label}</WorkbenchButton>)}</div><div className="capability-rows">{skills.filter((skill) => kind === "all" || skill.kind === kind).map((skill) => <div className={`capability-row ${expanded === skill.id ? "expanded" : ""}`} key={skill.id}><Flex className="capability-row-head"><WorkbenchButton type="button" className="capability-row-toggle" onClick={() => expanded === skill.id ? setExpanded(null) : void open(skill)}><Sparkles size={15} /><span><strong>{skill.name}</strong><small>{skill.description || "未填写描述"} · v{skill.version}{skill.kind === "specialist" && !skill.requiredForCoding && !skill.applicability ? " · 待设置适用范围" : ""}</small></span><em>{skill.kind === "stage" ? "流程技能" : "专项技能"} · {skill.source === "built-in" ? "官方" : "我的"}</em><ChevronDown size={15} /></WorkbenchButton><Flex className="capability-row-actions">{skill.requiredForCoding ? <span className="settings-readonly-badge">编码时必用</span> : skill.source === "built-in" ? <span className="settings-readonly-badge">核心能力</span> : <WorkbenchCheckbox className="capability-toggle" checked={skill.enabled ?? true} onChange={() => void toggle(skill)} ><span>{skill.enabled === false ? "停用" : "启用"}</span></WorkbenchCheckbox>}{skill.source === "built-in" ? <WorkbenchButton type="button" className="text-button" onClick={() => void clone(skill)}><Copy size={13} />复制为我的技能</WorkbenchButton> : <WorkbenchButton type="button" className="icon-button" aria-label={`删除 ${skill.name}`} onClick={() => void remove(skill)}><Trash2 size={14} /></WorkbenchButton>}</Flex></Flex>{expanded === skill.id && detail && <SkillEditor draft={draft} setDraft={setDraft} readOnly={!detail.editable} requiredForCoding={detail.requiredForCoding} saving={saving} onSave={() => void save()} onClose={() => setExpanded(null)} />}</div>)}{creating && <div className="capability-row expanded"><SkillEditor draft={draft} setDraft={setDraft} readOnly={false} saving={saving} onSave={() => void save()} onClose={() => { setCreating(false); setExpanded(null); }} /></div>}{skills.length === 0 && !creating && <WorkbenchEmpty className="capability-empty" description={<>还没有发现技能。</>} />}</div></div>;
}

function SkillEditor({ draft, setDraft, readOnly, requiredForCoding, saving, onSave, onClose }: { draft: typeof emptySkill; setDraft: (draft: typeof emptySkill) => void; readOnly: boolean; requiredForCoding?: boolean; saving: boolean; onSave: () => void; onClose: () => void }) {
  return <div className="capability-editor"><label>名称<WorkbenchInput value={draft.name} readOnly={readOnly} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label><label>说明<WorkbenchInput value={draft.description} readOnly={readOnly} onChange={(event) => setDraft({ ...draft, description: event.target.value })} /></label>{requiredForCoding ? <p>适用于原生工作区写代码、项目实现、原型生成与修复、设计预览生成。</p> : <SkillScopeEditor value={draft.applicability} readOnly={readOnly} onChange={(applicability) => setDraft({ ...draft, applicability })} />}<label>SKILL.md 正文<WorkbenchTextArea value={draft.body} readOnly={readOnly} rows={12} onChange={(event) => setDraft({ ...draft, body: event.target.value })} /></label><Flex className="capability-editor-actions"><WorkbenchButton type="button" className="text-button" onClick={onClose}><X size={13} />关闭</WorkbenchButton>{!readOnly && <WorkbenchButton type="button" className="primary-button" disabled={saving} onClick={onSave}><Save size={13} />{saving ? "保存中…" : "保存技能"}</WorkbenchButton>}</Flex></div>;
}

function SkillScopeEditor({ value, readOnly, onChange }: { value: SkillApplicability; readOnly: boolean; onChange: (value: SkillApplicability) => void }) {
  const stages: Array<[SkillApplicability["stages"][number], string]> = [["discovery", "理解"], ["planning", "方案"], ["prototype", "原型"], ["implementation", "实现"], ["verification", "验证"], ["repair", "修复"], ["handoff", "交付"]];
  const capabilities: Array<[SkillApplicability["capabilities"][number], string]> = [["ui", "界面"], ["library", "引擎 / SDK"], ["http-api", "HTTP 接口"], ["cli", "命令行"], ["worker", "后台任务"]];
  return <div className="skill-scope-editor">
    <fieldset disabled={readOnly}><legend>适用阶段（至少一项）</legend>{stages.map(([id, label]) => <WorkbenchCheckbox key={id} checked={value.stages.includes(id)} onChange={(event) => onChange({ ...value, stages: event.target.checked ? [...value.stages, id] : value.stages.filter((item) => item !== id) })} >{label}</WorkbenchCheckbox>)}</fieldset>
    <fieldset disabled={readOnly}><legend>适用项目能力（不选表示通用）</legend>{capabilities.map(([id, label]) => <WorkbenchCheckbox key={id} checked={value.capabilities.includes(id)} onChange={(event) => onChange({ ...value, capabilities: event.target.checked ? [...value.capabilities, id] : value.capabilities.filter((item) => item !== id) })} >{label}</WorkbenchCheckbox>)}</fieldset>
    {!value.stages.length && <small>尚未设置适用范围，本技能暂不自动加载。</small>}
  </div>;
}

function McpManager() {
  const [servers, setServers] = useState<McpServerConfig[]>([]);
  const [openMcpIds, setOpenMcpIds] = useState<Set<string>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  useEffect(() => { void getMcpServers().then((result) => setServers(result.servers)).catch((error) => setStatus(error instanceof Error ? error.message : "MCP 配置读取失败")); }, []);
  function update(id: string, patch: Partial<McpServerConfig>) {
    setServers((current) => current.map((server) => server.id === id ? { ...server, ...patch } : server));
    if (patch.id && patch.id !== id) setOpenMcpIds((current) => { if (!current.has(id)) return current; const next = new Set(current); next.delete(id); next.add(patch.id!); return next; });
  }
  function addServer() { const server = emptyMcp(); setServers((current) => [...current, server]); setOpenMcpIds((current) => new Set(current).add(server.id)); }
  function setMcpOpen(id: string, open: boolean) { setOpenMcpIds((current) => { const next = new Set(current); if (open) next.add(id); else next.delete(id); return next; }); }
  async function save() { setSaving(true); try { await saveMcpServers(servers); setStatus("MCP 配置已保存"); } catch (error) { setStatus(error instanceof Error ? error.message : "MCP 配置保存失败"); } finally { setSaving(false); } }
  async function test(server: McpServerConfig) {
    setTestingId(server.id); setStatus("正在执行 MCP initialize 与 tools/list…");
    try {
      await saveMcpServers(servers);
      const result = await testMcpServer(server.id);
      setServers((current) => current.map((item) => item.id === server.id ? result.server : item));
      setStatus(result.server.test?.status === "passed" ? `连接测试通过，发现 ${result.server.test.tools?.length || 0} 个工具` : `连接测试失败：${result.server.test?.error || "未知错误"}`);
    } catch (error) { setStatus(error instanceof Error ? error.message : "MCP 连接测试失败"); } finally { setTestingId(null); }
  }
  return <div className="capability-manager"><Flex className="capability-manager-head"><div><strong>MCP 服务</strong><small>接入外部工具与数据源，补充项目所需能力。测试连接后，在项目对话的「工具」中选择使用；每次调用由你确认，并保留结果。</small></div><WorkbenchButton type="button" className="primary-button" onClick={addServer}><Plus size={14} />添加服务</WorkbenchButton></Flex>{status && <p className="settings-note" role="status">{status}</p>}<p className="settings-note">连接测试通过表示服务可用。这里的配置不会自动同步到 Codex、Claude 等本地 CLI；CLI 自带工具由其自身配置管理。</p><div className="mcp-rows">{servers.map((server) => <article className="mcp-row" key={server.id}><Flex className="mcp-row-head"><div><strong>{server.label || server.id}</strong><small>{server.transport} · {server.enabled ? "已启用配置" : "已停用配置"}</small></div><span className={`mcp-test-status ${server.test?.status || "untested"}`}>{server.test?.status === "passed" ? `已通过 · ${server.test.tools?.length || 0} 个工具` : server.test?.status === "failed" ? "测试失败" : "未测试"}</span><WorkbenchCheckbox className="capability-toggle" checked={server.enabled} onChange={(event) => update(server.id, { enabled: event.target.checked, test: undefined })} ><span>{server.enabled ? "启用" : "停用"}</span></WorkbenchCheckbox><WorkbenchButton type="button" className="icon-button" aria-label={`删除 ${server.label || server.id}`} onClick={() => setServers((current) => current.filter((item) => item.id !== server.id))}><Trash2 size={14} /></WorkbenchButton></Flex><WorkbenchDisclosure className="mcp-config-disclosure" open={openMcpIds.has(server.id)} onToggle={(event) => setMcpOpen(server.id, event.currentTarget.open)} summary={<><span><strong>连接配置</strong><small>{server.transport === "stdio" ? `${server.command || "未填写命令"}${server.args?.length ? ` · ${server.args.join(" ")}` : ""}` : server.url || "未填写服务地址"}</small></span><em>编辑</em></>}><div className="mcp-fields"><label>ID<WorkbenchInput value={server.id} onChange={(event) => update(server.id, { id: event.target.value, test: undefined })} /></label><label>名称<WorkbenchInput value={server.label} onChange={(event) => update(server.id, { label: event.target.value, test: undefined })} /></label><label>传输<WorkbenchSelect value={server.transport} onChange={(event) => update(server.id, { transport: event.target.value as McpServerConfig["transport"], test: undefined })}><option value="stdio">stdio</option><option value="sse">SSE</option><option value="http">HTTP</option></WorkbenchSelect></label>{server.transport === "stdio" ? <><label className="mcp-field-wide">命令<WorkbenchInput value={server.command || ""} placeholder="例如：npx" onChange={(event) => update(server.id, { command: event.target.value, test: undefined })} /></label><label className="mcp-field-wide">参数<WorkbenchInput value={(server.args || []).join(" ")} placeholder="例如：-y @modelcontextprotocol/server-filesystem" onChange={(event) => update(server.id, { args: event.target.value.split(/\s+/).filter(Boolean), test: undefined })} /></label></> : <label className="mcp-field-wide">服务 URL<WorkbenchInput value={server.url || ""} placeholder="https://example.com/mcp" onChange={(event) => update(server.id, { url: event.target.value, test: undefined })} /></label>}</div></WorkbenchDisclosure><Flex className="mcp-row-footer">{server.test?.status === "passed" && <><span>{server.test.serverName || "MCP 服务"}{server.test.protocolVersion ? ` · ${server.test.protocolVersion}` : ""}</span><span className="mcp-tools-summary">工具：{server.test.tools?.map((tool) => tool.name).join("、") || "无"}</span></>}{server.test?.status === "failed" && <span className="mcp-error">{server.test.error}</span>}<WorkbenchButton type="button" className="text-button" disabled={testingId === server.id || !server.label.trim()} onClick={() => void test(server)}><PlugZap size={13} />{testingId === server.id ? "测试中…" : "测试连接"}</WorkbenchButton></Flex></article>)}{servers.length === 0 && <WorkbenchEmpty className="capability-empty capability-mcp-empty" description={<><span className="capability-empty-icon" aria-hidden="true"><PlugZap size={24} /></span><strong>连接你的第一个工具服务</strong><p>支持本地 stdio 和远程 HTTP / SSE。添加后测试连接，即可发现可用工具。</p><span>可选配置 · 不影响日常项目生成</span></>} />}</div>{servers.length > 0 && <Flex className="capability-footer"><span>{status || `${servers.filter((server) => server.enabled).length} 个连接配置已启用`}</span><WorkbenchButton type="button" className="primary-button" disabled={saving} onClick={() => void save()}><Check size={14} />{saving ? "保存中…" : "保存连接配置"}</WorkbenchButton></Flex>}</div>;
}
