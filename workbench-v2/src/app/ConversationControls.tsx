import { useEffect, useState } from 'react';
import { Button, Dropdown, Modal, Popover, Select, Tabs } from 'antd';
import { Brain, ChevronDown, CornerDownRight, Eye, Gauge, History, Paperclip, Settings2, X } from 'lucide-react';
import type { AgentProfile, Project, ProjectRevision } from '../../../src/domain/project/types';
import type { ConversationInput, ConversationInboxView } from '../../../src/domain/project/conversation-input';
import type { ConversationRun } from '../../../src/domain/project/conversation-run';
import { getSettings } from './api';
import { WorkbenchButton, WorkbenchCheckbox, WorkbenchInput, WorkbenchNumber, WorkbenchSelect, WorkbenchTextArea } from './antd-controls';
import './conversation-controls.css';

const deliveries = [
  { value: 'auto', label: '自动接续', description: '由当前 Agent 选择同轮引导或下一轮接续。' },
  { value: 'steer', label: '立即引导', description: '优先把补充送入当前回合，按 Agent 能力处理。' },
  { value: 'next', label: '下一轮处理', description: '等待当前回合完成，再发送这条消息。' },
  { value: 'restart', label: '停止后接续', description: '停止当前回合，退净后按这条消息继续。' }
] as const;
const efforts = [{ key: '', label: '默认强度' }, { key: 'low', label: '低强度' }, { key: 'medium', label: '中强度' }, { key: 'high', label: '高强度' }];

