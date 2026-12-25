import assert from 'node:assert/strict';
import test from 'node:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { channel } from 'node:diagnostics_channel';
import { fixture } from '../../core-runtime/test/fixture';
import { startBridge } from '../src';
import { agent } from '../src/agents';
import { entrants } from '../src/race';
import { savePlaybook } from '../src/memory/playbooks';

test('Pi offline catalog: strict rows, credentials filtered, 60s TTL, force refresh, role/CLI boundaries', async (t) => {
  const f = fixture(),
    path = process.env.PATH;
  process.env.PATH = f.base;
  const b = await startBridge(f.root);
  const db = b.runner.db;
  const groups: number[] = [];
  const events = channel('specpilot.models.exit');
  const record = (value: unknown) => {
    const e = value as { id: string; group: number };
    if (e.id === 'pi') groups.push(e.group);
  };
  events.subscribe(record);
  t.after(async () => {
    await b.close();
    events.unsubscribe(record);
    process.env.PATH = path;
    for (const g of groups) assert.throws(() => process.kill(-g, 0), { code: 'ESRCH' });
  });
  const bin = join(f.base, 'pi');
  const script = (name: string) =>
    writeFileSync(
      bin,
      '#!' +
        process.execPath +
        '\n' +
        `
 const args=process.argv;
 if(!args.includes('--offline') || !args.includes('--list-models')|| !args.includes('--no-extensions') || !args.includes('--no-mcp'))process.exit(2);
 console.log('provider  model  context max-out thinking images');
 console.log('local   ${name}  1M  32K yes no');
 console.log('local   ${name}  1M  32K yes no');
 console.log('bad   <file>  1M  32K yes no');
 console.log('local sk-'+'x'.repeat(35)+' 1M 32K yes no');
 console.log('unexpected footer');
 `,
      { mode: 0o700 },
    );
  const read = async (force = false) => {
    const res = await fetch(
      'http://127.0.0.1:' + b.config.port + '/api/providers/pi/models' + (force ? '?refresh=1' : ''),
      { headers: { authorization: 'Bearer ' + b.config.token } },
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return (await res.json()).models;
  };
  script('alpha');
  assert.deepEqual(await read(), [{ id: 'local/alpha', label: 'alpha' }]);
  script('beta');
  assert.equal((await read())[0].label, 'alpha');
  db.prepare("UPDATE policy_rules SET rule=json_set(rule,'$.updatedAt',?) WHERE id='models:pi'").run(
    Date.now() - 60001,
  );
  assert.equal((await read())[0].label, 'alpha');
  assert.equal((await read(true))[0].id, 'local/beta');
  assert(groups.length >= 2);
  const role = { provider: 'pi', model: 'local/beta' } as const;
  const book = {
    name: 'Pi',
    slug: 'pi-flow',
    lead: role,
    coder: role,
    reviewer: role,
    maxRework: 0,
    rules: '',
  };
  assert(savePlaybook(db, b.config.token, book));
  entrants(db, [role, { ...role, model: 'local/alpha' }], []);
  assert.throws(() => agent(db, 'copilot', { runMode: 'chat' }));
  assert.throws(() => agent(db, 'codex', { effort: 'xhigh' }));
  agent(db, 'pi', { runMode: 'cli', effort: 'xhigh' });
  assert.throws(() => savePlaybook(db, b.config.token, { ...book, slug: 'another' }), /unavailable/);
  assert.throws(() => entrants(db, [role, { ...role, model: 'local/alpha' }], []));
});
