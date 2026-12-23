import { ChevronUp } from 'lucide-react';
import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { getStatusTextColor, httpLikeStatus } from '@/lib/shared/console-format';
import { cn } from '@/lib/shared/utils';
import { useConsoleStore } from '@/store/useConsoleStore';

/**
 * Relative time formatter — only used for the "last · Xm ago" hint.
 * Intentionally simple (no Intl.RelativeTimeFormat) so we don't pay an
 * Intl boot cost for a one-line label on a frequent re-render cadence.
 */
function relativeTime(timestamp: number): string {
  const diff = Date.now() - timestamp;
  const secs = Math.floor(diff / 1000);
  if (secs < 5) return 'just now';
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

/**
 * The console's entry in the status bar: total, HTTP status classes and the
 * newest entry. It opens and closes the pane (`ConsoleDrawer`), so a closed
 * console costs the workspace no height.
 */
export function ConsoleToggle() {
  const { entries, isExpanded, captureEnabled, setExpanded } = useConsoleStore(
    useShallow((s) => ({
      entries: s.entries,
      isExpanded: s.isExpanded,
      captureEnabled: s.captureEnabled,
      setExpanded: s.setExpanded,
    }))
  );

  // Status-class counts for the collapsed summary — derived here so the store
  // stays untouched. ok = 2xx · redirect = 3xx · err = 4xx/5xx/network-fail.
  const counts = useMemo(() => {
    let ok = 0;
    let redirect = 0;
    let err = 0;
    for (const entry of entries) {
      const s = httpLikeStatus(entry.protocol, entry.response.status);
      if (s >= 200 && s < 300) ok += 1;
      else if (s >= 300 && s < 400) redirect += 1;
      else err += 1; // 4xx, 5xx, and network failures (status 0)
    }
    return { ok, redirect, err };
  }, [entries]);

  const lastEntry = entries[0]; // store keeps newest-first
  const lastStatus = lastEntry ? httpLikeStatus(lastEntry.protocol, lastEntry.response.status) : 0;
  const total = entries.length;

  return (
    <button
      type="button"
      onClick={() => setExpanded(!isExpanded)}
      aria-expanded={isExpanded}
      aria-controls={isExpanded ? 'console-drawer-body' : undefined}
      className="-mx-1 flex h-5 min-w-0 items-center gap-2 rounded-sp-chip px-1 pointer-coarse:h-7 hover:bg-sp-hover hover:text-sp-text focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
    >
      <ChevronUp className={cn('size-3 shrink-0', isExpanded && 'rotate-180')} aria-hidden="true" />
      <span className="text-sp-text">Console</span>
      <span className="tabular-nums">
        <span aria-hidden="true">{total}</span>
        <span className="sr-only">{`${total} total entries`}</span>
      </span>

      {/* A paused console drops traffic, so say it even while the pane is closed. */}
      {!captureEnabled && <span className="text-warning">paused</span>}

      {/* Status-class summary: only non-zero classes render. */}
      {total > 0 && (
        <span className="flex items-center gap-2 tabular-nums">
          {counts.ok > 0 && <span className="text-success">{counts.ok} ok</span>}
          {counts.redirect > 0 && <span className="text-warning">{counts.redirect} redirect</span>}
          {counts.err > 0 && (
            <span className="text-danger">
              <span aria-hidden="true">{counts.err} err</span>
              <span className="sr-only">{`${counts.err} errored`}</span>
            </span>
          )}
        </span>
      )}

      {lastEntry && (
        <span className="truncate max-sm:hidden">
          last: <span className={getStatusTextColor(lastStatus)}>{lastStatus || 'ERR'}</span> ·{' '}
          {relativeTime(lastEntry.timestamp)}
        </span>
      )}
    </button>
  );
}
