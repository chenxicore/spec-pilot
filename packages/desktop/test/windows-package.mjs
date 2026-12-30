// Run after desktop:build. Dry staging reads the real Windows node-pty prebuilds even on macOS.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('Electron main CJS does not contain an esbuild import.meta shim', () => {
  const main = readFileSync(new URL('../dist/main.cjs', import.meta.url), 'utf8');
  assert.equal(main.includes('import_meta'), false, 'ESM-only dependency leaked into Electron main.cjs');
});

test('Windows Setup contains the full host, CLI, UI and x64 ConPTY resources', () => {
  const script = fileURLToPath(new URL('../scripts/package-win-setup.mjs', import.meta.url));
  const output = execFileSync(process.execPath, [script, '--dry-run'], { encoding: 'utf8' });
  const { resources, exeName } = JSON.parse(output.trim().split('\n').at(-1));
  assert.match(exeName, /^SpecPilot-Setup-.+-Windows-x64\.exe$/);
  for (const item of [
    'dist/main.cjs', 'dist/preload.cjs', 'ui/dist/index.html', 'cli/bin/specpilot.mjs', 'cli/dist/index.mjs',
    ...['main', 'agent-supervisor', 'pty-host', 'relay', 'probe', 'model-probe'].map(n => 'orchestrator/dist/' + n + '.mjs'),
    'orchestrator/node_modules/node-pty/lib/windowsPtyAgent.js',
    'orchestrator/node_modules/node-pty/prebuilds/win32-x64/conpty.node',
    'orchestrator/node_modules/node-pty/prebuilds/win32-x64/conpty_console_list.node',
  ]) assert(resources.includes('resources/app/' + item), item);
  assert(!resources.some(name => /\.(map|ts|db|pdb|pem)$/.test(name)));
});
