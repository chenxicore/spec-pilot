import test from 'node:test';
import assert from 'node:assert/strict';
import { modelStore, type Catalog } from '../src/model-choice';

test('picker subscribers share rows across unmounts, revalidation and failed manual refresh', async () => {
  const calls: string[] = [];
  let respond!: (result: Catalog) => void;
  const store = modelStore(
    (url) =>
      new Promise((resolve) => {
        calls.push(url);
        respond = resolve;
      }),
  );
  const first = store.load('antigravity');
  respond({
    source: 'agent',
    models: [
      { id: 'one-high', label: 'One (High)' },
      { id: 'one-low', label: 'One (Low)' },
    ],
  });
  await first;
  const unsubscribe = store.subscribe(() => {});
  const rows = store.get().antigravity.items;
  assert.equal(rows.length, 1);
  unsubscribe();
  const next = store.load('antigravity', true);
  const state = store.get().antigravity;
  assert(state.pending);
  assert.equal(state.items, rows);
  assert.equal(state.items[0].levels.high, 'one-high');
  await store.load('antigravity');
  assert.deepEqual(calls, ['providers/antigravity/models', 'providers/antigravity/models?refresh=1']);
  respond({ source: 'unavailable', models: [] });
  await next;
  assert.equal(store.get().antigravity.items, rows);
  assert(store.get().antigravity.failed);
  assert(!store.get().antigravity.pending);
  const retry = store.load('antigravity');
  respond({ source: 'agent', models: [{ id: 'two', label: 'Two' }] });
  await retry;
  assert.equal(store.get().antigravity.items[0].id, 'two');
  assert(!store.get().antigravity.failed);
});
test('an aborted picker request always releases its busy state', async () => {
  const store = modelStore(
    (_, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
    15,
  );
  await store.load('codex');
  assert.equal(store.get().codex.pending, false);
  assert.equal(store.get().codex.failed, true);
});

test('Pi provider/model suffix is part of the ID, not an AGY thinking variant', async () => {
  const store = modelStore(async () => ({
    source: 'agent',
    models: [
      { id: 'vendor/test-high', label: 'test-high' },
      { id: 'vendor/test-low', label: 'test-low' },
    ],
  }));
  await store.load('pi');
  assert.deepEqual(
    store.get().pi.items.map(({ id, levels }) => [id, levels]),
    [
      ['vendor/test-high', {}],
      ['vendor/test-low', {}],
    ],
  );
});
