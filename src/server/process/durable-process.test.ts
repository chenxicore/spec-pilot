import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentProcessHandle } from '../../domain/project/types';
import { cancelDurableProcess, claimDurableProcess, ownsDurableProcess, readDurableOutput, readDurableRecord, runDurableProcess } from './durable-process';

async function until(check: () => boolean, timeout = 7000) {
  const deadline = Date.now() + timeout;
  while (!check()) { if (Date.now() > deadline) throw new Error('condition timed out'); await new Promise(resolve => setTimeout(resolve, 25)); }
}

describe('durable CLI supervisor', () => {
  it('preserves identity, Unicode output, result and redacts prompt arguments in metadata', async () => {
    const root = mkdtempSync(join(tmpdir(), 'specpilot-durable-'));
    let handle!: AgentProcessHandle;
    const lines: string[] = [];
    try {
      const result = await runDurableProcess({ command: process.execPath, args: ['-e', "console.log('中文🙂'); process.stderr.write('partial');"], cwd: root, timeout: 5000, env: process.env }, { root, onStart: value => { handle = value; }, onProgress: (_handle, entries) => lines.push(...entries.map(entry => entry.line)), isCurrent: () => true });
      expect(result).toMatchObject({ reason: 'exit', code: 0, stdout: '中文🙂\n', stderr: 'partial' });
      expect(lines).toEqual(['中文🙂', 'partial']);
      expect(handle.logOffset).toBeGreaterThan(0);
      expect(readDurableOutput(handle).lines).toEqual([]);
      expect(readDurableOutput({ ...handle, logOffset: 0 }).lines.map(entry => entry.line)).toEqual(lines);
      expect(handle.command).toBe(process.execPath);
      expect(readFileSync(join(handle.recordPath!, 'record.json'), 'utf8')).not.toContain('console.log');
      expect(readDurableRecord({ ...handle, runToken: 'a'.repeat(36) })).toBeUndefined();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('fences the previous subscriber and cancels through the original supervisor after adoption', async () => {
    const root = mkdtempSync(join(tmpdir(), 'specpilot-durable-adopt-'));
    let handle!: AgentProcessHandle;
    let newHandle: AgentProcessHandle | undefined;
    const errors: unknown[] = [];
    const running = runDurableProcess({ command: process.execPath, args: ['-e', "console.log('started'); setInterval(() => console.log('working'), 80)"], cwd: root, timeout: 6000, env: process.env }, { root, onStart: value => { handle = value; }, onProgress: () => {}, isCurrent: () => true }).catch(error => { errors.push(error); });
    try {
      await until(() => Boolean(handle && readDurableOutput({ ...handle, logOffset: 0 }).lines.length));
      newHandle = claimDurableProcess(handle)!;
      expect(ownsDurableProcess(handle)).toBe(false);
      expect(cancelDurableProcess(handle)).toBe(false);
      await running;
      expect(errors).toEqual([expect.objectContaining({ code: 'AGENT_OWNER_CHANGED' })]);
      expect(cancelDurableProcess(newHandle)).toBe(true);
      await until(() => readDurableRecord(newHandle!)?.status === 'exited');
      expect(readDurableRecord(newHandle)?.result?.reason).toBe('cancelled');
      // The old subscriber may already have advanced its cursor before the
      // handle is adopted; replay from offset zero to assert the full log.
      expect(readDurableOutput({ ...newHandle, logOffset: 0 }).lines[0].line).toBe('started');
    } finally {
      if (newHandle && readDurableRecord(newHandle)?.status === 'running') { cancelDurableProcess(newHandle); await until(() => readDurableRecord(newHandle!)?.status === 'exited'); }
      await running;
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('enforces its deadline without a Bridge subscriber and kills descendants that ignore TERM', async () => {
    const root = mkdtempSync(join(tmpdir(), 'specpilot-durable-timeout-'));
    let handle!: AgentProcessHandle;
    let current = true;
    const marker = join(root, 'late-write');
    const grandchild = `process.on('SIGTERM', () => {}); setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'late'), 5000); setInterval(() => {}, 100);`;
    const script = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], {stdio:'ignore'}); console.log('ready'); setInterval(() => {}, 100);`;
    // Give the supervisor enough startup time even under a loaded test runner;
    // cancellation still finishes before the descendant's delayed write.
    const running = runDurableProcess({ command: process.execPath, args: ['-e', script], cwd: root, timeout: 2000, env: process.env }, { root, onStart: value => { handle = value; }, onProgress: () => {}, isCurrent: () => current }).catch(error => error);
    try {
      await until(() => Boolean(handle && readDurableOutput({ ...handle, logOffset: 0 }).lines.length));
      current = false;
      expect(await running).toMatchObject({ code: 'AGENT_OWNER_CHANGED' });
      await until(() => readDurableRecord(handle)?.status === 'exited');
      expect(readDurableRecord(handle)?.result?.reason).toBe('timeout');
      await new Promise(resolve => setTimeout(resolve, 1900));
      expect(() => readFileSync(marker)).toThrow();
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 10000);

  it('bounds a very large log line and drains it before reporting exit', async () => {
    const root = mkdtempSync(join(tmpdir(), 'specpilot-durable-large-line-'));
    const lines: string[] = [];
    try {
      const result = await runDurableProcess({ command: process.execPath, args: ['-e', "console.log('x'.repeat(600000)); console.log('final-line');"], cwd: root, timeout: 5000, env: process.env }, { root, onStart: () => {}, onProgress: (_handle, entries) => lines.push(...entries.map(entry => entry.line)), isCurrent: () => true });
      expect(result.code).toBe(0);
      expect(lines.at(-1)).toBe('final-line');
      expect(lines.every(line => line.length < 8100)).toBe(true);
      expect(result.stdout.length).toBeLessThanOrEqual(64000);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('fails a supervisor run when cumulative output exceeds 8 MiB', async () => {
    const root = mkdtempSync(join(tmpdir(), 'specpilot-durable-output-limit-'));
    try {
      const args = ['-e', "process.stdout.write(Buffer.alloc(8 * 1024 * 1024 + 65536, 120));"];
      const result = await runDurableProcess({ command: process.execPath, args, cwd: root, timeout: 7000, env: process.env }, {
        root, onStart: () => {}, onProgress: () => {}, isCurrent: () => true,
      });
      expect(result).toMatchObject({ reason: 'exit', code: 1, stderr: 'Agent 输出超过 8 MiB 上限' });
      expect(result.stdout.length).toBeLessThanOrEqual(64000);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 10000);

  it('records startup failure instead of leaving a running phantom', async () => {
    const root = mkdtempSync(join(tmpdir(), 'specpilot-durable-start-fail-'));
    try {
      const result = await runDurableProcess({ command: join(root, 'missing'), args: [], cwd: root, timeout: 3000, env: process.env }, { root, onStart: () => {}, onProgress: () => {}, isCurrent: () => true });
      expect(result).toMatchObject({ reason: 'start-failed', code: null });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
