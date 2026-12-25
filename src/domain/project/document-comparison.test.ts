import { describe, expect, it } from "vitest";
import { compareDocumentSections } from "./document-comparison";
const doc = (...lines: string[]) => ({ title: "需求说明", lines });

describe("document version comparison", () => {
  it("reports changed paragraphs in their own section, preserving unchanged middle paragraphs and tables", () => {
    const table = "| 输入 | 结果 |\n| --- | --- |\n| A | B |";
    const before = doc("# 正文\n\n## 使用\n\n起步\n\n保留本段\n\n结尾\n\n" + table + "\n\n## 验收\n\n不变");
    const after = doc("# 正文\n\n## 使用\n\n新起步\n\n保留本段\n\n新结尾\n\n" + table + "\n\n## 验收\n\n不变");
    expect(compareDocumentSections(before, after)).toEqual([{ title:"使用",kind:"修改",before:"起步\n\n结尾",after:"新起步\n\n新结尾" }]);
  });
  it("handles old sections, full additions/removals, and restored identical content", () => {
    const before = doc("【如何使用】打开文件。","【风险边界】原始数据保留。");
    expect(compareDocumentSections(before, doc("### 如何使用\n\n打开文件。\n\n### 风险边界\n\n原始数据保留。"))).toEqual([]);
    expect(compareDocumentSections(before,doc("【如何使用】打开文件。","【首次试跑】请使用样本。")).map(x=>[x.title,x.kind])).toEqual([["首次试跑","新增"],["风险边界","移除"]]);
  });
  it("detects section moves and does not mistake fenced input for a heading", () => {
    const piece = "## 输入\n\n````md\n# 原始数据\n\n```\n````";
    const other = "## 输出\n\n结果";
    const result = compareDocumentSections(doc(piece,other),doc(other,piece.replace("原始数据","变动")));
    expect(result.map(x=>x.kind)).toEqual(["调序","修改"]);
    expect(result[1].title).toBe("输入"); expect(result[1].after).toContain("# 变动\n\n```");
  });
});
