import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';
import { containsCredentialMarker } from '../../../src/server/process/credential-markers.mjs';

if (process.platform !== 'darwin') throw Error('macOS required');
const desktop = fileURLToPath(new URL('../', import.meta.url));
const repo = resolve(desktop, '../..');
const { version } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
const electron = join(desktop, 'node_modules/electron/dist');
if (readFileSync(join(electron, 'version'), 'utf8').trim() !== '41.3.0')
  throw Error('Unexpected Electron version');
const out = resolve(process.env.SPECPILOT_MAC_OUT || join(desktop, 'release/mac'));
mkdirSync(out, { recursive: true });
const name = 'SpecPilot',
  id = 'dev.specpilot.desktop';
const windowIcon = 'assets/SpecPilot.png';
const publicFiles = ['manifest.webmanifest', 'apple-touch-icon.png'];
const product = name + '.app',
  image = name + '.dmg';
for (const file of [product, image])
  if (existsSync(join(out, file))) throw Error('Choose a fresh SPECPILOT_MAC_OUT: ' + file);
const tmp = mkdtempSync(join(out, '.stage-')),
  volume = join(tmp, 'volume'),
  app = join(volume, product);
const contents = join(app, 'Contents'),
  resources = join(contents, 'Resources'),
  dest = join(resources, 'app');
