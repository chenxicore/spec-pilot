// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createAgentProtocol } from './agent-protocol.mjs';

function fixture(sessionId?: string, writable = false, callbacks: Parameters<typeof createAgentProtocol>[1] = {}) {
  const send = vi.fn(), reply = vi.fn(), commentary = vi.fn(), tool = vi.fn(), complete = vi.fn(), failed = vi.fn();
  const protocol = createAgentProtocol('codex-app-server', { cwd: '/fixture', mode: writable ? 'workspace-write' : 'read-only', prompt: 'FULL_CONTEXT', resumePrompt: 'NEXT_MESSAGE', sessionId, previousTurnId: 'previous_turn', model: 'fixture-model', reasoningEffort: 'medium', ...callbacks, send, reply, commentary, tool, complete, failed });
  const push = (event: object) => protocol.push(JSON.stringify(event) + '\n');
  protocol.start();
  const initialize = () => push({ id: 1, result: { userAgent: 'fixture' } });
  const thread = (id = sessionId || 'thread_1', requestId = 2) => push({ id: requestId, result: { approvalsReviewer: 'user', sandbox: writable ? { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true } : { type: 'readOnly' }, approvalPolicy: writable ? { granular: { sandbox_approval: false, rules: true, mcp_elicitations: false, request_permissions: false, skill_approval: false } } : 'never', thread: { id, turns: [{ id: 'previous_turn', status: 'completed' }] } } });
  const turn = (id = 3) => { push({ id, result: { turn: { id: 'turn_1', status: 'inProgress' } } }); push({ method: 'turn/started', params: { threadId: sessionId || 'thread_1', turn: { id: 'turn_1' } } }); };
  return { protocol, send, reply, commentary, tool, complete, failed, push, initialize, thread, turn };
}
describe('supervisor Codex app-server protocol', () => {
  it('pins readonly policy, streams public deltas, reconciles final items and excludes private payloads', () => {
    const f = fixture(); f.initialize(); f.thread(); f.turn();
    expect(f.send.mock.calls[2][0]).toMatchObject({ method: 'thread/start', params: { sandbox: 'read-only', approvalPolicy: 'never' } });
    expect(f.send.mock.calls[3][0]).toMatchObject({ method: 'turn/start', params: { input: [{ text: 'FULL_CONTEXT' }], model: 'fixture-model', sandboxPolicy: { type: 'readOnly' }, approvalPolicy: 'never' } });
    f.push({ method: 'item/reasoning/textDelta', params: { delta: 'PRIVATE_REASONING' } });
    f.push({ method: 'item/commandExecution/outputDelta', params: { delta: 'PRIVATE_OUTPUT' } });
    f.push({ method: 'item/started', params: { threadId: 'thread_1', turnId: 'turn_1', item: { id: 'tool_1', type: 'commandExecution', command: 'PRIVATE_COMMAND' } } });
    f.push({ method: 'item/agentMessage/delta', params: { threadId: 'thread_1', turnId: 'turn_1', itemId: 'message_1', delta: '你好' } });
    f.push({ method: 'item/completed', params: { threadId: 'thread_1', turnId: 'turn_1', item: { id: 'message_1', type: 'agentMessage', text: '你好，完成。' } } });
    f.push({ method: 'turn/completed', params: { threadId: 'thread_1', turn: { id: 'turn_1', status: 'completed' } } });
    expect(f.reply.mock.calls).toEqual([['你好', true], ['你好，完成。', true]]);
    expect(f.tool.mock.calls).toEqual([['commandExecution', 'running']]);
    expect(f.protocol.finish()).toMatchObject({ stdout: '你好，完成。', sessionId: 'thread_1', protocolError: undefined });
    expect(JSON.stringify([f.reply.mock.calls, f.tool.mock.calls])).not.toContain('PRIVATE');
    expect(f.complete).toHaveBeenCalledOnce();
  });
  it('resumes the same thread using incremental user input with explicit readonly overrides', () => {
    const f = fixture('existing_thread'); f.initialize(); f.thread();
    expect(f.send.mock.calls[2][0]).toMatchObject({ method: 'thread/resume', params: { threadId: 'existing_thread', sandbox: 'read-only' } });
    expect(f.send.mock.calls[3][0]).toMatchObject({ method: 'turn/start', params: { input: [{ text: 'NEXT_MESSAGE' }] } });
    f.protocol.abort();
  });
  it('starts a fresh thread when native history was modified outside this conversation', () => {
    const f = fixture('existing_thread'); f.initialize();
    f.push({ id: 2, result: { sandbox: { type: 'readOnly' }, approvalPolicy: 'never', thread: { id: 'existing_thread', turns: [{ id: 'foreign_turn', status: 'completed' }] } } });
    expect(f.send.mock.calls.at(-1)?.[0].method).toBe('thread/start');
    f.protocol.abort();
  });
  it('fails before inference when the server does not confirm readonly policy', () => {
    const f = fixture(); f.initialize(); f.push({ id: 2, result: { thread: { id: 'thread_1' }, sandbox: { type: 'dangerFullAccess' }, approvalPolicy: 'never' } });
    expect(f.protocol.finish().protocolErrorCode).toBe('AGENT_PERMISSION_REQUIRED');
    expect(f.send.mock.calls.some(([event]) => event.method === 'turn/start')).toBe(false);
  });
  it('replaces a deleted thread before inference with full context', () => {
    const f = fixture('deleted_thread'); f.initialize(); f.push({ id: 2, error: { code: -32600, message: 'thread not found' } });
    expect(f.send.mock.calls[3][0].method).toBe('thread/start');
    f.thread('fresh_thread', 3);
    expect(f.send.mock.calls[4][0]).toMatchObject({ method: 'turn/start', params: { input: [{ text: 'FULL_CONTEXT' }] } });
    f.protocol.abort();
  });
  it.each(['failed', 'interrupted'])('treats %s terminal status as failure even with a public reply', status => {
    const f = fixture(); f.initialize(); f.thread(); f.turn();
    f.push({ method: 'turn/completed', params: { threadId: 'thread_1', turn: { id: 'turn_1', status } } });
    expect(f.failed).toHaveBeenCalledOnce(); expect(f.complete).not.toHaveBeenCalled();
    expect(f.protocol.finish().sessionId).toBeUndefined();
  });
  it.each(['thread', 'turn'])('rejects a foreign %s event', scope => {
    const f = fixture(); f.initialize(); f.thread(); f.turn();
    f.push({ method: 'item/agentMessage/delta', params: { threadId: scope === 'thread' ? 'foreign' : 'thread_1', turnId: scope === 'turn' ? 'foreign' : 'turn_1', itemId: 'm', delta: 'FOREIGN' } });
    expect(f.failed).toHaveBeenCalledOnce(); expect(f.reply).not.toHaveBeenCalled();
  });
  it('rejects mismatched response ids and unsupported host capability requests', () => {
    const wrong = fixture(); wrong.push({ id: 99, result: {} }); expect(wrong.failed).toHaveBeenCalledOnce();
    const f = fixture(); f.initialize(); f.thread(); f.turn();
    f.push({ id: 70, method: 'item/permissions/requestApproval', params: { private: 'PRIVATE' } });
    expect(f.send.mock.calls.at(-1)?.[0]).toMatchObject({ id: 70, error: { code: -32601 } });
    expect(f.protocol.finish()).toMatchObject({ protocolErrorCode: 'AGENT_PERMISSION_REQUIRED' });
  });
  it('interrupts the active turn and ignores late reply events', () => {
    const f = fixture(); f.initialize(); f.thread(); f.turn(); f.protocol.abort();
    expect(f.send.mock.calls.at(-1)?.[0]).toMatchObject({ method: 'turn/interrupt', params: { threadId: 'thread_1', turnId: 'turn_1' } });
    f.push({ method: 'item/agentMessage/delta', params: { threadId: 'thread_1', turnId: 'turn_1', itemId: 'm', delta: 'LATE' } });
    expect(f.reply).not.toHaveBeenCalled(); expect(f.protocol.finish().sessionId).toBeUndefined();
  });
  it('only labels pre-turn missing methods as a compatibility fallback', () => {
    const f = fixture(); f.push({ id: 1, error: { code: -32601, message: 'missing' } });
    expect(f.protocol.finish().protocolErrorCode).toBe('CODEX_APP_SERVER_UNSUPPORTED');
    const active = fixture(); active.initialize(); active.thread(); active.push({ id: 3, error: { code: -32601, message: 'missing' } });
    expect(active.protocol.finish().protocolErrorCode).toBe('AGENT_EXECUTION_FAILED');
  });
  it('rejects incomplete and malformed streams', () => {
    const f = fixture(); f.initialize(); f.thread(); f.turn(); expect(f.protocol.finish().protocolError).toBeTruthy();
    const malformed = fixture(); malformed.protocol.push('not JSON\n'); expect(malformed.failed).toHaveBeenCalledOnce();
  });
});

