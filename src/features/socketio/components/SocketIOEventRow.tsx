import { memo } from 'react';
import type { LogRowProps } from '@/components/shared/messageLog/LogRows';
import { MessageAssertionBadge } from '@/components/shared/messageLog/MessageAssertionControls';
import { argsSize, DirTag, previewArgs } from '@/features/socketio/components/SocketIOEventParts';
import type { SocketIOEvent } from '@/features/socketio/store/useSocketIOStore';
import { formatClockTime } from '@/lib/shared/console-format';
import { cn } from '@/lib/shared/utils';

export const SocketIOEventRow = memo(function SocketIOEventRow({
  item: event,
  selected,
  onSelect,
}: LogRowProps<SocketIOEvent>) {
  return (
    <button
      type="button"
      data-testid="socketio-event-row"
      onClick={() => onSelect(event.id)}
      className={cn(
        'grid w-full items-center gap-3 px-3 py-1.5 text-left border-l-2 transition-colors sp-stream-row',
        selected ? 'bg-sp-active border-sp-accent' : 'border-transparent hover:bg-sp-hover'
      )}
      style={{ gridTemplateColumns: '52px 88px 120px 64px 1fr' }}
    >
      <DirTag direction={event.direction} />
      <span className="text-sp-dim text-sp-11 tabular-nums">
        {formatClockTime(event.timestamp)}
      </span>
      <span className="truncate font-mono font-medium text-sp-12 text-sp-text">
        {event.eventName}
      </span>
      <span className="text-sp-dim text-sp-11">{argsSize(event.args)}</span>
      <span className="flex min-w-0 items-center text-sp-12 text-sp-text">
        <span className="truncate">
          {event.serverAckId && (
            <span
              className="mr-1.5 font-bold text-sp-11"
              style={{ color: 'var(--color-warning)' }}
              title="The server requested an acknowledgement"
            >
              {event.serverAckReplied ? 'ACKED' : 'ACK?'}
            </span>
          )}
          {event.ackId
            ? `ack:${event.ackStatus ?? 'pending'} ${previewArgs(event.args)}`
            : previewArgs(event.args)}
        </span>
        <MessageAssertionBadge result={event.assertion} />
      </span>
    </button>
  );
});
