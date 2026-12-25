import type { Page } from 'playwright';
import { toolChecks, type ToolHost } from './tool-acceptance.mts';
import { expectEventually, ProductFailure } from './browser-check-runner.mts';
import { visibleSelectionMatches } from './visible-selection.mts';

/** Versioned mapping correction only. The original frozen suite remains intact. */
export function toolControlChecks(host: ToolHost) {
  return toolChecks(host).map(check => check.id !== 'TOOL-4' ? check : { ...check, run: async (p: Page) => {
    const input = p.getByRole('textbox', {name:'任务内容',exact:true});
    const row = () => p.getByRole('list', {name:'任务列表',exact:true}).getByRole('listitem').filter({has:p.getByText('跨重启核验',{exact:true})});
    await expectEventually(() => p.getByRole('status').filter({hasText:/暂无任务。|任务已加载。/}).isVisible(), 'Initial load did not settle');
    await input.fill('跨重启核验');
    await p.getByRole('combobox',{name:'任务优先级',exact:true}).selectOption('low');
    await input.press('Enter');
    await expectEventually(async () => await row().isVisible() && await input.inputValue() === '' && await input.isEnabled(), 'Create did not settle');
    await row().getByRole('checkbox').check();
    await expectEventually(async () => host.tasks()[0]?.completed === true, 'Completion not stored');
    await host.restart(); await p.reload();
    await expectEventually(() => p.getByRole('status').filter({hasText:/暂无任务。|任务已加载。/}).isVisible(), 'Initial load did not settle');
    const saved=host.tasks();
    if (!(saved.length===1 && saved[0]!.title==='跨重启核验' && saved[0]!.priority==='low' && saved[0]!.completed)) throw new ProductFailure('Data lost across database/server restart');
    const control=row().getByRole('combobox');
    const priorityVisible=await control.count() ? await visibleSelectionMatches(control,{value:'low',label:'低优先级'}) : await row().getByText('低优先级',{exact:true}).isVisible();
    if (!await row().getByRole('checkbox').isChecked() || !priorityVisible) throw new ProductFailure('Restarted UI differs from saved task');
    return 'Real SQLite and HTTP restart preserve task fields and visible selected priority (controls-v2)';
  }});
}
