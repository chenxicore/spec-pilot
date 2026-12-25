async page => {
const out = { viewports: {}, checks: [], console: [], errors: [] };
page.on('console', (message) => { if (message.type() === 'error') out.console.push(message.text()); });
page.on('pageerror', (error) => out.errors.push(String(error)));

async function check(name, fn) {
  try { await fn(); out.checks.push({ name, ok: true }); }
  catch (error) { out.checks.push({ name, ok: false, error: String(error) }); }
}

async function runViewport(width, height) {
  await page.setViewportSize({ width, height });
  let release;
  const ready = new Promise(resolve => { release = resolve; });
  const holdScript = async route => { await ready; await route.continue(); };
  await page.route('**/p0-manual-v3/artifact/app.js', holdScript);
  await page.goto('http://127.0.0.1:48742/.specpilot/prototype-runs/project_1788245675488_pyqrza/p0-manual-v3/artifact/index.html', { waitUntil: 'commit' });
  await page.locator('#loading-state').waitFor({ state: 'visible' });
  out.viewports[`${width}x${height}`] = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth, loading: !document.querySelector('#loading-state')?.hasAttribute('hidden'), busy: document.querySelector('#board')?.getAttribute('aria-busy'), restartDisabled: document.querySelector('#restart')?.hasAttribute('disabled'), brokenImages: [...document.images].filter((image) => !image.complete || image.naturalWidth === 0).map((image) => image.src) }));
  release();
  await page.waitForLoadState('load');
  await page.unroute('**/p0-manual-v3/artifact/app.js', holdScript);
  await check(`${width}x${height} loading and idle evidence`, async () => {
    if (!out.viewports[`${width}x${height}`].loading || out.viewports[`${width}x${height}`].busy !== 'true') throw Error('loading state missing');
    if (await page.locator('#status').textContent() !== '等待开始') throw Error('idle state missing');
  });
  await check(`${width}x${height} no horizontal overflow`, async () => { if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)) throw Error('overflow'); });
  await page.screenshot({ path: `reports/prototype-p0/game-v3-${width}.png`, fullPage: true });
  await check(`${width}x${height} first viewport action`, async () => {
    const button = await page.locator('#new-game').boundingBox();
    if (!button || button.y + button.height > height) throw Error('start below first viewport');
    const board = await page.locator('#board').boundingBox();
    if (!board || Math.abs(board.width - board.height) > 2) throw Error('board not square');
  });
  await check(`${width}x${height} initial disabled controls`, async () => { if (!await page.locator('#restart').isDisabled()) throw Error('restart enabled'); if (await page.locator('#board button:disabled').count() !== 8) throw Error('locked tiles missing'); });
  await check(`${width}x${height} start and invalid feedback`, async () => { await page.locator('#new-game').click(); await page.locator('#tile-1').click(); if (!((await page.locator('#message').textContent()) || '').includes('只能移动与空格相邻的数字')) throw Error('invalid feedback missing'); });
  await check(`${width}x${height} invalid move keeps board`, async () => { if (await page.locator('#moves').textContent() !== '00' || await page.locator('#tile-1').getAttribute('data-index') !== '0') throw Error('invalid move mutated board'); });
  await page.screenshot({ path: `reports/prototype-p0/game-v3-${width}-invalid.png`, fullPage: true });
  await check(`${width}x${height} valid move and restart`, async () => { await page.locator('#tile-7').click(); if (await page.locator('#moves').textContent() !== '01') throw Error('move missing'); await page.locator('#restart').click(); if (await page.locator('#moves').textContent() !== '00') throw Error('restart missing'); });
  await check(`${width}x${height} completion state`, async () => { await page.locator('#new-game').click(); await page.locator('#tile-7').click(); await page.locator('#tile-8').click(); if (await page.locator('#status').textContent() !== '通关成功') throw Error('status missing'); if (await page.locator('#complete-state').isHidden()) throw Error('completion panel missing'); if (await page.locator('#board').getAttribute('data-complete') !== 'true') throw Error('complete data missing'); });
  await page.screenshot({ path: `reports/prototype-p0/game-v3-${width}-complete.png`, fullPage: true });
  await check(`${width}x${height} replay and favicon`, async () => {
    if (await page.locator('#board button:disabled').count() !== 8) throw Error('completed board enabled');
    await page.locator('#new-game').click();
    if (!await page.locator('#complete-state').isHidden() || await page.locator('#moves').textContent() !== '00') throw Error('replay not reset');
    const favicon = await page.request.get(await page.locator('link[rel="icon"]').evaluate(el => el.href));
    if (!favicon.ok()) throw Error('favicon missing');
  });
  const contractUrl = await page.evaluate(() => new URL('specpilot-interactions.json', location.href).href);
  const contract = await (await page.request.get(contractUrl)).json();
  for (let pass = 1; pass <= 2; pass += 1) {
    for (const interaction of contract.interactions) {
      await check(`${width}x${height} contract ${pass} ${interaction.id}`, async () => {
        for (const step of interaction.steps) await page.locator(step.selector).click();
        const target = page.locator(interaction.expected.selector);
        if (interaction.expected.text && !(await target.textContent()).includes(interaction.expected.text)) throw Error('text assertion failed');
        const attribute = interaction.expected.attribute;
        if (attribute && await target.getAttribute(attribute.name) !== attribute.value) throw Error('attribute assertion failed');
      });
    }
  }
}

await runViewport(1440, 900);
await runViewport(390, 844);
await runViewport(320, 740);
return out;
}
