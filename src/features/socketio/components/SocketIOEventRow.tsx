import { memo } from 'react';
import { DirectionTag, logRowClass } from '@/components/shared/messageLog/LogParts';
import type { LogRowProps } from '@/components/shared/messageLog/LogRows';
import { MessageAssertionBadge } from '@/components/shared/messageLog/MessageAssertionControls';
import type { StreamLogColumn } from '@/components/shared/messageLog/StreamLog';
import { argsSize, previewArgs } from '@/features/socketio/components/SocketIOEventParts';
import type { SocketIOEvent } from '@/features/socketio/store/useSocketIOStore';
import { formatClockTime } from '@/lib/shared/console-format';
import { cn } from '@/lib/shared/utils';

/** Shared with the column header; a phone keeps only what fits a glance. */
export const EVENT_GRID = 'grid-cols-[72px_88px_120px_64px_1fr] max-sm:grid-cols-[72px_96px_1fr]';
export const EVENT_COLUMNS: readonly StreamLogColumn[] = [
  { label: 'Direction' },
  { label: 'Time', wideOnly: true },
  { label: 'Event' },
  { label: 'Size', wideOnly: true },
  { label: 'Arguments' },
];

/** Where an acknowledgement stands, for the rows that wait for one. */
function ackNote(event: SocketIOEvent): string | null {
  if (event.serverAckId) return event.serverAckReplied ? 'Ack sent' : 'Needs ack';
  if (!event.ackId || event.ackStatus === 'ok') return null;
  return event.ackStatus === 'timeout' ? 'Ack timed out' : 'Waiting for ack';
}

export const SocketIOEventRow = memo(function SocketIOEventRow({
  item: event,
  selected,
  onSelect,
}: LogRowProps<SocketIOEvent>) {
  const ack = ackNote(event);
  return (
    <li>
      <button
        type="button"
        aria-pressed={selected}
        data-testid="socketio-event-row"
        onClick={() => onSelect(event.id)}
        className={cn(logRowClass(selected), EVENT_GRID)}
      >
        <DirectionTag direction={event.direction} />
        <span className="text-sp-dim text-sp-11 tabular-nums max-sm:hidden">
          {formatClockTime(event.timestamp)}
        </span>
        <span className="truncate font-mono font-medium text-sp-12 text-sp-text">
          {event.eventName}
        </span>
        <span className="text-sp-dim text-sp-11 max-sm:hidden">{argsSize(event.args)}</span>
        <span className="flex min-w-0 items-center text-sp-12 text-sp-text">
          <span className="truncate">
            {ack && <span className="mr-2 font-sans text-sp-12 text-warning">{ack}</span>}
            {previewArgs(event.args)}
          </span>
          <MessageAssertionBadge result={event.assertion} />
        </span>
      </button>
    </li>
  );
});
