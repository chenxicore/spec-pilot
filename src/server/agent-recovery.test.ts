import { StateRepository } from "./state-repository";
import type { Server } from 'node:http';
import { createServer } from './index';
import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
afterEach(() => vi.unstubAllEnvs());
import type { AgentTask, Project } from '../domain/project/types';
import { ProjectService } from '../services/projectService';
import { StateStore, emptyState } from './stateStore';
import { recoverAgentProcesses, runNextAgentTask, startAgentProcessRecoveryMonitor } from './agentRunner';
import { cancelDurableProcess, readDurableRecord } from './process/durable-process';

async function until(check: () => boolean, timeout = 9000) {
  const deadline = Date.now() + timeout;
  while (!check()) { if (Date.now() > deadline) throw new Error('condition timed out'); await new Promise(resolve => setTimeout(resolve, 25)); }
}
function setup(script: string, testCommand = "printf 'Tests: 1\\n'", providerId: "codex" | "grok" = "grok") {
  const root = mkdtempSync(join(tmpdir(), 'specpilot-real-restart-'));
  vi.stubEnv('SPECPILOT_CHECKPOINT_DIR', join(root, 'checkpoints'));
  const workspace = join(root, 'workspace'); mkdirSync(workspace);
  const command = join(root, 'provider.sh');
  writeFileSync(command, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo test; exit 0; fi\nif [ "$1" = "auth" ] || [ "$1" = "login" ]; then echo test; exit 0; fi\n' + script);
  chmodSync(command, 0o755);
  const storePath = join(root, 'state.json');
  const store = new StateStore(storePath);
  const state = emptyState();
  state.projects = [{ id: 'recovery', name: 'Recovery', analysis: { projectKind: "game", projectType: "工具", summary: "test", coreLoop: ["test"], users: ["test"], scope: ["test"], missing: [], questions: [], confidence: 1, source: { providerId: "test", providerName: "test", createdAt: new Date().toISOString() } }, type: '工具', summary: 'test', scope: ['test'], missing: [], materials: [], createdAt: new Date().toISOString(), runtimeConfig: { providerId, workspacePath: workspace, testCommand, lintCommand: '', typecheckCommand: '', buildCommand: '' } } satisfies Project];

  state.settings.defaultProviderId = providerId;
  state.settings.agentProfiles = state.settings.agentProfiles.map(profile => ({ ...profile, enabled: profile.id === providerId, ...(profile.id === providerId ? { command } : {}) }));
  store.write(state);
  const service = new ProjectService(store);
  service.startAgentTask('recovery', 'implement recovery test');
  return { root, workspace, storePath, store, service };
}
async function killBridge(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise(resolve => child.once('exit', resolve));
  child.kill('SIGKILL');
  await exited;
}
function childBridge(root: string, storePath: string) {
  const entry = join(root, 'bridge.mts');
  writeFileSync(entry, `import { ProjectService } from ${JSON.stringify(resolve('src/services/projectService.ts'))};\nimport { StateStore } from ${JSON.stringify(resolve('src/server/stateStore.ts'))};\nimport { runNextAgentTask } from ${JSON.stringify(resolve('src/server/agentRunner.ts'))};\nawait runNextAgentTask(new ProjectService(new StateStore(${JSON.stringify(storePath)})), 'recovery');`);
  return spawn(process.execPath, ['--import', 'tsx', entry], { env: { ...process.env, NODE_ENV: 'test', SPECPILOT_CHECKPOINT_DIR: join(root, 'checkpoints') }, stdio: ['ignore', 'pipe', 'pipe'] });
}
async function cleanupRun(task?: AgentTask) {
  if (task?.process?.recordPath && readDurableRecord(task.process)?.status === 'running') {
    cancelDurableProcess(task.process);
    await until(() => readDurableRecord(task.process!)?.status === 'exited');
  }
}

describe('Bridge recovery with real processes', () => {
  it('restores progress-only logs after SIGKILL without rewriting the main checkpoint snapshot', async () => {
    const context = setup("echo launch >> launches\necho before-progress-restart\nwhile [ ! -f continue ]; do sleep 0.05; done\necho after-progress-restart\necho changed > result.txt\n");
    const bridge = childBridge(context.root, context.storePath);
    let recovered: ProjectService | undefined;
    let stop: (() => void) | undefined;
    try {
      await until(() => context.store.read().agents.recovery.tasks[0].process?.logOffset !== undefined && context.store.read().agents.recovery.logs.some(line => line.includes('before-progress-restart')));
      const main = JSON.parse(readFileSync(context.storePath, 'utf8'));
      expect(new StateRepository(context.storePath).read(main).agents.recovery.logs.some((line: string) => line.includes('before-progress-restart'))).toBe(false);
      const savedOffset = context.store.read().agents.recovery.tasks[0].process!.logOffset;
      await killBridge(bridge);
      recovered = new ProjectService(new StateStore(context.storePath));
      expect(recovered.agentStatus('recovery')!.logs.filter(line => line.includes('before-progress-restart'))).toHaveLength(1);
      expect(recovered.agentStatus('recovery')!.tasks[0].process!.logOffset).toBe(savedOffset);
      stop = startAgentProcessRecoveryMonitor(recovered, 10);
      writeFileSync(join(context.workspace, 'continue'), 'go');
      await until(() => recovered!.agentStatus('recovery')!.tasks[0].status === 'awaiting-review');
      const agent = recovered.agentStatus('recovery')!;
      expect(agent.logs.filter(line => line.includes('before-progress-restart'))).toHaveLength(1);
      expect(agent.logs.filter(line => line.includes('after-progress-restart'))).toHaveLength(1);
      expect(readFileSync(join(context.workspace, 'launches'), 'utf8').trim()).toBe('launch');
    } finally {
      stop?.(); await killBridge(bridge);
      recovered ||= new ProjectService(new StateStore(context.storePath));
      await cleanupRun(recovered.agentStatus('recovery')?.tasks[0]);
      rmSync(context.root, { recursive: true, force: true });
    }
  }, 20_000);

  it.each([false, true])('replays decoded Codex activity and fences failed streams after restart (failed=%s)', async failed => {
    const terminal = failed ? { type: 'turn.failed', error: { message: 'upstream failed' } } : { type: 'turn.completed', usage: {} };
    const context = setup(`echo launch >> launches
printf '%s\n' '{"type":"turn.started"}'
while [ ! -f continue ]; do sleep 0.05; done
echo changed > result.txt
printf '%s\n' '{"type":"item.completed","item":{"type":"file_change","status":"completed","changes":[{"path":"result.txt","kind":"add"}]}}'
printf '%s\n' '{"type":"item.completed","item":{"type":"agent_message","text":"done"}}'
printf '%s\n' '${JSON.stringify(terminal)}'
`, "printf 'Tests: 1\\n'", 'codex');
    const bridge = childBridge(context.root, context.storePath);
    let recovered: ProjectService | undefined;
    let stop: (() => void) | undefined;
    try {
      await until(() => Boolean(context.store.read().agents.recovery.tasks[0].process) && existsSync(join(context.workspace, 'launches')));
      await killBridge(bridge);
      recovered = new ProjectService(new StateStore(context.storePath));
      stop = startAgentProcessRecoveryMonitor(recovered, 10);
      writeFileSync(join(context.workspace, 'continue'), 'go');
      await until(() => recovered!.agentStatus('recovery')!.tasks[0].status === (failed ? 'failed' : 'awaiting-review'));
      const state = recovered.agentStatus('recovery')!;
      expect(state.logs.join('\n')).toContain('文件修改 · 已完成 · result.txt');
      expect(state.logs.join('\n')).not.toContain('item.completed');
      if (failed) expect(state.tasks[0].failure?.code).toBe('AGENT_PROTOCOL_INVALID');
      expect(state.tasks[0].runState?.status).toBe(failed ? 'failed' : 'completed');
      expect(state.tasks[0].runState?.plan.some(step => step.status === 'running' || step.status === 'done')).toBe(false);
      expect(readFileSync(join(context.workspace, 'launches'), 'utf8').trim()).toBe('launch');
    } finally {
      stop?.();
      await killBridge(bridge);
      recovered ||= new ProjectService(new StateStore(context.storePath));
      await cleanupRun(recovered.agentStatus('recovery')?.tasks[0]);
      rmSync(context.root, { recursive: true, force: true });
    }
  }, 20_000);

  it('automatically adopts and resumes validation without opening the project after restart', async () => {
    const context = setup("echo launch >> launches\necho before-restart\nwhile [ ! -f continue ]; do sleep 0.05; done\necho after-restart\necho changed > result.txt\n");
    const bridge = childBridge(context.root, context.storePath);
    let recovered: ProjectService | undefined;
    let stop: (() => void) | undefined;
    try {
      await until(() => Boolean(context.store.read().agents.recovery.tasks[0].process) && existsSync(join(context.workspace, 'launches')));
      await killBridge(bridge);
      recovered = new ProjectService(new StateStore(context.storePath));
      stop = startAgentProcessRecoveryMonitor(recovered, 10);
      writeFileSync(join(context.workspace, 'continue'), 'go');
      await until(() => new StateStore(context.storePath).read().agents.recovery.tasks[0].status === 'awaiting-review');
      const task = recovered.agentStatus('recovery')!.tasks[0];
      expect(task.detail).toContain('等待逐文件审阅');
      expect(task.resumeFrom).toBeUndefined();
      expect(task.changes?.some(change => change.path === 'result.txt')).toBe(true);
      expect(readFileSync(join(context.workspace, 'launches'), 'utf8').trim()).toBe('launch');
    } finally {
      stop?.();
      await killBridge(bridge);
      recovered ||= new ProjectService(new StateStore(context.storePath));
      await cleanupRun(recovered.agentStatus('recovery')?.tasks[0]);
      rmSync(context.root, { recursive: true, force: true });
    }
  }, 20000);

  it.each(['finish', 'cancel', 'offline-exit'] as const)('survives SIGKILL of Bridge, resumes logs and handles %s without re-executing Provider', async mode => {
    const context = setup("echo launch >> launches\necho before-restart\nwhile [ ! -f continue ]; do sleep 0.05; done\necho after-restart\necho changed > result.txt\n");
    const bridge = childBridge(context.root, context.storePath);
    let recovered: ProjectService | undefined;
    let server: Server | undefined;
    let diagnostics = '';
    bridge.stderr?.on('data', chunk => { diagnostics += chunk; });
    try {
      await until(() => Boolean(context.store.read().agents.recovery.tasks[0].process) && existsSync(join(context.workspace, 'launches')));
      await killBridge(bridge);
      if (mode === 'offline-exit') {
        writeFileSync(join(context.workspace, 'continue'), 'go');
        await until(() => readDurableRecord(context.store.read().agents.recovery.tasks[0].process!)?.status === 'exited');
      }
      recovered = new ProjectService(new StateStore(context.storePath));
      const task = recovered.agentStatus('recovery')!.tasks[0];
      expect(task.status).toBe('running');
      expect(task.process?.adoptedAt).toBeTruthy();
      recoverAgentProcesses(recovered);
      expect(recovered.agentStatus('recovery')!.logs.some(line => line.includes('before-restart'))).toBe(true);
      if (mode === 'cancel') {
        server = createServer(recovered).listen(0, '127.0.0.1');
        await new Promise<void>(resolve => server!.once('listening', resolve));
        const port = (server.address() as import('node:net').AddressInfo).port;
        const response = await fetch(`http://127.0.0.1:${port}/api/projects/recovery/agent/tasks/${task.id}/cancel`, { method: 'POST' });
        expect(response.status).toBe(200);
        expect(task.status).toBe('running'); // stop is acknowledged only when child group has exited
      } else writeFileSync(join(context.workspace, 'continue'), 'go');
      await until(() => { recoverAgentProcesses(recovered!); return task.status !== 'running'; });
      expect(task.runState?.status).toBe(mode === 'cancel' ? 'paused' : 'completed');
      expect(task.runState?.plan.some(step => step.status === 'running' || step.status === 'done')).toBe(false);
      expect(readFileSync(join(context.workspace, 'launches'), 'utf8').trim()).toBe('launch');
      if (mode === 'cancel') {
        expect(task.status).toBe('cancelled');
        expect(task.process?.exitReason).toBe('cancelled');
        expect(existsSync(join(context.workspace, 'result.txt'))).toBe(false);
      } else {
        expect(task).toMatchObject({ status: 'interrupted', resumeFrom: 'test', verificationStatus: 'pending', process: { exitCode: 0 } });
        expect(task.changes?.some(change => change.path === 'result.txt')).toBe(true);
        expect(recovered.agentStatus('recovery')!.logs.filter(line => line.includes('after-restart'))).toHaveLength(1);
        const once = recovered.agentStatus('recovery')!.logs.length;
        recoverAgentProcesses(recovered);
        expect(recovered.agentStatus('recovery')!.logs).toHaveLength(once);
        recovered.retryAgentTask('recovery', task.id);
        await runNextAgentTask(recovered, 'recovery');
        expect(task.status).toBe('awaiting-review');
        expect(readFileSync(join(context.workspace, 'launches'), 'utf8').trim()).toBe('launch');
        expect(readFileSync(join(context.workspace, 'result.txt'), 'utf8').trim()).toBe('changed');
      }
      expect(diagnostics).toBe('');
    } finally {
      if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
      await killBridge(bridge);
      recovered ||= new ProjectService(new StateStore(context.storePath));
      await cleanupRun(recovered.agentStatus('recovery')?.tasks[0]);
      rmSync(context.root, { recursive: true, force: true });
    }
  }, 15000);

  it('does not let a normal validation phase be interrupted or adopted by the monitor', async () => {
    const context = setup('echo done\n', "sleep 0.4; printf 'Tests: 1\\n'");
    const stop = startAgentProcessRecoveryMonitor(context.service, 10);
    try {
      await runNextAgentTask(context.service, 'recovery');
      const task = context.service.agentStatus('recovery')!.tasks[0];
      expect(task.runState?.status).toBe('completed');
      expect(task.runState?.plan.every(step => step.status === 'unreported')).toBe(true);
      expect(task.status).toBe('done');
      expect(task.process?.adoptedAt).toBeUndefined();
      expect(task.failure).toBeUndefined();
    } finally { stop(); await cleanupRun(context.service.agentStatus('recovery')?.tasks[0]); rmSync(context.root, { recursive: true, force: true }); }
  });

  it('fences a stale Bridge runner before it writes final state or starts validation', async () => {
    const context = setup("echo ready\nwhile [ ! -f continue ]; do sleep 0.05; done\necho changed > result.txt\n");
    const oldRun = runNextAgentTask(context.service, 'recovery');
    let recovered: ProjectService | undefined;
    try {
      await until(() => Boolean(context.service.agentStatus('recovery')?.tasks[0].process));
      recovered = new ProjectService(new StateStore(context.storePath));
      const current = recovered.agentStatus('recovery')!.tasks[0];
      await oldRun;
      expect(context.store.read().agents.recovery.tasks[0].process?.ownerToken).toBe(current.process?.ownerToken);
      expect(context.store.read().agents.recovery.tasks[0].status).toBe('running');
      expect(() => context.service.updateAgentState('recovery', context.service.agentStatus('recovery')!)).toThrow('执行状态已由新 Bridge 接替');
      recovered.cancelAgentTask('recovery', current.id);
      await until(() => { recoverAgentProcesses(recovered!); return current.status === 'cancelled'; });
    } finally { if (recovered) await cleanupRun(recovered.agentStatus('recovery')?.tasks[0]); await oldRun; rmSync(context.root, { recursive: true, force: true }); }
  }, 15000);
});
