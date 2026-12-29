// @vitest-environment node
import { execFileSync } from "node:child_process";
import { chmodSync, statSync, existsSync, mkdtempSync, mkdirSync, realpathSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import type { Project, AppSettings } from "../domain/project/types";
import { containsCredentialMarker } from "./process/credential-markers.mjs";
import { cleanToolOutput } from "../services/tool-output-spill";
import { createReadonlyContextBundle } from "../services/readonly-context-bundle";
import { freezeMessageReferences, readMessageReferences } from "./conversation-input-context";
import { prepareWorkspaceArchive } from "./workspaceFiles";
import { publicWorkspaceRevision } from "../services/workspace-evidence-output";
import { createPublicEventJournal, readPublicEvents } from "./process/public-event-journal.mjs";
import { redactAgentCallText } from "./process/agent-call-records.mjs";
import { captureWorkspaceTurn, changesSinceWorkspaceTurn, frozenWorkspaceFile, recordWorkspaceBaseline, restoreWorkspaceTurn } from "./workspace-turn-files";

it.each(["bytes", "files"])("rejects the snapshot %s limit without writing a partial baseline", limit => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "workspace-turn-limit-")));
  try {
    const root = join(folder, "repo"), journal = join(folder, "turn");
    mkdirSync(root);
    if (limit === "bytes") {
      const path = join(root, "large.bin");
      writeFileSync(path, "");
      truncateSync(path, 64 * 1024 * 1024 + 1);
    } else {
      for (let index = 0; index < 6001; index++) writeFileSync(join(root, String(index)), "");
    }
    expect(() => recordWorkspaceBaseline(journal, root, [], { files: 6000, fileBytes: 64 * 1024 * 1024, bytes: 64 * 1024 * 1024 })).toThrow(expect.objectContaining({ code: "WORKSPACE_SNAPSHOT_LIMIT" }));
    expect(existsSync(join(journal, "before"))).toBe(false);
  } finally { rmSync(folder, { force: true, recursive: true }); }
});

it("captures a document and scoped diff, then keeps unrelated changes during rollback", async () => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "workspace-turn-")));
  const root = join(folder, "repo"), journal = join(folder, "turn");
  try {
    mkdirSync(root);
    writeFileSync(join(root, "main.ts"), "const localDraft = 1;\n");
    recordWorkspaceBaseline(journal, root);
    writeFileSync(join(root, "main.ts"), "const localDraft = 2;\n");
    writeFileSync(join(root, "GUIDE.md"), "# Guide\n");
    const evidence = await captureWorkspaceTurn(journal, root);
    expect(evidence.documents).toEqual(["GUIDE.md"]);
    expect(evidence.files.map(file => file.path)).toEqual(["GUIDE.md", "main.ts"]);
    expect(frozenWorkspaceFile(journal, "GUIDE.md")?.bytes.toString()).toBe("# Guide\n");
    writeFileSync(join(root, "unrelated.txt"), "local work");
    writeFileSync(join(root, "main.ts"), "const localDraft = 3;\n");
    expect(() => restoreWorkspaceTurn(journal, root)).toThrow("后来有新变化");
    expect(readFileSync(join(root, "GUIDE.md"), "utf8")).toBe("# Guide\n");
    writeFileSync(join(root, "main.ts"), "const localDraft = 2;\n");
    restoreWorkspaceTurn(journal, root);
    expect(readFileSync(join(root, "main.ts"), "utf8")).toBe("const localDraft = 1;\n");
    expect(readFileSync(join(root, "unrelated.txt"), "utf8")).toBe("local work");
    expect(() => readFileSync(join(root, "GUIDE.md"))).toThrow();
  } finally { rmSync(folder, { force: true, recursive: true }); }
});

