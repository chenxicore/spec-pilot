import { changeControl, controlValue } from "../test/controls";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PendingProjectReply, ProjectDiscussion, ProjectMessageComposer, ProjectStageLayout, type ProjectMessageComposerProps } from "./ProjectDiscussion";
import { useConversationScroll } from "./use-conversation-scroll";

function props(overrides: Partial<ProjectMessageComposerProps> = {}): ProjectMessageComposerProps {
  return { value: "补充内容", onChange: vi.fn(), busy: false, pending: false, error: "", onSend: vi.fn(), ...overrides };
}

describe("execution workspace", () => {
  it("opens on execution and preserves the discussion draft and task selection across toggles", () => {
    render(<ProjectStageLayout execution projectName="示例项目" conversationPending conversation={<textarea aria-label="对话草稿" />}><input aria-label="任务筛选" /></ProjectStageLayout>);
    expect(screen.getByText("示例项目")).toBeVisible();
    const toggle = screen.getByRole("button", { name: /打开项目对话/ });
    const filter = screen.getByRole("textbox", { name: "任务筛选" });
    changeControl(filter, { target: { value: "验收" } });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("textbox", { name: "对话草稿" })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("回复中");
    fireEvent.click(toggle);
    const draft = screen.getByRole("textbox", { name: "对话草稿" });
    changeControl(draft, { target: { value: "待发送的问题" } });
    fireEvent.click(toggle);
    expect(draft).not.toBeVisible();
    fireEvent.click(toggle);
    expect(screen.getByRole("textbox", { name: "对话草稿" })).toBe(draft);
    expect(controlValue(draft)).toBe("待发送的问题");
    expect(controlValue(filter)).toBe("验收");
  });

  it("keeps the planning discussion visible without execution controls", () => {
    render(<ProjectStageLayout conversation={<textarea aria-label="对话草稿" />}>项目理解</ProjectStageLayout>);
    expect(screen.getByRole("textbox", { name: "对话草稿" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /项目对话/ })).toBeNull();
  });
});

