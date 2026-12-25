import { useCallback, useLayoutEffect, useRef, useState, type UIEvent } from "react";

/** Follow replies only while the reader is at the bottom; never pull them out of older messages. */
export function useConversationScroll(changeKey: string, storageKey = changeKey) {
  const ref = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const restored = useRef(false);
  const [showScrollLatest, setShowScrollLatest] = useState(false);

  const syncScrollState = useCallback((list: HTMLDivElement) => {
    const distance = list.scrollHeight - list.scrollTop - list.clientHeight;
    const atBottom = distance < 64;
    following.current = atBottom;
    const nextShow = list.scrollHeight > list.clientHeight + 8 && !atBottom;
    setShowScrollLatest(prev => prev === nextShow ? prev : nextShow);
  }, []);

  useLayoutEffect(() => {
    const list = ref.current;
    if (!list) return;
    let restoredPosition = false;
    if (!restored.current) {
      restored.current = true;
      try {
        const value = Number(window.sessionStorage.getItem(`specpilot:conversation-scroll:${storageKey}`));
        if (Number.isFinite(value) && value > 0) { list.scrollTop = value; following.current = false; restoredPosition = true; }
      } catch { /* Optional browser storage. */ }
    }
    if (!restoredPosition && following.current) list.scrollTop = list.scrollHeight;
    syncScrollState(list);
  }, [changeKey, storageKey, syncScrollState]);
  useLayoutEffect(() => () => {
    const list = ref.current;
    if (!list) return;
    try { window.sessionStorage.setItem(`specpilot:conversation-scroll:${storageKey}`, String(list.scrollTop)); } catch { /* Optional browser storage. */ }
  }, [storageKey]);
  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    const list = event.currentTarget;
    syncScrollState(list);
    try { window.sessionStorage.setItem(`specpilot:conversation-scroll:${storageKey}`, String(list.scrollTop)); } catch { /* Optional browser storage. */ }
  };
  const scrollToLatest = useCallback(() => {
    const list = ref.current;
    if (!list) return;
    following.current = true;
    list.scrollTop = list.scrollHeight;
    setShowScrollLatest(false);
    try { window.sessionStorage.setItem(`specpilot:conversation-scroll:${storageKey}`, String(list.scrollTop)); } catch { /* Optional browser storage. */ }
  }, [storageKey]);

  return { containerProps: { ref, onScroll }, showScrollLatest, scrollToLatest };
}
