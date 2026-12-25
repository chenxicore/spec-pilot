import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fixture } from '../../core-runtime/test/fixture';
import { startBridge } from '../src/index';
import { agent } from '../src/agents';

async function setup(t: TestContext) {
  const f = fixture(),
    previous = process.env.PATH;
  process.env.PATH = f.base;
  const bridge = await startBridge(f.root);
  t.after(async () => {
    process.env.PATH = previous;
    await bridge.close();
  });
  const request = (id: string, q = '', token = bridge.config.token) =>
    fetch('http://127.0.0.1:' + bridge.config.port + '/api/providers/' + id + '/models' + q, {
      headers: { authorization: 'Bearer ' + token },
    });
  const get = async (id: string, q = '') => {
    const res = await request(id, q);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return res.json();
  };
  const script = (name: string, body: string, base = f.base) =>
    writeFileSync(join(base, name), '#!' + process.execPath + '\n' + body, { mode: 0o700 });
  return { ...f, get, request, script, db: bridge.runner.db, token: bridge.config.token };
}
test('read-only model catalog: auth, cache, force refresh/coalescing, path drift and filtering', async (t) => {
  const { base, request, get, db, script, token, workingDir } = await setup(t);
  const log = join(base, 'queries');
  script(
    'agy',
    `require("fs").appendFileSync(${JSON.stringify(log)},process.pid+"\\n");
 console.log("alpha\\tAlpha 1.0\\nurl\\thttps://example.test\\nalpha\\tAlpha 1.0\\nurl\\thttps://example.test\\nunsafe\\t<x>\\ninvalid;\\tTest\\ntoken\\t${token}\\nprivate\\tprivate-model-value\\nspoof\\tA\\u202eB")`,
  );
  assert.equal((await request('antigravity', '', 'bad')).status, 401);
  assert.equal((await request('antigravity', '?command=test')).status, 400);
  const local = 'local-' + randomUUID();
  db.prepare('INSERT INTO local_agents VALUES(?,?)').run(
    local,
    JSON.stringify({ id: local, models: ['local/fast', '--bad', 'private-model-value'] }),
  );
  db.prepare('INSERT INTO agent_private VALUES(?,?)').run(
    local,
    JSON.stringify({ PRIVATE: 'private-model-value' }),
  );
  assert.deepEqual(await get(local), {
    source: 'configured',
    models: [{ id: 'local/fast', label: 'local/fast' }],
  });
  const first = await get('antigravity');
  assert.deepEqual(first, { source: 'agent', models: [{ id: 'alpha', label: 'Alpha 1.0' }] });
  assert.deepEqual(await get('antigravity'), first);
  const calls = () => readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(calls().length, 1);
  await Promise.all([get('antigravity', '?refresh=1'), get('antigravity', '?refresh=1')]);
  assert.equal(calls().length, 2);
  for (const pid of calls()) assert.throws(() => process.kill(-Number(pid), 0), { code: 'ESRCH' });
  const bin = join(base, 'bin');
  mkdirSync(bin);
  script('agy', 'console.log("beta\\tBeta")', bin);
  process.env.PATH = bin;
  assert.equal((await get('antigravity')).models[0].id, 'beta');
  agent(db, 'antigravity', { enabled: false });
  assert.equal((await get('antigravity')).source, 'unavailable');
  db.prepare('INSERT INTO workspaces(id,path) VALUES(?,?)').run(randomUUID(), workingDir);
  script('opencode', 'console.log("bad/checkout")', workingDir);
  process.env.PATH = workingDir;
  assert.equal((await get('opencode')).source, 'unavailable');
});
test('Claude aliases only when installed; unsupported CLI, malformed and failed probes degrade', async (t) => {
  const { get, script, workingDir } = await setup(t);
  assert.deepEqual(await get('claude'), {
    source: 'builtin',
    models: ['sonnet', 'opus', 'haiku'].map((id) => ({ id, label: id })),
  });
  script('opencode', 'console.log("invalid")');
  assert.deepEqual(await get('opencode'), { source: 'unavailable', models: [] });
  script('codex', 'process.exit(1)');
  assert.equal((await get('codex')).source, 'unavailable');
  process.env.PATH = workingDir;
  assert.equal((await get('claude')).source, 'unavailable');
});
test('Codex model/list timeout reaps a TERM-resistant query group before return', async (t) => {
  const { base, get, script, db } = await setup(t);
  const log = join(base, 'group');
  script(
    'codex',
    `require('fs').writeFileSync(${JSON.stringify(log)},String(process.pid)); process.on('SIGTERM',()=>{});setInterval(()=>{},1000)`,
  );
  const models = [{ id: 'last-good', label: 'Last Good' }];
  db.prepare("INSERT INTO policy_rules(id,kind,rule) VALUES('models:codex','models',?)").run(
    JSON.stringify({ command: join(base, 'codex'), updatedAt: Date.now(), source: 'agent', models }),
  );
  assert.equal((await get('codex', '?refresh=1')).source, 'unavailable');
  assert.deepEqual((await get('codex')).models, models);
  assert.throws(() => process.kill(-Number(readFileSync(log, 'utf8')), 0), { code: 'ESRCH' });
});
