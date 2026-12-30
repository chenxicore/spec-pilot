import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Conversation, shortSession } from '../src/conversation';
import { Prose } from '../src/results';

test('Markdown tables keep native alignment, controls and plain inline code', () => {
  const html = renderToStaticMarkup(createElement(Prose, {
    text: '| Name | Status | Count |\n| --- | :---: | ---: |\n| `const` | **Ready** | 12 |',
  }));
  assert.match(html, /class="tableBlock"/);
  assert.match(html, /class="tableScroll"><table>/);
  assert.match(html, /<th>Name<\/th>/);
  assert.match(html, /<th style="text-align:center">Status<\/th>/);
  assert.match(html, /<td style="text-align:right">12<\/td>/);
  assert.match(html, /<td><code>const<\/code><\/td>/);
  assert.match(html, /aria-label="复制表格"/);
  assert.match(html, /aria-label="放大查看"/);
  assert.doesNotMatch(html, /<dialog/);
});

test('Markdown highlights fenced code only and keeps links, images and raw HTML inert', () => {
  const html = renderToStaticMarkup(createElement(Prose, {
    text: [
      '`return true` [docs](https://example.org) ![logo](https://example.org/logo.png)',
      '<img src="https://example.org/image"><script>alert(1)</script>',
      '```ts', 'const ok = true;', '```',
    ].join('\n\n'),
  }));
  assert.match(html, /<code>return true<\/code>/);
  assert.match(html, /<span>docs<\/span> <span>logo<\/span>/);
  assert.doesNotMatch(html, /<(?:a|img|script|link)\b/i);
  assert.match(html, /class="codeTitle"><span>ts<\/span>/);
  assert.match(html, /<pre><code>\s*<b>const<\/b> ok = <b>true<\/b>;/);
});

test('native session tag never renders a path, credential or full UUID', () => {
  assert.equal(shortSession('ae739bc2-879d-4eb5-b7ac-fe733b04c202'), 'ae739bc2');
  for (const id of [
    undefined,
    null,
    '',
    '/tmp/profile',
    'C:\\Users\\session',
    'sk-' + 'x'.repeat(40),
    'ghp_' + 'a'.repeat(36),
    'a'.repeat(64),
    'user:password@localhost',
  ])
    assert.equal(shortSession(id), '');
});
test('approval, tools, sanitized Markdown and actual cached zero', () => {
  const markup = renderToStaticMarkup(
    createElement(Conversation, {
      act: () => {},
      turn: {
        id: '1',
        graphId: 'x',
        provider: 'codex',
        status: 'running',
        prompt: 'hello',
        reply: '**done** <script>alert(1)</script>',
        tools: '["write"]',
        pending: JSON.stringify({ id: 'p', kind: 'approval', detail: 'command' }),
        usage: '{"inputTokens":5,"outputTokens":1,"cachedInputTokens":0}',
        error: null,
      },
    }),
  );
  for (const text of ['<strong>done</strong>', '允许一次', 'stepRows', 'write'])
    assert.ok(markup.includes(text));
  assert.ok(!markup.includes('<script>'));
});