it('keeps phased public progress separate from the final answer while preserving legacy messages', () => {
  const f = fixture(); f.initialize(); f.thread(); f.turn();
  const item = (id: string, phase: string | undefined, text: string) => f.push({ method: 'item/completed', params: { threadId: 'thread_1', turnId: 'turn_1', item: { id, type: 'agentMessage', phase, text } } });
  item('progress', 'commentary', '正在读取。'.repeat(1800));
  item('partial', 'partial_answer', '阶段答复');
  item('answer', 'final_answer', '最终答复。');
  f.push({ method: 'turn/completed', params: { threadId: 'thread_1', turn: { id: 'turn_1', status: 'completed' } } });
  expect(f.protocol.finish()).toMatchObject({ stdout: '最终答复。', protocolError: undefined });
  expect(f.commentary).toHaveBeenCalledWith('正在读取。'.repeat(1800), true, true);
  const legacy = fixture(); legacy.initialize(); legacy.thread(); legacy.turn();
  legacy.push({ method: 'item/completed', params: { threadId: 'thread_1', turnId: 'turn_1', item: { id: 'legacy', type: 'agentMessage', text: '旧模型回复' } } });
  legacy.push({ method: 'turn/completed', params: { threadId: 'thread_1', turn: { id: 'turn_1', status: 'completed' } } });
  expect(legacy.protocol.finish().stdout).toBe('旧模型回复');
});

