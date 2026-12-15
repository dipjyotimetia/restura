/**
 * Per-frame assertion scripts for received WebSocket frames (#931), on the
 * shared runner in `src/lib/shared/streaming/messageAssertions.ts` (sandbox
 * limits, queueing and executor lifecycle are documented there).
 *
 * The script sees the raw frame as `pm.response.text()` (`pm.response.json()`
 * parses it); a binary frame is its rendering from the transcript and counts
 * its byte length against the size cap.
 */

import {
  useWebSocketStore,
  type WebSocketConnection,
  type WebSocketMessage,
} from '@/features/websocket/store/useWebSocketStore';
import {
  createMessageAssertionWatcher,
  type ExecutorFactory,
  type MessageAssertionAdapter,
  MessageAssertionRunner,
} from '@/lib/shared/streaming/messageAssertions';

export {
  type ExecutorFactory,
  MAX_MESSAGE_ASSERTION_BYTES as MAX_FRAME_ASSERTION_BYTES,
  MAX_PENDING_MESSAGE_ASSERTIONS as MAX_PENDING_FRAME_ASSERTIONS,
  toMessageAssertionResult as toFrameAssertionResult,
} from '@/lib/shared/streaming/messageAssertions';

export const webSocketFrameAdapter: MessageAssertionAdapter<WebSocketConnection, WebSocketMessage> =
  {
    noun: 'frame',
    requestName: 'WebSocket frame',
    config: (conn) => conn.frameAssertion,
    messages: (conn) => conn.messages,
    isReceived: (message) => message.type === 'received',
    toResponse: (message) => ({
      body: message.content,
      ...(message.binaryData ? { size: message.binaryData.byteLength } : {}),
    }),
    setResult: (connectionId, messageId, result) =>
      useWebSocketStore.getState().setMessageAssertion(connectionId, messageId, result),
  };

export class FrameAssertionRunner extends MessageAssertionRunner<
  WebSocketConnection,
  WebSocketMessage
> {
  constructor(factory?: ExecutorFactory) {
    super(webSocketFrameAdapter, factory);
  }
}

const watcher = createMessageAssertionWatcher(
  useWebSocketStore,
  (state) => state.connections,
  () => new FrameAssertionRunner()
);

/**
 * Start the app-wide watcher (idempotent). Runs for every WebSocket
 * connection, including ones in background tabs.
 */
export const startFrameAssertionWatcher = watcher.start;

/** Test helper: tear the watcher down so the next start is fresh. */
export const stopFrameAssertionWatcher = watcher.stop;