it("skips generated directories while preserving versioned vendor files", async () => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "workspace-turn-")));
  const root = join(folder, "repo"), journal = join(folder, "turn");
  try {
    mkdirSync(root);
    for (const directory of ["vendor", "dist", "build", ".venv", "target"]) mkdirSync(join(root, directory));
    execFileSync("git", ["init", "--quiet"], { cwd: root });
    const versioned = join(root, "vendor", "managed.ts");
    writeFileSync(versioned, "export const value = 1;");
    execFileSync("git", ["add", "--", "vendor/managed.ts"], { cwd: root });
    recordWorkspaceBaseline(journal, root);
    for (const directory of ["vendor", "dist", "build", ".venv", "target"]) writeFileSync(join(root, directory, "generated.js"), "generated");
    writeFileSync(versioned, "export const value = 2;");
    expect((await captureWorkspaceTurn(journal, root)).files.map(file => file.path)).toEqual(["vendor/managed.ts"]);
    restoreWorkspaceTurn(journal, root);
    expect(readFileSync(versioned, "utf8")).toContain("value = 1");
    expect(readFileSync(join(root, "dist", "generated.js"), "utf8")).toBe("generated");
  } finally { rmSync(folder, { force: true, recursive: true }); }
});

it("replays rollback paths against a newer snapshot while keeping later manual edits detectable", async () => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "workspace-turn-")));
  const root = join(folder, "repo"), older = join(folder, "older"), latest = join(folder, "latest"), next = join(folder, "next");
  try {
    mkdirSync(root);
    writeFileSync(join(root, "existing.txt"), "original");
    recordWorkspaceBaseline(older, root);
    writeFileSync(join(root, "existing.txt"), "old turn changed this");
    writeFileSync(join(root, "introduced.txt"), "old turn added this");
    const olderEvidence = await captureWorkspaceTurn(older, root);
    recordWorkspaceBaseline(latest, root);
    writeFileSync(join(root, "other.txt"), "newer turn");
    await captureWorkspaceTurn(latest, root);
    restoreWorkspaceTurn(older, root);
    writeFileSync(join(root, "existing.txt"), "user edit after rollback");
    recordWorkspaceBaseline(next, root);
    const rollbacks = [{ directory: older, paths: olderEvidence.files.map(file => file.path) }];
    expect(changesSinceWorkspaceTurn(next, latest, rollbacks)).toEqual({ count: 1, paths: ["existing.txt"] });
    expect(readFileSync(join(root, "other.txt"), "utf8")).toBe("newer turn");
  } finally { rmSync(folder, { force: true, recursive: true }); }
});

it("withholds configured credentials and common credential formats from stored files, previews and rollback", async () => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "workspace-credential-test-")));
  const root = join(folder, "repo"), journal = join(folder, "turn");
  try {
    mkdirSync(root);
    const configured = "audit-configured-inert-sentinel";
    const secrets = [configured];
    const markers = [
      "AKIA" + "X".repeat(16),
      "sk-ant-" + "audit".repeat(9),
      'api_key="' + "sample".repeat(8) + '"',
      configured
    ];
    writeFileSync(join(root, "GUIDE.md"), configured);
    recordWorkspaceBaseline(journal, root, secrets);
    expect(JSON.parse(readFileSync(join(journal, "before", "manifest.json"), "utf8"))).toMatchObject([{ withheld: true }]);
    expect(() => readFileSync(join(journal, "before", "0"))).toThrow();
    writeFileSync(join(root, "GUIDE.md"), "# Updated guide");
    for (const [index, marker] of markers.entries()) writeFileSync(join(root, "docs-" + index + ".md"), marker);
    const evidence = await captureWorkspaceTurn(journal, root, undefined, false, secrets);
    expect(evidence.security).toBe("failed");
    expect(evidence.documents).toEqual([]);
    for (const [index, marker] of markers.entries()) {
      expect(JSON.stringify(evidence)).not.toContain(marker);
      expect(frozenWorkspaceFile(journal, "docs-" + index + ".md", secrets)).toBeUndefined();
    }
    expect(JSON.parse(readFileSync(join(journal, "after", "manifest.json"), "utf8")).filter((item: { withheld?: boolean }) => item.withheld)).toHaveLength(markers.length);
    expect(() => restoreWorkspaceTurn(journal, root, secrets)).toThrow("原文件含凭据");
    expect(readFileSync(join(root, "GUIDE.md"), "utf8")).toBe("# Updated guide");
  } finally { rmSync(folder, { force: true, recursive: true }); }
});

