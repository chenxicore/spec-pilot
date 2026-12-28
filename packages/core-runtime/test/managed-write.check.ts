import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fixture } from './fixture';
import { managedCodex, managedWrite } from '../src/managed-write';
import { executable } from '../src/providers';
import { confirmed, selectProfile, profileFlags } from '../src/codex-profile';
for (const kind of ['codex', 'provider'])
  test(kind + ' managed write Git deny with normal code writes and read-only rev-parse', () => {
    const { workingDir: cwd } = fixture();
    execFileSync('git', ['init', '-q'], { cwd });
    mkdirSync(join(cwd, 'sub/.git'), { recursive: true });
    // On Linux, bwrap read-only mounts protect existing root and nested Git metadata
    // without creating phantom mountpoint files inside a user's repository.
    if (process.platform === 'linux') {
      writeFileSync(join(cwd, '.gitattributes'), '');
      writeFileSync(join(cwd, 'sub/.gitattributes'), '');
    }
    const env = { PATH: process.env.PATH };
    const args = [
      '-e',
      `const fs=require('node:fs');for(const p of ['.git/config','.git/hooks/empty','.git/info/empty','.gitattributes','sub/.git/config','sub/.gitattributes','code.js'])try{fs.closeSync(fs.openSync(p,'a'));console.log(p,'writable')}catch(e){console.log(p,e.code)}require('node:child_process').execFileSync('git',['rev-parse','--show-toplevel'])`,
    ];
    const inv =
      kind === 'codex'
        ? managedCodex(process.execPath, args, cwd, env)
        : managedWrite(process.execPath, args, { cwd, env, network: 'local' });
    try {
      const out = execFileSync(inv.command, inv.args, { env: inv.env, cwd, timeout: 3000 }).toString();
      console.log(kind, out);
      assert.equal(out.match(/EPERM|EACCES|EROFS/g)?.length, 6);
      assert.match(out, /code.js writable/);
    } finally {
      inv.cleanup();
    }
  });

test('named profile binds both thread methods and each turn to the exact workspace', () => {
  for (const method of ['thread/start', 'thread/resume', 'turn/start']) {
    const params = {
      cwd: '/workspace',
      sandbox: 'workspace-write',
      sandboxPolicy: {},
      approvalPolicy: 'never',
    };
    assert.deepEqual(selectProfile({ method, params }, 'sp').params, {
      cwd: params.cwd,
      approvalPolicy: 'never',
      permissions: 'sp',
    });
  }
  const ack = {
    activePermissionProfile: { id: 'sp', extends: null },
    cwd: '/workspace',
    runtimeWorkspaceRoots: ['/workspace'],
  };
  assert(confirmed(ack, 'sp', ack.cwd));
  for (const change of [
    { cwd: '/other' },
    { runtimeWorkspaceRoots: ['/workspace', '/other'] },
    { activePermissionProfile: null },
    { activePermissionProfile: { id: 'sp', extends: 'other' } },
  ])
    assert(!confirmed({ ...ack, ...change }, 'sp', ack.cwd));
  assert(!confirmed(ack, 'wrong', ack.cwd));
});
test('macOS native Codex tool sandbox: Git and nested names protected, code writable, no extra roots or network', (t) => {
  const command = executable('codex');
  if (!command || process.platform !== 'darwin') return t.skip('requires native macOS Codex');
  const { workingDir: cwd } = fixture();
  execFileSync('git', ['init', '-q'], { cwd });
  mkdirSync(join(cwd, 'sub/.git'), { recursive: true });
  const inv = managedCodex(command, ['app-server'], cwd, process.env);
  if (!('profile' in inv)) return t.skip('requires signed native CLI');
  const probe = `const fs=require('node:fs');
 for(const file of ['.git/config','.git/hooks/x','.git/info/x','.git/index','.gitattributes','sub/.git/config','sub/.gitattributes','sub/.GITATTRIBUTES','../outside','ok.js']){
 try{fs.closeSync(fs.openSync(file,'a'));console.log(file,'writable')}catch(e){console.log(file,e.code)}}
 require('node:child_process').execFileSync('git',['rev-parse','--show-toplevel']);
 require('node:net').createServer().on('error',e=>console.log('network',e.code)).listen(0,'127.0.0.1',function(){this.close();console.log('network allowed')});`;
  const output = execFileSync(
    command,
    [
      'sandbox',
      ...profileFlags(String(inv.profile)),
      '-P',
      String(inv.profile),
      process.execPath,
      '-e',
      probe,
    ],
    { cwd, timeout: 10000 },
  ).toString();
  console.log(output);
  assert.equal(output.match(/EPERM|EACCES/g)?.length, 10);
  assert.match(output, /ok.js writable/);
  assert.match(output, /network (EPERM|EACCES)/);
});

