// @vitest-environment node
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { adminControls } from './admin-controls.mts';
import { MappingFailure, ProductFailure } from './browser-check-runner.mts';
let browser: Browser, page: Page;
beforeAll(async () => { browser = await chromium.launch({ headless: true }); });
beforeEach(async () => { page = await browser.newPage(); page.setDefaultTimeout(500); });
afterEach(async () => { await page.close(); });
afterAll(async () => { await browser.close(); });

describe('presentation mapping without weaker product assertions', () => {
  it('supports a unique empty-state create action but rejects ambiguous actions', async () => {
    await page.setContent(`<header><h1>商品管理</h1></header><main>
      <button onclick="document.querySelector('[role=dialog]').hidden=false">新增商品</button>
      <div role="dialog" hidden><form>${['商品名称','SKU','分类','单价','库存'].map((label, i) => `<label for="f${i}">${label}</label><input id="f${i}">`).join('')}</form></div></main>`);
    expect(await (await adminControls(page).openCreate()).isVisible()).toBe(true);
    await page.setContent('<header><h1>商品管理</h1></header><main><button>新增商品</button><button>新增商品</button></main>');
    await expect(adminControls(page).openCreate()).rejects.toBeInstanceOf(MappingFailure);
  });
  it('ignores decorative mobile labels while rejecting swapped or hidden business values', async () => {
    const product = { name: '循环橙子笔', sku: 'LOOP-401', category: '文具', price: '12.50', stock: '8' };
    await page.setContent(`<table><tbody><tr>
      <td><span aria-hidden="true">名称</span><b>循环橙子笔</b></td><td><i aria-hidden="true">SKU</i>LOOP-401</td>
      <td><span aria-hidden="true">分类</span>文具</td><td><span aria-hidden="true">单价</span><b id="price">¥12.50</b></td>
      <td><span aria-hidden="true">库存</span><b id="stock">8</b></td></tr></tbody></table>`);
    await adminControls(page).inspect(product);
    // A different responsive implementation uses generated CSS labels instead.
    await page.locator('td').nth(1).evaluate(el => { el.innerHTML = '<code>LOOP-401</code>'; });
    await page.addStyleTag({ content: 'td:nth-child(2)::before { content: "SKU "; }' });
    await adminControls(page).inspect(product);
    await page.locator('#price').evaluate(el => { el.textContent = '8'; });
    await page.locator('#stock').evaluate(el => { el.textContent = '12.50'; });
    await expect(adminControls(page).inspect(product)).rejects.toBeInstanceOf(ProductFailure);
    await page.locator('#price').evaluate(el => { el.textContent = '¥12.50'; (el as HTMLElement).hidden = true; });
    await page.locator('#stock').evaluate(el => { el.textContent = '8'; });
    await expect(adminControls(page).inspect(product)).rejects.toBeInstanceOf(ProductFailure);
  }, 10000);
});
