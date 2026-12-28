import { parseArgs } from 'node:util';
import { join, sep } from 'node:path';
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { buildRoot, repo, source, stage, version } from './stage.mjs';

const {
  values: { target, 'audit-only': auditOnly },
} = parseArgs({
  options: {
    target: { type: 'string' },
    'audit-only': { type: 'boolean', default: false },
  },
});
if (target !== 'win-thin') throw Error('Use --target win-thin');
if (!auditOnly && process.platform !== 'win32')
  throw Error('Use a native Windows runner or --audit-only');
const { put, ui, finish } = stage('specpilot-' + target + '-v' + version + '-' + process.arch);
const prefix = 'resources/app/';
put(
  prefix + 'package.json',
  JSON.stringify({ name: 'specpilot-thin', productName: 'SpecPilot Thin', version, main: 'dist/main.cjs' }),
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
