import {
  type ReactNode,
  type Ref,
  type RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';

/** Height used until the first measurement (and where ResizeObserver can't measure, e.g. jsdom). */
export const FALLBACK_VIEWPORT_HEIGHT = 480;

/**
 * The element's content height, kept current with a ResizeObserver.
 * `fallback` until the first non-zero measurement.
 */
export function useMeasuredHeight(
  ref: RefObject<HTMLElement | null>,
  fallback: number = FALLBACK_VIEWPORT_HEIGHT,
  enabled = true
): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const h = entries[0]?.contentRect.height;
      if (h && h > 0) setHeight(h);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, enabled]);
  return height > 0 ? height : fallback;
}

export interface WindowedListHandle {
  scrollToBottom(): void;
  isAtBottom(): boolean;
}

export interface WindowedListProps<T> {
  items: T[];
  itemHeight: number;
  /**
   * Viewport height in px. Omit to fill the parent (`height: 100%`) and size
   * the window from the measured height instead.
   */
  height?: number;
  overscan?: number;
  renderItem: (item: T, index: number) => ReactNode;
  /** Stays at the top of the same scroller, so it moves sideways with the rows. */
  header?: ReactNode;
  /** CSS width below which the rows and header scroll sideways instead of shrinking. */
  minWidth?: string;
  onScroll?: (scrollTop: number) => void;
  ref?: Ref<WindowedListHandle>;
}

const AT_BOTTOM_THRESHOLD = 24; // px

export function WindowedList<T>(props: WindowedListProps<T>) {
  const {
    items,
    itemHeight,
    height: fixedHeight,
    overscan = 5,
    renderItem,
    header,
    minWidth,
    onScroll,
    ref,
  } = props;
  const viewportRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const measured = useMeasuredHeight(
    viewportRef,
    FALLBACK_VIEWPORT_HEIGHT,
    fixedHeight === undefined
  );
  const height = fixedHeight ?? measured;

  const totalHeight = items.length * itemHeight;
  const visibleCount = Math.ceil(height / itemHeight);
  const startIdx = Math.max(0, Math.floor(scrollTop / itemHeight) - overscan);
  const endIdx = Math.min(items.length, startIdx + visibleCount + overscan * 2);

  useImperativeHandle(
    ref,
    (): WindowedListHandle => ({
      scrollToBottom: () => {
        const el = viewportRef.current;
        if (el) el.scrollTop = totalHeight;
      },
      isAtBottom: () => {
        const el = viewportRef.current;
        if (!el) return true;
        return el.scrollTop + el.clientHeight >= el.scrollHeight - AT_BOTTOM_THRESHOLD;
      },
    }),
    [totalHeight]
  );

  const handleScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      const top = e.currentTarget.scrollTop;
      setScrollTop(top);
      onScroll?.(top);
    },
    [onScroll]
  );

  const visibleItems: ReactNode[] = [];
  for (let i = startIdx; i < endIdx; i++) {
    const item = items[i];
    if (item === undefined) continue;
    visibleItems.push(
      <div
        key={i}
        style={{
          position: 'absolute',
          top: i * itemHeight,
          left: 0,
          right: 0,
          height: itemHeight,
        }}
      >
        {renderItem(item, i)}
      </div>
    );
  }

  return (
    <div
      ref={viewportRef}
      data-windowedlist-viewport
      onScroll={handleScroll}
      style={{ height: fixedHeight ?? '100%', overflowY: 'auto', position: 'relative' }}
    >
      <div style={{ minWidth }}>
        {header && <div className="sticky top-0 z-10">{header}</div>}
        <div style={{ height: totalHeight, position: 'relative' }}>{visibleItems}</div>
      </div>
    </div>
  );
}
