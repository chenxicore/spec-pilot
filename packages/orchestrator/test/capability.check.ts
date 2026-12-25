import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  existsSync,
  readFileSync,
  renameSync,
  linkSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
  statSync,
} from 'node:fs';
import { fixture } from '../../core-runtime/test/fixture';
import {
  importPersonalSkill,
  updatePersonalSkill,
  deletePersonalSkill,
  catalog,
  createPersonalSkill,
  setGlobalSkillEnabled,
  skillPrompt,
} from '../src/skills';
import { startBridge } from '../src/index';
import { nativeServers } from '../../core-runtime/src/session';
import { type Turn } from '@specpilot/core-runtime';
test('three skill roots, explicit pointers and zero-noise turns', async (c) => {
  const f = fixture(),
    b = await startBridge(f.root),
    db = b.runner.db;
  c.after(() => b.close());
  db.prepare("INSERT INTO workspaces(id,path) VALUES('w',?)").run(f.workingDir);
  const roots = {
    workspace: join(f.workingDir, '.agents/skills'),
    'built-in': join(f.base, 'built'),
    user: join(f.base, 'user'),
  };
  for (const [key, dir] of Object.entries(roots)) {
    mkdirSync(join(dir, key), { recursive: true });
    writeFileSync(
      join(dir, key, 'SKILL.md'),
      '---\nname: ' + key + '\ndescription: Test\n---\nPrivate instructions',
    );
  }
  mkdirSync(join(roots.user, 'bad'));
  writeFileSync(join(roots.user, 'bad/SKILL.md'), 'sk-' + 't'.repeat(40));
  symlinkSync(roots.workspace, join(roots.user, 'linked'));
  const items = catalog(db, 'w', f.workingDir, 'token', roots);
  assert.deepEqual(
    items.map((i) => i.source),
    Object.keys(roots),
  );
  const builtin = () => catalog(db, 'w', f.workingDir, 'token', roots).find((i) => i.source === 'built-in')!;
  assert.ok(builtin().enabled && !builtin().explicit);
  setGlobalSkillEnabled(db, builtin().key, true);
  assert.ok(builtin().explicit && builtin().enabled);
  db.prepare("INSERT INTO skill_settings VALUES('w',?,0)").run(builtin().key);
  assert.equal(builtin().enabled, false);
  const args = [' hello ', db, 'w', f.workingDir, 'token'] as const;
  assert.equal(skillPrompt(...args), ' hello ');
  const output = skillPrompt(...args, [items[0].key]);
  assert.ok(output.includes(items[0].path) && !output.includes('Private instructions'));
  assert.equal(skillPrompt(...args, [], items[0].key), output);
  db.prepare("INSERT INTO skill_settings VALUES('w',?,0)").run(items[0].key);
  assert.throws(() => skillPrompt(...args, [items[0].key]));
  // Verify YAML folded multiline description (>-) unfolds cleanly and createPersonalSkill + global disable work.
  mkdirSync(join(roots.user, 'folded'), { recursive: true });
  writeFileSync(
    join(roots.user, 'folded/SKILL.md'),
    '---\nname: folded\ndescription: >-\n  First line summary\n  second line detail.\n---\nFolded body',
  );
  const folded = catalog(db, 'w', f.workingDir, 'token', roots, 'user:folded')[0];
  assert.equal(folded.description, 'First line summary second line detail.');
  const created = createPersonalSkill(f.root, 'token', {
    name: 'my-rule',
    description: 'Personal check',
    body: '# Rule\nAlways test.',
  });
  assert.equal(created.key, 'personal:my-rule');
  const personalRoots = { ...roots, personal: join(f.root, 'skills') };
  const readBack = catalog(db, '', f.root, 'token', personalRoots, 'personal:my-rule')[0];
  assert.equal(readBack.description, 'Personal check');
  assert.equal(readBack.enabled, true);
  setGlobalSkillEnabled(db, 'personal:my-rule', false);
  assert.equal(catalog(db, 'w', f.workingDir, 'token', personalRoots, 'personal:my-rule')[0].enabled, false);
  assert.throws(() => skillPrompt('hi', db, 'w', f.workingDir, 'token', ['personal:my-rule'], '', f.root));
  assert.throws(() =>
    createPersonalSkill(f.root, 'token', { name: 'my-rule', description: 'Dup', body: 'Dup' }),
  );
  assert.throws(() =>
    createPersonalSkill(f.root, 'token', {
      name: 'bad-secret',
      description: 'Leak',
      body: 'sk-' + 'a'.repeat(40),
    }),
  );
  console.log({ sources: items.map((i) => i.source), zeroNoise: true });
});
test('personal imports: folder, file, bounded regular UTF-8, no links, secrets or overwrite', () => {
  const f = fixture();
  mkdirSync(f.root);
  const source = (name: string, body: string | Buffer) => {
    const dir = join(f.workingDir, name);
    mkdirSync(dir);
    const path = join(dir, 'SKILL.md');
    writeFileSync(path, body);
    return path;
  };
  const token = 'fixture-session-credential';
  const load = (path: string) => importPersonalSkill(f.root, token, path);
  const text = '---\nname: "api-review"\ndescription: Review\n---\n# Check';
  const file = source('input', text);
  writeFileSync(join(f.workingDir, 'input', 'run.sh'), 'not part of the import');
  assert.equal(load(join(f.workingDir, 'input')).key, 'personal:api-review');
  const dir = join(f.root, 'skills/api-review');
  const target = join(dir, 'SKILL.md');
  assert.equal(statSync(target).mode & 0o777, 0o600);
  assert.equal(existsSync(join(dir, 'run.sh')), false);
  writeFileSync(file, text + ' - changed');
  assert.throws(() => load(file), /Skill 已存在/);
  assert.equal(readFileSync(target, 'utf8'), text);
  assert.equal(load(source('plain', '# Plain markdown')).key, 'personal:plain');
  symlinkSync(join(f.workingDir, 'input'), join(f.workingDir, 'alias'));
  assert.throws(() => load(join(f.workingDir, 'alias')));
  assert.throws(() => load(join(f.workingDir, 'alias/SKILL.md')));
  const bad = join(f.workingDir, 'links');
  mkdirSync(bad);
  symlinkSync(file, join(bad, 'SKILL.md'));
  assert.throws(() => load(bad));
  mkdirSync(join(f.workingDir, 'hard'));
  linkSync(file, join(f.workingDir, 'hard/SKILL.md'));
  assert.throws(() => load(join(f.workingDir, 'hard')));
  for (const [i, content] of [
    'a'.repeat(128 * 1024 + 1),
    Buffer.from([0xc0, 0x80]),
    'a\0b',
    '   ',
    token,
    'sk-' + 'a'.repeat(40),
    '---\nname: ../escape\n---\n# Test',
    '---\nname: auth\n---\n# Test',
    '---\nname: Upper Case\n---\n# Test',
  ].entries()) {
    const path = source('invalid-' + i, content);
    assert.throws(() => load(path));
    assert.equal(existsSync(join(f.root, 'skills/invalid-' + i)), false);
  }
  assert.throws(() => load(join(f.workingDir, 'input/run.sh')));
  assert.throws(() => load('SKILL.md'));
});

