import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { PairQR, qrMatrix } from '../src/qr';
import { PairTicket, RemoteAccess } from '../src/remote-access';
import { Webhooks } from '../src/host';
import { setSession } from '../src/index';

test('byte-mode ECC M: Core Image decoded capacity vectors, finder patterns and strict byte limits', () => {
  const hashes = [
    '1908fc818122eba298aeb2f9c2521c3b718a77cfb1a627933e57204371d00e44',
    '728d2002bdd146b339c537e9c3de21d5912f1c4374f9fd5720297d33c3eb08a4',
    'e066a76ccee1059ee130f04df72af26b3163f5c94a8c396627e9393a0def8db1',
    'b8d9663a8676eeeb7490003da494d72b8b06df0bb4a06963bdc38df303915d2d',
    'c6012bd86df679915ae8c4a484105512ce163d56a0bd6b05186a877b68ad59a5',
    'a49b0f0f6565bbb0fe6ef6aa738a7058376e8dfc5af9b39603a57ce63d50e72f',
  ];
  for (const [version, n] of [14, 26, 42, 62, 84, 106].entries()) {
    const matrix = qrMatrix('https://' + 'a'.repeat(n - 13) + '/pair');
    assert.equal(matrix.length, 21 + version * 4);
    assert(matrix.every((row) => row.length === matrix.length && row.every((v) => v === 0 || v === 1)));
    assert.equal(matrix[3].slice(0, 8).join(''), '10111010');
    assert.equal(createHash('sha256').update(matrix.flat().join('')).digest('hex'), hashes[version]);
  }
  assert.throws(() => qrMatrix('a'.repeat(107)), RangeError);
  assert.throws(() => qrMatrix('界'.repeat(36)), RangeError);
});

test('ticket encodes only the URL: no network resources or active markup; expired codes are hidden', () => {
  const url = 'https://box.ts.net/pair';
  const svg = render(createElement(PairQR, { url }));
  assert.match(svg, /^<svg.*viewBox="0 0 33 33".*<path/);
  assert.doesNotMatch(svg, /https?:|href|script|style|image/);
  const ticket = {
    code: 'ABCD-EFGH-2345',
    pairUrl: url,
    expiresAt: Date.now() + 60000,
    scope: 'operator' as const,
  };
  const html = render(createElement(PairTicket, { ticket }));
  assert(html.includes(svg) && html.includes(ticket.code) && html.includes('主屏幕'));
  assert(!render(createElement(PairTicket, { ticket: { ...ticket, expiresAt: 0 } })).includes(ticket.code));
  assert.match(render(createElement(PairQR, { url: 'x'.repeat(107) })), /地址较长/);
});

test('remote access management is native-only, native Webhooks require active sharing', (t) => {
  t.after(() => setSession());
  assert.match(render(createElement(RemoteAccess)), /启用远程访问/);
  assert.equal(render(createElement(Webhooks)), '');
  assert.match(render(createElement(Webhooks, { sharing: true })), /Webhook 通知/);
  for (const scope of ['admin', 'operator'] as const) {
    setSession({
      scope,
      mode: 'remote',
      deviceId: 'phone',
      csrfToken: null,
      capabilities: { localActions: false, nativePreview: false, nativePicker: false },
    });
    assert.equal(render(createElement(RemoteAccess)), '');
    assert.equal(render(createElement(Webhooks)).includes('Webhook 通知'), scope === 'admin');
  }
});
