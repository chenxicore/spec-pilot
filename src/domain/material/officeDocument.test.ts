import { describe, expect, it } from "vitest";
import { zipSync } from "fflate";
import { existsSync, readFileSync } from "node:fs";
import { extractDocxToMarkdown, extractXlsxToMarkdown, formatMarkdownTable, isOfficeDocument } from "./officeDocument";

describe("officeDocument parser", () => {
  it("detects office document extensions and mime types", () => {
    expect(isOfficeDocument("spec.docx")).toBe(true);
    expect(isOfficeDocument("table.xlsx")).toBe(true);
    expect(isOfficeDocument("file.txt")).toBe(false);
    expect(isOfficeDocument("doc", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")).toBe(true);
  });

  it("formats 2D string array into clean markdown table", () => {
    const table = formatMarkdownTable([
      ["产线", "产品", "目录"],
      ["网空", "RayScan", "sigcert"]
    ]);
    expect(table).toContain("| 产线 | 产品 | 目录 |");
    expect(table).toContain("| --- | --- | --- |");
    expect(table).toContain("| 网空 | RayScan | sigcert |");
  });

  it("rejects oversized Office entries before expanding them", () => {
    const zip = zipSync({ "xl/worksheets/sheet1.xml": new Uint8Array(21 * 1024 * 1024) });
    expect(() => extractXlsxToMarkdown(zip)).toThrow(/单个条目/);
  });

  const fixturePath = process.env.SPECPILOT_DOCX_FIXTURE || "";

  if (fixturePath && existsSync(fixturePath)) {
    it("extracts full text and all 47 embedded tables from real docx fixture", () => {
      const buffer = readFileSync(fixturePath);
      const result = extractDocxToMarkdown(buffer);

      expect(result.charCount).toBeGreaterThan(15000);
      expect(result.tableCount).toBeGreaterThanOrEqual(47);

      // Verify core domain sections are present
      expect(result.markdown).toContain("4. 产品目录管理");
      expect(result.markdown).toContain("4.1 产品目录树");
      expect(result.markdown).toContain("左侧面板");
      expect(result.markdown).toContain("产品目录树（支持搜索节点、展开/折叠、拖拽排序）");
      expect(result.markdown).toContain("5. 版本/规则库管理");
      expect(result.markdown).toContain("6. HW 规则库同步管理");
      expect(result.markdown).toContain("7. 设备管理");
      expect(result.markdown).toContain("8. 权限管理");
      expect(result.markdown).toContain("9. 审计日志管理");
      expect(result.markdown).toContain("产线（L1）");
    });
  }
});