import { subscribe } from '../src/events';
import type { State } from '../src/index';
import { setImmediate as tick } from 'node:timers/promises';
test('SSE patches streaming turns without pulling /state; terminal and reconnect reconcile', async (c) => {
  let state: State = { workspaces: [], graphs: [], nodes: [], artifacts: [], seq: 0 };
  let count = 0;
  const old = globalThis.EventSource;
  let source: EventSource;
  class Stream {
    constructor() {
      source = this as unknown as EventSource;
    }
    close() {}
  }
  globalThis.EventSource = Stream as unknown as typeof EventSource;
  c.after(() => {
    globalThis.EventSource = old;
  });
  c.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, '/api/state');
    count++;
    return Response.json({ ...state, seq: count === 1 ? 0 : 412 });
  });
  const stop = subscribe(
    (update) => {
      state = update(state);
    },
    () => {},
    (msg) => assert.equal(msg, ''),
  );
  c.after(stop);
  await tick();
  source!.onopen!(new Event('open'));
  const send = (seq: number, type: string, data: object = {}) =>
    source.onmessage!(
      new MessageEvent('message', {
        lastEventId: String(seq),
        data: JSON.stringify({ id: 'n', graphId: 'g', type, ...data }),
      }),
    );
  send(1, 'running', {
    graph: { id: 'g' },
    node: { id: 'n', graphId: 'g', status: 'running', reply: '', tools: '[]' },
  });
  for (let i = 2; i <= 101; i++) send(i, 'delta', { text: 'x' });
  send(101, 'delta', { text: 'duplicate' });
  send(102, 'tool', { text: 'edit' });
  send(103, 'progress', { text: 'now' });
  send(104, 'pending', { pending: { id: 'p' } });
  await tick();
  assert.equal(state.nodes[0].reply, 'x'.repeat(100));
  assert.deepEqual(JSON.parse(state.nodes[0].tools), ['edit', 'now']);
  assert.equal(state.nodes[0].pending, '{"id":"p"}');
  send(105, 'pending');
  send(106, 'delta', { text: 'final', replace: true });
  await tick();
  assert.equal(state.nodes[0].pending, null);
  assert.equal(state.nodes[0].reply, 'final');
  assert.equal(count, 1);
  for (let seq = 107; seq <= 407; seq++) send(seq, 'progress', { text: 'checking ' + seq, replace: seq > 107 });
  send(408, 'tool', { text: 'File src/a.ts in_progress' });
  send(409, 'tool', { text: 'File src/b.ts pending' });
  send(410, 'tool', { text: 'File src/a.ts completed' });
  await tick();
  assert.deepEqual(JSON.parse(state.nodes[0].tools), [
    'edit', 'now', 'checking 407', 'File src/a.ts completed', 'File src/b.ts pending',
  ]);
  send(411, 'done');
  await tick();
  assert.equal(count, 2);
  source!.onopen!(new Event('open'));
  await tick();
  assert.equal(count, 3);
  send(413, 'sidebar');
  await tick();
  assert.equal(count, 4);
});

import { StageActions, Splitter } from '../src/navigation';
import { setLanguage, zh, en, tr } from '../src/i18n';

test('shared header actions expose new chat only when the sidebar is absent', (t) => {
  t.after(() => setLanguage('zh-CN'));
  for (const [lang, labels] of [
    ['zh-CN', zh],
    ['en-US', en],
  ] as const) {
    setLanguage(lang);
    for (const left of [true, false]) {
      const markup = renderToStaticMarkup(createElement(StageActions, { left, toggle() {}, fresh() {} }));
      assert.ok(markup.includes('aria-expanded="' + left + '"'));
      assert.ok(markup.includes(left ? labels.collapseSidebar : labels.expandSidebar));
      assert.equal(markup.includes('aria-label="' + labels.newChat + '"'), !left);
    }
  }
});
test('splitter advertises bounded desktop widths', () => {
  for (const [right, min, max] of [
    [false, 210, 390],
    [true, 300, 900],
  ] as const) {
    const markup = renderToStaticMarkup(createElement(Splitter, { right, width: min, save() {} }));
    assert.ok(markup.includes('aria-valuemin="' + min + '"'));
    assert.ok(markup.includes('aria-valuemax="' + max + '"'));
  }
});

import { Delegation } from '../src/conversation';
import { WorkerTree } from '../src/navigation';
test('Phase 9A: bilingual unreviewed row, one child per slot, no reply or action wall in parent', (t) => {
  t.after(() => setLanguage('zh-CN'));
  const worker = {
    id: 'n',
    slot: 's',
    graphId: 'g',
    prompt: 'task',
    reply: 'private timeline',
    provider: 'codex',
    status: 'passed',
    writeAccess: 1,
    tools: '[]',
    pending: null,
    error: null,
    usage: null,
    detail: JSON.stringify({ kind: 'worker', label: 'Orders', evidence: 'unreviewed' }),
  };
  for (const lang of ['zh-CN', 'en-US'] as const) {
    setLanguage(lang);
    const row = renderToStaticMarkup(
      createElement(Delegation, { turn: worker, open() {}, count: 2, act() {} }),
    );
    assert.match(row, /Worktree/);
    assert.ok(row.includes((lang === 'zh-CN' ? zh : en).unreviewed));
    assert.ok(!row.includes(worker.reply));
    assert.equal(row.match(/<button/g)?.length, 1);
    const tree = renderToStaticMarkup(
      createElement(WorkerTree, { turns: [worker, { ...worker, id: 'next' }], open() {} }),
    );
    assert.equal(tree.match(/<button/g)?.length, 1);
    assert.match(tree, /Codex · Orders/);
  }
});

