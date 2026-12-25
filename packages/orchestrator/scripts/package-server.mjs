import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildRoot, compiledLauncher, digest, repo, source, stage, version } from '../../desktop/scripts/stage.mjs';

if (!['linux', 'darwin'].includes(process.platform)) throw Error('POSIX staging required');
const label = 'specpilot-host-v' + version + '-' + process.platform + '-' + process.arch;
const { out, put, ui, finish } = stage(label);
for (const file of ['main', 'probe', 'model-probe', 'relay', 'pty-host', 'agent-supervisor']) {
  const path = 'orchestrator/dist/' + file + '.mjs';
  put(path, source(join(buildRoot, 'packages', path)));
}
ui();
put('cli/dist/index.mjs', source(join(buildRoot, 'packages/cli/dist/index.mjs')), 0o755);
put('cli/bin/specpilot.mjs', compiledLauncher(), 0o755);
const files = execFileSync('git', ['-C', repo, 'ls-files', '-z', '--', 'skills'], { encoding: 'utf8' })
  .split('\0')
  .filter(Boolean);
if (!files.length) throw Error('Missing built-in skills');
for (const file of files) {
  if (!/^skills\/[a-z0-9-]+\/(SKILL|references\/[a-z0-9-]+)\.md$/.test(file)) throw Error('Unexpected skill');
  put(file, source(join(repo, file)));
}
for (const file of ['specpilot-host.service', 'install.sh'])
  put(file, source(join(repo, 'packages/orchestrator/scripts', file)), file === 'install.sh' ? 0o755 : 0o644);
const archive = label + '.tar.gz';
execFileSync('tar', ['-czf', archive, label], { cwd: out, env: { ...process.env, COPYFILE_DISABLE: '1' } });
const sha256 = digest(readFileSync(join(out, archive)));
writeFileSync(join(out, archive + '.sha256'), sha256 + '  ' + archive + '\n', { flag: 'wx' });
finish({ archive, sha256 });
