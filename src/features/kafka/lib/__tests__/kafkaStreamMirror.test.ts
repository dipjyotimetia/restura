import { beforeEach, expect, it } from 'vitest';
import type { KafkaMessage } from '@/features/kafka/store/useKafkaStore';
import { useStreamTimelineStore } from '@/store/useStreamTimelineStore';
import { emitKafkaTimeline } from '../kafkaStreamMirror';

const recordTime = (timestamp: number) => {
  const message = { id: 'm', direction: 'received', topic: 't', value: 'v', timestamp };
  emitKafkaTimeline('c', message as KafkaMessage);
  useStreamTimelineStore.getState().flush();
  return useStreamTimelineStore.getState().events.at(-1)?.meta?.recordTime;
};

beforeEach(() => useStreamTimelineStore.getState().clear());

it("keeps the record's own time, even one that is no valid date", () => {
  expect(recordTime(0)).toBe('1970-01-01T00:00:00.000Z');
  expect(recordTime(1.7e18)).toBe('1700000000000000000');
});
