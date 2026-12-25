import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TaskPackageArtifact } from "./DeliverableArtifacts";
import type { Deliverable } from "../../../src/domain/project/types";

vi.mock("./api", async importOriginal => ({ ...await importOriginal<typeof import("./api")>(), getDeliverableVersions: vi.fn(async () => ({ versions: [] })), getDeliverableComments: vi.fn(async () => ({ comments: [] })) }));

const line = "T01 存储｜上下文：读取公共接口｜验收：数据重启后保持｜验证：pnpm test｜回滚：恢复原数据副本";
function artifact(stale = false): Deliverable {
  return { id: "task", title: "存储任务", lines: [stale ? line.replace("数据重启", "备份恢复后重启") : line], status: "approved", version: 2, acceptancePlan: { sources: [{ id: "scope-1", label: "真实存储", origin: "scope", required: true }], assignments: [{ sourceId: "scope-1", prototypeRequirementIds: [], prototypeExclusionReason: "纯库项目以模块调用和存储测试验收", implementation: [{ taskId: "T01", evidenceKinds: ["test", "database"] }] }], prototypeRequirements: [], journeyRequirementIds: [], taskBindings: [{ taskId: "T01", criterion: line }] } };
}
function props() { return { projectId: "owned", onActivityChanged: vi.fn(), onSave: vi.fn(), onApprove: vi.fn(), onUpdated: vi.fn(), onCreateTasks: vi.fn(), onRebuild: vi.fn() }; }

describe("task ownership recovery UI", () => {
  it("shows the bounded rebuild action and blocks stale task launch", async () => {
    const callbacks = props(); render(<TaskPackageArtifact {...callbacks} artifact={artifact(true)} hasUi={false} />);
    await waitFor(() => expect(screen.getByText("任务内容已变化，需要重新确认验收归属")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "创建真实任务" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "重新规划任务包" }));
    expect(callbacks.onRebuild).toHaveBeenCalledTimes(1); expect(callbacks.onCreateTasks).not.toHaveBeenCalled();
    expect(screen.queryByRole("combobox", { name: "目标前端技术栈" })).not.toBeInTheDocument();
  });
  it("launches a headless task as auto, without inviting a frontend target or claiming missing prototype", async () => {
    const callbacks = props(); render(<TaskPackageArtifact {...callbacks} artifact={{ ...artifact(), implementationTarget: "html" }} hasUi={false} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "创建真实任务" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "创建真实任务" }));
    expect(callbacks.onCreateTasks).toHaveBeenCalledWith("auto");
    expect(screen.getByText(/无需页面原型/)).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "目标前端技术栈" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重新规划任务包" })).not.toBeInTheDocument();
  });
  it("prevents repeated rebuild and launch while work is already in progress", async () => {
    render(<TaskPackageArtifact {...props()} artifact={artifact(true)} hasUi={false} isBusy />);
    await waitFor(() => expect(screen.getByRole("button", { name: "重新规划任务包" })).toBeDisabled());
    expect(screen.getByRole("button", { name: "创建真实任务" })).toBeDisabled();
  });
});
