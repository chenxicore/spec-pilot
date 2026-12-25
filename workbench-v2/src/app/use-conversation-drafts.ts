import { useEffect, useState } from "react";

export const conversationDraftStorageKey = "specpilot:conversation-drafts:v1";
// Content is separate from UI preferences. Keep only bounded, nonempty project drafts.
function boundedDrafts(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([id, text]) => id.length <= 200 && typeof text === "string" && text.length > 0).slice(-100).map(([id, text]) => [id, (text as string).slice(0, 2000)]));
}
export function useConversationDrafts() {
  const [drafts, setDrafts] = useState<Record<string, string>>(() => {
    try { return boundedDrafts(JSON.parse(window.localStorage.getItem(conversationDraftStorageKey) || "{}")); } catch { return {}; }
  });
  useEffect(() => {
    try { window.localStorage.setItem(conversationDraftStorageKey, JSON.stringify(boundedDrafts(drafts))); } catch { /* Storage is optional; editing and sending remain available. */ }
  }, [drafts]);
  return [drafts, setDrafts] as const;
}
