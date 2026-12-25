import { Modal } from "antd";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Project, ProjectRevision } from "../../../src/domain/project/types";
import { NativeWorkspaceArtifacts } from "./NativeWorkspaceArtifacts";

const project = { id: "workspace-test" } as Project;
function revision(workspaceTurn: NonNullable<ProjectRevision["workspaceTurn"]>): ProjectRevision {
  return { id: "conversation_test", projectId: project.id, request: "检查", affectedDeliverables: [], createdAt: "2026-11-26T00:00:00Z", workspaceTurn };
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("shows command evidence for a turn without file changes", () => {
  const result = revision({ files: [], documents: [], previews: [], security: "passed", commands: { completed: 2, failed: 1 } });
  render(<NativeWorkspaceArtifacts project={project} revisions={[result]} busy={false} onProjectChange={vi.fn()} onRevisionChange={vi.fn()} />);
  expect(screen.getByText(/2 成功 · 1 失败/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "撤回本轮改动" })).toBeNull();
});

it("propagates the persisted rollback to the parent revision", async () => {
  const result = revision({ files: [{ path: "test.ts", type: "added", diff: "", binary: false }], documents: [], previews: [], security: "passed" });
  const reverted = { ...result, workspaceTurn: { ...result.workspaceTurn!, reverted: true } };
  const onRevisionChange = vi.fn();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ revision: reverted })));
  const confirm = vi.spyOn(Modal, "confirm");
  const props = { project, busy: false, onProjectChange: vi.fn(), onRevisionChange };
  const view = render(<NativeWorkspaceArtifacts {...props} revisions={[result]} />);
  fireEvent.click(screen.getByRole("button", { name: "撤回本轮改动" }));
  await waitFor(() => expect(confirm).toHaveBeenCalled());
  fireEvent.click(await screen.findByRole("button", { name: "撤回改动" }));
  await waitFor(() => expect(onRevisionChange).toHaveBeenCalledWith(reverted));
  view.rerender(<NativeWorkspaceArtifacts {...props} revisions={[reverted]} />);
  expect(screen.getByRole("button", { name: "已撤回" })).toBeDisabled();
});

it("opens an existing compiled entry from the native workspace without starting a server", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ available: true, entryPath: "dist/index.html" })));
  render(<NativeWorkspaceArtifacts project={{ ...project, nativeWorkspace: true }} revisions={[]} busy={false} onProjectChange={vi.fn()} onRevisionChange={vi.fn()} />);
  expect(await screen.findByRole("link", { name: "预览当前构建产物" })).toHaveAttribute("href", "/api/projects/workspace-test/workspace-preview/files/dist/index.html");
});