it('emits no answer for commentary-only tokens and preserves an actual clear when a late phase arrives', () => {
  const f = fixture(); f.initialize(); f.thread(); f.turn();
  f.push({ method: 'item/started', params: { threadId: 'thread_1', turnId: 'turn_1', item: { id: 'progress', type: 'agentMessage', phase: 'commentary' } } });
  for (const delta of ['正在', '核对', '材料']) f.push({ method: 'item/agentMessage/delta', params: { threadId: 'thread_1', turnId: 'turn_1', itemId: 'progress', delta } });
  expect(f.reply).not.toHaveBeenCalled();
  expect(f.commentary).toHaveBeenLastCalledWith('正在核对材料', true, false);
  f.push({ method: 'item/agentMessage/delta', params: { threadId: 'thread_1', turnId: 'turn_1', itemId: 'legacy', delta: '暂未分类' } });
  f.push({ method: 'item/completed', params: { threadId: 'thread_1', turnId: 'turn_1', item: { id: 'legacy', type: 'agentMessage', phase: 'commentary', text: '暂未分类' } } });
  const final = { method: 'item/completed', params: { threadId: 'thread_1', turnId: 'turn_1', item: { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: '最终答复' } } };
  f.push(final); f.push(final);
  expect(f.reply.mock.calls).toEqual([['暂未分类', true], ['', true], ['最终答复', true]]);
  f.protocol.abort();
});

it("pins workspace-write and delivers steer to the same active turn", () => {
  const f = fixture("existing_thread", true);
  f.initialize(); f.thread(); f.turn();
  expect(f.send.mock.calls[2][0]).toMatchObject({ method: "thread/resume", params: { threadId: "existing_thread", sandbox: "workspace-write" } });
  expect(f.send.mock.calls[3][0]).toMatchObject({ method: "turn/start", params: { sandboxPolicy: { type: "workspaceWrite", writableRoots: [], networkAccess: false, excludeSlashTmp: true } } });
  const ack = vi.fn();
  expect(f.protocol.steer?.("adjust filter", "message_1", ack)).toBe(true);
  expect(f.send.mock.calls.at(-1)?.[0]).toMatchObject({ method: "turn/steer", params: { threadId: "existing_thread", expectedTurnId: "turn_1" } });
  f.push({ id: 4, result: { turnId: "turn_1" } });
  expect(ack).toHaveBeenCalledWith(true);
  f.push({ method: "turn/completed", params: { threadId: "existing_thread", turn: { id: "turn_1", status: "completed" } } });
  expect(f.protocol.finish()).toMatchObject({ sessionId: "existing_thread", turnId: "turn_1" });
});

