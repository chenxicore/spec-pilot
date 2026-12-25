import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { Highlight } from '../src/history-search';
test('FTS highlights only escaped text in history hits', () => {
  const hit = {
    graphId: 'g',
    workspaceId: 'w',
    workspace: 'w',
    agent: 'Codex',
    time: 1,
    snippet: '<script>库存 Invoice</script>',
    terms: ['库存', 'invoice'],
  };
  const html = renderToStaticMarkup(createElement(Highlight, { hit }));
  assert.match(html, /<mark>库存<\/mark> <mark>Invoice<\/mark>/);
  assert.ok(!html.includes('<script>'));
});
