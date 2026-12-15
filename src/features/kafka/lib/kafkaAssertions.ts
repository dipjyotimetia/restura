/**
 * Per-record assertion scripts for consumed Kafka records (#936), on the
 * shared runner in `src/lib/shared/streaming/messageAssertions.ts` (sandbox
 * limits, queueing and executor lifecycle are documented there).
 *
 * What the script sees for one consumed record:
 * - `pm.response.text()` — the value as shown in the log (decoded JSON for a
 *   Schema Registry record, base64 for a non-UTF-8 value, empty for a
 *   tombstone); `pm.response.json()` parses it;
 * - `pm.response.headers.get(name)` — the record's headers, plus
 *   `kafka-topic`, `kafka-partition`, `kafka-offset`, `kafka-key` and
 *   `kafka-tombstone` when known (these win over a record header of the same
 *   name).
 * Produced and activity rows are not evaluated.
 */

import {
  type KafkaConnection,
  type KafkaMessage,
  useKafkaStore,
} from '@/features/kafka/store/useKafkaStore';
import { withMessageAssertion } from '@/lib/shared/streaming/messageAssertionState';
import {
  createMessageAssertionWatcher,
  type ExecutorFactory,
  type MessageAssertionAdapter,
  MessageAssertionRunner,
} from '@/lib/shared/streaming/messageAssertions';

/** Record headers plus `kafka-*` metadata, read through `pm.response.headers`. */
export function kafkaAssertionHeaders(message: KafkaMessage): Record<string, string> {
  const headers: Record<string, string> = { ...message.headers, 'kafka-topic': message.topic };
  if (message.partition !== undefined) headers['kafka-partition'] = String(message.partition);
  if (message.offset !== undefined) headers['kafka-offset'] = message.offset;
  if (message.key !== undefined) headers['kafka-key'] = message.key;
  if (message.tombstone) headers['kafka-tombstone'] = 'true';
  return headers;
}

export const kafkaRecordAdapter: MessageAssertionAdapter<KafkaConnection, KafkaMessage> = {
  noun: 'record',
  requestName: 'Kafka record',
  config: (conn) => conn.messageAssertion,
  messages: (conn) => conn.messages,
  isReceived: (message) => message.direction === 'received',
  toResponse: (message) => ({
    body: message.tombstone ? '' : message.value,
    headers: kafkaAssertionHeaders(message),
  }),
  setResult: (connectionId, messageId, result) =>
    useKafkaStore.setState((state) => {
      const connections = withMessageAssertion(
        state.connections,
        connectionId,
        'messages',
        messageId,
        result
      );
      return connections ? { connections } : state;
    }),
};

export function createKafkaAssertionRunner(
  factory?: ExecutorFactory
): MessageAssertionRunner<KafkaConnection, KafkaMessage> {
  return new MessageAssertionRunner(kafkaRecordAdapter, factory);
}

const watcher = createMessageAssertionWatcher(
  useKafkaStore,
  (state) => state.connections,
  () => createKafkaAssertionRunner()
);

/** Start the app-wide watcher (idempotent); it covers background tabs too. */
export const startKafkaAssertionWatcher = watcher.start;
/** Test helper: tear the watcher down so the next start is fresh. */
export const stopKafkaAssertionWatcher = watcher.stop;
