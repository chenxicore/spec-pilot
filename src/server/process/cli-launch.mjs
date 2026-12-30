import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join, win32 } from 'node:path';

export function findExecutable(command, searchPath = process.env.PATH || '') {
  if (!/^[a-z][a-z0-9-]*$/.test(command)) throw Error('Invalid executable');
  for (const dir of searchPath.split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    for (const suffix of process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : ['']) {
      const path = join(dir, command + suffix);
      try {
        accessSync(path, constants.X_OK);
        if (!statSync(path).isFile()) continue;
        const file = realpathSync.native(path);
        cliLaunch(file, []);
        return file;
      } catch {}
    }
  }
}

// Node refuses direct .cmd/.bat spawns. Only allow literal, independently
// quoted operands; no cmd expansion, operators, nested quotes or newlines.
export function cliLaunch(file, args, platform = process.platform) {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(file))
    return { file, args, windowsVerbatimArguments: false };
  if (!/^[a-z]:[\\/]/i.test(file) ||
      [file, ...args].some(s => /[\x00-\x1f"%!&|<>^()]/.test(s)))
    throw Error('Unsupported Windows batch path or argument');
  const cmd = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
  const operands = [file, ...args].map(s => '"' + s + '"').join(' ');
  return { file: cmd, args: ['/d', '/v:off', '/s', '/c', '"' + operands + '"'], windowsVerbatimArguments: true };
}
