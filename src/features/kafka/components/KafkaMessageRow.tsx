import { memo } from 'react';
import { DirectionTag, logRowClass } from '@/components/shared/messageLog/LogParts';
import type { LogRowProps } from '@/components/shared/messageLog/LogRows';
import { MessageAssertionBadge } from '@/components/shared/messageLog/MessageAssertionControls';
import type { StreamLogColumn } from '@/components/shared/messageLog/StreamLog';
import { formatClockTime } from '@/lib/shared/console-format';
import { cn } from '@/lib/shared/utils';
import type { KafkaMessage } from '../store/useKafkaStore';

export const MESSAGE_GRID =
  'grid-cols-[72px_88px_56px_64px_minmax(0,1fr)_minmax(0,3fr)] max-sm:grid-cols-[72px_56px_64px_minmax(0,1fr)]';
export const MESSAGE_COLUMNS: readonly StreamLogColumn[] = [
  { label: 'Direction' },
  { label: 'Time', wideOnly: true },
  { label: 'Partition' },
  { label: 'Offset' },
  { label: 'Key', wideOnly: true },
  { label: 'Value' },
];

function rowLabel(message: KafkaMessage): string {
  if (message.direction === 'system') return `System: ${message.value}`;
  return `Kafka record in ${message.topic}, partition ${
    message.partition ?? 'unknown'
  }, offset ${message.offset ?? 'unknown'}`;
}

export const KafkaMessageRow = memo(function KafkaMessageRow({
  item: message,
  selected,
  onSelect,
}: LogRowProps<KafkaMessage>) {
  const isSystem = message.direction === 'system';
  const text = message.error ? message.error : message.tombstone ? '<tombstone>' : message.value;
  return (
    <li>
      <button
        type="button"
        aria-label={rowLabel(message)}
        aria-pressed={selected}
        onClick={() => onSelect(message.id)}
        className={cn(logRowClass(selected), MESSAGE_GRID)}
      >
        <DirectionTag direction={message.direction} />
        <span className="text-sp-11 text-sp-dim tabular-nums max-sm:hidden">
          {formatClockTime(message.timestamp)}
        </span>
        {!isSystem && (
          <>
            <span className="truncate text-sp-12 text-sp-muted tabular-nums">
              {message.partition}
            </span>
            <span className="truncate text-sp-12 text-sp-muted tabular-nums">{message.offset}</span>
            <span className="truncate text-sp-12 text-sp-muted max-sm:hidden">{message.key}</span>
          </>
        )}
        <span
          className={cn(
            'flex min-w-0 items-center text-sp-12',
            isSystem && 'col-span-4 max-sm:col-span-3'
          )}
        >
          <span
            className={cn(
              'truncate',
              message.error ? 'text-danger' : message.tombstone ? 'text-sp-muted' : 'text-sp-text'
            )}
          >
            {text}
          </span>
          <MessageAssertionBadge result={message.assertion} />
        </span>
      </button>
    </li>
  );
});