const run = (tool, ...args) => execFileSync('/usr/bin/' + tool, args, { encoding: 'utf8', timeout: 180000 });
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
function copy(from, to, mode = 0o644) {
  if (!lstatSync(from).isFile() || realpathSync(from) !== from) throw Error('Unexpected input ' + from);
  const target = join(dest, to);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(from, target);
  chmodSync(target, mode);
}
function bundle(path, old, title, identifier) {
  const plist = join(path, 'Contents/Info.plist');
  const bin = join(path, 'Contents/MacOS');
  renameSync(join(bin, old), join(bin, title));
  for (const [key, value] of Object.entries({
    Name: title,
    DisplayName: title,
    Executable: title,
    Identifier: identifier,
    Version: version,
    ShortVersionString: version,
  })) {
    run('plutil', '-replace', 'CFBundle' + key, '-string', value, plist);
  }
}
function brand() {
  bundle(app, 'Electron', name, id);
  const plist = join(contents, 'Info.plist');
  run('plutil', '-remove', 'ElectronAsarIntegrity', plist);
  run('plutil', '-replace', 'CFBundleIconFile', '-string', name + '.icns', plist);
  for (const file of ['default_app.asar', 'electron.icns']) rmSync(join(resources, file));
  const icons = join(tmp, name + '.iconset');
  mkdirSync(icons);
  const source = join(tmp, 'icon.png');
  run('sips', '-s', 'format', 'png', join(desktop, 'scripts/SpecPilot.svg'), '--out', source);
  for (const px of [16, 32, 128, 256, 512])
    for (const scale of [1, 2]) {
      run(
        'sips',
        '-Z',
        String(px * scale),
        source,
        '--out',
        join(icons, 'icon_' + px + 'x' + px + (scale === 2 ? '@2x' : '') + '.png'),
      );
    }
  run('iconutil', '-c', 'icns', icons, '-o', join(resources, name + '.icns'));
  const frameworks = join(contents, 'Frameworks');
  for (const kind of ['', 'GPU', 'Plugin', 'Renderer']) {
    const suffix = ' Helper' + (kind ? ' (' + kind + ')' : '');
    const old = 'Electron' + suffix,
      title = name + suffix;
    const path = join(frameworks, title + '.app');
    renameSync(join(frameworks, old + '.app'), path);
    bundle(path, old, title, id + '.helper' + (kind ? '.' + kind.toLowerCase() : ''));
  }
}
function stage() {
  mkdirSync(dest);
  writeFileSync(
    join(dest, 'package.json'),
    JSON.stringify({ name: 'specpilot', productName: name, version, main: 'dist/main.cjs' }),
  );
  for (const file of ['main.cjs', 'preload.cjs']) copy(join(desktop, 'dist', file), 'dist/' + file);
  copy(join(desktop, windowIcon), windowIcon);
  const runtime = join(repo, 'packages/orchestrator');
  for (const file of ['main', 'probe', 'model-probe', 'relay', 'pty-host', 'agent-supervisor']) {
    const rel = 'dist/' + file + '.mjs';
    copy(join(runtime, rel), 'orchestrator/' + rel);
  }
  const ui = join(repo, 'packages/ui/dist');
  const assets = readdirSync(ui, { recursive: true });
  if (!publicFiles.every((file) => assets.includes(file))) throw Error('Missing public UI asset');
  for (const file of assets) {
    if (file === 'assets') continue;
    if (!publicFiles.includes(file) && !/^(index\.html|assets\/[\w.-]+\.(css|js))$/.test(file))
      throw Error('Unexpected UI asset ' + file);
    copy(join(ui, file), 'ui/dist/' + file);
  }
  const cli = join(repo, 'packages/cli');
  copy(join(cli, 'dist/index.mjs'), 'cli/dist/index.mjs', 0o755);
  // Remove the source-only loader completely, even if a damaged install is missing dist.
  const bin = transformSync(readFileSync(join(cli, 'bin/specpilot.mjs'), 'utf8'), {
    define: { 'import.meta.specpilotCompiled': 'true' },
    minifySyntax: true,
    format: 'esm',
  }).code;
  if (bin.includes('tsx')) throw Error('CLI loader not eliminated');
  mkdirSync(join(dest, 'cli/bin'));
  writeFileSync(join(dest, 'cli/bin/specpilot.mjs'), bin, { mode: 0o755 });
  // Only tracked product documentation, never user/global skill folders.
  const files = run('git', '-C', repo, 'ls-files', '-z', '--', 'skills').split('\0').filter(Boolean);
  if (!files.length) throw Error('Missing built-in skills');
  for (const file of files) {
    if (!/^skills\/[a-z0-9-]+\/(SKILL|references\/[a-z0-9-]+)\.md$/.test(file))
      throw Error('Unexpected skill ' + file);
    copy(join(repo, file), file);
  }
  const pty = dirname(createRequire(join(runtime, 'package.json')).resolve('node-pty/package.json'));
  const prefix = 'orchestrator/node_modules/node-pty/';
  for (const file of [
    'package.json',
    'LICENSE',
    ...['index', 'unixTerminal', 'terminal', 'eventEmitter2', 'utils'].map((n) => 'lib/' + n + '.js'),
  ])
    copy(join(pty, file), prefix + file);
  const native = existsSync(join(pty, 'build/Release/pty.node'))
    ? 'build/Release'
    : 'prebuilds/darwin-' + process.arch;
  for (const file of ['pty.node', 'spawn-helper']) {
    const rel = prefix + 'build/Release/' + file;
    copy(join(pty, native, file), rel, 0o755);
    run('lipo', join(dest, rel), '-verify_arch', process.arch === 'x64' ? 'x86_64' : process.arch);
    run('codesign', '--force', '--sign', '-', join(dest, rel));
    run('codesign', '--verify', '--strict', join(dest, rel));
  }
}
function audit() {
  const manifest = [],
    modes = new Set([
      'cli/dist/index.mjs',
      'cli/bin/specpilot.mjs',
      'orchestrator/node_modules/node-pty/build/Release/pty.node',
      'orchestrator/node_modules/node-pty/build/Release/spawn-helper',
    ]);
  let bytes = 0;
  function walk(folder) {
    for (const item of readdirSync(folder).sort()) {
      const path = join(folder, item),
        rel = path.slice(app.length + 1),
        st = lstatSync(path),
        mode = st.mode & 0o7777;
      if (
        /^(\.env.*|\.git|\.npmrc|\.DS_Store|\.ssh|credentials?|secrets?|auth\.json|config\.toml|fixtures?|tests?|__tests__|.*\.(key|pem|p12|mobileprovision|sqlite|db|log|map|ts|tsx))$/i.test(
          item,
        )
      )
        throw Error('Forbidden resource ' + rel);
      if (st.isSymbolicLink()) {
        const link = readlinkSync(path);
        if (path.startsWith(dest + sep) || link.startsWith('/') || !realpathSync(path).startsWith(app + sep))
          throw Error('Unsafe link ' + rel);
        manifest.push([rel, 'link', link]);
        continue;
      }
      if (mode & 0o7022) throw Error('Unsafe permissions ' + rel);
      if (st.isDirectory()) {
        walk(path);
        continue;
      }
      if (!st.isFile()) throw Error('Bad type ' + rel);
      const data = readFileSync(path);
      if (path.startsWith(dest + sep)) {
        const key = path.slice(dest.length + 1);
        const publicFile = publicFiles.find((file) => key === 'ui/dist/' + file);
        if (key === windowIcon || publicFile) {
          const original = publicFile ? join(repo, 'packages/ui/public', publicFile) : join(desktop, windowIcon);
          if (realpathSync(original) !== original || !data.equals(readFileSync(original)))
            throw Error('Unexpected application resource ' + key);
        }
        const icon = key === windowIcon || key === 'ui/dist/apple-touch-icon.png';
        if (
          !key.endsWith('/pty.node') &&
          !key.endsWith('/spawn-helper') &&
          ((!icon && data.includes(0)) || data.includes(repo))
        )
          throw Error('Nonportable application resource ' + rel);
        if (mode !== (modes.delete(key) ? 0o755 : 0o644)) throw Error('Bad application mode ' + rel);
      }
      if (!data.includes(0) && containsCredentialMarker(data.toString('utf8')))
        throw Error('Credential marker ' + rel);
      bytes += data.length;
      manifest.push([rel, mode, digest(data)]);
    }
  }
  walk(app);
  if (modes.size) throw Error('Missing executable');
  return { bytes, files: manifest.length, sha256: digest(JSON.stringify(manifest)) };
}

