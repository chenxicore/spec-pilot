import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { repository, seed } from './repository';
import { WorktreeManager, strategy } from '../src/worktree';
import { populateCopy, verifyCopy } from '../src/worktree/copy';
import { checkpoint, git } from '../src/worktree/git';
import { file, liveDiff, safe, snapshot } from '../src/files';
import { containsCredentialMarker, readDurableRecord, redactAgentCallText } from '@specpilot/core-runtime';
test('worktree: two isolated branches, sandbox bootstrap, preview ports, conflict and recovery', async (c) => {
  const f = repository(),
    m = new WorktreeManager(f.db, f.root, 'test-token');
  c.after(async () => {
    await m.close();
    f.db.close();
  });
  assert.equal(strategy(f.workingDir, { feature: true }), 'isolated');
  assert.equal(strategy(f.workingDir, { concurrent: true, readOnly: true }), 'direct');
  const [a, b] = await Promise.all(
    [1, 2].map(() =>
      m.create(f.graphId, f.workingDir, {
        bootstrap: { command: process.execPath, args: ['-e', "require('fs').writeFileSync('boot','ok')"] },
      }),
    ),
  );
  assert.notEqual(a.port, b.port);
  assert.notEqual(a.branch, b.branch);
  for (const t of [a, b]) assert.equal(m.get(t.id).branch, 'specpilot/' + t.id);
  f.db.prepare('UPDATE worktrees SET branch=? WHERE id=?').run('codex/' + a.id, a.id);
  assert.throws(() => m.get(a.id), /失效/);
  f.db.prepare('UPDATE worktrees SET branch=? WHERE id=?').run(a.branch, a.id);
  const groups: number[] = [];
  for (const t of [a, b]) {
    assert.equal(readFileSync(join(t.path, 'boot'), 'utf8'), 'ok');
    writeFileSync(join(t.path, 'same.txt'), t.id);
    const url = await m.preview(t.id, {
      command: process.execPath,
      args: [
        '-e',
        "require('http').createServer((q,r)=>r.end(process.env.PORT)).listen(+process.env.PORT,'127.0.0.1')",
      ],
    });
    let value = '';
    for (let i = 0; i < 60 && !value; i++) {
      await wait(50);
      value = await fetch(url)
        .then((r) => r.text())
        .catch(() => '');
    }
    assert.equal(value, String(t.port));
    groups.push(readDurableRecord(JSON.parse(m.get(t.id).handle!))!.taskContextProcessGroup!);
  }
  assert.ok(!existsSync(join(f.workingDir, 'same.txt')));
  const one = await m.merge(a.id, m.fingerprint(a.id));
  assert.equal(one.conflicts.length, 0);
  const two = await m.merge(b.id, m.fingerprint(b.id));
  assert.ok(two.conflicts.includes('same.txt'));
  assert.equal(readFileSync(join(f.workingDir, 'same.txt'), 'utf8'), a.id);
  m.prepareResolution(b.id);
  writeFileSync(join(b.path, 'same.txt'), 'resolved');
  await m.merge(b.id, m.fingerprint(b.id));
  assert.equal(readFileSync(join(f.workingDir, 'same.txt'), 'utf8'), 'resolved');
  assert.equal(m.list().length, 0);
  for (const group of groups) assert.throws(() => process.kill(-group, 0), { code: 'ESRCH' });
  console.log({ ports: [a.port, b.port], conflicts: two.conflicts, groups });
});

