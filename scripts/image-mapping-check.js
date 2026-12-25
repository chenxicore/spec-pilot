async page => {
  const base = 'http://127.0.0.1:5192';
  const result = { fixture: true, checks: [], pageErrors: [], requests: [] };
  const listing = await (await page.request.get(`${base}/api/projects`)).json();
  const project = listing.projects.find(item => item.id === 'project_1788829957452_hwje9r');
  if (!project) throw Error('Website fixture source missing');
  project.materials = [{ id: 'image_mapping_fixture', type: 'asset', purpose: 'asset', sourceKind: 'asset', label: 'mapping-fixture.png', name: 'mapping-fixture.png', mimeType: 'image/png', storageKey: 'fixture.png', version: 1 }];
  const material = project.materials[0];
  const history = [];
  let failSave = false;
  const fixtureImage = await page.request.get(`${base}/imgs/variant-a.png`);
  if (!fixtureImage.ok()) throw Error('Local fixture image missing');
  const png = await fixtureImage.body();
  page.on('pageerror', error => result.pageErrors.push(String(error)));
  await page.route('**/api/projects', route => route.fulfill({ json: { projects: [project] } }));
  await page.route(`**/api/projects/${project.id}/materials/**`, async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/image-mapping')) {
      if (request.method() !== 'PUT') throw Error('Unexpected mapping method');
      result.requests.push({ contentType: request.headers()['content-type'], body: request.postDataJSON() });
      if (failSave) return route.fulfill({ status: 409, json: { message: 'Fixture save failed' } });
      history.unshift(JSON.parse(JSON.stringify(material)));
      material.imageMapping = request.postDataJSON().mapping || undefined;
      material.version += 1;
      project.updatedAt = new Date().toISOString();
      return route.fulfill({ json: project });
    }
    if (path.endsWith('/download')) return route.fulfill({ contentType: 'image/png', body: png });
    if (path.endsWith('/versions')) return route.fulfill({ json: { versions: [material, ...history] } });
    if (path.endsWith('/storage')) return route.fulfill({ json: { materialCount: 1, historyVersions: history.length, taskSnapshots: 0, totalBytes: png.length, storedFiles: 1 } });
    if (request.method() !== 'GET') throw Error('Unexpected fixture mutation');
    return route.continue();
  });
  function assert(name, value) {
    result.checks.push({ name, passed: Boolean(value) });
    if (!value) throw Error(name);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(base);
  await page.getByRole('button', { name: '素材库', exact: true }).click();
  await page.getByRole('tab', { name: /项目素材/ }).click();
  const form = page.getByRole('form', { name: '作品图片映射' });
  await form.waitFor();
  await form.getByRole('button', { name: '保存作品映射' }).click();
  assert('required fields prevent empty submit', result.requests.length === 0);
  for (const [label, value] of [['作品名称', '测试作品'], ['分类', '人像'], ['组图名称', '自然光系列'], ['图片替代文本', '图片映射测试像素'], ['素材来源', '自动化测试图片，不是摄影成片'], ['组内顺序', '2']]) await form.getByLabel(label, { exact: true }).fill(value);
  await form.getByLabel('图片类型').selectOption('generated');
  await form.getByRole('button', { name: '保存作品映射' }).click();
  await form.getByRole('status').filter({ hasText: '作品映射已保存' }).waitFor();
  assert('JSON API header and complete mapping', result.requests[0].contentType.includes('application/json') && material.imageMapping.gallery === '自然光系列' && material.imageMapping.order === 2 && material.imageMapping.kind === 'generated');
  assert('material version updates in actual page', (await form.locator('header').textContent()).includes('v2'));
  const preview = page.locator('.material-preview img');
  await preview.waitFor();
  await preview.evaluate(image => image.decode());
  assert('binary preview decodes', await preview.evaluate(image => image.complete && image.naturalWidth > 0));
  for (const [width, height] of [[1440, 900], [390, 844], [320, 740]]) {
    await page.setViewportSize({ width, height });
    await form.scrollIntoViewIfNeeded();
    assert(`${width} page has no horizontal overflow`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert(`${width} form controls fit`, await form.evaluate(element => [...element.querySelectorAll('input, select, button')].every(control => { const box = control.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth + 1; })));
    await page.screenshot({ path: `reports/prototype-p0/image-mapping-${width}.png` });
  }
  failSave = true;
  await form.getByLabel('作品名称', { exact: true }).fill('保留未保存编辑');
  await form.getByRole('button', { name: '保存作品映射' }).click();
  await form.getByRole('status').filter({ hasText: 'Fixture save failed' }).waitFor();
  assert('failed save preserves draft and version', await form.getByLabel('作品名称', { exact: true }).inputValue() === '保留未保存编辑' && material.version === 2);
  failSave = false;
  await form.getByRole('button', { name: '移除映射' }).click();
  await form.getByRole('status').filter({ hasText: '作品映射已移除' }).waitFor();
  assert('remove clears mapping and updates version', !material.imageMapping && material.version === 3 && await form.getByRole('button', { name: '移除映射' }).count() === 0);
  assert('no page errors', result.pageErrors.length === 0);
  console.log(JSON.stringify(result, null, 2));
  return result;
}
