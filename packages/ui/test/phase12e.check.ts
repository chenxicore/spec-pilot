import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TurnOptions } from '../src/turn-options';
import { matching, validModel } from '../src/model-choice';
import { zh, en, setLanguage } from '../src/i18n';
import type { ProviderInfo } from '../src/agents';

test('model picker matches label or id, preserves order and rejects unsafe custom values', () => {
  const items = [
    { id: 'vendor/model-1', label: 'First' },
    { id: 'second', label: 'Vendor Two' },
  ];
  assert.deepEqual(matching(items, ' VENDOR '), items);
  assert.deepEqual(matching(items, 'MODEL-1'), [items[0]]);
  assert.deepEqual(matching(items, 'two'), [items[1]]);
  assert.deepEqual(matching(items, 'absent'), []);
  assert(validModel('vendor/new-model:2.3'));
  for (const bad of ['', '-x', 'a;exec', '<tag>', 'sk-' + 'a'.repeat(40), 'x'.repeat(101)])
    assert.equal(validModel(bad), false);
});
test('one trigger summarizes the agent and model in both locales', (t) => {
  t.after(() => setLanguage('zh-CN'));
  function render(modelSelection: boolean, model?: string) {
    const agent = { id: 'codex', name: 'Codex', matrix: { modelSelection } } as ProviderInfo;
    return renderToStaticMarkup(
      createElement(TurnOptions, {
        agent,
        agents: [agent],
        model,
        running: false,
        settings() {},
        favorites: [],
        saveFavorites() {},
        change() {},
        onOpen() {},
      }),
    );
  }
  for (const [lang, labels] of [
    ['zh-CN', zh],
    ['en-US', en],
  ] as const) {
    setLanguage(lang);
    assert(render(false).includes('Codex'));
    assert(!render(true).includes(labels.defaultModel));
    const html = render(true, 'provider/short');
    assert.equal(html.match(/aria-haspopup="dialog"/g)?.length, 1);
    assert(html.includes('Codex · short'));
  }
});