test('pnpm bootstrap is opt-in; explicit failure discards the worktree', async (t) => {
  const f = repository();
  const m = new WorktreeManager(f.db, f.root, 'test-token');
  const old = process.env.PATH;
  t.after(async () => {
    process.env.PATH = old;
    await m.close();
    f.db.close();
  });
  writeFileSync(join(f.workingDir, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
  seed(f.workingDir, 'pnpm-lock.yaml');
  writeFileSync(join(f.base, 'corepack'), '#!/bin/sh\necho "$*" > boot\n', { mode: 0o700 });
  process.env.PATH = f.path;
  const plain = await m.create(f.graphId, f.workingDir);
  assert(!existsSync(join(plain.path, 'boot')));
  await m.discard(plain.id);
  const opted = await m.create(f.graphId, f.workingDir, { bootstrap: true });
  assert.equal(readFileSync(join(opted.path, 'boot'), 'utf8').trim(),
    'pnpm install --offline --frozen-lockfile --ignore-scripts');
  await m.discard(opted.id);
  await assert.rejects(m.create(f.graphId, f.workingDir, {
    bootstrap: { command: process.execPath, args: ['-e', 'process.exit(1)'] },
  }), /离线初始化失败/);
  assert.equal(m.list().length, 0);
});

test('source arrows and comparisons survive reads, diff and checkpoint; credential values do not', async (t) => {
  const f = repository(), secrets = ['explicit-test-value'];
  const m = new WorktreeManager(f.db, f.root, secrets[0]);
  t.after(async () => {
    await m.close();
    f.db.close();
  });
  const tree = await m.create(f.graphId, f.workingDir);
  const path = 'source.ts', full = join(tree.path, path);
  const source = [
    'const codeLines = new Set(tokens.map(token => token.line))',
    'if (token === expected) return true; password == null; token !== expected;',
    'password == null; secret == null; secrets.map(secret => secret.id);',
    'token !== expected; password != value; token===expectedLongIdentifier;',
    'createToken = (name, value) => name;',
    'const mime = { "application/vnd.etsi.timestamp-token": {} };',
    'const require_cookie = () => {}; require_cookie = __commonJS;',
    '// Authorization: Bearer token',
    '// Basic authentication',
  ].join('\n');
  assert.equal(redactAgentCallText(source), source);
  const code = [
    source,
    'const token = req.headers.authorization; this.token = token; return { token: nextToken };',
    'type Auth = { token: string; password?: string };',
    'let password = ""; const cfg = { secret: false, cookie: true };',
    'const secret = process.env.CLIENT_SECRET; token = getToken();',
    'token = nextToken',
    'token = authorizationFromHeader',
    'const query = /^\\?token=[A-Za-z0-9_-]{12}$/;',
    'const options = { password: null, token: undefined, secret: "YOUR_SECRET" };',
  ].join('\n');
  assert.equal(containsCredentialMarker(code), false);
  assert(safe(Buffer.from(code), secrets));
  writeFileSync(full, code);
  assert.equal(file(tree.path, path, secrets).toString(), code);
  const diff = await liveDiff(tree.path, secrets);
  for (const line of code.split('\n')) assert(diff?.files[0].diff.includes('+' + line));
  const checkpoint = m.fingerprint(tree.id);
  assert.equal(m.inspect(tree.id).tree, checkpoint);
  assert.deepEqual(m.inspect(tree.id).paths, [path]);
  for (const value of [
    'token=xxx', 'token: "xxx"', 'token = "real_secret_value_123456"',
    'api_key: abcdef1234567890', 'api_key=exampleValue', 'password="123456"', 'password=hunter2',
    'AKIA' + 'X'.repeat(16), 'Authorization: Basic ZGVtbzpwYXNz',
    'eyJ' + 'a'.repeat(20) + '.' + 'b'.repeat(20) + '.' + 'c'.repeat(20),
    'Authorization: Bearer eyJ' + 'a'.repeat(20), 'https://example.org/?signature=opaque123',
    'Authorization: Bearer xxx', 'sk-' + 'a'.repeat(24), 'ghp_' + 'b'.repeat(36),
    '-----BEGIN PRIVATE KEY-----\nprivate-test-value\n-----END PRIVATE KEY-----',
    'https://demo:pass@example.org', 'https://example.org/?signature=opaque', secrets[0],
  ]) {
    assert(containsCredentialMarker(value, secrets));
    assert(!safe(Buffer.from(value), secrets));
    writeFileSync(full, value);
    assert.throws(() => file(tree.path, path, secrets), /文件已隐藏/);
    assert.throws(() => m.fingerprint(tree.id), /文件已隐藏/);
    assert.deepEqual((await liveDiff(tree.path, secrets))?.files, []);
  }
  assert(!safe(Buffer.from('{"to\\u006ben":"assigned-value"}'), secrets));
});

test('projection: omit excluded inputs only on read; verify every projected byte after checks', async t => {
  const { workingDir: cwd, base, db } = repository();
  t.after(() => { db.close(); rmSync(base, { recursive: true, force: true }); });
  const hidden = 'sk-' + 'z'.repeat(36), large = Buffer.alloc(2 ** 21 + 1);
  const secrets = ['private-token-123456789'];
  writeFileSync(join(cwd, 'normal.ts'), 'original');
  writeFileSync(join(cwd, 'hidden.ts'), hidden);
  writeFileSync(join(cwd, 'large.bin'), large);
  writeFileSync(join(cwd, secrets[0]), 'unsafe name');
  seed(cwd, '.');
  assert.throws(() => file(cwd, 'hidden.ts', secrets), /文件已隐藏/);
  assert.throws(() => file(cwd, 'large.bin', secrets), /文件不可用/);
  const files = [...(await snapshot(cwd)).keys(), 'missing.ts'];
  for (const tree of [undefined, checkpoint(cwd, 'HEAD', secrets)]) {
    const target = join(base, tree ? 'review' : 'lead');
    const copy = populateCopy(cwd, target, files, secrets, tree);
    assert.deepEqual([...copy.hashes.keys()].sort(), ['fixture-behavior.json', 'normal.ts']);
    for (const path of ['hidden.ts', 'large.bin', secrets[0]]) assert(!existsSync(join(target, path)));
    writeFileSync(join(target, 'build.out'), 'ok');
    verifyCopy(copy, secrets);
    const path = join(target, 'normal.ts');
    for (const bytes of ['modified', hidden, large]) {
      writeFileSync(path, bytes);
      assert.throws(() => verifyCopy(copy, secrets));
    }
    rmSync(path);
    assert.throws(() => verifyCopy(copy, secrets), { code: 'ENOENT' });
  }
});

test('projection: text=auto uses exact LF checkpoint blobs even after source replacement', t => {
  const { workingDir: cwd, base, db } = repository();
  t.after(() => { db.close(); rmSync(base, { recursive: true, force: true }); });
  writeFileSync(join(cwd, '.gitattributes'), '* text=auto\n');
  seed(cwd, '.');
  writeFileSync(join(cwd, 'a b.ts'), 'one\r\ntwo\r\n');
  const binary = Buffer.from([0, 10, 255, 13, 10]);
  writeFileSync(join(cwd, 'bytes'), binary);
  const tree = checkpoint(cwd, 'HEAD', []);
  writeFileSync(join(cwd, 'a b.ts'), 'later');
  rmSync(join(cwd, 'bytes'));
  const copy = populateCopy(cwd, join(base, 'review'), [], [], tree);
  assert.equal(readFileSync(join(copy.target, 'a b.ts'), 'utf8'), 'one\ntwo\n');
  assert.deepEqual(readFileSync(join(copy.target, 'bytes')), binary);
  verifyCopy(copy, []);
});

test('projection: ignored links and gitlinks are skipped before type checks; visible ones fail closed', t => {
  const { workingDir: cwd, base, db } = repository();
  t.after(() => { db.close(); rmSync(base, { recursive: true, force: true }); });
  const link = git(cwd, ['hash-object', '-w', '--stdin'], Buffer.from('../outside')).toString().trim();
  const head = git(cwd, ['rev-parse', 'HEAD']).toString().trim();
  function entry(mode: string, oid: string, path: string) {
    git(cwd, ['update-index', '--add', '--cacheinfo', mode, oid, path]);
    return git(cwd, ['write-tree']).toString().trim();
  }
  entry('120000', link, '.github/link');
  const tree = entry('160000', head, '.github/module');
  const project = (tree: string) => populateCopy(cwd, join(base, 'review'), [], [], tree);
  assert.equal(project(tree).hashes.size, 0);
  assert.throws(() => project(entry('120000', link, 'visible')), /不支持的文件类型/);
  assert.throws(() => project(entry('160000', head, 'visible')), /不支持的文件类型/);
  if (process.platform !== 'win32') {
    symlinkSync(join(cwd, 'fixture-behavior.json'), join(cwd, 'visible'));
    assert.throws(() => populateCopy(cwd, join(base, 'lead'), ['visible'], []), /文件越界/);
  }
});