const interactionParams = { threadId: 'thread_1', turnId: 'turn_1', itemId: 'item_1', command: 'echo hello', cwd: '/fixture' };
it.each(['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'])("reviews %s exactly once, with a decline that lets the turn continue", method => {
  let decide: ((value: boolean) => void) | undefined;
  const f = fixture(undefined, true, { requestApproval: (_call, callback) => { decide = callback; return true; } });
  f.initialize(); f.thread(); f.turn();
  const event = { id: 80, method, params: interactionParams };
  f.push(event); f.push(event); expect(decide).toBeDefined();
  decide!(false); decide!(true); f.push(event);
  expect(f.send.mock.calls.filter(([v]) => v.id === 80)).toEqual([[{ id: 80, result: { decision: 'decline' } }]]);
  expect(f.failed).not.toHaveBeenCalled();
  f.push({ method: 'turn/completed', params: { threadId: 'thread_1', turn: { id: 'turn_1', status: 'completed' } } });
  expect(f.complete).toHaveBeenCalledOnce();
});
it('only accepts one action and keeps permission/network/persistent overlays disabled', () => {
  const cb = vi.fn((_call, respond) => { respond(true); return true; });
  const f = fixture(undefined, true, { requestApproval: cb }); f.initialize(); f.thread(); f.turn();
  f.push({ id: 80, method: 'item/commandExecution/requestApproval', params: interactionParams });
  expect(f.send.mock.calls.at(-1)![0]).toEqual({ id: 80, result: { decision: 'accept' } });
  expect(f.send.mock.calls[2][0].params.approvalPolicy).toEqual({ granular: { sandbox_approval: false, rules: true, mcp_elicitations: false, request_permissions: false, skill_approval: false } });
  for (const [i, overlay] of [{ grantRoot: '/tmp' }, { networkApprovalContext: { host: 'example.com' } }, { additionalPermissions: {} }].entries()) {
    f.push({ id: 90 + i, method: 'item/commandExecution/requestApproval', params: { ...interactionParams, ...overlay } });
    expect(f.send.mock.calls.at(-1)![0].result).toEqual({ decision: 'decline' });
  }
  f.push({ id: 97, method: 'item/commandExecution/requestApproval', params: { ...interactionParams, proposedExecpolicyAmendment: ['echo'] } });
  expect(f.send.mock.calls.at(-1)![0].result).toEqual({ decision: 'accept' });
  expect(cb).toHaveBeenCalledTimes(2); f.protocol.abort();
});
it.each(['read-only', 'foreign-thread', 'foreign-turn'])('denies %s interaction without invoking a host callback', scope => {
  const cb = vi.fn(); const f = fixture(undefined, scope !== 'read-only', { requestApproval: cb }); f.initialize(); f.thread(); f.turn();
  f.push({ id: 80, method: 'item/commandExecution/requestApproval', params: { ...interactionParams, ...(scope === 'foreign-thread' ? { threadId: 'foreign' } : scope === 'foreign-turn' ? { turnId: 'foreign' } : {}) } });
  expect(cb).not.toHaveBeenCalled(); expect(f.send.mock.calls.at(-1)![0]).toEqual({ id: 80, result: { decision: 'decline' } });
  expect(f.failed).toHaveBeenCalledOnce();
});
it('submits structured questions, validates parameters and returns empty answers on interruption', () => {
  const questions = [{ id: 'q1', isSecret: false, header: '格式', question: '如何输出？', options: [{ label: '简短', description: '' }], isOther: true }];
  let answer: ((value?: Record<string, {answers: string[]}>) => void) | undefined;
  const cb = vi.fn((_q, respond) => { answer = respond; return true; });
  const f = fixture(undefined, true, { requestQuestion: cb }); f.initialize(); f.thread(); f.turn();
  f.push({ id: 80, method: 'item/tool/requestUserInput', params: { ...interactionParams, questions } });
  answer!({ q1: { answers: ['简短'] } }); answer!({ q1: { answers: ['重复'] } });
  expect(f.send.mock.calls.filter(([v]) => v.id === 80)).toEqual([[{ id: 80, result: { answers: { q1: { answers: ['简短'] } } } }]]);
  f.push({ id: 81, method: 'item/tool/requestUserInput', params: { ...interactionParams, questions } });
  f.protocol.abort(); expect(f.send.mock.calls.find(([v]) => v.id === 81)![0].result).toEqual({ answers: {} });
  const bad = fixture(undefined, true, { requestQuestion: cb }); bad.initialize(); bad.thread(); bad.turn();
  bad.push({ id: 88, method: 'item/tool/requestUserInput', params: { ...interactionParams, questions: [{ ...questions[0], id: '../bad' }] } });
  expect(bad.failed).toHaveBeenCalledOnce(); expect(cb).toHaveBeenCalledTimes(2);
});
it.each(['\u202e', 'sk-' + 'a'.repeat(40), '-----BEGIN PRIVATE KEY-----'])('never displays unsafe request details: %s', unsafe => {
  const cb = vi.fn(); const f = fixture(undefined, true, { requestApproval: cb }); f.initialize(); f.thread(); f.turn();
  f.push({ id: 80, method: 'item/commandExecution/requestApproval', params: { ...interactionParams, reason: unsafe } });
  expect(cb).not.toHaveBeenCalled(); expect(f.send.mock.calls.at(-1)![0].result).toEqual({ decision: 'decline' }); f.protocol.abort();
});
it('rejects a workspace handshake with an expanded sandbox or a changed policy', () => {
  const f = fixture(undefined, true); f.initialize();
  f.push({ id: 2, result: { sandbox: { type: 'workspaceWrite', networkAccess: true }, approvalPolicy: 'on-request', thread: { id: 'thread_1' } } });
  expect(f.failed).toHaveBeenCalledOnce(); expect(f.send.mock.calls.some(([v]) => v.method === 'turn/start')).toBe(false);
});
