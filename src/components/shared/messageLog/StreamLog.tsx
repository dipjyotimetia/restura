import type { ReactNode } from 'react';
import { Floater } from '@/components/ui/spatial';
import { appendedVersion, useStickToBottom } from '@/hooks/useStickToBottom';
import { filteredEmptyText } from '@/lib/shared/messageLog';
import { useRapidAppendFlag } from '@/lib/shared/useRapidAppendFlag';
import { cn } from '@/lib/shared/utils';
import { LogLiveSummary } from './LogLiveSummary';
import { LOG_CHUNK_INSET, LogEmpty } from './LogParts';
import { LogRows } from './LogRows';
import { DroppedNotice, JumpToLatestPill } from './MessageLogControls';

export interface StreamLogColumn {
  label: string;
  /** Phones keep only what fits a glance: pair with the grid's `max-sm:` columns. */
  wideOnly?: boolean;
}

interface StreamLogProps<T extends { id: string }> {
  /** Accessible name, e.g. "WebSocket messages". */
  label: string;
  noun: 'message' | 'event';
  /** One `LogToolbar` row. */
  toolbar: ReactNode;
  columns: readonly StreamLogColumn[];
  /** Grid template shared by the header and `Row`. */
  grid: string;
  /** Rows after search, filter and pause. */
  items: readonly T[];
  /** Rows in the log before search, filter and pause. */
  total: number;
  /** Rows the log cap has evicted since the last clear. */
  droppedCount: number | undefined;
  /** Rows that arrived while updates are paused. */
  newCount: number;
  Row: Parameters<typeof LogRows<T>>[0]['Row'];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

/**
 * The log of a streaming client: one toolbar row over one table. WebSocket,
 * Socket.IO, SSE, MQTT and Kafka all render this, so they stay siblings.
 */
export function StreamLog<T extends { id: string }>({
  label,
  noun,
  toolbar,
  columns,
  grid,
  items,
  total,
  droppedCount,
  newCount,
  Row,
  selectedId,
  onSelect,
}: StreamLogProps<T>) {
  // Suppresses per-row entry animation while rows arrive faster than ~10/s.
  const rapidStream = useRapidAppendFlag(total);
  // Follow new rows only while at the bottom; otherwise offer "Jump to latest".
  const stick = useStickToBottom<HTMLDivElement>(appendedVersion(items.length, droppedCount));

  return (
    <Floater
      radius="panel"
      className="relative flex min-h-0 min-w-0 flex-[1.4] flex-col overflow-hidden"
    >
      {toolbar}
      <div
        className={cn(
          'grid h-7 shrink-0 items-center gap-3 border-b border-sp-line px-3 sp-label',
          grid
        )}
        // Keeps its room, so the first row moves nothing.
        style={total === 0 ? { visibility: 'hidden' } : undefined}
      >
        {columns.map((column) => (
          <span key={column.label} className={cn('truncate', column.wideOnly && 'max-sm:hidden')}>
            {column.label}
          </span>
        ))}
      </div>
      <DroppedNotice dropped={droppedCount} noun={noun} />
      <LogLiveSummary count={appendedVersion(total, droppedCount)} noun={noun} />
      <div
        ref={stick.ref}
        onScroll={stick.onScroll}
        role="log"
        // Fast streams would flood screen readers; status changes are announced
        // once by useConnectionStatusAnnouncements instead.
        aria-live="off"
        aria-label={label}
        className="min-h-0 flex-1 overflow-auto font-mono"
        data-stream-rapid={rapidStream || undefined}
      >
        {items.length === 0 ? (
          <LogEmpty>{total === 0 ? `No ${noun}s yet` : filteredEmptyText(noun, newCount)}</LogEmpty>
        ) : (
          <LogRows
            items={items}
            Row={Row}
            rowHeight={32}
            as="ul"
            className={LOG_CHUNK_INSET}
            selectedId={selectedId}
            onSelect={onSelect}
          />
        )}
      </div>
      <JumpToLatestPill visible={stick.showJump} onClick={stick.jumpToLatest} />
    </Floater>
  );
}
