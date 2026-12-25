// @vitest-environment node
import { chromium, type Browser } from 'playwright';
import {beforeAll,afterAll,expect,it} from 'vitest';
import {visibleSelectionMatches} from './visible-selection.mts';
let browser:Browser;
beforeAll(async()=>{browser=await chromium.launch({headless:true});});
afterAll(async()=>{await browser?.close();});
it.each([
 ['selected closed option','<select><option value="a">Alpha</option><option selected value="b">Beta</option></select>',true],
 ['native label attribute','<select><option value="b" label="Beta">other text</option></select>',true],
 ['wrong selected value','<select><option value="a">Alpha</option><option value="b">Beta</option></select>',false],
 ['wrong displayed label','<select><option value="b">Alpha</option><option value="c">Beta</option></select>',false],
 ['hidden control','<select hidden><option value="b">Beta</option></select>',false],
 ['ambiguous controls','<select><option value="b">Beta</option></select><select><option value="b">Beta</option></select>',false],
 ['multiple selection','<select multiple><option value="b" selected>Beta</option></select>',false],
])('checks %s without accepting unrelated option text',async(_name,html,expected)=>{
 const page=await browser.newPage();try{await page.setContent(html);expect(await visibleSelectionMatches(page.locator('select'),{value:'b',label:'Beta'})).toBe(expected);}finally{await page.close();}
});
