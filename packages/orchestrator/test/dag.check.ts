import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fast, route, proposal, SemanticCoordinator } from '../src/coordinator';
import { DeterministicDagEngine } from '../src/dag';
import { TieredApproval, config } from '../src/policy';
import { repository } from './repository';
import { Runner } from '../src/runner';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
test('10 routes, fast path, strict advisory, late gate, rework and circuit limits', async () => {
  const start = performance.now();
  assert.equal(fast('继续', { unfinished: true }), 'resume');
  assert.equal(fast('再来一次', { active: 'execution' }), 'execution');
  assert.equal(fast('x', { failures: 2 }), 'rootCause');
  const duration = performance.now() - start;
  assert.ok(duration < 50);
  for (const [text, roles] of Object.entries({
    改一处: 'execution',
    解释一下: 'thinking',
    只读咨询: 'thinking',
    新增功能: 'execution',
    '并行开发 a 和 b': 'execution,execution',
    先出方案再实施: 'thinking,execution,review',
    重构: 'execution',
    支付逻辑: 'thinking,execution,review',
    独审: 'review',
    为什么报错: 'thinking',
  }))
    assert.equal(
      route(text)
        .steps.map((s) => s.role)
        .join(),
      roles,
    );
  const plan = route('test');
  assert.throws(() => proposal.parse({ ...plan, command: 'run' }));
  assert.throws(() => proposal.parse({ ...plan, steps: [{ role: 'execution', depends: [0] }] }));
  assert.deepEqual(await new SemanticCoordinator(async () => JSON.stringify(plan)).plan('test', {}), plan);
  const engine = new DeterministicDagEngine(config.parse({}));
  assert.ok(engine.gate(['x/migrations/v1.sql'], false));
  assert.equal(engine.rules.maxNodes, 16);
  assert.equal(engine.rules.tokenLimit, 2_000_000);
  engine.budget([], 16);
  assert.throws(() => engine.budget([], 17));
  const low = new DeterministicDagEngine(config.parse({ maxNodes: 8 }));
  assert.throws(() => low.budget([], 9));
  const usage = (inputTokens: number, cachedInputTokens?: number) =>
    ({ usage: JSON.stringify({ inputTokens, cachedInputTokens, outputTokens: 50 }) } as import('../src/dag').Node);
  assert.equal(engine.tokens([usage(10000, 9800), usage(300), usage(1, 20)]), 650);
  assert.throws(() => engine.budget([], 1, 3));
  console.log({ fastMs: duration });
});
test('Tier 0, managed worktree edits and irrevocable Tier 2', () => {
  const r = config.parse({ managed: true }),
    policy = new TieredApproval(process.cwd(), true, r);
  const cmd = (command: string) => policy.tier({ title: 'command', rawInput: { command } });
  assert.equal(cmd('git status'), 0);
  for (const c of [
    'git push',
    'rm -rf .',
    'curl https://example.org',
    'git diff && test',
    'npm install foo',
    'git merge main',
  ])
    assert.equal(cmd(c), 2);
  const edit = (path: string) => ({
    title: 'Codex 请求修改文件',
    rawInput: { changes: [{ path, kind: { type: 'add' } }] },
  });
  assert.equal(policy.tier(edit('example.ts')), 1);
  assert.ok(policy.allow(edit('example.ts')));
  assert.equal(policy.tier(edit('../example.ts')), 2);
  assert.equal(policy.tier(edit('auth/key.ts')), 2);
  assert.equal(new TieredApproval(process.cwd(), false, r).tier(edit('example.ts')), 1);
});
test('429 pauses only failed node; switch to ACP preserves graph', async (c) => {
  const f = repository(),
    old = process.env.PATH;
  process.env.PATH = f.path;
  const runner = new Runner(f.db, f.root, 'bridge-token');
  c.after(async () => {
    process.env.PATH = old;
    await runner.close();
    f.db.close();
  });
  const workspaceId = randomUUID();
  f.db.prepare('INSERT INTO workspaces(id,path) VALUES(?,?)').run(workspaceId, f.base + '/other');
  f.db.prepare("UPDATE workspaces SET path=? WHERE id='w'").run(f.base + '/unused');
  f.db.prepare('UPDATE workspaces SET path=? WHERE id=?').run(f.workingDir, workspaceId);
  writeFileSync(
    join(f.base, 'codex'),
    '#!/bin/sh\nread x\necho \'{"id":1,"error":{"code":429,"message":"429"}}\'\nread x\n',
  );
  const node = randomUUID();
  const graph = String((await runner.start({ workspaceId, id: node, text: 'ok', provider: 'codex' })).graphId);
  await runner.runs.get(graph)!.done;
  assert.equal(runner.nodes(graph)[0].detail.reason, 'rate_limit');
  await runner.action(graph, 'switchNodeProvider', { node, provider: 'antigravity' });
  await runner.runs.get(graph)!.done;
  assert.equal(runner.nodes(graph)[0].status, 'done');
});

