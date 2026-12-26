import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { profiles } from '@specpilot/core-runtime';
import { seed, repository } from './repository';
import { database } from '../src/db';
import { Runner } from '../src/runner';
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
  writeFileSync(
    f.base + '/codex',
    '#!/bin/sh\nexec "' +
      process.execPath +
      '" "' +
      fileURLToPath(new URL('../../desktop/test/peer.mjs', import.meta.url)) +
      '" "$@"\n',
  );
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
