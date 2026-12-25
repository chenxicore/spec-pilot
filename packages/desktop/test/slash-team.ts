import type { Page } from 'playwright';
import { zh } from '../../ui/src/i18n';

// Seed via the real bridge before the renderer reads the global team list.
export async function seedTeam(page: Page) {
  const team = {
    slug: 'dev-flow', name: '研发交付团队', summary: '统筹拆解、编码与独立审查',
    lead: { provider: 'codex' }, maxRework: 2, rules: 'Desktop team smoke',
    members: [
      ['implementation', '实现订单汇总'], ['analysis', '分析边界条件'], ['contract', '核对数据契约'],
      ['audit', '独立复核'], ['backend', '订单接口'], ['frontend', '订单展示'],
    ].map(([id, name]) => ({
      id, name, kind: id === 'audit' ? 'review' : 'member',
      provider: id === 'analysis' ? 'antigravity' : 'codex', focus: '',
    })),
  };
  await page.evaluate(async (value) => {
    const response = await fetch('/api/playbooks', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value),
    });
    if (!response.ok) throw Error(await response.text());
  }, team);
  const loaded = page.waitForResponse((r) => r.url().endsWith('/api/providers'));
  await page.reload();
  await loaded;
  await page.getByRole('button', { name: 'Agent', exact: true }).filter({ hasNotText: zh.noAgent }).waitFor();
  await page.locator('.folder').first().waitFor();
}

export async function selectTeam(page: Page) {
  await page.locator('.compose textarea').fill('/dev-flow');
  await page.locator('.compose .slash').getByText('/dev-flow', { exact: true }).click();
  await page.locator('.teamChip').getByText(/dev-flow/).waitFor();
}
