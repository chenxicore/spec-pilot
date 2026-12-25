import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Deliverable, DeliverableComment } from "../../../src/domain/project/types";
import { DeliverableReviewPanel } from "./DeliverableArtifacts";
import * as api from "./api";

vi.mock("./api", async original => ({
  ...await original<typeof import("./api")>(),
  getDeliverableVersions: vi.fn(), getDeliverableComments: vi.fn(),
  addDeliverableComment: vi.fn(), requestDeliverableChanges: vi.fn(), compareDeliverableVersions: vi.fn(), restoreDeliverableVersion: vi.fn()
}));
const proposal: Deliverable = { id: "prd", version: 1, status: "draft", title: "项目方案", lines: ["# 项目方案"] };
const item: DeliverableComment = { id: "c1", deliverableId: "prd", version: 1, body: "补充分工", createdAt: "2026-11-24T00:00:00Z" };
const renderReview = async (overrides: Partial<Parameters<typeof DeliverableReviewPanel>[0]> = {}) => {
  const props = { projectId: "p", artifact: proposal, proposal: true, onActivityChanged: vi.fn(), onUpdated: vi.fn(), onApprove: vi.fn(), ...overrides };
  await act(async () => { render(<DeliverableReviewPanel {...props} />); });
  return props;
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getDeliverableVersions).mockResolvedValue({ versions: [proposal] });
  vi.mocked(api.getDeliverableComments).mockResolvedValue({ comments: [] });
});
describe("proposal version and review records", () => {
  it("retains saved feedback without a second composer", async () => {
    vi.mocked(api.getDeliverableComments).mockResolvedValue({ comments: [item] });
    await renderReview();
    expect(within(screen.getByRole("region", { name: "评审记录" })).getByText("补充分工")).toBeVisible();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "确认方案 v1" })).toBeNull();
  });
  it("opens a linked historical document read-only and compares exact lines only on request", async () => {
    const current: Deliverable = { ...proposal, lines: ["# 项目方案\n\n## 审批\n\n补充审批"], version: 2, status: "approved" };
    vi.mocked(api.getDeliverableVersions).mockResolvedValue({ versions: [current, proposal] });

    const onHistoryViewChange = vi.fn();
    await renderReview({ artifact: current, focusedVersion: 1, onHistoryViewChange });
    const records = await screen.findByRole("region", { name: "方案版本" });
    const history = await screen.findByRole("dialog", { name: "项目方案 · v1" });
    expect(within(history).getByRole("heading", { name: "项目方案" })).toBeVisible();
    expect(within(history).queryByText("补充审批")).toBeNull();
    fireEvent.click(within(history).getByRole("button", { name: /close|关闭/i }));
    expect(api.restoreDeliverableVersion).not.toHaveBeenCalled();
    expect(onHistoryViewChange).toHaveBeenCalledWith(true);
    expect(onHistoryViewChange).toHaveBeenLastCalledWith(false);
    fireEvent.click(within(records).getByRole("button", { name: "对比" }));
    const drawer = await screen.findByRole("dialog", { name: "版本对比" });
    expect(within(drawer).getByText("+补充审批")).toBeVisible();
    expect(within(drawer).getByText("v1 → v2")).toBeVisible();
    fireEvent.click(within(drawer).getByRole("button", { name: /close|关闭/i }));
    expect(within(records).getByRole("button", { name: "用此版作为当前版本" })).toBeEnabled();
  });
});
