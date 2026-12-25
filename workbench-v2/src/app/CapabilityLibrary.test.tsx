import { changeControl, controlValue } from "../test/controls";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CapabilityLibrary } from "./CapabilityLibrary";
import { createWorkflowSkill, getMcpServers, getWorkflowSkill, getWorkflowSkills } from "./api";
import type { McpServerConfig } from "../../../src/domain/project/types";

vi.mock("./api", () => ({
  getMcpServers: vi.fn(),
  getWorkflowSkills: vi.fn(),
  getWorkflowSkill: vi.fn(),
  createWorkflowSkill: vi.fn(),
  updateWorkflowSkill: vi.fn(),
  cloneWorkflowSkill: vi.fn(),
  deleteWorkflowSkill: vi.fn(),
  setWorkflowSkillEnabled: vi.fn(),
  saveMcpServers: vi.fn(),
  testMcpServer: vi.fn()
}));

describe("CapabilityLibrary modes", () => {
  beforeEach(() => {
    vi.mocked(getWorkflowSkills).mockResolvedValue({ skills: [] });
    vi.mocked(getMcpServers).mockResolvedValue({ servers: [] });
  });

  it("keeps MCP out of the skills and design view", async () => {
    render(<CapabilityLibrary initialTab="skills" mode="skills" />);
    expect(await screen.findByText("技能库")).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "MCP 服务" })).not.toBeInTheDocument();
  });

  it("opens MCP directly in the integrations view", async () => {
    render(<CapabilityLibrary initialTab="mcp" mode="mcp" />);
    expect(await screen.findByText("MCP 服务")).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "技能" })).not.toBeInTheDocument();
  });

  it("shows the required coding policy as read-only without an enable switch", async () => {
    const skill = { id: "security-specialty-audit", name: "安全编码", version: 1, source: "built-in" as const, description: "安全规则", editable: false, kind: "specialist" as const, requiredForCoding: true };
    vi.mocked(getWorkflowSkills).mockResolvedValue({ skills: [skill] });
    vi.mocked(getWorkflowSkill).mockResolvedValue({ ...skill, body: "逐请求鉴权", references: [] });
    render(<CapabilityLibrary mode="skills" />);
    expect(await screen.findByText("编码时必用")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /安全编码 安全规则/ }));
    expect(await screen.findByDisplayValue("逐请求鉴权")).toHaveAttribute("readonly");
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.queryByText(/本技能暂不自动加载/)).not.toBeInTheDocument();
  });

  it("keeps built-in specialist skills always enabled without a toggle while letting users toggle custom skills", async () => {
    const builtIn = { id: "frontend-design", name: "frontend-design", version: 1, source: "built-in" as const, description: "界面规范", editable: false, kind: "specialist" as const, enabled: true };
    const custom = { id: "team-rule", name: "team-rule", version: 1, source: "user" as const, description: "团队规则", editable: true, kind: "specialist" as const, enabled: true };
    vi.mocked(getWorkflowSkills).mockResolvedValue({ skills: [builtIn, custom] });
    render(<CapabilityLibrary mode="skills" />);
    expect(await screen.findByText("核心能力")).toBeVisible();
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    expect(screen.getByRole("checkbox")).toBeChecked();
  });

  it("saves explicit applicability through the existing skill editor", async () => {
    vi.mocked(createWorkflowSkill).mockResolvedValue({ id: "engine", name: "engine", description: "Engine contracts", version: 1, source: "user", editable: true, body: "Verify exports", references: [], kind: "specialist", applicability: { stages: ["implementation"], capabilities: ["library"] } });
    render(<CapabilityLibrary mode="skills" />);
    fireEvent.click(await screen.findByRole("button", { name: "新建技能" }));
    changeControl(screen.getByLabelText("名称"), { target: { value: "engine" } });
    changeControl(screen.getByLabelText("SKILL.md 正文"), { target: { value: "Verify exports" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "引擎 / SDK" }));
    fireEvent.click(screen.getByRole("button", { name: "保存技能" }));
    await waitFor(() => expect(createWorkflowSkill).toHaveBeenCalledWith(expect.objectContaining({ name: "engine", applicability: { stages: ["implementation"], capabilities: ["library"] } })));
  });

  it("retains legacy skill text while asking for applicability before automatic loading", async () => {
    const skill = { id: "legacy", name: "legacy", description: "Old skill", version: 1, source: "user" as const, editable: true, kind: "specialist" as const };
    vi.mocked(getWorkflowSkills).mockResolvedValue({ skills: [skill] });
    vi.mocked(getWorkflowSkill).mockResolvedValue({ ...skill, body: "Keep old content", references: [] });
    render(<CapabilityLibrary mode="skills" />);
    fireEvent.click(await screen.findByRole("button", { name: /legacy Old skill/ }));
    expect(await screen.findByDisplayValue("Keep old content")).toBeInTheDocument();
    expect(screen.getByText("尚未设置适用范围，本技能暂不自动加载。")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "实现" })).not.toBeChecked();
  });

  it("keeps configured MCP details collapsed while preserving editing", async () => {
    const server: McpServerConfig = { id: "filesystem", label: "本地文件", transport: "stdio", enabled: true, command: "npx", args: ["-y", "server-filesystem"] };
    vi.mocked(getMcpServers).mockResolvedValue({ servers: [server] });
    render(<CapabilityLibrary initialTab="mcp" mode="mcp" />);
    expect(await screen.findByText("本地文件")).toBeInTheDocument();
    const summary = screen.getByText("连接配置");
    const details = summary.closest<HTMLElement>("[data-workbench-disclosure]");
    expect(details).not.toBeNull();
    expect(details).not.toHaveAttribute("data-expanded");
    fireEvent.click(summary);
    expect(details).toHaveAttribute("data-expanded");
    expect(controlValue(screen.getByLabelText("命令"))).toBe("npx");
    changeControl(screen.getByLabelText("命令"), { target: { value: "pnpm" } });
    expect(controlValue(screen.getByLabelText("命令"))).toBe("pnpm");
  });
});
