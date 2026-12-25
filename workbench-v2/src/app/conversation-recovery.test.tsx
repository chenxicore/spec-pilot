import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { conversationDraftStorageKey, useConversationDrafts } from "./use-conversation-drafts";
import { conversationFailureStatus } from "./conversation-recovery";
import { mergeRecoveryTurns, RecoveredConversationReply, useConversationRecoveryHistory } from "./conversation-recovery-history";
import { ApiError } from "./api";
import type { ConversationRecovery } from "../../../src/domain/project/conversation-run";

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.unstubAllGlobals());
const item: ConversationRecovery = { runId: "stopped-run", message: "原来的问题", createdAt: "2026-11-17T01:00:00.000Z", status: "canceled", reply: "已收到的公开答复", run: { id: "stopped-run", startedAt: 1000, finishedAt: 2000, tools: [] } };

describe("conversation recovery", () => {
  it("restores independent bounded project drafts and tolerates damaged storage", () => {
    window.localStorage.setItem(conversationDraftStorageKey, "invalid");
    const first = renderHook(() => useConversationDrafts());
    expect(first.result.current[0]).toEqual({});
    act(() => first.result.current[1]({ projectA: "下一条草稿A", projectB: "草稿B", long: "字".repeat(2500) }));
    first.unmount();
    const restored = renderHook(() => useConversationDrafts());
    expect(restored.result.current[0]).toMatchObject({ projectA: "下一条草稿A", projectB: "草稿B" });
    expect(restored.result.current[0].long).toHaveLength(2000);
    act(() => restored.result.current[1](previous => ({ ...previous, projectA: "" })));
    expect(JSON.parse(window.localStorage.getItem(conversationDraftStorageKey)!)).not.toHaveProperty("projectA");
  });
  it("classifies cancellation separately from loss of subscription and provider failure", () => {
    expect(conversationFailureStatus(new ApiError("stopped", 502, "AGENT_CANCELLED"))).toBe("stopped");
    expect(conversationFailureStatus(new TypeError("offline"))).toBe("disconnected");
    expect(conversationFailureStatus(new ApiError("stream lost", 502, "DISCUSSION_STREAM_INCOMPLETE"))).toBe("disconnected");
    expect(conversationFailureStatus(new ApiError("timeout", 502, "AGENT_TIMEOUT"))).toBe("failed");
  });
  it("reloads terminal messages and retries the specific historical Run without touching drafts", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ items: [item] }) }));
    const history = renderHook(() => useConversationRecoveryHistory("projectA", false));
    await waitFor(() => expect(history.result.current.items).toEqual([item]));
    const onRetry = vi.fn();
    render(<RecoveredConversationReply item={history.result.current.items[0]} disabled={false} onRetry={onRetry} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText(item.reply)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "继续这条消息" }));
    expect(onRetry).toHaveBeenCalledWith(item);
  });
  it("fences a late history response after project navigation", async () => {
    let resolveA!: (value: unknown) => void;
    vi.stubGlobal("fetch", vi.fn().mockImplementation(url => String(url).includes("projectA") ? new Promise(resolve => { resolveA = resolve; }) : Promise.resolve({ ok: true, json: async () => ({ items: [] }) })));
    const history = renderHook(({ projectId }) => useConversationRecoveryHistory(projectId, false), { initialProps: { projectId: "projectA" } });
    history.rerender({ projectId: "projectB" });
    await act(async () => resolveA({ ok: true, json: async () => ({ items: [item] }) }));
    expect(history.result.current.items).toEqual([]);
  });
  it("merges restored turns with completed messages chronologically", () => {
    const merged = mergeRecoveryTurns([{ at: "2026-11-17T02:00:00.000Z" }, { at: "2026-11-17T00:00:00.000Z" }], [item], value => value.at);
    expect(merged.map(value => value.type)).toEqual(["item", "recovery", "item"]);
  });
});
