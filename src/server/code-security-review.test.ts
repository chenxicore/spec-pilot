// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkspaceCheckpoint } from "./workspaceCheckpoint";
import { containsCredentialMarker, reviewCodeSecurityFiles, reviewWorkspaceSecurity } from "./code-security-review";

const roots: string[] = [];
function workspace() {
  const root = mkdtempSync(join(tmpdir(), "specpilot-code-review-"));
  roots.push(root);
  const work = join(root, "app"), checkpoints = join(root, "checkpoints");
  mkdirSync(work);
  vi.stubEnv("SPECPILOT_CHECKPOINT_DIR", checkpoints);
  return { work, checkpoints, root };
}
afterEach(() => { vi.unstubAllEnvs(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });

const source = (content: string, path = "src/app.js") => ({ path, content });
const dom = "preview.innerHTML = input.value;";
const safeDom = "preview.textContent = input.value;";
const inertToken = "sk_live_" + "A".repeat(32);
describe("candidate code security", () => {
  it("identifies direct input flows without running candidate code", () => {
    const review = reviewCodeSecurityFiles([source([dom, "eval(req.body.expression);"].join("\n"))]);
    expect(review).toMatchObject({ status: "failed", findings: [
      { rule: "dom-html-input", line: 1 }, { rule: "dynamic-code-input", line: 2 }
    ] });
    expect(JSON.stringify(review)).not.toContain("req.body.expression");
  });

  it("skips static HTML, sanitized inputs, comments and strings", () => {
    const content = [safeDom, "view.innerHTML = sanitize(input.value);", "view.innerHTML = '<b>static</b>';",
      "/* " + dom + " */", "// eval(req.body.expression);", JSON.stringify(dom)].join("\n");
    const document = "<p>" + dom + "</p><!-- <script>" + dom + "</script> --><script type='text/plain'>" + dom + "</script>";
    expect(reviewCodeSecurityFiles([source(content), source(document, "index.html")])).toMatchObject({ status: "passed", findings: [] });
  });

  it("checks delivered scripts in HTML and nested distribution directories", () => {
    const after = [source("<!doctype html>\n<script>\n" + dom + "\n</script>", "index.html"),
      { path: "dist/client.js", content: Buffer.from(dom).toString("base64"), encoding: "base64" }];
    expect(reviewCodeSecurityFiles(after)).toMatchObject({ status: "failed", findings: [
      { path: "dist/client.js", line: 1 }, { path: "index.html", line: 3 }
    ] });
  });

  it("redacts secret contents and names and requires private-key material", () => {
    const privateKey = ["-----BEGIN PRIVATE KEY-----", "A".repeat(64), "-----END PRIVATE KEY-----"].join("\n");
    const review = reviewCodeSecurityFiles([source("SERVICE_TOKEN=" + inertToken, ".env"), source(privateKey, inertToken + ".key")]);
    expect(review.findings.map(item => item.rule)).toEqual(["provider-secret", "private-key"]);
    expect(JSON.stringify(review)).not.toContain(inertToken);
    expect(JSON.stringify(review)).not.toContain("A".repeat(40));
    expect(containsCredentialMarker("-" + inertToken)).toBe(true);
    expect(containsCredentialMarker("+-----END PRIVATE KEY-----")).toBe(true);
    expect(containsCredentialMarker("SERVICE_TOKEN=process.env.SERVICE_TOKEN")).toBe(false);
    expect(reviewCodeSecurityFiles([source("-----BEGIN PRIVATE KEY-----\nexample\n-----END PRIVATE KEY-----", "sample.pem")]).status).toBe("passed");
  });

  it("finds additions against the same path and carries forward neither deleted nor existing defects", () => {
    const review = reviewCodeSecurityFiles([source("\n" + dom + "\n" + dom)], [source(dom)]);
    expect(review.findings).toHaveLength(1);
    expect(review.findings[0].line).toBe(3);
    expect(reviewCodeSecurityFiles([source(safeDom)], [source(dom)]).status).toBe("passed");
    expect(reviewCodeSecurityFiles([], [source(dom)]).findings).toEqual([]);
    expect(reviewCodeSecurityFiles([source(dom.replace("preview.", "notification."))], [source(dom)]).status).toBe("failed");
  });

  it("checks a long multiline key through its terminator and treats a clipped candidate as unverified", () => {
    const body = ("A".repeat(64) + "\n").repeat(12000);
    const prefix = "-----BEGIN PRIVATE KEY-----\n" + body;
    expect(reviewCodeSecurityFiles([source(prefix, "candidate.pem")]).status).toBe("unverified");
    expect(reviewCodeSecurityFiles([source(prefix + "-----END PRIVATE KEY-----", "candidate.pem")])).toMatchObject({
      status: "failed", findings: [{ rule: "private-key", line: 1 }]
    });
  });

  it("returns unverified for duplicate, oversized, or malformed inputs", () => {
    for (const files of [[source(dom), source(safeDom)], [source("x".repeat(1024 * 1024 + 1))],
      [source("a", "../app.js")], [{ ...source("%%%"), encoding: "base64" }]]) {
      expect(reviewCodeSecurityFiles(files)).toMatchObject({ status: "unverified", fingerprint: "" });
    }
  });

  it("uses complete checkpoint source beyond the displayed diff and binds the exact candidate", () => {
    const { work } = workspace();
    const padding = "// padding\n".repeat(9000);
    writeFileSync(join(work, "app.js"), padding);
    writeFileSync(join(work, "old.js"), dom);
    const cp = createWorkspaceCheckpoint("p", work);
    writeFileSync(join(work, "old.js"), "\n" + dom);
    writeFileSync(join(work, "app.js"), padding + dom);
    const failed = reviewWorkspaceSecurity("p", cp.id, work);
    expect(failed).toMatchObject({ status: "failed", findings: [{ path: "app.js", line: 9001 }] });
    writeFileSync(join(work, "app.js"), padding + safeDom);
    const passed = reviewWorkspaceSecurity("p", cp.id, work);
    expect(passed.status).toBe("passed");
    expect(passed.fingerprint).not.toBe(failed.fingerprint);
    expect(reviewWorkspaceSecurity("p", cp.id, work).fingerprint).toBe(passed.fingerprint);
    rmSync(join(work, "old.js"));
    expect(reviewWorkspaceSecurity("p", cp.id, work).fingerprint).not.toBe(passed.fingerprint);
  });

  it("checks a legacy baseline-less workspace, skips build caches and rejects a named missing or damaged checkpoint", () => {
    const { work, checkpoints } = workspace();
    writeFileSync(join(work, "app.js"), dom);
    mkdirSync(join(work, "node_modules"));
    writeFileSync(join(work, "node_modules", "app.js"), dom);
    expect(reviewWorkspaceSecurity("p", "", work).findings).toHaveLength(1);
    expect(reviewWorkspaceSecurity("p", "does-not-exist", work).status).toBe("unverified");
    const cp = createWorkspaceCheckpoint("p", work);
    writeFileSync(join(work, "app.js"), safeDom);
    writeFileSync(join(checkpoints, "p", cp.id, "files", "app.js"), "damaged");
    expect(reviewWorkspaceSecurity("p", cp.id, work).status).toBe("unverified");
  });

  it("declines symlinks and oversized files without reading outside the workspace", () => {
    const { work, root } = workspace();
    const cp = createWorkspaceCheckpoint("p", work);
    writeFileSync(join(root, "outside.js"), dom);
    symlinkSync(join(root, "outside.js"), join(work, "link.js"));
    expect(reviewWorkspaceSecurity("p", cp.id, work).status).toBe("unverified");
    rmSync(join(work, "link.js"));
    writeFileSync(join(work, "big.js"), "x".repeat(1024 * 1024 + 1));
    expect(reviewWorkspaceSecurity("p", cp.id, work).status).toBe("unverified");
  });
});
