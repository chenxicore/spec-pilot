// @vitest-environment node
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { boundedToolOutput, cleanToolOutput, createToolOutputSpill, spillIdentitySegment, type ToolOutputSpillOptions } from "./tool-output-spill";

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(path => rmSync(path, { recursive: true, force: true })));
function fixture(extra: Partial<ToolOutputSpillOptions> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "specpilot-1b-store-"))); roots.push(root);
  const workspace = join(root, "workspace"); mkdirSync(workspace);
  const options = { directory: join(root, "spills"), workspace, projectId: "p", runId: "r", ...extra };
  return { root, workspace, options, store: createToolOutputSpill(options) };
}
const handleOf = (text: string) => { const handle = text.match(/spill_[a-f0-9]{32}/)?.[0]; expect(handle).toBeTruthy(); return handle!; };
function collect(store: ReturnType<typeof createToolOutputSpill>, handle: string, limit = 7999) {
  let text = "", offset: number | null = 0, pages = 0;
  while (offset !== null) {
    const result = store.read({ handle, offset, limit });
    expect(result).not.toHaveProperty("error"); expect(result.offset).toBe(offset);
    expect(result.content).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u);
    text += result.content; offset = result.nextOffset; pages++;
    if (pages > 3000) throw new Error("pagination did not terminate");
  }
  return { text, pages };
}

it("keeps small text unchanged and round-trips a large immutable UTF-16 snapshot across reopen", () => {
  const f = fixture(); expect(f.store.project("read_file", "short")).toBe("short"); expect(existsSync(f.options.directory)).toBe(false);
  const source = "头部\n" + "中文🙂🌍\n".repeat(18000) + "尾部";
  const preview = f.store.project("read_file", source), handle = handleOf(preview);
  expect(preview.length).toBeLessThan(8000); expect(preview).toContain("头部"); expect(preview).toContain("尾部");
  const opened = createToolOutputSpill(f.options);
  expect(collect(opened, handle).text).toBe(source);
  expect(opened.read({ handle })).toMatchObject({ handle, toolName: "read_file", totalChars: source.length, truncated: false });
  expect(statSync(f.options.directory).mode & 0o777).toBe(0o700);
  expect(statSync(join(f.options.directory, handle + ".json")).mode & 0o777).toBe(0o600);
  expect(readdirSync(f.workspace)).toEqual([]);
});

it("preserves command exit status and both output streams in bounded previews", () => {
  const f = fixture();
  for (const code of [0, 1, null]) {
    const source = `退出码：${code}\nstdout:\nHEAD\n${"stdout🙂".repeat(3000)}\n\nstderr:\n${"stderr".repeat(4000)}\nTAIL`;
    const preview = f.store.project("run_command", source);
    expect(preview.startsWith(`退出码：${code}\n`)).toBe(true);
    expect(/^退出码：0\n/.test(preview)).toBe(code === 0);
    expect(collect(f.store, handleOf(preview)).text).toBe(source);
  }
});

it("filters complete output before previews, persistence and pages, including decoded JSON and changed secrets", () => {
  const secret = "configured-private-sentinel";
  const f = fixture({ secrets: [secret] });
  const key = "-----BEGIN PRIVATE KEY-----\nprivate-body-sentinel\n-----END PRIVATE KEY-----";
  const token = "sk-" + "A".repeat(40);
  const value = "start\n" + "data".repeat(5000) + secret + "\n" + key + "\ntoken=" + token + "\nend";
  const preview = f.store.project("run_command", value), handle = handleOf(preview);
  for (const surface of [preview, readFileSync(join(f.options.directory, handle + ".json"), "utf8"), collect(f.store, handle).text]) {
    for (const raw of [secret, "private-body-sentinel", "BEGIN PRIVATE KEY", token]) expect(surface).not.toContain(raw);
  }
  expect(f.store.read({ handle })).toMatchObject({ redacted: true });
  const escaped = JSON.stringify({ text: "password='" + "A".repeat(24) + "'" });
  expect(cleanToolOutput(escaped).text).not.toContain("A".repeat(24));
  const before = "prefix\n" + "x".repeat(12000) + "newly-configured-credential\nsuffix";
  const nextHandle = handleOf(f.store.project("mcp_lookup", before));
  const reopened = createToolOutputSpill({ ...f.options, secrets: ["newly-configured-credential"] });
  expect(collect(reopened, nextHandle).text).not.toContain("newly-configured-credential");
});

