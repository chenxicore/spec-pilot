import { randomUUID, createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ConversationInboxItem, ConversationInboxView, ConversationInput } from '../domain/project/conversation-input';
import { ProjectServiceError } from '../services/projectServiceHelpers';
import { interactionSafe } from './process/workspace-interaction.mjs';
const idPattern = /^[a-f0-9-]{36}$/i;
const live = (item: ConversationInboxItem) => ['queued', 'sending', 'received', 'failed'].includes(item.status);
export type InboxPorts = {
  current(): boolean;
  secrets(projectId: string): readonly string[];
  active(projectId: string): { id: string; ready: boolean; append: boolean; providerId?: string; model?: string; effort?: string; readOnly?: boolean } | undefined;
  terminal(runId: string): boolean;
  latest?(projectId: string): string | undefined;
  read(runId: string, id: string): boolean;
  available?(projectId: string): boolean;
  prepare?(item: ConversationInboxItem): Promise<void>;
  deliver(item: ConversationInboxItem): Promise<string>;
};
/** Bounded durable user intent. The existing run coordinator is still the only
 * inference scheduler and workspace lifecycle owner. No browser is needed to drain. */
export class ConversationInbox {
  private busy = new Set<string>();
  private records = new Map<string, ConversationInboxItem>();
  constructor(readonly root: string, private readonly ports: InboxPorts) { mkdirSync(root, { recursive: true, mode: 0o700 }); if (!lstatSync(root).isDirectory() || lstatSync(root).isSymbolicLink()) throw new Error('Invalid inbox root'); for (const name of readdirSync(root)) if (/^[a-f0-9-]{36}\.json$/i.test(name)) this.get(name.slice(0, -5)); }
  private file(id: string) { if (!idPattern.test(id)) throw new ProjectServiceError('INVALID_DISCUSSION', '消息标识有误'); return join(this.root, id + '.json'); }
  private atomic(path: string, value: unknown) {
    const temp = path + '.' + randomUUID() + '.tmp'; writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' }); renameSync(temp, path);
  }
  get(id: string): ConversationInboxItem | undefined {
    try { const p = this.file(id), st = lstatSync(p); if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > 128 * 1024) return;
      const item = JSON.parse(readFileSync(p, 'utf8')); if (item.id === id && typeof item.projectId === 'string' && Array.isArray(item.input?.attachments || [])) { this.records.set(id, item); return item; }
    } catch { return; }
  }
  private all() { return [...this.records.values()].sort((a, b) => (a.priority ?? Date.parse(a.createdAt)) - (b.priority ?? Date.parse(b.createdAt)) || a.id.localeCompare(b.id)); }
  private control(projectId: string) { return join(this.root, 'project-' + createHash('sha256').update(projectId).digest('hex') + '.json'); }
  paused(projectId: string) { try { return JSON.parse(readFileSync(this.control(projectId), 'utf8')).paused === true; } catch { return false; } }
  private assert() { if (!this.ports.current()) throw new ProjectServiceError('AGENT_OWNER_CHANGED', '执行状态已由新 Bridge 接替'); }
  private save(item: ConversationInboxItem) { this.assert(); this.atomic(this.file(item.id), item); this.records.set(item.id, item); return item; }
  hasPending(projectId: string) { return this.all().some(item => item.projectId === projectId && live(item)); }
  view(projectId: string): ConversationInboxView {
    const secrets = this.ports.secrets(projectId);
    return { latestRunId: this.ports.latest?.(projectId) || this.all().filter(item => item.projectId === projectId && item.runId).at(-1)?.runId, paused: this.paused(projectId), activeRunId: this.ports.active(projectId)?.id,
      items: this.all().filter(item => item.projectId === projectId).slice(-100).filter(item => live(item) || Date.now() - Date.parse(item.createdAt) < 10 * 60_000)
        .map(item => interactionSafe(item, secrets, 128 * 1024) ? item : { ...item, message: '[凭据内容已隐藏]', input: {}, error: undefined }) };
  }
  enqueue(projectId: string, message: string, input: ConversationInput, id: string = randomUUID(), deferPreparation = false) {
    this.assert(); const secrets = this.ports.secrets(projectId);
    if (!message.trim() || message.length > 2000 || !interactionSafe({ message, input }, secrets, 32 * 1024)) throw new ProjectServiceError('INVALID_DISCUSSION', '消息含敏感内容或超过长度限制');
    const existing = this.get(id);
    if (existing) { if (existing.projectId !== projectId || existing.message !== message.trim() || JSON.stringify(existing.input) !== JSON.stringify(input)) throw new ProjectServiceError('DISCUSSION_REQUEST_CONFLICT', '同一请求标识的内容已变化'); return existing; }
    const items = this.all().filter(item => item.projectId === projectId);
    if (items.filter(live).length >= 20) throw new ProjectServiceError('DISCUSSION_REQUEST_CONFLICT', '最多保留 20 条待处理消息');
    const created = items.reduce((latest, item) => Math.max(latest, Date.parse(item.createdAt) + 1), Date.now());
    return this.save({ id, projectId, message: message.trim(), input, prepared: !deferPreparation, status: 'queued', revision: 1, createdAt: new Date(created).toISOString() });
  }
  edit(projectId: string, id: string, revision: number, message: string, input?: ConversationInput) {
    this.assert(); const item = this.get(id);
    if (!item || item.projectId !== projectId || item.status !== 'queued' || item.prepared === false || item.operation || item.revision !== revision) throw new ProjectServiceError('DISCUSSION_REQUEST_CONFLICT', '消息已变化或开始投递，请刷新后操作');
    if (!message.trim() || message.length > 2000 || !interactionSafe({ message, input }, this.ports.secrets(projectId))) throw new ProjectServiceError('INVALID_DISCUSSION', '消息内容有误');
    return this.save({ ...item, message: message.trim(), input: input || item.input, revision: revision + 1 });
  }
  async prepare(id: string) {
    this.assert(); const item = this.get(id);
    if (!item || item.prepared !== false || item.status === 'canceled') return;
    try {
      await this.ports.prepare?.(item); this.assert();
      const current = this.get(id)!;
      if (current.prepared === false && current.status !== 'canceled') this.save({ ...current, prepared: true, status: 'queued', error: undefined });
    } catch (error) {
      if (!this.ports.current()) throw error;
      const current = this.get(id)!;
      if (current.status !== 'canceled') this.save({ ...current, status: 'failed', error: '引用尚未保存，请核对资料后重试' });
      this.pause(item.projectId, true); throw error;
    }
  }
  promote(projectId: string, id: string, revision: number) {
    this.assert(); const item = this.get(id);
    if (!item || item.projectId !== projectId || item.status !== 'queued' || item.prepared === false || item.operation || item.revision !== revision) throw new ProjectServiceError('DISCUSSION_REQUEST_CONFLICT', '消息已变化或开始投递');
    const first = this.all().find(candidate => candidate.projectId === projectId && live(candidate));
    return this.save({ ...item, input: { ...item.input, delivery: 'steer' }, priority: (first?.priority ?? Date.parse(first?.createdAt || item.createdAt)) - 1, revision: revision + 1 });
  }
  remove(projectId: string, id: string, revision: number) {
    this.assert(); const item = this.get(id);
    if (!item || item.projectId !== projectId || !['queued', 'failed'].includes(item.status) || item.revision !== revision) throw new ProjectServiceError('DISCUSSION_REQUEST_CONFLICT', '消息已开始投递或已变化');
    return this.save({ ...item, status: 'canceled', revision: revision + 1 });
  }
  pause(projectId: string, paused: boolean) {
    this.assert(); this.atomic(this.control(projectId), { paused });
    if (!paused) for (const item of this.all()) if (item.projectId === projectId && item.status === 'failed') this.save({ ...item, status: 'queued', error: undefined });
  }
  async tick() {
    if (!this.ports.current()) return;
    const projects = new Set(this.all().filter(live).map(item => item.projectId));
    await Promise.all([...projects].map(projectId => this.drain(projectId)));
  }
  private async drain(projectId: string) {
    if (this.busy.has(projectId) || this.paused(projectId) || this.ports.available?.(projectId) === false) return;
    const item = this.all().find(item => item.projectId === projectId && live(item));
    if (!item || item.status === 'failed') return;
    this.busy.add(projectId);
    try {
      if (item.prepared === false) { await this.prepare(item.id); return; }
      if (item.operation === 'steer' && item.targetRunId && this.ports.read(item.targetRunId, item.id)) { this.save({ ...item, status: 'read', runId: item.targetRunId }); return; }
      if (item.status === 'received') {
        if (item.runId && this.ports.read(item.runId, item.id)) this.save({ ...item, status: 'read' });
        else if (item.runId && this.ports.terminal(item.runId)) this.save({ ...item, status: 'queued', operation: 'restart', targetRunId: item.runId || item.targetRunId, runId: undefined });
        return;
      }
      if (item.operation === 'steer' && item.targetRunId && this.ports.terminal(item.targetRunId)) {
        if (this.ports.read(item.targetRunId, item.id)) this.save({ ...item, status: 'read', runId: item.targetRunId });
        else this.save({ ...item, status: 'queued', operation: 'restart', targetRunId: item.runId || item.targetRunId, runId: undefined });
        return;
      }
      const active = this.ports.active(projectId);
      let operation = item.operation;
      if (operation === 'start' && active && active.id !== item.runId) return;
      if (!operation) {
        if (active && !active.ready) return;
        const configurationChanges = active && (item.input.providerId && item.input.providerId !== active.providerId || item.input.model && item.input.model !== active.model || item.input.effort && item.input.effort !== active.effort || item.input.readOnly !== undefined && item.input.readOnly !== Boolean(active.readOnly));
        if (active && item.input.delivery !== 'restart' && (item.input.delivery === 'next' || item.input.freshContext || item.input.forkFromRunId || configurationChanges || item.input.attachments?.length)) return;
        if (active) operation = item.input.delivery === 'restart' ? 'restart' : active.append ? 'steer' : 'restart';
        else operation = 'start';
      }
      const pending = this.save({ ...item, operation, targetRunId: item.targetRunId || active?.id, status: 'sending' });
      const runId = await this.ports.deliver(pending);
      this.assert();
      // Starting a durable run is not proof that its model has read the input.
      this.save({ ...pending, status: operation === 'steer' ? 'received' : 'started', runId });
      // Stop may land during a POST or a CLI ACK. The coordinator cancels the
      // returned run through its own lifecycle; later items stay held on disk.
    } catch (error) {
      if (!this.ports.current()) return;
      const current = this.get(item.id)!;
      if (current.operation === 'steer' && current.targetRunId && this.ports.read(current.targetRunId, current.id)) { this.save({ ...current, status: 'read', runId: current.targetRunId }); return; }
      this.save({ ...current, status: 'failed', error: '投递未确认，请重试同一消息' });
      this.pause(projectId, true);
    } finally { this.busy.delete(projectId); }
  }
}
