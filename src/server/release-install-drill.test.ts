import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findUnpackedAppRoot } from "../../scripts/release-install-drill.mjs";

const directories: string[] = [];
afterEach(() => directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true })));

describe("release-install-drill findUnpackedAppRoot", () => {
  it("detects unpacked historical version directory such as specpilot-v0.0.9 instead of hardcoding current version", () => {
    const parentDir = mkdtempSync(join(tmpdir(), "specpilot-unpack-"));
    directories.push(parentDir);
    const oldRoot = join(parentDir, "specpilot-v0.0.9");
    mkdirSync(oldRoot, { recursive: true });
    writeFileSync(join(oldRoot, "package.json"), JSON.stringify({ name: "specpilot", version: "0.0.9" }));
    writeFileSync(join(oldRoot, "install.sh"), "#!/bin/sh\n");
    writeFileSync(join(oldRoot, "run.sh"), "#!/bin/sh\n");

    expect(findUnpackedAppRoot(parentDir)).toBe(oldRoot);
  });

  it("supports flat unpacked archive root when package.json, install.sh and run.sh sit directly in parentDir", () => {
    const parentDir = mkdtempSync(join(tmpdir(), "specpilot-unpack-flat-"));
    directories.push(parentDir);
    writeFileSync(join(parentDir, "package.json"), JSON.stringify({ name: "specpilot", version: "0.0.8" }));
    writeFileSync(join(parentDir, "install.sh"), "#!/bin/sh\n");
    writeFileSync(join(parentDir, "run.sh"), "#!/bin/sh\n");

    expect(findUnpackedAppRoot(parentDir)).toBe(parentDir);
  });

  it("fails clearly when unpacked directory misses required runtime entrypoints", () => {
    const parentDir = mkdtempSync(join(tmpdir(), "specpilot-unpack-invalid-"));
    directories.push(parentDir);
    mkdirSync(join(parentDir, "specpilot-v0.0.9"), { recursive: true });
    writeFileSync(join(parentDir, "specpilot-v0.0.9", "package.json"), "{}");

    expect(() => findUnpackedAppRoot(parentDir)).toThrow("未在");
  });
});
