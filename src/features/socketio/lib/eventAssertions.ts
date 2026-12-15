/**
 * Per-event assertion scripts for received Socket.IO events (#936), on the
 * shared runner in `src/lib/shared/streaming/messageAssertions.ts` (sandbox
 * limits, queueing and executor lifecycle are documented there).
 *
 * What the script sees for one received event:
 * - `pm.response.text()` — the event's arguments as a JSON array, so
 *   `pm.response.json()[0]` is the first argument;
 * - `pm.response.headers.get('event')` — the event name.
 * Sent emits, acks and system rows are not evaluated.
 */

import {
  type SocketIOConnection,
  type SocketIOEvent,
  useSocketIOStore,
} from '@/features/socketio/store/useSocketIOStore';
import { withMessageAssertion } from '@/lib/shared/streaming/messageAssertionState';
import {
  createMessageAssertionWatcher,
  type ExecutorFactory,
  type MessageAssertionAdapter,
  MessageAssertionRunner,
} from '@/lib/shared/streaming/messageAssertions';

/** The event args as the JSON array the script reads. */
export function eventArgsBody(args: unknown[]): string {
  try {
    return JSON.stringify(args);
  } catch {
    // Circular or BigInt-holding args: fall back to their string forms.
    return JSON.stringify(args.map(String));
  }
}

export const socketIoEventAdapter: MessageAssertionAdapter<SocketIOConnection, SocketIOEvent> = {
  noun: 'event',
  requestName: 'Socket.IO event',
  config: (conn) => conn.messageAssertion,
  messages: (conn) => conn.events,
  isReceived: (event) => event.direction === 'received',
  toResponse: (event) => ({ body: eventArgsBody(event.args), headers: { event: event.eventName } }),
  setResult: (connectionId, eventId, result) =>
    useSocketIOStore.setState((state) => {
      const connections = withMessageAssertion(
        state.connections,
        connectionId,
        'events',
        eventId,
        result
      );
      return connections ? { connections } : state;
    }),
};

export function createEventAssertionRunner(
  factory?: ExecutorFactory
): MessageAssertionRunner<SocketIOConnection, SocketIOEvent> {
  return new MessageAssertionRunner(socketIoEventAdapter, factory);
}

const watcher = createMessageAssertionWatcher(
  useSocketIOStore,
  (state) => state.connections,
  () => createEventAssertionRunner()
);

/** Start the app-wide watcher (idempotent); it covers background tabs too. */
export const startEventAssertionWatcher = watcher.start;
/** Test helper: tear the watcher down so the next start is fresh. */
export const stopEventAssertionWatcher = watcher.stop;
