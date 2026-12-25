import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { pointerName, readPointer } from '../../orchestrator/src/discovery';
const base = realpathSync(mkdtempSync(join(tmpdir(), 'sp-cli-cold-')));
const root = join(base, 'data'),
  workspace = join(base, 'workspace');
mkdirSync(workspace);
const bin = fileURLToPath(new URL('../bin/specpilot.mjs', import.meta.url));
const run = (args: string[]) =>
  JSON.parse(
    execFileSync(bin, args, {
      env: { ...process.env, SPECPILOT_DESKTOP_DATA_DIR: root },
      cwd: workspace,
      timeout: 18000,
      encoding: 'utf8',
    }),
  );
assert.ok(!existsSync(join(root, pointerName)));
const info = run(['open', workspace]);
const runtime = readPointer(root)!;
const ps = (pid: number, field: string) =>
  execFileSync('/bin/ps', ['-p', String(pid), '-o', field + '='], { encoding: 'utf8' }).trim();
const parent = Number(ps(runtime.pid, 'ppid'));
assert.ok(parent > 1 && ps(parent, 'comm').endsWith('Electron'));
try {
  assert.equal(info.path, workspace);
  const status = run(['status', '--json']);
  assert.equal(status.pid, runtime.pid);
  assert.equal(status.workspaces[0].path, workspace);
} finally {
  // Only the Electron parent of this test's private, newly discovered Bridge.
  if (Number(ps(runtime.pid, 'ppid')) === parent) process.kill(parent, 'SIGTERM');
}
for (let i = 0; i < 100; i++) {
  try {
    process.kill(runtime.pid, 0);
  } catch {
    break;
  }
  await delay(100);
}
assert.throws(() => process.kill(runtime.pid, 0), { code: 'ESRCH' });
assert.ok(!existsSync(join(root, pointerName)));
console.log({ coldOpen: true, registered: true, pointerRemoved: true, bridgeExited: true });
