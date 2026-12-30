import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { join, sep } from 'node:path';
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { buildRoot, compiledLauncher, repo, source, stage, version } from './stage.mjs';

const {
  values: { target, 'audit-only': auditOnly },
} = parseArgs({
  options: {
    target: { type: 'string' },
    'audit-only': { type: 'boolean', default: false },
  },
});
const full = target === 'win-full';
if (!full && target !== 'win-thin') throw Error('Use --target win-thin or win-full');
if (full && !auditOnly && process.arch !== 'x64') throw Error('Windows x64 required');
if (!auditOnly && process.platform !== 'win32')
  throw Error('Use a native Windows runner or --audit-only');
const { put, ui, finish } = stage('specpilot-' + target + '-v' + version + '-' + (full ? 'x64' : process.arch));
const prefix = 'resources/app/';
put(
  prefix + 'package.json',
  JSON.stringify({ name: full ? 'specpilot' : 'specpilot-thin', productName: full ? 'SpecPilot' : 'SpecPilot Thin', version, main: 'dist/main.cjs' }),
);
for (const file of ['main.cjs', 'preload.cjs'])
  put(prefix + 'dist/' + file, source(join(buildRoot, 'packages/desktop/dist', file)));
put(
  prefix + 'assets/SpecPilot.png',
  source(join(repo, 'packages/desktop/assets/SpecPilot.png')),
  0o644,
  true,
);
ui(prefix);
if (full) {
  // core-runtime is bundled into the orchestrator and CLI entries by build-runtime.mjs.
  const resource = (file) => put(prefix + file, source(join(buildRoot, 'packages', file)));
  for (const entry of ['main', 'probe', 'model-probe', 'relay', 'pty-host', 'agent-supervisor'])
    resource('orchestrator/dist/' + entry + '.mjs');
  resource('cli/dist/index.mjs');
  put(prefix + 'cli/bin/specpilot.mjs', compiledLauncher(), 0o755);
  const skills = execFileSync('git', ['-C', repo, 'ls-files', '-z', '--', 'skills'], { encoding: 'utf8' })
    .split('\0').filter(Boolean);
  if (!skills.length) throw Error('Missing built-in skills');
  for (const file of skills) {
    if (!/^skills\/[a-z0-9-]+\/(SKILL|references\/[a-z0-9-]+)\.md$/.test(file)) throw Error('Unexpected skill');
    put(prefix + file, source(join(repo, file)));
  }
  const pty = realpathSync(join(repo, 'packages/orchestrator/node_modules/node-pty'));
  const native = 'prebuilds/win32-x64/';
  for (const file of [
    'package.json', 'LICENSE',
    ...['index', 'terminal', 'utils', 'eventEmitter2', 'windowsTerminal', 'windowsPtyAgent',
      'windowsConoutConnection', 'shared/conout', 'worker/conoutSocketWorker',
      'conpty_console_list_agent'].map(name => 'lib/' + name + '.js'),
    ...['conpty.node', 'conpty_console_list.node', 'conpty/conpty.dll', 'conpty/OpenConsole.exe',
      'pty.node', 'winpty-agent.exe', 'winpty.dll'].map(name => native + name),
  ]) {
    const bytes = source(join(pty, file));
    const binary = file.startsWith(native);
    if (binary) {
      const pe = bytes.readUInt32LE(60);
      if (bytes.readUInt16LE(0) !== 0x5a4d || bytes.readUInt32LE(pe) !== 0x4550 ||
          bytes.readUInt16LE(pe + 4) !== 0x8664) throw Error('Expected Windows x64 binary: ' + file);
    }
    put(prefix + 'orchestrator/node_modules/node-pty/' + file, bytes, 0o644, binary);
  }
}
if (!auditOnly) {
  const electron = realpathSync(join(repo, 'packages/desktop/node_modules/electron/dist'));
  if (source(join(electron, 'version')).toString().trim() !== '41.3.0')
    throw Error('Unexpected Electron version');
  const executable = 'electron.exe';
  source(join(electron, executable));
  for (const item of readdirSync(electron, { recursive: true }).sort()) {
    const file = join(electron, item);
    const stat = lstatSync(file);
    if (stat.isDirectory()) continue;
    const path = item.split(sep).join('/');
    if (path === 'resources/default_app.asar') continue;
    if (path.startsWith('resources/app/') || path.includes('node_modules/'))
      throw Error('Unexpected runtime application');
    const key = path === executable ? 'SpecPilot.exe' : path;
    put(key, source(file), path === executable ? 0o755 : 0o644, true);
  }
}
finish({ target, auditOnly });
