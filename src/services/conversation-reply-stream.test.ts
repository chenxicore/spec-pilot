// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createConversationReplyStream } from "./conversation-reply-stream";
import { runProcess } from "./provider-process";

describe("public conversation stream", () => {
  it("decodes fragmented JSON escapes and exposes only the root reply", () => {
    const reply = vi.fn(); const push = createConversationReplyStream(reply);
    for (const chunk of ['{"reply":"第一行\\', 'n引号：\\"值\\"；\\u', '4f60\\u597d", "private":"hidden"}']) push(chunk);
    expect(reply.mock.calls.at(-1)).toEqual(['第一行\n引号："值"；你好', true]);
    expect(JSON.stringify(reply.mock.calls)).not.toContain("private");
    push('{"reply":"修正后的正文"}', true);
    expect(reply.mock.calls.at(-1)).toEqual(["修正后的正文", true]);
  });
  it("does not stream nested fields, commentary outside JSON, or broken escapes", () => {
    for (const value of ['{"internal":{"reply":"private"}}', 'analysis {"reply":"private"}', '{"reply":"bad\\z"}']) {
      const reply = vi.fn(); createConversationReplyStream(reply)(value); expect(reply).not.toHaveBeenCalled();
    }
  });
  it("forwards Codex replacement replies and actual tool status without arguments or reasoning", async () => {
    const events = [
      { type: "turn.started" },
      { type: "item.completed", item: { type: "reasoning", text: "PRIVATE_REASONING" } },
      { type: "item.started", item: { type: "command_execution", command: "SECRET_ARGUMENT" } },
      { type: "item.completed", item: { type: "command_execution", exit_code: 0, aggregated_output: "SECRET_OUTPUT" } },
      { type: "item.completed", item: { type: "agent_message", text: '{"reply":"公开答复"}' } },
      { type: "turn.completed" }
    ];
    const replies = vi.fn(); const tools = vi.fn();
    const script = `for(const event of ${JSON.stringify(events)}) console.log(JSON.stringify(event));`;
    const result = await runProcess(process.execPath, ["-e", script], process.cwd(), 5000, undefined, process.env, undefined, undefined, "codex-jsonl", "off", undefined, undefined, replies, tools);
    expect(result.protocolError).toBeUndefined();
    expect(replies).toHaveBeenCalledWith('{"reply":"公开答复"}', true);
    expect(tools.mock.calls).toEqual([["执行命令", "running"], ["执行命令", "done"]]);
    expect(JSON.stringify([replies.mock.calls, tools.mock.calls])).not.toMatch(/PRIVATE|SECRET/);
  });
});

it("streams native Markdown and accepts historical reply envelopes", async () => {
  const { createNativeDiscussionStream, discussionReplyText } = await import("./conversation-reply-stream");
  const received = vi.fn(); const native = createNativeDiscussionStream(received);
  native("先确认"); native("目标用户。");
  expect(received).toHaveBeenLastCalledWith("先确认目标用户。", true);
  expect(discussionReplyText("## 建议\n先确认用户")).toBe("## 建议\n先确认用户");
  expect(discussionReplyText('{"reply":"旧消息","ignored":"private"}')).toBe("旧消息");
  const legacy = createNativeDiscussionStream(received);
  legacy('{"rep'); legacy('ly":"旧消息"}');
  expect(received).toHaveBeenLastCalledWith("旧消息", true);
});
