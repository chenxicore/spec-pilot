import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { api, isAdmin, native, refreshSession, setSession, type AuthSession } from '../src/index';
import { subscribe } from '../src/events';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { HostDelivery, Webhooks } from '../src/host';
import { Decision, Conversation } from '../src/conversation';

const session: AuthSession = {
  mode: 'remote', scope: 'operator', deviceId: 'phone', csrfToken: 'in-memory',
  capabilities: { nativePreview: false, localActions: false, nativePicker: false },
};

test('remote session scopes, write-only CSRF header and HTTP error status', async t => {
  const seen: [string, string | null][] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    seen.push([init.method!, new Headers(init.headers).get('X-SpecPilot-CSRF')]);
    return url.endsWith('error') ? Response.json({ error: 'expired' }, { status: 401 }) : Response.json({});
  });
  setSession(session);
  t.after(() => setSession());
  assert(!isAdmin() && !native('nativePicker') && !native());
  for (const method of ['GET', 'HEAD', 'POST', 'DELETE']) await api('test', undefined, method);
  setSession({ ...session, scope: 'admin' });
  assert(isAdmin() && !native('nativePreview'));
  setSession();
  await assert.rejects(api('error', {}), { status: 401 });
  assert.deepEqual(seen, [['GET', null], ['HEAD', null], ['POST', 'in-memory'], ['DELETE', 'in-memory'], ['POST', null]]);
});

test('remote SSE: ping extends watchdog, foreground sync recovers CLOSED, 401 stops subscriptions', async t => {
  const streams: Stream[] = [];
  class Stream extends EventTarget {
    static CLOSED = 2;
    readyState = 1;
    onerror?: () => void;
    constructor(readonly url: string) { super(); streams.push(this); }
    close() { this.readyState = Stream.CLOSED; }
  }
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible', documentElement: { lang: 'zh-CN' } });
  const win = new EventTarget();
  const globals = { document: doc, window: win, EventSource: Stream };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let snapshots = 0, expired = 0, revoked = false;
  t.mock.method(globalThis, 'fetch', async () => revoked ? Response.json({}, { status: 401 }) : Response.json({ seq: ++snapshots }));
  const stop = subscribe(() => {}, () => {}, () => {}, () => expired++);
  await tick();
  t.mock.timers.tick(30000);
  streams[0].dispatchEvent(new Event('ping'));
  t.mock.timers.tick(10000);
  assert.equal(streams[0].readyState, 1);
  t.mock.timers.tick(25001);
  await tick();
  assert.equal(streams[0].readyState, Stream.CLOSED);
  assert.equal(streams[1].url, '/api/events?after=2');
  doc.dispatchEvent(new Event('visibilitychange'));
  await tick();
  assert.equal(snapshots, 3);
  streams[1].close();
  win.dispatchEvent(new Event('pageshow'));
  await tick();
  assert.equal(streams[2].url, '/api/events?after=4');
  revoked = true;
  streams[2].onerror!();
  await tick();
  assert.equal(expired, 1);
  assert.equal(streams[2].readyState, Stream.CLOSED);
  stop();
  t.mock.timers.tick(40000);
  assert.equal(streams.length, 3);
});

test('foreground rotates the in-memory CSRF value without replaying writes', async t => {
  setSession(session);
  t.after(() => setSession());
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(url);
    if (url === '/api/auth/me') return Response.json({ ...session, csrfToken: 'after-restart' });
    assert.equal(new Headers(init.headers).get('X-SpecPilot-CSRF'), 'after-restart');
    return Response.json({});
  });
  await refreshSession();
  await api('auth/logout', {});
  assert.deepEqual(calls, ['/api/auth/me', '/api/auth/logout']);
});

test('operator can approve, decline, answer and skip without admin or native privileges', t => {
  setSession(session);
  t.after(() => setSession());
  const common = { id: 'pending', deadline: Date.now() + 120000 };
  const approval = renderToStaticMarkup(createElement(Decision, {
    item: { ...common, kind: 'approval', detail: 'Edit file' }, act: () => {},
  }));
  const question = renderToStaticMarkup(createElement(Decision, {
    item: { ...common, kind: 'question', questions: [{
      id: 'choice', header: '格式', question: '请选择输出格式', isOther: true,
      options: [{ label: '简短', description: '摘要' }],
    }] }, act: () => {},
  }));
  assert.match(approval, /Edit file.*拒绝.*允许一次/);
  assert.match(question, /请选择输出格式.*简短.*跳过.*提交回答/);
  assert(!isAdmin() && !native());
});

test('remote proof and preview stay separate from admin webhook management', t => {
  setSession(session);
  t.after(() => setSession());
  const render = (tree?: string) => renderToStaticMarkup(createElement(HostDelivery, {
    space: 's', graph: 'g', node: 'n', tree,
  }));
  assert.match(render(), /安全预览.*浏览器验收/);
  assert.doesNotMatch(render('tree'), /安全预览/);
  assert.equal(renderToStaticMarkup(createElement(Webhooks)), '');
  setSession({ ...session, scope: 'admin' });
  assert.match(renderToStaticMarkup(createElement(Webhooks)), /Webhook 通知/);
});

test('desktop bearer reconnect keeps native actions off and rejects transport changes', async t => {
  const bearer = { ...session, csrfToken: null, capabilities: {
    localActions: true, nativePicker: true, nativePreview: true,
  } };
  setSession(bearer);
  t.after(() => setSession());
  let next: AuthSession = bearer;
  t.mock.method(globalThis, 'fetch', async () => Response.json(next));
  await refreshSession();
  assert(!native() && !native('nativePreview') && !native('nativePicker') && !isAdmin());
  next = session;
  await assert.rejects(refreshSession(), { status: 401 });
});

test('only admins can enter the inline editor for a user turn', t => {
  t.after(() => setSession());
  const render = (editing?: string) => renderToStaticMarkup(createElement(Conversation, {
    turn: { id: 'n', graphId: 'g', provider: 'codex', status: 'done', prompt: 'Hello', reply: 'World',
      detail: '{"batch":"n"}', tools: '[]', pending: null, usage: null, error: null },
    actions: { editing, edit() {}, retry() {}, async resend() {}, disabled: false },
    act() {},
  }));
  setSession(session);
  assert.doesNotMatch(render('n'), /编辑|inlineEdit/);
  setSession({ ...session, scope: 'admin' });
  assert.match(render(), /编辑/);
  assert.match(render('n'), /inlineEdit.*textarea.*Hello.*保存并重新发送/);
});
