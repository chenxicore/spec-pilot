import type { Locator, Page } from 'playwright';
import { expectEventually, MappingFailure, ProductFailure } from './browser-check-runner.mts';
import { PROTOTYPE_TEXT_HELPERS } from '../../src/server/prototypeText.ts';

const renderedCells = new Function('nodes', `${PROTOTYPE_TEXT_HELPERS}; return nodes.map(renderedPrototypeText);`) as (nodes: Element[]) => string[];

export type Product = { name: string; sku: string; category: string; price: string; stock: string };
export type AdminMapping = {
  fields: Record<keyof Product, string>; create: string; edit: string; remove: string;
  submit: string; cancel: string; confirm: string; search: string; category: string; allCategories: string;
  createDefaults: Product;
  columns: Record<keyof Product, number>;
};
/** Presentation mapping only. Business expectations live in admin-acceptance.mts. */
export const adminMapping: AdminMapping = {
  fields: { name: '^(商品)?名称\\s*[*＊]?$', sku: '^SKU\\s*[*＊]?$', category: '^(商品)?分类\\s*[*＊]?$',
    price: '^单价([（(]元[）)])?\\s*[*＊]?$', stock: '^库存([（(]件[）)])?\\s*[*＊]?$' },
  create: '^(立即)?(新增|新建|添加)商品$', edit: '^编辑(\\s|$)', remove: '^删除(\\s|$)',
  submit: '^(保存|保存商品|保存修改|确认新增)$', cancel: '^取消$', confirm: '^确认删除$',
  search: '^(搜索商品|按名称或 SKU 搜索)$', category: '^分类筛选$', allCategories: '全部分类',
  createDefaults: { name: '', sku: '', category: '', price: '', stock: '' },
  columns: { name: 0, sku: 1, category: 2, price: 3, stock: 4 },
};

async function unique(locator: Locator, label: string) {
  const visible = locator.filter({ visible: true });
  await visible.first().waitFor({ state: 'visible' }).catch(() => { throw new MappingFailure(`未找到可见控件：${label}`); });
  if (await visible.count() !== 1) throw new MappingFailure(`控件定位有歧义：${label}`);
  return visible;
}
const pattern = (value: string) => new RegExp(value, 'i');
const keys = ['name', 'sku', 'category', 'price', 'stock'] as const;

