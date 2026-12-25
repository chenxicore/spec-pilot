import { describe, expect, it } from "vitest";
import { companyTemplateCapability, companyTemplateManifest, normalizeCompanyTemplateFiles } from "./companyTemplate";

describe("company template normalization", () => {
  it("preserves relative source paths and identifies engineering rules", () => {
    const files = normalizeCompanyTemplateFiles([
      { path: "src/App.tsx", mimeType: "text/plain", content: "export default function App() {}" },
      { path: "package.json", mimeType: "application/json", content: '{"dependencies":{"react":"*"}}' }
    ]);
    expect(files.map((file) => file.path)).toEqual(["src/App.tsx", "package.json"]);
    expect(companyTemplateCapability(files)).toBe("code");
    expect(companyTemplateManifest(files, { preserve: ["公司组件"], replace: ["示例业务"] })).toEqual(expect.objectContaining({ framework: "React", preserve: ["公司组件"], replace: ["示例业务"] }));
  });
  it.each(["../escape.ts", "/absolute.ts", "src/../../escape.ts", "node_modules/pkg/index.js", "src//App.tsx"])("rejects unsafe path %s", (path) => {
    expect(() => normalizeCompanyTemplateFiles([{ path, mimeType: "text/plain", content: "x" }])).toThrow();
  });
  it("rejects malformed base64 and oversized source", () => {
    expect(() => normalizeCompanyTemplateFiles([{ path: "image.png", mimeType: "image/png", content: "abc!", encoding: "base64" }])).toThrow(/编码/);
    expect(() => normalizeCompanyTemplateFiles([{ path: "src/large.ts", mimeType: "text/plain", content: "x".repeat(8 * 1024 * 1024 + 1) }])).toThrow(/大小/);
  });
  it("treats image-only input as visual reference", () => {
    expect(companyTemplateCapability(normalizeCompanyTemplateFiles([{ path: "prototype.png", mimeType: "image/png", content: Buffer.from("image").toString("base64"), encoding: "base64" }]))).toBe("visual");
  });
  it("keeps screenshots with a README as visual reference", () => {
    const files = normalizeCompanyTemplateFiles([{ path: "screens/home.png", mimeType: "image/png", content: Buffer.from("image").toString("base64"), encoding: "base64" }, { path: "README.md", mimeType: "text/plain", content: "布局说明" }]);
    expect(companyTemplateCapability(files)).toBe("visual");
  });
  it("removes only a wrapping upload directory so the engineering root is usable", () => {
    const files = normalizeCompanyTemplateFiles([{ path: "company-ui/package.json", mimeType: "application/json", content: '{"dependencies":{"react":"*"}}' }, { path: "company-ui/src/App.tsx", mimeType: "text/plain", content: "export {}" }]);
    expect(files.map((file) => file.path)).toEqual(["package.json", "src/App.tsx"]);
    expect(companyTemplateManifest(files, {}).framework).toBe("React");
    expect(() => normalizeCompanyTemplateFiles([{ path: "../package.json", mimeType: "application/json", content: "{}" }, { path: "../src/App.tsx", mimeType: "text/plain", content: "x" }])).toThrow(/路径/);
  });
});

describe("engine source templates", () => {
  it("accepts and identifies common engine languages and build manifests", () => {
    const rust = normalizeCompanyTemplateFiles([{ path: "engine/Cargo.toml", mimeType: "text/plain", content: "[package]" }, { path: "engine/src/lib.rs", mimeType: "text/plain", content: "pub fn run() {}" }]);
    expect(companyTemplateCapability(rust)).toBe("code");
    expect(companyTemplateManifest(rust, {}).framework).toBe("Rust");
    const python = normalizeCompanyTemplateFiles([{ path: "engine/pyproject.toml", mimeType: "text/plain", content: "[project]" }, { path: "engine/src/engine.py", mimeType: "text/plain", content: "def run(): pass" }]);
    expect(companyTemplateCapability(python)).toBe("code");
    expect(companyTemplateManifest(python, {}).framework).toBe("Python");
  });
});
