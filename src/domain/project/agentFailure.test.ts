import { describe, expect, it } from "vitest";
import { compactProviderFailureMessage, isProviderCapacityMessage, isProviderUnavailableMessage, PROVIDER_FAILURE_MESSAGE_MAX_LENGTH } from "./agentFailure";

describe("provider failure summaries", () => {
  it("drops Codex startup noise and retains the terminal failure", () => {
    const message = [
      "Reading additional input from stdin...",
      "2026-09-21T06:56:15Z WARN codex_core_plugins::remote::sync: remote plugin sync failed error=authentication required",
      "OpenAI Codex v0.146.0",
      "--------",
      "workdir: /tmp/fixture",
      "ERROR: focused repair exited because the output channel closed"
    ].join("\n");
    expect(compactProviderFailureMessage(message)).toBe("ERROR: focused repair exited because the output channel closed");
  });

  it("classifies upstream disconnections with a stable user-facing reason", () => {
    const message = `context ${"x".repeat(2_000)}\nERROR: stream disconnected before completion: Upstream request failed`;
    expect(isProviderUnavailableMessage(message)).toBe(true);
    expect(compactProviderFailureMessage(message)).toBe("Provider 上游服务连接中断，自动重试后仍未恢复");
  });

  it("classifies model capacity exhaustion with a distinct recoverable reason", () => {
    const message = "ERROR: Selected model is at capacity. Please try a different model.";
    expect(isProviderCapacityMessage(message)).toBe(true);
    expect(isProviderUnavailableMessage(message)).toBe(true);
    expect(compactProviderFailureMessage(message)).toBe("Provider 当前容量已满，自动重试后仍未恢复");
    expect(compactProviderFailureMessage("Provider 当前容量已满，自动重试后仍未恢复")).toBe("Provider 当前容量已满，自动重试后仍未恢复");
  });

  it("redacts credentials before retaining an ordinary terminal failure", () => {
    const message = "WARN setup api_key=sk-sensitive\nFATAL: process exited with secret=hunter2";
    const compact = compactProviderFailureMessage(message);
    expect(compact).toContain("FATAL: process exited");
    expect(compact).toContain("secret=[redacted]");
    expect(compact).not.toContain("sk-sensitive");
    expect(compact).not.toContain("hunter2");
  });

  it("keeps the tail of an oversized failure where the actionable cause lives", () => {
    const compact = compactProviderFailureMessage(`ERROR: ${"x".repeat(2_000)} ROOT_CAUSE_AT_END`);
    expect(compact.length).toBeLessThanOrEqual(PROVIDER_FAILURE_MESSAGE_MAX_LENGTH);
    expect(compact).toContain("ROOT_CAUSE_AT_END");
  });
});
