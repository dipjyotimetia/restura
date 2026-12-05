import { type HTMLAttributes, type ReactNode, useEffect, useRef } from 'react';
import { useOverflowFade } from '@/lib/shared/useOverflowFade';
import { cn } from '@/lib/shared/utils';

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

  // Keep the selected tab visible when the row overflows (e.g. "Timeline"
  // cropped behind the body-format controls). `nearest` avoids jumps when the
  // tab is already fully in view. Optional call — jsdom lacks scrollIntoView.
  useEffect(() => {
    selectedRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [value]);

  return (
    <div className={cn('flex items-center gap-3 border-b border-sp-line px-3', className)}>
      <div
        role="tablist"
        ref={fadeRef}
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
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent/40 rounded-t-sp-btn',
                selected
                  ? 'text-sp-text font-semibold'
                  : 'text-sp-muted hover:text-sp-text font-medium'
              )}
            >
              <span>{t.label}</span>
              {typeof t.count === 'number' && t.count > 0 && (
                <span
                  className={cn(
                    'inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-[5px] text-sp-9 font-mono font-bold tabular-nums transition-colors',
                    selected
                      ? 'bg-[var(--sp-accent-glow-33)] text-sp-accent'
                      : 'bg-sp-surface-lo text-sp-dim group-hover:text-sp-muted'
                  )}
                >
                  {t.count}
                </span>
              )}
              {t.badge && (
                <span
                  className={cn(
                    'inline-flex items-center h-4 px-1.5 rounded-[5px] text-sp-9 font-mono font-semibold transition-colors',
                    selected
                      ? 'bg-[var(--sp-accent-glow-15)] text-sp-accent/90'
                      : 'bg-sp-surface-lo text-sp-dim group-hover:text-sp-muted'
                  )}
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
      {right && <div className="flex shrink-0 items-center gap-2">{right}</div>}
    </div>
  );
}
