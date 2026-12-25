import { changeControl, controlValue } from "../test/controls";
import { act, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { Project } from "../../../src/domain/project/types";
import * as api from "./api";
import { ProjectsPageV2 } from "./SettingsAndProjectsPages";

const projects: Project[] = ["医疗设备官网", "Engine SDK"].map((name, index) => ({
  id: `project_${index}`, name, type: "测试项目", summary: "医疗项目相关参考资料",
  scope: [], missing: [], materials: [], createdAt: "2026-10-30T00:00:00.000Z",
  analysis: { projectKind: "other", projectType: "测试项目", summary: "", coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, source: { providerId: "test", providerName: "测试", createdAt: "2026-10-30T00:00:00.000Z" } },
}));

beforeEach(() => {
  vi.restoreAllMocks();
  window.sessionStorage.clear();
  vi.spyOn(api, "listProjects").mockResolvedValue({ projects });
});

function library(onOpen = vi.fn()) {
  return <ProjectsPageV2 onOpen={onOpen} onProjectChange={vi.fn()} onProjectDelete={vi.fn()} />;
}

function menuKey(target: HTMLElement, key: string, code: number) {
  const event = createEvent.keyDown(target, { key, keyCode: code });
  Object.defineProperty(event, "which", { value: code });
  fireEvent(target, event);
}

it("filters by project name only, trims whitespace, ignores case and opens the matching project", async () => {
  const onOpen = vi.fn();
  render(library(onOpen));
  await screen.findByRole("button", { name: "继续开发 Engine SDK" });
  changeControl(screen.getByLabelText("搜索项目名称"), { target: { value: "医疗" } });
  expect(screen.getByRole("button", { name: "继续开发 医疗设备官网" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "继续开发 Engine SDK" })).not.toBeInTheDocument();
  expect(screen.getByText("1 / 2 个项目")).toBeInTheDocument();
  changeControl(screen.getByLabelText("搜索项目名称"), { target: { value: "  sDk  " } });
  expect(screen.queryByRole("button", { name: "继续开发 医疗设备官网" })).not.toBeInTheDocument();
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "更多操作 Engine SDK" }));
  expect(screen.getByRole("menuitem", { name: "重命名 Engine SDK" })).toBeInTheDocument();
  expect(screen.getByRole("menuitem", { name: "删除 Engine SDK" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "备份 Engine SDK" })).toHaveAttribute("href", "/api/projects/project_1/backup");
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "继续开发 Engine SDK" }));
  expect(onOpen).toHaveBeenCalledWith(projects[1]);
  expect(api.listProjects).toHaveBeenCalledTimes(1);
});

it("shows a no-match state and restores every project with clear or Escape", async () => {
  render(library());
  await screen.findByRole("button", { name: "继续开发 Engine SDK" });
  const search = screen.getByLabelText("搜索项目名称");
  changeControl(search, { target: { value: "不存在" } });
  expect(screen.getByRole("status")).toHaveTextContent("没有找到匹配的项目");
  expect(screen.getByText("0 / 2 个项目")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "清空项目搜索" }));
  expect(search).toHaveFocus();
  expect(screen.getAllByRole("button", { name: /^继续开发 / })).toHaveLength(2);
  changeControl(search, { target: { value: "  " } });
  expect(screen.getAllByRole("button", { name: /^继续开发 / })).toHaveLength(2);
  changeControl(search, { target: { value: "SDK" } });
  fireEvent.keyDown(search, { key: "Escape" });
  expect(controlValue(search)).toBe("");
  expect(screen.getByText("2 个项目")).toBeInTheDocument();
});

it("restores the search when returning to the library", async () => {
  const first = render(library());
  await screen.findByRole("button", { name: "继续开发 Engine SDK" });
  changeControl(screen.getByLabelText("搜索项目名称"), { target: { value: "SDK" } });
  first.unmount();
  render(library());
  expect(controlValue(screen.getByLabelText("搜索项目名称"))).toBe("SDK");
  await screen.findByRole("button", { name: "继续开发 Engine SDK" });
  expect(screen.queryByRole("button", { name: "继续开发 医疗设备官网" })).not.toBeInTheDocument();
});

it("does not show an empty-search result while project data is loading", async () => {
  let resolve!: (value: { projects: Project[] }) => void;
  vi.mocked(api.listProjects).mockReturnValue(new Promise((done) => { resolve = done; }));
  render(library());
  changeControl(screen.getByLabelText("搜索项目名称"), { target: { value: "SDK" } });
  expect(screen.getByText("读取中")).toBeInTheDocument();
  expect(screen.getByRole("status", { name: "正在读取项目" })).toBeInTheDocument();
  expect(document.querySelectorAll(".project-skeleton-row")).toHaveLength(4);
  expect(screen.queryByText(/没有找到匹配/)).not.toBeInTheDocument();
  await act(async () => { resolve({ projects }); });
  await waitFor(() => expect(screen.getByText("1 / 2 个项目")).toBeInTheDocument());
  expect(screen.queryByRole("status", { name: "正在读取项目" })).not.toBeInTheDocument();
});

