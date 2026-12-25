import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MarkdownContent } from "./MarkdownContent";
import { DocumentBody, TextArtifact } from "./DeliverableArtifacts";

vi.mock("./api", async importOriginal => ({
  ...await importOriginal<typeof import("./api")>(),
  getDeliverableVersions: vi.fn(async () => ({ versions: [] })),
  getDeliverableComments: vi.fn(async () => ({ comments: [] }))
}));

describe("readable assistant replies and documents", () => {
  it("renders tables, lists and code as content instead of raw syntax", () => {
    render(<MarkdownContent text={'## 推荐方案\n\n**采用三个角色**\n\n| 角色 | 输出 |\n| --- | --- |\n| 审查 | 问题清单 |\n\n- 先审查\n- 再修改\n\n```json\n{"role":"writer"}\n```'} />);
    expect(screen.getByRole("heading", { name: "推荐方案" })).toBeInTheDocument();
    expect(screen.getByRole("table")).toHaveTextContent("问题清单");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText('{"role":"writer"}').tagName).toBe("CODE");
  });
  it("does not execute raw HTML, load external images, or turn dangerous URLs into links", () => {
    const { container } = render(<MarkdownContent text={'<script>alert(1)</script>\n\n<img src="https://example.com/track">\n\n![外部图片](https://example.com/track)\n\n[危险](javascript:alert%281%29)\n\n[正常](https://example.com/docs)'} />);
    expect(container.querySelector("script,img")).toBeNull();
    expect(screen.getByText("危险").tagName).toBe("SPAN");
    expect(screen.getByRole("link", { name: "正常" })).toHaveAttribute("rel", "noopener noreferrer");
  });
  it("renders a free-form proposal as Markdown, including tables split across source lines", () => {
    const { container } = render(<DocumentBody id="prd" lines={["### 如何交接", "", "| 谁 | 输入 |", "| --- | --- |", "| 审阅人 | 草稿 |", "", "- 选择草稿", "- 提交结果"]} />);
    expect(screen.getByRole("heading", { name: "如何交接" })).toBeInTheDocument();
    expect(screen.getByRole("table")).toHaveTextContent("审阅人");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(container.querySelector(".legacy-document-notice, .text-lines")).toBeNull();
  });

  it("edits an original bracketed proposal as Markdown and preserves blank lines and indentation on save", async () => {
    const save = vi.fn();
    await act(async () => { render(<TextArtifact projectId="proposal-test" proposal title="项目方案" artifact={{ id: "prd", version: 1, title: "初稿", lines: ["【核心选择】先进行预览。", "【执行步骤】确认后应用。"] }} onSave={save} onActivityChanged={vi.fn()} onApprove={vi.fn()} onUpdated={vi.fn()} />); });
    const title = screen.getByRole("heading", { level: 1, name: "初稿" });
    expect(title.closest("header")).toHaveTextContent("v1 · 草案");
    expect(screen.getByRole("heading", { name: "核心选择" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "编辑内容" }));
    const editor = screen.getByRole("textbox", { name: "交付物内容" });
    expect(editor).toHaveValue("### 核心选择\n\n先进行预览。\n\n### 执行步骤\n\n确认后应用。");
    const markdown = "### 操作\n\n- 预览\n  - 核对差异\n\n```txt\n    保留缩进\n```";
    fireEvent.change(editor, { target: { value: markdown } });
    fireEvent.click(screen.getByRole("button", { name: "保存新版本" }));
    expect(save).toHaveBeenCalledWith({ title: "初稿", lines: [markdown] });
  });

  it("downloads the displayed file version even when another version is focused for comparison", async () => {
    const artifact = { id: "prd" as const, version: 4, title: "项目方案", lines: ["# 项目方案\n\n这是第四版的方案正文。"],
      markdownFile: { kind: "proposal" as const, fileName: "项目方案-v4.md", sha256: "a".repeat(64) } };
    await act(async () => { render(<TextArtifact projectId="p 1" title="需求说明" artifact={artifact} focusedVersion={2}
      onSave={vi.fn()} onActivityChanged={vi.fn()} onApprove={vi.fn()} onUpdated={vi.fn()} />); });
    const titles = screen.getAllByRole("heading", { name: "项目方案", level: 1 });
    expect(titles).toHaveLength(1);
    expect(titles[0].closest("header")).toContainElement(screen.getByRole("button", { name: "编辑内容" }));
    expect(screen.getByText("这是第四版的方案正文。")).toBeVisible();
    const download = screen.getByRole("link", { name: "下载 .md" });
    expect(download).toHaveAttribute("href", "/api/projects/p%201/deliverables/prd/markdown?version=4");
    expect(download).toHaveAttribute("download", "项目方案-v4.md");
  });

  it.each([["prd", "需求说明"], ["technical", "技术方案"], ["plan", "开发计划"]] as const)(
    "reads, downloads and edits the detailed %s document as one Markdown file", async (id, title) => {
      const save = vi.fn();
      const body = "# " + title + "\n\n## 试跑\n\n| 输入 | 结果 |\n| --- | --- |\n| 草稿 | 已审阅 |\n\n- 提交\n  - 记录结果";
      await act(async () => { render(<TextArtifact projectId="p 1" title={title}
        artifact={{ id, version: 3, title, lines: [body], restoredFromVersion: 1 }}
        onActivityChanged={vi.fn()} onApprove={vi.fn()} onUpdated={vi.fn()} onSave={save} />); });
      const heading = screen.getByRole("heading", { name: title, level: 1 });
      expect(heading.closest("header")).toHaveTextContent("v3 · 恢复自 v1 · 草案");
      expect(screen.getByRole("table")).toHaveTextContent("已审阅");
      expect(screen.getAllByRole("listitem")).toHaveLength(2);
      const file = screen.getByRole("link", { name: "下载 .md" });
      expect(file).toHaveAttribute("href", `/api/projects/p%201/deliverables/${id}/markdown?version=3`);
      expect(file).toHaveAttribute("download", `${title}-v3.md`);
      expect(screen.queryByRole("region", { name: "方案评审" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "编辑内容" }));
      const editor = screen.getByRole("textbox", { name: "交付物内容" });
      const updated = body + "\n\n```txt\n    保留缩进\n```";
      expect(editor).toHaveValue(body);
      fireEvent.change(editor, { target: { value: updated } });
      fireEvent.click(screen.getByRole("button", { name: "保存新版本" }));
      expect(save).toHaveBeenCalledWith({ title, lines: [updated] });
    }
  );

  it("preserves a multiline document contract without numbered paragraph cards", () => {
    const { container } = render(<DocumentBody id="technical" lines={['【接口与数据】建议契约：\n\n```json\n{"state":"review"}\n```\n\n| 输入 | 输出 |\n| --- | --- |\n| 候选正文 | 审查问题 |']} />);
    expect(screen.getByRole("heading", { name: "接口与数据" })).toBeInTheDocument();
    expect(screen.getByRole("table")).toHaveTextContent("候选正文");
    expect(container.querySelector(".text-lines")).toBeNull();
  });
});
