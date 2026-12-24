import type { Response } from './http';
import type { CollectionRequest } from './request';

/**
 * What a history entry can hold (#904): every tab request (HTTP, gRPC, SSE,
 * MCP) plus a connection snapshot for WebSocket, Socket.IO, Kafka and MQTT
 * sessions, in the same shapes their collection items save
 * (`./stream-preset.ts`, `./broker.ts`). Re-opening a snapshot seeds a fresh
 * connection tab the way opening a saved item does, without linking to one.
 */
export type HistoryRequest = CollectionRequest;
export type HistoryRequestType = HistoryRequest['type'];

/** One message kept in a session's bounded transcript sample. */
export interface HistorySessionMessage {
  direction: 'sent' | 'received';
  /** Event name (Socket.IO / SSE) or topic (Kafka / MQTT), clipped. */
  label?: string;
  /** Redacted, clipped preview of the payload. */
  preview: string;
  timestamp: number;
  /** The payload was longer than the preview. */
  truncated?: boolean;
}

/**
 * Summary of one streaming session (connect → disconnect). Counts cover the
 * whole session; the sample keeps only the first and last few messages, each
 * preview redacted and clipped, so an entry stays a few KB however long the
 * session ran (see `HISTORY_SESSION_LIMITS` in the renderer's history store).
 */
export interface HistorySession {
  startedAt: number;
  endedAt: number;
  sent: number;
  received: number;
  /** First and last messages of the session, oldest first. */
  sample: HistorySessionMessage[];
  /** Messages counted but left out of the sample (the gap between first and last). */
  omitted: number;
}

export interface HistoryItem {
  id: string;
  request: HistoryRequest;
  response?: Response;
  /** Present on streaming-session entries (SSE, WebSocket, Socket.IO, Kafka, MQTT). */
  session?: HistorySession;
  timestamp: number;
  /**
   * The request URL with `{{variables}}` substituted, i.e. what actually went
   * out on the wire. Display-only — `request.url` keeps the original
   * (possibly templated) value so reopening/replaying this entry still
   * targets whichever environment is active, rather than the one active when
   * the request was originally sent. Absent for non-HTTP request types.
   */
  resolvedUrl?: string;
  /** The collection item the request was sent from; a reopened tab gets its variables and auth. */
  originItemId?: string;
}
