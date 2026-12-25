import { afterEach, describe, expect, it, vi } from "vitest";
import { resumeProjectMessageStream, sendProjectMessageStream, steerProjectMessageStream } from "./api";

afterEach(() => vi.unstubAllGlobals());

function streamResponse(lines: string[]) {
  const cancel = vi.fn();
  let index = 0;
  const reader = { read: vi.fn(async () => index < lines.length ? { value: new TextEncoder().encode(lines[index++]), done: false } : { done: true }), cancel: cancel.mockResolvedValue(undefined), releaseLock: vi.fn() };
  return { response: { ok: true, headers: { get: () => "text/event-stream" }, body: { getReader: () => reader } }, reader };
}

describe("conversation SSE client", () => {
  it("steers an active Run by creating one replacement subscription", async () => {
    const result = { revision: { id: "steered" } };
    const response = streamResponse([`data: ${JSON.stringify({ type: "complete", sequence: 1, result })}\n\n`]).response;
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ runId: "replacement-run", status: "queued" }) })
      .mockResolvedValueOnce(response));
    expect(await steerProjectMessageStream("project-steer", "original-run", "补充方向", vi.fn())).toEqual(result);
    expect(fetch).toHaveBeenNthCalledWith(1, "/api/conversation/runs/original-run/steer", expect.objectContaining({ method: "POST" }));
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body)).message).toBe("补充方向");
    expect(fetch).toHaveBeenNthCalledWith(2, "/api/conversation/runs/replacement-run/events?after=0", expect.objectContaining({ method: "GET" }));
  });
  it("handles split events and heartbeats and returns completion without waiting for connection closure", async () => {
    const result = { revision: { id: "reply-1", reply: "正文" } };
    const { response, reader } = streamResponse([': heartbeat\n\ndata: {"type":"delta","sequence":1,"text":"正', '文","replace":true}\n\n', `data: ${JSON.stringify({ type: "complete", sequence: 2, result })}\n\n`]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ runId: "run-fixture" }) }).mockResolvedValue(response));
    const callback = vi.fn();
    expect(await sendProjectMessageStream("project", "提问", callback)).toEqual(result);
    expect(callback).toHaveBeenCalledWith({ type: "delta", text: "正文", replace: true });
    expect(reader.read).toHaveBeenCalledTimes(3);
    expect(reader.cancel).toHaveBeenCalledOnce(); expect(reader.releaseLock).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it.each(['data: {"type":"error","sequence":1,"message":"Provider 超时","code":"AGENT_TIMEOUT"}\n\n'])("surfaces terminal errors, cleans up and never repeats a started provider request: %s", async line => {
    const { response, reader } = streamResponse([line]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ runId: "run-fixture" }) }).mockResolvedValue(response));
    await expect(sendProjectMessageStream("project-terminal", "提问", vi.fn())).rejects.toThrow(/Provider 超时|对话没有返回完成结果/);
    expect(fetch).toHaveBeenCalledTimes(2); expect(reader.cancel).toHaveBeenCalledOnce(); expect(reader.releaseLock).toHaveBeenCalledOnce();
  });
});

it("reconnects with the last sequence and never creates another Run", async () => {
  const first = streamResponse(['data: {"type":"delta","sequence":1,"text":"第一段"}\n\n']);
  const second = streamResponse(['data: {"type":"delta","sequence":2,"text":"第二段"}\n\n', 'data: {"type":"complete","sequence":3,"result":{"revision":{"id":"done"}}}\n\n']);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ runId: "run-replay" }) }).mockResolvedValueOnce(first.response).mockResolvedValueOnce(second.response));
  const callback = vi.fn();
  expect(await sendProjectMessageStream("project", "提问", callback)).toEqual({ revision: { id: "done" } });
  expect(fetch).toHaveBeenNthCalledWith(3, "/api/conversation/runs/run-replay/events?after=1", expect.objectContaining({ method: "GET" }));
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  expect(callback.mock.calls.filter(([event]) => event.type === "delta")).toHaveLength(2);
});

it("reuses the creation identity after a lost POST acknowledgement", async () => {
  const response = streamResponse(['data: {"type":"complete","sequence":1,"result":{"revision":{"id":"once"}}}\n\n']).response;
  const fetcher = vi.fn().mockRejectedValueOnce(new TypeError("connection lost")).mockResolvedValueOnce({ ok: true, json: async () => ({ runId: "run-once" }) }).mockResolvedValueOnce(response);
  vi.stubGlobal("fetch", fetcher);
  await expect(sendProjectMessageStream("project-ambiguous", "同一条消息", vi.fn())).rejects.toThrow("connection lost");
  await sendProjectMessageStream("project-ambiguous", "同一条消息", vi.fn());
  expect(JSON.parse(String(fetcher.mock.calls[0][1].body)).clientRequestId).toBe(JSON.parse(String(fetcher.mock.calls[1][1].body)).clientRequestId);
});

