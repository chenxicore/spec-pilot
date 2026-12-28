import test from 'node:test';
import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fixture } from '../../core-runtime/test/fixture';
import { agent } from '../src/agents';
import { startBridge } from '../src/index';
import { modelProxies } from '../src/models';

type Bridge = Awaited<ReturnType<typeof startBridge>>;
function script(base: string, name: string, body: string) {
  writeFileSync(join(base, name), '#!' + process.execPath + '\n' + body, { mode: 0o700 });
}
function row(b: Bridge, id = 'antigravity') {
  return b.runner.db.prepare("SELECT rule FROM policy_rules WHERE id=? AND kind='models'").get('models:' + id)
    ?.rule as string | undefined;
}
async function get(b: Bridge, id = 'antigravity', force = false) {
  const r = await fetch(
    'http://127.0.0.1:' + b.config.port + '/api/providers/' + id + '/models' + (force ? '?refresh=1' : ''),
    { headers: { authorization: 'Bearer ' + b.config.token } },
  );
  assert.equal(r.status, 200);
  return r.json();
}
async function until(check: () => unknown) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await wait(30);
  }
  assert.fail('model probe deadline');
}
function gone(pid: number) {
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
}
test('only bare, credential-free proxy authorities and bypass lists are forwarded', () => {
  const allowed = {
    HTTP_PROXY: 'http://127.0.0.1:10808',
    https_proxy: 'https://localhost/',
    ALL_PROXY: 'socks5://[::1]:9000',
    no_proxy: 'localhost,127.0.0.1,::1,.example.org',
  };
  assert.deepEqual(modelProxies(allowed, []), allowed);
  for (const value of [
    'http://user:pass@host',
    'http://host:12345/path',
    'https://host?key=secret',
    'socks4://localhost',
    'file:///tmp',
    'http://sk-' + 'x'.repeat(24),
    'https://host:98765',
    'https://private-host',
    'http://example%40host',
    'http://localhost\n',
  ]) {
    assert.deepEqual(modelProxies({ HTTP_PROXY: value, all_proxy: value }, ['private-host']), {});
  }
  assert.deepEqual(modelProxies({ NO_PROXY: 'x,user:pass@host', OTHER: 'http://localhost' }, []), {});
});

test('warm cache survives restart, stale reads return before one refresh and failed reads never replace it', async (t) => {
  const f = fixture(),
    old = process.env.PATH;
  process.env.PATH = f.base;
  let b = await startBridge(f.root);
  t.after(async () => {
    await b.close();
    process.env.PATH = old;
  });
  agent(b.runner.db, 'codex', { enabled: false });
  agent(b.runner.db, 'opencode', { runMode: 'cli' });
  const log = join(f.base, 'queries');
  const bin = (body: string) =>
    script(f.base, 'agy', `require('fs').appendFileSync(${JSON.stringify(log)},process.pid+'\\n');` + body);
  bin("console.log('one\\tOne\\nunsafe\\thttps://example.org\\nbad\\tsk-'+'x'.repeat(31))");
  await until(() => row(b));
  const initial = JSON.parse(row(b)!);
  assert.deepEqual(Object.keys(initial).sort(), ['command', 'models', 'source', 'updatedAt']);
  assert.deepEqual(initial.models, [{ id: 'one', label: 'One' }]);
  assert.equal(initial.command, join(f.base, 'agy'));
  const calls = () => readFileSync(log, 'utf8').trim().split('\n').map(Number);
  const hit = async () => {
    const start = performance.now();
    const data = await get(b);
    // Allow scheduling jitter in CI; the blocked CLI below must never be awaited.
    assert(performance.now() - start < 250);
    assert.deepEqual(data.models, initial.models);
    assert.equal(data.source, 'agent');
  };
  await hit();
  assert.equal(calls().length, 1);
  assert.equal(row(b, 'codex'), undefined);
  assert.equal(row(b, 'opencode'), undefined);
  await b.close();
  const gate = join(f.base, 'gate');
  bin(
    `const timer=setInterval(()=>{if(require('fs').existsSync(${JSON.stringify(gate)})){clearInterval(timer);console.log('two\\tTwo')}},30);`,
  );
  b = await startBridge(f.root);
  await hit();
  assert.equal(calls().length, 1);
  b.runner.db
    .prepare("UPDATE policy_rules SET rule=json_set(rule,'$.updatedAt',?) WHERE id='models:antigravity'")
    .run(Date.now() - 1800001);
  await Promise.all([hit(), hit()]);
  await until(() => calls().length === 2);
  await hit();
  assert.equal(calls().length, 2);
  writeFileSync(gate, 'ok');
  await until(() => JSON.parse(row(b)!).models[0].id === 'two');
  assert.equal(calls().length, 2);
  const saved = row(b);
  bin('process.exit(1)');
  assert.equal((await get(b, 'antigravity', true)).source, 'unavailable');
  assert.equal(row(b), saved);
  assert.equal((await get(b)).models[0].id, 'two');
  b.runner.db.prepare("DELETE FROM policy_rules WHERE id='models:antigravity'").run();
  assert.equal((await get(b)).source, 'unavailable');
  assert.equal(row(b), undefined);
  bin("console.log('one\\tOne')");
  const recovered = await get(b);
  assert.deepEqual(recovered.models, initial.models);
  assert.equal(recovered.source, 'agent');
  await hit();
  assert.equal(calls().length, 5);
  calls().forEach((pid) => gone(-pid));
});
test('actual probe CLI sees only sanitized proxy entries; closing Bridge drains all running warmups', async (t) => {
  const f = fixture();
  const keys = ['PATH', 'HTTP_PROXY', 'HTTPS_PROXY', 'all_proxy', 'NO_PROXY'];
  const prior = keys.map((k) => process.env[k]);
  Object.assign(process.env, {
    PATH: f.base,
    HTTP_PROXY: 'http://127.0.0.1:10808',
    HTTPS_PROXY: 'http://user:pass@host',
    all_proxy: 'file:///bad',
    NO_PROXY: 'localhost,127.0.0.1',
  });
  const exits: { group: number; pid: number }[] = [];
  const events = channel('specpilot.models.exit');
  const collect = (event: unknown) => exits.push(event as (typeof exits)[number]);
  events.subscribe(collect);
  t.after(() => {
    events.unsubscribe(collect);
    keys.forEach((k, i) => {
      const prev = prior[i];
      if (prev === undefined) delete process.env[k];
      else process.env[k] = prev;
    });
  });
  const probes = ['codex', 'opencode', 'agy'];
  for (const name of probes)
    script(
      f.base,
      name,
      `
 const e=process.env;
 const safe=e.HTTP_PROXY==='http://127.0.0.1:10808' && e.NO_PROXY==='localhost,127.0.0.1' && !e.HTTPS_PROXY && !e.all_proxy;
 require('fs').writeFileSync(${JSON.stringify(join(f.base, name + '.pid'))}, JSON.stringify({pid:process.pid,safe}));
 process.on('SIGTERM',()=>{});setInterval(()=>{},1000)`,
    );
  const b = await startBridge(f.root);
  const files = probes.map((n) => join(f.base, n + '.pid'));
  try {
    await until(() => files.every((x) => existsSync(x)));
  } finally {
    await b.close();
  }
  assert.equal(exits.length, 3);
  for (const file of files) {
    const { pid, safe } = JSON.parse(readFileSync(file, 'utf8'));
    gone(-pid);
    gone(pid);
    assert(safe, file);
  }
  exits.forEach((e) => gone(e.pid));
});
