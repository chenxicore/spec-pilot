import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AgentCallRecord, AgentTask } from '../../../src/domain/project/types';
import { AgentCallRecords } from './AgentCallRecords';
import { getAgentTaskCalls } from './api';
vi.mock('./api',()=>({getAgentTaskCalls:vi.fn()}));
const task:AgentTask={id:'t',title:'task',agent:'Antigravity CLI',status:'done',progress:100,detail:'',callRecordId:'call'};
function record(text='actual reply'):AgentCallRecord{return {id:'call',projectId:'p',taskId:'t',updatedAt:'2026-11-16',omittedCalls:0,calls:[{id:'one',providerName:'Antigravity CLI',model:'model',startedAt:'2026-11-16T10:00:00Z',status:'succeeded',format:'text',request:'ACTUAL REQUEST <script>alert(1)</script>',requestTruncated:false,reply:text,replyTruncated:false,tools:[]}]};}
function expand(){const detail=screen.getByText('调用记录').closest<HTMLElement>("[data-workbench-disclosure]")!;fireEvent.click(detail.querySelector(".workbench-disclosure-title")!);return detail;}
beforeEach(()=>vi.resetAllMocks());afterEach(()=>{cleanup();vi.useRealTimers();});
it('loads only when expanded and displays real request/reply as escaped text',async()=>{
 vi.mocked(getAgentTaskCalls).mockResolvedValue({record:record()});
 const view=render(<AgentCallRecords projectId="p" task={task}/>);
 expect(getAgentTaskCalls).not.toHaveBeenCalled();expand();
 expect(await screen.findByText('actual reply')).toBeInTheDocument();
 expect(screen.getByLabelText('发送给 Agent 的内容')).toHaveTextContent('ACTUAL REQUEST');
 expect(view.container.querySelector('script')).toBeNull();
 expect(screen.getByText('已收到完整回复')).toBeInTheDocument();
});
it('discards a late reply from another project/task',async()=>{
 let resolve!:(value:{record:AgentCallRecord})=>void;
 vi.mocked(getAgentTaskCalls).mockReturnValueOnce(new Promise(yes=>resolve=yes)).mockResolvedValue({record:record('new reply')});
 const view=render(<AgentCallRecords projectId="p" task={task}/>);expand();
 await waitFor(()=>expect(getAgentTaskCalls).toHaveBeenCalledTimes(1));
 view.rerender(<AgentCallRecords projectId="q" task={{...task,id:'other'}}/>);
 expect(await screen.findByText('new reply')).toBeInTheDocument();
 await act(async()=>resolve({record:record('STALE REPLY')}));
 expect(screen.queryByText('STALE REPLY')).not.toBeInTheDocument();
});
it('shows read errors and allows retry; old tasks are not given invented messages',async()=>{
 vi.mocked(getAgentTaskCalls).mockRejectedValueOnce(new Error('读取失败')).mockResolvedValueOnce({record:null});
 render(<AgentCallRecords projectId="p" task={task}/>);expand();
 await screen.findByRole('alert');fireEvent.click(screen.getByRole('button',{name:'重试读取'}));
 expect(await screen.findByText(/此任务暂无调用记录/)).toBeInTheDocument();
});
it('polls running calls without overlapping requests and stops on collapse',async()=>{
 vi.useFakeTimers();let resolve!:(value:{record:AgentCallRecord})=>void;
 vi.mocked(getAgentTaskCalls).mockReturnValueOnce(new Promise(yes=>resolve=yes)).mockResolvedValue({record:record('updated reply')});
 render(<AgentCallRecords projectId="p" task={{...task,status:'running'}}/>);const details=expand();
 await act(async()=>vi.advanceTimersByTimeAsync(4000));expect(getAgentTaskCalls).toHaveBeenCalledTimes(1);
 await act(async()=>resolve({record:record()}));
 await act(async()=>vi.advanceTimersByTimeAsync(1500));expect(getAgentTaskCalls).toHaveBeenCalledTimes(2);
 fireEvent.click(details.querySelector(".workbench-disclosure-title")!);
 await act(async()=>vi.advanceTimersByTimeAsync(5000));expect(getAgentTaskCalls).toHaveBeenCalledTimes(2);
});
