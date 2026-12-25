import { strFromU8, unzipSync, type UnzipFileInfo } from "fflate";

const MAX_OFFICE_ARCHIVE_BYTES = 50 * 1024 * 1024;
const MAX_OFFICE_ENTRIES = 2_000;
const MAX_OFFICE_ENTRY_BYTES = 20 * 1024 * 1024;
const MAX_OFFICE_TOTAL_BYTES = 100 * 1024 * 1024;

/** Extract only the Office XML we consume, with both compressed and expanded
 * budgets. This prevents a crafted ZIP from turning material ingestion into a
 * memory/CPU allocation sink. */
function safeUnzipOffice(buffer: Uint8Array, kind: "xlsx" | "docx") {
  if (buffer.byteLength > MAX_OFFICE_ARCHIVE_BYTES) throw new Error("Office 压缩包超过 50 MiB 上限");
  let entries = 0;
  const allowed = (name: string) => kind === "xlsx"
    ? name === "xl/sharedStrings.xml" || /^xl\/worksheets\/sheet\d+\.xml$/i.test(name)
    : name === "word/document.xml" || name === "word/_rels/document.xml.rels" || /^word\/embeddings\/[^/]+\.(xlsx|bin)$/i.test(name);
  const unzipped = unzipSync(buffer, {
    filter(file: UnzipFileInfo) {
      entries++;
      if (entries > MAX_OFFICE_ENTRIES) throw new Error("Office 压缩包条目超过 2000 个上限");
      if (file.originalSize > MAX_OFFICE_ENTRY_BYTES) throw new Error("Office 压缩包单个条目超过 20 MiB 上限");
      return allowed(file.name);
    }
  });
  let total = 0;
  for (const bytes of Object.values(unzipped)) {
    total += bytes.byteLength;
    if (total > MAX_OFFICE_TOTAL_BYTES) throw new Error("Office 压缩包解压内容超过 100 MiB 上限");
  }
  return unzipped;
}

export interface DocxExtractionResult {
  markdown: string;
  tableCount: number;
  charCount: number;
}

export interface XlsxExtractionResult {
  markdown: string;
  sheetCount: number;
  rowCount: number;
}

export function isOfficeDocument(name: string, mimeType = ""): boolean {
  if (mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
      mimeType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") {
    return true;
  }
  return /\.(docx|xlsx)$/i.test(name);
}

export function formatMarkdownTable(rows: string[][]): string {
  if (!rows || rows.length === 0) return "";
  const maxCols = Math.max(...rows.map((r) => r.length));
  if (maxCols === 0) return "";
  const padded = rows.map((r) => {
    const copy = [...r];
    while (copy.length < maxCols) copy.push("");
    return copy.map((c) => (c || "").replace(/[\r\n]+/g, " ").replace(/\|/g, "\\|").trim());
  });
  const header = padded[0];
  const separator = header.map(() => "---");
  const body = padded.slice(1);
  const lines = [
    "| " + header.join(" | ") + " |",
    "| " + separator.join(" | ") + " |",
    ...body.map((r) => "| " + r.join(" | ") + " |")
  ];
  return "\n\n" + lines.join("\n") + "\n\n";
}

export function parseXlsxRows(buffer: Uint8Array): string[][] {
  const xz = safeUnzipOffice(buffer, "xlsx");
  const strings: string[] = [];
  if (xz["xl/sharedStrings.xml"]) {
    const sXml = strFromU8(xz["xl/sharedStrings.xml"]);
    const sMatches = sXml.match(/<t\b[^>]*>([\s\S]*?)<\/t>/g) || [];
    for (const m of sMatches) {
      strings.push(m.replace(/<t\b[^>]*>|<\/t>/g, ""));
    }
  }
  const sheetPath = Object.keys(xz).find((k) => k.startsWith("xl/worksheets/sheet") && k.endsWith(".xml"));
  if (!sheetPath || !xz[sheetPath]) return [];
  const sheetXml = strFromU8(xz[sheetPath]);
  const rows: string[][] = [];
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
    const cells: string[] = [];
    const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    let cMatch: RegExpExecArray | null;
    while ((cMatch = cellRegex.exec(rowMatch[1])) !== null) {
      const attrs = cMatch[1];
      const body = cMatch[2];
      const isShared = attrs.includes('t="s"');
      const vMatch = body.match(/<v>([\s\S]*?)<\/v>/);
      if (vMatch) {
        const val = vMatch[1];
        cells.push(isShared ? (strings[parseInt(val, 10)] || "") : val);
      } else {
        const tMatch = body.match(/<t\b[^>]*>([\s\S]*?)<\/t>/);
        cells.push(tMatch ? tMatch[1] : "");
      }
    }
    if (cells.some((c) => c.trim())) rows.push(cells);
  }
  return rows;
}

