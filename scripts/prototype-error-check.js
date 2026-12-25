// Run against a persisted task-desk artifact with:
// playwright-cli -s=p0-errors run-code --filename=scripts/prototype-error-check.js
// Browser-local API fixtures only: this does not prove a real backend or SQLite works.
async (page) => {
  const opened = await page.evaluate(() => ({ origin: location.origin, pathname: location.pathname }));
  const match = opened.pathname.match(/^\/api\/projects\/([^/]+)\/deliverables\/prototype\/artifact\/files\//);
  if (!match) throw new Error('Open a persisted task-desk prototype first');
  const response = await page.request.get(`${opened.origin}/api/projects/${match[1]}/deliverables`);
  if (!response.ok()) throw new Error(`Deliverables HTTP ${response.status()}`);
  const { deliverables } = await response.json();
  const prototype = deliverables.find((item) => item.id === 'prototype');
  if (!prototype?.artifact) throw new Error('Missing prototype');
  const entryUrl = `${opened.origin}/api/projects/${match[1]}/deliverables/prototype/artifact/files/${prototype.artifact.entryPath}`;
  const report = {
    projectId: decodeURIComponent(match[1]), version: prototype.version,
    checkedAt: new Date().toISOString(), mode: 'browser-local-api-fixture',
    backendPersistenceVerified: false, scenarios: []
  };
  const task = { id: 'fixture-task-1', title: '接口恢复后的验收任务', priority: 'high', completed: false, createdAt: '2026-09-07T00:00:00.000Z' };
  for (const [viewport, width, height] of [['desktop', 1440, 900], ['mobile', 390, 844]]) {
    for (const recoveredState of ['empty', 'populated']) {
      // Fresh storage, fresh routes: results cannot inherit an earlier mock or task.
      const context = await page.context().browser().newContext({ viewport: { width, height } });
      const target = await context.newPage();
      target.setDefaultTimeout(3000);
      const result = { viewport, recoveredState, status: 'failed', requests: [], screenshots: [], pageErrors: [] };
      target.on('pageerror', (error) => result.pageErrors.push(error.message));
      try {
        // A stale cache must never disguise a failed server read as a successful sync.
        await context.addInitScript((task) => localStorage.setItem('task-desk-prototype-v2', JSON.stringify([task])), { ...task, title: '旧缓存任务，故障时不应显示为已同步' });
        await context.route('**/api/tasks', async (route) => {
          const method = route.request().method();
          const status = result.requests.length < 2 ? 503 : 200;
          result.requests.push({ method, pathname: route.request().url().split('/api/tasks')[1] || '', status });
          await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(status === 503 ? { error: 'P0 controlled failure' } : recoveredState === 'empty' ? [] : [task]) });
        });
        const assertState = async (state) => {
          await target.waitForFunction((state) => {
            const visible = (id) => {
              const element = document.querySelector(id);
              return !!element && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
            };
            return visible('#error-state') === (state === 'error')
              && visible('#empty-state') === (state === 'empty')
              && visible('#task-list') === (state === 'populated')
              && !visible('#loading-state') && !visible('#success-state');
          }, state, { timeout: 3000 });
        };
        const capture = async (suffix) => {
          await target.locator('#list-title').scrollIntoViewIfNeeded();
          const path = `reports/prototype-p0/${report.projectId}-v${report.version}-${viewport}-${recoveredState}-${suffix}.png`;
          await target.screenshot({ path });
          result.screenshots.push(path);
        };
        await target.goto(entryUrl, { waitUntil: 'load' });
        await assertState('error');
        if ((await target.locator('#feedback').textContent()).includes('已同步')) throw new Error('Failure was reported as successful sync');
        await capture('503');
        await target.locator('#retry-button').click();
        await assertState('error');
        if (result.requests.length !== 2) throw new Error('Retry did not send a second request');
        await capture('retry-503');
        await target.locator('#retry-button').click();
        await assertState(recoveredState);
        await target.waitForFunction(() => document.querySelector('#feedback')?.textContent === '任务已同步');
        if (result.requests.length !== 3 || result.requests.some((r) => r.method !== 'GET')) throw new Error('Unexpected retry request sequence');
        const count = await target.locator('#task-count').textContent();
        if (count !== (recoveredState === 'empty' ? '0' : '1')) throw new Error(`Incorrect recovered count: ${count}`);
        if (recoveredState === 'populated' && await target.locator('.task-title').textContent() !== task.title) throw new Error('Recovered list is stale');
        await capture('recovered');
        if (result.pageErrors.length) throw new Error('Page script errors');
        result.status = 'passed';
      } catch (error) {
        result.message = String(error);
      } finally {
        await context.close();
      }
      report.scenarios.push(result);
    }
  }
  report.overall = report.scenarios.every((s) => s.status === 'passed') ? 'passed' : 'failed';
  return report;
}
