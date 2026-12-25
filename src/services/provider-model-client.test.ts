// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseModelResponse, readModelResponseBody } from "./provider-model-client";
import { isValidModelEndpoint } from "./provider-config";

describe("model response protocol", () => {
  it("accepts HTTP(S) endpoints without embedded credentials only", () => {
    expect(isValidModelEndpoint("http://127.0.0.1:8080/v1")).toBe(true);
    expect(isValidModelEndpoint("https://model.example/v1")).toBe(true);
    expect(isValidModelEndpoint("file:///tmp/model")).toBe(false);
    expect(isValidModelEndpoint("javascript:alert(1)")).toBe(false);
    expect(isValidModelEndpoint("https://user:pass@model.example/v1")).toBe(false);
    expect(isValidModelEndpoint("not a url")).toBe(false);
  });
  it("requires a terminal marker for streamed responses", () => {
    expect(() => parseModelResponse("data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n"))
      .toThrowError(/缺少结束标记/);
  });

  it("surfaces streamed provider errors", () => {
    expect(() => parseModelResponse("data: {\"error\":{\"message\":\"upstream failed\"}}\ndata: [DONE]\n"))
      .toThrowError(/upstream failed/);
  });

  it("accepts a normal terminal stream and reconstructs tool calls", () => {
    const result = parseModelResponse([
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read_"}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"file","arguments":"{\\"path\\":\\"a.txt\\"}"}}]},"finish_reason":"tool_calls"}]}',
      'data: [DONE]'
    ].join("\n"));
    expect(result.toolCalls).toEqual([{ id: "call_1", name: "read_file", arguments: '{"path":"a.txt"}' }]);
  });

  it("rejects direct error payloads", () => {
    expect(() => parseModelResponse(JSON.stringify({ error: { message: "bad request" } }))).toThrowError(/bad request/);
  });

  it("rejects truncated and filtered terminal states instead of treating them as success", () => {
    expect(() => parseModelResponse('data: {"choices":[{"delta":{"content":"partial"},"finish_reason":"length"}]}\ndata: [DONE]\n'))
      .toThrowError(/长度上限/);
    expect(() => parseModelResponse(JSON.stringify({ choices: [{ finish_reason: "content_filter", message: { content: "partial" } }] })))
      .toThrowError(/内容过滤/);
  });

  it("requires tool arguments to be a JSON object", () => {
    expect(() => parseModelResponse(JSON.stringify({ choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{ id: "call_1", function: { name: "read_file", arguments: "[]" } }] } }] })))
      .toThrowError(/必须是 JSON 对象/);
    expect(() => parseModelResponse(JSON.stringify({ choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{ id: "call_1", function: { name: "read_file", arguments: "{" } }] } }] })))
      .toThrowError(/合法 JSON/);
  });

  it("reads a streamed body incrementally and enforces the idle budget", async () => {
    const controller = new AbortController();
    const response = new Response(new ReadableStream({
      start(stream) { stream.enqueue(new TextEncoder().encode("data: one\n")); stream.enqueue(new TextEncoder().encode("data: two\n")); stream.close(); }
    }));
    await expect(readModelResponseBody(response, controller, 100)).resolves.toBe("data: one\ndata: two\n");
  });

  it("fails an idle stream instead of waiting for the global request timeout", async () => {
    const controller = new AbortController();
    const response = new Response(new ReadableStream({ start() {} }));
    await expect(readModelResponseBody(response, controller, 5)).rejects.toMatchObject({ code: "MODEL_IDLE_TIMEOUT" });
    expect(controller.signal.aborted).toBe(true);
  });
});
