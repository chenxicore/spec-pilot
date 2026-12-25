import { seedTeam, selectTeam } from './slash-team';
import { zh } from '../../ui/src/i18n';
import type { Page } from 'playwright';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
export async function phase2(
  page: Page,
  f: { base: string; workingDir: string; root: string },
  pids: number[],
) {
  page.setDefaultTimeout(16000);
  const failedDiff: number[] = [];
  page.on('response', (r) => {
    if (r.status() >= 400 && new URL(r.url()).pathname.endsWith('/diff')) failedDiff.push(r.status());
  });
  await page.evaluate(
    (path) => window.dispatchEvent(new CustomEvent('workspace-drop', { detail: path })),
    f.workingDir,
  );
  await page.locator('.folder').waitFor();
  await seedTeam(page);
  const send = async (text: string) => {
    await page.getByLabel('消息').fill(text);
    await page.getByLabel('发送').click();
  };
  const state = () => page.evaluate(async () => await (await fetch('/api/state')).json());
  async function wait(n: number, status: string) {
    for (let count = 0; count < 160; count++) {
      const s = await state();
      if (s.nodes.length >= n && s.graphs[0]?.status === status) return s;
      if (s.graphs[0]?.status === 'failed') break;
      await page.waitForTimeout(125);
    }
    console.error((await state()).nodes.map((v: any) => [v.roleId, v.status, v.error]));
    throw Error('DAG timeout ' + n + ' ' + status);
  }
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByText(zh.orchestration, { exact: true }).first().click();
  await page.locator('.advanced summary').first().click();
  const routing = page.getByLabel('只读 Agent 辅助路由', { exact: true });
  async function saveRouting(enabled: boolean) {
    const posted = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().includes('/api/settings/'),
    );
    await routing.setChecked(enabled);
    assert.equal(await routing.isChecked(), enabled);
    const save = page.locator('.autoSave').filter({ hasText: zh.autoSaved });
    await save.waitFor();
    const top = (await save.boundingBox())!.y;
    await page.locator('.settingsScroll').evaluate((el) => (el.scrollTop = el.scrollHeight));
    assert.equal((await save.boundingBox())!.y, top);
    const response = await posted;
    assert.ok(response.ok());
    assert.equal(response.request().postDataJSON().advisory, enabled);
    await page.locator('.backToApp').click();
  }
  await saveRouting(true);
  await page.locator('.sheet').waitFor({ state: 'hidden' });
  await selectTeam(page);
  assert(await page.getByLabel(zh.isolation).isDisabled());
  assert.equal(await page.getByLabel(zh.isolation).innerText(), zh.isolated);
  await send('小改一处');
  let s = await wait(5, 'waiting_approval');
  const [plan, a, review, b, pass] = s.nodes;
  assert.deepEqual(
    s.nodes.map((n: any) => n.status),
    ['passed', 'passed', 'rejected', 'passed', 'waiting_approval'],
  );
  assert.equal(JSON.parse(plan.detail).high, false);
  assert.ok(JSON.parse(pass.detail).verified);
  assert.ok(a.sessionId && a.sessionId === b.sessionId && a.pid === b.pid && b.reused);
  await page.locator('.dispatchRow button.delegation').first().click();
  await page.waitForFunction(
    (prefix) =>
      Array.from(document.querySelectorAll('.meta .sessionTag')).filter((el) => el.textContent === prefix)
        .length >= 2,
    a.sessionId.slice(0, 8),
  );
  assert.equal(await page.locator('.meta').getByText(a.sessionId, { exact: true }).count(), 0);
  assert.equal(new Set([a.sessionId, review.sessionId, pass.sessionId]).size, 3);
  assert.equal(JSON.parse(b.usage).cachedInputTokens, 800);
  assert.equal(existsSync(join(f.workingDir, 'migrations')), false);
  console.log({
    lateGate: true,
    uniqueSessions: 3,
    executionPid: a.pid,
    reuse: b.reused,
    fixtureCache: JSON.parse(b.usage),
  });
  pids.push(a.pid);
  await page.locator('.workerFiles button').first().click();
  // The worker panel follows the live worktree; retain evidence of the original rejected diff too.
  const artifact = s.artifacts.find((file: any) => file.nodeId === a.id);
  const original = await page.evaluate(async (id) => (await fetch('/api/artifacts/' + id)).json(), artifact.id);
  assert.match(original.diff, /\+bad/);
  await page.getByText(/\+select 1;/).first().waitFor();
  await page.screenshot({ path: join(f.base, 'review.png') });
  await page.getByText('确认继续').click();
  // The playbook wakes its lead to summarize the approved review.
  await wait(6, 'done');
  await page.locator('.branch summary').click();
  await page.getByText('合并到主分支').click();
  await page.getByText('合并到主分支').waitFor({ state: 'hidden' });
  assert.equal(readFileSync(join(f.workingDir, 'migrations/v1.sql'), 'utf8'), 'select 1;\n');
  assert.equal((await state()).trees.length, 0);
  await page.getByRole('button', { name: '新建对话', exact: true }).click();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByText(zh.orchestration, { exact: true }).first().click();
  await page.locator('.advanced summary').first().click();
  assert.equal(await routing.isChecked(), true);
  await saveRouting(false);
  await page.locator('.sheet').waitFor({ state: 'hidden' });
  await selectTeam(page);
  assert(await page.getByLabel(zh.isolation).isDisabled());
  assert.equal(await page.getByLabel(zh.isolation).innerText(), zh.isolated);
  await send('并行开发 A 和 B');
  s = await wait(10, 'done');
  assert.deepEqual(
    s.nodes.slice(6).map((n: any) => JSON.parse(n.detail).kind),
    ['plan', 'worker', 'worker', 'summary'],
  );
  assert.equal(s.trees.length, 2);
  assert.notEqual(s.trees[0].port, s.trees[1].port);
  const locations = s.trees.map((t: any) =>
    readFileSync(join(f.root, 'trees', t.id, 'parallel.txt'), 'utf8'),
  );
  assert.notEqual(locations[0], locations[1]);
  await page.locator('.branch summary').first().click();
  const discard = page.getByRole('button', { name: '丢弃', exact: true });
  await discard.first().click();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  assert.equal((await state()).trees.length, 2);
  await discard.first().click();
  await page.getByRole('button', { name: '确认丢弃', exact: true }).click();
  await page.getByRole('button', { name: '确认丢弃', exact: true }).waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.querySelectorAll('.decision small').length === 1);
  assert.equal((await state()).trees.length, 1);
  console.log({ inlineDiscard: true, reworkAnchor: true });
  console.log({ parallelPorts: s.trees.map((t: any) => t.port) });
  await page.getByRole('button', { name: '新建对话', exact: true }).click();
  await page.getByLabel(zh.isolation).click();
  await page.getByRole('option', { name: zh.isolated, exact: true }).click();
  await send('新增功能 good');
  const first = (await wait(11, 'done')).nodes[10];
  await send('next');
  await wait(12, 'done');
  await send('again');
  s = await wait(13, 'done');
  const tree = join(f.root, 'trees', first.worktreeId);
  assert.match(readFileSync(join(tree, 'bad.txt'), 'utf8'), /目标/);
  const r = await page.evaluate(
    async (n) =>
      (
        await fetch('/api/tasks/' + n.graphId + '/rollback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ node: n.id }),
        })
      ).status,
    first,
  );
  assert.equal(r, 200);
  const clean = (await wait(14, 'done')).nodes[13];
  assert.notEqual(clean.sessionId, first.sessionId);
  assert.equal(existsSync(join(tree, 'bad.txt')), false);
  assert.equal(readFileSync(join(tree, 'recovered.txt'), 'utf8'), 'ok');
  assert.deepEqual(failedDiff, [], 'no polling a retired worktree during merge or discard');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.equal(overflow, 0);
  console.log({ overflow });
  console.log({ reanchored: true, cleanSession: true, merged: true });
}
