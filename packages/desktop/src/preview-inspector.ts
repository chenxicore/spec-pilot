import type { WebContents, WebContentsView } from 'electron';
import { interactionSafe } from '../../../src/server/process/workspace-interaction.mjs';
import { containsCredentialMarker } from '../../../src/server/process/credential-markers.mjs';
import type { PickResult } from './index';

const world = 1009;
export function checkedSelection(raw: unknown, token: string) {
  const r = raw as {
    selector: string;
    dom: string;
    styles: Record<string, string>;
    rect: number[];
    visible: string;
  };
  if (
    !r ||
    typeof r.selector !== 'string' ||
    !r.selector ||
    r.selector.length > 640 ||
    typeof r.dom !== 'string' ||
    !r.dom ||
    r.dom.length > 1200 ||
    typeof r.visible !== 'string' ||
    !r.styles ||
    Array.isArray(r.styles) ||
    typeof r.styles !== 'object' ||
    !Object.keys(r.styles).length ||
    Object.values(r.styles).some((s) => typeof s !== 'string' || s.length > 180) ||
    !Array.isArray(r.rect) ||
    r.rect.length !== 4 ||
    !r.rect.every((n) => Number.isFinite(n) && n >= 0 && n <= 8192) ||
    !r.rect[2] ||
    !r.rect[3] ||
    !interactionSafe(r, [token], 24000) ||
    containsCredentialMarker(r.visible, [token])
  )
    throw Error('选区过大或含敏感内容');
  const context = { selector: r.selector, dom: r.dom, styles: r.styles };
  if (!interactionSafe(context, [token], 4096)) throw Error('元素信息超出限制');
  return context;
}
// Static code only. The isolated world has no preload, page callbacks or IPC.
const script = String.raw`new Promise(resolve=>{
 globalThis.stopPicker?.()
 const box=document.createElement('div')
 const css=(e,style)=>{for(const [k,v] of Object.entries(style))e.style.setProperty(k,v,'important')}
 css(box,{position:'fixed','pointer-events':'none','z-index':'2147483647',outline:'2px solid #188567',display:'none'})
 const label=box.attachShadow({mode:'closed'}).appendChild(document.createElement('span'))
 css(label,{background:'#126656',color:'white',font:'12px monospace',padding:'3px'})
 document.documentElement.append(box)
 const move=e=>{
 const t=e.target
 if(!(t instanceof Element))return
 const b=t.getBoundingClientRect()
 label.textContent=t.localName
 css(box,{display:'block',left:b.left+'px',top:b.top+'px',width:b.width+'px',height:b.height+'px'})
 }
 const block=e=>{e.stopImmediatePropagation();e.preventDefault()}
 const key=e=>{if(e.key==='Escape')finish(null)}
 const click=e=>{
 block(e)
 if(!e.isTrusted)return
 const t=e.target
 const reject='input,textarea,select,[contenteditable],iframe,canvas,video,object,embed'
 if(!(t instanceof HTMLElement)||t.closest(reject)||t.querySelector(reject))return finish(false)
 const b=t.getBoundingClientRect(),x=Math.max(0,b.left),y=Math.max(0,b.top)
 const rect=[x,y,Math.min(b.right,innerWidth)-x,Math.min(b.bottom,innerHeight)-y]
 if(rect[2]<=0||rect[3]<=0)return finish(false)
 const selector=[]
 for(let p=t;p&&selector.length<10;p=p.parentElement){
 if(p.id){selector.unshift('#'+CSS.escape(p.id));break}
 const n=p.parentElement?Array.from(p.parentElement.children).indexOf(p)+1:1
 selector.unshift(p.localName+':nth-child('+n+')')
 }
 const style=getComputedStyle(t),styles={}
 for(const k of ['display','position','width','height','flex-direction','justify-content','align-items','font-family','font-size','font-weight','line-height','color','background-color','margin','padding','gap','border-radius'])styles[k]=style.getPropertyValue(k)
 const visible=t.innerText
 if(visible.length>15000)return finish(false)
 const clone=document.createElement('span')
 clone.textContent=visible.slice(0,650)
 const dom='<'+t.localName+'>'+clone.innerHTML+'</'+t.localName+'>'
 finish({selector:selector.join(' > '),styles,dom,rect,visible})
 }
 const handlers={pointermove:move,pointerdown:block,mousedown:block,mouseup:block,pointerup:block,click,keydown:key}
 const finish=result=>{
 clearTimeout(timer)
 for(const [k,v] of Object.entries(handlers))window.removeEventListener(k,v,true)
 box.remove()
 delete globalThis.stopPicker
 resolve(result)
 }
 const timer=setTimeout(()=>finish(null),60000)
 globalThis.stopPicker=()=>finish(null)
 for(const [k,v] of Object.entries(handlers))window.addEventListener(k,v,true)
})`;
export function cancelPick(wc: WebContents) {
  return wc.executeJavaScriptInIsolatedWorld(world, [{ code: 'globalThis.stopPicker?.()' }]);
}
export async function inspect(
  view: WebContentsView,
  scale: number,
  token: string,
): Promise<PickResult | undefined> {
  const wc = view.webContents;
  const raw = await wc.executeJavaScriptInIsolatedWorld(world, [{ code: script }]);
  if (raw === null) return;
  const context = checkedSelection(raw, token);
  const [x, y, w, h] = raw.rect;
  await wc.executeJavaScriptInIsolatedWorld(world, [
    { code: 'new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(()=>ok(true))))' },
  ]);
  // Electron captures in view DIP, not emulated CSS pixels. Check both edges
  // against the live native view after the overlay has been removed.
  const bounds = view.getBounds();
  const left = Math.floor(x * scale),
    top = Math.floor(y * scale);
  const right = (x + w) * scale,
    bottom = (y + h) * scale;
  if (
    right > bounds.width + 0.5 ||
    bottom > bounds.height + 0.5 ||
    left >= bounds.width ||
    top >= bounds.height
  )
    throw Error('选区超出视图');
  const shot = await wc.capturePage({
    x: left,
    y: top,
    width: Math.min(bounds.width, Math.ceil(right)) - left,
    height: Math.min(bounds.height, Math.ceil(bottom)) - top,
  });
  const bytes = shot.toPNG();
  if (shot.isEmpty() || bytes.length > 2 ** 21 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a')
    throw Error('截图不可用');
  return { context, png: bytes.toString('base64') };
}