describe("project message composer", () => {
  it("uses the same steer action for Enter and click, retains stop and protects IME", () => {
    const input = props({ pending: true, onSteer: vi.fn(), onStop: vi.fn() });
    render(<ProjectMessageComposer {...input} />);
    const textarea = screen.getByLabelText("继续修改项目");
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(textarea, { key: "Enter", isComposing: true });
    expect(input.onSteer).not.toHaveBeenCalled();
    fireEvent.keyDown(textarea, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "引导当前 Agent" }));
    expect(input.onSteer).toHaveBeenCalledTimes(2);
    expect(input.onSend).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "停止本轮回复" }));
    expect(input.onStop).toHaveBeenCalledOnce();
  });
  it("keeps paused followups visible with explicit retry/remove and independent Stop", () => {
    const input = props({ pending: true, status: "switching", onSteer: vi.fn(), onStop: vi.fn(),
      followups: { paused: true, items: [{ id: "failed", message: "没有丢失的追问", status: "failed", error: "连接中断" }] },
      onResumeFollowups: vi.fn(), onRemoveFollowup: vi.fn() });
    render(<ProjectMessageComposer {...input} />);
    expect(screen.getByLabelText("待发送的追问")).toHaveTextContent("没有丢失的追问");
    expect(screen.getByRole("alert")).toHaveTextContent("连接中断");
    expect(screen.getByRole("button", { name: "引导当前 Agent" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "继续发送追问" })); expect(input.onResumeFollowups).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "移除第 1 条追问" })); expect(input.onRemoveFollowup).toHaveBeenCalledWith("failed");
    fireEvent.click(screen.getByRole("button", { name: "停止本轮回复" })); expect(input.onStop).toHaveBeenCalledOnce();
  });
  it("keeps failed messages, public partial output and retry in the shared timeline", () => {
    const onRetry = vi.fn();
    const input = props({ pending: false, status: "failed", failedMessage: "原来的问题", value: "下一条草稿", error: "网络中断", streamReply: "部分公开答复", run: { startedAt: 1000, finishedAt: 4000, providerName: "Codex", tools: [{ name: "读取文件", status: "done", startedAt: 1000, finishedAt: 2000 }] }, onRetry });
    render(<><PendingProjectReply composer={input} /><ProjectMessageComposer {...input} /></>);
    expect(screen.getByText("原来的问题")).toBeVisible();
    expect(screen.getByText("SpecPilot")).toBeVisible();
    expect(screen.getByText("Codex")).not.toBeVisible();
    expect(screen.getByText("部分公开答复")).toBeVisible();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByText(/未完成 ·/)).toHaveTextContent("3 秒");
    fireEvent.click(screen.getByText(/未完成 ·/));
    expect(screen.getByText("Codex")).toBeVisible();
    expect(screen.getByText("读取文件")).toBeVisible();
    expect(controlValue(screen.getByLabelText("继续修改项目"))).toBe("下一条草稿");
    fireEvent.click(screen.getByRole("button", { name: "重试这条消息" })); expect(onRetry).toHaveBeenCalledOnce();
  });
  it("allows discussion and typing during generation but keeps refinement unavailable", () => {
    const input = props({ busy: true }); render(<ProjectMessageComposer {...input} />);
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByLabelText("继续修改项目")).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "发送项目消息" })); expect(input.onSend).toHaveBeenCalledOnce();
  });
  it("keeps the draft editable while awaiting a reply and displays failures without clearing it", () => {
    const input = props({ pending: true, error: "发送失败，请重试" }); render(<ProjectMessageComposer {...input} />);
    expect(screen.getByRole("button", { name: "发送项目消息" })).toBeDisabled();
    changeControl(screen.getByLabelText("继续修改项目"), { target: { value: "下一条内容" } });
    expect(input.onChange).toHaveBeenCalledWith("下一条内容"); expect(screen.getByRole("alert")).toHaveTextContent("发送失败");
  });
  it("keeps one composer and reveals attachments inside + on demand", async () => {
    render(<ProjectMessageComposer {...props()} attachments={<button type="button">添加资料</button>} />);
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("button", { name: "添加资料" })).not.toBeInTheDocument();
    const add = screen.getByRole("button", { name: "添加项目内容或操作" });
    expect(add).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(add);
    await waitFor(() => expect(screen.getByRole("button", { name: "添加资料" })).toBeVisible());
    fireEvent.keyDown(document, { key: "Escape" });
    expect(add).toHaveAttribute("aria-expanded", "false");
    expect(add).toHaveFocus();
  });

  it("sends on Enter, keeps Shift+Enter for newlines and ignores IME confirmation", () => {
    const input = props(); render(<ProjectMessageComposer {...input} />);
    const textarea = screen.getByLabelText("继续修改项目");
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });
    fireEvent.compositionStart(textarea);
    fireEvent.keyDown(textarea, { key: "Enter" });
    fireEvent.compositionEnd(textarea);
    fireEvent.keyDown(textarea, { key: "Enter", isComposing: true });
    fireEvent.keyDown(textarea, { key: "Enter", keyCode: 229 });
    expect(input.onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(input.onSend).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "发送项目消息" })).toHaveAttribute("title", "Enter 发送，Shift+Enter 换行");
  });
  it.each([{ pending: true }, { blocked: true }, { value: "   " }, { routing: true }])("does not send on Enter when disabled: %o", overrides => {
    const input = props(overrides); render(<ProjectMessageComposer {...input} />);
    fireEvent.keyDown(screen.getByLabelText("继续修改项目"), { key: "Enter" });
    expect(input.onSend).not.toHaveBeenCalled();
  });

});

it("stops the current reply explicitly while preserving the next draft", () => {
  const input = props({ pending: true, value: "下一条草稿", onStop: vi.fn() });
  render(<ProjectMessageComposer {...input} />);
  fireEvent.click(screen.getByRole("button", { name: "停止本轮回复" }));
  expect(input.onStop).toHaveBeenCalledOnce(); expect(input.onSend).not.toHaveBeenCalled();
  expect(controlValue(screen.getByLabelText("继续修改项目"))).toBe("下一条草稿");
});

