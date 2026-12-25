import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { repository } from '../../orchestrator/test/repository';
import { Runner } from '../../orchestrator/src/runner';
import { rules } from '../../orchestrator/src/policy';
const f = repository();
const workspaceId = randomUUID();
f.db.prepare("UPDATE workspaces SET path=? WHERE id='w'").run(f.base + '/unused');
f.db.prepare('INSERT INTO workspaces(id,path) VALUES(?,?)').run(workspaceId, f.workingDir);
const runner = new Runner(f.db, f.root, 'local-smoke-key');
rules(
  f.db,
  workspaceId,
  {
    timeout: 90,
    thinking: { provider: 'antigravity' },
    execution: { provider: 'codex' },
    review: {
      provider: 'antigravity',
      prompt:
        'Verify OK.txt by inspecting the actual git diff provided in this message. No tools or commands. Respond in plain text with PASS or REJECT on its own first line.',
    },
  },
  'local-smoke-key',
);
try {
  const id = String(
    (await runner.start({
      id: randomUUID(),
      workspaceId,
      provider: 'codex',
      text: '先出方案再实施一个新增功能。If planning, just reply with one sentence, no tools. If implementing create only OK.txt containing OK. If reviewing check OK.txt is OK and respond PASS on first line. No network or commits.',
    })).graphId,
  );
  await runner.runs.get(id)!.done;
  const nodes = f.db
    .prepare('SELECT roleId,provider,status,usage,pid,sessionId,error FROM task_nodes WHERE graphId=?')
    .all(id);
  console.log(nodes.map(({ sessionId, ...n }) => n));
  assert.deepEqual(
    nodes.map((n) => n.status),
    ['passed', 'passed', 'passed'],
  );
  assert.equal(new Set(nodes.map((n) => n.sessionId)).size, 3);
  const t = runner.trees.list(id)[0];
  assert.equal(readFileSync(join(t.path, 'OK.txt'), 'utf8').trim(), 'OK');
  assert.ok(!existsSync(join(f.workingDir, 'OK.txt')));
  await runner.end(id);
  await runner.trees.discard(t.id);
  console.log('live chain distinct sessions=3, isolated OK.txt');
} finally {
  await runner.close();
  f.db.close();
  const groups: number[] = [];
  for (const name of readdirSync(join(f.root, 'control')).filter((n) => n.length === 36)) {
    const g = JSON.parse(
      readFileSync(join(f.root, 'control', name, 'record.json'), 'utf8'),
    ).taskContextProcessGroup;
    if (g) {
      assert.throws(() => process.kill(-g, 0), { code: 'ESRCH' });
      groups.push(g);
    }
  }
  console.log({ groups, residual: 0 });
}
