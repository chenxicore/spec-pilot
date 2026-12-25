import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConversationInboxView, ConversationInput } from '../../../src/domain/project/conversation-input';
import { getConversationInbox, postConversationInbox, changeConversationInbox, controlConversationInbox } from './api';
const identityStorage = 'specpilot:pending-conversation-identities:v1';
type PendingIdentity = { projectId: string; digest: string; requestId: string };
function pendingIdentities(): PendingIdentity[] {
  try { const value: unknown = JSON.parse(sessionStorage.getItem(identityStorage) || '[]');
    return Array.isArray(value) ? value.filter((item): item is PendingIdentity => item && typeof item.projectId === 'string' && item.projectId.length < 200 && /^[a-f0-9]{64}$/.test(item.digest) && /^[a-f0-9-]{36}$/i.test(item.requestId)).slice(-100) : [];
  } catch { return []; }
}
function retainIdentity(value: PendingIdentity, remove = false) {
  try { const entries = pendingIdentities().filter(item => item.requestId !== value.requestId); sessionStorage.setItem(identityStorage, JSON.stringify((remove ? entries : [...entries, value]).slice(-100))); } catch { /* Browser storage is optional; draft and server queue stay visible. */ }
}
/** Browser subscriptions never own delivery. Accepted messages drain server-side. */
export function useDurableConversation(projectId?: string) {
  const [views, setViews] = useState<Record<string, ConversationInboxView>>({});
  const [error, setError] = useState('');
  const retries = useRef(new Map<string, string>());
  const restored = useRef(pendingIdentities());
  const active = useRef(projectId); active.current = projectId;
  const refresh = useCallback(async (id: string, signal?: AbortSignal) => {
    const view = await getConversationInbox(id, signal);
    if (!Array.isArray(view.items) || typeof view.paused !== 'boolean') throw new Error('会话队列协议未就绪，请刷新服务后重试');
    if (!signal?.aborted) setViews(current => ({ ...current, [id]: view }));
  }, []);
  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try { await refresh(projectId, controller.signal); if (!controller.signal.aborted) setError(''); }
      catch { if (!controller.signal.aborted) setError('待发队列暂未连接，正在重连；未确认消息请保留草稿'); }
      finally { if (!controller.signal.aborted) timer = setTimeout(poll, 700); }
    };
    void poll(); return () => { controller.abort(); clearTimeout(timer); };
  }, [projectId, refresh]);
  const enqueue = async (id: string, message: string, input: ConversationInput, submissionKey?: number) => {
    const key = JSON.stringify([id, message, input, submissionKey]);
    const digest = crypto.subtle ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([id, message, input])))), value => value.toString(16).padStart(2, '0')).join('') : undefined;
    const prior = digest && restored.current.find(item => item.projectId === id && item.digest === digest);
    const requestId = retries.current.get(key) || (prior ? prior.requestId : crypto.randomUUID()); retries.current.set(key, requestId);
    restored.current = restored.current.filter(item => item.requestId !== requestId);
    const identity = digest ? { projectId: id, digest, requestId } : undefined;
    if (identity) retainIdentity(identity);
    else setError('浏览器缺少持久请求校验，消息确认前请保留草稿');
    const result = await postConversationInbox(id, message, input, requestId);
    retries.current.delete(key);
    if (identity) retainIdentity(identity, true);
    setViews(current => ({ ...current, [id]: { ...current[id], paused: current[id]?.paused || false, items: [...(current[id]?.items || []).filter(item => item.id !== result.item.id), result.item] } }));
    void refresh(id).catch(() => { if (active.current === id) setError('消息已保存；状态正在重连'); });
    return result;
  };
  const mutate = async (id: string, itemId: string, body: Parameters<typeof changeConversationInbox>[2]) => { await changeConversationInbox(id, itemId, body); await refresh(id); };
  const pause = async (id: string, paused: boolean, stopActive = false) => { await controlConversationInbox(id, paused, stopActive); await refresh(id); };
  return { view: projectId ? views[projectId] : undefined, error, enqueue, mutate, pause, refresh };
}
