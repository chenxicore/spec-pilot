import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Project, ProjectRevision } from "../../../src/domain/project/types";
import { WorkspaceDeliveryActions } from "./WorkspaceDeliveryActions";
const project = { id: "p", memory: { version: 3 }, workspaceAcceptance: { version: 2, scenarios: [{
  name: "保存后保留", path: "index.html", steps: [{ action: "reload" }, { action: "text", selector: "#record", value: "已保存" }]
}] } } as Project;
const revision = { id: "conversation_selected", projectId: "p", request: "生成", affectedDeliverables: [], createdAt: "2026-12-03", workspaceTurn: { files: [], documents: [], previews: [{ path: "index.html", status: "passed", detail: "" }], security: "passed" } } as ProjectRevision;
afterEach(() => { vi.unstubAllGlobals(); });
it("queues the selected artifact with explicit criteria, paths and decision version without starting execution", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ draft: { kind: "task", title: "起草目标", criteria: ["起草标准"], allowedPaths: ["index.html"] }, memoryVersion: 3, acceptanceVersion: 2 }))
    .mockResolvedValueOnce(Response.json({ taskId: "task-a", title: "接通数据库" })); vi.stubGlobal("fetch", fetch);
  const onOpenTasks = vi.fn();
  render(<WorkspaceDeliveryActions project={project} revision={revision} path="index.html" busy={false} onProjectChange={vi.fn()} onRevisionChange={vi.fn()} onOpenTasks={onOpenTasks} />);
  fireEvent.click(screen.getByRole("button", { name: "交接为开发任务" }));
  await waitFor(() => expect(screen.getByLabelText("要实现什么")).toHaveValue("起草目标"));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][0]).toMatch(/\/delivery-draft$/);
  fireEvent.change(screen.getByLabelText("要实现什么"), { target: { value: "接通数据库" } });
  fireEvent.change(screen.getByLabelText("验收标准（每行一条）"), { target: { value: "刷新后保留\n空输入不保存" } });
  fireEvent.change(screen.getByLabelText("允许修改的相对路径（每行一个文件或目录）"), { target: { value: "src\ntests" } });
  fireEvent.click(screen.getByRole("button", { name: "创建任务" }));
  await screen.findByText("已创建任务：接通数据库");
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1][0]).toBe("/api/projects/p/conversation/runs/selected/task");
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ path: "index.html", title: "接通数据库", criteria: ["刷新后保留", "空输入不保存"], allowedPaths: ["src", "tests"], memoryVersion: 3 });
  fireEvent.click(screen.getByRole("button", { name: "查看任务" }));
  expect(onOpenTasks).toHaveBeenCalledWith("task-a");
});
it("submits confirmed steps for the displayed version and keeps failed business checks visible", async () => {
  const updated = { ...revision, workspaceTurn: { ...revision.workspaceTurn!, acceptance: { version: 3, checkedAt: "", status: "failed", results: [{ name: "保存后保留", path: "index.html", viewport: "mobile", status: "failed", detail: "第 2 步操作或断言未通过" }] } } };
  const fetch = vi.fn().mockResolvedValue(Response.json({ project, revision: updated })); vi.stubGlobal("fetch", fetch);
  const onRevisionChange = vi.fn();
  const props = { project, revision, path: "index.html", busy: false, onProjectChange: vi.fn(), onRevisionChange };
  const view = render(<WorkspaceDeliveryActions {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "业务验收" }));
  fireEvent.click(await screen.findByRole("button", { name: "保存并验收" }));
  await waitFor(() => expect(onRevisionChange).toHaveBeenCalledWith(updated));
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ version: 2, scenarios: project.workspaceAcceptance!.scenarios });
  view.rerender(<WorkspaceDeliveryActions {...props} project={{ ...project, workspaceAcceptance: { ...project.workspaceAcceptance!, version: 3 } }} revision={updated as ProjectRevision} />);
  expect(screen.getByText("业务验收 · 未通过")).toBeVisible();
  expect(screen.getByText(/第 2 步操作或断言未通过/)).toBeVisible();
});

it("prefills an Agent acceptance draft without saving, and keeps selectors under advanced editing", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ draft: { kind: "acceptance", scenarios: project.workspaceAcceptance!.scenarios }, memoryVersion: 3, acceptanceVersion: 0 }));
  vi.stubGlobal("fetch", fetch);
  render(<WorkspaceDeliveryActions project={{ ...project, workspaceAcceptance: undefined }} revision={revision} path="index.html" busy={false} onProjectChange={vi.fn()} onRevisionChange={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "业务验收" }));
  await waitFor(() => expect(screen.getByLabelText("验收目标")).toHaveValue("保存后保留"));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText("元素定位")).not.toBeVisible();
  expect(screen.getByLabelText("验收步骤摘要")).toHaveTextContent("刷新页面");
  expect(screen.getByLabelText("验收步骤摘要")).toHaveTextContent("已保存");
});
