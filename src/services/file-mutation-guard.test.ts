// @vitest-environment node
import * as fs from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { FileMutationGuard } from './file-mutation-guard';
vi.mock('node:fs', async (importOriginal) => ({ ...await importOriginal<typeof import('node:fs')>() }));
const roots: string[] = [];
function fixture(content = 'one\ntwo\nthree\nfour\nfive') { const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'specpilot-3a-guard-'))); roots.push(root); const path = join(root, 'a.txt'); fs.writeFileSync(path, content); return { root, path, guard: new FileMutationGuard(root) }; }
afterEach(() => { vi.restoreAllMocks(); roots.splice(0).forEach(p => fs.rmSync(p, { recursive: true, force: true })); });
it('rejects unread edit/overwrite without changing bytes and never treats a rejected write as a read', () => {
    const f = fixture();
    const before = fs.readFileSync(f.path);
    expect(() => f.guard.edit('a.txt', 'one', 'first')).toThrow(/先调用 read_file/);
    expect(() => f.guard.write('a.txt', 'other')).toThrow(/先调用 read_file/);
    expect(f.guard.inspect('a.txt')).toBeUndefined();
    expect(fs.readFileSync(f.path)).toEqual(before);
});
it('shares equivalent paths and monotonically advances complete receipts through consecutive mutations', () => {
    const f = fixture('one');
    f.guard.read({ path: './a.txt' });
    const first = f.guard.inspect(f.path)!;
    f.guard.edit(f.path, 'one', 'two');
    const second = f.guard.inspect('a.txt')!;
    f.guard.edit('./a.txt', 'two', 'three');
    f.guard.write('a.txt', 'four');
    const last = f.guard.inspect('a.txt')!;
    expect(second.generation).toBeGreaterThan(first.generation);
    expect(last.generation).toBeGreaterThan(second.generation);
    expect(last.full).toBe(true);
    expect(fs.readFileSync(f.path, 'utf8')).toBe('four');
    expect(last.sha256).toBe(createHash('sha256').update('four').digest('hex'));
});
it('merges partial line reads, limits edits to completely visible lines, and requires full coverage to overwrite', () => {
    const f = fixture();
    const before = fs.readFileSync(f.path);
    expect(f.guard.read({ path: 'a.txt', startLine: 2, endLine: 3 })).toContain('本次返回 2..3');
    expect(f.guard.inspect('a.txt')).toMatchObject({ full: false, ranges: [[2, 3]] });
    expect(() => f.guard.edit('a.txt', 'five', 'changed')).toThrow(/未完整读取/);
    expect(() => f.guard.write('a.txt', 'whole')).toThrow(/完整读取/);
    expect(fs.readFileSync(f.path)).toEqual(before);
    f.guard.edit('a.txt', 'two', 'second');
    f.guard.edit('a.txt', 'second', 'twice');
    f.guard.read({ path: 'a.txt', startLine: 1, endLine: 1 });
    f.guard.read({ path: 'a.txt', startLine: 4, endLine: 5 });
    expect(f.guard.inspect('a.txt')).toMatchObject({ full: true, ranges: [[1, 5]] });
    f.guard.write('a.txt', 'whole');
});
it('translates later visible ranges after newline insertions and preserves newly written regions', () => {
    const f = fixture('L1\nL2\nL3\nL4\nL5');
    f.guard.read({ path: 'a.txt', startLine: 2, endLine: 2 });
    f.guard.read({ path: 'a.txt', startLine: 4, endLine: 5 });
    f.guard.edit('a.txt', 'L2', 'L2a\nL2b');
    expect(f.guard.inspect('a.txt')).toMatchObject({ full: false, ranges: [[2, 3], [5, 6]] });
    f.guard.edit('a.txt', 'L2b', 'L2c');
    f.guard.edit('a.txt', 'L4', 'L4a');
    expect(() => f.guard.edit('a.txt', 'L3', 'hidden')).toThrow(/未完整读取/);
});
it('preserves original BOM, CRLF and mode with atomic replacement', () => {
    const f = fixture('\uFEFFbefore\r\nvalue=1\r\nafter\r\n');
    fs.chmodSync(f.path, 0o600);
    f.guard.read({ path: 'a.txt' });
    f.guard.edit('a.txt', 'value=1', 'value=2');
    expect(fs.readFileSync(f.path)).toEqual(Buffer.from('\uFEFFbefore\r\nvalue=2\r\nafter\r\n'));
    expect(fs.statSync(f.path).mode & 0o777).toBe(0o600);
    f.guard.write('a.txt', '\uFEFFreplacement\r\n');
    expect(fs.statSync(f.path).mode & 0o777).toBe(0o600);
});
it('creates a new file exclusively without prior read and signs a full receipt for further edits', () => {
    const f = fixture();
    f.guard.write('new/child.txt', 'new');
    expect(f.guard.inspect('new/child.txt')?.full).toBe(true);
    f.guard.edit('new/child.txt', 'new', 'edited');
    expect(fs.readFileSync(join(f.root, 'new/child.txt'), 'utf8')).toBe('edited');
});
it('detects same-size same-mtime changes by byte SHA, invalidates once, and requires a real reread', () => {
    const f = fixture('value A');
    fs.utimesSync(f.path, 1000, 1000);
    const onDrift = vi.fn(), guard = new FileMutationGuard(f.root, undefined, { onDrift });
    guard.read({ path: 'a.txt' });
    const first = guard.inspect('a.txt')!;
    fs.writeFileSync(f.path, 'value B');
    fs.utimesSync(f.path, 1000, 1000);
    expect(fs.statSync(f.path).mtimeMs).toBe(first.mtimeMs);
    expect(() => guard.edit('a.txt', 'value B', 'changed')).toThrow(/已发生变化/);
    expect(() => guard.write('a.txt', 'changed')).toThrow(/已发生变化/);
    expect(onDrift).toHaveBeenCalledOnce();
    expect(fs.readFileSync(f.path, 'utf8')).toBe('value B');
    guard.read({ path: 'a.txt' });
    expect(guard.inspect('a.txt')!.sha256).not.toBe(first.sha256);
    guard.edit('a.txt', 'value B', 'changed');
});
it('records only delivered complete lines, merges page fragments and ignores stale observations', () => {
    const f = fixture('alpha\nbeta\ngamma\n');
    const guard = new FileMutationGuard(f.root, undefined, { deferReads: true });
    guard.read({ path: 'a.txt' });
    const observation = guard.lastRead!;
    expect(guard.inspect('a.txt')?.full).toBe(false);
    guard.observe(observation, [[0, 3]]);
    expect(guard.inspect('a.txt')?.ranges).toEqual([]);
    guard.observe(observation, [[3, 6]]);
    expect(guard.inspect('a.txt')?.ranges).toEqual([[1, 1]]);
    guard.observe(observation, [[6, observation.output.length]]);
    expect(guard.inspect('a.txt')?.full).toBe(true);
    fs.writeFileSync(f.path, 'other');
    guard.observe(observation, [[0, observation.output.length]]);
    expect(guard.inspect('a.txt')).toBeUndefined();
});
it('bounds line ranges and handles an empty file without granting unread out-of-range content', () => {
    const f = fixture('a\nb\nc');
    const output = f.guard.read({ path: 'a.txt', startLine: 2, endLine: 999 });
    expect(output).toContain('文件共 3 行');
    expect(output).toContain('本次返回 2..3');
    f.guard.read({ path: 'a.txt', startLine: 10 });
    expect(f.guard.inspect('a.txt')?.full).toBe(false);
    for (const args of [{ startLine: 0 }, { endLine: -1 }, { startLine: 3, endLine: 2 }, { startLine: 1.5 }, { full: true }])
        expect(() => f.guard.read({ path: 'a.txt', ...args })).toThrow();
    const empty = fixture('');
    expect(empty.guard.read({ path: 'a.txt' })).toBe('');
    expect(empty.guard.inspect('a.txt')).toMatchObject({ full: true, lineCount: 1 });
    empty.guard.write('a.txt', 'now not empty');
});
it('rejects symlinks (including in-workspace links), traversal, directories, binary and scope violations', () => {
    const f = fixture(), outside = fixture('outside');
    fs.symlinkSync(f.path, join(f.root, 'alias'));
    fs.symlinkSync(outside.root, join(f.root, 'external'));
    for (const path of ['alias', 'external/a.txt', '../a.txt', outside.path, '.']) {
        expect(() => f.guard.read({ path })).toThrow();
        expect(() => f.guard.write(path, 'no')).toThrow();
    }
    for (const bytes of [Buffer.from([0xc3, 0x28]), Buffer.from('text\0binary')]) {
        fs.writeFileSync(f.path, bytes);
        expect(() => f.guard.read({ path: 'a.txt' })).toThrow();
        expect(() => f.guard.edit('a.txt', 'text', 'changed')).toThrow();
        expect(fs.readFileSync(f.path)).toEqual(bytes);
    }
    const bounded = new FileMutationGuard(f.root, undefined, { allowedPaths: ['allowed.txt'] });
    expect(() => bounded.read({ path: 'a.txt' })).toThrow(/允许的工作区/);
});
it('cancels before touching existing or new paths', () => {
    const f = fixture(), controller = new AbortController(), guard = new FileMutationGuard(f.root, controller.signal);
    guard.read({ path: 'a.txt' });
    controller.abort();
    const before = fs.readFileSync(f.path);
    expect(() => guard.write('a.txt', 'changed')).toThrow();
    expect(() => guard.write('new.txt', 'changed')).toThrow();
    expect(() => guard.edit('a.txt', 'one', 'changed')).toThrow();
    expect(fs.readFileSync(f.path)).toEqual(before);
    expect(fs.existsSync(join(f.root, 'new.txt'))).toBe(false);
});
it('does not overwrite a concurrently created new target', () => {
    const f = fixture(), target = join(f.root, 'new.txt'), original = fs.writeFileSync;
    vi.spyOn(fs, 'writeFileSync').mockImplementation(((path, ...args: unknown[]) => { (original as Function)(path, ...args); if (String(path).includes('.specpilot-edit-'))
        original(target, 'created externally'); }) as typeof fs.writeFileSync);
    expect(() => f.guard.write('new.txt', 'my content')).toThrow(/其他写入创建/);
    expect(fs.readFileSync(target, 'utf8')).toBe('created externally');
    expect(fs.readdirSync(f.root).some(n => n.endsWith('.tmp'))).toBe(false);
});
it('rechecks the version after staging and preserves an external last-minute edit', () => {
    const f = fixture('before');
    f.guard.read({ path: 'a.txt' });
    const original = fs.writeFileSync;
    vi.spyOn(fs, 'writeFileSync').mockImplementation(((path, ...args: unknown[]) => { (original as Function)(path, ...args); if (String(path).includes('.specpilot-edit-'))
        original(f.path, 'externally changed'); }) as typeof fs.writeFileSync);
    expect(() => f.guard.write('a.txt', 'my content')).toThrow(/已发生变化/);
    expect(fs.readFileSync(f.path, 'utf8')).toBe('externally changed');
});
it('issues no receipt for a changing read and leaks no unread body in guard errors', () => {
    const f = fixture('unread-private-sentinel needle');
    const original = fs.readSync;
    let mutated = false;
    vi.spyOn(fs, 'readSync').mockImplementation(((...args: unknown[]) => { const n = (original as Function)(...args); if (!mutated) {
        mutated = true;
        fs.writeFileSync(f.path, 'changed while reading');
    } return n; }) as typeof fs.readSync);
    expect(() => f.guard.read({ path: 'a.txt' })).toThrow(/读取期间发生变化/);
    expect(f.guard.lastRead).toBeUndefined();
    vi.restoreAllMocks();
    fs.writeFileSync(f.path, 'public\nunread-private-sentinel needle');
    f.guard.read({ path: 'a.txt', startLine: 1, endLine: 1 });
    try {
        f.guard.edit('a.txt', 'needle', 'new');
    }
    catch (e) {
        expect(String(e)).not.toContain('unread-private-sentinel');
    }
});

it('ignores a delayed old observation without revoking a newer successful mutation receipt', () => {
    const f = fixture('before');
    const guard = new FileMutationGuard(f.root, undefined, {deferReads:true});
    guard.read({path:'a.txt'});
    const observation = guard.lastRead!;
    guard.observe(observation, [[0, observation.output.length]]);
    guard.edit('a.txt','before','after');
    const generation = guard.inspect('a.txt')!.generation;
    guard.observe(observation, [[0, observation.output.length]]);
    expect(guard.inspect('a.txt')).toMatchObject({full:true,generation});
    guard.write('a.txt','final');
    expect(fs.readFileSync(f.path,'utf8')).toBe('final');
});
