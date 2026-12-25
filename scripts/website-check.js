async page => {
const out = {viewport:{}, checks:[], console:[], errors:[]};
page.on('console', m => { if (m.type() === 'error') out.console.push(m.text()); });
page.on('pageerror', e => out.errors.push(String(e)));
async function check(name, fn){ try { await fn(); out.checks.push({name,ok:true}); } catch(e){ out.checks.push({name,ok:false,error:String(e)}); } }
async function runViewport(width,height){
 await page.setViewportSize({width,height}); await page.goto('http://127.0.0.1:8765/index.html');
 out.viewport[`${width}x${height}`] = await page.evaluate(() => ({scrollWidth:document.documentElement.scrollWidth,innerWidth:innerWidth,broken:[...document.images].filter(i=>i.getAttribute('src') && (!i.complete||i.naturalWidth===0)).map(i=>i.src)}));
 await check(`${width}x${height} no horizontal overflow`, async()=>{ const m=await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1); if(!m) throw Error('overflow'); });
 await check(`${width}x${height} filter product`, async()=>{ await page.locator("button[data-filter='product']").click(); const visible=page.locator("#portfolio-grid .work:visible"); if(await visible.count()!==2) throw Error('product count'); if((await visible.first().getAttribute('data-category'))!=='product') throw Error('category'); });
 await check(`${width}x${height} lightbox`, async()=>{ await page.locator("button[data-filter='all']").click(); await page.locator(".work[data-category='portrait']").first().click(); await page.waitForTimeout(260); if(!((await page.locator('#lightbox-title').textContent())||'').includes('山野肖像')) throw Error('title'); await page.locator('#lightbox-close').click(); });
 await check(`${width}x${height} invalid form`, async()=>{ await page.locator('#submit-booking').click(); if((await page.locator('#name-error').textContent())?.trim()!=='请填写姓名') throw Error('name validation'); });
 await check(`${width}x${height} successful booking`, async()=>{ await page.locator('#name').fill('林溪'); await page.locator('#contact').fill('linxi@example.com'); await page.locator('#service').selectOption('portrait'); await page.locator('#message').fill('希望拍摄一组自然光人像'); await page.locator('#submit-booking').click(); if(!await page.locator('#sending-state').isVisible()) throw Error('not sending'); await page.waitForTimeout(760); if(!await page.locator('#success-state').isVisible()) throw Error('not success'); });
 await check(`${width}x${height} failed retry`, async()=>{ await page.locator('#book-again').click(); await page.locator('#name').fill('陈山'); await page.locator('#contact').fill('13800138000'); await page.locator('#service').selectOption('space'); await page.locator('#message').fill('模拟失败'); await page.locator('#submit-booking').click(); await page.waitForTimeout(760); if(!await page.locator('#error-state').isVisible()) throw Error('not error'); if((await page.locator('#error-state').textContent()).includes('预约暂时没有送达')===false) throw Error('error text'); await page.locator('#retry-submit').click(); });
}
await runViewport(1440,900); await runViewport(390,844); return out;

}