export function ConversationControls({ project, revisions, input, onChange, onDraft, onRollback, run, inbox, onQueueAction, onResume, onPause }: {
  project: Project; revisions: ProjectRevision[]; input: ConversationInput; onChange(value: ConversationInput): void;
  onDraft(text: string): void; onRollback(runId: string): Promise<void>; run?: ConversationRun;
  inbox?: ConversationInboxView; onQueueAction(id: string, body: { action: 'edit' | 'remove' | 'send-now'; revision: number; message?: string }): Promise<void>;
  onResume(): Promise<void>; onPause?: () => Promise<void>;
}) {
  const [profiles, setProfiles] = useState<AgentProfile[]>([]), [defaultProvider, setDefaultProvider] = useState('');
  const [selected, select] = useState(''), [tab, setTab] = useState('settings'), [optionsOpen, setOptionsOpen] = useState(false);
  const [snippet, setSnippet] = useState('');
  const [path, setPath] = useState(''), [start, setStart] = useState(''), [end, setEnd] = useState('');
  const [editing, setEditing] = useState<{ id: string; revision: number; text: string }>();
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    const abort = new AbortController();
    void getSettings(abort.signal).then(settings => {
      if (!abort.signal.aborted) {
        setProfiles((settings.agentProfiles || []).filter(item => item.enabled));
        setDefaultProvider(settings.defaultProviderId || '');
      }
    }).catch(() => {});
    return () => abort.abort();
  }, [project.id]);
  const change = (patch: Partial<ConversationInput>) => onChange({ ...input, ...patch });
  const choices = revisions.filter(item => item.kind === 'discussion' && item.conversationRun?.id).slice(0, 50);
  const historical = choices.find(item => item.id === selected);
  const act = async (fn: () => Promise<void>) => { if (busy) return; setBusy(true); setError(''); try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : '操作失败，请重试'); } finally { setBusy(false); } };
  const pending = inbox?.items.filter(item => ['queued', 'sending', 'received', 'failed'].includes(item.status)) || [];
  const provider = profiles.find(item => item.id === (input.providerId || project.runtimeConfig?.providerId || defaultProvider));
  const openOptions = (key = 'settings') => { setTab(key); setOptionsOpen(true); };
  const hasReferences = (input.attachments?.length || 0) >= 6;
  const shortEffort = input.effort ? ({ low: '低', medium: '中', high: '高' })[input.effort] : '默认';
  const delivery = deliveries.find(item => item.value === (input.delivery || 'auto'))!;
  const usage = run?.usage;
  const cachePercent = usage?.cachedInputTokens !== undefined && usage.inputTokens > 0 ? (usage.cachedInputTokens / usage.inputTokens * 100).toFixed(1) : undefined;
  const usageDetails = <div className="conversation-usage-detail" aria-label="本轮用量详情">
    <strong>本轮用量</strong>
    {usage && <><span>输入 <b>{usage.inputTokens.toLocaleString()}</b> · 输出 <b>{usage.outputTokens.toLocaleString()}</b> tokens</span>
      <span>{usage.cachedInputTokens !== undefined ? `缓存读入 ${usage.cachedInputTokens.toLocaleString()}${cachePercent ? `（${cachePercent}%）` : ''}` : '缓存未回报'}</span>
      {usage.cacheWriteInputTokens !== undefined && <span>缓存写入 {usage.cacheWriteInputTokens.toLocaleString()}</span>}
      {usage.contextWindow && <span>上下文窗口 {usage.contextWindow.toLocaleString()}</span>}
      <small>供应商回报的 token 用量，不等同费用。</small></>}
    {run?.context && <span>上下文估算 {run.context.estimatedTokens.toLocaleString()} tokens · {Math.round(run.context.chars / run.context.budget * 100)}% 压力（非账单）</span>}
  </div>;

  return <div aria-label="会话控制" className="conversation-controls">
    <div className="conversation-control-bar">
      {project.nativeWorkspace && <>
        <Dropdown autoFocus trigger={['click']} placement="topLeft" menu={{ selectable: true, selectedKeys: [input.providerId || ''], items: [
          { key: '', label: '跟随项目配置' }, ...profiles.map(item => ({ key: item.id, label: item.name }))
        ], onClick: ({ key }) => change({ providerId: key || undefined, model: undefined }) }}>
          <Button type="text" htmlType="button" className="conversation-control-chip conversation-provider" aria-label="本条 Agent" title={input.providerId ? provider?.name || input.providerId : `跟随项目配置${provider ? ` · ${provider.name}` : ''}`}>
            <span>{provider?.name || input.providerId || '项目 Agent'}</span><ChevronDown size={12} aria-hidden="true" />
          </Button>
        </Dropdown>
        <Dropdown autoFocus trigger={['click']} placement="topLeft" menu={{ selectable: true, selectedKeys: [input.effort || ''], items: efforts, onClick: ({ key }) => change({ effort: key as ConversationInput['effort'] || undefined }) }}>
          <Button type="text" htmlType="button" className="conversation-control-chip" aria-label="本条思考强度"><Brain size={14} aria-hidden="true" /><span className="conversation-effort-label">{efforts.find(item => item.key === (input.effort || ''))!.label}</span><span className="conversation-effort-short">{shortEffort}</span><ChevronDown size={12} aria-hidden="true" /></Button>
        </Dropdown>
        <Button type="text" htmlType="button" className="conversation-control-chip" role="switch" aria-checked={input.readOnly || false} aria-label="仅分析" data-active={input.readOnly || undefined} title="仅分析，不修改文件" onClick={() => change({ readOnly: !input.readOnly })}><Eye size={14} aria-hidden="true" /><span>仅分析</span></Button>
      </>}
      {(!project.nativeWorkspace || input.delivery && input.delivery !== 'auto') && <Button type="text" htmlType="button" className="conversation-control-chip" aria-label="更改发送方式" onClick={() => openOptions()}><CornerDownRight size={14} aria-hidden="true" />{delivery.label}</Button>}
      <Button type="text" htmlType="button" className="conversation-control-chip conversation-options-trigger" aria-label="本条消息选项" title="发送设置、引用与历史" aria-haspopup="dialog" aria-expanded={optionsOpen} onClick={() => openOptions()}><Settings2 size={15} aria-hidden="true" /></Button>
      {(usage || run?.context) && <Popover trigger="click" placement="topRight" content={usageDetails} classNames={{ root: 'conversation-usage-popover' }}>
        <Button type="text" htmlType="button" className="conversation-control-chip conversation-usage-trigger" aria-label="查看本轮用量"><Gauge size={13} aria-hidden="true" /><span>{usage ? cachePercent !== undefined ? `缓存 ${cachePercent}%` : usage.cachedInputTokens === 0 ? '缓存 0' : '用量' : `上下文 ${Math.round(run!.context!.chars / run!.context!.budget * 100)}%`}</span></Button>
      </Popover>}
    </div>
    {!!input.attachments?.length && <div className="conversation-bound-references" aria-label="本条绑定引用">{input.attachments.map((a, i) => <span className="conversation-reference-tag" key={i}><Paperclip size={12} aria-hidden="true" /><span>{a.kind === 'material' ? project.materials.find(m => m.id === a.id)?.name || a.id : a.kind === 'workspace' ? `${a.path}:${a.startLine || 1}–${a.endLine || '末尾'}` : a.kind === 'snippet' ? a.label : '历史回复'}</span><button type="button" aria-label={`移除引用 ${i + 1}`} onClick={() => change({ attachments: input.attachments!.filter((_, index) => index !== i) })}><X size={12} aria-hidden="true" /></button></span>)}</div>}
    {input.freshContext && !input.forkFromRunId && <p className="conversation-control-notice" role="status">下条使用新上下文 <button type="button" onClick={() => change({ freshContext: undefined })}>取消</button></p>}
    {input.forkFromRunId && <p className="conversation-control-notice" role="status">下一条从所选历史处分支；共享当前文件和最新项目记忆，不另建工作树。<button type="button" onClick={() => change({ forkFromRunId: undefined })}>取消分支</button></p>}
    {!!pending.length && <section className="conversation-pending" aria-label="待发送的追问">
      <div className="conversation-pending-heading"><span role="status">{inbox?.paused ? '追问已暂停' : '服务端已保存'} · {pending.length} 条</span><small>刷新后继续保留</small></div>
      <ol>{pending.map(item => <li key={item.id}>
        <div className="conversation-pending-message"><span>{item.message}</span><small>{({ queued: '等待处理', sending: '正在确认送达', received: '已接收，等待读入', failed: '投递未确认', read: '已读入', started: '已开始独立回合', canceled: '已移除' })[item.status]}</small></div>
        {item.error && <span role="alert">{item.error}</span>}
        <div className="conversation-pending-actions">{item.status === 'queued' && item.prepared !== false && !item.operation && <><WorkbenchButton type="button" className="text-button" disabled={busy} onClick={() => setEditing({ id: item.id, revision: item.revision, text: item.message })}>编辑</WorkbenchButton><WorkbenchButton type="button" className="text-button" disabled={busy} onClick={() => void act(() => onQueueAction(item.id, { action: 'send-now', revision: item.revision }))}>现在发送</WorkbenchButton></>}
        {['queued', 'failed'].includes(item.status) && <WorkbenchButton type="button" className="text-button" disabled={busy} onClick={() => void act(() => onQueueAction(item.id, { action: 'remove', revision: item.revision }))}>移除</WorkbenchButton>}</div>
      </li>)}</ol>
      {!inbox?.paused && onPause && <WorkbenchButton type="button" className="text-button" disabled={busy} onClick={() => void act(onPause)}>暂停待发消息</WorkbenchButton>}
      {inbox?.paused && <WorkbenchButton type="button" disabled={busy} onClick={() => void act(onResume)}>继续发送追问</WorkbenchButton>}
    </section>}
    {editing && <div className="conversation-queue-editor"><WorkbenchTextArea aria-label="编辑待发消息" maxLength={2000} value={editing.text} onChange={e => setEditing({ ...editing, text: e.target.value })} /><div className="conversation-control-actions"><WorkbenchButton type="button" disabled={busy || !editing.text.trim()} onClick={() => void act(async () => { await onQueueAction(editing.id, { action: 'edit', revision: editing.revision, message: editing.text }); setEditing(undefined); })}>保存追问</WorkbenchButton><WorkbenchButton type="button" className="text-button" onClick={() => setEditing(undefined)}>取消编辑</WorkbenchButton></div></div>}
    {error && <p className="conversation-control-error" role="alert">{error}</p>}

    <Modal open={optionsOpen} title="本条消息选项" onCancel={() => setOptionsOpen(false)} footer={null} width={560} centered destroyOnHidden closable={{ 'aria-label': '关闭本条消息选项' }} classNames={{ container: 'conversation-options-dialog' }}>
      <div onKeyDown={event => { if (event.key === 'Enter') event.stopPropagation(); }} onSubmit={event => { event.preventDefault(); event.stopPropagation(); }}>
        <Tabs activeKey={tab} onChange={setTab} items={[
          { key: 'settings', label: '发送设置', children: <div className="conversation-option-fields">
            <div className="conversation-option-field"><span>发送方式</span><WorkbenchSelect aria-label="发送方式" value={input.delivery || 'auto'} onChange={e => change({ delivery: e.target.value as ConversationInput['delivery'] })}>{deliveries.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</WorkbenchSelect></div>
            <p className="conversation-option-help">{delivery.description}</p>
            {project.nativeWorkspace && <><label>本条模型<WorkbenchInput aria-label="本条模型" value={input.model || ''} maxLength={120} placeholder="留空跟随 Agent 配置" onChange={e => change({ model: e.target.value || undefined })} /></label>
              <WorkbenchCheckbox checked={input.freshContext || false} onChange={e => change({ freshContext: e.target.checked })}>下条使用新上下文</WorkbenchCheckbox><p className="conversation-option-help">保留当前文件和项目记忆，不延续旧线程。</p></>}
            <p className="conversation-option-help">配置和附件从下一轮完整生效；需立即切换时，选择“停止后接续”。</p>
          </div> },
          ...(project.nativeWorkspace ? [
            { key: 'references', label: <span className="conversation-tab-label"><Paperclip size={14} aria-hidden="true" />引用资料</span>, children: <div className="conversation-option-fields">
              <div className="conversation-option-field"><span>项目资料</span><Select mode="multiple" aria-label="绑定项目资料" placeholder={project.materials.length ? '选择项目资料' : '暂无项目资料'} value={(input.attachments || []).filter(a => a.kind === 'material').map(a => a.id)} options={project.materials.filter(m => m.id).map(m => ({ value: m.id, label: m.name || m.label }))} maxCount={Math.max(0, 6 - (input.attachments || []).filter(a => a.kind !== 'material').length)} onChange={(ids: string[]) => change({ attachments: [...(input.attachments || []).filter(a => a.kind !== 'material'), ...ids.map(id => ({ kind: 'material' as const, id, version: project.materials.find(m => m.id === id)?.version || 1 }))].slice(0, 6) })} virtual={false} /></div>
              <label>工作区文件<WorkbenchInput aria-label="引用文件路径" value={path} maxLength={1000} placeholder="src/example.ts" onChange={e => setPath(e.target.value)} /></label>
              <div className="conversation-file-range"><label>起行<WorkbenchNumber aria-label="引用起行" min={1} value={start} onChange={e => setStart(e.target.value)} /></label><label>止行<WorkbenchNumber aria-label="引用止行" min={1} value={end} onChange={e => setEnd(e.target.value)} /></label><WorkbenchButton type="button" disabled={!path.trim() || hasReferences} onClick={() => { change({ attachments: [...input.attachments || [], { kind: 'workspace', path, ...(start ? { startLine: Number(start) } : {}), ...(end ? { endLine: Number(end) } : {}) }] }); setPath(''); }}>绑定引用</WorkbenchButton></div>
              <label>代码或终端片段<WorkbenchTextArea aria-label="本条代码或终端片段" value={snippet} maxLength={12000} rows={3} onChange={e => setSnippet(e.target.value)} placeholder="粘贴内容，仅作为本条消息的参考" /></label>
              <div className="conversation-control-actions"><WorkbenchButton type="button" disabled={!snippet.trim() || hasReferences} onClick={() => { change({ attachments: [...input.attachments || [], { kind: 'snippet', label: '粘贴片段', content: snippet }] }); setSnippet(''); }}>绑定片段</WorkbenchButton><small>{input.attachments?.length || 0} / 6 个引用</small></div>
            </div> },
            { key: 'history', label: <span className="conversation-tab-label"><History size={14} aria-hidden="true" />历史操作</span>, children: <div className="conversation-option-fields">
              <div className="conversation-option-field"><span>历史回合</span><WorkbenchSelect aria-label="历史回合" value={selected} onChange={e => select(e.target.value)}><option value="">选择已完成回合</option>{choices.map(item => <option key={item.id} value={item.id}>{item.request.slice(0, 60)}</option>)}</WorkbenchSelect></div>
              {!choices.length && <p className="conversation-option-help">完成对话后，可在这里引用回复、重发或创建分支。</p>}
              {historical && <><p className="conversation-history-preview">{historical.request}</p><div className="conversation-control-actions">
                <WorkbenchButton type="button" onClick={() => { onDraft(historical.request); setOptionsOpen(false); }}>编辑并重发</WorkbenchButton>
                <WorkbenchButton type="button" onClick={() => { change({ forkFromRunId: historical.conversationRun!.id, freshContext: true }); onDraft(historical.request); setOptionsOpen(false); }}>从此处分支</WorkbenchButton>
                <WorkbenchButton type="button" disabled={hasReferences} onClick={() => change({ attachments: [...input.attachments || [], { kind: 'message', runId: historical.conversationRun!.id! }] })}>引用此回复</WorkbenchButton>
                {historical.workspaceTurn?.files.length ? <WorkbenchButton type="button" className="danger text-button" disabled={busy} onClick={() => { if (window.confirm('撤回该轮文件改动？后续文件有变化时会拒绝撤回；此操作不删除对话。')) void act(() => onRollback(historical.conversationRun!.id!)); }}>撤回该轮文件</WorkbenchButton> : null}
              </div></>}
            </div> }
          ] : [])
        ]} />
      </div>
    </Modal>
  </div>;
}