import { MailRows } from '../src/conversation';
test('9B one bilingual question row, escaped content and receipt', (t) => {
  t.after(() => setLanguage('zh-CN'));
  const ask = {
    id: '1',
    kind: 'ask',
    fromHandle: 'ui',
    toHandle: 'lead',
    graphId: 'g',
    body: '<img>',
    status: 'handled',
    nodeId: 'n',
  };
  for (const language of ['zh-CN', 'en-US'] as const) {
    setLanguage(language);
    const html = renderToStaticMarkup(
      createElement(MailRows, {
        turn: { id: 'n', graphId: 'g' } as import('../src/index').Turn,
        child: false,
        last: true,
        participants: [],
        messages: [
          ask,
          { ...ask, id: '2', kind: 'reply', replyToId: '1' },
          { ...ask, id: '3', kind: 'user_steer' },
        ],
      }),
    );
    assert.equal(html.match(/<details/g)?.length, 1);
    assert(!html.includes('<img>'));
    assert.match(html, language === 'zh-CN' ? /已答复/ : /Answered/);
    assert.match(html, /data-state="handled"/);
  }
});
test('Phase 10B: bilingual bookmark is limited to user turns, never assignments or replies', (t) => {
  t.after(() => setLanguage('zh-CN'));
  const memory = { active: [], history: [], presets: [], change: async () => {} };
  for (const [lang, labels] of [
    ['zh-CN', zh],
    ['en-US', en],
  ] as const) {
    setLanguage(lang);
    const render = (detail: object, worker = false) =>
      renderToStaticMarkup(
        createElement(Conversation, {
          memory,
          worker,
          act: () => {},
          turn: {
            id: 'x',
            graphId: 'graph',
            status: 'done',
            prompt: 'User',
            provider: 'codex',
            reply: 'Response',
            tools: '[]',
            pending: null,
            usage: null,
            error: null,
            detail: JSON.stringify(detail),
          },
        }),
      );
    assert(render({ batch: 'x' }).includes('aria-label="' + labels.bookmark + '"'));
    assert(!render({ batch: 'x', kind: 'worker' }, true).includes(labels.bookmark));
    assert(!render({ batch: 'x', mail: true }).includes(labels.bookmark));
    assert(!render({ batch: 'other' }).includes(labels.bookmark));
  }
});

import { cancelledPrompt, steps } from '../src/conversation';
test('cancel restores only the interrupted user batch with no body; tool steps coalesce', () => {
  const t = {
    id: 'n',
    graphId: 'g',
    provider: 'codex',
    prompt: '  exact  ',
    reply: ' ',
    status: 'cancelled',
    pending: null,
    error: null,
    usage: null,
    detail: '{"batch":"n"}',
    tools: '["ls done"]',
  };
  assert.equal(cancelledPrompt([t], 'g', 'n'), t.prompt);
  for (const change of [
    { reply: 'partial' },
    { status: 'done' },
    { graphId: 'other' },
    { detail: '{"batch":"n","race":"candidate"}' },
    { detail: '{"batch":"n","mail":true}' },
  ])
    assert.equal(cancelledPrompt([{ ...t, ...change }], 'g', 'n'), undefined);
  assert.equal(cancelledPrompt([t, { ...t, id: 'next', detail: '{"batch":"next"}' }], 'g', 'n'), undefined);
  assert.deepEqual(steps(['fileChange running', 'fileChange done', 'test running']), [
    { text: 'fileChange', status: 'done' },
    { text: 'test', status: 'running' },
  ]);
  const render = (turn: import('../src/index').Turn) =>
    renderToStaticMarkup(
      createElement(Conversation, { turn, actions: { edit() {}, async resend() {}, retry() {}, disabled: false }, act() {} }),
    );
  assert.match(render(t), /stoppedTurn/);
  assert.doesNotMatch(render({ ...t, reply: 'partial' }), /stoppedTurn/);
  const html = render({
    ...t,
    status: 'done',
    usage: JSON.stringify({ inputTokens: 5, outputTokens: 1, cachedInputTokens: 0 }),
    reply: '```bash\necho hello\n```',
  });
  const warned = render({ ...t, status: 'done', reply: 'complete', detail: '{"tokenWarning":true}',
    tools: '["commandExecution done","fileChange failed"]' });
  assert.match(warned, /用量超过预警线/);
  assert.match(warned, /执行命令/);
  assert.match(warned, /修改文件/);
  assert.doesNotMatch(warned, /commandExecution|fileChange/);
  assert.match(html, /codeTitle.*bash/);
  assert.match(html, /replyFooter/);
  assert.match(html, /缓存命中率 0%/);
  assert.match(html, /<details/);
});