import { symlinkSync, writeFileSync, unlinkSync } from 'node:fs';
import { applyLinuxGitProtection, findBwrap, probeLinuxSandbox } from '../src/managed-write';
import { safeLinuxPath } from '../src/acp-host';

test('Linux Git protection: optional attributes, git directory and worktree file, config append and symlink rejection', () => {
  const cwd = fixture().workingDir;
  const git = join(cwd, '.git'), attr = join(cwd, '.gitattributes');
  const protect = () => applyLinuxGitProtection({
    command: 'bwrap', args: ['--', 'git'],
    env: { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'color.ui', GIT_CONFIG_VALUE_0: 'false' },
  }, cwd, '/opt/bin/bwrap');
  writeFileSync(git, 'gitdir: /elsewhere');
  const inv = protect();
  assert.deepEqual(inv.args, ['--ro-bind', git, git, '--', 'git']);
  assert.equal(inv.command, '/opt/bin/bwrap');
  assert.deepEqual(inv.env, {
    GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'color.ui', GIT_CONFIG_VALUE_0: 'false',
    GIT_CONFIG_KEY_1: 'core.attributesFile', GIT_CONFIG_VALUE_1: '/dev/null',
  });
  unlinkSync(git);
  symlinkSync(cwd, git);
  assert.throws(protect, /protection/);
  unlinkSync(git);
  mkdirSync(git);
  symlinkSync(git, attr);
  assert.throws(protect, /protection/);
  unlinkSync(attr);
  writeFileSync(attr, '');
  assert.deepEqual(protect().args, ['--ro-bind', git, git, '--ro-bind', attr, attr, '--', 'git']);
  const nestedGit = join(cwd, 'sub/.git'),
    nestedAttr = join(cwd, 'sub/.gitattributes');
  mkdirSync(nestedGit, { recursive: true });
  writeFileSync(nestedAttr, '');
  assert.deepEqual(protect().args, [
    '--ro-bind',
    git,
    git,
    '--ro-bind',
    attr,
    attr,
    '--ro-bind',
    nestedGit,
    nestedGit,
    '--ro-bind',
    nestedAttr,
    nestedAttr,
    '--',
    'git',
  ]);
  unlinkSync(nestedAttr);
  symlinkSync(attr, nestedAttr);
  assert.throws(protect, /protection/);
});

test('Linux path and bwrap probe: absolute PATH only, missing, restricted and generic failures distinguished', () => {
  const { base } = fixture();
  assert.equal(safeLinuxPath('/nvm/bin:.:relative::/pnpm:/home/u/.local/bin:/nvm/bin:/bad\npath'),
    '/nvm/bin:/pnpm:/home/u/.local/bin:/usr/local/bin:/usr/bin:/bin');
  const binary = join(base, 'bwrap');
  const missing = probeLinuxSandbox(binary);
  assert(!missing.ok && missing.reason === 'bwrap-missing');
  writeFileSync(binary, '#!/bin/sh\necho "Creating new user namespace failed: Operation not permitted" >&2\nexit 1', { mode: 0o700 });
  assert.equal(findBwrap('.:' + base), binary);
  const restricted = probeLinuxSandbox(binary);
  assert(!restricted.ok && restricted.reason === 'userns-restricted');
  writeFileSync(binary, '#!/bin/sh\nexit 1');
  const failed = probeLinuxSandbox(binary);
  assert(!failed.ok && failed.reason === 'probe-failed');
});