it("preserves the original permission bits and does not report a restored file as an IDE edit", async () => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "workspace-mode-")));
  const root = join(folder, "repo"), turn = join(folder, "turn"), next = join(folder, "next");
  try {
    mkdirSync(root);
    const file = join(root, "script.sh");
    writeFileSync(file, "before");
    chmodSync(file, 0o777);
    recordWorkspaceBaseline(turn, root);
    writeFileSync(file, "after");
    chmodSync(file, 0o700);
    await captureWorkspaceTurn(turn, root);
    const mask = process.umask(0o077);
    try { restoreWorkspaceTurn(turn, root); } finally { process.umask(mask); }
    expect(readFileSync(file, "utf8")).toBe("before");
    expect(statSync(file).mode & 0o777).toBe(0o777);
    recordWorkspaceBaseline(next, root);
    expect(changesSinceWorkspaceTurn(next, turn, [{ directory: turn, paths: ["script.sh"] }])).toEqual({ count: 0, paths: [] });
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

it("shares unchanged frozen bytes across turns without aliasing the user's working files", async () => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "workspace-turn-links-")));
  try {
    const root = join(folder, "repo"), first = join(folder, "first"), second = join(folder, "second");
    mkdirSync(root);
    writeFileSync(join(root, "main.ts"), "original");
    recordWorkspaceBaseline(first, root);
    await captureWorkspaceTurn(first, root);
    recordWorkspaceBaseline(second, root, [], undefined, first);
    expect(statSync(join(second, "before/0")).ino).toBe(statSync(join(first, "before/0")).ino);
    writeFileSync(join(root, "main.ts"), "updated");
    await captureWorkspaceTurn(second, root);
    expect(readFileSync(join(first, "after/0"), "utf8")).toBe("original");
    restoreWorkspaceTurn(second, root);
    expect(readFileSync(join(root, "main.ts"), "utf8")).toBe("original");
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

const authSource = [
  "const codeLines = new Set(tokens.map(token => token.line))",
  "if (token === expected) return true; password == null; token !== expected;",
  "createToken = (name, value) => name;",
  "const token = req.headers.authorization; this.token = token; return { token: nextToken };",
  "type Auth = { token: string; password?: string };",
  'let password = ""; const cfg = { secret: false, cookie: true };',
  'const mime = { "application/vnd.etsi.timestamp-token": {} };',
  "const require_cookie = () => {};",
  "// Authorization: Bearer token",
  "// Basic authentication",
].join("\n");

it("freezes and reopens normal auth code without relaxing control character or decoded JSON checks", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "workspace-reference-")));
  try {
    const service = {
      get: () => ({ id: "p" } as Project),
      settingsForProject: () => ({ modelApiKey: "explicit-test-value" } as AppSettings),
      downloadProjectMaterial: () => { throw new Error("Unexpected material request"); },
    };
    const freeze = (content: string, id = crypto.randomUUID()) =>
      freezeMessageReferences(service, {} as Parameters<typeof freezeMessageReferences>[1], root, "p", id,
        { attachments: [{ kind: "snippet", label: "source", content }] });
    const id = crypto.randomUUID();
    await freeze(authSource, id);
    const [file] = readMessageReferences(root, id, "p", []);
    expect(Buffer.from(file.base64, "base64").toString()).toContain(authSource);
    await expect(freeze("text\u202e")).rejects.toThrow();
    await expect(freeze("explicit-test-value")).rejects.toThrow();
    await expect(freeze('token="real_secret_value_123456"')).rejects.toThrow();
    const path = join(root, "message-references", id + ".json");
    const snapshot = JSON.parse(readFileSync(path, "utf8"));
    snapshot.entries[0].base64 = Buffer.from('{"to\\u006ben":"assigned-value"}').toString("base64");
    writeFileSync(path, JSON.stringify(snapshot));
    expect(() => readMessageReferences(root, id, "p", [])).toThrow();
  } finally { rmSync(root, { force: true, recursive: true }); }
});

