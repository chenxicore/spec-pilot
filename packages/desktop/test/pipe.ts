import { chromium, type ElectronApplication } from 'playwright';
import childProcess, { type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { once } from 'node:events';
// Playwright's Electron launcher always enables a TCP listener. Use the
// inherited Chromium pipe instead, and an IPC fd for test-only main calls.
export async function launchPipe(binary: string, env: Record<string, string>, base: string, args: string[] = []) {
  const entry = fileURLToPath(new URL('./pipe-main.cjs', import.meta.url));
  const spawn = childProcess.spawn;
  let child!: ChildProcess;
  childProcess.spawn = ((file: string, args: string[], options: any) => {
    if (file !== binary || !args.includes(entry)) return spawn(file, args, options);
    child = spawn(file, args, { ...options, stdio: [...options.stdio, 'ipc'] });
    return child;
  }) as typeof spawn;
  const context = await chromium
    .launchPersistentContext(join(base, 'profile'), {
      executablePath: binary,
      ignoreDefaultArgs: true,
      args: ['--remote-debugging-pipe', entry, ...args],
      env,
      viewport: null,
      timeout: 12000,
    })
    .finally(() => {
      childProcess.spawn = spawn;
    });
  let seq = 0;
  return {
    process: () => child,
    firstWindow: async () => context.pages()[0] ?? context.waitForEvent('page', { timeout: 12000 }),
    evaluate(fn: Function, arg: unknown) {
      const id = ++seq;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          child.off('message', receive);
          reject(Error('Smoke main timeout'));
        }, 15000);
        function receive(message: any) {
          if (message.id !== id) return;
          clearTimeout(timer);
          child.off('message', receive);
          if (message.error) reject(Error(message.error));
          else resolve(message.value);
        }
        child.on('message', receive);
        child.send({ id, source: String(fn), arg });
      });
    },
    async close() {
      if (child.exitCode === null) {
        const done = once(child, 'exit');
        child.send({});
        await done;
      }
      await context.close().catch(() => {});
    },
  } as unknown as ElectronApplication;
}
