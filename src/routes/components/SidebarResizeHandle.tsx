import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef } from 'react';

export const SIDEBAR_DEFAULT_WIDTH = 268;
export const SIDEBAR_MIN_WIDTH = 220;
export const SIDEBAR_MAX_WIDTH = 480;

export function clampSidebarWidth(width: number | undefined): number {
  if (width === undefined || !Number.isFinite(width)) return SIDEBAR_DEFAULT_WIDTH;
  return Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width)));
}

interface SidebarResizeHandleProps {
  width: number;
  /** Live width while dragging (not persisted). */
  onResize: (width: number) => void;
  /** Final width: drag end, keyboard step or double-click reset. */
  onCommit: (width: number) => void;
  onDraggingChange?: (dragging: boolean) => void;
}

/**
 * Right-edge splitter for the sidebar column: drag, arrow keys (Shift for a
 * larger step), Home/End for the limits, double-click to reset. The width is
 * committed once per gesture so a drag isn't a settings write per pixel.
 */
export function SidebarResizeHandle({
  width,
  onResize,
  onCommit,
  onDraggingChange,
}: SidebarResizeHandleProps) {
  const drag = useRef<{ startX: number; startWidth: number; last: number } | null>(null);
  // Unmounted mid-drag (sidebar collapsed or switched to overlay): no pointerup
  // will arrive, so commit the last width here; otherwise the parent's live
  // width sticks and later saved widths never apply.
  const latest = useRef({ onCommit, onDraggingChange });
  useEffect(() => {
    latest.current = { onCommit, onDraggingChange };
  });
  useEffect(
    () => () => {
      const d = drag.current;
      if (!d) return;
      drag.current = null;
      latest.current.onDraggingChange?.(false);
      latest.current.onCommit(d.last);
    },
    []
  );

  const onPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { startX: e.clientX, startWidth: width, last: width };
      onDraggingChange?.(true);
    },
    [width, onDraggingChange]
  );

  const onPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const d = drag.current;
      if (!d) return;
      d.last = clampSidebarWidth(d.startWidth + e.clientX - d.startX);
      onResize(d.last);
    },
    [onResize]
  );

  const endDrag = useCallback(() => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    onDraggingChange?.(false);
    onCommit(d.last);
  }, [onCommit, onDraggingChange]);

  return (
    // biome-ignore lint/a11y/useSemanticElements: an <hr> can't be focusable or draggable; role=separator is the WAI-ARIA splitter pattern.
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuenow={width}
      aria-valuemin={SIDEBAR_MIN_WIDTH}
      aria-valuemax={SIDEBAR_MAX_WIDTH}
      aria-valuetext={`${width} pixels`}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={() => onCommit(SIDEBAR_DEFAULT_WIDTH)}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 48 : 16;
        let next: number | null = null;
        if (e.key === 'ArrowLeft') next = width - step;
        else if (e.key === 'ArrowRight') next = width + step;
        else if (e.key === 'Home') next = SIDEBAR_MIN_WIDTH;
        else if (e.key === 'End') next = SIDEBAR_MAX_WIDTH;
        if (next === null) return;
        e.preventDefault();
        onCommit(clampSidebarWidth(next));
      }}
      className="absolute inset-y-0 right-0 z-10 w-1.5 cursor-col-resize touch-none bg-transparent transition-colors hover:bg-sp-accent/30 focus-visible:bg-sp-accent/40 focus-visible:outline-none"
    />
  );
}
