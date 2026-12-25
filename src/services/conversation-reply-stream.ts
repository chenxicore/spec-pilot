/** Extract only the root reply string from the structured public answer.
 * Incomplete JSON escapes wait for the next chunk. Other fields never stream.
 * Authoritative JSON/schema validation still happens when the request finishes. */
export function createConversationReplyStream(onReply?: (text: string, replace?: boolean) => void) {
  let raw = "", previous = "";
  return (chunk: string, replace = false) => {
    raw = replace ? chunk : raw + chunk;
    if (raw.length > 128_000) return;
    const start = /^\s*(?:```(?:json)?\s*)?\{\s*"reply"\s*:\s*"/i.exec(raw);
    if (!start) return;
    let decoded = "";
    for (let i = start[0].length; i < raw.length; i += 1) {
      const char = raw[i];
      if (char === '"') break;
      if (char !== "\\") { if (char.charCodeAt(0) < 32) return; decoded += char; continue; }
      const escape = raw[++i];
      if (!escape) break;
      if (escape === "u") {
        const hex = raw.slice(i + 1, i + 5);
        if (hex.length < 4) break;
        if (!/^[0-9a-f]{4}$/i.test(hex)) return;
        decoded += String.fromCharCode(parseInt(hex, 16)); i += 4;
      } else {
        const escapes: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" };
        if (!(escape in escapes)) return;
        decoded += escapes[escape];
      }
    }
    // Avoid briefly rendering half of a UTF-16 surrogate pair.
    decoded = decoded.slice(0, 8000).replace(/[\uD800-\uDBFF]$/, "");
    if (decoded !== previous) { previous = decoded; onReply?.(decoded, true); }
  };
}

/** Native public Markdown is the default; accept historical reply envelopes during migration. */
export function discussionReplyText(text: string) {
  try {
    const value = JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
    if (value && typeof value.reply === "string") return value.reply;
  } catch { /* A public Markdown message needs no JSON envelope. */ }
  return text;
}

export function createNativeDiscussionStream(onReply: (text: string, replace?: boolean) => void) {
  let raw = "";
  const legacy = createConversationReplyStream(onReply);
  return (chunk: string, replace = false) => {
    raw = (replace ? chunk : raw + chunk).slice(0, 128_000);
    const trimmed = raw.trimStart();
    if (/^(?:\{\s*"reply"\s*:|```(?:json)?\s*\{\s*"reply"\s*:)/i.test(trimmed)) legacy(raw, true);
    else if (/^\{/.test(trimmed) && trimmed.length < 32 || /^```(?:json)?\s*\{?$/i.test(trimmed)) return;
    else onReply(raw, true);
  };
}
