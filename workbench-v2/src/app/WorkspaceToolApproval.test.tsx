import { afterEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { WorkspaceToolApproval } from "./WorkspaceToolApproval";

afterEach(() => vi.unstubAllGlobals());

it("shows the exact requested operation and submits its one-time identity", async () => {
  const fetcher = vi.fn().mockImplementation((_url, init) => init?.method === "POST"
    ? Promise.resolve(Response.json({ ok: true }))
    : Promise.resolve(Response.json({ approval: { id: "op-1", detail: "edit main.ts", deadline: Date.now() + 30000 } })));
  vi.stubGlobal("fetch", fetcher);
  render(<WorkspaceToolApproval runId="run-1" />);
  expect(await screen.findByText("edit main.ts")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "仅批准这一次" }));
  await waitFor(() => expect(screen.queryByText("edit main.ts")).toBeNull());
  expect(fetcher).toHaveBeenCalledWith("/api/conversation/runs/run-1/approval", expect.objectContaining({ method: "POST", body: JSON.stringify({ id: "op-1", approved: true }) }));
});

const question = { kind: 'question', id: 'q-1', deadline: Date.now() + 120000, questions: [
  { id: 'format', header: '格式', question: '请选择输出格式', isOther: true, options: [{label:'简短',description:'只显示结果'},{label:'详细',description:'显示说明'}] },
  { id: 'note', header: '备注', question: '补充说明', isOther: false, options: [] }
] };
it('separates question answers from approval and protects draft/focus across polling', async () => {
  const fetcher=vi.fn().mockImplementation((_url,init)=>Promise.resolve(Response.json(init?.method==='POST'?{ok:true}:{approval:question})));
  vi.stubGlobal('fetch',fetcher);render(<WorkspaceToolApproval runId="question-run"/>);
  expect(await screen.findByText('Agent 需要你的回复')).toBeVisible();expect(screen.queryByRole('button',{name:'仅批准这一次'})).toBeNull();
  expect(screen.getByRole('button',{name:'提交回答'})).toBeDisabled();
  fireEvent.click(screen.getByRole('radio',{name:'详细：显示说明'}));
  const note=screen.getByRole('textbox',{name:'备注回答'});act(()=>note.focus());fireEvent.change(note,{target:{value:'保留边界'}});
  await waitFor(()=>expect(fetcher.mock.calls.filter(c=>c[1]?.method!=='POST').length).toBeGreaterThan(1),{timeout:2500});
  expect(note).toHaveFocus();expect(note).toHaveValue('保留边界');
  fireEvent.click(screen.getByRole('button',{name:'提交回答'}));
  await waitFor(()=>expect(screen.queryByText('Agent 需要你的回复')).toBeNull());
  expect(JSON.parse(fetcher.mock.calls.find(c=>c[1]?.method==='POST')![1].body)).toEqual({id:'q-1',kind:'question',skipped:false,answers:{format:{answers:['详细']},note:{answers:['保留边界']}}});
});
it('skips a question with no boolean approval or invented answer',async()=>{
  const fetcher=vi.fn().mockImplementation((_url,init)=>Promise.resolve(Response.json(init?.method==='POST'?{ok:true}:{approval:question})));
  vi.stubGlobal('fetch',fetcher);render(<WorkspaceToolApproval runId="skip-run"/>);
  fireEvent.click(await screen.findByRole('button',{name:/跳\s*过/}));
  await waitFor(()=>expect(fetcher.mock.calls.some(c=>c[1]?.method==='POST')).toBe(true));
  expect(JSON.parse(fetcher.mock.calls.find(c=>c[1]?.method==='POST')![1].body)).toEqual({id:'q-1',kind:'question',skipped:true});
});
it('submits only once while a decision is in flight',async()=>{
  let finish!: (value:Response)=>void;
  const fetcher=vi.fn().mockImplementation((_url,init)=>init?.method==='POST'?new Promise<Response>(resolve=>{finish=resolve}):Promise.resolve(Response.json({approval:{kind:'approval',id:'a-1',detail:'一次命令',deadline:Date.now()+30000}})));
  vi.stubGlobal('fetch',fetcher);render(<WorkspaceToolApproval runId="busy-run"/>);
  const approve=await screen.findByRole('button',{name:'仅批准这一次'});fireEvent.click(approve);fireEvent.click(approve);
  expect(fetcher.mock.calls.filter(c=>c[1]?.method==='POST')).toHaveLength(1);expect(approve).toBeDisabled();
  finish(Response.json({ok:true}));await waitFor(()=>expect(screen.queryByText('一次命令')).toBeNull());
});
it('ignores a late poll after switching runs and aborts the previous request',async()=>{
  let finish!: (value:Response)=>void;let oldSignal:AbortSignal|undefined;
  const fetcher=vi.fn().mockImplementation((url,init)=>url.includes('old-run')?new Promise<Response>(resolve=>{finish=resolve;oldSignal=init.signal}):Promise.resolve(Response.json({approval:{id:'new-1',detail:'新回合操作',deadline:Date.now()+30000}})));
  vi.stubGlobal('fetch',fetcher);const view=render(<WorkspaceToolApproval runId="old-run"/>);view.rerender(<WorkspaceToolApproval runId="new-run"/>);
  expect(await screen.findByText('新回合操作')).toBeVisible();expect(oldSignal?.aborted).toBe(true);
  finish(Response.json({approval:{id:'old-1',detail:'迟到旧操作',deadline:Date.now()+30000}}));
  await new Promise(resolve=>setTimeout(resolve,20));expect(screen.queryByText('迟到旧操作')).toBeNull();
});
it('ignores an old submission after switching runs and keeps the new card actionable',async()=>{
  let finish!: (value:Response)=>void;
  const fetcher=vi.fn().mockImplementation((url,init)=>init?.method==='POST'?new Promise<Response>(resolve=>{finish=resolve}):Promise.resolve(Response.json({approval:{id:url.includes('old-run')?'old-1':'new-1',detail:url.includes('old-run')?'旧操作':'新操作',deadline:Date.now()+30000}})));
  vi.stubGlobal('fetch',fetcher);const view=render(<WorkspaceToolApproval runId="old-run"/>);
  fireEvent.click(await screen.findByRole('button',{name:'仅批准这一次'}));view.rerender(<WorkspaceToolApproval runId="new-run"/>);
  expect(await screen.findByText('新操作')).toBeVisible();finish(new Response('',{status:500}));
  await new Promise(resolve=>setTimeout(resolve,20));expect(screen.getByRole('button',{name:'仅批准这一次'})).toBeEnabled();expect(screen.queryByText(/回复未提交/)).toBeNull();
});
it('reports a stale submission without bringing the same pending ID back',async()=>{
  const fetcher=vi.fn().mockImplementation((_url,init)=>Promise.resolve(init?.method==='POST'?new Response('',{status:409}):Response.json({approval:question})));
  vi.stubGlobal('fetch',fetcher);render(<WorkspaceToolApproval runId="expired-run"/>);
  fireEvent.click(await screen.findByRole('button',{name:/跳\s*过/}));
  expect(await screen.findByRole('status')).toHaveTextContent('这次请求已结束或过期');
  await new Promise(resolve=>setTimeout(resolve,1100));expect(screen.queryByText('Agent 需要你的回复')).toBeNull();
});
it('does not render a malformed question payload',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(Response.json({approval:{...question,questions:[{id:'bad'}]}})));
  render(<WorkspaceToolApproval runId="invalid-run"/>);
  await new Promise(resolve=>setTimeout(resolve,20));expect(screen.queryByText('Agent 需要你的回复')).toBeNull();
});
