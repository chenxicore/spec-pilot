import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  families,
  familyFor,
  levelOf,
  levels,
  pickModel,
  shortcutIndex,
  isFavorite,
  readFavorites,
  toggleFavorite,
  favoritesKey,
} from '../src/model-families';
import { terminalAgents } from '../src/terminal';
import { pickerRows } from '../src/turn-options';
import type { ProviderInfo } from '../src/agents';

test('AGY groups four actual variant IDs, retains generation and omits the generic effort', () => {
  const rows = families(levels.map((l) => ({ id: 'gemini-4-neon-' + l, label: 'Gemini Neon (' + l + ')' })));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].label, 'Gemini 4 Neon');
  for (const level of levels) {
    const id = 'gemini-4-neon-' + level;
    assert.equal(levelOf(familyFor(rows, id), id), level);
    assert.deepEqual(pickModel(rows[0], level, 'low'), { model: id, effort: undefined });
  }
  assert.equal(familyFor(rows, 'gemini-4-neon'), undefined);
});

test('opaque model IDs use annotated labels; unavailable levels never synthesize an ID', () => {
  const rows = families([
    { id: 'v-55', label: 'Orion (Low)' },
    { id: 'v-89', label: 'Orion (XHigh)' },
    { id: 'gpt-6', label: 'GPT-6' },
    { id: 'p/neon-high', label: 'Neon (High)' },
  ]);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0].levels, { low: 'v-55', xhigh: 'v-89' });
  assert.equal(pickModel(rows[0], 'xhigh').model, 'v-89');
  assert.equal(pickModel(rows[0], 'medium').model, 'v-55');
  assert.deepEqual(pickModel(rows[1], undefined, 'medium'), { model: 'gpt-6', effort: 'medium' });
  assert.deepEqual(rows[2].levels, { high: 'p/neon-high' });
});

const saved = { provider: 'antigravity', model: 'gemini-4-neon-high', label: 'Gemini 4 Neon' };
test('local favorites round-trip with precise provider identity, strict validation and removal', () => {
  const storage = new Map<string, string>();
  const read = () => readFavorites({ getItem: (key) => storage.get(key) ?? null });
  storage.set(favoritesKey, '{');
  assert.deepEqual(read(), []);
  const items = toggleFavorite([], saved);
  const bad = [
    null,
    {},
    { ...saved, provider: 'anything' },
    { ...saved, label: '<tag>' },
    { ...saved, model: 'a;foo' },
    { ...saved, label: 'sk-' + 'x'.repeat(40) },
    { ...saved, args: [] },
  ];
  assert(bad.every((x) => !isFavorite(x)));
  storage.set(favoritesKey, JSON.stringify([...bad, ...items]));
  assert.deepEqual(read(), [saved]);
  const second = { ...saved, provider: 'codex' };
  assert.deepEqual(toggleFavorite(toggleFavorite(read(), second), saved), [second]);
  assert.deepEqual(toggleFavorite(read(), saved), []);
});
test('rail changes scope; search spans only loaded allowed providers; favorite recalls exact level', () => {
  const agents = ['codex', 'antigravity'].map(
    (id) => ({ id, name: id, matrix: { modelSelection: true } }) as ProviderInfo,
  );
  const lists = {
    codex: { items: families([{ id: 'one', label: 'One' }]), source: 'agent' },
    antigravity: {
      items: families([
        { id: 'gemini-4-neon-low', label: 'Gemini Neon (Low)' },
        { id: saved.model, label: 'Gemini Neon (High)' },
      ]),
      source: 'agent',
    },
  } as const;
  const view = (tab: string, provider = 'codex', query = '') =>
    pickerRows(agents, lists, [saved], tab, provider, query);
  assert.equal(view('')[0].id, 'one');
  assert.equal(view('', 'antigravity')[0].levels.high, saved.model);
  assert.equal(view('', 'codex', 'neon-high')[0].provider, 'antigravity');
  assert.equal(view('stars')[0].id, saved.model);
  assert.deepEqual(pickerRows(agents.slice(0, 1), lists, [saved], 'stars', 'codex', ''), []);
});
test('only modified 1 through 8 select an existing visible model', () => {
  for (let i = 1; i <= 8; i++) assert.equal(shortcutIndex(String(i), true, 12), i - 1);
  for (const key of ['0', '9', '10', 'x']) assert.equal(shortcutIndex(key, true, 12), -1);
  assert.equal(shortcutIndex('3', false, 4), -1);
  assert.equal(shortcutIndex('4', true, 3), -1);
});

test('header lists only enabled executable CLI agents outside collaboration with a workspace', () => {
  const usable = { id: 'gemini', enabled: true, executable: true, runMode: 'cli' } as ProviderInfo;
  const catalog: ProviderInfo[] = [
    usable,
    { ...usable, id: 'claude', runMode: 'chat' },
    { ...usable, id: 'trae', executable: false },
    { ...usable, id: 'grok', enabled: false },
  ];
  assert.deepEqual(terminalAgents(catalog, true, false), [usable]);
  assert.deepEqual(terminalAgents(catalog, false, false), []);
  assert.deepEqual(terminalAgents(catalog, true, true), []);
  assert.deepEqual(terminalAgents(catalog.slice(1), true, false), []);
});
