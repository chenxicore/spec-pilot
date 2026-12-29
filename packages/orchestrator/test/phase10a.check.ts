import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, symlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { repository } from './repository';
import { database } from '../src/db';
import { Runner } from '../src/runner';
import { git, ref } from '../src/worktree/git';
import { gitStatus } from '../src/git-delivery';
import { searchHistory } from '../src/search';
import { browserTarget } from '../src/browser-target';
test('v9 → v8 → v9: backfill, Unicode, redaction, metadata filters, update and cascade', () => {
  const { db, root, graphId } = repository();
  const version = 'PRAGMA user_version';
  assert.equal(db.prepare(version).get()?.user_version, 14);
  db.exec(readFileSync(new URL('phase-sidebar-down.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('phase-b-down.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('phase-remote-down.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('phase12b-down.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('phase10b-down.sql', import.meta.url), 'utf8'));
  assert.equal(db.prepare(version).get()?.user_version, 9);
  const down = readFileSync(new URL('phase10a-down.sql', import.meta.url), 'utf8');
  db.exec(down);
  assert.equal(db.prepare(version).get()?.user_version, 8);
  assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
  db.prepare('UPDATE task_graphs SET title=?').run('开票历史');
  db.prepare('INSERT INTO task_nodes(id,graphId,provider,prompt,reply) VALUES(?,?,?,?,?)').run(
    'node',
    graphId,
    'codex',
    '查询公司库存变化',
    'Invoice Receipt',
  );
  db.exec("INSERT INTO artifacts(id,nodeId,path) VALUES('file','node','docs/handbook.txt')");
  db.close();
  const up = database(root);
  assert.equal(up.prepare(version).get()?.user_version, 14);
  const query = (q: string, provider?: string) => searchHistory(up, { q, workspaceId: 'w', provider }, []);
  for (const q of ['开票', '库存', 'invoice', 'handbook', 'codex']) assert.ok(query(q).length, q);
  assert.equal(query('receipt', 'claude').length, 0);
  up.exec(
    "UPDATE task_nodes SET reply='Corrected invoice';UPDATE task_graphs SET title='Archive';UPDATE artifacts SET path='report.md'",
  );
  assert.equal(query('开票').length + query('Receipt').length + query('handbook').length, 0);
  assert.equal(query('report').length, 1);
  up.exec(`INSERT INTO mcp_servers(id,space,config) VALUES('fixture','w','{}');
    INSERT INTO mcp_private VALUES('fixture','{"headers":{"X-Test":"example-private-mcp"}}');
    UPDATE task_nodes SET prompt='Bearer example-private-785216',reply='Receipt example-private-mcp',provider='claude'`);
  assert.equal(query('report', 'claude').length, 1);
  assert.doesNotMatch(JSON.stringify(up.prepare('SELECT * FROM search_index').all()), /example-private/);
  up.exec('DELETE FROM task_graphs');
  assert.equal(up.prepare('SELECT count(*) n FROM search_index').get()?.n, 0);
  assert.equal(up.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
  assert.deepEqual(up.prepare('PRAGMA foreign_key_check').all(), []);
  up.close();
});
test('Git stage, unstage, pending gate, stale confirmation, staged-only commit and history', async (t) => {
  const f = repository(),
    cwd = f.workingDir,
    r = new Runner(f.db, f.root, randomUUID());
  t.after(async () => {
    await r.close();
    f.db.close();
  });
  git(cwd, ['config', 'user.name', 'Fixture']);
  git(cwd, ['config', 'user.email', 'fixture@localhost']);
  for (const p of ['one.txt', 'two.txt', '.env']) writeFileSync(join(cwd, p), 'test');
  symlinkSync('two.txt', join(cwd, 'linked'));
  const status = () => gitStatus(cwd, r.redactions)!;
  const run = (action: string, paths: string[], other = {}) =>
    r.delivery('w', cwd, undefined, action, { paths, revision: status().revision, ...other });
  assert.equal(status().blocked, true);
  for (const name of ['.env', 'linked', '../two.txt']) await assert.rejects(run('stage', [name]));
  f.db.exec("UPDATE task_graphs SET status='waiting_approval'");
  await assert.rejects(run('stage', ['one.txt']));
  f.db.exec("UPDATE task_graphs SET status='done'");
  await run('stage', ['one.txt']);
  assert.deepEqual(status().staged, ['one.txt']);
  await run('unstage', ['one.txt']);
  assert.deepEqual(status().staged, []);
  await run('stage', ['one.txt']);
  const revision = status().revision;
  const before = ref(cwd);
  await assert.rejects(run('commit', ['one.txt'], { message: 'bad' }));
  writeFileSync(join(cwd, 'one.txt'), 'hand edit');
  await assert.rejects(run('commit', ['one.txt'], { message: 'bad', confirmed: true, revision }));
  assert.equal(ref(cwd), before);
  const result = await run('commit', ['one.txt'], { confirmed: true, message: 'Ship one' });
  assert.equal(result.hash, ref(cwd));
  assert.deepEqual(result.paths, ['one.txt']);
  assert.equal(status().history[0].title, 'Ship one');
  assert.deepEqual(status().unstaged, ['one.txt']);
  assert.ok(status().untracked.includes('two.txt'));
  assert.equal(git(cwd, ['show', 'HEAD:one.txt']).toString(), 'test');
  assert.equal(readFileSync(join(cwd, 'one.txt'), 'utf8'), 'hand edit');
});
for (const isolation of ['direct', 'worktree'])
  test(
    'revert only ' + isolation + ' protects external edits, does not rerun and resets threads',
    async (t) => {
      const f = repository(),
        r = new Runner(f.db, f.root, randomUUID()),
        old = process.env.PATH;
      process.env.PATH = f.path;
      t.after(async () => {
        process.env.PATH = old;
        await r.close();
        f.db.close();
      });
      const workspaceId = randomUUID();
      f.db.prepare("UPDATE workspaces SET path=? WHERE id='w'").run(f.base + '/unused');
      f.db.prepare('INSERT INTO workspaces(id,path) VALUES(?,?)').run(workspaceId, f.workingDir);
      const file = 'GUIDE.md';
      writeFileSync(join(f.workingDir, file), 'prior');
      writeFileSync(
        join(f.workingDir, 'fixture-behavior.json'),
        JSON.stringify({ workspaceDocument: 'after' }),
      );
      if (isolation === 'worktree') {
        git(f.workingDir, ['add', 'fixture-behavior.json']);
        const tree = git(f.workingDir, ['write-tree']).toString().trim();
        const hash = git(
          f.workingDir,
          ['hash-object', '-t', 'commit', '-w', '--stdin'],
          Buffer.from(
            `tree ${tree}\nauthor Fixture <f@localhost> 1000000000 +0000\ncommitter Fixture <f@localhost> 1000000000 +0000\n\nfixture\n`,
          ),
        )
          .toString()
          .trim();
        git(f.workingDir, ['update-ref', 'refs/heads/main', hash]);
      }
      const g = String(
        (await r.start({ workspaceId, id: randomUUID(), isolation, text: 'change', provider: 'codex' })).graphId,
      );
      await r.runs.get(g)!.done;
      const n = r.nodes(g)[0];
      assert.equal(n.status, 'done');
      assert.ok(n.detail.restore?.after);
      const cwd = n.worktreeId ? r.trees.get(n.worktreeId).path : f.workingDir;
      const path = join(cwd, file);
      assert.equal(readFileSync(path, 'utf8'), 'after');
      writeFileSync(path, 'external');
      await assert.rejects(r.revert(g, n.id));
      assert.equal(readFileSync(path, 'utf8'), 'external');
      writeFileSync(path, 'after');
      const lead = await r.threads.run(randomUUID(), {
        taskGraphId: g, workingDir: f.workingDir, roleId: 'thinking', slot: 'lead',
        provider: 'antigravity', prompt: 'before rollback', timeout: 7000,
      }, () => {});
      process.kill(lead.pid, 0);
      await r.revert(g, n.id);
      assert.throws(() => process.kill(lead.pid, 0), { code: 'ESRCH' });
      assert.equal(readFileSync(join(f.workingDir, file), 'utf8'), 'prior');
      if (n.worktreeId) assert.equal(existsSync(path), false);
      assert.equal(r.nodes(g).length, 1);
      assert.equal(r.runs.size, 0);
      assert.equal(
        f.db.prepare('SELECT status FROM role_threads WHERE graphId=?').get(g)?.status,
        'invalidated',
      );
      assert.throws(() => browserTarget(r, { workspaceId, url: 'https://example.invalid' }));
    },
  );
