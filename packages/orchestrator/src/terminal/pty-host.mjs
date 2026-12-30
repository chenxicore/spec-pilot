import { cliLaunch } from '../../../../src/server/process/cli-launch.mjs';
import { signalTree, drainWindowsTree } from '../../../../src/server/process/process-tree.mjs';
// Cross-platform PTY relay powered by node-pty (POSIX PTY on macOS/Linux, ConPTY on Windows).
import { join } from 'node:path';
import { createConnection } from 'node:net';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';

const pty = createRequire(import.meta.url)('node-pty');

const sock = process.env.SP_SOCK ?? '';
const port = Number(process.env.SP_PORT);
const nonce = process.env.SP_NONCE ?? '';
delete process.env.SP_SOCK;
delete process.env.SP_PORT;
delete process.env.SP_NONCE;
delete process.env.ELECTRON_RUN_AS_NODE;

const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';

function pickShell() {
  if (isWin) {
    const system = join(process.env.SystemRoot || 'C:\\Windows', 'System32');
    for (const candidate of [
      join(process.env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe'),
      join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ]) {
      if (existsSync(candidate)) return { file: candidate, args: ['-NoLogo'] };
    }
    return { file: join(system, 'cmd.exe'), args: ['/d'] };
  }
  if (isMac && existsSync('/bin/zsh')) {
    return { file: '/bin/zsh', args: ['-f'] };
  }
  if (existsSync('/bin/bash')) {
    return { file: '/bin/bash', args: ['--norc', '--noprofile'] };
  }
  return { file: '/bin/sh', args: [] };
}

const stream = sock ? createConnection({ path: sock }) : createConnection({ host: '127.0.0.1', port });
if (!sock) stream.setNoDelay(true);

let term;
let exiting = false;

function killTree() {
  if (!term || exiting) return;
  exiting = true;
  const pid = term.pid;
  if (isWin && pid > 1) {
    void drainWindowsTree(pid).then(() => process.exit(0), () => process.exit(1));
    return;
  }
  try {
    if (!isWin && pid > 1) signalTree(pid, 'SIGTERM');
  } catch {}
  try {
    term.kill();
  } catch {}
  if (!isWin && pid > 1) {
    setTimeout(() => {
      try {
        signalTree(pid, 'SIGKILL');
      } catch {}
      process.exit(0);
    }, 180).unref();
  }
}

stream.on('connect', () => {
  stream.write(nonce + '\n');
});

function launch(hosted) {
  try {
    const { file, args } = hosted ?? pickShell();
    if (hosted && realpathSync.native(file) !== file) throw Error('CLI path changed');
    const env = { ...process.env, ...hosted?.env };
    env.TERM = 'xterm-256color';
    env.COLORTERM = 'truecolor';
    env.CLICOLOR = '1';
    env.LANG = env.LANG || 'en_US.UTF-8';
    if (!isWin) {
      if (env.TMPDIR) env.HOME = env.TMPDIR;
      env.HISTFILE = '/dev/null';
      env.PS1 = file.endsWith('zsh') ? '%n@%m %1~ %# ' : '\\u@\\h \\W $ ';
      env.PROMPT = env.PS1;
      env.RPROMPT = '';
      env.PROMPT_EOL_MARK = '';
    }

    if (hosted?.sha256 && createHash('sha256').update(readFileSync(file)).digest('hex') !== hosted.sha256)
      throw Error('CLI executable changed');

    const cli = cliLaunch(file, args);
    term = pty.spawn(cli.file, cli.windowsVerbatimArguments ? cli.args.join(' ') : cli.args, {
      name: 'xterm-256color',
      cols: 80,
      rows: 24,
      cwd: process.cwd(),
      env,
      useConpty: isWin ? true : undefined,
    });
  } catch (err) {
    stream.write(`0\n${String(err?.message || err)}\n`);
    stream.end();
    process.exit(1);
    return;
  }
  stream.write(String(term.pid) + '\n');
  term.onData((data) => {
    if (!stream.destroyed && stream.writable) stream.write(data);
  });
  term.onExit(() => {
    if (isWin && exiting) return;
    if (!stream.destroyed) stream.end(() => process.exit(0));
    else process.exit(0);
  });
}

let packet = '';
stream.setEncoding('utf8');
stream.on('data', (chunk) => {
  packet += chunk;
  let nl;
  while ((nl = packet.indexOf('\n')) !== -1) {
    const line = packet.slice(0, nl);
    packet = packet.slice(nl + 1);
    if (!term) {
      launch(JSON.parse(line));
      continue;
    }
    try {
      const msg = JSON.parse(line);
      if (typeof msg.rows === 'number' && typeof msg.cols === 'number') {
        term.resize(Math.max(2, msg.cols), Math.max(2, msg.rows));
      } else if (msg.signal === 'interrupt') {
        term.write('\x03');
      } else if (typeof msg.data === 'string') {
        term.write(msg.data);
      } else if (typeof msg.input === 'string') {
        term.write(msg.input + '\r');
      }
    } catch {}
  }
});

stream.on('close', killTree);
stream.on('error', killTree);
process.on('SIGTERM', killTree);
process.on('SIGINT', killTree);
