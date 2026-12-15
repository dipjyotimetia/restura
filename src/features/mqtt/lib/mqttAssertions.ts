/**
 * Per-message assertion scripts for received MQTT messages (#936), on the
 * shared runner in `src/lib/shared/streaming/messageAssertions.ts` (sandbox
 * limits, queueing and executor lifecycle are documented there).
 *
 * What the script sees for one received message:
 * - `pm.response.text()` — the payload (UTF-8 text; base64 for a payload that
 *   is not valid UTF-8), `pm.response.json()` parses it;
 * - `pm.response.headers.get(name)` — `topic`, `qos` ("0" / "1" / "2"),
 *   `retain` ("true" / "false"), plus `content-type` (MQTT 5) and
 *   `payload-encoding: base64` when present.
 * Published and system rows are not evaluated.
 */

import {
  type MqttConnection,
  type MqttMessage,
  useMqttStore,
} from '@/features/mqtt/store/useMqttStore';
import { withMessageAssertion } from '@/lib/shared/streaming/messageAssertionState';
import {
  createMessageAssertionWatcher,
  type ExecutorFactory,
  type MessageAssertionAdapter,
  MessageAssertionRunner,
} from '@/lib/shared/streaming/messageAssertions';

/** Metadata the script reads through `pm.response.headers`. */
export function mqttAssertionHeaders(message: MqttMessage): Record<string, string> {
  const headers: Record<string, string> = {
    topic: message.topic,
    qos: String(message.qos),
    retain: String(message.retain),
  };
  if (message.contentType) headers['content-type'] = message.contentType;
  if (message.payloadEncoding === 'base64') headers['payload-encoding'] = 'base64';
  return headers;
}

export const mqttMessageAdapter: MessageAssertionAdapter<MqttConnection, MqttMessage> = {
  noun: 'message',
  requestName: 'MQTT message',
  config: (conn) => conn.messageAssertion,
  messages: (conn) => conn.messages,
  isReceived: (message) => message.direction === 'received',
  toResponse: (message) => ({ body: message.payload, headers: mqttAssertionHeaders(message) }),
  setResult: (connectionId, messageId, result) =>
    useMqttStore.setState((state) => {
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

export function createMqttAssertionRunner(
  factory?: ExecutorFactory
): MessageAssertionRunner<MqttConnection, MqttMessage> {
  return new MessageAssertionRunner(mqttMessageAdapter, factory);
}

const watcher = createMessageAssertionWatcher(
  useMqttStore,
  (state) => state.connections,
  () => createMqttAssertionRunner()
);

/** Start the app-wide watcher (idempotent); it covers background tabs too. */
export const startMqttAssertionWatcher = watcher.start;
/** Test helper: tear the watcher down so the next start is fresh. */
export const stopMqttAssertionWatcher = watcher.stop;
