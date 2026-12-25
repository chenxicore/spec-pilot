import { test } from 'node:test';
import assert from 'node:assert/strict';
import { usageDetails } from '../src/turn-options';
import type { Turn } from '../src/index';
const turn = (cachedInputTokens?: number) =>
  ({
    usage: JSON.stringify({ inputTokens: 100, outputTokens: 20, contextWindow: 400, cachedInputTokens }),
  }) as Turn;
test('usage distinguishes missing, zero, turn cache, total cache and window', () => {
  assert.deepEqual(usageDetails([]), { cache: undefined, total: undefined, context: undefined });
  assert.deepEqual(usageDetails([turn(0)]), { cache: 0, total: 0, context: '25%' });
  assert.deepEqual(usageDetails([turn(10), turn(20)]), { cache: 20, total: 30, context: '25%' });
  assert.deepEqual(usageDetails([turn(), turn(20)]), { cache: 20, total: undefined, context: '25%' });
});