it("keeps only name, summary and date in the project row", async () => {
  render(library());
  const row = await screen.findByRole("button", { name: "继续开发 Engine SDK" });
  expect(row).toHaveTextContent("Engine SDK");
  expect(row).toHaveTextContent(projects[1].summary);
  expect(row.querySelector("time")).toHaveAttribute("datetime", projects[1].createdAt);
  expect(row).not.toHaveTextContent("继续开发");
  expect(row).not.toHaveTextContent("测试项目");
  expect(row).not.toHaveTextContent("工作区待创建");
  expect(row).not.toHaveTextContent("项目资料");
});

it("supports menu keyboard navigation, Escape and outside dismissal without opening the project", async () => {
  const onOpen = vi.fn();
  render(library(onOpen));
  const trigger = await screen.findByRole("button", { name: "更多操作 Engine SDK" });
  fireEvent.keyDown(trigger, { key: "ArrowDown", which: 40 });
  const menu = await screen.findByRole("menu", { name: "Engine SDK项目操作" });
  const backup = within(menu).getByRole("menuitem", { name: "备份 Engine SDK" });
  const rename = within(menu).getByRole("menuitem", { name: "重命名 Engine SDK" });
  const remove = within(menu).getByRole("menuitem", { name: "删除 Engine SDK" });
  // rc-menu checks geometry before focusing an item. jsdom has no layout.
  for (const item of [backup, rename, remove]) {
    item.getBoundingClientRect = () => new DOMRect(0, 0, 180, 32);
  }
  await waitFor(() => expect(backup).toHaveFocus());
  menuKey(backup, "ArrowDown", 40);
  await waitFor(() => expect(rename).toHaveFocus());
  menuKey(rename, "End", 35);
  await waitFor(() => expect(remove).toHaveFocus());
  fireEvent.keyDown(remove, { key: "Escape", keyCode: 27 });
  await waitFor(() => expect(menu).not.toBeVisible());
  expect(trigger).toHaveFocus();
  fireEvent.click(trigger);
  await waitFor(() => expect(menu).toBeVisible());
  fireEvent.mouseDown(screen.getByLabelText("搜索项目名称"));
  await waitFor(() => expect(menu).not.toBeVisible());
  fireEvent.click(trigger);
  const otherTrigger = screen.getByRole("button", { name: "更多操作 医疗设备官网" });
  fireEvent.click(otherTrigger);
  const otherMenu = await screen.findByRole("menu", { name: "医疗设备官网项目操作" });
  await waitFor(() => expect(menu).not.toBeVisible());
  fireEvent.mouseDown(screen.getByLabelText("搜索项目名称"));
  await waitFor(() => expect(otherMenu).not.toBeVisible());
  expect(onOpen).not.toHaveBeenCalled();
});

it("retries failed loading without losing the search or showing a false empty state", async () => {
  vi.mocked(api.listProjects).mockRejectedValueOnce(new Error("连接已中断"));
  render(library());
  changeControl(screen.getByLabelText("搜索项目名称"), { target: { value: "sdk" } });
  expect(await screen.findByRole("alert")).toHaveTextContent("连接已中断");
  expect(screen.queryByText(/还没有已保存项目/)).not.toBeInTheDocument();
  expect(screen.queryByText(/没有找到匹配/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "重新加载项目" }));
  await screen.findByRole("button", { name: "继续开发 Engine SDK" });
  expect(controlValue(screen.getByLabelText("搜索项目名称"))).toBe("sdk");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.getByText("1 / 2 个项目")).toBeInTheDocument();
  expect(api.listProjects).toHaveBeenCalledTimes(2);
});

it("turns a read timeout into a retryable error and cancels reads on unmount", async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(api.listProjects).mockImplementation((signal) => new Promise((_, reject) => {
      signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    }));
    const view = render(library());
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
    expect(screen.getByRole("alert")).toHaveTextContent("项目读取超时");
    fireEvent.click(screen.getByRole("button", { name: "重新加载项目" }));
    const signal = vi.mocked(api.listProjects).mock.calls.at(-1)![0]!;
    expect(signal.aborted).toBe(false);
    await act(async () => { view.unmount(); });
    expect(signal.aborted).toBe(true);
  } finally { vi.useRealTimers(); }
});

it("displays progressSummary next to the timestamp when provided", async () => {
  vi.mocked(api.listProjects).mockResolvedValueOnce({
    projects: [{ ...projects[0], progressSummary: "项目方案 v3 · 待审阅" }, projects[1]],
  });
  render(library());
  const first = await screen.findByRole("button", { name: "继续开发 医疗设备官网" });
  expect(first).toHaveTextContent("项目方案 v3 · 待审阅");
  const second = screen.getByRole("button", { name: "继续开发 Engine SDK" });
  expect(second.querySelector(".saved-project-progress")).toBeNull();
});