test('personal edit and delete preserve metadata, reject substitutions and clear policy state', async (c) => {
  const f = fixture();
  const bridge = await startBridge(f.root);
  c.after(() => bridge.close());
  const { token } = bridge.config;
  const db = bridge.runner.db;
  const input = join(f.workingDir, 'SKILL.md');
  writeFileSync(input, '---\nname: qa\ndescription: >-\n  Initial\n  summary\nlicense: MIT\n---\n# Original');
  const { key } = importPersonalSkill(f.root, token, input);
  setGlobalSkillEnabled(db, key, false);
  const dir = join(f.root, 'skills/qa');
  const file = join(dir, 'SKILL.md');
  const edit = { description: 'Test "summary"', body: '# Revised' };
  const update = (id: string) => updatePersonalSkill(f.root, token, id, edit);
  const remove = (id: string) => deletePersonalSkill(db, f.root, token, id);
  for (const id of ['built-in:qa', 'user:qa', 'workspace:qa', 'personal:../qa']) {
    assert.throws(() => update(id));
    assert.throws(() => remove(id));
  }
  assert.throws(() => updatePersonalSkill(f.root, token, key, { ...edit, body: token }));
  assert.throws(() => updatePersonalSkill(f.root, token, key, { ...edit, description: '' }));
  assert.throws(
    () => updatePersonalSkill(f.root, token, key, { ...edit, version: '0'.repeat(64) }),
    /已被替换/,
  );
  const original = statSync(file);
  update(key);
  assert.notEqual(statSync(file).ino, original.ino);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.match(readFileSync(file, 'utf8'), /license: MIT\n---\n\n# Revised/);
  const row = catalog(db, '', f.root, token, { personal: join(f.root, 'skills') }, key)[0];
  assert.equal(row.description, edit.description);
  assert.equal(row.enabled, false);
  renameSync(file, file + '.original');
  symlinkSync(input, file);
  assert.throws(() => update(key));
  assert.throws(() => remove(key));
  renameSync(file + '.original', file);
  renameSync(dir, dir + '.original');
  symlinkSync(f.workingDir, dir);
  assert.throws(() => update(key));
  assert.throws(() => remove(key));
  assert.match(readFileSync(input, 'utf8'), /# Original/);
  renameSync(dir, dir + '.link');
  renameSync(dir + '.original', dir);
  const rule = () => db.prepare('SELECT id FROM policy_rules WHERE id=?').get('skill:' + key);
  assert.ok(rule());
  remove(key);
  assert.equal(rule(), undefined);
  assert.equal(existsSync(dir), false);
  assert.ok(existsSync(input));
});

test('skill mutations require desktop authentication and localize rejected requests', async (c) => {
  const f = fixture(),
    bridge = await startBridge(f.root);
  c.after(() => bridge.close());
  const { port, token } = bridge.config;
  for (const [method, path, payload] of [
    ['POST', 'import', { sourcePath: 'invalid' }],
    ['PUT', 'global/built-in:qa', { description: 'Updated', body: 'Body' }],
    ['DELETE', 'global/user:qa', undefined],
  ] as const) {
    const url = 'http://127.0.0.1:' + port + '/api/skills/' + path;
    assert.equal((await fetch(url, { method })).status, 401);
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        'Accept-Language': 'en-US',
      },
      body: JSON.stringify(payload),
    });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /Choose a folder|Only custom skills/);
  }
});