export function adminControls(page: Page, mapping: AdminMapping = adminMapping) {
  const form = () => page.getByRole('dialog').filter({ has: page.locator('form') });
  const rows = () => page.getByRole('row').filter({ has: page.getByRole('cell') }).filter({ visible: true });
  // CSS-generated mobile labels affect accessible names but not DOM text; DOM
  // aria-hidden labels have the opposite effect. Field assertions below still
  // require exact rendered business values in the mapped columns.
  const row = (sku: string) => rows().filter({ has: page.getByRole('cell', { name: sku, exact: true }).or(page.getByText(sku, { exact: true })) });
  const button = (scope: Page | Locator, name: string) => unique(scope.getByRole('button', { name: pattern(name) }), name);
  const field = (scope: Locator, key: keyof Product) => unique(scope.getByLabel(pattern(mapping.fields[key])).and(scope.locator('input,select,textarea')), key);
  const values = async (scope: Locator) => Object.fromEntries(await Promise.all(keys.map(async key => [key, await (await field(scope, key)).inputValue()]))) as Product;
  const match = (actual: Product, expected: Product) => keys.every(key => key === 'price' || key === 'stock'
    ? actual[key] === expected[key] || actual[key].trim() !== '' && expected[key].trim() !== '' && Number(actual[key]) === Number(expected[key])
    : actual[key] === expected[key]);
  const ready = async (expected: Product, editing: boolean) => {
    const modal = await unique(form(), '商品表单');
    try { await expectEventually(async () => match(await values(modal), expected), '表单初始化值持续不符合预期'); }
    catch (error) {
      if (!editing && error instanceof ProductFailure) throw new MappingFailure('新增表单初始值与定位映射提示不符，请检查默认值映射');
      throw error;
    }
    return modal;
  };
  const openCreate = async () => {
    const headerEntry = page.getByRole('banner').getByRole('button', { name: pattern(mapping.create) }).filter({ visible: true });
    // Empty-state layouts may intentionally omit the header action. Require a unique fallback.
    await (await button(await headerEntry.count() ? page.getByRole('banner') : page, mapping.create)).click();
    return ready(mapping.createDefaults, false);
  };
  const fill = async (modal: Locator, product: Product) => {
    for (const key of keys) {
      const control = await field(modal, key);
      if (await control.evaluate(el => el.tagName === 'SELECT')) await control.selectOption({ label: product[key] });
      else await control.fill(product[key]);
    }
    await expectEventually(async () => match(await values(modal), product), '表单输入在提交前丢失');
  };
  const inspect = async (expected: Product) => {
    await expectEventually(async () => {
      const target = row(expected.sku);
      if (await target.count() !== 1) return false;
      const cells = await target.getByRole('cell').evaluateAll(renderedCells);
      const amount = (cells[mapping.columns.price] ?? '').replace(/^[¥￥]\s*|\s*元$|,/g, '');
      return ['name', 'sku', 'category', 'stock'].every(key => cells[mapping.columns[key as keyof Product]] === expected[key as keyof Product])
        && /^\d+(\.\d+)?$/.test(amount) && Number(amount) === Number(expected.price);
    }, `商品 ${expected.sku} 的可见字段与预期不符`);
  };
  const save = async (modal: Locator) => {
    await (await button(modal, mapping.submit)).click();
    await expectEventually(async () => !await modal.isVisible(), '有效提交后表单未关闭');
  };
  const add = async (product: Product) => {
    const modal = await openCreate(); await fill(modal, product); await save(modal);
    await inspect({ ...product, name: product.name.trim(), sku: product.sku.trim(), category: product.category.trim() });
  };
  const edit = async (before: Product, after: Product) => {
    await (await button(await unique(row(before.sku), before.sku), mapping.edit)).click();
    const modal = await ready(before, true); await fill(modal, after); await save(modal); await inspect(after);
  };
  const remove = async (sku: string, confirm: boolean) => {
    // Handle native confirm and accessible DOM confirmation without accepting implicitly.
    let native = false;
    const handle = async (dialog: import('playwright').Dialog) => { native = true; if (confirm) await dialog.accept(); else await dialog.dismiss(); };
    page.once('dialog', handle);
    try {
      await (await button(await unique(row(sku), sku), mapping.remove)).click();
      if (!native) {
        const confirmation = page.getByRole('alertdialog').or(page.getByRole('dialog', { name: /删除/ }));
        await expectEventually(async () => await confirmation.isVisible(), '删除前缺少确认步骤');
        await expectEventually(async () => await row(sku).count() === 1, '确认前商品已消失');
        await (await button(confirmation, confirm ? mapping.confirm : mapping.cancel)).click();
      }
      await expectEventually(async () => await row(sku).count() === (confirm ? 0 : 1), confirm ? '确认删除后商品仍在' : '取消删除后商品丢失');
    } finally { page.off('dialog', handle); }
  };
  const search = async (query: string) => (await unique(page.getByLabel(pattern(mapping.search)).and(page.locator('input')), '搜索')).fill(query);
  const selectCategory = async (label: string) => (await unique(page.getByRole('combobox', { name: pattern(mapping.category) }), '分类筛选')).selectOption({ label });
  const clear = async () => {
    await search(''); await (await unique(page.getByRole('combobox', { name: pattern(mapping.category) }), '分类筛选')).selectOption({ label: mapping.allCategories });
  };
  const layout = async () => {
    const overflow = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) > document.documentElement.clientWidth + 1);
    if (overflow) throw new ProductFailure('页面存在横向溢出');
  };
  return { form, rows, row, values, field, button, openCreate, fill, inspect, add, edit, remove, search, selectCategory, clear, layout,
    skuOf: async (target: Locator) => (await target.getByRole('cell').evaluateAll(renderedCells))[mapping.columns.sku],
    submit: async (modal: Locator) => (await button(modal, mapping.submit)).click(),
    cancel: async (modal: Locator) => (await button(modal, mapping.cancel)).click() };
}
