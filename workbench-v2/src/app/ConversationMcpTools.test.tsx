import { changeControl } from "../test/controls";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConversationMcpTools } from "./ConversationMcpTools";
import { callMcpTool, getMcpServers, getProjectMcpPermissions, saveProjectMcpPermissions } from "./api";

vi.mock("./api", () => ({
  callMcpTool: vi.fn(),
  getMcpServers: vi.fn(),
  getProjectMcpPermissions: vi.fn(),
  saveProjectMcpPermissions: vi.fn()
}));

const server = {
  id: "fixture",
  label: "项目工具",
  transport: "stdio" as const,
  enabled: true,
  command: "fixture-mcp",
  test: { status: "passed" as const, configFingerprint: "fingerprint", tools: [{ name: "lookup", description: "查询项目状态" }] }
};

describe("ConversationMcpTools", () => {
  beforeEach(() => {
    vi.mocked(getMcpServers).mockReset();
    vi.mocked(getProjectMcpPermissions).mockReset();
    vi.mocked(callMcpTool).mockReset();
    vi.mocked(saveProjectMcpPermissions).mockReset();
    vi.mocked(getProjectMcpPermissions).mockResolvedValue({ projectId: "project_test", serverIds: null });
    vi.mocked(saveProjectMcpPermissions).mockImplementation(async (_projectId, serverIds) => ({ projectId: "project_test", serverIds }));
  });

  it("only shows enabled and tested tools", async () => {
    vi.mocked(getMcpServers).mockResolvedValue({ servers: [server, { ...server, id: "disabled", enabled: false }, { ...server, id: "untested", test: { status: "untested" } }] });
    render(<ConversationMcpTools projectId="project_test" />);
    expect(await screen.findByText("lookup")).toBeInTheDocument();
    expect(screen.getByText("1 个可用工具")).toBeInTheDocument();
  });

  it("validates JSON before asking the API to call a tool", async () => {
    vi.mocked(getMcpServers).mockResolvedValue({ servers: [server] });
    render(<ConversationMcpTools projectId="project_test" />);
    fireEvent.click(await screen.findByRole("button", { name: /lookup/ }));
    changeControl(screen.getByLabelText("调用参数 项目工具 lookup"), { target: { value: "[]" } });
    fireEvent.click(screen.getByRole("button", { name: "确认调用" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("参数必须是 JSON 对象");
    expect(callMcpTool).not.toHaveBeenCalled();
  });

  it("shows the confirmed call result and evidence", async () => {
    vi.mocked(getMcpServers).mockResolvedValue({ servers: [server] });
    vi.mocked(callMcpTool).mockResolvedValue({ result: { status: "ready" }, evidence: { id: "evidence_1", status: "passed" } });
    render(<ConversationMcpTools projectId="project_test" />);
    fireEvent.click(await screen.findByRole("button", { name: /lookup/ }));
    fireEvent.click(screen.getByRole("button", { name: "确认调用" }));
    await waitFor(() => expect(callMcpTool).toHaveBeenCalledWith("fixture", "lookup", {}, "project_test", expect.any(AbortSignal)));
    const result = await screen.findByRole("status");
    expect(within(result).getByText("调用成功")).toBeInTheDocument();
    expect(result).toHaveTextContent("evidence_1");
    expect(result).toHaveTextContent("ready");
  });

  it("renders schema fields and requires a second confirmation for destructive tools", async () => {
    const destructiveServer = { ...server, test: { ...server.test, tools: [{ name: "delete_record", description: "删除记录", risk: "destructive" as const, inputSchema: { type: "object" as const, properties: { id: { type: "string", title: "记录 ID" } }, required: ["id"] } }] } };
    vi.mocked(getMcpServers).mockResolvedValue({ servers: [destructiveServer] });
    vi.mocked(callMcpTool).mockResolvedValue({ result: { deleted: true }, evidence: { id: "evidence_delete", status: "passed" } });
    render(<ConversationMcpTools projectId="project_test" />);
    fireEvent.click(await screen.findByRole("button", { name: /delete_record/ }));
    expect(screen.getByLabelText("记录 ID")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "确认调用" }));
    expect(await screen.findByText(/高风险工具/)).toBeInTheDocument();
    expect(callMcpTool).not.toHaveBeenCalled();
    changeControl(screen.getByLabelText("记录 ID"), { target: { value: "record_1" } });
    fireEvent.click(screen.getByRole("button", { name: "再次确认并执行" }));
    await waitFor(() => expect(callMcpTool).toHaveBeenCalledWith("fixture", "delete_record", { id: "record_1" }, "project_test", expect.any(AbortSignal)));
  });

  it("persists a project service permission change", async () => {
    vi.mocked(getMcpServers).mockResolvedValue({ servers: [server] });
    render(<ConversationMcpTools projectId="project_test" />);
    const permission = await screen.findByRole("checkbox", { name: "项目工具" });
    fireEvent.click(permission);
    await waitFor(() => expect(saveProjectMcpPermissions).toHaveBeenCalledWith("project_test", []));
  });

  it("cancels a running call and exposes retry", async () => {
    vi.mocked(getMcpServers).mockResolvedValue({ servers: [server] });
    vi.mocked(callMcpTool).mockImplementation((_id, _tool, _args, _projectId, signal) => new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true })));
    render(<ConversationMcpTools projectId="project_test" />);
    fireEvent.click(await screen.findByRole("button", { name: /lookup/ }));
    fireEvent.click(screen.getByRole("button", { name: "确认调用" }));
    expect(await screen.findByRole("button", { name: "取消调用" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "取消调用" }));
    expect(await screen.findByText("调用已取消")).toBeInTheDocument();
    expect(screen.getByText("外部请求已终止，项目状态未被修改。可以重新调用。")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "重新调用" })).toBeInTheDocument();
  });
});