function layout(mount) {
  run(
    'osascript',
    '-e',
    `
    on run argv
      set rootPath to item 1 of argv
      set diskRoot to POSIX file rootPath as alias
      set bg to POSIX file (rootPath & "/.background/bg.png") as alias
      tell application "Finder"
        set w to make new Finder window to diskRoot
        delay 0.5
        if (POSIX path of (target of w as alias)) is not (rootPath & "/") then error "Wrong installer volume"
        set current view of w to icon view
        set toolbar visible of w to false
        set statusbar visible of w to false
        set bounds of w to {160, 120, 760, 500}
        tell icon view options of w
          set arrangement to not arranged
          set icon size to 112
          set text size to 13
          set background picture to bg
        end tell
        set position of item "SpecPilot.app" of w to {165, 175}
        set position of item "Applications" of w to {435, 175}
        update (target of w) without registering applications
        delay 1
        close w
        delay 2
      end tell
    end run
    `,
    mount,
  );
  if (!existsSync(join(mount, '.DS_Store'))) throw Error('Finder did not persist the DMG layout');
}

function createImage(dmg) {
  const background = join(volume, '.background');
  const icon = '.VolumeIcon.icns';
  mkdirSync(background);
  copyFileSync(join(resources, name + '.icns'), join(volume, icon));
  const svg = join(desktop, 'scripts/dmg-bg.svg');
  run('sips', '-s', 'format', 'png', '-z', '380', '600', svg, '--out', join(background, 'bg.png'));
  const writable = join(tmp, 'writable.dmg');
  run('hdiutil', 'create', '-volname', name, '-srcfolder', volume, '-fs', 'HFS+', '-format', 'UDRW', writable);

  // Never address the disk by name: another SpecPilot installer may already be mounted.
  const mount = join('/Volumes', name + '-' + randomUUID());
  const finder =
    !/^(1|true|yes)$/i.test(process.env.CI) &&
    lstatSync('/dev/console').uid === process.getuid() &&
    spawnSync('/usr/bin/pgrep', ['-U', String(process.getuid()), '-x', 'Finder']).status === 0;
  try {
    run('hdiutil', 'attach', '-readwrite', '-noverify', '-noautoopen', '-mountpoint', mount, writable);
    if (finder) layout(mount);
    else console.warn('CI or no GUI session: skipping Finder layout (.DS_Store).');
    // Finder can remove the volume icon and clear its custom flag while saving the layout.
    if (!existsSync(join(mount, icon))) copyFileSync(join(volume, icon), join(mount, icon));
    if (existsSync('/usr/bin/SetFile')) run('SetFile', '-a', 'C', mount);
  } finally {
    if (existsSync(mount)) {
      try {
        run('hdiutil', 'detach', mount);
      } catch {
        run('hdiutil', 'detach', '-force', mount);
      }
    }
  }
  run('hdiutil', 'convert', writable, '-format', 'UDZO', '-imagekey', 'zlib-level=9', '-o', dmg);
}

try {
  mkdirSync(volume);
  run('ditto', '--noextattr', '--noqtn', join(electron, 'Electron.app'), app);
  brand();
  stage();
  run('codesign', '--force', '--deep', '--sign', '-', app);
  run('codesign', '--verify', '--deep', '--strict', app);
  const application = audit();
  symlinkSync('/Applications', join(volume, 'Applications'));
  const dmg = join(tmp, image);
  createImage(dmg);
  console.log(run('hdiutil', 'verify', dmg));
  const bytes = readFileSync(dmg);
  renameSync(app, join(out, product));
  renameSync(dmg, join(out, image));
  console.log(
    JSON.stringify(
      {
        out,
        version,
        arch: process.arch,
        application,
        image: { bytes: bytes.length, sha256: digest(bytes) },
      },
      null,
      2,
    ),
  );
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
