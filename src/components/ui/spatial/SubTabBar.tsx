import {
  type HTMLAttributes,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useOverflowFade } from '@/lib/shared/useOverflowFade';
import { cn } from '@/lib/shared/utils';
import { onTintText } from './tint';

export interface SubTab<T extends string> {
  value: T;
  label: string;
  /** Shown as a pill only when greater than 0. */
  count?: number;
  badge?: string;
  /** Native tooltip, e.g. a keyboard-shortcut hint ("Alt+1"). */
  title?: string;
}

export interface SubTabPanelProps extends HTMLAttributes<HTMLDivElement> {
  /** Current tab value — the panel remounts (replaying the fade) when it changes. */
  tabKey: string;
}

/**
 * Content wrapper for panels under a SubTabBar: 160ms fade+rise on tab switch
 * via keyed remount. Panels are conditionally rendered by their consumers
 * already, so the remount adds no mount cost. Consumers keep their own
 * layout/overflow classes via className.
 */
export function SubTabPanel({ tabKey, className, children, ...props }: SubTabPanelProps) {
  return (
    <div key={tabKey} className={cn('animate-sp-panel-in', className)} {...props}>
      {children}
    </div>
  );
}

export interface SubTabBarProps<T extends string> {
  tabs: ReadonlyArray<SubTab<T>>;
  value: T;
  onChange: (value: T) => void;
  right?: ReactNode;
  className?: string;
}

export function SubTabBar<T extends string>({
  tabs,
  value,
  onChange,
  right,
  className,
}: SubTabBarProps<T>) {
  const fadeRef = useOverflowFade<HTMLDivElement>();
  const selectedRef = useRef<HTMLButtonElement | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const rightRef = useRef<HTMLDivElement | null>(null);
  // True when the tabs and the `right` controls don't fit on one row: the
  // controls then move to a row of their own instead of cropping tab labels
  // ("Cookies" cut to "Coo"). Measured from natural widths, which don't change
  // with the layout choice, so the two layouts can't flip back and forth.
  const [stacked, setStacked] = useState(false);
  // The controls come and go with the tab (only Body has them).
  const hasRight = Boolean(right);
  // Stable, and hands back useOverflowFade's cleanup so its listeners and
  // observers are removed when the node goes (React 19 ref cleanup).
  const tabsCallbackRef = useCallback(
    (node: HTMLDivElement | null) => {
      tabsRef.current = node;
      const cleanup = fadeRef(node);
      return () => {
        tabsRef.current = null;
        if (typeof cleanup === 'function') cleanup();
      };
    },
    [fadeRef]
  );

  useEffect(() => {
    const row = rowRef.current;
    const tabsEl = tabsRef.current;
    const rightEl = rightRef.current;
    if (!hasRight || !row || !tabsEl || !rightEl) {
      setStacked(false);
      return;
    }
    const measure = () => {
      const style = getComputedStyle(row);
      const inner =
        row.clientWidth -
        Number.parseFloat(style.paddingLeft || '0') -
        Number.parseFloat(style.paddingRight || '0');
      const gap = Number.parseFloat(style.columnGap || '0') || 0;
      // Tab buttons don't shrink, so their widths add up to the row they need
      // (the tablist's own width grows to fill, so it can't be used).
      let tabsWidth = 0;
      for (const child of Array.from(tabsEl.children)) {
        tabsWidth += (child as HTMLElement).offsetWidth;
      }
      const needed = tabsWidth + gap + rightEl.scrollWidth;
      setStacked(inner > 0 && needed > inner + 1);
    };
    measure();
    let ro: ResizeObserver | null = null;
    try {
      ro = new ResizeObserver(measure);
      ro.observe(row);
      ro.observe(rightEl);
    } catch {
      ro = null; // jsdom stubs ResizeObserver with a non-constructible mock
    }
    // Tab labels, counts and the right-hand controls change without a resize.
    const mo = new MutationObserver(measure);
    const watch = { childList: true, subtree: true, characterData: true };
    mo.observe(tabsEl, watch);
    mo.observe(rightEl, watch);
    return () => {
      ro?.disconnect();
      mo.disconnect();
    };
  }, [hasRight]);

  // Keep the selected tab visible when the row overflows (e.g. "Timeline"
  // cropped behind the body-format controls). `nearest` avoids jumps when the
  // tab is already fully in view. Optional call — jsdom lacks scrollIntoView.
  useEffect(() => {
    selectedRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [value]);

  return (
    <div
      ref={rowRef}
      className={cn(
        'flex items-center gap-x-3 border-b border-sp-line px-3',
        stacked && 'flex-wrap',
        className
      )}
    >
      <div
        role="tablist"
        ref={tabsCallbackRef}
        className={cn(
          'flex flex-1 min-w-0 items-stretch gap-0',
          // tabs scroll horizontally when the row overflows; scrollbar hidden —
          // overflow is signalled by the sp-scroll-fade edge masks. overflow-y-hidden
          // keeps the active underline (bottom-0) from spawning a vertical scrollbar.
          'overflow-x-auto overflow-y-hidden no-scrollbar sp-scroll-fade'
        )}
      >
        {tabs.map((t) => {
          const selected = t.value === value;
          return (
            <button
              key={t.value}
              ref={selected ? selectedRef : undefined}
              role="tab"
              aria-selected={selected}
              type="button"
              title={t.title}
              onClick={() => onChange(t.value)}
              className={cn(
                'group relative inline-flex shrink-0 items-center gap-1.5 h-9 px-3 text-sp-13 transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sp-accent/40 rounded-t-sp-btn',
                selected
                  ? 'text-sp-text font-semibold'
                  : 'text-sp-muted hover:text-sp-text font-medium'
              )}
            >
              <span>{t.label}</span>
              {typeof t.count === 'number' && t.count > 0 && (
                <span
                  className={cn(
                    'inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-sp-chip text-sp-10 font-mono font-bold tabular-nums transition-colors',
                    selected
                      ? 'bg-[var(--sp-accent-glow-33)]'
                      : 'bg-sp-surface-lo text-sp-dim group-hover:text-sp-muted'
                  )}
                  style={selected ? { color: onTintText('var(--sp-accent-ink)') } : undefined}
                >
                  {t.count}
                </span>
              )}
              {t.badge && (
                <span
                  className={cn(
                    'inline-flex items-center h-4 px-1.5 rounded-sp-chip text-sp-10 font-mono font-semibold transition-colors',
                    selected
                      ? 'bg-[var(--sp-accent-glow-15)]'
                      : 'bg-sp-surface-lo text-sp-dim group-hover:text-sp-muted'
                  )}
                  style={selected ? { color: onTintText('var(--sp-accent-ink)') } : undefined}
                >
                  {t.badge}
                </span>
              )}
              <span
                aria-hidden="true"
                className={cn(
                  'absolute left-2 right-2 bottom-0 h-0.5 rounded-full transition-all duration-200',
                  selected ? 'opacity-100 scale-x-100' : 'opacity-0 scale-x-0'
                )}
                style={{
                  background: 'var(--sp-accent)',
                  transformOrigin: 'center',
                }}
              />
            </button>
          );
        })}
      </div>
      {right && (
        <div
          className={cn(
            'flex shrink-0 items-center gap-2',
            stacked && 'w-full justify-end border-t border-sp-line/50 py-1.5'
          )}
        >
          <div ref={rightRef} className="inline-flex items-center gap-2">
            {right}
          </div>
        </div>
      )}
    </div>
  );
}