it("rejects foreign owners, arbitrary paths, invalid pages, symlinks, hardlinks and corrupt records", () => {
  const f = fixture(), handle = handleOf(f.store.project("read_file", "x".repeat(16000)));
  for (const binding of [{ projectId: "other" }, { runId: "other" }]) {
    expect(createToolOutputSpill({ ...f.options, ...binding }).read({ handle })).toMatchObject({ error: "SPILL_OWNER_MISMATCH" });
  }
  for (const handle of ["../value", "/etc/passwd", "file:///tmp/value", "spill_invalid"]) expect(f.store.read({ handle })).toHaveProperty("error");
  for (const page of [{ offset: -1 }, { offset: 999999 }, { offset: 1.5 }, { limit: 0 }, { limit: 16001 }, { directory: "/tmp" }]) expect(f.store.read({ handle, ...page })).toHaveProperty("error");
  const path = join(f.options.directory, handle + ".json"), external = join(f.root, "outside");
  writeFileSync(external, readFileSync(path)); rmSync(path); symlinkSync(external, path);
  expect(f.store.read({ handle })).toHaveProperty("error"); rmSync(path); linkSync(external, path);
  expect(f.store.read({ handle })).toHaveProperty("error"); rmSync(path); writeFileSync(path, "{}");
  expect(f.store.read({ handle })).toHaveProperty("error");
  rmSync(f.options.directory, { recursive: true }); symlinkSync(f.workspace, f.options.directory);
  expect(f.store.project("read_file", "x".repeat(16000))).toContain("SPILL_DIRECTORY"); expect(readdirSync(f.workspace)).toEqual([]);
});

it("records explicit truncation and expiry; quotas and write failures return safe bounded previews", () => {
  let time = Date.now();
  const f = fixture({ maxEntryBytes: 13000, maxEntries: 1, ttlMs: 10, now: () => time });
  const source = "🙂".repeat(10000);
  const handle = handleOf(f.store.project("read_file", source));
  const page = f.store.read({ handle }); expect(page).toMatchObject({ truncated: true });
  expect(Buffer.byteLength(collect(f.store, handle).text)).toBeLessThanOrEqual(13000);
  const full = f.store.project("read_file", source); expect(full).toContain("SPILL_QUOTA"); expect(full).not.toMatch(/spill_[a-f0-9]{32}/);
  expect(full.length).toBeLessThan(8000);
  time += 11; expect(f.store.read({ handle })).toMatchObject({ error: "SPILL_EXPIRED", nextOffset: null });
  const quota = fixture({ maxRunBytes: 200 }); expect(quota.store.project("read_file", source)).toContain("SPILL_QUOTA");
  const failure = fixture(); writeFileSync(failure.options.directory, "not a directory");
  expect(failure.store.project("read_file", source)).toContain("SPILL_WRITE_FAILED");
  const readonly = fixture(); mkdirSync(readonly.options.directory, { mode: 0o700 }); chmodSync(readonly.options.directory, 0o500);
  expect(readonly.store.project("read_file", source)).toContain("SPILL_WRITE_FAILED"); chmodSync(readonly.options.directory, 0o700);
});

it("keeps unconfigured execution bounded and never writes into the workspace", () => {
  const f = fixture(); const text = "退出码：0\n" + "x".repeat(100000) + "test-secret-sentinel";
  const preview = boundedToolOutput("run_command", text, { secrets: ["test-secret-sentinel"] });
  expect(preview).toMatch(/^退出码：0\n/); expect(preview).toContain("SPILL_NOT_CONFIGURED"); expect(preview.length).toBeLessThan(8000);
  expect(preview).not.toContain("test-secret-sentinel"); expect(existsSync(f.options.directory)).toBe(false);
  const unsafe = createToolOutputSpill({ ...f.options, directory: join(f.workspace, "spills") });
  expect(unsafe.project("read_file", text)).toContain("SPILL_DIRECTORY"); expect(readdirSync(f.workspace)).toEqual([]);
  for (const value of ["..", "../x", "x/y", "x\\y", ""]) expect(() => spillIdentitySegment(value)).toThrow();
  expect(spillIdentitySegment("project:a")).not.toBe(spillIdentitySegment("project_a"));
});
