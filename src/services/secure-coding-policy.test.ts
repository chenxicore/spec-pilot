// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, readFileSync: vi.fn(fs.readFileSync) };
});
import { readFileSync } from "node:fs";
import { secureCodingInstructions } from "./secure-coding-policy";

afterEach(() => vi.clearAllMocks());
it("stops generation when the installed policy is missing, empty, or replaced with a different skill", () => {
  vi.mocked(readFileSync).mockImplementationOnce(() => { throw new Error("missing file"); });
  expect(secureCodingInstructions).toThrow("已停止代码生成");
  for (const source of ["", "---\nname: optional\nversion: 1\n---\nbody", "---\nname: security-specialty-audit\nversion: 1\n---\n  "]) {
    vi.mocked(readFileSync).mockReturnValueOnce(source);
    expect(secureCodingInstructions).toThrow("已停止代码生成");
  }
});
