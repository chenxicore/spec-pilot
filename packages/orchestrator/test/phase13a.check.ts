import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, realpathSync, readFileSync, writeFileSync, appendFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { agentCatalog, packageCommand, isProvider } from '@specpilot/core-runtime';

import { offlineCatalog } from './catalog-probe';
import { seed } from './repository';
import { fixture } from '../../core-runtime/test/fixture';
import { startBridge } from '../src/index';

test('new commands are discoverable but have no guessed packages; only Pi has a chat driver', () => {
  const entries = agentCatalog.slice(19);
  assert.deepEqual(
    entries.map((a) => a.command),
    [
      'pi',
      'zcode',
      'opencode2',
      'ante',
      'cursor-agent',
      'cline',
      'kimi',
      'crush',
      'vibe',
      'iflow',
      'codebuddy',
      'qoder',
      'cody',
      'cn',
    ],
  );
  for (const item of entries) {
    assert.equal(isProvider(item.id), item.id === 'pi');
    assert.equal(!!item.dual, item.id === 'pi');
    assert.equal(packageCommand(item.id, 'install'), undefined);
  }
});
test('custom CLI trust, user-only config, private env, sandbox, worktree, downgrade and ESRCH', async (t) => {
  const f = fixture(),
    old = process.env.PATH;
  process.env.PATH = offlineCatalog(f.base);
  t.after(() => {
    process.env.PATH = old;
  });
  seed(f.workingDir);
  const b = await startBridge(f.root);
  t.after(() => b.close());
  async function call(path: string, body?: object, method = body ? 'POST' : 'GET', status = 200) {
    const res = await fetch('http://127.0.0.1:' + b.config.port + '/api/' + path, {
      method,
      headers: { authorization: 'Bearer ' + b.config.token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const row = await res.json();
    assert.equal(res.status, status, JSON.stringify(row).slice(0, 240));
    return row;
  }
  const workspaceId = (await call('workspaces', { path: f.workingDir })).id;
  const secret = 'private-probe-1234',
    command = join(f.base, 'tool');
  const program =
    '#!' +
    process.execPath +
    '\n' +
    `
    const key = process.env.PROBE_VALUE;
    process.stdout.write(key.slice(0, 8));
    setTimeout(() => {
      console.log(key.slice(8));
      require("node:fs").writeFileSync("custom.txt",process.argv[2]);
      console.log("PRIVATE_READY");
    }, 120);
    process.stdin.resume();
  `;
  for (const file of [command, join(f.workingDir, 'tool'), join(f.base, 'npx'), join(f.base, 'uvx')])
    writeFileSync(file, program, { mode: 0o700 });
  symlinkSync(command, command + '-link');
  const request = {
    name: 'Test CLI',
    command,
    argv: ['--verbose'],
    trusted: true,
    env: { PROBE_VALUE: secret },
  };
  for (const value of [
    'relative',
    '/bin/sh',
    '/bin/zsh',
    '/bin/bash',
    join(f.base, 'npx'),
    join(f.base, 'uvx'),
    command + '-link',
    join(f.workingDir, 'tool'),
  ])
    await call('local-cli', { ...request, command: value }, 'POST', 400);
  for (const key of [
    'PATH',
    'HOME',
    'NODE_OPTIONS',
    'DYLD_INSERT_LIBRARIES',
    'SP_PORT',
    'SPECPILOT_DESKTOP_DATA_DIR',
  ])
    await call('local-cli', { ...request, env: { [key]: secret } }, 'POST', 400);
  for (const change of [
    { trusted: false },
    { write: true },
    { argv: ['--yolo'] },
    { argv: ['-c', 'sh'] },
    { argv: ['--model', 'a;bad'] },
    { argv: '--verbose' },
  ])
    await call('local-cli', { ...request, ...change }, 'POST', 400);
  const db = b.runner.db;
  const rows = await call('local-cli', request);
  const a = rows.find((r: any) => r.custom);
  assert(!JSON.stringify(rows).includes(secret) && !a.selectable && a.runMode === 'cli' && !isProvider(a.id));
  assert.match(a.sha256, /^[a-f0-9]{64}$/);
  assert(!JSON.stringify(db.prepare('SELECT config FROM local_agents').all()).includes(secret));
  assert(JSON.stringify(db.prepare('SELECT valuesJson FROM agent_private').all()).includes(secret));
  const url = 'local-cli/' + a.id,
    prefs = 'providers/' + a.id;
  await call('local-agents/' + a.id, { write: true }, 'PATCH', 400);
  await call(prefs, { runMode: 'chat' }, 'PATCH', 400);
  await call(prefs, { cliArgs: ['--verbose'] }, 'PATCH', 400);
  await call(prefs, { enabled: false }, 'PATCH');
  const start = { workspaceId, agentId: a.id, isolation: 'worktree' };
  await call('terminal', start, 'POST', 400);
  await call(prefs, { enabled: true }, 'PATCH');
  appendFileSync(command, '\n');
  await call('terminal', start, 'POST', 400);
  assert.equal(b.runner.trees.list().length, 0);
  const edited = await call(url, { ...request, env: undefined, name: 'Changed' }, 'PUT');
  assert.notEqual(edited.find((r: any) => r.custom).sha256, a.sha256);
  const session = await call('terminal', start),
    term = 'terminal/' + session.id;
  assert.notEqual(session.cwd, f.workingDir);
  const terminal = b.runner.terminals.get(session.id);
  for (let i = 0; i < 100 && !terminal.read().text?.includes('PRIVATE_READY'); i++) await wait(50);
  assert.match(terminal.read().text!, /PRIVATE_READY/);
  assert(!JSON.stringify(terminal.since()).includes('private-'));
  assert.equal(readFileSync(join(session.cwd, 'custom.txt'), 'utf8'), '--verbose');
  await call(term, undefined, 'DELETE');
  for (const pid of [session.pid, -session.pid, -session.group])
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  await call(url, undefined, 'DELETE');
  assert.equal(db.prepare('SELECT * FROM agent_private WHERE id=?').get(a.id), undefined);
  if (process.platform !== 'win32') {
    const binary = realpathSync('/bin/cat');
    const result = await call('local-cli', {
      name: 'Native PTY probe',
      trusted: true,
      command: binary,
      argv: [],
    });
    const item = result.find((r: any) => r.custom);
    const native = await call('terminal', { workspaceId, agentId: item.id, isolation: 'local' });
    const t = b.runner.terminals.get(native.id);
    t.send({ input: 'NATIVE_PTY_OK' });
    for (let i = 0; i < 100 && !t.read().text?.includes('NATIVE_PTY_OK'); i++) await wait(40);
    assert.match(t.read().text!, /NATIVE_PTY_OK/);
    await call('terminal/' + native.id, undefined, 'DELETE');
    for (const pid of [native.pid, -native.pid, -native.group])
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    console.log({ binary, pid: native.pid, group: native.group, esrch: true });
  }
  await call('local-cli', request);
  db.exec(readFileSync(new URL('phase13a-down.sql', import.meta.url), 'utf8'));
  assert.equal(db.prepare('SELECT * FROM agent_private').get(), undefined);
  await call('local-cli', request);
  assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 13);
});

test('CLI discovery skips missing tools, coalesces scans and drains a timed-out version group', async (t) => {
  if (process.platform === 'win32') return t.skip('POSIX group');
  const f = fixture(),
    old = process.env.PATH;
  process.env.PATH = f.base;
  t.after(() => {
    process.env.PATH = old;
  });
  const probe = join(f.base, 'pi');
  const trace = join(f.base, 'calls');
  writeFileSync(
    probe,
    '#!/bin/sh\n[ "$1" = "--prepare" ] && exit 0\necho "$$ $1" >> "' + trace + '"\n/bin/sleep 10\n',
    { mode: 0o700 },
  );
  // Separate first-execution OS scanning from the slow process-group test.
  execFileSync(probe, ['--prepare'], { timeout: 5000 });
  const b = await startBridge(f.root);
  t.after(() => b.close());
  const get = async (path: string) => {
    const res = await fetch('http://127.0.0.1:' + b.config.port + '/api/' + path, {
      headers: { authorization: 'Bearer ' + b.config.token },
    });
    assert.equal(res.status, 200);
    return res.json();
  };
  const pending = Promise.all([get('providers'), get('providers')]);
  let finished = false;
  void pending.then(() => {
    finished = true;
  });
  for (let i = 0; i < 80 && !existsSync(trace); i++) await wait(10);
  assert.deepEqual(await get('health'), { ok: true });
  assert(!finished);
  const [rows] = await pending;
  const pi = rows.find((r: any) => r.id === 'pi');
  assert.equal(pi.executable, true);
  assert.equal(pi.version, undefined);
  assert.equal(rows.find((r: any) => r.id === 'zcode').executable, false);
  await get('providers');
  const line = readFileSync(trace, 'utf8');
  assert.match(line, /^\d+ --version\n$/);
  const pid = parseInt(line, 10);
  for (const n of [pid, -pid]) assert.throws(() => process.kill(n, 0), { code: 'ESRCH' });
});

test('CLI version homes are private and removed after normal and timed-out process groups exit', async (t) => {
  if (process.platform === 'win32') return t.skip('POSIX group');
  const f = fixture();
  const dir = join(f.root, 'probe');
  const bin = join(f.base, 'bin');
  const trace = join(f.base, 'homes');
  const old = process.env.PATH;
  mkdirSync(bin);
  for (const name of ['Library', '.copilot', '.grok', '.local', 'codex-home', 'other']) {
    mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(join(dir, name, 'keep'), name);
  }
  const sentinel = join(f.workingDir, 'keep');
  writeFileSync(sentinel, 'outside');
  symlinkSync(f.workingDir, join(dir, 'Library', 'link'));
  for (const name of ['copilot', 'grok']) {
    const file = join(bin, name);
    writeFileSync(file, [
      '#!/bin/sh', '[ "$1" = "--version" ] || exit 0',
      '/bin/mkdir -p "$HOME/Library/Caches" || exit 1',
      'echo junk > "$HOME/Library/Caches/probe-junk" || exit 1',
      'echo "$$ $HOME" >> "' + trace + '"',
      name === 'grok' ? '/bin/sleep 10' : 'echo 1.2.3', '',
    ].join('\n'), { mode: 0o700 });
    execFileSync(file, ['--prepare'], { timeout: 5000 });
  }
  process.env.PATH = bin;
  t.after(() => { process.env.PATH = old; });
  const bridge = await startBridge(f.root);
  t.after(() => bridge.close());
  assert.deepEqual(readdirSync(dir).sort(), ['codex-home', 'other']);
  const res = await fetch('http://127.0.0.1:' + bridge.config.port + '/api/providers', {
    headers: { authorization: 'Bearer ' + bridge.config.token },
  });
  assert.equal(res.status, 200);
  const rows = await res.json();
  assert.equal(rows.find((r: any) => r.id === 'copilot').version, '1.2.3');
  assert.equal(rows.find((r: any) => r.id === 'grok').version, undefined);
  const homes = readFileSync(trace, 'utf8').trim().split('\n').map((line) => {
    const pid = parseInt(line, 10);
    const home = line.slice(line.indexOf(' ') + 1);
    assert(home.startsWith(join(dir, 'cli-')));
    for (const n of [pid, -pid]) assert.throws(() => process.kill(n, 0), { code: 'ESRCH' });
    assert(!existsSync(home));
    return home;
  });
  assert.equal(new Set(homes).size, 2);
  assert.deepEqual(readdirSync(dir).sort(), ['codex-home', 'other']);
  assert.equal(readFileSync(sentinel, 'utf8'), 'outside');
});

test('Bridge refuses a symlink in place of its probe directory before cleanup', async () => {
  const f = fixture();
  mkdirSync(f.root);
  mkdirSync(join(f.workingDir, 'Library'));
  symlinkSync(f.workingDir, join(f.root, 'probe'));
  await assert.rejects(startBridge(f.root), /Unsafe probe directory/);
  assert(existsSync(join(f.workingDir, 'Library')));
});
