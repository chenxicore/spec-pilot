import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { once } from 'node:events';
import { spawnSync, spawn } from 'node:child_process';
import { fixture } from '../../core-runtime/test/fixture';
import { executionSandboxStatus, findExecutable, managedWrite, sandboxedInvocation } from '@specpilot/core-runtime';
import { cliLaunch } from '../../../src/server/process/cli-launch.mjs';
import { descendants, drainWindowsTree, treeGone } from '../../../src/server/process/process-tree.mjs';
import { allowed, directoryTree, file, safe } from '../src/files';
import { protect } from '../src/db';
import { Terminals } from '../src/terminal';
import { startBridge } from '../src/index';

test('Windows process tree retains observed orphans, not unrelated processes or reused PIDs', () => {
  const rows = [{ id: 3, ppid: 2, born: 2 }, { id: 2, ppid: 1, born: 1 },
    { id: 4, ppid: 3, born: 3 }, { id: 5, ppid: 1, born: 4 }];
  const first = descendants(2, rows);
  assert.deepEqual([...first.keys()], [2, 3, 4]);
  assert.deepEqual([...descendants(2, [rows[2], rows[3]], first).keys()], [4]);
  assert.equal(descendants(2, [{ id: 2, ppid: 1, born: 9 }], first).size, 0);
  assert.equal(descendants(2, [{ id: 2, ppid: 1, born: 9 }, rows[0]]).size, 1);
});

test('Windows CLI uses literal arguments, rejects batch expansion and resolves installed suffixes', t => {
  const path = 'C:\\Program Files\\Tools\\codex.cmd';
  const cli = cliLaunch(path, ['login', 'status'], 'win32');
  assert(cli.windowsVerbatimArguments);
  assert.deepEqual(cli.args, ['/d', '/v:off', '/s', '/c', '""' + path + '" "login" "status""']);
  for (const value of ['a&b', 'a|b', 'a>file', '%PATH%', '!X!', 'a^b', 'a"b', 'a\r\nb'])
    assert.throws(() => cliLaunch(path, [value], 'win32'));
  assert.throws(() => cliLaunch('relative.bat', [], 'win32'));
  assert.equal(cliLaunch('tool.exe', ['a&b'], 'win32').windowsVerbatimArguments, false);
  if (process.platform === 'win32') {
    const { base } = fixture();
    t.after(() => rmSync(base, { recursive: true, force: true }));
    const dir = join(base, 'tools with spaces');
    mkdirSync(dir);
    for (const ext of ['bat', 'cmd', 'exe']) {
      const path = join(dir, 'demo.' + ext);
      writeFileSync(path, '@echo %~1\r\n');
      assert.equal(findExecutable('demo', dir), realpathSync.native(path));
      if (ext === 'exe') continue;
      const cli = cliLaunch(path, ['one two']);
      const run = spawnSync(cli.file, cli.args, { windowsVerbatimArguments: cli.windowsVerbatimArguments,
        encoding: 'utf8', timeout: 5000 });
      assert.equal(run.status, 0);
      assert.equal(run.stdout.trim(), 'one two');
    }
  }
});

test('host paths and CRLF: nested file keys use /, confidential data stays hidden', async t => {
  const f = fixture();
  t.after(() => rmSync(f.base, { recursive: true, force: true }));
  const dir = join(f.workingDir, 'nested');
  mkdirSync(dir);
  const text = 'tokens.map(token => token.line)\r\n';
  writeFileSync(join(dir, 'demo.js'), text);
  const secret = 'const password = "real_secret_value_123456";\r\n';
  writeFileSync(join(dir, 'hidden.js'), secret);
  assert(!safe(Buffer.from(secret), []));
  assert.equal(file(f.workingDir, 'nested/demo.js', []).toString(), text);
  const list = (await directoryTree(f.workingDir, [])).entries.map(e => e.path);
  assert(list.includes('nested/demo.js') && !list.includes('nested/hidden.js'));
  assert.throws(() => protect('C:\\data\\.SpecPilot\\private'));
  assert(!allowed('..\\private'));
  if (process.platform === 'win32')
    for (const bad of ['C:relative', 'dir/file:stream', 'aux.txt', 'dir./file', 'NODE_MODULES/file'])
      assert(!allowed(bad));
});

if (process.platform === 'win32') {
  test('Windows auto private TEMP and required fails closed', t => {
    const f = fixture();
    const old = process.env.SPECPILOT_EXECUTION_SANDBOX;
    t.after(() => {
      if (old === undefined) delete process.env.SPECPILOT_EXECUTION_SANDBOX;
      else process.env.SPECPILOT_EXECUTION_SANDBOX = old;
      rmSync(f.base, { recursive: true, force: true });
    });
    process.env.SPECPILOT_EXECUTION_SANDBOX = 'auto';
    const inv = sandboxedInvocation('node', ['--test'], f.workingDir);
    assert.equal(inv.status.kind, 'workspace-boundary');
    assert.match(inv.status.detail, /无 OS 文件写入隔离/);
    const temp = inv.env.TEMP!;
    assert(temp && temp !== process.env.TEMP && existsSync(temp));
    assert.equal(inv.env.TMPDIR, temp);
    inv.cleanup();
    assert(!existsSync(temp));
    process.env.SPECPILOT_EXECUTION_SANDBOX = 'required';
    assert(!executionSandboxStatus().available);
    assert.throws(() => sandboxedInvocation('node', [], f.workingDir));
    assert.throws(() => managedWrite('node', [], { cwd: f.workingDir, env: {}, network: 'local' }));
  });

  test('Windows actual parent and child both exit before tree drain returns', async t => {
    const script = "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});process.send(c.pid);";
    const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    t.after(async () => { if (child.pid && !treeGone(child.pid)) await drainWindowsTree(child.pid); });
    const [pid] = await once(child, 'message');
    assert(Number.isSafeInteger(pid) && pid > 1);
    await drainWindowsTree(child.pid!);
    for (const id of [pid, child.pid]) assert.throws(() => process.kill(id, 0), { code: 'ESRCH' });
  });

  test('Windows local Bridge, workspace, ConPTY and supervised shutdown', { timeout: 45_000 }, async t => {
    const f = fixture();
    const b = await startBridge(f.root);
    const terms = new Terminals(f.root, b.config.token);
    t.after(async () => { try { await terms.shutdown(); } finally { await b.close(); } });
    assert(b.addWorkspace(f.workingDir).id);
    assert.equal(b.runner.db.prepare('PRAGMA user_version').get()?.user_version, 14);
    const session = await terms.open(f.workingDir, f.workingDir);
    await terms.close(session.id);
    assert(treeGone(session.pid) && treeGone(session.group));
  });
}
