import { cliLaunch } from '../../../src/server/process/cli-launch.mjs';
// Child stays in the durable supervisor's group. Only the current turn's
// incoming wire frames are retained in memory, never persisted as raw logs.
import { connect, createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpathSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const { SP_SOCKET: path, SP_AUTH: auth } = process.env;
let socket,
  child,
  timer,
  run,
  frames = [],
  sent = 0,
  size = 0;
function bind(peer, initial) {
  socket = peer;
  clearTimeout(timer);
  peer.on('error', () => peer.destroy());
  peer.on('close', () => {
    if (socket !== peer) return;
    socket = undefined;
    timer = setTimeout(() => process.exit(1), 30000);
  });
  const lines = createInterface({ input: peer });
  lines.on('line', (line) => {
    if (socket !== peer) return;
    const m = JSON.parse(line);
    if (!child && initial) {
      if (m.trusted) {
        const { path, sha256 } = m.trusted;
        if (
          realpathSync(path) !== path ||
          createHash('sha256').update(readFileSync(path)).digest('hex') !== sha256
        )
          process.exit(1);
      }
      const cli = cliLaunch(m.command, m.args);
      child = spawn(cli.file, cli.args, { windowsHide: true, windowsVerbatimArguments: cli.windowsVerbatimArguments, env: m.env, stdio: ['pipe', 'pipe', 'ignore'] });
      child.on('error', () => process.exit(1));
      child.stdin.on('error', () => process.exit(1));
      child.on('close', (code) => (socket ? socket.end(() => process.exit(code ?? 1)) : process.exit(1)));
      peer.write(child.pid + '\n');
      createInterface({ input: child.stdout }).on('line', (line) => {
        if ((size += Buffer.byteLength(line) + 1) > 8 * 1024 * 1024) process.exit(1);
        frames.push(line);
        socket?.write(line + '\n');
      });
    } else if (m.begin) {
      run = m.begin;
      frames = [];
      size = sent = 0;
    } else if (m.end) process.exit(0);
    else if (m.packet) {
      sent++;
      child.stdin.write(JSON.stringify(m.packet) + '\n');
    }
  });
}
const first = connect(path);
bind(first, true);
first.write(auth + '\n');
createServer((peer) => {
  peer.on('error', () => peer.destroy());
  peer.setTimeout(2000, () => peer.destroy());
  peer.once('data', (bytes) => {
    if (socket || !run || bytes.toString() !== auth + ' ' + run + '\n') return peer.destroy();
    peer.setTimeout(0);
    bind(peer, false);
    peer.write(JSON.stringify({ pid: child.pid, sent, lines: frames.length }) + '\n');
    for (const line of frames) peer.write(line + '\n');
  });
}).listen(path + 'r');
