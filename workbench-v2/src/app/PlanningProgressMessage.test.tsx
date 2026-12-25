import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { PlanningRun } from "../../../src/domain/project/planning-progress";
import { PlanningProgressMessage } from "./PlanningProgressMessage";

it("reports real planning stages and elapsed time, and only discloses meaningful details", () => {
  vi.useFakeTimers();
  try {
    const run: PlanningRun = { id: "first", projectId: "project", status: "running", stage: "preparing", startedAt: Date.now(), details: [] };
    const retry = vi.fn();
    const { rerender, unmount } = render(<PlanningProgressMessage run={run} onRetry={retry} />);
    const message = screen.getByRole("article", { name: "方案生成进度" });
    const view = within(message);
    expect(view.getByText("正在准备方案")).toBeVisible();
    expect(view.queryByText("初步方案")).toBeNull();
    expect(view.queryByText("查看生成细节")).toBeNull();
    act(() => { vi.advanceTimersByTime(4000); });
    expect(message).toHaveTextContent("已用 4 秒");

    const started: PlanningRun = { ...run, stage: "writing", details: ["Agent 已开始处理方案请求"] };
    rerender(<PlanningProgressMessage run={started} onRetry={retry} />);
    expect(view.getByText("正在撰写方案")).toBeVisible();
    expect(view.queryByText("查看生成细节")).toBeNull();

    const writing: PlanningRun = { ...started, preview: "先完成报表导出。", details: [...started.details, "已读取 2 份参考资料", "模型连接中断，正在重连"] };
    rerender(<PlanningProgressMessage run={writing} onRetry={retry} />);
    expect(view.getByText("正在撰写方案")).toBeVisible();
    expect(message).toHaveTextContent("初步方案");
    expect(message).toHaveTextContent("先完成报表导出。");
    fireEvent.click(view.getByText("查看生成细节"));
    expect(view.getByText("已读取 2 份参考资料")).toBeVisible();
    expect(view.getByText("模型连接中断，正在重连")).toBeVisible();
    expect(view.queryByText("Agent 已开始处理方案请求")).toBeNull();
    rerender(<PlanningProgressMessage run={{ ...writing, status: "failed", finishedAt: run.startedAt + 6000, error: "生成服务超时" }} onRetry={retry} />);
    act(() => { vi.advanceTimersByTime(10000); });
    expect(message).toHaveTextContent("已用 6 秒");
    expect(view.getByRole("alert")).toHaveTextContent("生成服务超时");
    expect(view.queryByText("初步方案")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "重试生成" }));
    expect(retry).toHaveBeenCalledTimes(1);
    rerender(<PlanningProgressMessage directDraft run={{ ...run, status: "failed", error: "方案未通过完整性或质量检查，可重新生成。" }} onRetry={retry} />);
    expect(view.getByRole("alert")).toHaveTextContent("本次未保存方案");
    unmount();
  } finally {
    vi.useRealTimers();
  }
});
