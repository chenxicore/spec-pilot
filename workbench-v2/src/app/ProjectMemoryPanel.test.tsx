import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ProjectMemoryPanel } from "./ProjectMemoryPanel";

afterEach(() => vi.unstubAllGlobals());

it("shows persisted user evidence and revokes a decision without a conversation turn", async () => {
  const decision = { id: "nav", text: "保留顶栏", scope: { kind: "deliverable", id: "prototype" }, status: "active", source: { id: "m1", quote: "此原型一直保留顶栏" } };
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ version: 1, decisions: [decision] }))
    .mockImplementation(async () => Response.json({ version: 2, decisions: [{ ...decision, status: "revoked" }] }));
  vi.stubGlobal("fetch", fetch);
  render(<ProjectMemoryPanel projectId="braid" />);
  fireEvent.click(screen.getByRole("button", { name: "项目记忆" }));
  expect(await screen.findByText(decision.source.quote)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "撤销决定" }));
  await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/projects/braid/memory/nav", expect.objectContaining({ method: "PATCH", body: JSON.stringify({ action: "revoke", version: 1 }) })));
  expect(await screen.findByText("暂无生效的项目决定")).toBeVisible();
});

it("dismisses only the displayed failures and keeps the project memory drawer open", async () => {
  const initial = { version: 2, decisions: [], pending: 0, failed: 2, failureCursor: 5 };
  let snapshot = initial;
  const fetch = vi.fn(async (_url, request) => {
    if (request.method === "POST") snapshot = { ...initial, failed: 0 };
    return Response.json(snapshot);
  });
  vi.stubGlobal("fetch", fetch);
  render(<ProjectMemoryPanel projectId="braid" />);
  fireEvent.click(screen.getByRole("button", { name: "项目记忆" }));
  expect(await screen.findByText(/有 2 条消息/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "关闭提示" }));
  await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/projects/braid/memory/dismiss-failures", expect.objectContaining({ method: "POST", body: '{"cursor":5}' })));
  await waitFor(() => expect(screen.queryByText(/有 2 条消息/)).toBeNull());
  expect(screen.getByRole("dialog", { name: "项目记忆" })).toBeVisible();
});
