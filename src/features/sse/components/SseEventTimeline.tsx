import { ChevronDown, Search, Trash2 } from 'lucide-react';
import { memo, useState } from 'react';
import { LogLiveSummary } from '@/components/shared/messageLog/LogLiveSummary';
import {
  LOG_CHUNK_INSET,
  LogEmpty,
  LogTag,
  logRowClass,
} from '@/components/shared/messageLog/LogParts';
import { type LogRowProps, LogRows } from '@/components/shared/messageLog/LogRows';
import {
  DroppedNotice,
  FreezeToggle,
  JumpToLatestPill,
  LogExportMenu,
  useFrozenView,
} from '@/components/shared/messageLog/MessageLogControls';
import { Floater, TextField } from '@/components/ui/spatial';
import { sseToLogEntries } from '@/features/sse/lib/sseLogExport';
import type { SseLogEntry } from '@/features/sse/store/useSseStore';
import { appendedVersion, useStickToBottom } from '@/hooks/useStickToBottom';
import { formatClockTime } from '@/lib/shared/console-format';
import { useRapidAppendFlag } from '@/lib/shared/useRapidAppendFlag';
import { cn } from '@/lib/shared/utils';

export interface SseEventTimelineProps {
  log: SseLogEntry[];
  searchQuery: string;
  onSearchChange: (q: string) => void;
  eventNameFilter: string;
  onEventNameFilterChange: (v: string) => void;
  eventNames: string[];
  onClearLog: () => void;
  /** Base file name for exports, e.g. the stream URL's host. */
  exportName?: string;
  /** Entries the 1,000-entry cap has evicted since the last clear. */
  droppedCount?: number;
}

/** Tag colour per well-known event name; anything else is neutral. */
const EVENT_COLORS: Record<string, string> = {
  message: 'var(--color-info)',
  progress: 'var(--color-success)',
  token: 'var(--color-proto-ws)',
  done: 'var(--color-warning)',
};

const EVENT_GRID = 'grid-cols-[84px_88px_56px_1fr] max-sm:grid-cols-[84px_1fr]';

const SseEventRow = memo(function SseEventRow({ item: entry }: LogRowProps<SseLogEntry>) {
  const system = entry.kind === 'system';
  const text = system ? entry.message : entry.data;
  return (
    <li className={cn(logRowClass(), EVENT_GRID)}>
      <LogTag
        color={
          (system ? undefined : EVENT_COLORS[entry.event.toLowerCase()]) ?? 'var(--color-neutral)'
        }
      >
        {system ? 'sys' : entry.event}
      </LogTag>
      <span className="text-sp-11 text-sp-dim tabular-nums max-sm:hidden">
        {formatClockTime(entry.timestamp)}
      </span>
      <span className="truncate text-sp-11 text-sp-dim tabular-nums max-sm:hidden">
        {!system && entry.lastEventId && <>id={entry.lastEventId}</>}
      </span>
      <span
        className={cn(
          'min-w-0 text-sp-12',
          // Why a stream ended is there to be read; there are few of these rows.
          system ? 'text-sp-muted [overflow-wrap:anywhere]' : 'truncate text-sp-text'
        )}
        title={text}
      >
        {text}
      </span>
    </li>
  );
});

export function SseEventTimeline({
  log,
  searchQuery,
  onSearchChange,
  eventNameFilter,
  onEventNameFilterChange,
  eventNames,
  onClearLog,
  exportName = 'sse-stream',
  droppedCount,
}: SseEventTimelineProps) {
  const [frozen, setFrozen] = useState(false);
  const { visible, newCount } = useFrozenView(log, frozen);
  // Suppresses per-row entry animation while events arrive faster than ~10/s
  // (token streams would otherwise animate every chunk).
  const rapidStream = useRapidAppendFlag(log.length);

  // Follow new entries only while the user is at the bottom; otherwise offer
  // a "Jump to latest" pill instead of yanking the scroll position.
  const stick = useStickToBottom<HTMLDivElement>(appendedVersion(visible.length, droppedCount));

  return (
    <Floater
      radius="panel"
      elevation="float"
      className="relative flex flex-col overflow-hidden h-full"
      style={{ flex: 1.4, minWidth: 0 }}
    >
      {/* Header: title + filters */}
      <div className="@container flex flex-wrap items-center gap-2 px-3 py-1.5 min-h-9 border-b border-sp-line shrink-0 min-w-0">
        <span className="text-sp-13 font-medium text-sp-text shrink-0">Event timeline</span>
        <div className="ml-auto flex min-w-0 items-center gap-2">
          <TextField
            size="sm"
            mono
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search"
            leadingIcon={<Search className="h-3.5 w-3.5" />}
            className="w-44 min-w-28 shrink"
            aria-label="Search events"
          />
          {/* Native select (keeps keyboard/AT behaviour and selectOptions in
              tests), drawn without the OS chrome so it matches the search box. */}
          <div className="relative inline-flex">
            <select
              value={eventNameFilter}
              onChange={(e) => onEventNameFilterChange(e.target.value)}
              aria-label="Filter by event name"
              className="h-7 appearance-none pl-2 pr-6 rounded-sp-btn border border-sp-line bg-sp-field text-sp-12 text-sp-text outline-none hover:border-sp-line-strong focus:border-sp-accent cursor-pointer"
            >
              <option value="all">All events</option>
              {eventNames.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <ChevronDown
              aria-hidden="true"
              className="pointer-events-none absolute right-1.5 top-1/2 size-3.5 -translate-y-1/2 text-sp-dim"
            />
          </div>
          <FreezeToggle frozen={frozen} newCount={newCount} onChange={setFrozen} />
          <LogExportMenu
            entries={() => sseToLogEntries(log)}
            name={exportName}
            meta={{ protocol: 'sse' }}
            label="Download events"
          />
          <button
            type="button"
            onClick={onClearLog}
            disabled={log.length === 0 && !droppedCount}
            aria-label="Clear log"
            title="Clear log"
            className="h-7 w-7 inline-flex items-center justify-center rounded-sp-btn text-sp-muted hover:text-sp-text hover:bg-sp-hover transition-colors disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div
        className={cn(
          'grid items-center gap-3 px-3 h-7 border-b border-sp-line shrink-0 sp-label',
          EVENT_GRID
        )}
      >
        <span>EVENT</span>
        <span className="max-sm:hidden">TIME</span>
        <span className="max-sm:hidden">ID</span>
        <span>DATA</span>
      </div>

      <DroppedNotice dropped={droppedCount} />
      <LogLiveSummary count={appendedVersion(log.length, droppedCount)} noun="event" />
      {/* Timeline body */}
      <div
        ref={stick.ref}
        onScroll={stick.onScroll}
        role="log"
        aria-live="off"
        aria-label="SSE events"
        className="flex-1 min-h-0 overflow-y-auto font-mono"
        data-stream-rapid={rapidStream || undefined}
      >
        {log.length === 0 ? (
          <LogEmpty>No events yet. Press Stream to start.</LogEmpty>
        ) : (
          <LogRows
            items={visible}
            Row={SseEventRow}
            rowHeight={32}
            as="ul"
            className={LOG_CHUNK_INSET}
          />
        )}
      </div>
      <JumpToLatestPill visible={stick.showJump} onClick={stick.jumpToLatest} />
    </Floater>
  );
}

export default SseEventTimeline;
