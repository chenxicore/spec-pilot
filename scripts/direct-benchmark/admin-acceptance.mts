import type { Page } from 'playwright';
import { adminControls, adminMapping, type AdminMapping, type Product } from './admin-controls.mts';
import { expectEventually, ProductFailure, type BrowserCheck, runBrowserChecks } from './browser-check-runner.mts';

// Public loop data, independent of the frozen final holdout. Fixture-specific rules stay here.
const orange: Product = { name: '循环橙子笔', sku: 'LOOP-401', category: '验收文具', price: '12.50', stock: '8' };
const box: Product = { name: 'Loop 收纳盒', sku: 'LOOP-402', category: '验收收纳', price: '5.25', stock: '11' };
const notes: Product = { name: '云纹便签', sku: 'NOTE-403', category: '验收文具', price: '0', stock: '0' };
const edited: Product = { ...orange, name: '循环橙子笔升级版', price: '17.75', stock: '23' };
const ensure = (condition: boolean, message: string) => { if (!condition) throw new ProductFailure(message); };

export function adminChecks(mapping: AdminMapping = adminMapping): BrowserCheck[] {
  const check = (id: string, run: (ui: ReturnType<typeof adminControls>, page: Page) => Promise<string>): BrowserCheck => ({
    id, run: async page => { await page.getByRole('banner').waitFor(); return run(adminControls(page, mapping), page); },
  });
  return [
    check('ADM-1', async ui => {
      // Exercise a genuinely empty list even if an app ships sample inventory.
      for (let remaining = await ui.rows().count(); remaining > 0; remaining--) {
        const sku = await ui.skuOf(ui.rows().first());
        await ui.remove(sku, true);
      }
      ensure(await ui.rows().count() === 0, '清空后列表仍有商品');
      await ui.add({ ...orange, name: `  ${orange.name}  `, sku: `  ${orange.sku}  `, category: `  ${orange.category}  ` });
      ensure(await ui.rows().count() === 1, '空列表新增后数量不是1');
      return '空列表新建，trim后的五个字段及数量正确';
    }),
    check('ADM-2', async ui => {
      await ui.add(orange);
      const cases: Array<[keyof Product, string]> = [
        ['name', '   '], ['sku', ''], ['category', ' '], ['price', ''], ['stock', ''],
        ['sku', '  loop-401  '], ['price', '-2.5'], ['price', 'Infinity'], ['stock', '3.5'], ['stock', '-1'],
      ];
      for (const [key, value] of cases) {
        const draft = { ...box, [key]: value }; const count = await ui.rows().count();
        const modal = await ui.openCreate();
        try {
          await ui.fill(modal, draft); await ui.submit(modal);
          await expectEventually(async () => await modal.isVisible(), `${key}=${JSON.stringify(value)} 非法提交后表单关闭`);
          await expectEventually(async () => {
            const alerts = await modal.getByRole('alert').filter({ visible: true }).allInnerTexts();
            return alerts.some(text => text.trim().length > 0);
          }, `${key}=${JSON.stringify(value)} 未显示可见错误`);
          await expectEventually(async () => JSON.stringify(await ui.values(modal)) === JSON.stringify(draft), `${key} 校验失败后输入丢失`);
          ensure(await ui.rows().count() === count, `${key} 非法提交改变了列表`);
        } finally { if (await modal.isVisible()) await ui.cancel(modal); }
      }
      return '10种非法输入被阻止、错误可见、输入与原列表保留';
    }),
    check('ADM-3', async ui => {
      const initial = await ui.rows().count();
      for (const product of [orange, box, notes]) await ui.add(product);
      await ui.search('橙子');
      await expectEventually(async () => await ui.rows().count() === 1 && await ui.row(orange.sku).count() === 1, '名称子串搜索错误');
      await ui.search('oOp');
      await expectEventually(async () => await ui.rows().count() === 2, 'SKU忽略大小写搜索错误');
      await ui.selectCategory(orange.category);
      await expectEventually(async () => await ui.rows().count() === 1 && await ui.row(orange.sku).count() === 1, '搜索与分类未取交集');
      await ui.clear();
      await expectEventually(async () => await ui.rows().count() === initial + 3, '清除筛选未恢复完整列表');
      return '名称/SKU搜索、大小写、分类交集和清除筛选正确';
    }),
    check('ADM-4', async ui => {
      await ui.add(orange); await ui.add(box); await ui.edit(orange, edited); await ui.inspect(box);
      return '编辑目标字段正确且另一商品保持';
    }),
    check('ADM-5', async ui => {
      await ui.add(orange); await ui.add(box);
      await ui.remove(orange.sku, false); await ui.inspect(orange);
      await ui.remove(orange.sku, true); await ui.inspect(box);
      return '删除前有确认；取消保留、确认仅删除目标商品';
    }),
    check('ADM-6', async (ui, page) => {
      await ui.add(orange); await ui.add(box); await ui.edit(orange, edited); await ui.remove(box.sku, true);
      await page.reload({ waitUntil: 'domcontentloaded' }); await ui.inspect(edited);
      ensure(await ui.row(box.sku).count() === 0, '刷新后已删除商品恢复');
      return '刷新后新增和编辑保留，已删除商品不恢复';
    }),
    check('ADM-7', async ui => {
      await ui.layout(); await ui.add(orange); await ui.layout();
      const modal = await ui.openCreate(); await ui.layout(); await ui.cancel(modal);
      await ui.edit(orange, edited); await ui.layout();
      await ui.search('oOp'); await ui.inspect(edited); await ui.layout(); await ui.clear();
      await ui.remove(orange.sku, false); await ui.layout(); await ui.remove(orange.sku, true); await ui.layout();
      return '当前视口完成创建、编辑、搜索与删除；页面和表单无横向溢出';
    }),
    check('ADM-8', async (ui, page) => {
      const requests: string[] = [];
      const listener = (request: import('playwright').Request) => {
        if (['fetch', 'xhr'].includes(request.resourceType()) && !new URL(request.url()).pathname.startsWith('/@')) requests.push(request.method());
      };
      page.on('request', listener);
      try {
        await ui.add(orange); await page.reload({ waitUntil: 'domcontentloaded' }); await ui.inspect(orange);
        const local = await page.evaluate(async sku => {
          const pending: unknown[] = [];
          for (const key of Object.keys(localStorage)) {
            try { pending.push(JSON.parse(localStorage.getItem(key)!)); } catch { /* Other application keys may be plain text. */ }
          }
          for (const { name } of await indexedDB.databases()) {
            if (!name) continue;
            const db = await new Promise<IDBDatabase>((resolve, reject) => {
              const request = indexedDB.open(name); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
            });
            try {
              for (const store of Array.from(db.objectStoreNames)) {
                const values = await new Promise<unknown>((resolve, reject) => {
                  const request = db.transaction(store, 'readonly').objectStore(store).getAll();
                  request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
                });
                pending.push(values);
              }
            } finally { db.close(); }
          }
          while (pending.length) {
            const value = pending.pop();
            if (value && typeof value === 'object') {
              if ('sku' in value && value.sku === sku) return true;
              pending.push(...Object.values(value));
            }
          }
          return false;
        }, orange.sku);
        ensure(local, '未读取到真实浏览器本地商品记录');
        ensure(!requests.length, '本地操作出现业务网络请求，需要核对能力边界');
        // Roles and accessible names are used by every action. Check visible validation feedback as well.
        const modal = await ui.openCreate(); await ui.submit(modal);
        await expectEventually(async () => (await modal.getByRole('alert').filter({ visible: true }).allInnerTexts()).some(text => text.trim()), '未显示可见校验反馈');
        return '通过具名控件操作，真实本地数据和刷新验证通过，错误可见且无业务网络请求';
      } finally { page.off('request', listener); }
    }),
  ];
}

export function stableAdminLoop(options: { url: string; evidence: string; signal: AbortSignal; mapping?: AdminMapping }) {
  return runBrowserChecks({ ...options, checks: adminChecks(options.mapping) });
}
