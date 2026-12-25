import { changeControl } from "../test/controls";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentState, AgentTask, FileChange, Project, ProjectRuntimeConfig } from '../../../src/domain/project/types';
import { AgentCenterPageV2 } from './AgentCenterPage';
import * as api from './api';

vi.mock('./api');
function project(id: string): Project {
  return { id, name: id, type: '工具', summary: id, scope: [], missing: [], materials: [], createdAt: '2026-11-09',
    analysis: { projectKind: 'web-app', projectType: '工具', summary: id, coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, source: { providerId: 'test', providerName: 'Test', createdAt: '2026-11-09' } } };
}
function state(id: string): AgentState {
  return { projectId: id, tasks: [], logs: [`current-${id}`], timeline: [], tests: { passed: 0, failed: 0, skipped: 0, coverage: 0 }, validations: [], changes: [], rollback: { version: '', checkedAt: '', canRollback: false } };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const runtime: ProjectRuntimeConfig = { providerId: '', workspacePath: '/tmp', testCommand: '', buildCommand: '', lintCommand: '', typecheckCommand: '' };
const props = { focus: { tab: 'tasks' as const }, onBack: vi.fn(), onConfigureAgent: vi.fn() };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('EventSource', class { close() {} });
  vi.mocked(api.getAgentStatus).mockImplementation(async id => state(id));
  vi.mocked(api.getProjectRuntime).mockResolvedValue(runtime);
  vi.mocked(api.getProjectRuntimeProcess).mockResolvedValue({ status: 'idle', logs: [] });
  vi.mocked(api.getProjectRuntimeReadiness).mockResolvedValue({ status: 'ready', providers: [] });
  vi.mocked(api.getProjectWorkspacePreview).mockResolvedValue({ available: false, reason: '' });
  
  vi.mocked(api.getProjectDeliverables).mockResolvedValue({ deliverables: [] });
  vi.mocked(api.getProjectWorkspaceFiles).mockResolvedValue({ files: [], truncated: false, omittedSensitive: 0 });
  vi.mocked(api.getProjectReleaseReadiness).mockRejectedValue(new Error('not used'));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

async function ready() {
  await act(async () => {});
  await waitFor(() => expect(screen.getByRole('button', { name: '刷新' })).toBeEnabled());
}
async function addTask() {
  if (!screen.queryByRole('textbox', { name: '已有项目维护任务' })) {
    fireEvent.click(screen.getByRole('button', { name: '新建维护任务' }));
  }
  changeControl(screen.getByRole('textbox', { name: '已有项目维护任务' }), { target: { value: 'bounded task' } });
  fireEvent.click(screen.getByRole('button', { name: '添加维护任务' }));
}

function makeTask(id: string, status: AgentTask["status"]): AgentTask {
  return { id, title: `工作项 ${id}`, status, progress: 0, agent: "test", detail: "" };
}

describe('Execution actions', () => {
  it('offers one next step on an empty overview and opens the editor without creating a task', async () => {
    render(<AgentCenterPageV2 {...props} focus={null} project={project("a")} />);
    await ready();
    const overview = screen.getByRole("region", { name: "执行概况" });
    expect(within(overview).getAllByRole("button")).toHaveLength(1);
    fireEvent.click(within(overview).getByRole("button", { name: "新建维护任务" }));
    expect(screen.getByRole("tab", { name: "任务", selected: true })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "已有项目维护任务" })).toHaveFocus();
    expect(api.createAgentTask).not.toHaveBeenCalled();
  });

  it('opens the pending Diff ahead of the queue and never requests an execution', async () => {
    const change: FileChange = { path: "src/pending.ts", type: "modified", review: "pending", diff: "+ fix", binary: false };
    const review = { ...makeTask("review", "awaiting-review"), changes: [change] };
    vi.mocked(api.getAgentStatus).mockResolvedValue({ ...state("a"), tasks: [makeTask("queued", "queued"), review] });
    vi.mocked(api.getAgentTask).mockResolvedValue({ task: review });
    vi.mocked(api.getAgentTaskChanges).mockResolvedValue({ changes: [change] });
    vi.mocked(api.getAgentTaskChange).mockResolvedValue({ change });
    vi.mocked(api.getAgentTaskValidations).mockResolvedValue({ validations: [] });
    const onViewChange = vi.fn();
    render(<AgentCenterPageV2 {...props} focus={null} project={project("a")} onViewChange={onViewChange} />);
    await ready();
    expect(screen.queryByRole("button", { name: "继续执行队列" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "确认本次修改" }));
    expect(onViewChange).toHaveBeenLastCalledWith({ tab: "tasks", taskId: review.id, filePath: change.path });
    expect(await screen.findByRole("button", { name: "保留这项修改" })).toBeEnabled();
    expect(api.getAgentTaskChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", {name:"核对代码差异"}));
    expect(await screen.findByText("+ fix")).toBeVisible();
    expect(api.reviewAgentTaskFile).not.toHaveBeenCalled();
    vi.mocked(api.reviewAgentTaskFile).mockResolvedValue({ ...state("a"), tasks: [review] });
    fireEvent.click(screen.getByRole("button", {name:"保留这项修改"}));
    await waitFor(() => expect(api.reviewAgentTaskFile).toHaveBeenCalledWith("a", review.id, change.path, "accepted"));
    expect(api.runAgentTask).not.toHaveBeenCalled();
  });

  it('retries the selected failed task through its own endpoint', async () => {
    const failed = makeTask("failed", "failed");
    const other = makeTask("queued", "queued");
    vi.mocked(api.getAgentStatus).mockResolvedValue({ ...state("a"), tasks: [other, failed] });
    vi.mocked(api.getAgentTask).mockResolvedValue({ task: failed });
    vi.mocked(api.getAgentTaskChanges).mockResolvedValue({ changes: [] });
    vi.mocked(api.getAgentTaskValidations).mockResolvedValue({ validations: [] });
    vi.mocked(api.retryAgentTask).mockResolvedValue({ ...state("a"), tasks: [other, { ...failed, status: "running" }] });
    render(<AgentCenterPageV2 {...props} focus={{ tab: "tasks", taskId: failed.id }} project={project("a")} />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "重新执行" }));
    await waitFor(() => expect(api.retryAgentTask).toHaveBeenCalledWith("a", failed.id));
    expect(api.runAgentTask).not.toHaveBeenCalled();
  });

  it('submits maintenance scope and acceptance separately and validates relative paths', async () => {
    vi.mocked(api.createAgentTask).mockResolvedValue(state("a"));
    render(<AgentCenterPageV2 {...props} project={project("a")} />);
    await ready();
    expect(screen.queryByRole("textbox", { name: "已有项目维护任务" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "新建维护任务" }));
    fireEvent.click(screen.getByRole("button", { name: "修改范围与验收" }));
    changeControl(screen.getByRole("textbox", { name: /修改范围/ }), { target: { value: "../other" } });
    await addTask();
    expect(api.createAgentTask).not.toHaveBeenCalled();
    changeControl(screen.getByRole("textbox", { name: /修改范围/ }), { target: { value: "src/tasks/**\n src/tasks/** " } });
    changeControl(screen.getByRole("textbox", { name: /验收条件/ }), { target: { value: "刷新后保留优先级\n清空筛选后仍可搜索 " } });
    await addTask();
    await waitFor(() => expect(api.createAgentTask).toHaveBeenCalledWith("a", {
      title: "bounded task", materialIds: [], allowedPaths: ["src/tasks/**"], acceptanceCriteria: ["刷新后保留优先级", "清空筛选后仍可搜索"]
    }));
  });
});

