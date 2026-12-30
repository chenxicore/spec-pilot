import { promisify } from 'node:util';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const observed = new Map();
const system = (...parts) => join(process.env.SystemRoot || 'C:\\Windows', 'System32', ...parts);

// Retain children across TERM -> KILL, including ones whose parent exited first.
// A reused PID is not the process we observed.
export function descendants(root, rows, previous = new Map()) {
  const live = new Map();
  const parents = new Map(previous);
  const replaced = new Set();
  if (!parents.has(root)) parents.set(root, 0);
  for (const { id, born } of rows) {
    if (!parents.has(id)) continue;
    const before = parents.get(id);
    if (before && before !== born) {
      parents.delete(id);
      replaced.add(id);
    }
    else { live.set(id, born); parents.set(id, born); }
  }
  for (const [parent, start] of parents) {
    for (const { id, ppid, born } of rows) {
      if (ppid !== parent || born < start || parents.has(id) || replaced.has(id)) continue;
      live.set(id, born);
      parents.set(id, born);
    }
  }
  return live;
}

// Query only numeric identities, never command lines or environment data.
const snapshotEnv = () => {
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  return {
    ...process.env,
    SystemRoot: sysRoot,
    WINDIR: process.env.WINDIR || sysRoot,
    SystemDrive: process.env.SystemDrive || sysRoot.slice(0, 2),
  };
};
const snapshot = () => [system('WindowsPowerShell', 'v1.0', 'powershell.exe'), [
    '-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop'; Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate | ForEach-Object { if ($_.CreationDate) { '{0},{1},{2}' -f $_.ProcessId,$_.ParentProcessId,$_.CreationDate.ToUniversalTime().ToFileTimeUtc() } }",
  ], { cwd: system(), env: snapshotEnv(), windowsHide: true, encoding: 'utf8', timeout: 10000, maxBuffer: 4 * 1024 * 1024 }];

function windowsTree(root, stdout) {
  const rows = stdout.trim().split(/\r?\n/).map(line => {
    if (!/^\d+,\d+,\d+$/.test(line)) throw Error('Invalid Windows process snapshot');
    const [id, ppid, born] = line.split(',').map(Number);
    return { id, ppid, born };
  });
  if (!rows.some(row => row.id === process.pid)) throw Error('Incomplete Windows process snapshot');
  const live = descendants(root, rows, observed.get(root));
  if (live.has(process.pid)) throw Error('Refusing to signal own process tree');
  if (live.size) observed.set(root, new Map([...(observed.get(root) ?? []), ...live]));
  else observed.delete(root);
  return live;
}

// signal=0 is a probe. Only a confirmed empty tree maps to ESRCH.
export function signalTree(root, signal = 0) {
  if (!Number.isSafeInteger(root) || root <= 1 || root === process.pid) throw Error('Invalid process tree');
  if (process.platform !== 'win32') return process.kill(-root, signal);
  const live = windowsTree(root, execFileSync(...snapshot()));
  if (!live.size) throw Object.assign(Error('Process tree exited'), { code: 'ESRCH' });
  if (signal) {
    const args = ['/T', ...(signal === 'SIGKILL' ? ['/F'] : [])];
    const targets = signal === 'SIGKILL' ? [...live.keys()].reverse() : [...live.keys()];
    for (const pid of targets) {
      if (pid === process.pid || pid <= 1) throw Error('Invalid child PID');
      const result = spawnSync(system('taskkill.exe'), [...args, '/PID', String(pid)],
        { cwd: system(), env: snapshotEnv(), windowsHide: true, timeout: 3000, stdio: 'ignore' });
      if (result.error) throw result.error;
      if (signal !== 'SIGKILL' && pid === root && result.status === 0) break;
    }
  }
  return true;
}

export function treeGone(pid) {
  try { signalTree(pid, 0); return false; }
  catch (e) { if (e.code === 'ESRCH') return true; throw e; }
}

export async function drainWindowsTree(pid) {
  if (process.platform !== 'win32' || !Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid)
    throw Error('Invalid Windows process tree');
  // Parallel version probes must not block one another's short timers on CIM startup.
  const { stdout } = await promisify(execFile)(...snapshot());
  if (!windowsTree(pid, stdout).size) return;
  const deadline = Date.now() + 15000;
  for (let attempt = 0; ; attempt++) {
    try { signalTree(pid, attempt ? 'SIGKILL' : 'SIGTERM'); }
    catch (e) { if (e.code === 'ESRCH') return; throw e; }
    await delay(attempt ? 75 : 400);
    if (treeGone(pid)) return;
    if (Date.now() >= deadline) throw Error('Windows 进程树未确认退出');
  }
}