it("keeps JS operators intact but withholds credential fields in history, frozen downloads, ZIP and event replay", async () => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "workspace-operators-")));
  const root = join(folder, "repo"), journal = join(folder, "turn"), events = join(folder, "events");
  const secrets = ["explicit-test-value"];
  const source = "tokens.map(token => token.line); if (token===expectedLongIdentifier) return password == null; secret !== null;";
  const jwt = "eyJ" + "a".repeat(20) + "." + "b".repeat(20) + "." + "c".repeat(20);
  const cases = [
    [jwt, jwt], ["Authorization: Bearer " + jwt, jwt], ["AKIA" + "X".repeat(16), "X".repeat(16)],
    ["Authorization: Basic ZGVtbzpwYXNz", "ZGVtbzpwYXNz"], ["Authorization: Bearer token-abc", "token-abc"],
    ['token="real_secret_value_123456"', "real_secret_value_123456"],
    ["https://example.org/?signature=opaque123", "opaque123"],
    ["token=xxx", "xxx"], ['token: "xxx"', "xxx"], ['password="123456"', "123456"],
    ["<p>password=abcdefghij1234567890</p>", "abcdefghij1234567890"],
    ["password=hunter2", "hunter2"], ["api_key: abcdef1234567890", "abcdef1234567890"],
    ["Authorization: Bearer xyz", "xyz"], ["https://demo:pass@example.org", "demo:pass"],
    ["https://example.org/?signature=opaque", "opaque"], ["sk-" + "a".repeat(24), "a".repeat(24)],
    ["ghp_" + "b".repeat(36), "b".repeat(36)], [secrets[0], secrets[0]],
    ["-----BEGIN PRIVATE KEY-----\nprivate-test-value\n-----END PRIVATE KEY-----", "private-test-value"],
  ];
  try {
    mkdirSync(root);
    recordWorkspaceBaseline(journal, root, secrets);
    const stream = createPublicEventJournal(events, secrets);
    const bundle = createReadonlyContextBundle(secrets);
    const files = [source, ...cases.map(([value]) => value), authSource].map((diff, i) => {
      const path = i + ".js";
      writeFileSync(join(root, path), diff);
      stream.append({ type: "reply", replace: true, text: diff });
      return { path, diff, binary: false, type: "added" as const };
    });
    const evidence = await captureWorkspaceTurn(journal, root, undefined, false, secrets);
    const historical = publicWorkspaceRevision({
      id: "revision", projectId: "sample", affectedDeliverables: [], createdAt: "", request: "",
      workspaceTurn: { ...evidence, files },
    }, secrets).workspaceTurn!;
    const replay = readPublicEvents<{ text: string }>(events);
    const authPath = files.at(-1)!.path;
    expect(prepareWorkspaceArchive(root, secrets)?.files.map(f => f.path).sort()).toEqual(["0.js", authPath]);
    expect(historical.files.at(-1)?.diff).toBe(authSource);
    expect(frozenWorkspaceFile(journal, authPath, secrets)).toBeDefined();
    expect(replay.at(-1)?.text).toContain("createToken = (name, value) => name;");
    expect(replay.at(-1)?.text).toContain('"application/vnd.etsi.timestamp-token": {}');
    expect(historical.files[0].diff).toBe(source);
    expect(replay[0].text).toBe(source);
    expect(frozenWorkspaceFile(journal, "0.js", secrets)).toBeDefined();
    for (const [i, [value, sensitive]] of cases.entries()) {
      expect(historical.files[i+1].diff).toBe("差异待检查");
      expect(frozenWorkspaceFile(journal, (i+1) + ".js", secrets)).toBeUndefined();
      expect(replay[i+1].text).toBe(redactAgentCallText(value, secrets));
      expect(replay[i+1].text).not.toContain(sensitive);
      expect(containsCredentialMarker(replay[i+1].text, secrets)).toBe(false);
      expect(cleanToolOutput(value, secrets).text).toBe(replay[i+1].text);
      expect(bundle.clean(value)).toBe(replay[i+1].text);
    }
  } finally { rmSync(folder, { force: true, recursive: true }); }
});
