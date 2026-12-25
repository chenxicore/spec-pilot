// @vitest-environment node
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import { createPublicEventJournal, createPublicEventReader, readPublicEvents } from './public-event-journal.mjs';
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));
function fixture() { const root = mkdtempSync(join(tmpdir(), 'public-events-')); roots.push(root); return root; }
it('stores an 8000-character single-token reply within budget and replays exact snapshots after a cursor', () => {
  const root = fixture(), journal = createPublicEventJournal(root);
  const text = '汉'.repeat(8000);
  for (let n = 1; n <= text.length; n++) journal.append({ type: 'reply', text: text.slice(0, n), replace: true });
  journal.append({ type: 'done' });
  const bytes = statSync(join(root, 'events.ndjson')).size + readdirSync(join(root, 'content')).reduce((sum, name) => sum + statSync(join(root, 'content', name)).size, 0);
  expect(bytes).toBeLessThan(2 * 1024 * 1024);
  const tail = readPublicEvents<{ type: string; text?: string }>(root, 7998);
  expect(tail.map(event => event.sequence)).toEqual([7999, 8000, 8001]);
  expect(tail[0].text).toBe(text.slice(0, 7999)); expect(tail[1].text).toBe(text);
  const reopened = createPublicEventJournal(root);
  reopened.append({ type: 'reply', text: 'revised🙂', replace: true, result: { preserved: true } });
  expect(readPublicEvents(root, 8001)).toEqual([expect.objectContaining({ text: 'revised🙂', result: { preserved: true } })]);
}, 20000);
it('reads legacy snapshots and continues with patches, including corrections and independent event types', () => {
  const root = fixture(); createPublicEventJournal(root);
  const ref = randomUUID();
  writeFileSync(join(root, 'content', ref + '.json'), JSON.stringify({ text: 'legacy' }));
  writeFileSync(join(root, 'events.ndjson'), JSON.stringify({ sequence: 1, type: 'reply', at: 'legacy', replace: true, contentRef: ref }) + '\n');
  const journal = createPublicEventJournal(root);
  journal.append({ type: 'reply', text: 'legacy plus', replace: true });
  journal.append({ type: 'delta', text: 'other', replace: true });
  journal.append({ type: 'reply', text: 'corrected', replace: true });
  expect(readPublicEvents<{ text: string }>(root).map(event => event.text)).toEqual(['legacy', 'legacy plus', 'other', 'corrected']);
  expect(readFileSync(join(root, 'events.ndjson'), 'utf8')).not.toContain('legacy plus');
});

it('replays compact append deltas, checkpoint suffixes and corrections exactly', () => {
  const root = fixture(), journal = createPublicEventJournal(root), text = '汉'.repeat(8000);
  for (let n = 1; n <= text.length; n++) journal.append({ type: 'delta', text: text.slice(0, n), replace: true });
  const reader = createPublicEventReader(root);
  const events = reader.read<{ text: string; replace: boolean }>(0, { compact: true });
  expect(Buffer.byteLength(JSON.stringify(events))).toBeLessThan(2 * 1024 * 1024);
  expect(events.reduce((value, event) => event.replace ? event.text : value + event.text, '')).toBe(text);
  expect(reader.read(8000)).toEqual([]);
  expect(reader.read(7998, { compact: true })).toEqual(events.slice(7998));
  journal.append({ type: 'delta', text: text + ' tail', replace: true });
  expect(reader.read(8000, { compact: true })).toEqual([expect.objectContaining({ text: ' tail', replace: false })]);
  journal.append({ type: 'delta', text: 'corrected', replace: true });
  expect(reader.read(8001, { compact: true })).toEqual([expect.objectContaining({ text: 'corrected', replace: true })]);
}, 20000);
