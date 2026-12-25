// Deterministic app-server peer for desktop smoke, no model or home access.
import { createInterface } from 'node:readline';
import { writeFileSync, appendFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
if (process.argv.includes('--version')) {
  console.log('codex 1.0.0');
  process.exit(0);
}
if (process.argv.includes('--help') || process.argv.includes('login')) process.exit();
const log = join(dirname(process.cwd()), 'wire');
const threadId = 'smoke';
const turns = [];
let turnId, example;
const site = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Field Notes</title><style>body{font:16px system-ui;background:#f1f5ed;color:#1c443b;margin:8vw}button{border:0;background:#23564b;color:white;border-radius:22px;padding:12px 20px}</style><h1>Field Notes</h1><p>Day trips · Lakeside trail</p><button id="save">Save trail</button><output></output><script>const display=()=>document.querySelector('output').textContent=localStorage.trail||'';document.querySelector('button').onclick=()=>{localStorage.trail='Saved';display()};display()</script>`;
const tool = `<!doctype html><title>Balance</title><h1>Budget</h1><input type=number><button>Add</button><output></output><script>const display=()=>document.querySelector('output').textContent=localStorage.amount||'0';document.querySelector('button').onclick=()=>{const n=document.querySelector('input').valueAsNumber;if(n>0)localStorage.amount=+(localStorage.amount||0)+n;display()};display()</script>`;
const send = (v) => console.log(JSON.stringify(v));
function done() {
  writeFileSync(
    'index.html',
    example ??
      '<!doctype html><title>SpecPilot artifact ' + turnId + '</title><h1>Preview ' + turnId + '</h1>',
  );
  send({
    method: 'item/agentMessage/delta',
    params: {
      threadId,
      turnId,
      itemId: 'result',
      delta: example ? '路线收藏已保存 · TrailNotebook' : '**Ready** ' + turnId,
    },
  });
  const turn = { id: turnId, status: 'completed' };
  turns.push(turn);
  send({ method: 'turn/completed', params: { threadId, turn } });
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  const reply = (result) => send({ id, result });
  if (method === 'initialize') {
    appendFileSync(log, 'init\n');
    reply({ userAgent: 'local' });
  }
  if (method === 'thread/start' || method === 'thread/resume')
    reply({
      thread: { id: threadId, turns },
      approvalPolicy: params.approvalPolicy,
      approvalsReviewer: 'user',
      sandbox: {
        type: 'workspaceWrite',
        networkAccess: false,
        excludeTmpdirEnvVar: true,
        excludeSlashTmp: true,
        writableRoots: [],
      },
    });
  if (method === 'turn/start') {
    turnId = 'turn' + (turns.length + 1);
    const text = params.input[0].text;
    if (text.startsWith('TRAIL'))
      example =
        site +
        (text.startsWith('TRAIL-BAD')
          ? `<div style="width:2200px">wide</div><script>console.error('Bearer '+['example','private','token'].join('-'))</script>`
          : '');
    else if (text.startsWith('BUDGET')) example = tool;
    appendFileSync(log, JSON.stringify({ pid: process.pid, prompt: params.input[0].text }) + '\n');
    reply({ turn: { id: turnId, status: 'inProgress' } });
    if (!turns.length || example) done();
    else
      send({
        id: 99,
        method: 'item/commandExecution/requestApproval',
        params: { threadId, turnId, itemId: 'check', command: 'update index.html' },
      });
  }
  if (id === 99 && result?.decision === 'accept') done();
}
