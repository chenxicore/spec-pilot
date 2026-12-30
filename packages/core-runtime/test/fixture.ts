import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
export function fixture(behavior: object = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sp-test-')));
  const workingDir = join(base, 'workspace');
  mkdirSync(workingDir);
  for (const [name, script] of Object.entries({
    codex: 'codex-app-server',
    agy: 'antigravity',
    claude: 'claude-control',
  })) {
    const file = fileURLToPath(
      new URL('../../../src/server/process/fixtures/' + script + '.mjs', import.meta.url),
    );
    writeFileSync(
      join(base, name),
      '#!/bin/sh\nif [ "$2" = "--help" ] || [ "$1" = "login" ]; then echo --stdio; exit 0; fi\nexec "' +
        process.execPath +
        '" "' +
        file +
        '" "$@"\n',
      { mode: 0o700 },
    );
  }
  writeFileSync(join(workingDir, 'fixture-behavior.json'), JSON.stringify(behavior));
  return { base, workingDir, root: join(base, 'data'), path: base + delimiter + process.env.PATH };
}
