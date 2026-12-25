import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import type { Config } from './index';
export async function host(root: string, packaged = false) {
  const cwd = join(__dirname, packaged ? '../orchestrator' : '../../orchestrator');
  const args = packaged ? [join(cwd, 'dist/main.mjs')] : ['--import', 'tsx', 'src/main.ts'];
  const child = spawn(process.execPath, args, {
    cwd,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', SPECPILOT_DESKTOP_DATA_DIR: root },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const exited = new Promise<number | null>((resolve) => child.once('exit', resolve));
  const lines = createInterface({ input: child.stdout });
  const config = await new Promise<Config>((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.stdin.end();
      reject(Error('Bridge 超时'));
    }, 8000);
    child.once('error', reject);
    child.once('exit', () => {
      clearTimeout(timeout);
      reject(Error('Bridge 启动失败'));
    });
    lines.once('line', (line) => {
      clearTimeout(timeout);
      try {
        const info = JSON.parse(line);
        if (
          info.pid !== child.pid ||
          !/^[0-9a-f]{64}$/.test(info.token) ||
          !Number.isInteger(info.port) ||
          info.port === 4317 ||
          info.port < 1024 ||
          info.port > 65535
        )
          throw Error('Bridge 握手失败');
        resolve(info);
      } catch (error) {
        child.stdin.end();
        reject(error);
      }
    });
  });
  const origin = 'http://127.0.0.1:' + config.port;
  const headers = { Authorization: 'Bearer ' + config.token };
  return {
    config,
    onOpen(fn: (path: string) => void) {
      lines.on('line', (line) => {
        try {
          const message = JSON.parse(line);
          if (typeof message.open === 'string') fn(message.open);
        } catch {}
      });
    },
    origin,
    headers,
    exited,
    async stop() {
      child.stdin.end();
      if ((await exited) !== 0) throw Error('Bridge 退出未确认');
    },
  };
}
