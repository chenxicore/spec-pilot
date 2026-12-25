import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  target,
  layout,
  browserAddress,
  looksLikeAddress,
  browserRequestAllowed,
  signedRequestAllowed,
  localHmrSocket,
} from '../src/index';
test('browser addresses complete schemes and reject reserved ports and credentials', () => {
  assert.equal(browserAddress(' localhost:3000 ', 1234), 'http://localhost:3000/');
  assert.equal(browserAddress('127.0.0.1:5173/src', 1234), 'http://127.0.0.1:5173/src');
  assert.equal(browserAddress('example.com', 1234), 'https://example.com/');
  assert.equal(browserAddress('github.com/path', 1234), 'https://github.com/path');
  assert.equal(browserAddress('https://example.org', 1234), 'https://example.org/');
  assert.equal(browserAddress('http://example.org', 1234), 'http://example.org/');
  for (const url of [
    'file:///tmp/x',
    'javascript:alert(1)',
    'chrome://settings',
    'data:text/html,test',
    'http://127.0.0.1:1234/api/state',
    'http://127.0.0.1:4317',
    'http://evil@127.0.0.1:3333',
  ])
    assert.throws(() => target(url, 1234));
  assert.equal(target('http://127.0.0.1:8089/', 1234).port, '8089');
  assert.equal(target('http://localhost:3001/path', 1234, false).hostname, 'localhost');
  for (const address of [
    'http://localhost:4317/',
    'http://127.1:3001',
    'http://localhost:1234/',
    'http://localhost:3001/?access_token=value',
    'http://@localhost:3001',
    'http://localhost:3001@outside.invalid',
    'http://localhost:3001\\@example.org',
  ])
    assert.throws(() => target(address, 1234, false));
});
test('browser requests guard all ports and distinguish resources from main frames', () => {
  for (const address of ['https://example.com/', 'http://localhost:5678/api'])
    assert.ok(browserRequestAllowed(address, 1234));
  for (const address of [
    'ws://localhost:5173/',
    'wss://example.com/',
    'data:image/png;base64,WA==',
    'blob:https://example.org/abc',
  ]) {
    assert.ok(browserRequestAllowed(address, 1234, true));
    assert.ok(!browserRequestAllowed(address, 1234));
  }
  for (const address of [
    'file:///tmp/x',
    'javascript:alert(1)',
    'chrome://settings',
    'http://a:b@example.org',
    'https://example.org/?api_key=redacted',
    'https://example.org/#access_token=redacted',
    'http://abc.preview.localhost:9000/',
    'blob:http://localhost:1234/id',
    ...['http', 'https', 'ws', 'wss'].flatMap((s) =>
      ['127.0.0.1', 'localhost', '[::1]', '127.1', 'example.org'].flatMap((h) =>
        [1234, 4317].map((p) => s + '://' + h + ':' + p + '/blocked'),
      ),
    ),
  ]) {
    assert.equal(browserRequestAllowed(address, 1234), false, address);
    assert.equal(browserRequestAllowed(address, 1234, true), false, address);
    assert.throws(() => browserAddress(address, 1234));
  }
  const socket = 'ws://localhost:5173/?token=abcdefghijkl';
  assert.ok(localHmrSocket(socket, 'http://localhost:5173/', 1234));
  assert.ok(!localHmrSocket(socket, 'http://localhost:5173/', 5173));
  assert.ok(!localHmrSocket(socket, 'http://localhost:3000/', 1234));
  assert.ok(!browserRequestAllowed(socket, 1234));
});
test('signed documents stay read-only, same origin and inaccessible via the browser omnibox', () => {
  const origin = 'http://' + 'a'.repeat(40) + '.preview.localhost:1234';
  const id = '12345678-1234-1234-1234-123456789abc';
  const artifact =
    'http://127.0.0.1:1234/api/projects/' + id + '/conversation/runs/' + id + '/files/index.html';
  assert.equal(target(artifact, 1234).href, artifact);
  assert.throws(() => browserAddress(artifact, 1234));
  for (const verb of ['GET', 'HEAD']) assert.ok(signedRequestAllowed(origin + '/a.png', origin, verb));
  for (const verb of ['POST', 'PUT', 'PATCH', 'DELETE'])
    assert.ok(!signedRequestAllowed(origin, origin, verb));
  for (const url of [
    'https://example.org',
    origin.replace('aaaa', 'bbbb'),
    'http://localhost:3000/',
    artifact,
    origin + '/?token=bad',
    'file:///tmp/x',
  ])
    assert.equal(signedRequestAllowed(url, origin, 'GET'), false);
});
test('auto uses a rounded, unscaled pane and explicit URLs override file matches', () => {
  const b = { x: 812.2, y: 137.75, width: 580.4, height: 762.5 };
  assert.deepEqual(layout(b, 'auto'), {
    bounds: { x: 812, y: 138, width: 580, height: 763 },
    size: { width: 580, height: 763 },
    scale: 1,
  });
  assert.throws(() => layout({ ...b, width: 0 }, 'auto'));
  assert.throws(() => layout({ ...b, height: Infinity }, 'auto'));
  assert.equal(looksLikeAddress('Guide.md', true), false);
  assert.equal(looksLikeAddress('example.com', false), true);
  for (const url of ['localhost:3000', '127.0.0.1:5173', 'https://example.com', 'http://example.com'])
    assert.ok(looksLikeAddress(url, true));
});
test('fit and center both viewport sizes', () => {
  const b = { x: 800, y: 0, width: 600, height: 900 };
  assert.equal(layout(b, 390).bounds.x, 905);
  assert.equal(layout(b, 1440).bounds.width, 600);
  assert.throws(() => layout({ ...b, x: NaN }, 390));
});

import { openEditor, observe } from '../src/integration';
test('editor lookup prefers Antigravity then Cursor then VS Code', async () => {
  const attempts: string[] = [];
  await openEditor(
    '/tmp/a b',
    async (bin, args) => {
      attempts.push(bin);
      assert.equal(args.at(-1), '/tmp/a b');
      if (bin !== 'code') throw Error('missing');
    },
    'linux',
  );
  assert.deepEqual(attempts, ['antigravity', 'cursor', 'code']);
});
test(
  'notifications resume on EOF using last delivered id, without duplicate notifications',
  { timeout: 2000 },
  async () => {
    const calls: number[] = [],
      badges: number[][] = [],
      notices: string[] = [];
    let done = false;
    await observe(
      {
        state: async () => ({ seq: 4, nodes: [{ graphId: 'g', status: 'running', pending: null }] }),
        connect: async (after) => {
          calls.push(after);
          if (calls.length === 1) throw Error('network');
          const pending = 'id: 5\ndata: {"type":"pending","graphId":"g","pending":{"kind":"approval"}}\n\n';
          return new Response(
            calls.length === 2 ? pending : pending + 'id: 6\ndata: {"type":"done","graphId":"g"}\n\n',
          );
        },
        stopped: () => done || calls.length > 4,
        notify: (n) => {
          notices.push(n.body);
          done = notices.length === 2;
        },
        offline: () => {},
        badge: (a, b) => badges.push([a, b]),
      },
      1,
    );
    assert.deepEqual(calls, [4, 4, 5]);
    assert.deepEqual(notices, ['工具操作等待审批', '任务完成']);
    assert.deepEqual(badges.at(-1), [0, 0]);
  },
);
