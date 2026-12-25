import { changeControl } from '../test/controls';
import { webcrypto, randomUUID } from 'node:crypto';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { ConversationControls } from './ConversationControls';
import { WorkspaceToolApproval } from './WorkspaceToolApproval';
import { useDurableConversation } from './use-durable-conversation';
import type { Project, ProjectRevision } from '../../../src/domain/project/types';
import type { ConversationInput, ConversationInboxView } from '../../../src/domain/project/conversation-input';
const project = { id: 'p', nativeWorkspace: true, materials: [{ id: 'guide', name: 'guide.md', version: 1 }] } as Project;
const revision = { id: 'conversation_history', kind: 'discussion', request: '原来的要求', conversationRun: { id: 'history' }, workspaceTurn: { files: [{ path: 'a.txt' }] } } as ProjectRevision;
afterEach(() => { sessionStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
it('edits queue messages without replacing the composer draft and exposes history fork/quote/resend/rollback separately', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ agentProfiles: [] })));
  const onDraft = vi.fn(), onRollback = vi.fn().mockResolvedValue(undefined), action = vi.fn().mockResolvedValue(undefined);
  const inbox = { paused: true, items: [{ id: 'queued', projectId: 'p', message: '已保存的追问', input: {}, status: 'queued', revision: 2, createdAt: new Date().toISOString() }] } as ConversationInboxView;
  function Form() { const [input, change] = useState<ConversationInput>({}); return <><textarea aria-label="原草稿" defaultValue="保留正在输入的内容" /><ConversationControls project={project} revisions={[revision]} input={input} onChange={change} onDraft={onDraft} onRollback={onRollback} inbox={inbox} onQueueAction={action} onResume={vi.fn()} /></>; }
  render(<Form />);
  fireEvent.click(screen.getByRole('button', { name: /^编辑$/ })); fireEvent.change(screen.getByLabelText('编辑待发消息'), { target: { value: '修订后的追问' } }); fireEvent.click(screen.getByRole('button', { name: '保存追问' }));
  await waitFor(() => expect(action).toHaveBeenCalledWith('queued', { action: 'edit', revision: 2, message: '修订后的追问' }));
  expect(screen.getByLabelText('原草稿')).toHaveValue('保留正在输入的内容');
  const history = async () => { fireEvent.click(screen.getByRole('button', { name: '本条消息选项' })); fireEvent.click(await screen.findByRole('tab', { name: '历史操作' })); changeControl(screen.getByLabelText('历史回合'), { target: { value: revision.id } }); };
  await history();
  fireEvent.click(screen.getByRole('button', { name: '编辑并重发' })); expect(onDraft).toHaveBeenCalledWith('原来的要求');
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument()); await history();
  fireEvent.click(screen.getByRole('button', { name: '从此处分支' })); expect(screen.getByText(/下一条从所选历史处分支/)).toHaveTextContent('共享当前文件');
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument()); await history();
  fireEvent.click(screen.getByRole('button', { name: '引用此回复' })); expect(screen.getByLabelText('本条绑定引用')).toHaveTextContent('历史回复');
  vi.spyOn(window, 'confirm').mockReturnValue(false); fireEvent.click(screen.getByRole('button', { name: '撤回该轮文件' })); expect(onRollback).not.toHaveBeenCalled();
  vi.mocked(window.confirm).mockReturnValue(true); fireEvent.click(screen.getByRole('button', { name: '撤回该轮文件' })); await waitFor(() => expect(onRollback).toHaveBeenCalledWith('history'));
});
it('binds file regions and per-message controls without changing global settings', async () => {
  const fetcher = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => Response.json({ agentProfiles: [{ id: 'claude', name: 'Claude', enabled: true }] })); vi.stubGlobal('fetch', fetcher);
  const changed = vi.fn();
  render(<ConversationControls project={project} revisions={[]} input={{}} onChange={changed} onDraft={vi.fn()} onRollback={vi.fn()} onQueueAction={vi.fn()} onResume={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: '本条消息选项' }));
  changeControl(screen.getByLabelText('发送方式'), { target: { value: 'next' } }); expect(changed).toHaveBeenLastCalledWith({ delivery: 'next' });
  fireEvent.click(screen.getByRole('button', { name: '关闭本条消息选项' })); await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  fireEvent.click(screen.getByRole('button', { name: '本条 Agent' })); fireEvent.click(await screen.findByRole('menuitem', { name: 'Claude' })); expect(changed).toHaveBeenLastCalledWith({ providerId: 'claude', model: undefined });
  fireEvent.click(screen.getByRole('button', { name: '本条思考强度' })); fireEvent.click(await screen.findByRole('menuitem', { name: '高强度' })); expect(changed).toHaveBeenLastCalledWith({ effort: 'high' });
  fireEvent.click(screen.getByRole('button', { name: '本条消息选项' })); fireEvent.click(await screen.findByRole('tab', { name: '引用资料' }));
  fireEvent.change(screen.getByLabelText('引用文件路径'), { target: { value: 'src/a.ts' } }); fireEvent.change(screen.getByLabelText('引用起行'), { target: { value: '3' } }); fireEvent.change(screen.getByLabelText('引用止行'), { target: { value: '9' } }); fireEvent.click(screen.getByRole('button', { name: '绑定引用' }));
  expect(changed).toHaveBeenLastCalledWith({ attachments: [{ kind: 'workspace', path: 'src/a.ts', startLine: 3, endLine: 9 }] });
  expect(fetcher.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'PUT')).toBe(false);
});
it('submits multiselect question arrays through the existing approval endpoint with no approved boolean', async () => {
  const submitted: any[] = []; const question = { id: crypto.randomUUID(), kind: 'question', deadline: Date.now() + 60000, questions: [{ id: 'q0', header: '选择', question: '选两个', multiSelect: true, isOther: true, options: [{ label: 'A', description: '甲' }, { label: 'B', description: '乙' }] }] };
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => { if (init?.method === 'POST') { submitted.push(JSON.parse(init.body)); return Response.json({ ok: true }); } return Response.json({ approval: question }); }));
  render(<WorkspaceToolApproval runId="r" />);
  fireEvent.click(await screen.findByLabelText('A：甲')); fireEvent.click(screen.getByLabelText('B：乙')); fireEvent.click(screen.getByRole('button', { name: '提交回答' }));
  await waitFor(() => expect(submitted).toHaveLength(1)); expect(submitted[0]).toMatchObject({ kind: 'question', answers: { q0: { answers: ['A', 'B'] } } }); expect(submitted[0]).not.toHaveProperty('approved');
});
it('recovers a server-saved queue after remount and retries a lost save ACK with its exact identity', async () => {
  const posts: any[] = []; const saved: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
    if (init?.method === 'POST') { const body = JSON.parse(init.body); posts.push(body); if (!saved.length) saved.push({ id: body.clientRequestId, projectId: 'p', message: body.message, input: body.input, status: 'queued', revision: 1 }); if (posts.length === 1) throw new TypeError('lost ACK'); return Response.json({ item: saved[0] }); }
    return Response.json({ paused: true, items: saved });
  }));
  function Form() { const queue = useDurableConversation('p'); const [error, setError] = useState(''); return <><button onClick={() => void queue.enqueue('p', '追问', {}).catch(e => setError(e.message))}>发送</button><output>{error}</output><ul>{queue.view?.items.map(item => <li key={item.id}>{item.message}</li>)}</ul></>; }
  const first = render(<Form />); fireEvent.click(screen.getByRole('button', { name: '发送' })); await screen.findByText('lost ACK');
  fireEvent.click(screen.getByRole('button', { name: '发送' })); await waitFor(() => expect(posts).toHaveLength(2)); expect(posts[0].clientRequestId).toBe(posts[1].clientRequestId);
  first.unmount(); render(<Form />); expect(await screen.findByText('追问')).toBeInTheDocument();
});

