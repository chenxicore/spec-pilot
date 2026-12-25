import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../../src/domain/project/types";
import { MessageComposer } from "./MessageComposer";
import { ProjectFileComposer } from "./ProjectFileComposer";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const skillsPayload = [
  { id: "interactive-prototype", name: "interactive-prototype", description: "阶段技能", source: "built-in", kind: "stage", editable: false, enabled: true },
  { id: "security-specialty-audit", name: "security-specialty-audit", description: "编码必用", source: "built-in", kind: "specialist", requiredForCoding: true, editable: false, enabled: true },
  { id: "design-brief", name: "design-brief", description: "设计摘要提取", source: "built-in", kind: "specialist", editable: false, enabled: true },
  { id: "frontend-design", name: "frontend-design", description: "沿用模板构建交互", source: "built-in", kind: "specialist", editable: false, enabled: true },
  ...Array.from({ length: 12 }, (_, index) => ({
    id: `custom-${String(index + 1).padStart(2, "0")}`,
    name: `custom-${String(index + 1).padStart(2, "0")}`,
    description: `自定义规则 ${index + 1}`,
    source: "user",
    kind: "specialist",
    editable: true,
    enabled: true,
  })),
];

function ControlledComposer({ onSubmit = vi.fn() }: { onSubmit?: () => void }) {
  const [value, setValue] = useState("");
  return <MessageComposer
    label="测试输入"
    inputLabel="项目需求输入"
    submitLabel="发送"
    placeholder="输入需求"
    value={value}
    onChange={setValue}
    onSubmit={onSubmit}
  />;
}

describe("MessageComposer skill picker and ProjectFileComposer template chip", () => {
  it("opens inline slash menu, searches all 14 enabled skills without dropping the 14th, and inserts on Enter", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/skills") return Response.json({ skills: skillsPayload });
      return Response.json({});
    }));
    const onSubmit = vi.fn();
    render(<ControlledComposer onSubmit={onSubmit} />);
    const input = screen.getByLabelText("项目需求输入") as HTMLTextAreaElement;

    fireEvent.change(input, { target: { value: "/", selectionStart: 1 } });
    const listbox = await screen.findByRole("listbox", { name: "选择本轮技能" });
    expect(listbox.querySelectorAll('[role="option"]')).toHaveLength(8);
    expect(screen.getByText(/已显示 8 \/ 共 14 项启用技能/)).toBeInTheDocument();

    fireEvent.change(input, { target: { value: "/custom-12", selectionStart: 10 } });
    const lateOption = await screen.findByRole("option", { name: /\/custom-12/ });
    expect(lateOption).toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(input.value).toBe("/custom-12 ");
  });

  it("opens full skill picker dialog from the plus popover and displays selected template in ProjectFileComposer", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/skills") return Response.json({ skills: skillsPayload });
      return Response.json({});
    }));
    function Wrapper() {
      const [value, setValue] = useState("");
      const project = {
        id: "p_braid", name: "Braid", type: "网站", summary: "Braid", materials: [], scope: [], missing: [],
        createdAt: "2026-11-28T00:00:00.000Z",
        selectedStarter: { id: "braid_starter", label: "Braid 官网样板" },
        analysis: { summary: "Braid", coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, projectKind: "website", projectType: "官网", source: { providerId: "codex", providerName: "Codex", createdAt: "2026-11-28T00:00:00.000Z" } },
      } as unknown as Project;
      return <ProjectFileComposer
        project={project}
        onProjectChange={vi.fn()}
        messageComposer={{
          value, onChange: setValue, busy: false, pending: false, error: "", onSend: vi.fn(),
        }}
      />;
    }

    render(<Wrapper />);
    expect(screen.getByText("已选模板 · Braid 官网样板")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "添加项目内容或操作" }));
    fireEvent.click(await screen.findByRole("button", { name: "使用技能" }));
    const search = await screen.findByLabelText("搜索技能");
    fireEvent.change(search, { target: { value: "沿用模板" } });
    fireEvent.click(await screen.findByRole("button", { name: /\/frontend-design/ }));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "选择本轮技能" })).not.toBeInTheDocument());
    expect((screen.getByLabelText("继续修改项目") as HTMLTextAreaElement).value).toBe("/frontend-design ");
  });
});
