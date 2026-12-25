import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkedSelection } from '../src/preview-inspector';
test('preview extraction bounds geometry and excludes sensitive fields before capture', () => {
  const context = { selector: 'h1', dom: '<h1>Title</h1>', styles: { display: 'block' } };
  const data = { ...context, visible: 'Title', rect: [0, 0, 120, 44] };
  assert.deepEqual(checkedSelection(data, 'bridge-secret'), context);
  assert.deepEqual(checkedSelection({ ...data, rect: [1700, 10, 210, 80] }, 'bridge-secret'), context);
  for (const invalid of [
    { rect: [8193, 0, 10, 1] },
    { selector: 'bridge-secret' },
    { visible: 'sk-' + 'x'.repeat(32) },
    { rect: [0, 0, Infinity, 1] },
    { dom: 'x'.repeat(1201) },
    { styles: { color: 'bridge-secret' } },
  ])
    assert.throws(() => checkedSelection({ ...data, ...invalid }, 'bridge-secret'));
});