export function extractXlsxToMarkdown(buffer: Uint8Array): XlsxExtractionResult {
  const rows = parseXlsxRows(buffer);
  const markdown = formatMarkdownTable(rows);
  return {
    markdown,
    sheetCount: rows.length ? 1 : 0,
    rowCount: rows.length
  };
}

export function extractDocxToMarkdown(buffer: Uint8Array): DocxExtractionResult {
  const unzipped = safeUnzipOffice(buffer, "docx");
  const relsXml = unzipped["word/_rels/document.xml.rels"] ? strFromU8(unzipped["word/_rels/document.xml.rels"]) : "";
  const rIdToTarget: Record<string, string> = {};
  const relRegex = /Id="([^"]+)"[^>]*Target="([^"]+)"/g;
  let rm: RegExpExecArray | null;
  while ((rm = relRegex.exec(relsXml)) !== null) {
    rIdToTarget[rm[1]] = rm[2];
  }

  // Pre-parse all embedded tables from relationships
  const targetToTable: Record<string, string> = {};
  for (const [rId, target] of Object.entries(rIdToTarget)) {
    const cleanTarget = target.startsWith("embeddings/") ? "word/" + target : target;
    if (unzipped[cleanTarget] && (cleanTarget.endsWith(".xlsx") || cleanTarget.endsWith(".bin"))) {
      try {
        const rows = parseXlsxRows(unzipped[cleanTarget]);
        if (rows.length > 0) {
          targetToTable[rId] = formatMarkdownTable(rows);
        }
      } catch {
        // Ignore unparseable embeddings
      }
    }
  }

  const docXml = unzipped["word/document.xml"] ? strFromU8(unzipped["word/document.xml"]) : "";
  if (!docXml) {
    return { markdown: "", tableCount: 0, charCount: 0 };
  }

  const elementRegex = /<(w:p|w:tbl)\b[\s\S]*?<\/\1>/g;
  let em: RegExpExecArray | null;
  const output: string[] = [];
  let tableCount = 0;

  while ((em = elementRegex.exec(docXml)) !== null) {
    const tag = em[1];
    const xml = em[0];

    if (tag === "w:p") {
      // Check for embedded OLE object relationships
      const allRIds = [...xml.matchAll(/\br:id="([^"]+)"/g)].map((m) => m[1]);
      for (const rId of allRIds) {
        if (targetToTable[rId]) {
          output.push(targetToTable[rId]);
          tableCount++;
          break;
        }
      }

      // Extract text runs
      const tMatches = xml.match(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g);
      let text = "";
      if (tMatches) {
        text = tMatches.map((m) => m.replace(/<w:t\b[^>]*>|<\/w:t>/g, "")).join("").trim();
      }
      if (text && text !== "点击图片可查看完整电子表格") {
        output.push(text);
      }
    } else if (tag === "w:tbl") {
      // Extract Word native tables
      const rows: string[][] = [];
      const rowMatches = xml.match(/<w:tr\b[\s\S]*?<\/w:tr>/g) || [];
      for (const rXml of rowMatches) {
        const cellMatches = rXml.match(/<w:tc\b[\s\S]*?<\/w:tc>/g) || [];
        const cells = cellMatches.map((cXml) => {
          const tArr = cXml.match(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g) || [];
          return tArr.map((m) => m.replace(/<w:t\b[^>]*>|<\/w:t>/g, "")).join("").trim();
        });
        if (cells.some((c) => c.trim())) rows.push(cells);
      }
      if (rows.length > 0) {
        output.push(formatMarkdownTable(rows));
        tableCount++;
      }
    }
  }

  const markdown = output.join("\n\n").trim();
  return {
    markdown,
    tableCount,
    charCount: markdown.length
  };
}
