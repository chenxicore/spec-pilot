import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync, symlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { profiles } from '@specpilot/core-runtime';
import { seed, repository } from './repository';
import { database } from '../src/db';
import { Runner } from '../src/runner';
import { DeterministicDagEngine } from '../src/dag';
import { rules } from '../src/policy';
import { agent } from '../src/agents';
import { fixture } from '../../core-runtime/test/fixture';
import { startBridge } from '../src/index';
import { savePlaybook, listPlaybooks, bindPlaybook, resolvePlaybook } from '../src/memory/playbooks';

const role = (model: string) => ({ provider: 'codex', model });
const book = {
  name: 'Test',
  slug: 'dev-flow',
  rules: 'Check actual changes.',
  lead: role('lead-model'),
  coder: role('coder-model'),
  reviewer: role('audit-model'),
  maxRework: 1,
};

test('v11 → v10 → v11: offline guard, memory and historical graph preserved', () => {
  const { db, root, graphId } = repository();
  db.exec(readFileSync(new URL('phase-sidebar-down.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('phase-b-down.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('phase-remote-down.sql', import.meta.url), 'utf8'));
  const sql = readFileSync(new URL('phase12b-down.sql', import.meta.url), 'utf8');
  const token = randomUUID(),
    id = savePlaybook(db, token, book);
  bindPlaybook(db, token, 'w', { playbookId: id });
  db.exec("INSERT INTO workspace_memory_meta VALUES('w',3);UPDATE task_graphs SET status='running'");
  assert.throws(() => db.exec(sql), /CHECK/);
  db.exec("ROLLBACK; UPDATE task_graphs SET status='done'");
  function check(d: typeof db, v: number) {
    assert.equal(d.prepare('PRAGMA user_version').get()?.user_version, v);
    assert.equal(d.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
    assert.deepEqual(d.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(d.prepare('SELECT version FROM workspace_memory_meta').get()?.version, 3);
    assert.equal(d.prepare('SELECT id FROM task_graphs').get()?.id, graphId);
    console.log('SQLite', v, 'integrity_check=ok');
  }
  check(db, 11);
  db.exec(sql);
  check(db, 10);
  db.close();
  const up = database(root);
  check(up, 14);
  assert.deepEqual(listPlaybooks(up, token), []);
  up.close();
});
test('strict global playbook boundaries, injection, disabled agents, global limit', () => {
  const { db } = repository(),
    token = randomUUID();
  const reject = (data: object) => assert.throws(() => savePlaybook(db, token, { ...book, ...data }));
  for (const slug of ['team', 'review', 'clear', 'x', 'Xx', 'a/b', 'a'.repeat(33)]) reject({ slug });
  for (const k of ['name', 'rules', 'summary'])
    for (const v of [
      token,
      'https://x',
      'file://test',
      'data:hi',
      '<a>',
      '```',
      'echo | sh',
      '$(id)',
      'rm -rf x',
      'ghp_' + 'a'.repeat(36),
    ])
      reject({ [k]: v });
  for (const k of ['lead', 'coder', 'reviewer']) {
    reject({ [k]: { provider: 'local-test' } });
    reject({ [k]: { ...role('ok'), writeAccess: true } });
    reject({ [k]: role('bad model') });
    reject({ [k]: { ...role('ok'), effort: 'xhigh' } });
  }
  for (const change of [
    { maxRework: 4 },
    { maxRework: -1 },
    { rules: 'a'.repeat(2001) },
    { skipApproval: true },
  ])
    reject(change);
  agent(db, 'codex', { enabled: false });
  reject({});
  agent(db, 'codex', { enabled: true });
  const id = savePlaybook(db, token, book);
  reject({});
  for (let i = 1; i < 20; i++) savePlaybook(db, token, { ...book, name: 'Test ' + i, slug: 'item-' + i });
  reject({ name: 'Overflow', slug: 'overflow' });
  assert.equal(listPlaybooks(db, token).length, 20);
  assert.equal(resolvePlaybook(db, token, 'w'), undefined);
  assert.throws(() => resolvePlaybook(db, token, 'w', randomUUID()));
  assert.throws(() => listPlaybooks(db, 'Check actual changes.'));
  agent(db, 'codex', { enabled: false });
  assert.throws(() => bindPlaybook(db, token, 'w', { playbookId: id }));
  db.close();
});
test('Bridge global CRUD, cross-workspace binding, unlink and cascade', async (t) => {
  const f = fixture(),
    b = await startBridge(f.root);
  t.after(() => b.close());
  async function call(path: string, body?: object, method = body ? 'POST' : 'GET', expected = 200) {
    const res = await fetch('http://127.0.0.1:' + b.config.port + '/api/' + path, {
      method,
      headers: { authorization: 'Bearer ' + b.config.token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (path === 'playbooks' && method === 'GET') assert.equal(res.headers.get('cache-control'), 'no-store');
    const json = await res.json();
    assert.equal(res.status, expected, JSON.stringify(json));
    return json;
  }

  const url = 'http://127.0.0.1:' + b.config.port + '/api/playbooks';
  assert.equal((await fetch(url)).status, 401);
  const a = await call('workspaces', { path: f.workingDir }),
    other = await call('workspaces', { path: fixture().workingDir });
  const { id } = await call('playbooks', book);
  await call('playbooks/' + id, { ...book, name: 'Updated' }, 'PUT');
  const bind = (w: string, p: string | null) =>
    call('workspaces/' + w + '/playbook', { playbookId: p }, 'PUT');
  await bind(a.id, id);
  await bind(other.id, id);
  const [row] = await call('playbooks');
  assert.equal(row.name, 'Updated');
  assert.deepEqual(row.workspaceIds.sort(), [a.id, other.id].sort());
  await bind(a.id, null);
  assert.deepEqual((await call('playbooks'))[0].workspaceIds, [other.id]);
  await call('workspaces/' + a.id + '/playbook', { playbookId: null, extra: true }, 'PUT', 400);
  await call('playbooks/' + id, undefined, 'DELETE');
  assert.deepEqual(await call('playbooks'), []);
  await call('workspaces/' + other.id + '/playbook', { playbookId: id }, 'PUT', 400);
});
function setup(t: TestContext) {
  const f = repository(),
    old = process.env.PATH;
  process.env.PATH = f.path;
  const peer = fileURLToPath(new URL('../../desktop/test/peer.mjs', import.meta.url));
  if (process.platform === 'win32') {
    const agy = fileURLToPath(new URL('../../../src/server/process/fixtures/antigravity.mjs', import.meta.url));
    for (const [name, script] of [['codex', peer], ['agy', agy]])
      writeFileSync(f.base + '/' + name + '.cmd', `@"${process.execPath}" "${script}" %*\r\n`);
  } else writeFileSync(f.base + '/codex', `#!/bin/sh\nexec "${process.execPath}" "${peer}" "$@"\n`);
  const r = new Runner(f.db, f.root, randomUUID()),
    workspaceId = randomUUID();
  t.after(async () => {
    process.env.PATH = old;
    await r.close();
    f.db.close();
  });
  f.db.prepare("UPDATE workspaces SET path=? WHERE id='w'").run(f.base + '/unused');
  f.db.prepare('INSERT INTO workspaces(id,path) VALUES(?,?)').run(workspaceId, f.workingDir);
  rules(f.db, workspaceId, { maxNodes: 16, bootstrap: false }, randomUUID());

  const token = randomUUID(),
    playbookId = savePlaybook(f.db, token, book);
  bindPlaybook(f.db, token, workspaceId, { playbookId });
  async function turn(text: string, opts: object = {}) {
    const g = String((await r.start({ workspaceId, id: randomUUID(), text, ...opts })).graphId);
    await r.runs.get(g)!.done;
    const nodes = r.nodes(g);
    console.log(nodes.map((n) => [n.roleId, n.status, n.detail.model, (n as any).error]));
    return nodes;
  }
  return { ...f, r, turn, workspaceId, playbookId, token };
}
test('default vs explicit direct and temporary playbook, answer without any worker', async (t) => {
  const { turn, db, workspaceId, token, playbookId } = setup(t);
  for (const opts of [{ orchestrationMode: 'direct' }, { playbookId: null }]) {
    const direct = await turn('直连探针', opts);
    assert.equal(direct.length, 1);
    assert.equal(direct[0].detail.kind, undefined);
  }
  const first = await turn('simple question?');
  bindPlaybook(db, token, workspaceId, { playbookId: null });
  const second = await turn('simple question?', { playbookId });
  for (const nodes of [first, second]) {
    assert.equal(nodes.length, 1);
    assert.equal(nodes[0].detail.model, 'lead-model');
    assert.equal(nodes[0].reply, 'Direct answer');
    assert.equal(nodes[0].detail.brief, undefined);
    assert.equal(nodes[0].writeAccess, 0);
  }
});
test('host role/model mapping overrides dispatch, same writer rework, fresh read-only review and lead summary', async (t) => {
  const { turn, r } = setup(t);
  const nodes = await turn('Implement Playbook check Brief16', { permission: 'managed' });
  for (const node of nodes)
    assert.equal(node.detail.permission, node.writeAccess ? 'managed' : 'read-only');
  assert(nodes.every(n => n.detail.approvalMode === 'managed'));
  assert.equal(nodes[0].detail.brief?.goal, 'updated target');
  assert.equal(nodes[0].detail.briefVersion, nodes[0].planVersion);
  assert(nodes.slice(1).every((n) => !n.detail.brief));
  assert.deepEqual(
    nodes.map((n) => n.status),
    ['passed', 'passed', 'passed', 'rejected', 'passed', 'passed', 'passed'],
  );
  assert.deepEqual(
    nodes.map((n) => n.detail.model),
    ['lead-model', 'coder-model', 'lead-model', 'audit-model', 'coder-model', 'audit-model', 'lead-model'],
  );
  assert(nodes.every((n) => n.provider === 'codex' && n.sessionId));
  assert.equal(nodes[1].sessionId, nodes[4].sessionId);
  assert.notEqual(nodes[3].sessionId, nodes[5].sessionId);
  assert.equal(nodes[6].reply, 'Delivery summary');
  assert.equal(nodes[3].detail.verdict, 'CHANGES_REQUESTED');
  assert.equal(nodes[5].detail.verdict, 'PASS');
  for (const i of [1, 3, 4, 5]) {
    assert(nodes[i].worktreeId && nodes[i].worktreeId === nodes[1].worktreeId);
    assert.equal(nodes[i].writeAccess, Number(i === 1 || i === 4));
  }
  assert.equal(readFileSync(r.trees.get(nodes[1].worktreeId!).path + '/version.txt', 'utf8'), 'fixed');
  assert.equal(nodes[4].detail.evidence, 'reviewed');
});
test('zero project rework budget prevails over playbook', async (t) => {
  const { turn, db, workspaceId, token } = setup(t);
  rules(db, workspaceId, { maxReworkRounds: 0, bootstrap: false }, token);
  const nodes = await turn('Implement Playbook check');
  assert.equal(nodes.filter((n) => n.writeAccess).length, 1);
  assert.equal(nodes[1].detail.evidence, 'unreviewed');
  assert.equal(nodes[3].status, 'failed');
});

const members = [
  {
    id: 'front',
    name: 'UI engineer',
    kind: 'write',
    provider: 'claude',
    model: 'sonnet',
    focus: 'Interface focus',
  },
  { id: 'back', name: '后端', kind: 'write', ...role('api-model'), focus: '' },
  { id: 'audit', name: '安全审查', kind: 'review', provider: 'pi', model: 'loop/mock', effort: 'xhigh', focus: '' },
  { id: 'scout', name: '资料调研', kind: 'research', ...role('research-model'), focus: '' },
];
const roster = {
  slug: 'roster',
  name: 'Roster',
  lead: book.lead,
  rules: 'Check actual changes.',
  maxRework: 3,
  members,
};
test('Phase 15: v11 legacy reads are lossless; zero, two and four member teams and strict boundaries', (t) => {
  const { db } = repository(),
    token = randomUUID();
  t.after(() => db.close());
  const id = savePlaybook(db, token, book);
  const { lead, coder, reviewer, rules, maxRework } = book;
  const old = JSON.stringify({ lead, coder, reviewer, rules, maxRework });
  db.prepare('UPDATE team_playbooks SET configJson=? WHERE id=?').run(old, id);
  assert.equal(listPlaybooks(db, token)[0].style, 'pragmatic');
  assert.deepEqual(listPlaybooks(db, token)[0].members, [
    { ...coder, id: 'coder', name: 'Coder', kind: 'write', focus: '' },
    { ...reviewer, id: 'reviewer', name: 'Reviewer', kind: 'review', focus: '' },
  ]);
  assert.equal(db.prepare('SELECT configJson FROM team_playbooks').get()?.configJson, old);
  db.prepare("UPDATE team_playbooks SET slug='discuss' WHERE id=?").run(id);
  assert.equal(listPlaybooks(db, token)[0].slug, 'discuss');
  assert.equal(resolvePlaybook(db, token, 'w', id)?.slug, 'discuss');
  db.prepare("UPDATE team_playbooks SET slug='dev-flow' WHERE id=?").run(id);
  for (const count of [0, 2, 4]) {
    const team = {
      ...roster,
      slug: 'team-' + count,
      members: count === 2 ? [members[1], members[2]] : members.slice(0, count),
    };
    const key = savePlaybook(db, token, team);
    assert.throws(() => savePlaybook(db, token, { ...team, name: 'Duplicate command' }), /Command already/);
    assert.throws(() => savePlaybook(db, token, { ...team, slug: 'another' }), /name already/);
    savePlaybook(db, token, { ...team, name: 'Changed' }, key);
    const saved = resolvePlaybook(db, token, 'w', key)!;
    assert.equal(saved.name, 'Changed');
    assert.deepEqual(saved.members, team.members);
    assert.equal(db.prepare('DELETE FROM team_playbooks WHERE id=?').run(key).changes, 1);
  }
  for (const slug of ['clear', 'team', 'review', 'race', 'discuss'])
    assert.throws(() => savePlaybook(db, token, { ...roster, slug }));
  for (const invalid of [
    { id: 'a b' },
    { name: '' },
    { name: 'x'.repeat(41) },
    { focus: 'x'.repeat(241) },
    { focus: token },
    { focus: '$(id)' },
    { name: 'https://example.org' },
    { provider: 'local-test' },
    { kind: 'admin' },
    { effort: 'xhigh' },
    { skip: true },
  ]) {
    assert.throws(() => savePlaybook(db, token, { ...roster, members: [{ ...members[0], ...invalid }] }));
  }
  for (const bad of [
    [members[0], members[0]],
    Array.from({ length: 7 }, (_, i) => ({ ...members[0], id: 'role-' + i })),
  ])
    assert.throws(() => savePlaybook(db, token, { ...roster, members: bad }));
  for (const k of ['workspaceWrite', 'modelSelection'] as const) {
    const caps = profiles.claude.matrix;
    const original = caps[k];
    try {
      Object.assign(caps, { [k]: false });
      assert.throws(() => savePlaybook(db, token, roster), /unavailable/);
    } finally {
      Object.assign(caps, { [k]: original });
    }
  }
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 14);
});
test('Phase 15: roster controls parallel writers, research, and fresh Pi reviews in separate trees', async (t) => {
  const { db, token, turn, playbookId, base, workingDir, r } = setup(t);
  savePlaybook(db, token, { ...roster, members: [] }, playbookId);
  assert.equal((await turn('simple question?'))[0].reply, 'Direct answer');
  savePlaybook(db, token, roster, playbookId);
  const invalid = await turn('Implement Roster15 unknown15');
  assert.equal(invalid.length, 1);
  assert.equal(invalid[0].status, 'failed');
  writeFileSync(
    base + '/pi',
    '#!' +
      process.execPath +
      '\n' +
      readFileSync(new URL('../../core-runtime/test/pi-peer.mjs', import.meta.url), 'utf8'),
    { mode: 0o700 },
  );
  writeFileSync(workingDir + '/fixture-behavior.json', JSON.stringify({ noInteraction: true, delay: 500 }));
  seed(workingDir, 'fixture-behavior.json');
  const nodes = await turn('Implement Roster15');
  const workers = nodes.filter((n) => n.detail.kind === 'worker');
  assert.equal(workers.length, 5);
  for (const n of workers) {
    const m = members.find((m) => m.id === n.detail.memberId)!;
    assert.deepEqual(
      [n.provider, n.detail.model, n.detail.label, n.writeAccess, n.roleId, n.status],
      [
        m.provider,
        m.model,
        m.name,
        Number(m.kind === 'write'),
        m.kind === 'write' ? 'execution' : m.kind === 'review' ? 'review' : 'thinking',
        'passed',
      ],
    );
  }
  const [ui, api, scout, a, b] = workers;
  assert(ui.worktreeId && api.worktreeId && ui.worktreeId !== api.worktreeId);
  assert(ui.detail.started! < api.detail.ended! && api.detail.started! < ui.detail.ended!);
  const observation = JSON.parse(readFileSync(r.trees.get(ui.worktreeId).path + '/observation.json', 'utf8'));
  assert(observation.args.includes('sonnet'));
  assert.equal(readFileSync(r.trees.get(api.worktreeId).path + '/api.txt', 'utf8'), 'api');
  assert(!scout.worktreeId);
  assert.equal(a.worktreeId, api.worktreeId);
  assert.equal(b.worktreeId, ui.worktreeId);
  assert(a.sessionId && b.sessionId && a.sessionId !== b.sessionId);
  assert.equal(nodes.at(-1)?.reply, 'Roster complete');
});

for (const style of ['pragmatic', 'balanced', 'custom']) {
  test('16A.2: role effort reaches turn/start through rework and re-review: ' + style, async (t) => {
    const { db, token, playbookId, turn } = setup(t);
    const assign = (effort: string) => ({ ...role('effort-' + style + '-' + effort + '-model'), effort });
    savePlaybook(db, token, {
      ...book, style, lead: assign('low'), coder: assign('medium'), reviewer: assign('high'),
    }, playbookId);
    const nodes = await turn('Implement Playbook check changes16', { effort: 'high' });
    assert.deepEqual(nodes.map((n) => n.status),
      ['passed', 'passed', 'passed', 'rejected', 'passed', 'passed', 'passed']);
    assert.equal(nodes[3].detail.verdict, 'CHANGES_REQUESTED');
    assert.equal(nodes[5].detail.verdict, 'PASS');
    assert.equal(nodes[1].sessionId, nodes[4].sessionId);
    assert.notEqual(nodes[3].sessionId, nodes[5].sessionId);
    assert.equal(nodes[4].detail.evidence, 'reviewed');
  });
}

test('16A.2: embedded model effort takes precedence', async (t) => {
  const { db, token, playbookId, turn } = setup(t);
  savePlaybook(db, token, { ...book, lead: { ...role('embedded-high'), effort: 'low' } }, playbookId);
  assert.equal((await turn('simple question?'))[0].reply, 'Direct answer');
});

test('16A.2: invalid plan returns evidence to lead, never to a rework node', async (t) => {
  const { turn } = setup(t);
  const nodes = await turn('Implement Playbook check invalid16');
  assert.equal(nodes.length, 5);
  assert.equal(nodes[3].status, 'rejected');
  assert.equal(nodes[3].detail.verdict, 'PLAN_INVALID');
  assert.equal(nodes[1].detail.evidence, 'unreviewed');
  assert.equal(nodes[4].reply, 'Please revise the goal');
  assert(nodes.every((n) => !n.detail.round));
});

test('16A.2: non-dynamic review pauses on invalid plan; ambiguous first line fails closed', async (t) => {
  const { turn, r } = setup(t);
  for (const suffix of ['', ' ambiguous']) {
    const [writer] = await turn('Implement static16' + suffix, { orchestrationMode: 'direct', provider: 'codex' });
    const id = writer.graphId;
    await r.action(id, 'review', { node: writer.id });
    await r.runs.get(id)!.done;
    const nodes = r.nodes(id);
    assert.equal(nodes.length, 2);
    const review = nodes[1];
    if (suffix) {
      assert.equal(review.status, 'failed');
      assert.equal(review.detail.verdict, undefined);
    } else {
      assert.equal(review.detail.verdict, 'PLAN_INVALID');
      assert.equal(review.status, 'waiting_approval');
      assert.equal(review.detail.reason, 'plan');
      await assert.rejects(r.action(id, 'approve', { node: review.id }));
      await r.cancel(id);
      assert.equal(r.nodes(id)[1].status, 'cancelled');
    }
  }
});

test('16A.2: blocked review requires evidence and a fresh review, never direct approval', async (t) => {
  const { turn, r } = setup(t);
  const nodes = await turn('Implement Playbook check blocked16');
  assert.equal(nodes.length, 4);
  const review = nodes[3], id = review.graphId;
  assert.equal(review.status, 'waiting_approval');
  assert.equal(review.detail.verdict, 'BLOCKED');
  assert.equal(review.detail.reason, 'blocked');
  assert.equal(nodes[1].detail.evidence, 'unreviewed');
  await assert.rejects(r.action(id, 'approve', { node: review.id }));
  await assert.rejects(r.action(id, 'merge', { node: nodes[1].id, tree: review.worktreeId, approved: review.checkpoint }));
  writeFileSync(r.trees.get(review.worktreeId!).path + '/proof.txt', 'checked');
  await r.action(id, 'retryNode', { node: review.id });
  await r.runs.get(id)!.done;
  const after = r.nodes(id);
  assert.equal(after[3].detail.verdict, 'PASS');
  assert.equal(after[3].status, 'passed');
  assert.notEqual(after[3].sessionId, review.sessionId);
  assert.equal(after[1].detail.evidence, 'reviewed');
  assert.equal(after.filter((n) => n.writeAccess).length, 1);
});

test('16C: read-only team caps even a write member, without changing saved roles', async (t) => {
  const { turn, workingDir } = setup(t);
  const nodes = await turn('Implement Playbook check ReadBatch16C', { permission: 'read-only' });
  assert.equal(nodes.at(-1)?.reply, 'Read batch finished');
  assert(nodes.every((n) => n.status === 'passed' && n.writeAccess === 0 && n.detail.permission === 'read-only'));
  assert(nodes.some((n) => n.roleId === 'execution' && n.reply === 'Analysis only'));
  assert.throws(() => readFileSync(workingDir + '/forbidden.txt'), { code: 'ENOENT' });
});

test('16C: managed writer receives a single-use edit grant; lead stays read-only', async (t) => {
  const { turn, r, db, workspaceId, token } = setup(t);
  rules(db, workspaceId, { timeout: 8 }, token);
  const nodes = await turn('Implement Playbook check ManagedBatch16C', { permission: 'managed' });
  assert.equal(nodes.at(-1)?.reply, 'Managed batch finished');
  const writer = nodes.find((n) => n.writeAccess)!;
  assert.equal(writer.reply, 'Approved edit');
  assert.equal(readFileSync(r.trees.get(writer.worktreeId!).path + '/controlled.txt', 'utf8'), 'safe');
  assert(nodes.filter((n) => n.slot === 'lead').every((n) => n.detail.permission === 'read-only'));
});

const flexible = { ...roster, members: [{ id: 'flex', name: 'Engineer', ...role('flex-model'), focus: '' }] };
test('16D: one member can analyze without a tree and implement in independent trees', async (t) => {
  const { db, token, turn, playbookId, r } = setup(t);
  savePlaybook(db, token, flexible, playbookId);
  assert.equal(listPlaybooks(db, token)[0].members[0].kind, 'member');
  for (const readOnly of [false, true]) {
    const nodes = await turn('Implement Flex16D', { permission: readOnly ? 'read-only' : 'workspace-write' });
    assert.equal(nodes.at(-1)?.reply, 'Flexible team done');
    const workers = nodes.filter((n) => n.detail.memberId === 'flex');
    assert.equal(workers.length, 4);
    const trees = new Set<string>();
    for (const n of workers) {
      const write = !readOnly && ['builder', 'implicit'].includes(n.detail.handle!);
      assert.equal(n.roleId, write ? 'execution' : 'thinking');
      assert.equal(n.writeAccess, Number(write));
      assert.equal(!!n.worktreeId, write);
      assert.equal(n.reply, write ? 'workspaceWrite' : 'readOnly');
      assert.equal(n.detail.approvalMode, readOnly ? 'read-only' : 'workspace-write');
      if (n.worktreeId) {
        trees.add(n.worktreeId);
        assert.equal(readFileSync(r.trees.get(n.worktreeId).path + '/flex.txt', 'utf8'), 'implementation');
      }
    }
    assert.equal(trees.size, readOnly ? 0 : 2);
  }
});
test('16D: general members cannot impersonate reviewers or write without capability', async (t) => {
  const { db, token, turn, playbookId } = setup(t);
  savePlaybook(db, token, flexible, playbookId);
  const reject = async (prompt: string) => {
    const nodes = await turn(prompt);
    assert.equal(nodes.length, 1);
    assert.equal(nodes[0].status, 'failed');
  };
  await reject('Implement Flex16D fake-audit');
  const caps = profiles.codex.matrix, old = caps.workspaceWrite;
  try {
    Object.assign(caps, { workspaceWrite: false });
    savePlaybook(db, token, flexible, playbookId);
    await reject('Implement Flex16D');
  } finally {
    Object.assign(caps, { workspaceWrite: old });
  }
});

test('16D: dedicated reviewers stay independent across all four outcomes with a general writer', async (t) => {
  const { db, token, turn, playbookId, r } = setup(t);
  savePlaybook(db, token, {
    ...flexible,
    members: [...flexible.members, { ...book.reviewer, id: 'audit', kind: 'review', name: 'Audit', focus: '' }],
  }, playbookId);
  for (const suffix of ['changes16', 'invalid16', 'blocked16']) {
    const nodes = await turn('Implement Playbook check ' + suffix);
    const reviews = nodes.filter((n) => n.roleId === 'review');
    assert(reviews.every((n) => n.detail.memberId === 'audit' && !n.writeAccess && n.sessionId &&
      n.detail.permission === 'read-only' && n.worktreeId === nodes[1].worktreeId));
    const writers = nodes.filter((n) => n.writeAccess);
    assert(writers.every((n) => n.detail.memberId === 'flex'));
    if (suffix === 'changes16') {
      assert.deepEqual(reviews.map((n) => n.detail.verdict), ['CHANGES_REQUESTED', 'PASS']);
      assert.notEqual(reviews[0].sessionId, reviews[1].sessionId);
      assert.equal(writers[0].sessionId, writers[1].sessionId);
      assert.equal(writers[1].detail.evidence, 'reviewed');
    } else {
      assert.equal(writers.length, 1);
      assert.equal(writers[0].detail.evidence, 'unreviewed');
      assert.deepEqual(reviews.map((n) => n.detail.verdict), [suffix === 'invalid16' ? 'PLAN_INVALID' : 'BLOCKED']);
      if (suffix === 'blocked16') {
        assert.equal(reviews[0].status, 'waiting_approval');
        await r.cancel(reviews[0].graphId);
      } else assert.equal(nodes.at(-1)?.reply, 'Please revise the goal');
    }
  }
});

test('AGY: empty or provider-error lead is not a successful conclusion; failed parsing retains usage', async (t) => {
  const { turn, db, token, playbookId } = setup(t);
  savePlaybook(db, token, { ...book, lead: { provider: 'antigravity' } }, playbookId);
  for (const [prompt, error] of [
    ['EMPTY_LEAD', '主控未返回有效回复（可能因只读工具受限），请重试或检查提示上下文'],
    ['ERROR_LEAD', 'FAILED_PRECONDITION'],
  ]) {
    const [lead] = await turn(prompt);
    assert.equal(lead.status, 'failed');
    assert(String(db.prepare('SELECT error FROM task_nodes WHERE id=?').get(lead.id)?.error).includes(error));
    assert.equal(JSON.parse(lead.usage!).inputTokens, 100);
  }
});

test('AGY direct: standalone provider errors fail with usage, quoted errors remain normal text', async (t) => {
  const { turn, db } = setup(t);
  const direct = (text: string) => turn('AGY_FIXTURE_REPLY:' + text, {
    provider: 'antigravity', orchestrationMode: 'direct', permission: 'read-only',
  });
  for (const error of [
    '⚠ FAILED_PRECONDITION (code 400): User location is not supported for the API use.',
    '⚠ UNAUTHENTICATED (code 401): Not authenticated.',
    '⚠ PERMISSION_DENIED (code 403): Access denied.',
    '⚠ RESOURCE_EXHAUSTED (code 429): Quota exceeded.',
  ]) {
    const [n] = await direct(error);
    assert.equal(n.detail.kind, undefined);
    assert.equal(n.status, 'failed');
    assert.equal(db.prepare('SELECT error FROM task_nodes WHERE id=?').get(n.id)?.error, error);
    assert.equal(JSON.parse(n.usage!).inputTokens, 100);
  }
  const quoted = '⚠ PERMISSION_DENIED (code 403): Access denied.\nExample only.';
  const [n] = await direct(quoted);
  assert.equal(n.status, 'done');
  assert.equal(n.reply, quoted);
});

test('AGY: empty and malformed read-only reviews retain usage without clearing the gate', async (t) => {
  const { turn, db, token, playbookId, workspaceId, r } = setup(t);
  savePlaybook(db, token, { ...book, coder: role('proof-writer'), reviewer: { provider: 'antigravity' } }, playbookId);
  rules(db, workspaceId, { verify: 'node --test' }, token);
  for (const [marker, error] of [
    ['EMPTY_REVIEW', '独审未返回有效回复（可能因只读工具受限），请重试'],
    ['INVALID_REVIEW', '独审未给出明确结论'],
  ]) {
    const nodes = await turn('Implement Playbook check HOST_PROOF ' + marker);
    const review = nodes.find(n => n.roleId === 'review')!;
    assert.equal(review.status, 'failed');
    assert.equal(review.writeAccess, 0);
    assert.equal(review.detail.verification?.ok, true);
    assert.equal(review.detail.verdict, undefined);
    assert.equal(db.prepare('SELECT error FROM task_nodes WHERE id=?').get(review.id)?.error, error);
    assert.equal(JSON.parse(review.usage!).inputTokens, 100);
    assert.equal(JSON.parse(review.usage!).outputTokens, 2);
    assert.equal(nodes[1].detail.evidence, 'unreviewed');
    await assert.rejects(r.action(review.graphId, 'merge', {
      node: nodes[1].id, tree: review.worktreeId, approved: review.checkpoint,
    }));
  }
});

for (const kind of ['success', 'failure', 'drift']) {
  test('pre-review: AGY receives bounded host evidence for one immutable checkpoint: ' + kind, async (t) => {
    const { turn, db, token, playbookId, workspaceId, workingDir, r } = setup(t);
    savePlaybook(db, token, { ...book, coder: role('proof-writer'), reviewer: { provider: 'antigravity' } }, playbookId);
    rules(db, workspaceId, { verify: 'node --test' }, token);
    writeFileSync(workingDir + '/verify.test.mjs', [
      "import { writeFileSync } from 'node:fs';",
      "console.log('sk-' + 'z'.repeat(36));",
      kind === 'drift' ? "writeFileSync('version.txt','changed');" : '',
      kind === 'failure' ? 'process.exitCode = 1;' : '',
    ].join('\n'));
    seed(workingDir, 'verify.test.mjs');
    const nodes = await turn('Implement Playbook check HOST_PROOF');
    const review = nodes.find(n => n.roleId === 'review')!;
    assert(review);
    const proof = review.detail.verification;
    if (kind === 'drift') {
      assert.equal(review.status, 'failed');
      assert.equal(proof, undefined);
      assert.equal(review.sessionId, null);
      assert.match(String(db.prepare('SELECT error FROM task_nodes WHERE id=?').get(review.id)?.error), /验证期间文件发生变化/);
      return;
    }
    assert(proof);
    assert.equal(proof.checkpoint, review.checkpoint);
    assert.equal(proof.checkpoint, r.trees.fingerprint(review.worktreeId!));
    assert.equal(proof.command, 'node --test');
    assert.equal(proof.ok, kind === 'success');
    assert.equal(proof.exitCode, kind === 'success' ? 0 : 1);
    assert(proof.summary.length <= 1200 && !proof.summary.includes('z'.repeat(36)));
    assert.equal(review.reply, 'PASS\n' + proof.checkpoint);
    assert.equal(review.status, kind === 'success' ? 'passed' : 'failed');
    assert.equal(nodes[1].detail.evidence, kind === 'success' ? 'reviewed' : 'unreviewed');
  });
}

test('retryNode: a running or retried review excludes same-tree readers during host checks', async (t) => {
  const { db, root, graphId } = repository();
  const r = new Runner(db, root, randomUUID());
  t.after(async () => { await r.close(); db.close(); });
  db.prepare('UPDATE task_graphs SET policy=? WHERE id=?').run(JSON.stringify(rules(db, 'w')), graphId);
  const insert = db.prepare(
    "INSERT OR REPLACE INTO task_nodes(id,graphId,roleId,status,worktreeId,detail) VALUES(?,?,?,?,'shared','{}')",
  );
  for (const [busy, retry] of [['review', 'thinking'], ['thinking', 'review']]) {
    insert.run('busy', graphId, busy, 'running');
    insert.run('retry', graphId, retry, 'failed');
    await assert.rejects(r.action(graphId, 'retryNode', { node: 'retry' }), /阻塞节点 busy.*同一 Worktree.*running/);
    assert.equal(r.nodes(graphId).find(n => n.id === 'retry')?.status, 'failed');
  }
});

test('failed writer snapshots files; explicit retry runs beside a blocked review, never through it', async (t) => {
  const { turn, r, db } = setup(t);
  const nodes = await turn('Implement Playbook check RetryBranches blocked16');
  const a = nodes.find(n => n.roleId === 'review')!, b = nodes.find(n => n.detail.handle === 'second')!;
  assert.equal(a.status, 'waiting_approval');
  assert.equal(a.detail.verdict, 'BLOCKED');
  assert.notEqual(a.worktreeId, b.worktreeId);
  assert.equal(b.status, 'failed');
  assert(b.checkpoint);
  assert.equal(r.trees.fingerprint(b.worktreeId!), b.checkpoint);
  assert.equal(b.detail.files, 2);
  assert.equal(b.detail.evidence, 'unreviewed');
  const ledger = db.prepare("SELECT filesJson,checkpoint FROM ledger WHERE nodeId=? AND eventType='failed'").get(b.id)!;
  assert.deepEqual(JSON.parse(String(ledger.filesJson)), ['partial.txt', 'partial2.txt']);
  assert.equal(ledger.checkpoint, b.checkpoint);
  const id = b.graphId;
  const middle = { ...b, id: randomUUID(), status: 'pending' as const, dependencies: [a.id] };
  assert.equal(DeterministicDagEngine.blocker({ ...b, dependencies: [middle.id] }, [a, middle, b]), a);
  const update = db.prepare('UPDATE task_nodes SET dependencies=?,worktreeId=? WHERE id=?');
  for (const [deps, tree] of [[[a.id], b.worktreeId], [[], a.worktreeId]] as const) {
    update.run(JSON.stringify(deps), tree!, b.id);
    await assert.rejects(r.action(id, 'retryNode', { node: b.id }), new RegExp(a.id + '.*blocked'));
    assert.equal(r.nodes(id).find(n => n.id === b.id)?.status, 'failed');
  }
  update.run(JSON.stringify(b.dependencies), b.worktreeId!, b.id);
  await r.action(id, 'retryNode', { node: b.id });
  await r.runs.get(id)!.done;
  assert.equal(r.nodes(id).find(n => n.id === b.id)?.status, 'passed');
  assert.equal(readFileSync(r.trees.get(b.worktreeId!).path + '/partial.txt', 'utf8'), 'recovered');
  assert.equal(r.nodes(id).find(n => n.id === a.id)?.status, 'waiting_approval');
  assert.equal(db.prepare('SELECT status FROM task_graphs WHERE id=?').get(id)?.status, 'waiting_approval');
});

test('ordinary worktree idle timeout records the partial checkout and unreviewed ledger', async (t) => {
  const { turn, db, r, workspaceId, token, playbookId } = setup(t);
  savePlaybook(db, token, { ...book, coder: role('stall-after-write') }, playbookId);
  rules(db, workspaceId, { timeout: 5 }, token);
  const [, writer] = await turn('Implement Playbook check idle writer');
  assert.equal(writer.status, 'failed');
  assert.equal(db.prepare('SELECT error FROM task_nodes WHERE id=?').get(writer.id)?.error, '执行超时');
  assert.equal(writer.detail.evidence, 'unreviewed');
  assert.equal(writer.detail.files, 1);
  assert.equal(writer.checkpoint, r.trees.fingerprint(writer.worktreeId!));
  const row = db.prepare("SELECT filesJson,verdict FROM ledger WHERE nodeId=? AND eventType='failed'").get(writer.id)!;
  assert.deepEqual(JSON.parse(String(row.filesJson)), ['version.txt']);
  assert.equal(row.verdict, 'unreviewed');
});

test('AGY lead wakes three times with incremental ledger and exits before graph completion', async (t) => {
  const { db, token, playbookId, turn, r } = setup(t);
  savePlaybook(db, token, { ...book, lead: { provider: 'antigravity', model: 'lead-model' } }, playbookId);
  const nodes = await turn('Playbook check WARM_LEAD', { permission: 'managed' });
  const lead = nodes.filter((n) => n.slot === 'lead');
  assert.equal(lead.length, 3);
  assert.equal(lead.at(-1)?.reply, 'Incremental summary');
  const turns = lead.map((n) => r.pool.replay(n.attempt!).at(-1).result);
  assert.deepEqual(turns.map((v) => v.reused), [false, true, true]);
  assert(turns.every((v) => v.pid === turns[0].pid && v.sessionId === turns[0].sessionId && !v.archiveRef));
  assert.equal(lead[0].detail.cursor, 0);
  assert(lead[1].detail.cursor! > 0 && lead[2].detail.cursor! > lead[1].detail.cursor!);
  const thread = db.prepare("SELECT * FROM role_threads WHERE slot='lead'").get()!;
  assert.equal(thread.ledgerSeq, lead[2].detail.cursor);
  assert.equal(thread.archiveRef, null);
  assert.equal(thread.rounds, 3);
  assert.throws(() => process.kill(turns[0].pid, 0), { code: 'ESRCH' });
});

test('follow-session playbook lead inherits main session provider, model, effort and rejects unsupported leads', async (t) => {
  const { db, token, playbookId, turn, r, workspaceId } = setup(t);
  savePlaybook(db, token, { ...book, lead: null }, playbookId);
  const resolved = resolvePlaybook(db, token, workspaceId);
  assert.equal(resolved?.lead, null);
  assert.equal(listPlaybooks(db, token).find((b) => b.id === playbookId)?.lead, null);

  // Follow-session lead inherits the caller's AGY provider, model and effort across all wakeups,
  // while team members keep their configured providers.
  const nodes = await turn('Playbook check WARM_LEAD', {
    provider: 'antigravity',
    model: 'lead-model',
    effort: 'low',
    permission: 'managed',
  });
  const lead = nodes.filter((n) => n.slot === 'lead');
  const workers = nodes.filter((n) => n.slot !== 'lead');
  assert.equal(lead.length, 3);
  assert(lead.every((n) => n.provider === 'antigravity' && n.detail.model === 'lead-model' && n.detail.effort === 'low'));
  assert(workers.length >= 2 && workers.every((n) => n.provider === 'codex'));
  const replays = lead.map((n) => r.pool.replay(n.attempt!).at(-1).result);
  assert.deepEqual(replays.map((v) => v.reused), [false, true, true]);
  assert.throws(() => process.kill(replays[0].pid, 0), { code: 'ESRCH' });

  // Switching from normal direct chat into a follow-session playbook on the same graph keeps the session provider
  // and hands over prior conversation context via memory anchor.
  const direct = await turn('直连探针', { orchestrationMode: 'direct', provider: 'codex' });
  const graphId = direct[0].graphId;
  const follow = await turn('simple question?', { graphId, provider: 'codex', model: 'lead-model', playbookId });
  const leadTurn = follow.at(-1)!;
  assert.equal(leadTurn.provider, 'codex');
  assert.equal(leadTurn.detail.model, 'lead-model');
  assert.equal(leadTurn.detail.playbookId, playbookId);
  assert.equal(leadTurn.reply, 'Direct answer');

  // Unsupported or disabled main-session providers fail explicitly instead of silently swapping.
  await assert.rejects(
    r.start({ workspaceId, id: randomUUID(), text: 'simple question?', provider: 'local-12345678-1234-1234-1234-1234567890ab', playbookId }),
    /委派|不可用|仅支持|无效/,
  );
  agent(db, 'antigravity', { enabled: false });
  await assert.rejects(
    r.start({ workspaceId, id: randomUUID(), text: 'simple question?', provider: 'antigravity', playbookId }),
    /停用|不可用/,
  );
  agent(db, 'antigravity', { enabled: true });
});

const policyTeam = {
  ...roster, reviewPolicy: 'always', confirmPlan: true,
  members: [
    { ...role('coder-model'), id: 'coder', name: 'Builder', kind: 'member', focus: '' },
    { ...role('research-model'), id: 'scout', name: 'Scout', kind: 'research', focus: '' },
    { ...role('audit-model'), id: 'audit', name: 'Review', kind: 'review', focus: '' },
  ],
};

test('team policy: defaults, actual plan approval, omitted review and current checkpoint', async t => {
  const { db, r, token, workspaceId, playbookId, turn } = setup(t);
  const old = resolvePlaybook(db, token, workspaceId)!;
  assert.equal(old.confirmPlan, false);
  assert.equal(old.reviewPolicy, 'on_demand');
  assert.throws(() => savePlaybook(db, token, { ...policyTeam, members: [] }, playbookId), /独审/);
  savePlaybook(db, token, policyTeam, playbookId);
  const [answer] = await turn('simple question?');
  assert.equal(answer.status, 'passed');
  const [plan, pending] = await turn('Implement Policy17');
  assert.equal(plan.status, 'waiting_approval');
  assert.equal(plan.detail.reason, 'plan');
  assert.equal(pending.status, 'pending');
  assert(!pending.attempt && !pending.worktreeId);
  const id = plan.graphId;
  await r.action(id, 'approve', { node: plan.id });
  await r.runs.get(id)!.done;
  const nodes = r.nodes(id);
  const writer = nodes[1], reviews = nodes.filter(n => n.roleId === 'review');
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].detail.memberId, 'audit');
  assert.equal(reviews[0].writeAccess, 0);
  assert.equal(reviews[0].detail.verdict, 'PASS');
  assert.equal(reviews[0].detail.verification?.checkpoint, writer.checkpoint);
  assert.equal(writer.detail.evidence, 'reviewed');
  assert.equal(nodes.at(-1)?.reply, 'Delivery summary');
  writeFileSync(r.trees.get(writer.worktreeId!).path + '/version.txt', 'drift');
  await assert.rejects(r.action(id, 'merge', { node: writer.id, tree: writer.worktreeId, approved: writer.checkpoint }), /复核/);
});

test('team policy: research stays read-only; disabled members matter only on dispatch', async t => {
  const { db, token, playbookId, turn } = setup(t);
  agent(db, 'claude', { enabled: false });
  const members = policyTeam.members.map(m => m.id === 'coder' ? { ...m, provider: 'claude' } : m);
  savePlaybook(db, token, { ...policyTeam, members }, playbookId);
  const research = await turn('Policy17 research17');
  assert.equal(research[1].reply, 'Research only');
  assert.equal(research[1].writeAccess, 0);
  assert(!research.some(n => n.roleId === 'review' || n.status === 'waiting_approval'));
  const [bad] = await turn('Policy17 research17 bad17');
  assert.equal(bad.status, 'failed');
  const [disabled] = await turn('Implement Policy17');
  assert.equal(disabled.status, 'failed');
  assert.match(String(db.prepare('SELECT error FROM task_nodes WHERE id=?').get(disabled.id)?.error), /成员已停用/);
  savePlaybook(db, token, { ...policyTeam, confirmPlan: false, members: policyTeam.members.map(m =>
    m.kind === 'review' ? { ...m, provider: 'claude' } : m) }, playbookId);
  const rows = await turn('Implement Policy17');
  assert.equal(rows[1].detail.evidence, 'unreviewed');
  assert.equal(rows.at(-1)?.status, 'failed');
  assert.match(String(db.prepare('SELECT error FROM task_nodes WHERE id=?').get(rows.at(-1)!.id)?.error), /没有可用的独审/);
});

test('team takeover: resume partial writer without rerunning sibling or changing assignment', async t => {
  const { db, token, playbookId, r, turn } = setup(t);
  savePlaybook(db, token, { ...policyTeam, confirmPlan: false, members: policyTeam.members.map(m =>
    m.id === 'coder' ? { ...m, model: 'partial-17', effort: 'high' } : m) }, playbookId);
  const config = () => db.prepare('SELECT configJson FROM team_playbooks WHERE id=?').get(playbookId)?.configJson;
  const before = config();
  const nodes = await turn('Implement Policy17 take17');
  const writer = nodes[1], id = writer.graphId;
  assert.equal(writer.status, 'failed');
  assert(writer.checkpoint && writer.worktreeId);
  assert.equal(nodes[2].status, 'passed');
  const swap = (provider: string) => r.action(id, 'switchNodeProvider', { node: writer.id, provider });
  await assert.rejects(swap('local-' + randomUUID()));
  agent(db, 'antigravity', { enabled: false });
  await assert.rejects(swap('antigravity'));
  agent(db, 'antigravity', { enabled: true });
  await swap('antigravity');
  await r.runs.get(id)!.done;
  const after = r.nodes(id), next = after[1];
  assert.equal(next.provider, 'antigravity');
  assert.equal(next.detail.model, undefined);
  assert.equal(next.detail.effort, undefined);
  assert.equal(next.detail.explicitModel, undefined);
  assert.equal(next.detail.handle, writer.detail.handle);
  assert.equal(next.detail.memberId, writer.detail.memberId);
  assert.equal(next.detail.goal, writer.detail.goal);
  assert.equal(next.worktreeId, writer.worktreeId);
  assert.equal(readFileSync(r.trees.get(writer.worktreeId).path + '/version.txt', 'utf8'), 'continued');
  assert.equal(after[2].attempt, nodes[2].attempt);
  assert.equal(next.detail.evidence, 'reviewed');
  assert.equal(after.find(n => n.roleId === 'review')?.detail.verdict, 'PASS');
  assert.equal(config(), before);
  assert(db.prepare("SELECT 1 FROM ledger WHERE nodeId=? AND checkpoint=? AND eventType='failed'").get(writer.id, writer.checkpoint));
});

test('team takeover: blocked reviewer switches provider with fresh read-only checkpoint proof', async t => {
  const { db, token, playbookId, r, workspaceId, turn } = setup(t);
  savePlaybook(db, token, { ...policyTeam, confirmPlan: false }, playbookId);
  rules(db, workspaceId, { verify: 'node --test' }, token);
  const nodes = await turn('Implement Policy17 blocked17 HOST_PROOF');
  const review = nodes.find(n => n.roleId === 'review')!, id = review.graphId;
  assert.equal(review.status, 'waiting_approval');
  assert.equal(review.detail.verdict, 'BLOCKED');
  await r.action(id, 'switchNodeProvider', { node: review.id, provider: 'antigravity' });
  await r.runs.get(id)!.done;
  const after = r.nodes(id), next = after.find(n => n.id === review.id)!;
  assert.equal(next.provider, 'antigravity');
  assert.equal(next.detail.permission, 'read-only');
  assert.equal(next.writeAccess, 0);
  assert.notEqual(next.sessionId, review.sessionId);
  assert.equal(next.worktreeId, review.worktreeId);
  assert.equal(next.detail.verdict, 'PASS');
  assert.deepEqual(next.detail.verification, review.detail.verification);
  assert.equal(next.checkpoint, r.trees.fingerprint(next.worktreeId!));
  assert.equal(after[1].attempt, nodes[1].attempt);
  assert.equal(after[1].detail.evidence, 'reviewed');
});

test('task approval: independent command, disposable output, original checkpoint and ESRCH', async t => {
  const { workingDir, root, turn, r, db, workspaceId, token } = setup(t);
  rules(db, workspaceId, { verify: 'node --test' }, token);
  writeFileSync(workingDir + '/.gitattributes', '* text=auto\n');
  writeFileSync(workingDir + '/normal.ts', 'one\r\ntwo\r\n');
  writeFileSync(workingDir + '/hidden.ts', 'sk-' + 'z'.repeat(36));
  writeFileSync(workingDir + '/large.bin', Buffer.alloc(2 ** 21 + 1));
  if (process.platform !== 'win32') {
    mkdirSync(workingDir + '/.github');
    symlinkSync('../normal.ts', workingDir + '/.github/link');
  }
  writeFileSync(workingDir + '/copy.test.mjs', [
    "import { writeFileSync, readFileSync, existsSync } from 'node:fs';",
    "import assert from 'node:assert/strict';",
    "assert.equal(readFileSync('normal.ts', 'utf8'), 'one\\ntwo\\n');",
    "for (const path of ['hidden.ts', 'large.bin', '.github']) assert(!existsSync(path));",
    "writeFileSync('product.tmp', readFileSync('version.txt'));",
  ].join('\n'));
  seed(workingDir, '.');
  const run = r.pool.run.bind(r.pool);
  const inspected = new Set<string>();
  r.pool.run = (job, emit) => {
    if (job.model === 'lead-model' || job.model === 'audit-model') {
      assert.notEqual(job.workingDir, workingDir);
      assert(existsSync(job.workingDir + '/normal.ts'));
      for (const path of ['hidden.ts', 'large.bin', '.github']) assert(!existsSync(job.workingDir + '/' + path));
      inspected.add(job.model);
    }
    return run(job, emit);
  };
  const nodes = await turn('Implement Playbook check COPY_PROBE', { permission: 'managed' });
  assert(nodes.every(n => n.detail.approvalMode === 'managed'));
  const writer = nodes.find(n => n.writeAccess)!;
  const review = nodes.find(n => n.roleId === 'review')!;
  assert.deepEqual([...inspected], ['lead-model', 'audit-model']);
  assert.equal(review.detail.verification?.ok, true);
  assert.equal(review.detail.verification?.checkpoint, writer.checkpoint);
  assert.equal(review.detail.verdict, 'PASS');
  assert.equal(review.reply, 'PASS\nnode --test: product.tmp');
  assert.notEqual(review.sessionId, writer.sessionId);
  assert.equal(review.writeAccess, 0);
  assert.equal(writer.detail.evidence, 'reviewed');
  assert.equal(review.checkpoint, writer.checkpoint);
  assert.equal(r.trees.fingerprint(writer.worktreeId!), writer.checkpoint);
  const source = r.trees.get(writer.worktreeId!).path;
  assert.equal(readFileSync(source + '/version.txt', 'utf8'), 'first');
  for (const path of [source, workingDir]) assert(!existsSync(path + '/product.tmp'));
  assert(!readdirSync(root).some(name => name.startsWith('control-copy-')));
  const pid = r.pool.replay(review.attempt!).at(-1).result.pid;
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('task approval: legacy settings and switching the approval mode starts a new session', async t => {
  const { db, workspaceId, token, turn, r } = setup(t);
  assert.equal(rules(db, workspaceId).defaultPermission, 'managed');
  assert.equal(rules(db, workspaceId, { managed: false }, token).defaultPermission, 'workspace-write');
  assert.equal(rules(db, workspaceId, { defaultPermission: 'managed' }, token).managed, true);
  assert.throws(() => rules(db, workspaceId, { defaultPermission: 'full-access' }, token));
  await assert.rejects(r.start({ workspaceId, text: 'probe', id: randomUUID(), permission: 'full-access' }));
  const direct = { playbookId: null, provider: 'codex', isolation: 'direct' };
  const [first] = await turn('直连探针', direct);
  const { graphId } = first;
  const hash = () => db.prepare('SELECT configHash FROM role_threads WHERE graphId=?').get(graphId)?.configHash;
  const initial = hash();
  assert.equal(first.detail.approvalMode, 'managed');
  const second = (await turn('直连探针', { ...direct, graphId, permission: 'workspace-write' })).at(-1)!;
  assert.equal(second.detail.approvalMode, 'workspace-write');
  assert.notEqual(initial, hash());
  const pid = r.pool.replay(first.attempt!).at(-1).result.pid;
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  assert.notEqual(first.sessionId, second.sessionId);
  const last = (await turn('直连探针', { ...direct, graphId, permission: 'managed' })).at(-1)!;
  assert.equal(initial, hash());
  assert.notEqual(first.sessionId, last.sessionId);
  assert.notEqual(second.sessionId, last.sessionId);
});

test('task approval: strict review asks before running tests; stop disposes the pending copy', async t => {
  const { r, workspaceId, root, db } = setup(t);
  const id = String((await r.start({
    id: randomUUID(), workspaceId, text: 'Implement Playbook check COPY_PROBE', permission: 'workspace-write',
  })).graphId);
  const pending = () => db.prepare("SELECT pending FROM task_nodes WHERE graphId=? AND roleId='review'").get(id)?.pending;
  for (let i = 0; i < 150 && r.runs.has(id) && !pending(); i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.match(String(pending()), /node --test/);
  const nodes = r.nodes(id);
  assert(nodes.every(n => n.detail.approvalMode === 'workspace-write'));
  const writer = nodes.find(n => n.writeAccess)!;
  assert(readdirSync(root).some(name => name.startsWith('control-copy-')));
  await r.cancel(id);
  assert(!readdirSync(root).some(name => name.startsWith('control-copy-')));
  assert.equal(r.trees.fingerprint(writer.worktreeId!), writer.checkpoint);
  assert.equal(r.nodes(id).find(n => n.roleId === 'review')?.status, 'cancelled');
});
