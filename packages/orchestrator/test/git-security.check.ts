import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { managedWrite } from '@specpilot/core-runtime';
import { repository } from './repository';
import { git, checkpoint, patch, ref } from '../src/worktree/git';
import { liveDiff } from '../src/files';
test('managed writes preserve Git metadata and attributes while code and Git reads work', () => {
  const f = repository(),
    cwd = f.workingDir;
  f.db.close();
  // On Linux, bwrap protects existing .gitattributes without creating phantom files in cwd.
  if (process.platform === 'linux') writeFileSync(join(cwd, '.gitattributes'), '');
  const inv = managedWrite(
    process.execPath,
    [
      '-e',
      `const fs=require('fs');for(const p of ['.git/config','.git/hooks/empty','.git/info/empty','.git/index','.gitattributes','normal.txt']){try{fs.closeSync(fs.openSync(p,'a'));console.log(p,'writable')}catch(e){console.log(p,e.code)}}require('child_process').execFileSync('git',['rev-parse','HEAD'])`,
    ],
    { cwd, env: { PATH: process.env.PATH }, network: 'local' },
  );
  try {
    const out = execFileSync(inv.command, inv.args, { cwd, env: inv.env, timeout: 5000 }).toString();
    console.log(out);
    assert.equal(out.match(/EPERM|EACCES|EROFS/g)?.length, 5);
    assert.match(out, /normal.txt writable/);
  } finally {
    inv.cleanup();
  }
});
for (const [section, key, attribute] of [
  ['filter', 'clean', 'filter'],
  ['diff', 'textconv', 'diff'],
])
  test('host denies ' + section + ' driver before Git executes it', async () => {
    const f = repository(),
      cwd = f.workingDir;
    f.db.close();
    const base = ref(cwd);
    writeFileSync(join(cwd, 'file.txt'), 'change');
    writeFileSync(join(cwd, '.gitattributes'), `*.txt ${attribute}=evil\n`);
    appendFileSync(join(cwd, '.git/config'), `\n[${section} "evil"]\n ${key} = touch sentinel\n`);
    for (const action of [
      () => git(cwd, ['status']),
      () => checkpoint(cwd, base, 'test-secret'),
      () => patch(cwd, base, base),
    ])
      assert.throws(action, /Unsafe Git/);
    await liveDiff(cwd, 'test-secret').catch(() => {});
    assert.equal(existsSync(join(cwd, 'sentinel')), false);
  });