it('retains only hashed pending identities across a lost ACK and page remount', async () => {
  vi.stubGlobal('crypto', { randomUUID, subtle: webcrypto.subtle });
  const posts: any[] = []; let fail = true;
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
    if (init?.method === 'POST') { const body = JSON.parse(init.body); posts.push(body); if (fail) throw new TypeError('lost ACK'); return Response.json({ item: { id: body.clientRequestId, message: body.message, input: body.input, status: 'queued', revision: 1 } }); }
    return Response.json({ paused: true, items: [] });
  }));
  function Form() { const queue = useDurableConversation('p'); return <button onClick={() => void queue.enqueue('p', 'private body marker', {}).catch(() => {})}>保存</button>; }
  const first = render(<Form />); fireEvent.click(screen.getByRole('button', { name: '保存' })); await waitFor(() => expect(posts).toHaveLength(1));
  expect(sessionStorage.getItem('specpilot:pending-conversation-identities:v1')).not.toContain('private body marker');
  first.unmount(); fail = false; render(<Form />); fireEvent.click(screen.getByRole('button', { name: '保存' })); await waitFor(() => expect(posts).toHaveLength(2)); expect(posts[0].clientRequestId).toBe(posts[1].clientRequestId);
});

it.each([
  [{ inputTokens: 1000, outputTokens: 20, cachedInputTokens: 840, cacheWriteInputTokens: 10 }, '缓存读入 840（84.0%）', '缓存写入 10'],
  [{ inputTokens: 1000, outputTokens: 20, cachedInputTokens: 0 }, '缓存读入 0（0.0%）', null],
  [{ inputTokens: 1000, outputTokens: 20 }, '缓存未回报', null],
  [{ inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 }, '缓存读入 0', null],
] as const)('shows reported cache usage distinctly from unknown without inventing hits: %j', async (usage, expected, write) => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ agentProfiles: [] })));
  const { container } = render(<ConversationControls project={project} revisions={[]} input={{}} onChange={vi.fn()} onDraft={vi.fn()} onRollback={vi.fn()} onQueueAction={vi.fn()} onResume={vi.fn()} run={{ usage } as any} />);
  await act(async () => {});
  fireEvent.click(screen.getByRole('button', { name: '查看本轮用量' }));
  await screen.findByLabelText('本轮用量详情');
  expect(document.body).toHaveTextContent(expected); if (write) expect(document.body).toHaveTextContent(write);
  expect(container.textContent).not.toMatch(/NaN|Infinity/);
});

