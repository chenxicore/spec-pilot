import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evidenceRequestAllowed } from '../src/index';
test('L0 service accepts only read-only requests on the selected supervised loopback origin', () => {
  const origin = 'http://127.0.0.1:50101';
  for (const url of [
    'https://example.org',
    origin + '@example.org',
    'http://127.0.0.1:50102/api/state',
    'http://localhost:50101',
    'ws://127.0.0.1:50101',
    'file:///tmp/f',
  ])
    assert.equal(evidenceRequestAllowed(url, origin, 50102, 'GET'), false);
  assert.equal(evidenceRequestAllowed(origin, origin, 50101, 'GET'), false);
  assert.equal(evidenceRequestAllowed(origin, origin, 50102, 'POST'), false);
  assert.equal(evidenceRequestAllowed(origin + '/styles.css', origin, 50102, 'GET'), true);
});
