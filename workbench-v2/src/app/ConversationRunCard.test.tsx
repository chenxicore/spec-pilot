import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ConversationRunCard } from "./ConversationRunCard";
import { applyConversationActivity, type ConversationRun } from "../../../src/domain/project/conversation-run";

describe("conversation file provenance", () => {
  it("displays duration bar, chronological files/tools, truncation and failures in run details", () => {
    render(<ConversationRunCard run={{
      startedAt: 1000,
      finishedAt: 139000,
      tools: [
        { name: "搜索样式", status: "failed", startedAt: 1200, finishedAt: 1400 },
        { name: "写入文件", status: "done", startedAt: 2000, finishedAt: 2600 },
      ],
      files: [
        { path: "/project/README.md", origin: "followup", status: "read", truncated: true, characters: 24000, readAt: 1500 },
        { path: "/project/missing.md", origin: "explicit", status: "failed", reason: "文件不存在", readAt: 1800 },
      ]
    }} />);
    expect(screen.getByText("用时 ·", { exact: false })).toHaveTextContent("2 分 18 秒");
    expect(screen.getByText("2 项未成功")).toBeVisible();
    fireEvent.click(screen.getByText("用时 ·", { exact: false }));
    const timeline = screen.getByLabelText("执行活动记录");
    expect(timeline).toHaveTextContent("读取 /project/README.md");
    expect(timeline).toHaveTextContent("续问重新读取 · 已读取节选 · 24000 字符");
    expect(timeline).toHaveTextContent("用户指定 · 文件不存在 · 失败");
    const items = Array.from(timeline.querySelectorAll("li")).map(node => node.textContent || "");
    expect(items[0]).toContain("搜索样式");
    expect(items[0]).toContain("失败");
    expect(items[1]).toContain("读取 /project/README.md");
    expect(items[2]).toContain("读取 /project/missing.md");
    expect(items[3]).toContain("写入文件");
  });

  it("renders skipped files neutrally without marking them as failures or uncompleted items", () => {
    render(<ConversationRunCard run={{
      startedAt: 1000,
      finishedAt: 39000,
      model: "gpt-6-astra",
      tools: [],
      files: [
        { path: "/repo/.specpilot/workspaces/p1/package.json", origin: "workspace", status: "skipped", reason: "敏感配置或凭据文件不自动加入对话", readAt: 2000 }
      ]
    }} />);
    expect(screen.getByText("用时 ·", { exact: false })).toHaveTextContent("38 秒");
    expect(screen.queryByText(/项未成功/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("用时 ·", { exact: false }));
    const timeline = screen.getByLabelText("执行活动记录");
    expect(timeline).toHaveTextContent("已跳过 /repo/.specpilot/workspaces/p1/package.json");
    expect(timeline).toHaveTextContent("项目工作区 · 敏感配置或凭据文件不自动加入对话");
    expect(timeline).not.toHaveTextContent("失败");
  });

  it("transitions collapsed status from waiting to started and appends chronological steps", () => {
    let run: ConversationRun = {
      startedAt: 1000,
      steps: [{ kind: "status", text: "请求已发送", at: 1000 }],
      tools: []
    };
    const { rerender } = render(<ConversationRunCard run={run} pending />);
    expect(screen.getByText(/等待 Agent 响应/)).toBeVisible();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();

    run = applyConversationActivity(run, { type: "step", kind: "status", text: "Agent 开始处理本轮", at: 4200, started: true });
    rerender(<ConversationRunCard run={run} pending />);
    expect(screen.getByText(/Agent 已开始处理/)).toBeVisible();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByText(/等待 Agent 响应/)).not.toBeInTheDocument();

    run = applyConversationActivity(run, { type: "progress", text: "正在梳理角色和权限", at: 6500 });
    run = applyConversationActivity(run, { type: "tool", name: "commandExecution", status: "done", at: 8100 });
    rerender(<ConversationRunCard run={run} pending />);
    fireEvent.click(screen.getByText(/Agent 已开始处理/));
    const items = Array.from(screen.getByLabelText("执行活动记录").querySelectorAll("li")).map(node => node.textContent || "");
    expect(items[0]).toContain("请求已发送");
    expect(items[1]).toContain("Agent 开始处理本轮");
    expect(items[1]).toContain("+3.2s");
    expect(items[2]).toContain("正在梳理角色和权限");
    expect(items[3]).toContain("执行命令");
    expect(items.join("\n")).not.toContain("commandExecution");
  });

  it("shows plain elapsed time for a legacy reply with only a model name", () => {
    render(<ConversationRunCard run={{ startedAt: 1000, finishedAt: 9000, tools: [], model: "gpt-6-astra" }} />);
    expect(screen.getByText(/用时 ·/)).toHaveTextContent("8 秒");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByText("gpt-6-astra")).not.toBeInTheDocument();
  });

  it("shows provider engine and model inside expandable execution details", () => {
    render(<ConversationRunCard run={{ startedAt: 1000, finishedAt: 9000, providerName: "Codex", model: "gpt-6-astra", tools: [{ name: "commandExecution", status: "done", startedAt: 1200, finishedAt: 1800 }] }} />);
    fireEvent.click(screen.getByText(/用时 ·/));
    expect(screen.getByText("Codex · gpt-6-astra")).toBeVisible();
  });
});
