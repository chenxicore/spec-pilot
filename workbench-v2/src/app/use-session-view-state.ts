import { useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

// Store only navigation preferences here, never settings, credentials or file content.
export function useSessionViewState<T extends string>(key: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const storageKey = `specpilot:view:${key}`;
  const [value, setValue] = useState<T>(() => {
    try { return (window.sessionStorage.getItem(storageKey) as T) ?? initial; } catch { return initial; }
  });
  useLayoutEffect(() => { try { window.sessionStorage.setItem(storageKey, value); } catch { /* Optional browser storage. */ } }, [storageKey, value]);
  return [value, setValue];
}

export function useViewScroll(key: string, ready: boolean) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root || !ready) return;
    const targets = [root, ...root.querySelectorAll<HTMLElement>(".official-library, .materials-list")];
    const storageKey = `specpilot:scroll:${key}`;
    try {
      const positions: unknown = JSON.parse(window.sessionStorage.getItem(storageKey) || "[]");
      if (Array.isArray(positions)) targets.forEach((node, index) => { if (typeof positions[index] === "number") node.scrollTop = positions[index]; });
    } catch { /* Optional browser storage. */ }
    return () => { try { window.sessionStorage.setItem(storageKey, JSON.stringify(targets.map(node => node.scrollTop))); } catch { /* Optional browser storage. */ } };
  }, [key, ready]);
  return ref;
}
