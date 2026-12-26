import { memo, useMemo, useState } from 'react';
import { DirectionTag, logRowClass } from '@/components/shared/messageLog/LogParts';
import type { LogRowProps } from '@/components/shared/messageLog/LogRows';
import { LogToolbar, useFrozenView } from '@/components/shared/messageLog/MessageLogControls';
import { StreamLog, type StreamLogColumn } from '@/components/shared/messageLog/StreamLog';
import { sseToLogEntries } from '@/features/sse/lib/sseLogExport';
import type { SseLogEntry } from '@/features/sse/store/useSseStore';
import { formatClockTime } from '@/lib/shared/console-format';
import { cn } from '@/lib/shared/utils';

export interface SseEventLogProps {
  /** Entries after search and the event-name filter. */
  log: SseLogEntry[];
  /** Entries in the log before search and filter. */
  total: number;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  eventNameFilter: string;
  onEventNameFilterChange: (v: string) => void;
  eventNames: string[];
  onClearLog: () => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** Base file name for exports, e.g. the stream URL's host. */
  exportName?: string;
  /** Entries the 1,000-entry cap has evicted since the last clear. */
  droppedCount?: number | undefined;
}

const EVENT_GRID = 'grid-cols-[104px_88px_72px_1fr] max-sm:grid-cols-[104px_1fr]';
const EVENT_COLUMNS: readonly StreamLogColumn[] = [
  { label: 'Event' },
  { label: 'Time', wideOnly: true },
  { label: 'ID', wideOnly: true },
  { label: 'Data' },
];

const SseEventRow = memo(function SseEventRow({
  item: entry,
  selected,
  onSelect,
}: LogRowProps<SseLogEntry>) {
  const system = entry.kind === 'system';
  return (
    <li>
      <button
        type="button"
        aria-pressed={selected}
        onClick={() => onSelect(entry.id)}
        className={cn(logRowClass(selected), EVENT_GRID)}
      >
        {system ? (
          <DirectionTag direction="system" />
        ) : (
          <span className="truncate text-sp-12 text-sp-text">{entry.event}</span>
        )}
        <span className="text-sp-11 text-sp-dim tabular-nums max-sm:hidden">
          {formatClockTime(entry.timestamp)}
        </span>
        <span className="truncate text-sp-11 text-sp-dim tabular-nums max-sm:hidden">
          {!system && entry.lastEventId}
        </span>
        <span
          className={cn(
            'min-w-0 text-sp-12',
            // Why a stream ended is there to be read; there are few of these rows.
            system ? 'font-sans text-sp-muted [overflow-wrap:anywhere]' : 'truncate text-sp-text'
          )}
        >
          {system ? entry.message : entry.data}
        </span>
      </button>
    </li>
  );
});

/** The events of a stream, in the log every streaming client shares. */
export function SseEventLog({
  log,
  total,
  searchQuery,
  onSearchChange,
  eventNameFilter,
  onEventNameFilterChange,
  eventNames,
  onClearLog,
  selectedId,
  onSelect,
  exportName = 'sse-stream',
  droppedCount,
}: SseEventLogProps) {
  const [frozen, setFrozen] = useState(false);
  const { visible, newCount } = useFrozenView(log, frozen);
  const filterOptions = useMemo(
    () => [
      { value: 'all', label: 'All events' },
      ...eventNames.map((name) => ({ value: name, label: name })),
    ],
    [eventNames]
  );

  return (
    <StreamLog
      label="SSE events"
      noun="event"
      columns={EVENT_COLUMNS}
      grid={EVENT_GRID}
      items={visible}
      total={total}
      droppedCount={droppedCount}
      newCount={newCount}
      Row={SseEventRow}
      selectedId={selectedId}
      onSelect={onSelect}
      toolbar={
        <LogToolbar
          noun="event"
          query={searchQuery}
          onQueryChange={onSearchChange}
          filter={eventNameFilter}
          onFilterChange={onEventNameFilterChange}
          filterOptions={filterOptions}
          filterLabel="Filter by event name"
          frozen={frozen}
          newCount={newCount}
          onFrozenChange={setFrozen}
          exportEntries={() => sseToLogEntries(log)}
          exportName={exportName}
          exportMeta={{ protocol: 'sse' }}
          exportDisabled={log.length === 0}
          onClear={onClearLog}
          hasEntries={total > 0 || !!droppedCount}
        />
      }
    />
  );
}

export default SseEventLog;
