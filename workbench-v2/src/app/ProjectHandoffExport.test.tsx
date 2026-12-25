import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ProjectHandoffExport } from "./ProjectHandoffExport";

describe("project handoff export", () => {
  it("reveals three purpose-labeled links with their existing encoded download routes", async () => {
    render(<nav><ProjectHandoffExport projectId="项目 / 1" /></nav>);
    const trigger = screen.getByRole("button", { name: "导出项目" });
    expect(trigger).toHaveTextContent("导出");
    expect(screen.queryByRole("link")).not.toBeInTheDocument();

    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "导出交付包" });
    const formats = [
      { use: "继续编辑 Markdown", query: "markdown" },
      { use: "离线阅读 HTML", query: "html" },
      { use: "程序读取 JSON", query: "json" },
    ];
    expect(within(dialog).getAllByRole("link")).toHaveLength(formats.length);
    for (const { use, query } of formats) {
      const link = within(dialog).getByRole("link", { name: use });
      expect(link).toHaveAttribute("download");
      expect(link).toHaveAttribute("href", `/api/projects/${encodeURIComponent("项目 / 1")}/export?format=${query}`);
    }
    await waitFor(() => expect(within(dialog).getByRole("link", { name: "继续编辑 Markdown" })).toHaveFocus());
    expect(within(dialog).getByRole("link", { name: "离线阅读 HTML" })).toHaveAccessibleDescription(/不是可运行原型/);
    expect(within(dialog).getByRole("link", { name: "程序读取 JSON" })).toHaveAccessibleDescription(/不是项目备份/);

    fireEvent.keyDown(dialog, { key: "Escape", keyCode: 27 });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("restores focus when using the close button or choosing a file", async () => {
    render(<ProjectHandoffExport projectId="p1" />);
    const trigger = screen.getByRole("button", { name: "导出项目" });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: "关闭导出交付包" }));
    await waitFor(() => expect(trigger).toHaveFocus());
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    fireEvent.click(trigger);
    const link = screen.getByRole("link", { name: "离线阅读 HTML" });
    link.addEventListener("click", (event) => event.preventDefault(), { once: true });
    fireEvent.click(link);
    await waitFor(() => expect(trigger).toHaveFocus());
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});
