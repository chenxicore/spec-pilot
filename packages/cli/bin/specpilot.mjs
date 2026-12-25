#!/usr/bin/env node
import { statSync } from 'node:fs';
try {
  const built = new URL('../dist/index.mjs', import.meta.url);
  let runtime;
  const src = new URL('../src/index.ts', import.meta.url);
  const mtime = (url) => statSync(url, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  if (import.meta.specpilotCompiled || (mtime(built) && mtime(built) >= mtime(src))) {
    runtime = await import(built.href);
  } else {
    await import('tsx/esm');
    runtime = await import('../src/index.ts');
  }
  const value = await runtime.execute(process.argv.slice(2));
  if (value !== undefined) {
    console.log(JSON.stringify(value));
    if (value.passed === false || value.online === false) process.exitCode = 1;
  }
} catch {
  console.log(JSON.stringify({ error: '操作失败，请检查桌面连接、工作区、参数与权限' }));
  process.exitCode = 1;
}
