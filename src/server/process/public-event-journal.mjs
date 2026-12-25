// Metadata and content references remain separate. Prefix patches keep disk
// storage linear; readers retain offsets/checkpoints rather than full snapshots.
import { appendFileSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { redactAgentCallText } from './agent-call-records.mjs';
const ID = /^[a-f0-9-]{36}$/;
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_EVENTS = 32_768;
const CHECKPOINT_INTERVAL = 128;
function decode(entry, texts) {
  const { metadata, content } = entry;
  const { textPatch, ...rest } = content;
  let event = { ...metadata, ...rest };
  if (textPatch) {
    const { prefix, suffix } = textPatch, previous = texts.get(metadata.type) || '';
    if (!Number.isSafeInteger(prefix) || prefix < 0 || prefix > previous.length || typeof suffix !== 'string') throw new Error('Invalid public text patch');
    event.text = previous.slice(0, prefix) + suffix;
  }
  if (typeof event.text === 'string') texts.set(event.type, event.replace === false ? (texts.get(event.type) || '') + event.text : event.text);
  return event;
}
export function createPublicEventReader(directory) {
  const path = join(directory, 'events.ndjson');
  let entries = [], texts = new Map(), checkpoints = new Map([[0, new Map()]]), types = new Set(), offset = 0, inode, modified;
  const reset = () => { entries = []; texts = new Map(); checkpoints = new Map([[0, new Map()]]); types = new Set(); offset = 0; };
  const refresh = () => {
    if (!existsSync(path)) { reset(); return; }
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) throw new Error('Invalid public event journal');
    if (inode !== stat.ino || stat.size < offset || stat.size === offset && modified !== stat.mtimeMs) reset();
    inode = stat.ino; modified = stat.mtimeMs;
    if (stat.size === offset) return;
    const fd = openSync(path, 'r'), buffer = Buffer.alloc(stat.size - offset);
    let count = 0;
    try { while (count < buffer.length) { const n = readSync(fd, buffer, count, buffer.length - count, offset + count); if (!n) throw new Error('Incomplete public journal read'); count += n; } }
    finally { closeSync(fd); }
    const source = buffer.toString('utf8');
    if (!source.endsWith('\n')) throw new Error('Incomplete public event journal');
    try {
      for (const line of source.split('\n')) {
        if (!line.trim()) continue;
        const { contentRef, ...metadata } = JSON.parse(line);
        if (!Number.isSafeInteger(metadata.sequence) || metadata.sequence !== entries.length + 1 || entries.length >= MAX_EVENTS) throw new Error('Invalid public event sequence');
        let content = {};
        if (contentRef) {
          if (!ID.test(contentRef)) throw new Error('Invalid public content reference');
          const contentPath = join(directory, 'content', contentRef + '.json'), stat = lstatSync(contentPath);
          if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 512 * 1024) throw new Error('Invalid public content');
          content = JSON.parse(readFileSync(contentPath, 'utf8'));
        }
        const entry = { metadata, content }; decode(entry, texts);
        entries.push(entry); types.add(metadata.type);
        if (entries.length % CHECKPOINT_INTERVAL === 0) checkpoints.set(entries.length, new Map(texts));
      }
      offset = stat.size;
    } catch (error) { reset(); throw error; }
  };
  return {
    has(type) { refresh(); return types.has(type); },
    read(after = 0, options = {}) {
      refresh();
      if (after >= entries.length) return [];
      const start = Math.floor(Math.max(0, after) / CHECKPOINT_INTERVAL) * CHECKPOINT_INTERVAL;
      const current = new Map(checkpoints.get(start)), result = [];
      for (let index = start; index < entries.length; index++) {
        const entry = entries[index], previous = current.get(entry.metadata.type) || '';
        const event = decode(entry, current);
        if (event.sequence <= after) continue;
        // Keep original event identities, but send append deltas when a snapshot
        // only extends the previous text. Corrections still replace the text.
        if (options.compact && ['reply', 'delta'].includes(event.type) && event.replace === true && typeof event.text === 'string' && event.text.startsWith(previous)) result.push({ ...event, text: event.text.slice(previous.length), replace: false });
        else result.push(event);
      }
      return result;
    }
  };
}
export function readPublicEvents(directory, after = 0, options = {}) { return createPublicEventReader(directory).read(after, options); }
export function createPublicEventJournal(directory, secrets = []) {
  mkdirSync(join(directory, 'content'), { recursive: true, mode: 0o700 });
  const previous = readPublicEvents(directory, 0, { compact: true });
  let sequence = previous.at(-1)?.sequence || 0;
  const texts = new Map();
  for (const event of previous) if (typeof event.text === 'string') texts.set(event.type, event.replace === false ? (texts.get(event.type) || '') + event.text : event.text);
  let bytes = readdirSync(join(directory, 'content')).reduce((total, name) => total + lstatSync(join(directory, 'content', name)).size, 0);
  let metadataBytes = existsSync(join(directory, 'events.ndjson')) ? lstatSync(join(directory, 'events.ndjson')).size : 0;
  const clean = value => typeof value === 'string' ? redactAgentCallText(value, secrets) : Array.isArray(value) ? value.map(clean) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clean(item)])) : value;
  return {
    append(input) {
      const event = clean({ ...input, sequence: sequence + 1, at: input.at || new Date().toISOString() });
      const { text, result, ...metadata } = event;
      let textContent = text === undefined ? {} : { text };
      if (typeof text === 'string' && event.replace === true) {
        const previous = texts.get(event.type) || '';
        let prefix = 0;
        while (prefix < previous.length && prefix < text.length && previous[prefix] === text[prefix]) prefix++;
        textContent = { textPatch: { prefix, suffix: text.slice(prefix) } };
      }
      const content = { ...textContent, ...(result !== undefined ? { result } : {}) };
      const serialized = JSON.stringify(content);
      const terminal = ['error', 'done', 'complete'].includes(input.type);
      if (Object.keys(content).length) metadata.contentRef = randomUUID();
      const entry = JSON.stringify(metadata) + '\n', reserve = terminal ? 0 : 64 * 1024;
      if (Buffer.byteLength(serialized) > 512 * 1024 || bytes + Buffer.byteLength(serialized) > MAX_BYTES - reserve || metadataBytes + Buffer.byteLength(entry) > MAX_BYTES - reserve || sequence >= MAX_EVENTS - (terminal ? 0 : 8)) throw new Error('Public event journal limit exceeded');
      if (metadata.contentRef) writeFileSync(join(directory, 'content', metadata.contentRef + '.json'), serialized, { mode: 0o600, flag: 'wx' });
      appendFileSync(join(directory, 'events.ndjson'), entry, { mode: 0o600 });
      if (typeof text === 'string') texts.set(event.type, event.replace === false ? (texts.get(event.type) || '') + text : text);
      bytes += Buffer.byteLength(serialized); metadataBytes += Buffer.byteLength(entry); sequence++;
      return event;
    }
  };
}
