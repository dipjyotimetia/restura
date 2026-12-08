/** Mirrors Kafka log rows into the unified console and the stream timeline. */
import type { ConsoleFrame } from '@/store/useConsoleStore';
import { emitStreamEvent } from '@/store/useStreamTimelineStore';
import type { KafkaMessage, KafkaMessageDirection } from '../store/useKafkaStore';

function frameDirection(direction: KafkaMessageDirection): 'out' | 'in' | 'system' {
  return direction === 'sent' ? 'out' : direction === 'received' ? 'in' : 'system';
}

export function toConsoleFrame(connectionId: string, m: KafkaMessage): Omit<ConsoleFrame, 'id'> {
  return {
    timestamp: m.timestamp,
    protocol: 'kafka',
    direction: frameDirection(m.direction),
    connectionId,
    label: m.topic,
    payload: m.value ?? '',
  };
}

export function emitKafkaTimeline(connectionId: string, m: KafkaMessage): void {
  emitStreamEvent({
    ts: m.timestamp,
    protocol: 'kafka',
    connectionId,
    direction: frameDirection(m.direction),
    kind: m.error ? 'error' : undefined,
    label: m.topic,
    payload: m.value ?? '',
    meta: { partition: m.partition, offset: m.offset, key: m.key, tombstone: m.tombstone },
  });
}
