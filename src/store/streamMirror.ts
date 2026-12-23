import { type ConsoleFrame, useConsoleStore } from './useConsoleStore';
import { emitStreamEvent } from './useStreamTimelineStore';

export interface StreamMirrorMessage {
  protocol: 'grpc' | 'graphql';
  connectionId: string;
  direction: ConsoleFrame['direction'];
  /** The method or operation the stream belongs to. */
  label?: string | undefined;
  payload: string;
  /** A failure: marks the timeline row as an error. */
  error?: boolean;
  timestamp?: number;
}

/**
 * Mirror one stream message into the console's Frames and Timeline tabs, for
 * protocols whose streams live in a panel instead of a connection store.
 */
export function mirrorStreamMessage(message: StreamMirrorMessage): void {
  const { protocol, connectionId, direction, label, payload, error } = message;
  const timestamp = message.timestamp ?? Date.now();
  // System rows are lifecycle markers, not wire payloads: they have no size.
  const bytes = direction === 'system' ? undefined : new TextEncoder().encode(payload).length;
  useConsoleStore.getState().addFrame({
    timestamp,
    protocol,
    direction,
    connectionId,
    ...(label ? { label } : {}),
    payload,
    ...(bytes !== undefined ? { bytes } : {}),
  });
  emitStreamEvent({
    ts: timestamp,
    protocol,
    connectionId,
    direction,
    kind: error ? 'error' : undefined,
    label,
    payload,
    size: bytes,
  });
}
