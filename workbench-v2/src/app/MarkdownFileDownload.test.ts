import { Blob as NodeBlob } from "node:buffer";
import { webcrypto } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { documentKind } from "../../../src/domain/project/proposal-markdown";
import { loadMarkdownDownload } from "./MarkdownFileDownload";

const input = { url: "/api/projects/p/deliverables/technical/markdown?version=3", kind: "technical" as const, version: 3, markdown: "# 已打开的第三版\n" };
function reply(status: number, type: string, body: string) {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("Blob", NodeBlob);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status, headers: { "Content-Type": type } })));
}
afterEach(() => vi.unstubAllGlobals());
it("prefers the server file, preserving its exact bytes", async () => {
  reply(200, "text/markdown; charset=utf-8", "# 来自服务端\n");
  expect(await (await loadMarkdownDownload(input)).text()).toBe("# 来自服务端\n");
});
it("saves the open version on the matching missing legacy route", async () => {
  reply(404, "text/html", "<pre>Cannot GET /api/projects/p/deliverables/technical/markdown</pre>");
  expect(await (await loadMarkdownDownload(input)).text()).toBe(input.markdown);
  await expect(loadMarkdownDownload({ ...input, expectedDigest: "f".repeat(64) })).rejects.toThrow(/校验失败/);
});
it("recognizes restored pre-file proposals and the old proposal-specific response", async () => {
  const old = { id: "prd" as const, title: "项目方案", lines: ["建议方案","为什么这样做","如何使用","第一步与验证","边界与待确认"].map(section => `【${section}】当时保存的正文`) };
  expect(documentKind(old, false)).toBe("proposal");
  expect(documentKind({ ...old, lines: ["# 详细需求"] }, false)).toBe("prd");
  reply(404, "application/json", JSON.stringify({ code: "PROPOSAL_FILE_NOT_FOUND", message: "此版本没有项目方案文件。" }));
  const details = { ...input, url: "/api/projects/p/deliverables/prd/markdown?version=3" };
  expect(await (await loadMarkdownDownload({ ...details, kind: "proposal" })).text()).toBe(input.markdown);
  expect(await (await loadMarkdownDownload({ ...details, kind: "prd" })).text()).toBe(input.markdown);
});
it.each([
  [404, "application/json", '{"code":"DOCUMENT_FILE_NOT_FOUND","message":"文档版本不存在"}', "文档版本不存在"],
  [500, "application/json", '{"message":"文件损坏"}', "文件损坏"],
  [404, "text/html", "<pre>Cannot GET /other</pre>", "HTTP 404"]
] as const)("surfaces %s errors without replacing a failed file", async (status, type, body, message) => {
  reply(status, type, body);
  await expect(loadMarkdownDownload(input)).rejects.toThrow(message);
});