it.each(['running', 'completed'])('a manual retry after exhausted subscriptions reuses the acknowledged %s Run', async status => {
  const projectId = `retry-${status}`;
  const run = { runId: `run-${status}`, projectId, message: '原消息', status, clientRequestId: 'acknowledged' };
  const fetcher = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => run }).mockRejectedValue(new TypeError('offline'));
  vi.stubGlobal('fetch', fetcher);
  await expect(sendProjectMessageStream(projectId, '原消息', vi.fn())).rejects.toThrow('offline');
  const completed = streamResponse(['data: {"type":"complete","sequence":2,"result":{"revision":{"id":"original"}}}\n\n']).response;
  fetcher.mockResolvedValueOnce({ ok: true, json: async () => run }).mockResolvedValueOnce(completed);
  expect(await sendProjectMessageStream(projectId, '原消息', vi.fn())).toEqual({ revision: { id: 'original' } });
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  expect(fetcher.mock.calls.at(-2)?.[0]).toBe(`/api/conversation/runs/${run.runId}`);
});
it('starts one new Run only after an explicit retry finds the original Run failed', async () => {
  const projectId = 'retry-failed';
  const run = { runId: 'original-failed', projectId, message: 'retry', status: 'failed' };
  const completed = streamResponse(['data: {"type":"complete","sequence":1,"result":{"revision":{"id":"retried"}}}\n\n']).response;
  const fetcher = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => run }).mockResolvedValueOnce({ ok: true, json: async () => ({ ...run, runId: 'new-run' }) }).mockResolvedValueOnce(completed);
  vi.stubGlobal('fetch', fetcher);
  await sendProjectMessageStream(projectId, 'retry', vi.fn(), undefined, run.runId);
  expect(fetcher.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'POST', 'GET']);
});
it('keeps a restored Run identity when its status lookup is offline', async () => {
  const fetcher = vi.fn().mockRejectedValue(new TypeError('offline'));
  vi.stubGlobal('fetch', fetcher);
  await expect(sendProjectMessageStream('retry-restored', 'retry', vi.fn(), undefined, 'restored-run')).rejects.toThrow('offline');
  await expect(sendProjectMessageStream('retry-restored', 'retry', vi.fn())).rejects.toThrow('offline');
  expect(fetcher.mock.calls.every(([url, init]) => url === '/api/conversation/runs/restored-run' && init?.method === 'GET')).toBe(true);
});
it('preserves the retry creation identity when its acknowledgement is lost and the UI still has the old failed Run', async () => {
  const projectId = 'retry-lost-ack';
  const old = { runId: 'old-failed', projectId, message: 'retry', status: 'failed' };
  const completed = streamResponse(['data: {"type":"complete","sequence":1,"result":{"revision":{"id":"once"}}}\n\n']).response;
  const fetcher = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => old }).mockRejectedValueOnce(new TypeError('lost acknowledgement'));
  vi.stubGlobal('fetch', fetcher);
  await expect(sendProjectMessageStream(projectId, 'retry', vi.fn(), undefined, old.runId)).rejects.toThrow('lost acknowledgement');
  fetcher.mockResolvedValueOnce({ ok: true, json: async () => ({ ...old, runId: 'retry-created-once', status: 'completed' }) }).mockResolvedValueOnce(completed);
  await sendProjectMessageStream(projectId, 'retry', vi.fn(), undefined, old.runId);
  const posts = fetcher.mock.calls.filter(([, init]) => init?.method === 'POST');
  expect(posts).toHaveLength(2);
  expect(JSON.parse(String(posts[0][1].body)).clientRequestId).toBe(JSON.parse(String(posts[1][1].body)).clientRequestId);
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'GET')).toHaveLength(2); // original status + retry subscription
});

it('retries a lost steer acknowledgement using the same identity and never posts a normal start', async () => {
  const result = streamResponse(['data: {"type":"complete","sequence":1,"result":{"revision":{"id":"steered-once"}}}\n\n']).response;
  const fetcher=vi.fn().mockRejectedValueOnce(new TypeError('lost steer ACK')).mockResolvedValueOnce({ok:true,json:async()=>({runId:'steered-once'})}).mockResolvedValueOnce(result);
  vi.stubGlobal('fetch',fetcher);
  await expect(steerProjectMessageStream('steer-lost','source-run','correction',vi.fn())).rejects.toThrow('lost steer ACK');
  await sendProjectMessageStream('steer-lost','correction',vi.fn());
  const posts=fetcher.mock.calls.filter(([,init])=>init?.method==='POST');
  expect(posts.map(([url])=>url)).toEqual(['/api/conversation/runs/source-run/steer','/api/conversation/runs/source-run/steer']);
  expect(JSON.parse(posts[0][1].body).clientRequestId).toBe(JSON.parse(posts[1][1].body).clientRequestId);
});