test('same conversation reclassifies role changes and preserves explicit gates with advisory enabled', async () => {
  const all = ['thinking', 'execution', 'review'];
  const cases: [string, string, string[]][] = [
    ['只读咨询', '动手实现', ['execution']],
    ['只读咨询', '修复这个问题', ['execution']],
    ['普通改色', '架构只读咨询', ['thinking']],
    ['普通改色', '权限/表结构先出方案', all],
    ['普通改色', '表结构先出方案', all],
    ['普通改色', '界面很丑', all],
    ['只读咨询', '重构页面', all],
    ['普通改色', '请独审', ['review']],
    ['普通改色', '并行开发 A 和 B', ['execution', 'execution']],
    ['普通改色', '先出方案', all],
  ];
  let calls = 0;
  const advisor = new SemanticCoordinator(async () => {
    calls++;
    return JSON.stringify(route('普通改色'));
  });
  for (const [first, next, expected] of cases) {
    const ctx = { active: route(first).steps.at(-1)!.role };
    assert.equal(fast(next, ctx), undefined, next);
    const plan = route(next, ctx);
    assert.deepEqual(
      plan.steps.map((s) => s.role),
      expected,
      next,
    );
    if (next.includes('表结构')) assert.ok(plan.high);
    if (expected === all)
      assert.deepEqual(
        plan.steps.map((s) => s.depends),
        [[], [0], [1]],
      );
    assert.deepEqual(
      (await advisor.plan(next, ctx)).steps.map((s) => s.role),
      expected,
      next,
    );
  }
  assert.equal(calls, cases.length);
  assert.equal(fast('展开说说', { active: 'thinking' }), 'thinking');
  assert.equal(fast('再深一点', { active: 'execution' }), 'execution');
  assert.equal(fast('继续实现', { active: 'thinking' }), undefined);
  assert.equal(fast('全新的话题', { active: 'thinking' }), undefined);
  assert.equal(route('只读解释为什么界面很丑').steps[0].role, 'thinking');
  assert.equal(route('只读解释为什么界面很丑').steps.length, 1);
});
test('preview feedback does not request a review', () => {
  assert.equal(route('Generate local preview').steps[0].role, 'execution');
  assert.equal(route('please review').steps[0].role, 'review');
});

