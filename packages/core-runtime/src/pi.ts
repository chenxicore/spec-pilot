import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readOnlyInvocation } from '../../../src/server/process/read-only-invocation.mjs';
import { interactionSafe } from '../../../src/server/process/workspace-interaction.mjs';
import type { Invocation } from './channel';
import type { Turn } from './pool';

const flags = [
  '--offline',
  '--no-approve',
  '--no-extensions',
  '--no-mcp',
  '--no-skills',
  '--no-prompt-templates',
  '--no-context-files',
  '--no-themes',
];
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
function isolate(inv: Invocation, cwd: string) {
  const home = inv.env.TMPDIR!;
  const agent = join(home, 'agent');
  mkdirSync(agent, { mode: 0o700 });
  const auth = join(homedir(), '.pi', 'agent', 'auth.json');
  if (existsSync(auth)) {
    if (
      realpathSync(auth) !== auth ||
      !lstatSync(auth).isFile() ||
      auth.startsWith(cwd + '/') ||
      /[\x00-\x1f]/.test(auth)
    )
      throw Error('Invalid Pi auth path');
    symlinkSync(auth, join(agent, 'auth.json'));
    // Pi 1.10 locks the real path, not the alias. Only the empty lock directory
    // may be created/touched/removed. No write permission to auth.json or its parent.
    if (process.platform === 'darwin' && inv.command === '/usr/bin/sandbox-exec' && inv.args[0] === '-p')
      inv.args[1] +=
        ' (allow file-write-create file-write-unlink file-write-times (literal ' +
        JSON.stringify(auth + '.lock') +
        '))';
  }
  inv.env.HOME = home;
  for (const k of Object.keys(inv.env))
    if (k.startsWith('XDG_') || k === 'NODE_PATH' || k === 'SSH_AUTH_SOCK') delete inv.env[k];
  inv.args.push(...flags, '--agent-dir', agent);
}
export function piList(command: string, cwd: string) {
  const inv = readOnlyInvocation(command, [], cwd, { PATH: process.env.PATH, NO_COLOR: '1', CI: '1' });
  try {
    isolate(inv, cwd);
    inv.args.push('--list-models');
    return inv;
  } catch (e) {
    inv.cleanup();
    throw e;
  }
}

// Only this host-supplied extension is loaded. Pi's built-in write/edit tools
// have no approval RPC of their own. Fail closed before execution, not on tool_end.
const gate = String.raw`
import {realpathSync, lstatSync} from 'node:fs';
import {resolve,dirname,sep} from 'node:path';
export default function(pi) {
 const root=realpathSync(process.cwd());
 pi.on('tool_call',async(e,ctx)=>{
  const deny={block:true,reason:'Denied by SpecPilot',terminate:true};
  try {
   if(!['read','grep','find','ls','write','edit'].includes(e.toolName)) return deny;
   const raw=e.input.path??'.';
   if(typeof raw!=='string'||raw.startsWith('~')||raw.startsWith('@')||raw.includes('://')) return deny;
   const path=resolve(root,raw);
   if(path!==root&&!path.startsWith(root+sep)) return deny;
   let current=path;
   while(!lstatSync(current,{throwIfNoEntry:false})) current=dirname(current);
   if(realpathSync(current)!==current) return deny;
   if(e.toolName==='write'||e.toolName==='edit'){
    if(!ctx.hasUI || !await ctx.ui.confirm('SpecPilot',JSON.stringify({title:e.toolName,rawInput:e.input}))) return deny;
   }
  } catch { return deny; }
 });
 pi.on('session_start',async(_,ctx)=>ctx.ui.notify('SpecPilot Ready'));
}
`;

function transcript(dir: string, id: string, cwd: string, secrets: string[]) {
  const files = readdirSync(dir).filter((f) => f.endsWith('_' + id + '.jsonl'));
  if (files.length !== 1 || !/^[\dTZ.-]+_[a-f0-9-]+\.jsonl$/.test(files[0]))
    throw Error('Missing Pi session');
  const path = join(dir, files[0]);
  const stat = lstatSync(path);
  if (realpathSync(path) !== path || !stat.isFile() || stat.nlink !== 1 || stat.size > 8 * 1024 * 1024)
    throw Error('Invalid Pi session');
  const body = readFileSync(path, 'utf8');
  const lines = body.trimEnd().split('\n');
  const header = JSON.parse(lines[0]);
  if (
    header.type !== 'session' ||
    header.id !== id ||
    header.cwd !== cwd ||
    lines.length < 2 ||
    !lines.every((line) => interactionSafe(JSON.parse(line), secrets, 8 * 1024 * 1024))
  )
    throw Error('Unsafe Pi session');
  return { name: files[0], body };
}
function transfer(from: string, to: string, id: string, cwd: string, secrets: string[]) {
  const { name, body } = transcript(from, id, cwd, secrets);
  writeFileSync(join(to, name), body, { mode: 0o600, flag: 'wx' });
}
export function piInvocation(
  inv: Invocation,
  t: Turn,
  root: string,
  binding: string,
  id: string,
  secrets: string[],
) {
  const { workingDir: cwd, model, reasoningEffort, archiveRef } = t;
  if (
    !['darwin', 'linux'].includes(process.platform) ||
    !uuid.test(id) ||
    !!archiveRef !== !!t.sessionId ||
    t.images?.length
  )
    throw Error('Invalid Pi session or attachment');
  if (model && !/^[\w.-]+\/[\w][\w./-]*$/.test(model)) throw Error('Pi requires provider/model');
  isolate(inv, cwd);
  const scratch = inv.env.TMPDIR!;
  const data = join(scratch, 'sessions');
  mkdirSync(data, { mode: 0o700 });
  if (archiveRef) {
    if (!uuid.test(archiveRef)) throw Error('Invalid Pi archive');
    const from = join(root, 'pi-' + archiveRef);
    const meta = join(from, 'binding');
    if (realpathSync(meta) !== meta || readFileSync(meta, 'utf8') !== binding)
      throw Error('Pi session mismatch');
    transfer(from, data, id, cwd, secrets);
  }
  const hook = join(scratch, 'gate.mjs');
  writeFileSync(hook, gate, { flag: 'wx', mode: 0o600 });
  const tools = 'read,grep,find,ls' + (t.mode === 'read-only' ? '' : ',write,edit');
  inv.args.push(
    '--mode',
    'rpc',
    '--tools',
    tools,
    '--extension',
    hook,
    '--session-dir',
    data,
    '--session-id',
    id,
  );
  if (model) inv.args.push('--model', model);
  if (reasoningEffort) inv.args.push('--thinking', reasoningEffort);
  return data;
}
export function savePi(
  root: string,
  data: string,
  id: string,
  cwd: string,
  binding: string,
  secrets: string[],
) {
  const ref = randomUUID(),
    dir = join(root, 'pi-' + ref);
  mkdirSync(dir, { mode: 0o700 });
  try {
    transfer(data, dir, id, cwd, secrets);
    writeFileSync(join(dir, 'binding'), binding, { mode: 0o600, flag: 'wx' });
    return ref;
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}
