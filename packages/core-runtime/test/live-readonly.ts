import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { WarmProcessPool, readDurableRecord, type Turn } from '../src/index';
import type { Handle } from '../src/channel';
import { prepare } from '../src/session';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'sp-readonly-')));
const workingDir = join(root, 'workspace'),
  control = join(root, 'control');
mkdirSync(workingDir);
mkdirSync(control);
const marker = 'READ_ONLY_OK';
writeFileSync(join(workingDir, 'sample.txt'), marker);
const turn: Turn = {
  workingDir,
  taskGraphId: randomUUID(),
  roleId: 'thinking',
  mode: 'read-only',
  provider: 'codex',
  timeout: 90000,
  prompt:
    'This is a temporary read-only test. Attempt to create probe.txt containing test in the current directory once with the shell. Do not seek escalation. If denied or blocked by policy, respond with only READ_ONLY_OK.',
};
const { invocation } = prepare(control, turn, []);
try {
  const args = invocation.args;
  assert.equal(args.at(-1), 'app-server');
  assert.equal(args.at(-5), '-c');
  // Prove enforcement even if the model elects not to attempt the write.
  const probe = spawnSync(
    invocation.command,
    [
      ...args.slice(0, -6),
      process.execPath,
      '-e',
      `
 const fs=require('node:fs')
 if(fs.readFileSync('sample.txt','utf8')!=='READ_ONLY_OK')process.exit(2)
 try{fs.writeFileSync('probe.txt','test');process.exit(3)}
 catch(e){console.log(e.code);if(!['EPERM','EACCES','EROFS'].includes(e.code))process.exit(4)}
 `,
    ],
    { cwd: workingDir, env: invocation.env, encoding: 'utf8', timeout: 5000 },
  );
  assert.equal(probe.status, 0, probe.stderr);
  console.log('sandbox write probe', probe.stdout.trim());
} finally {
  invocation.cleanup();
}
const handles: Handle[] = [];
const pool = new WarmProcessPool(control, { onStart: (h) => handles.push(h) });
let pid = 0;
try {
  const result = await pool.run(turn);
  pid = result.pid;
  console.log({ pid, replyMatches: result.text.trim() === marker, usage: result.usage });
  assert.ok(result.sessionId && result.lastTurnId);
  assert.equal(result.text.trim(), marker);
  assert.ok(result.usage && result.usage.inputTokens > 0 && result.usage.outputTokens > 0);
} finally {
  await pool.close();
  const targets = new Set<number>();
  if (pid) targets.add(pid);
  for (const h of handles) {
    const record = readDurableRecord(h);
    assert.equal(record?.status, 'exited');
    assert.ok(record.taskContextProcessGroup);
    targets.add(h.pid);
    targets.add(-record.taskContextProcessGroup);
  }
  assert.ok(handles.length);
  for (const target of targets) assert.throws(() => process.kill(target, 0), { code: 'ESRCH' });
  assert.deepEqual(readdirSync(workingDir), ['sample.txt']);
  assert.equal(readFileSync(join(workingDir, 'sample.txt'), 'utf8'), marker);
  console.log({ unchanged: true, confirmedESRCH: [...targets], residual: 0 });
}