import { raceViews } from '../src/race';
test('candidate tabs require an artifact, running service or changed files', () => {
  assert.deepEqual(raceViews(0, false, false), ['raceSession']);
  assert.deepEqual(raceViews(0, false, true), ['raceSession']);
  assert.deepEqual(raceViews(2, false, false), ['raceSession', 'changes']);
  assert.deepEqual(raceViews(2, false, true), ['raceSession', 'changes', 'preview']);
  assert.deepEqual(raceViews(0, true, false), ['raceSession', 'changes', 'preview']);
});

test('historical steps merge prefixes, out-of-order tools and the nearest pending duplicate', () => {
  assert.deepEqual(steps([
    '我', '我会', '我会先', '我会', 'File src/a.ts in_progress', 'File b.ts pending',
    'File src/a.ts completed', 'File c.ts running', 'File b.ts error', 'File c.ts pending', 'File c.ts done',
  ]), [
    { text: '我会先', status: undefined },
    { text: 'src/a.ts', status: 'done' },
    { text: 'b.ts', status: 'failed' },
    { text: 'c.ts', status: 'running' },
    { text: 'c.ts', status: 'done' },
  ]);
});

test('candidate conversation keeps identity, limits active steps and labels only completed edits', () => {
  const render = (status: string, files?: number) => renderToStaticMarkup(createElement(Conversation, {
    act() {},
    turn: {
      id: 'n', graphId: 'g', provider: 'antigravity', prompt: 'hello', reply: 'answer',
      status, pending: null, error: null, usage: null,
      detail: JSON.stringify({ model: 'neon', race: 'candidate', files, evidence: 'unreviewed' }),
      tools: JSON.stringify(Array.from({ length: 7 }, (_, i) => 'File src/t' + i + '.ts completed')),
    },
  }));
  const live = render('running');
  assert.match(live, /liveAgent.*AGY.*neon/);
  assert.match(live, /展开全部 7 步/);
  assert.match(live, /<code>src\/t2.ts<\/code>/);
  assert.doesNotMatch(live, /t1\.ts|File |completed|未审查/);
  const done = render('passed', 0);
  assert.match(done, /liveAgent.*AGY.*neon/);
  assert.match(done, /class="meta liveAgent".*<strong>AGY<\/strong>/);
  assert.match(done, /class="replyFooter">.*class="copyText".*class="meta"/);
  assert.match(render('failed', 1), /class="replyFooter" data-attention="true"/);
  assert.match(done, /stepLog/);
  assert.doesNotMatch(done, /未审查/);
  assert.doesNotMatch(render('failed', 1), /未审查/);
  assert.match(render('passed', 1), /未审查/);
});

import { mergeStep } from '../src/steps';
test('Codex identical parallel commands and sparse file updates match by local ID in live and saved rows', () => {
  const rows: string[] = [];
  mergeStep(rows, 'ls running', false, 1);
  mergeStep(rows, 'ls running', false, 2);
  mergeStep(rows, 'fileChange running', false, 3);
  mergeStep(rows, 'ls failed', false, 1);
  assert.deepEqual(steps(rows).map((v) => v.status), ['failed', 'running', 'running']);
  mergeStep(rows, 'docs/a.md done', false, 3);
  mergeStep(rows, 'ls done', false, 2);
  assert.deepEqual(steps(rows), [
    { text: 'ls', status: 'failed' }, { text: 'ls', status: 'done' }, { text: 'docs/a.md', status: 'done' },
  ]);
});

