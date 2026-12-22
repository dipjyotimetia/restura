import { Activity } from 'lucide-react';
import { memo } from 'react';
import type { LogRowProps } from '@/components/shared/messageLog/LogRows';
import { MessageAssertionBadge } from '@/components/shared/messageLog/MessageAssertionControls';
import { Badge } from '@/components/ui/badge';
import { formatClockTime } from '@/lib/shared/console-format';
import { cn } from '@/lib/shared/utils';
import type { KafkaMessage } from '../store/useKafkaStore';
import { partitionColor } from './shared';

export function PartitionMiniPill({ partition }: { partition: number }) {
  const color = partitionColor(partition);
  return (
    <span
      className="inline-flex items-center justify-center h-5 w-8 font-mono font-bold text-sp-9 rounded-sp-chip"
      style={{
        color,
        background: `color-mix(in srgb, ${color} 15%, transparent)`,
        border: `1px solid color-mix(in srgb, ${color} 25%, transparent)`,
      }}
    >
      P{partition}
    </span>
  );
}

export const KafkaMessageRow = memo(function KafkaMessageRow({
  item: message,
  selected,
  onSelect,
}: LogRowProps<KafkaMessage>) {
  if (message.direction === 'system') {
    return (
      <li>
        <button
          type="button"
          aria-label={`Activity: ${message.value}`}
          aria-pressed={selected}
          onClick={() => onSelect(message.id)}
          className={cn(
            'flex w-full items-center gap-2 border-l-2 px-3 py-2 text-left font-mono transition-colors sp-stream-row',
            selected ? 'bg-sp-active border-l-sp-accent' : 'border-l-transparent hover:bg-sp-hover'
          )}
        >
          <Activity className="h-3.5 w-3.5 shrink-0 text-sp-muted" aria-hidden="true" />
          <Badge variant="outline" className="shrink-0 text-sp-9">
            Activity
          </Badge>
          <span className="truncate text-sp-text">{message.value}</span>
          <time className="ml-auto shrink-0 text-sp-dim tabular-nums">
            {formatClockTime(message.timestamp)}
          </time>
        </button>
      </li>
    );
  }
  return (
    <li>
      <button
        type="button"
        aria-label={`Kafka record in ${message.topic}, partition ${
          message.partition ?? 'unknown'
        }, offset ${message.offset ?? 'unknown'}`}
        aria-pressed={selected}
        onClick={() => onSelect(message.id)}
        className={cn(
          'grid w-full items-center gap-2 px-3 py-1.5 text-left font-mono border-l-2 transition-colors sp-stream-row',
          selected ? 'bg-sp-active border-l-sp-accent' : 'border-l-transparent hover:bg-sp-hover'
        )}
        style={{ gridTemplateColumns: '40px 80px 110px 130px 1fr auto' }}
      >
        <div>
          {message.partition !== undefined ? (
            <PartitionMiniPill partition={message.partition} />
          ) : (
            <span className="text-sp-dim">—</span>
          )}
        </div>
        <span className="text-sp-muted tabular-nums truncate">{message.offset ?? '—'}</span>
        <span className="text-sp-dim tabular-nums">{formatClockTime(message.timestamp)}</span>
        <span className="text-sp-muted truncate" title={message.key ?? ''}>
          {message.key ?? <span className="text-sp-dim">—</span>}
        </span>
        <span
          className={cn('truncate', message.error ? 'text-danger' : 'text-sp-text')}
          title={message.tombstone ? '<tombstone>' : message.value}
        >
          {message.error ? message.error : message.tombstone ? '<tombstone>' : message.value}
        </span>
        <MessageAssertionBadge result={message.assertion} />
      </button>
    </li>
  );
});