describe('Agent center request ownership', () => {
  it('keeps the initial configuration response when fallback polling starts during a slow load', async () => {
    vi.stubGlobal('EventSource', undefined);
    const settings = deferred<Awaited<ReturnType<typeof api.getProjectRuntime>>>();
    vi.mocked(api.getProjectRuntime).mockReturnValueOnce(settings.promise);
    render(<AgentCenterPageV2 {...props} focus={{ tab: 'overview' }} project={project('a')} />);
    await waitFor(() => expect(api.getProjectRuntime).toHaveBeenCalledTimes(1));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 2100)); });
    expect(api.getAgentStatus).toHaveBeenCalledTimes(1);
    await act(async () => settings.resolve(runtime));
    await ready();
    expect(screen.getByRole('heading', {name:'还没有实施任务'})).toBeVisible();
  });

  it('keeps only one status fallback request in flight', async () => {
    vi.stubGlobal('EventSource', undefined);
    const poll = deferred<AgentState>();
    vi.mocked(api.getAgentStatus).mockResolvedValueOnce(state('a')).mockReturnValueOnce(poll.promise);
    render(<AgentCenterPageV2 {...props} project={project('a')} />);
    await ready();
    await waitFor(() => expect(api.getAgentStatus).toHaveBeenCalledTimes(2), { timeout: 2500 });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 2100)); });
    expect(api.getAgentStatus).toHaveBeenCalledTimes(2);
    await act(async () => poll.resolve(state('a')));
  }, 10000);

  it('does not apply a late creation result or clear busy after A → B → A', async () => {
    const first = deferred<AgentState>();
    const second = deferred<AgentState>();
    vi.mocked(api.createAgentTask).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const view = render(<AgentCenterPageV2 {...props} project={project('a')} />);
    await ready(); await addTask();
    view.rerender(<AgentCenterPageV2 {...props} project={project('b')} />); await ready();
    view.rerender(<AgentCenterPageV2 {...props} project={project('a')} />); await ready(); await addTask();
    await act(async () => first.resolve({ ...state('a'), tasks: [{ id: 'old', title: 'stale task', agent: 'test', status: 'queued', progress: 0, detail: '' }] }));
    expect(screen.queryByText('stale task')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '添加维护任务' })).toBeDisabled();
    await act(async () => second.resolve(state('a')));
    await ready();
  });

  it('ignores a previous project error while the new project has a pending request', async () => {
    const first = deferred<AgentState>();
    const second = deferred<AgentState>();
    vi.mocked(api.createAgentTask).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const view = render(<AgentCenterPageV2 {...props} project={project('a')} />);
    await ready(); await addTask();
    view.rerender(<AgentCenterPageV2 {...props} project={project('b')} />); await ready(); await addTask();
    await act(async () => first.reject(new Error('previous project error')));
    expect(screen.queryByText('previous project error')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '添加维护任务' })).toBeDisabled();
    await act(async () => second.resolve(state('b')));
    await ready();
  });

  it('ignores a late runtime poll after project navigation', async () => {
    const poll = deferred<Awaited<ReturnType<typeof api.getProjectRuntimeProcess>>>();
    vi.mocked(api.getProjectRuntimeProcess).mockResolvedValueOnce({ status: 'running', logs: [], url: 'http://127.0.0.1:7771' });
    const view = render(<AgentCenterPageV2 {...props} focus={{ tab: 'overview' }} project={project('a')} />);
    await ready();
    vi.mocked(api.getProjectRuntimeProcess).mockReturnValueOnce(poll.promise);
    const calls = vi.mocked(api.getProjectRuntimeProcess).mock.calls.length;
    await waitFor(() => expect(api.getProjectRuntimeProcess).toHaveBeenCalledTimes(calls + 1), { timeout: 2500 });
    view.rerender(<AgentCenterPageV2 {...props} focus={{ tab: 'overview' }} project={project('b')} />); await ready();
    await act(async () => poll.resolve({ status: 'running', logs: [], url: 'http://127.0.0.1:7772' }));
    expect(document.querySelector('a[href="http://127.0.0.1:7772"]')).not.toBeInTheDocument();
  });

  it('keeps the failure and retry action visible and opens task evidence independently of execution context', async () => {
    const task = {
      id: 'task-1',
      title: '实施任务',
      agent: 'test',
      status: 'failed' as const,
      progress: 80,
      detail: '验证未通过',
      verificationStatus: 'gaps' as const,
      resumeFrom: 'test' as const,
      acceptanceCriteria: ['AC-01 · 表单验证可正常提交'],
      prototypeReview: {
        overall: 'attention' as const,
        checks: {
          structure: { status: 'passed' as const, evidence: [], issues: [] },
          interactions: { status: 'attention' as const, evidence: ['表单缺少错误容器'], issues: ['缺少提交失败提示'] },
          states: { status: 'passed' as const, evidence: [], issues: [] },
        },
        evidence: [],
        issues: ['缺少提交失败提示'],
        recommendations: [],
        checkedAt: '2026-11-13T00:00:00.000Z',
        providerId: 'codex' as const,
        providerName: 'Test',
      },
    };
    vi.mocked(api.getAgentStatus).mockResolvedValueOnce({ ...state('a'), tasks: [task] });
    vi.mocked(api.getAgentTask).mockResolvedValue({ task });
    vi.mocked(api.getAgentTaskChanges).mockResolvedValue({ changes: [] });
    vi.mocked(api.getAgentTaskValidations).mockResolvedValue({ validations: [] });
    render(<AgentCenterPageV2 {...props} focus={{ tab: 'tasks' }} project={project('a')} />);
    await ready();
    const taskDetails = screen.getByText('任务细节', { selector: ".workbench-disclosure-title, .workbench-disclosure-title *" }).closest<HTMLElement>("[data-workbench-disclosure]")!;
    const execution = screen.getByText('执行上下文', { selector: ".workbench-disclosure-title, .workbench-disclosure-title *" }).closest<HTMLElement>("[data-workbench-disclosure]")!;
    expect(taskDetails).not.toHaveAttribute('data-expanded');
    expect(execution).not.toHaveAttribute('data-expanded');
    expect(screen.getAllByText('验证未通过').some(node => !node.closest<HTMLElement>("[data-workbench-disclosure]"))).toBe(true);
    expect(screen.getByRole('button', { name: '从测试继续' })).toBeVisible();
    fireEvent.click(taskDetails.querySelector(".workbench-disclosure-title")!);
    expect(taskDetails).toHaveAttribute('data-expanded');
    expect(screen.getByText('检查结论：仍有检查未完成。')).toBeVisible();
    expect(within(taskDetails).getByText('缺少提交失败提示')).toBeVisible();
    expect(within(taskDetails).getByText('AC-01 · 表单验证可正常提交')).toBeVisible();
    expect(execution).not.toHaveAttribute('data-expanded');
    fireEvent.click(taskDetails.querySelector(".workbench-disclosure-title")!);
    fireEvent.click(execution.querySelector(".workbench-disclosure-title")!);
    expect(taskDetails).not.toHaveAttribute('data-expanded');
    expect(within(execution).getByText('Provider')).toBeVisible();
  });

});
