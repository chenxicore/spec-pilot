import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { slashItems } from '../src/turn-options';
import { openTab, closeTab } from '../src/workspace';
import { previewSuspended } from '../src/results';
import { settingsWriter } from '../src/flow';
import { MemoryCards } from '../src/project-memory';
import { WorkerSession } from '../src/conversation';
import { zh, en, setLanguage } from '../src/i18n';
import type { State, Turn } from '../src/index';

test('slash commands precede opted-in and custom skills; shared roots and disabled duplicates stay hidden', (t) => {
  t.after(() => setLanguage('zh-CN'));
  const skill = (source: string, name: string, explicit = false, enabled = true) => ({
    source,
    key: source + ':' + name,
    name,
    description: 'Summary\nDetail',
    enabled,
    explicit,
  });
  const skills = [
    skill('built-in', 'implicit'),
    skill('built-in', 'opt-in', true),
    skill('user', 'orca-test', true),
    skill('workspace', 'layout'),
    skill('personal', 'local'),
    skill('personal', 'off', true, false),
  ];
  for (const [lang, labels] of [
    ['zh-CN', zh],
    ['en-US', en],
  ] as const) {
    setLanguage(lang);
    const options = slashItems(skills, '', ['workspace:layout']);
    assert.deepEqual(
      options.map((x) => x.key),
      ['/review', '/clear', '/race', '/discuss', 'create-team', 'built-in:opt-in', 'personal:local'],
    );
    assert.deepEqual(options.map((x) => x.group),
      ['command', 'command', 'command', 'command', 'team', 'skill', 'skill']);
    assert.equal(options[1].source, labels.clearDescription);
    assert.equal(options[2].source, labels.raceHint);
    assert.equal(options[3].source, labels.discussHint);
    for (const query of ['TEAM', '团队', '创建']) {
      assert.deepEqual(slashItems([], query, []), [
        { key: 'create-team', group: 'team', name: labels.newBook, source: labels.createTeamHint },
      ]);
    }
    assert.equal(options[5].source, 'Summary');
    assert.match(slashItems(skills, 'CLEAR', [], '30%')[0].source, /30%/);
    assert.equal(slashItems(skills, 'orca', []).length, 0);
  }
});
test('worker tabs focus by slot without replacing browser or terminal and suspend native views', () => {
  let board = openTab(
    { active: 'b', list: [{ id: 'b', kind: 'browser', value: 'http://localhost' }], recent: [] },
    { id: 't', kind: 'terminal', value: '' },
  );
  for (const [id, value] of [
    ['1', 'api'],
    ['2', 'ui'],
    ['3', 'api'],
  ])
    board = openTab(board, { kind: 'worker', id, value });
  assert.equal(board.active, '1');
  assert.equal(board.list.length, 4);
  assert.ok(previewSuspended(board.active === board.list[0].id, false, false));
  board = closeTab(board, '1');
  assert.equal(board.active, '2');
  board = closeTab(board, '2');
  assert.deepEqual(
    board.list.map((t) => t.kind),
    ['browser', 'terminal'],
  );
  assert.equal(previewSuspended(true, false, false), false);
  assert.equal(previewSuspended(true, false, true), true);
  assert.equal(previewSuspended(true, true, false), true);
});
test('read-only session shows a separate review notice and never admits a worker steer', () => {
  const turn = {
    id: 'worker-node',
    graphId: 'g',
    provider: 'codex',
    prompt: 'brief',
    tools: '[]',
    status: 'done',
    reply: 'reply',
    roleId: 'review',
    writeAccess: 0,
    usage: '{"inputTokens":20,"cachedInputTokens":0}',
  } as Turn;
  const render = (t: Turn) =>
    renderToStaticMarkup(
      createElement(WorkerSession, {
        turns: [t],
        state: { artifacts: [] } as unknown as State,
        act() {},
        diff() {},
      }),
    );
  assert.match(render(turn), new RegExp(zh.reviewOnce));
  assert.doesNotMatch(render(turn), /workerSend/);
  const writable = render({ ...turn, roleId: 'execution', writeAccess: 1 });
  assert.match(writable, /workerSend/);
  assert.match(writable, /0%/);
});
test('memory card exposes one single-line add field, no preset or scope form', () => {
  const markup = renderToStaticMarkup(
    createElement(MemoryCards, { memory: { active: [], history: [], async change() {} } }),
  );
  assert.equal(markup.match(/<input/g)?.length, 1);
  assert.match(markup, /type="submit"/);
  assert.ok(markup.includes(zh.memoryReset));
  assert.doesNotMatch(markup, /textarea|select|preset/i);
});
test('autosave coalesces edits and serializes blur and close; a failed setting is not reported saved', async () => {
  const requests: object[] = [];
  const notices: string[] = [];
  const writer = settingsWriter(
    async (path, body) => {
      requests.push({ path, body });
      if (path === 'anchor/a') throw new Error('invalid');
    },
    (busy, problem) => {
      if (!busy) notices.push(problem || 'saved');
    },
  );
  await writer.flush();
  assert.equal(requests.length, 0);
  writer.schedule('settings/w', { timeout: 5 });
  writer.schedule('settings/w', { timeout: 50 });
  void writer.flush();
  writer.schedule('anchor/a', { anchor: { goal: 'x' } });
  await writer.flush();
  assert.deepEqual(requests, [
    { path: 'settings/w', body: { timeout: 50 } },
    { path: 'anchor/a', body: { anchor: { goal: 'x' } } },
  ]);
  assert.deepEqual(notices, ['invalid']);
  writer.schedule('settings/w', { timeout: 90 });
  await writer.flush();
  assert.equal(notices.at(-1), 'invalid');
});

test('global slash commands appear after native commands and before skills in both languages', (t) => {
  t.after(() => setLanguage('zh-CN'));
  const books = [{ name: 'Delivery', slug: 'dev-flow', summary: 'Write and review' }];
  for (const lang of ['en-US', 'zh-CN'] as const) {
    setLanguage(lang);
    const skills = [
      { source: 'personal', name: 'Example', enabled: true, key: 'personal:example', description: 'Summary' },
    ];
    const menu = slashItems(skills, '', [], undefined, books);
    assert.deepEqual(
      menu.map((x) => x.key),
      ['/review', '/clear', '/race', '/discuss', '/dev-flow', 'personal:example'],
    );
    assert.deepEqual(menu.map((x) => x.group), ['command', 'command', 'command', 'command', 'team', 'skill']);
    assert.equal(slashItems(skills, 'team', [], undefined, books).length, 0);
    assert.equal(slashItems(skills, 'dev-f', [], undefined, books)[0].source, 'Delivery · Write and review');
  }
});