it('keeps idle controls quiet and uses one compact toolbar without raw selects or unknown-usage boilerplate', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ defaultProviderId: 'codex', agentProfiles: [{ id: 'codex', name: 'Codex', enabled: true }] })));
  const changed = vi.fn();
  const { container } = render(<ConversationControls project={project} revisions={[]} input={{}} onChange={changed} onDraft={vi.fn()} onRollback={vi.fn()} onQueueAction={vi.fn()} onResume={vi.fn()} run={{ providerId: 'codex', startedAt: 1, tools: [] }} />);
  expect(await screen.findByRole('button', { name: '本条 Agent' })).toHaveAttribute('title', expect.stringContaining('跟随项目配置'));
  await waitFor(() => expect(screen.getByRole('button', { name: '本条 Agent' })).toHaveTextContent('Codex'));
  expect(container.querySelector('select')).toBeNull(); expect(container.querySelector('details')).toBeNull();
  expect(container).not.toHaveTextContent('尚未回报用量');
  expect(screen.queryByRole('button', { name: '查看本轮用量' })).not.toBeInTheDocument();
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('switch', { name: '仅分析' })); expect(changed).toHaveBeenLastCalledWith({ readOnly: true });
});

it('preserves reference drafts across tabs and dismissal and restores the options trigger focus', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ agentProfiles: [] })));
  render(<ConversationControls project={project} revisions={[]} input={{}} onChange={vi.fn()} onDraft={vi.fn()} onRollback={vi.fn()} onQueueAction={vi.fn()} onResume={vi.fn()} />);
  const trigger = screen.getByRole('button', { name: '本条消息选项' }); trigger.focus(); fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole('tab', { name: '引用资料' })); fireEvent.change(screen.getByLabelText('引用文件路径'), { target: { value: 'src/draft.ts' } });
  fireEvent.click(screen.getByRole('tab', { name: '发送设置' })); fireEvent.click(screen.getByRole('tab', { name: '引用资料' })); expect(screen.getByLabelText('引用文件路径')).toHaveValue('src/draft.ts');
  fireEvent.click(screen.getByRole('button', { name: '关闭本条消息选项' })); await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await waitFor(() => expect(trigger).toHaveFocus());
  fireEvent.click(trigger);fireEvent.click(await screen.findByRole('tab', { name: '引用资料' })); expect(screen.getByLabelText('引用文件路径')).toHaveValue('src/draft.ts');
});

it('keeps pending questions, queued edits and Stop outside the options dialog', async () => {
  const { ProjectMessageComposer } = await import('./ProjectDiscussion');
  const stop = vi.fn(), queueAction = vi.fn();
  const q = { id: crypto.randomUUID(), kind: 'question', deadline: Date.now() + 60000, questions: [{ id: 'q', header: '格式', question: '回复用什么格式？', isOther: false, options: [{ label: '简短', description: '概述' }] }] };
  vi.stubGlobal('fetch', vi.fn(async url => Response.json(String(url).endsWith('/approval') ? { approval: q } : { agentProfiles: [] })));
  const inbox = { paused: true, items: [{ id: 'queue', message: '待发补充', status: 'queued', revision: 3 }] } as ConversationInboxView;
  render(<ProjectMessageComposer value="正在输入的草稿" onChange={vi.fn()} busy={false} pending pendingMessage="任务" error="" onSend={vi.fn()} onSteer={vi.fn()} onStop={stop}
    run={{ id: 'pending', providerId: 'codex', startedAt: 1, tools: [] }}
    controls={<ConversationControls project={project} revisions={[]} input={{}} onChange={vi.fn()} onDraft={vi.fn()} onRollback={vi.fn()} onQueueAction={queueAction} onResume={vi.fn()} inbox={inbox} />} />);
  expect(await screen.findByText('Agent 需要你的回复')).toBeVisible();
  expect(screen.getByRole('button', { name: '提交回答' })).toBeVisible();
  expect(screen.getByLabelText('待发送的追问')).toHaveTextContent('待发补充');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '停止本轮回复' })); expect(stop).toHaveBeenCalledOnce();
  expect(screen.getByLabelText('继续修改项目')).toHaveValue('正在输入的草稿');
});