test('16C: tiers apply per operation, independent of checkout or provider', () => {
  const { workingDir, base, db } = repository();
  db.close();
  mkdirSync(join(workingDir, 'docs'));
  symlinkSync(base, join(workingDir, 'link'));
  symlinkSync(join(base, 'absent'), join(workingDir, 'dangling'));
  const call = (title: string, rawInput: object) => ({ title, rawInput });
  const command = (command: string) => call('command', { command });
  const change = (move_path?: string) => call('Codex 请求修改文件', {
    changes: [{ path: 'docs/file', kind: { type: 'update', move_path } }],
  });
  for (const isolated of [true, false]) {
    const rules = config.parse({ managed: true, riskPaths: ['config/**'] });
    const policy = new TieredApproval(workingDir, isolated, rules);
    const manual = new TieredApproval(workingDir, isolated, { ...rules, managed: false });
    for (const cmd of ['pytest', 'go test ./...', 'node --test', 'pnpm build']) {
      assert(policy.allow(command(cmd)));
      assert(!manual.allow(command(cmd)));
    }
    assert(!new TieredApproval(workingDir, isolated, { ...rules, managed: false, verify: 'npm test' })
      .allow(command('npm test')));
    for (const action of [
      ...['git status', 'git diff', 'git diff --check'].map(command),
      ...['Read', 'read_file', 'LS', 'Claude 请求调用 Grep', 'Claude 请求调用 Read'].map((t) =>
        call(t, { path: 'docs' })),
      call('Claude 请求调用 Glob', { pattern: 'docs/*.md' }),
    ]) {
      assert.equal(policy.tier(action), 0);
      assert(manual.allow(action));
    }
    for (const action of [
      ...['pnpm test', 'npm test', 'node --test', 'pnpm run typecheck && pnpm test',
        'ls', 'rg -n test docs', 'mkdir -p docs/generated', 'cat docs/file'].map(command),
      call('Claude 请求调用 Bash', { cwd: 'docs', command: 'pnpm run build' }),
      ...['Write', 'Edit', 'MultiEdit'].map((t) => call('Claude 请求调用 ' + t, { file_path: 'docs/file' })),
      call('Claude 请求调用 NotebookEdit', { notebook_path: 'analysis.ipynb' }),
      ...['write', 'edit', 'write_file', 'edit_file'].map((t) => call(t, { path: join(workingDir, 'docs/file') })),
      { title: 'Update docs', kind: 'edit', rawInput: {}, locations: [{ path: 'docs/file' }] },
      call('edit', { locations: [{ path: 'docs/file' }] }), change('docs/new-file'),
    ]) {
      assert.equal(policy.tier(action), 1, JSON.stringify(action));
      assert(policy.allow(action));
      assert(!manual.allow(action));
    }
    for (const action of [
      ...['sudo ls', 'rm -rf docs', 'rm -fr docs', 'git push', 'git reset', 'git clean', 'git merge main',
        'git rebase', 'git checkout -- a', 'git branch -D test', 'curl https://example.org', 'pnpm publish',
        'npm test && kill 1', 'cat ../file', 'ls ~/docs', 'cat /tmp/file', 'cat .git/config',
        'cat auth/key.ts', 'ls link', 'ls $(pwd)', 'ls `pwd`', 'rg --pre foo abc', 'ls > file',
        'ls || pnpm test', 'cat ' + workingDir + '-other/file'].map(command),
      { title: 'unknown' }, call('unknown', { command: 'ls' }), call('edit', {}),
      call('sp_id/run', { command: 'git status' }), call('Claude 请求调用 mcp__tools__read', { path: 'file' }),
      { ...command('ls'), kind: 'mcp__call' }, { ...command('ls'), toolName: 'sp_origin' },
      call('command', { cwd: '/tmp', command: 'git status' }), call('Read', { path: 'link/file' }),
      call('Glob', { pattern: '../*' }), call('edit', { locations: [{ path: 'file' }, { path: 'auth/key.ts' }] }),
      call('edit', { path: 'docs/file', file_path: '../other' }), change('../file'), change('link/out'),
      ...['auth/key.ts', 'billing/key.ts', 'migrations/db.sql', 'security/code', 'config/custom',
        '.git/config', '../file', 'link/file', 'dangling', 'link/../file'].map((path) => call('write', { path })),
    ]) assert.equal(policy.tier(action), 2, JSON.stringify(action));
    assert.equal(new TieredApproval(workingDir, isolated, { ...rules, verify: 'pnpm test' })
      .tier(command('pnpm test')), 0);
  }
});