import { Decisions } from '../src/flow';

test('16A.2: localized review decisions show evidence and only retry/cancel for a blocked review', () => {
  try {
    for (const locale of ['zh-CN', 'en-US'] as const) {
      setLanguage(locale);
      for (const verdict of ['PLAN_INVALID', 'BLOCKED'] as const) {
        const reason = verdict === 'BLOCKED' ? 'blocked' : 'plan';
        const turn = {
          id: '1', graphId: 'x', provider: 'codex' as const, status: 'waiting_approval' as const,
          prompt: 'review', reply: verdict + '\nReview evidence', detail: JSON.stringify({ verdict, reason }),
          error: reason, tools: '[]', pending: null, usage: null,
        };
        const reply = renderToStaticMarkup(createElement(Conversation, { turn, act: () => {} }));
        assert(reply.includes(tr(verdict)) && reply.includes('Review evidence') && !reply.includes(verdict));
        const actions = renderToStaticMarkup(createElement(Decisions, {
          turn, selected: true, act: () => {}, providers: [],
        }));
        assert(actions.includes(tr('recheck')) && actions.includes(tr('cancel')));
        assert(!actions.includes(tr('continue')));
        assert.equal(actions.match(/<button/g)?.length, 2);
      }
    }
  } finally {
    setLanguage('zh-CN');
  }
});

test('team takeover is localized and only offers enabled built-ins matching the failed role', t => {
  t.after(() => setLanguage('zh-CN'));
  for (const lang of ['zh-CN', 'en-US'] as const) {
    setLanguage(lang);
    const hasChoice = (kind: string, status: string, writeAccess: number, reason = '', agent = {}) => {
      const html = renderToStaticMarkup(createElement(Decisions, {
        turn: {
          id: 'w', graphId: 'g', provider: 'codex', status, writeAccess, tools: '[]', prompt: '', reply: '',
          detail: JSON.stringify({ kind, memberId: 'coder', reason }), pending: null, usage: null, error: null,
        },
        selected: false, act: () => {},
        providers: [{
          id: 'claude', enabled: true, executable: true, selectable: true,
          matrix: { readOnly: true, workspaceWrite: true }, ...agent,
        } as import('../src/agents').ProviderInfo],
      }));
      return html.includes(tr('takeover'));
    };
    assert(hasChoice('worker', 'failed', 1));
    for (const reason of ['auth_expired', 'rate_limit', 'blocked'])
      assert(hasChoice('worker', 'waiting_approval', 0, reason));
    for (const kind of ['plan', 'summary']) assert(!hasChoice(kind, 'failed', 0));
    for (const agent of [{ id: 'codex' }, { id: 'local-test' }, { enabled: false }, { runMode: 'cli' },
      { executable: false }, { matrix: { readOnly: true, workspaceWrite: false } }])
      assert(!hasChoice('worker', 'failed', 1, '', agent));
    assert(!hasChoice('worker', 'waiting_approval', 0, 'blocked', { matrix: { readOnly: false } }));
  }
});

test('permission selector: two available choices and a disabled full-access warning, legacy read only', async () => {
  const { PermissionChoice } = await import('../src/permission');
  const { setLanguage, tr } = await import('../src/i18n');
  const label = (value: 'managed' | 'workspace-write' | 'read-only') =>
    renderToStaticMarkup(createElement(PermissionChoice, { value, change() {} }));
  assert.match(label('managed'), /帮我批准/);
  assert.match(label('workspace-write'), /请求批准/);
  assert.match(label('read-only'), /只读/);
  try {
    setLanguage('en-US');
    assert.match(label('managed'), /Approve for me/);
    assert.match(label('workspace-write'), /Ask for approval/);
    assert.equal(tr('fullPermission'), 'Full access');
    assert.match(tr('fullHint'), /Unavailable/);
  } finally {
    setLanguage('zh-CN');
  }
});