test('offline MCP stdio, masks, grants, read-only isolation and config invalidation', async (c) => {
  const f = fixture(),
    b = await startBridge(f.root),
    db = b.runner.db;
  c.after(() => b.close());
  db.prepare("INSERT INTO workspaces(id,path) VALUES('w',?)").run(f.workingDir);
  assert.equal(statSync(join(f.root, 'specpilot.db')).mode & 0o777, 0o600);
  const m = b.runner.servers;
  const secret = 'test-credential-314159';
  const body = {
    label: 'Offline',
    transport: 'stdio',
    command: process.execPath,
    args: [fileURLToPath(new URL('./tools.mjs', import.meta.url))],
    enabled: true,
    env: { PRIVATE_VALUE: secret },
  };
  assert.throws(() => m.save('w', { ...body, command: '' }));
  const { id } = m.save('w', body);
  assert.throws(() => m.grant('w', id, true));
  const probe = await m.probe('w', id);
  assert.equal(probe.tools[0].name, 'lookup_local');
  console.log(probe);
  assert.deepEqual(m.forTurn('w', 'execution', true), []);
  m.grant('w', id, true);
  const servers = m.forTurn('w', 'execution', true);
  assert.equal(servers.length, 1);
  assert.deepEqual(m.forTurn('w', 'review', true), []);
  assert.deepEqual(m.forTurn('w', 'thinking', false), []);
  assert.deepEqual(m.forTurn('w', 'execution', false), []);
  const job: Turn = {
    roleId: 'execution',
    workingDir: f.workingDir,
    taskGraphId: 'test',
    prompt: 'hi',
    mode: 'workspace-write',
    provider: 'antigravity',
    mcpServers: servers,
  };
  assert.equal(nativeServers(job).length, 1);
  assert.deepEqual(nativeServers({ ...job, mode: 'read-only' }), []);
  assert.equal(nativeServers({ ...job, provider: 'claude' }).length, 1);
  const res = await fetch('http://127.0.0.1:' + b.config.port + '/api/mcp/w', {
    headers: { Authorization: 'Bearer ' + b.config.token },
  });
  assert.equal(res.status, 200);
  const raw = await res.text();
  assert.ok(raw.includes('PRIVATE_VALUE') && !raw.includes(secret));
  m.save('w', { ...body, env: { FAIL_ECHO: secret } }, id);
  await assert.rejects(m.probe('w', id));
  assert.deepEqual(m.forTurn('w', 'execution', true), []);
  m.remove('w', id);
  assert.equal(m.list('w').length, 0);
});
