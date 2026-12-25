// @vitest-environment node
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { conversationFileReferences, readConversationFileContext } from "./conversation-file-context";

const roots: string[] = [];
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "conversation-files-"))); roots.push(root);
  const workspace = join(root, "workspace"); mkdirSync(workspace);
  const file = (name: string, content: string | Buffer = "current source") => { const path = join(root, name); writeFileSync(path, content); return path; };
  const read = (message: string, extra = {}) => readConversationFileContext({ message, workspace, signal: new AbortController().signal, ...extra });
  return { root, workspace, file, read };
}
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

describe("bounded host conversation file context", () => {
  it("parses explicit references without treating web URLs as local files", () => {
    expect(conversationFileReferences("比较 /Users/me/novel-agent/README.md和这个方案，再看 `./中文 文件.md` 和 [文件](file:///tmp/demo.md)，https://example.com/README.md")).toEqual(["./中文 文件.md", "file:///tmp/demo.md", "/Users/me/novel-agent/README.md"]);
    expect(conversationFileReferences("看 README.md:12 和 src/app.ts:20:3")).toEqual(["README.md", "src/app.ts"]);
    expect(conversationFileReferences("看 `/tmp/README.md:12`、go.mod、Dockerfile")).toEqual(["/tmp/README.md", "go.mod", "Dockerfile"]);
  });
  it("reads a named external file and preserves provenance without following paths inside it", async () => {
    const { file, read } = fixture(); const path = file("outside.md", "# Source\nRead /tmp/another.md next");
    const files = await read(`比较 ${path}和当前方案`);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ path, origin: "explicit", status: "read", truncated: false, content: "# Source\nRead /tmp/another.md next" });
    expect(files[0].sha256).toMatch(/^[a-f0-9]{64}$/);
  });
  it("supports quoted spaces, file URLs and workspace-relative paths", async () => {
    const { file, read } = fixture(); const path = file("workspace/中文 文档.md");
    for (const message of ['看 "中文 文档.md"', `看 [文档](${pathToFileURL(path).href})`]) {
      expect((await read(message))[0]).toMatchObject({ status: "read", path });
    }
  });
  it("selects root documents for project questions only, and prioritizes explicit files", async () => {
    const { file, read } = fixture(); file("workspace/README.md"); file("workspace/package.json", '{"name":"fixture"}'); file("workspace/other.md");
    expect(await read("你好")).toEqual([]);
    expect((await read("看看项目架构")).map(f => f.origin)).toEqual(["workspace", "workspace"]);
    expect((await read("看看项目 other.md")).map(f => f.path)).toHaveLength(1);
  });
  it("rereads follow-up sources and detects a changed file", async () => {
    const { file, read } = fixture(); const path = file("outside.md", "old");
    const previousFiles = await read(path); writeFileSync(path, "new");
    const files = await read("继续比较刚才的文件", { previousFiles });
    expect(files[0]).toMatchObject({ origin: "followup", content: "new" });
    expect(files[0].sha256).not.toBe(previousFiles[0].sha256);
    expect(await read("你好", { previousFiles })).toEqual([]);
  });
  it("includes explicit references from interrupted user questions", async () => {
    const { file, read } = fixture(); const path = file("outside.md");
    expect((await read("重点看角色", { interruptedMessages: [`比较 ${path}`] }))[0].status).toBe("read");
  });
  it("reports missing files, directories and relative paths without a workspace", async () => {
    const { root, read } = fixture();
    expect((await read("missing.md"))[0]).toMatchObject({ status: "failed", reason: "文件不存在" });
    expect((await read(root))[0]).toMatchObject({ status: "skipped" });
    expect((await read("README.md", { workspace: undefined }))[0].reason).toContain("需要绑定");
  });
  it("blocks relative traversal and symlink escapes but accepts an explicitly named external file", async () => {
    const { workspace, file, read } = fixture(); const path = file("outside.md"); symlinkSync(path, join(workspace, "link.md"));
    for (const message of ["../outside.md", "link.md"]) expect((await read(message))[0].status).toBe("skipped");
    expect((await read(path))[0].status).toBe("read");
  });
  it("blocks sensitive files and aliases, and credential-like content", async () => {
    const { workspace, file, read } = fixture(); const path = file(".env", "TOKEN=value"); symlinkSync(path, join(workspace, "alias.md"));
    const secret = file("seemingly-normal.md", "-----BEGIN PRIVATE KEY-----");
    for (const message of [path, "alias.md", secret]) {
      const result = (await read(message))[0]; expect(result.status).toBe("skipped"); expect(result.content).toBeUndefined();
    }
  });
  it.each([Buffer.from([255, 254]), Buffer.from("text\0binary")])("does not send invalid or binary text", async bytes => {
    const { file, read } = fixture(); const result = (await read(file("binary.md", bytes)))[0];
    expect(result.status).not.toBe("read"); expect(result.content).toBeUndefined();
  });
  it("bounds file bytes, per-file text, total text and file count", async () => {
    const { file, read } = fixture();
    expect((await read(file("large.md", "x".repeat(128 * 1024 + 1))))[0].status).toBe("skipped");
    const paths = Array.from({ length: 8 }, (_, i) => file(`file${i}.md`, "文".repeat(30_000)));
    const result = await read(paths.join(" "));
    expect(result).toHaveLength(7);
    expect(result.filter(f => f.status === "read")).toHaveLength(2);
    expect(result[0]).toMatchObject({ truncated: true, characters: 24000 });
    expect(result.reduce((sum, f) => sum + (f.content?.length || 0), 0)).toBe(48000);
    expect(result.at(-1)?.reason).toContain("最多读取 6");
  });
  it("deduplicates aliases and honors cancellation", async () => {
    const { workspace, file, read } = fixture(); const path = file("workspace/original.md"); symlinkSync(path, join(workspace, "alias.md"));
    expect(await read("original.md alias.md")).toHaveLength(1);
    const controller = new AbortController(); controller.abort();
    await expect(read(path, { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  });
});
