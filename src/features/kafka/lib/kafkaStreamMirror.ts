/** Mirrors Kafka log rows into the unified console and the stream timeline. */
import type { ConsoleFrame } from '@/store/useConsoleStore';
import { emitStreamEvent } from '@/store/useStreamTimelineStore';
import type { KafkaMessage, KafkaMessageDirection } from '../store/useKafkaStore';

function frameDirection(direction: KafkaMessageDirection): 'out' | 'in' | 'system' {
  return direction === 'sent' ? 'out' : direction === 'received' ? 'in' : 'system';
}

/*
 * The console orders by when a row happened here. A received record carries the
 * producer's timestamp instead, which can be days old, so the console uses the
 * arrival time and keeps the record's own time as a detail.
 */
export function toConsoleFrame(connectionId: string, m: KafkaMessage): Omit<ConsoleFrame, 'id'> {
  return {
    timestamp: Date.now(),
    protocol: 'kafka',
    direction: frameDirection(m.direction),
    connectionId,
    label: m.topic,
    payload: m.value ?? '',
  };
}

/** A producer can write any number, such as nanoseconds, that is no valid date. */
function recordTime(timestamp: number): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? String(timestamp) : date.toISOString();
}

export function emitKafkaTimeline(connectionId: string, m: KafkaMessage): void {
  emitStreamEvent({
    ts: Date.now(),
    protocol: 'kafka',
    connectionId,
    direction: frameDirection(m.direction),
    kind: m.error ? 'error' : undefined,
    label: m.topic,
    payload: m.value ?? '',
    meta: {
      partition: m.partition,
      offset: m.offset,
      key: m.key,
      tombstone: m.tombstone,
      ...(m.direction === 'received' && { recordTime: recordTime(m.timestamp) }),
    },
  });
}
