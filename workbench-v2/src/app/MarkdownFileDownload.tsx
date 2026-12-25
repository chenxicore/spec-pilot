import { Alert, Button } from "antd";
import { Download } from "lucide-react";
import { useState } from "react";
import type { MarkdownDocumentKind } from "../../../src/domain/project/proposal-markdown";
import { markdownDocumentFileName } from "../../../src/domain/project/proposal-markdown";

type DocumentDownload = {
  url: string;
  kind: MarkdownDocumentKind;
  version: number;
  markdown: string;
  expectedDigest?: string;
};

export async function loadMarkdownDownload({ url, kind, version, markdown, expectedDigest }: DocumentDownload): Promise<Blob> {
  const response = await fetch(url, { cache: "no-store", redirect: "error" });
  const contentType = response.headers.get("content-type")?.split(";")[0].trim();
  if (response.ok && contentType === "text/markdown") return response.blob();

  // Previous Bridges either had only a proposal endpoint, or no per-document route.
  // A current Bridge's DOCUMENT_FILE_NOT_FOUND genuinely means that version is missing.
  const errorBody = await response.text();
  let error: { code?: string; message?: string } | undefined;
  if (contentType === "application/json") {
    try { error = JSON.parse(errorBody); } catch { /* show HTTP status for malformed errors */ }
  }
  const pathname = url.split("?")[0];
  const oldRoute = response.status === 404 && (
    (contentType === "text/html" && errorBody.includes(`<pre>Cannot GET ${pathname}</pre>`))
    || ((kind === "prd" || (kind === "proposal" && !expectedDigest)) && error?.code === "PROPOSAL_FILE_NOT_FOUND")
  );
  if (!oldRoute || !Number.isSafeInteger(version) || version < 1 || !markdown.trim()) {
    throw new Error(error?.message || `下载文档失败（HTTP ${response.status}）`);
  }
  if (expectedDigest) {
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(markdown));
    const actualDigest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
    if (actualDigest !== expectedDigest) throw new Error("当前版本的 Markdown 正文校验失败，请刷新后重试。");
  }
  return new Blob([markdown], { type: "text/markdown;charset=utf-8" });
}

export function MarkdownFileDownload(props: DocumentDownload) {
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const fileName = markdownDocumentFileName(props.kind, props.version);
  async function download() {
    setLoading(true);
    setError("");
    try {
      const blob = await loadMarkdownDownload(props);
      const localUrl = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement("a");
        anchor.href = localUrl;
        anchor.download = fileName;
        anchor.click();
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(localUrl), 1000);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "下载文档失败，请重试。");
    } finally { setLoading(false); }
  }
  return <>
    <Button type="text" icon={<Download size={14} aria-hidden />} title={fileName} href={props.url}
      download={fileName} loading={loading} onClick={event => { event.preventDefault(); if (!loading) void download(); }}>下载 .md</Button>
    {error && <Alert role="alert" type="error" description={error} />}
  </>;
}
