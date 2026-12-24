import { type BrokerRequest, isBrokerMode, isBrokerRequest } from './broker';
import type { GrpcRequest } from './grpc';
import type { HttpRequest, Response } from './http';
import type { ScriptResult } from './scripts';
import {
  isStreamPresetMode,
  isStreamPresetRequest,
  type StreamPresetRequest,
} from './stream-preset';
import type { McpRequest, SseRequest, StreamEventLike } from './streaming';

export type RequestType = 'http' | 'grpc' | 'sse' | 'mcp';

// Request Mode (used for UI mode switching)
// Kafka and MQTT are connection-based (no Request shape) and Electron-only —
// the picker still surfaces them in the web build but the page renders a
// "Desktop only" panel.
export type RequestMode =
  'http' | 'grpc' | 'websocket' | 'graphql' | 'sse' | 'mcp' | 'kafka' | 'mqtt' | 'socketio';

// Union type for any request a workspace tab can hold.
export type Request = HttpRequest | GrpcRequest | SseRequest | McpRequest;

/**
 * Collection-only connection kinds: Kafka / MQTT presets (#984) and saved
 * WebSocket / Socket.IO connections (#1209). Opening one seeds a
 * connection-mode tab (`modeOverride`) instead of becoming a tab request, and
 * none of them is runnable by the collection runner or the CLI.
 */
export type ConnectionPresetRequest = BrokerRequest | StreamPresetRequest;

/** Every kind a collection item can save: tab requests plus the connection presets. */
export type CollectionRequest = Request | ConnectionPresetRequest;

/** True for a saved connection preset (Kafka, MQTT, WebSocket, Socket.IO). */
export function isConnectionPresetRequest(
  request: { type: string } | undefined
): request is ConnectionPresetRequest {
  return isBrokerRequest(request) || isStreamPresetRequest(request);
}

/** Connection-mode tab kinds that save as a connection preset. */
export function isConnectionPresetMode(
  mode: string | undefined
): mode is ConnectionPresetRequest['type'] {
  return isBrokerMode(mode) || isStreamPresetMode(mode);
}

// Multi-tab request tab
/**
 * Workspace modes that don't have a dedicated RequestType. They layer on top of
 * an HTTP placeholder tab via `RequestTab.modeOverride`; the actual connection
 * state lives in the per-protocol stores (`useWebSocketStore`, etc.).
 *
 * Derived from the existing unions so adding a future mode to `RequestMode`
 * without a corresponding `RequestType` propagates automatically.
 */
export type TabModeOverride = Exclude<RequestMode, RequestType>;

/**
 * Runtime companion to {@link TabModeOverride}. The `Record` makes the set of
 * connection-based modes exhaustive at compile time — adding a new
 * `TabModeOverride` without listing it here is a type error, so the UI call
 * sites that branch on "is this a connection-based mode?" can never silently
 * fall out of sync (the failure mode that previously shipped a protocol
 * missing from one of several hand-maintained `||` lists).
 */
const CONNECTION_MODES: Record<TabModeOverride, true> = {
  graphql: true,
  websocket: true,
  socketio: true,
  kafka: true,
  mqtt: true,
};

/** True when `mode` opens via `openTabWithMode` (a `modeOverride` tab) rather than a real `RequestType`. */
export function isConnectionMode(mode: string): mode is TabModeOverride {
  return mode in CONNECTION_MODES;
}

export interface RequestTab {
  id: string;
  request: Request;
  /** Last response received in this tab; persists across reloads. */
  response?: Response | null;
  /** Last script results (pre-request + test) for this tab's request. */
  scriptResult?: { preRequest?: ScriptResult; test?: ScriptResult } | null;
  /** Whether the request has unsaved changes vs the saved version (savedRequestId). */
  isDirty: boolean;
  /** If this tab was opened from a saved request in a collection, the saved request's id. */
  savedRequestId?: string;
  /**
   * The collection item an unlinked tab came from (reopened from History, or a
   * duplicate). Supplies variable scope and inherited auth only: the tab is
   * never saved back to it. The item may have been deleted since.
   */
  originItemId?: string;
  /**
   * The saved request changed underneath this tab's unsaved edits (disk reload,
   * sync): saving asks before it replaces that newer version.
   */
  savedItemChanged?: boolean;
  /**
   * Pseudo-mode marker. Present when the tab represents a WebSocket / Socket.IO
   * / Kafka / GraphQL session (none of which have their own RequestType). The
   * underlying `request` is an HTTP scaffold acting as a placeholder.
   */
  modeOverride?: TabModeOverride;
  /** Pinned tabs sit at the front of the strip and survive bulk closes. */
  pinned?: boolean;
  /**
   * In-flight or recently completed streaming response. NOT persisted —
   * AsyncIterables aren't JSON-serializable and streams are inherently
   * transient. Stripped by `partialize` in `useRequestStore`.
   */
  streamingEvents?: AsyncIterable<StreamEventLike>;
}

/** Narrow a saved collection request to one a workspace tab can hold (not a connection preset). */
export function isTabRequest(request: CollectionRequest | undefined): request is Request {
  return request !== undefined && !isConnectionPresetRequest(request);
}
