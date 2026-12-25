import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type RefObject } from "react";

const SPLIT_STORAGE_KEY = "specpilot.workspace.splitLeftPercent";
const MIN_PERCENT = 28;
const MAX_PERCENT = 70;
const MIN_PANE_PX = 360;

function readSavedSplitPercent(): number | null {
  try {
    const raw = window.localStorage.getItem(SPLIT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return null;
    return Math.min(MAX_PERCENT, Math.max(MIN_PERCENT, parsed));
  } catch {
    return null;
  }
}

function saveSplitPercent(percent: number | null) {
  try {
    if (percent === null) window.localStorage.removeItem(SPLIT_STORAGE_KEY);
    else window.localStorage.setItem(SPLIT_STORAGE_KEY, percent.toFixed(2));
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

function clampSplitPercent(percent: number, containerWidth: number) {
  if (containerWidth > MIN_PANE_PX * 2) {
    const minFromPx = (MIN_PANE_PX / containerWidth) * 100;
    const maxFromPx = 100 - minFromPx;
    return Math.min(Math.min(MAX_PERCENT, maxFromPx), Math.max(Math.max(MIN_PERCENT, minFromPx), percent));
  }
  return Math.min(MAX_PERCENT, Math.max(MIN_PERCENT, percent));
}

export function useWorkspaceSplit(containerRef: RefObject<HTMLDivElement | null>) {
  const [leftPercent, setLeftPercent] = useState<number | null>(() => readSavedSplitPercent());
  const [resizing, setResizing] = useState(false);
  const latestPercent = useRef<number | null>(leftPercent);
  latestPercent.current = leftPercent;

  useEffect(() => {
    if (!resizing) return;
    const handlePointerMove = (event: globalThis.PointerEvent) => {
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      const rawPercent = ((event.clientX - rect.left) / rect.width) * 100;
      const next = clampSplitPercent(rawPercent, rect.width);
      latestPercent.current = next;
      setLeftPercent(next);
    };
    const stopResize = () => {
      setResizing(false);
      saveSplitPercent(latestPercent.current);
    };
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", stopResize);
    window.addEventListener("pointercancel", stopResize);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", stopResize);
      window.removeEventListener("pointercancel", stopResize);
    };
  }, [containerRef, resizing]);

  function startResize(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    setResizing(true);
  }

  function resetWidth() {
    latestPercent.current = null;
    setLeftPercent(null);
    saveSplitPercent(null);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Home") {
      event.preventDefault();
      resetWidth();
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const container = containerRef.current;
    const width = container?.getBoundingClientRect().width || 1400;
    const current = latestPercent.current ?? 48;
    const delta = (event.key === "ArrowRight" ? 28 : -28) / width * 100;
    const next = clampSplitPercent(current + delta, width);
    latestPercent.current = next;
    setLeftPercent(next);
    saveSplitPercent(next);
  }

  const layoutStyle: CSSProperties | undefined = leftPercent !== null
    ? ({ "--sp-split-left-width": `${leftPercent.toFixed(2)}%` } as CSSProperties)
    : undefined;

  return {
    leftPercent,
    resizing,
    layoutStyle,
    startResize,
    resetWidth,
    onKeyDown,
  };
}

export function WorkspaceSplitResizer({ leftPercent, resizing, onPointerDown, onDoubleClick, onKeyDown }: {
  leftPercent: number | null;
  resizing: boolean;
  onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
  onDoubleClick: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
}) {
  return <div
    role="separator"
    tabIndex={0}
    aria-orientation="vertical"
    aria-label="拖动调整左右栏宽度"
    aria-valuemin={MIN_PERCENT}
    aria-valuemax={MAX_PERCENT}
    aria-valuenow={Math.round(leftPercent ?? 48)}
    title="拖动调整左右栏宽度，双击恢复默认"
    className={`workspace-split-resizer${resizing ? " resizing" : ""}`}
    onPointerDown={onPointerDown}
    onDoubleClick={onDoubleClick}
    onKeyDown={onKeyDown}
  />;
}