it.each(["stopped", "disconnected"] as const)("renders %s with an explicit recovery action instead of a failure alert", status => {
  const input = props({ status, failedMessage: "保留的问题", streamReply: "已有公开回复", error: "transport detail", onRetry: vi.fn() });
  render(<><PendingProjectReply composer={input} /><ProjectMessageComposer {...input} /></>);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.getByText("已有公开回复")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: status === "stopped" ? "继续这条消息" : "重新连接" }));
  expect(input.onRetry).toHaveBeenCalledOnce();
});
it("shows handoff progress and prevents a second stop while stopping", () => {
  const input = props({ pending: true, status: "stopping", pendingMessage: "运行中的问题", onStop: vi.fn() });
  render(<><PendingProjectReply composer={input} /><ProjectMessageComposer {...input} /></>);
  expect(screen.getByRole("status")).toHaveTextContent("正在停止本轮");
  expect(screen.getByRole("button", { name: "停止本轮回复" })).toBeDisabled();
});

it("shows waiting/started run status without extra waiting text once reply streams or fails", () => {
  const waiting = props({ pending: true, status: "replying", pendingMessage: "只有纯讨论", run: { startedAt: 1000, steps: [{ kind: "status", text: "请求已发送", at: 1000 }], tools: [] } });
  const { rerender } = render(<PendingProjectReply composer={waiting} />);
  expect(screen.getByText(/等待 Agent 响应/)).toBeVisible();
  expect(screen.queryByRole("status")).not.toBeInTheDocument();

  const started = props({ ...waiting, run: { startedAt: 1000, agentStarted: true, steps: [{ kind: "status", text: "请求已发送", at: 1000 }, { kind: "status", text: "Agent 开始处理本轮", at: 3000 }], tools: [] } });
  rerender(<PendingProjectReply composer={started} />);
  expect(screen.getByText(/Agent 已开始处理/)).toBeVisible();

  const streaming = props({ ...started, streamReply: "已经开始输出正文" });
  rerender(<PendingProjectReply composer={streaming} />);
  expect(screen.getByText("已经开始输出正文")).toBeVisible();
  expect(screen.queryByRole("status")).not.toBeInTheDocument();

  const failed = props({ status: "failed", failedMessage: "只有纯讨论", error: "连接超时", run: started.run, onRetry: vi.fn() });
  rerender(<PendingProjectReply composer={failed} />);
  expect(screen.getByRole("alert")).toHaveTextContent("连接超时");
  expect(screen.getByRole("button", { name: "重试这条消息" })).toBeVisible();
});

it("retains editable drafts but requires reconnecting before sending another message after connection loss", () => {
  const input = props({ status: "disconnected", failedMessage: "尚未确认终态的问题", value: "下一条草稿", onRetry: vi.fn() });
  render(<><PendingProjectReply composer={input} /><ProjectMessageComposer {...input} /></>);
  expect(screen.getByRole("button", { name: "发送项目消息" })).toBeDisabled();
  expect(screen.getByLabelText("继续修改项目")).toBeEnabled();
  fireEvent.keyDown(screen.getByLabelText("继续修改项目"), { key: "Enter" });
  expect(input.onSend).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "重新连接" })).toBeEnabled();
});

it("shows scroll-to-latest only when the reader scrolls away from the bottom", () => {
  function Harness() {
    const scroll = useConversationScroll("k1", "s1");
    return <div>
      <div data-testid="list" {...scroll.containerProps} />
      {scroll.showScrollLatest && <button type="button" onClick={scroll.scrollToLatest}>回到最新</button>}
    </div>;
  }
  render(<Harness />);
  const list = screen.getByTestId("list");
  Object.defineProperty(list, "scrollHeight", { value: 900, configurable: true });
  Object.defineProperty(list, "clientHeight", { value: 300, configurable: true });
  Object.defineProperty(list, "scrollTop", { value: 100, writable: true, configurable: true });
  expect(screen.queryByRole("button", { name: "回到最新" })).not.toBeInTheDocument();
  fireEvent.scroll(list);
  expect(screen.getByRole("button", { name: "回到最新" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "回到最新" }));
  expect(list.scrollTop).toBe(900);
  expect(screen.queryByRole("button", { name: "回到最新" })).not.toBeInTheDocument();
});
