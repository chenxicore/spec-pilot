import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ComposerToolAction } from "./ComposerToolDialog";

describe("composer tool dialogs", () => {
  it("keeps tool inputs outside the message form and stops submit bubbling", async () => {
    const send = vi.fn();
    render(<form aria-label="项目消息" onSubmit={send}><ComposerToolAction title="使用已有资源"><form aria-label="资源搜索"><input aria-label="搜索资源" /></form></ComposerToolAction></form>);
    expect(screen.queryByLabelText("搜索资源")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "使用已有资源" }));
    const dialog = screen.getByRole("dialog", { name: "使用已有资源" });
    expect(screen.getByRole("form", { name: "项目消息" })).not.toContainElement(dialog);
    expect(screen.getByLabelText("搜索资源").closest('form')).not.toBe(screen.getByRole("form", { name: "项目消息" }));
    fireEvent.submit(screen.getByRole("form", { name: "资源搜索" }));
    expect(send).not.toHaveBeenCalled();
    fireEvent.keyDown(dialog, { key: "Escape", keyCode: 27 });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});
