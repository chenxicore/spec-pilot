import type { Page } from 'playwright';
import { expectEventually, ProductFailure, MappingFailure, type BrowserCheck } from './browser-check-runner.mts';

type Task = { id: number; title: string; priority: string; completed: boolean };
export type ToolHost = { restart(): Promise<void>; tasks(): Task[] };
const title = (p: Page) => p.getByRole('textbox', { name: '任务内容', exact: true });
const add = (p: Page) => p.getByRole('button', { name: '添加任务' });
const list = (p: Page) => p.getByRole('list', { name: '任务列表', exact: true });
const row = (p: Page, name: string) => list(p).getByRole('listitem').filter({ has: p.getByText(name, { exact: true }) });
const ensure = (value: boolean, detail: string) => { if (!value) throw new ProductFailure(detail); };
async function ready(p: Page) {
  if (await title(p).count() !== 1) throw new MappingFailure('Task input mapping is not unique');
  await expectEventually(() => p.getByRole('status').filter({ hasText: /暂无任务。|任务已加载。/ }).isVisible(), 'Initial load did not settle');
}
async function create(p: Page, name: string, priority = 'medium') {
  await title(p).fill(name);
  await p.getByRole('combobox', { name: '任务优先级', exact: true }).selectOption(priority);
  await title(p).press('Enter');
  await expectEventually(() => row(p, name.trim()).isVisible(), `Created task not visible: ${name}`);
  await expectEventually(async () => await title(p).inputValue() === '' && await title(p).isEnabled(), 'Create did not settle');
}
export function toolChecks(host: ToolHost): BrowserCheck[] {
  return [
    { id: 'TOOL-1', run: async p => {
      await ready(p); await title(p).fill('   ');
      ensure(await add(p).isDisabled(), 'Whitespace title can be submitted');
      await create(p, '  周报归档  ', 'high');
      ensure(host.tasks().length === 1 && host.tasks()[0].title === '周报归档' && host.tasks()[0].priority === 'high', 'Create stored wrong title/priority/count');
      return 'Whitespace rejected; Enter creates one trimmed high-priority task in SQLite';
    } },
    { id: 'TOOL-2', run: async p => {
      await ready(p);
      for (const [name, priority] of [['高项', 'high'], ['中项', 'medium'], ['低项', 'low']]) await create(p, name!, priority);
      for (const label of ['高', '中', '低']) {
        await p.getByRole('button', { name: label, exact: true }).click();
        await expectEventually(async () => await list(p).getByRole('listitem').count() === 1 && await row(p, `${label}项`).isVisible(), 'Priority filter shows wrong tasks');
        ensure(await p.getByText('共 1 项', { exact: true }).isVisible(), 'Filtered count incorrect');
      }
      await p.getByRole('button', { name: '全部', exact: true }).click();
      ensure(await list(p).getByRole('listitem').count() === 3 && host.tasks().length === 3, 'Filtering removed stored tasks');
      return 'All four filters and counts match three persisted tasks';
    } },
    { id: 'TOOL-3', run: async p => {
      await ready(p); await create(p, '提交报告'); await create(p, '复核报告');
      await row(p, '提交报告').getByRole('checkbox').check();
      await expectEventually(async () => host.tasks().find(t => t.title === '提交报告')?.completed === true && await p.getByText('50%', { exact: true }).isVisible(), 'Completion/progress not saved');
      await p.reload(); await ready(p);
      ensure(await row(p, '提交报告').getByRole('checkbox').isChecked(), 'Completion lost on refresh');
      await p.route('**/api/tasks/*', route => route.fulfill({ status: 503, json: { error: { message: '更新暂不可用' } } }));
      await row(p, '提交报告').getByRole('checkbox').uncheck();
      await expectEventually(async () => await row(p, '提交报告').getByRole('checkbox').isChecked() && await row(p, '提交报告').getByRole('checkbox').isEnabled(), 'Failed update did not restore prior state');
      return 'Completion persists, progress is 50%, failed update restores checked state';
    } },
    { id: 'TOOL-4', run: async p => {
      await ready(p); await create(p, '跨重启核验', 'low');
      await row(p, '跨重启核验').getByRole('checkbox').check();
      await expectEventually(async () => host.tasks()[0]?.completed === true, 'Completion not stored');
      await host.restart(); await p.reload(); await ready(p);
      const saved = host.tasks();
      ensure(saved.length === 1 && saved[0].title === '跨重启核验' && saved[0].priority === 'low' && saved[0].completed, 'Data lost across database/server restart');
      ensure(await row(p, '跨重启核验').getByRole('checkbox').isChecked() && await row(p, '跨重启核验').getByText('低优先级', { exact: true }).isVisible(), 'Restarted UI differs from saved task');
      return 'Real SQLite close/reopen and HTTP server restart preserve all task fields';
    } },
    { id: 'TOOL-5', run: async p => {
      await ready(p); await create(p, '保留项'); await create(p, '删除项');
      await row(p, '删除项').getByRole('button', { name: '删除', exact: true }).click();
      await expectEventually(async () => await row(p, '删除项').count() === 0 && host.tasks().length === 1, 'Delete did not persist');
      await host.restart(); await p.reload(); await ready(p);
      ensure(await row(p, '保留项').isVisible() && await row(p, '删除项').count() === 0 && host.tasks()[0]?.title === '保留项', 'Delete affected wrong task or returned after restart');
      return 'Only selected task deleted; survivor remains after restart';
    } },
    { id: 'TOOL-6', run: async p => {
      await ready(p);
      await p.route('**/api/tasks', route => route.request().method() === 'POST'
        ? route.fulfill({ status: 503, json: { error: { message: '创建暂不可用' } } }) : route.continue());
      await title(p).fill('失败后重试'); await add(p).click();
      await expectEventually(() => p.getByRole('status').filter({ hasText: '创建暂不可用' }).isVisible(), 'Missing failure feedback');
      ensure(await title(p).inputValue() === '失败后重试' && host.tasks().length === 0, 'Failed create discarded input or saved a task');
      await p.unroute('**/api/tasks');
      let release!: () => void; let notify!: () => void; let posts = 0;
      const started = new Promise<void>(r => { notify = r; });
      const held = new Promise<void>(r => { release = r; });
      await p.route('**/api/tasks', async route => {
        if (route.request().method() === 'POST') { posts++; notify(); await held; }
        await route.continue();
      });
      let unlocked = false;
      try {
        await add(p).click(); await started;
        ensure(await add(p).isDisabled() && await title(p).isDisabled(), 'Pending submission not locked');
        await p.getByRole('button', { name: '全部', exact: true }).click();
        unlocked = await add(p).isEnabled();
        if (unlocked) await add(p).click();
      } finally { release(); }
      await expectEventually(async () => await row(p, '失败后重试').count() > 0 && await title(p).isEnabled(), 'Retry did not complete');
      await expectEventually(async () => host.tasks().length === posts, 'Pending requests did not settle in SQLite');
      ensure(!unlocked && posts === 1 && host.tasks().length === 1,
        `Filter change unlocked pending submission: ${unlocked}; POST requests=${posts}; persisted tasks=${host.tasks().length}`);
      return '503 preserves input; retry locks controls across filter updates and saves once';
    } },
    { id: 'TOOL-7', run: async p => {
      await ready(p);
      await p.route('**/api/tasks', route => route.fulfill({ status: 503, json: { error: { message: '加载暂不可用' } } }));
      await p.reload();
      await expectEventually(() => p.getByRole('alert').isVisible(), 'Load failure lacks error state');
      ensure(!await p.getByText('当前筛选下还没有任务', { exact: true }).isVisible(), 'Load error misreported as empty data');
      await p.unroute('**/api/tasks'); await p.getByRole('button', { name: '重新加载', exact: true }).click();
      await expectEventually(() => p.getByText('当前筛选下还没有任务', { exact: true }).isVisible(), 'Reload did not recover');
      return 'Load error distinguished from empty list; retry recovers';
    } },
    { id: 'TOOL-8', run: async p => {
      await ready(p); await create(p, '长'.repeat(200));
      ensure(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Horizontal viewport overflow');
      await row(p, '长'.repeat(200)).getByRole('checkbox').check();
      await expectEventually(async () => host.tasks()[0]?.completed === true, 'Long-title controls unusable');
      return '200-character title fits viewport and completion remains usable';
    } },
    { id: 'TOOL-9', run: async p => {
      await ready(p); await create(p, '调整优先级');
      const control = row(p, '调整优先级').getByRole('combobox');
      ensure(await control.count() === 1, 'Usage documentation promises existing task priority editing, but task rows have no editing control');
      await control.selectOption('high');
      await expectEventually(async () => host.tasks()[0]?.priority === 'high', 'Priority edit not saved');
      await host.restart(); await p.reload(); await ready(p);
      ensure(host.tasks()[0]?.priority === 'high', 'Priority edit lost after restart');
      return 'Documented existing-task priority editing persists';
    } },
  ];
}