it('preserves the retry origin across a lost acknowledgement so the server can restore context', async () => {
  const old = { runId: 'failed-steered', projectId: 'retry-context-ack', message: '引导方向', status: 'failed', interruptedMessages: ['原始问题'] };
  const completed = streamResponse(['data: {"type":"complete","sequence":1,"result":{"revision":{"id":"context-once"}}}\n\n']).response;
  const fetcher = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => old }).mockRejectedValueOnce(new TypeError('lost ACK'));
  vi.stubGlobal('fetch', fetcher);
  await expect(sendProjectMessageStream(old.projectId, old.message, vi.fn(), undefined, old.runId)).rejects.toThrow('lost ACK');
  fetcher.mockResolvedValueOnce({ ok: true, json: async () => ({ ...old, runId: 'retried', status: 'running' }) }).mockResolvedValueOnce(completed);
  await sendProjectMessageStream(old.projectId, old.message, vi.fn(), undefined, old.runId);
  const bodies = fetcher.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(String(init.body)));
  expect(bodies).toHaveLength(2);
  expect(bodies[0]).toEqual(bodies[1]);
  expect(bodies[0].retryOfRunId).toBe(old.runId);
  expect(bodies[0]).not.toHaveProperty('interruptedMessages');
});

it('starts a new identical message after a disconnected Run completes through direct reconnection', async () => {
  const projectId = 'reconnected-identical-message';
  const old = { runId: 'reconnected-old', projectId, message: '继续', status: 'completed' };
  let online = false, creations = 0;
  const fetcher = vi.fn().mockImplementation(async (url, init) => {
    if (init?.method === 'POST') return { ok: true, json: async () => ({ ...old, runId: ++creations === 1 ? old.runId : 'new-identical', status: 'running' }) };
    if (String(url).includes('/events')) {
      if (!online) throw new TypeError('offline');
      const id = String(url).includes('new-identical') ? 'new-answer' : 'old-answer';
      return streamResponse([`data: ${JSON.stringify({ type: 'complete', sequence: 1, result: { revision: { id } } })}\n\n`]).response;
    }
    return { ok: true, json: async () => old };
  });
  vi.stubGlobal('fetch', fetcher);
  await expect(sendProjectMessageStream(projectId, old.message, vi.fn())).rejects.toThrow('offline');
  online = true;
  expect(await resumeProjectMessageStream(old.runId, vi.fn())).toEqual({ revision: { id: 'old-answer' } });
  expect(await sendProjectMessageStream(projectId, old.message, vi.fn())).toEqual({ revision: { id: 'new-answer' } });
  expect(creations).toBe(2);
  const posts = fetcher.mock.calls.filter(([, init]) => init?.method === 'POST');
  expect(JSON.parse(posts[0][1].body).clientRequestId).not.toBe(JSON.parse(posts[1][1].body).clientRequestId);
});

it('does not clear a newer ambiguous start when an older subscription completes', async () => {
  const projectId = 'late-old-complete';
  let finishOld!: (response: unknown) => void;
  const result = (id: string) => streamResponse([`data: ${JSON.stringify({ type: 'complete', sequence: 1, result: { revision: { id } } })}\n\n`]).response;
  const fetcher = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ runId: 'late-old' }) })
    .mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }))
    .mockRejectedValueOnce(new TypeError('new ACK lost'));
  vi.stubGlobal('fetch', fetcher);
  const oldRequest = sendProjectMessageStream(projectId, '旧问题', vi.fn());
  await vi.waitFor(() => expect(finishOld).toBeTypeOf('function'));
  await expect(sendProjectMessageStream(projectId, '新问题', vi.fn())).rejects.toThrow('new ACK lost');
  finishOld(result('old-answer')); await oldRequest;
  fetcher.mockResolvedValueOnce({ ok: true, json: async () => ({ runId: 'new-acknowledged' }) }).mockResolvedValueOnce(result('new-answer'));
  await sendProjectMessageStream(projectId, '新问题', vi.fn());
  const posts = fetcher.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(init.body));
  expect(posts).toHaveLength(3);
  expect(posts[1].clientRequestId).toBe(posts[2].clientRequestId);
});

it('keeps an explicit outbox identity across lost native acknowledgements', async () => {
  const { steerNativeProjectTurn } = await import('./api');
  const fetcher = vi.fn().mockRejectedValueOnce(new TypeError('lost native ACK')).mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true }) });
  vi.stubGlobal('fetch', fetcher);
  const requestId = crypto.randomUUID();
  await expect(steerNativeProjectTurn('native-run', '继续', requestId)).rejects.toThrow('lost native ACK');
  await steerNativeProjectTurn('native-run', '继续', requestId);
  expect(fetcher.mock.calls[0]).toEqual(fetcher.mock.calls[1]);
});

it('distinguishes intentional identical queued messages by explicit delivery identity', async () => {
  const result = streamResponse(['data: {"type":"complete","sequence":1,"result":{"revision":{"id":"once"}}}\n\n']).response;
  const fetcher = vi.fn().mockRejectedValueOnce(new TypeError('lost ACK'))
    .mockResolvedValueOnce({ ok: true, json: async () => ({ runId: 'next-message' }) }).mockResolvedValueOnce(result);
  vi.stubGlobal('fetch', fetcher);
  await expect(steerProjectMessageStream('queued-identical', 'old', '继续', vi.fn(), undefined, 'delivery-1')).rejects.toThrow('lost ACK');
  await steerProjectMessageStream('queued-identical', 'old', '继续', vi.fn(), undefined, 'delivery-2');
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(String(init?.body)).clientRequestId)).toEqual(['delivery-1', 'delivery-2']);
});
