import { v4 as uuidv4 } from 'uuid';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { ECHO_URLS } from '@/lib/shared/echo-defaults';
import { addEvicted, type EvictedCounts } from '@/lib/shared/message-cap';
import { createPersistedStore } from '@/lib/shared/persistence/createPersistedStore';
import { CoalescingBuffer } from '@/lib/shared/streaming/coalescingBuffer';
import {
  clearComposerDrafts,
  composerRow,
  persistComposers,
  restoreComposers,
} from '@/lib/shared/streaming/composerDrafts';
import {
  coerceAssertionConfig,
  type MessageAssertionConfig,
  type MessageAssertionResult,
} from '@/lib/shared/streaming/messageAssertionState';
import {
  migrateConnectionTemplates,
  type WebSocketMessageTemplate,
  webSocketTemplateSchema,
} from '@/lib/shared/streaming/messageTemplates';
import {
  redactWebSocketForWebPersistence,
  scrubPersistedConnections,
} from '@/lib/shared/streamWebPersistence';
import { type ConsoleFrame, useConsoleStore } from '@/store/useConsoleStore';
import { emitStreamEvent } from '@/store/useStreamTimelineStore';
import type { AuthConfig, KeyValue } from '@/types';

export type WebSocketMessageType = 'sent' | 'received' | 'system';
export type WebSocketDataType = 'text' | 'binary';

/** Outcome of the per-frame assertion script for one received frame (#931). */
export type FrameAssertionResult = MessageAssertionResult;
/** Optional QuickJS script run against every received frame (#931). */
export type FrameAssertionConfig = MessageAssertionConfig;

export interface WebSocketMessage {
  id: string;
  type: WebSocketMessageType;
  dataType: WebSocketDataType;
  content: string;
  binaryData?: ArrayBuffer;
  timestamp: number;
  assertion?: FrameAssertionResult;
}

export interface WebSocketConnection {
  id: string;
  url: string;
  status: 'disconnected' | 'connecting' | 'connected' | 'reconnecting';
  messages: WebSocketMessage[];
  /** Runtime only: entries evicted by the 1,000-entry cap since the last clear. */
  droppedCount?: number;
  /** Runtime only: how many of those were sent / received. */
  evicted?: EvictedCounts | undefined;
  headers: KeyValue[];
  protocols: string[];
  autoReconnect: boolean;
  reconnectAttempts: number;
  maxReconnectAttempts: number;
  reconnectDelay: number;
  createdAt: number;
  lastConnectedAt?: number;
  heartbeatInterval: number; // ms, 0 = disabled
  heartbeatMessage: string;
  /** Desktop-only (#923): false disables the permessage-deflate offer. Unset = on. */
  perMessageDeflate?: boolean;
  /** Runtime-only (#923): subprotocol/extensions the server accepted on the last open. */
  negotiated?: { protocol: string; extensions: string } | undefined;
  /** Runtime-only (#919): round-trip time of the last answered desktop ping. */
  lastPingRttMs?: number | undefined;
  /** Saved messages, stored unresolved — `{{var}}` is substituted at send time. */
  templates: WebSocketMessageTemplate[];
  frameAssertion?: FrameAssertionConfig;
  /** Handshake auth (#894): header types only; unset or `none` inherits from the folder. */
  auth?: AuthConfig;
}

/** Control-frame state patched by the manager / connection options (#919, #923). */
export type WebSocketControlState = Pick<
  WebSocketConnection,
  'perMessageDeflate' | 'negotiated' | 'lastPingRttMs'
>;

interface WebSocketState {
  connections: Record<string, WebSocketConnection>;
  activeConnectionId: string | null;
  /**
   * Workspace-tab → connection mapping. Keeps each WS tab's connection
   * independent so switching tabs doesn't swap the live connection.
   */
  connectionByTabId: Record<string, string>;

  // Filter state
  messageFilter: WebSocketMessageType | 'all';
  searchQuery: string;

  // Actions
  createConnection: (url?: string) => string;
  removeConnection: (id: string) => void;
  setActiveConnection: (id: string | null) => void;
  /**
   * Idempotently returns the connection id bound to `tabId`, creating one if
   * the tab has none yet. Also flips `activeConnectionId` to point at it so
   * legacy callers still see the right connection.
   */
  ensureConnectionForTab: (tabId: string, url?: string) => string;
  /** Disconnects and removes the connection associated with `tabId`, if any. */
  cleanupConnectionForTab: (tabId: string) => void;

  // Connection state
  updateConnectionStatus: (id: string, status: WebSocketConnection['status']) => void;
  updateConnectionUrl: (id: string, url: string) => void;
  setReconnectAttempts: (id: string, attempts: number) => void;
  setAutoReconnect: (id: string, enabled: boolean) => void;
  setLastConnectedAt: (id: string, timestamp: number) => void;

  // Messages
  addMessage: (
    connectionId: string,
    type: WebSocketMessageType,
    content: string,
    dataType?: WebSocketDataType,
    binaryData?: ArrayBuffer
  ) => void;
  /** Batch append: one store update for many inbound frames (see `bufferReceivedMessage`). */
  addMessages: (connectionId: string, items: WebSocketMessageInput[]) => void;
  clearMessages: (connectionId: string) => void;

  // Headers
  /** Replace the whole header list (the key/value table drives edits through this). */
  setHeaders: (connectionId: string, headers: KeyValue[]) => void;

  // Protocols
  setProtocols: (connectionId: string, protocols: string[]) => void;
  setAuth: (connectionId: string, auth: AuthConfig) => void;

  /** Patch control-frame state (negotiated params, ping RTT, permessage-deflate). */
  patchControlState: (connectionId: string, patch: Partial<WebSocketControlState>) => void;
  // Templates + frame assertions
  setTemplates: (connectionId: string, templates: WebSocketMessageTemplate[]) => void;
  setFrameAssertion: (connectionId: string, config: FrameAssertionConfig) => void;
  setMessageAssertion: (
    connectionId: string,
    messageId: string,
    result: FrameAssertionResult
  ) => void;

  // Heartbeat
  setHeartbeatConfig: (connectionId: string, interval: number, message: string) => void;

  // Filtering
  setMessageFilter: (filter: WebSocketMessageType | 'all') => void;
  setSearchQuery: (query: string) => void;

  // Computed
  getActiveConnection: () => WebSocketConnection | null;
  getFilteredMessages: (connectionId: string) => WebSocketMessage[];
}

/** Migration guard: keep `frameAssertion` only when it has the expected shape. */
function coerceFrameAssertion(conn: Record<string, unknown>): Record<string, unknown> {
  const { frameAssertion, ...rest } = conn;
  const config = coerceAssertionConfig(frameAssertion);
  return config ? { ...rest, frameAssertion: config } : rest;
}

const DEFAULT_MAX_RECONNECT_ATTEMPTS = 5;
const DEFAULT_RECONNECT_DELAY = 1000; // 1 second, will use exponential backoff
const MAX_MESSAGES_PER_CONNECTION = 1000;

export interface WebSocketMessageInput {
  type: WebSocketMessageType;
  content: string;
  dataType?: WebSocketDataType;
  binaryData?: ArrayBuffer;
  /** When it arrived; defaults to when it is added to the log. */
  timestamp?: number;
}

type ConnectionsSlice = Pick<WebSocketState, 'connections'>;

/** Shallow-merge `patch` into one connection; a missing id leaves the state untouched. */
function patchConnection(
  state: ConnectionsSlice,
  id: string,
  patch: Partial<WebSocketConnection>
): ConnectionsSlice {
  const connection = state.connections[id];
  if (!connection) return state;
  return { connections: { ...state.connections, [id]: { ...connection, ...patch } } };
}

/** Inbound frames are batched into one store update per tick (a flood must not re-render per frame). */
const INBOUND_FLUSH_INTERVAL_MS = 100;

const inbound = new CoalescingBuffer<WebSocketMessageInput>(
  (connectionId, batch) => useWebSocketStore.getState().addMessages(connectionId, batch),
  { intervalMs: INBOUND_FLUSH_INTERVAL_MS }
);

/**
 * Queue a received frame. Frames land in the store within one flush interval,
 * in arrival order; any other `addMessage` flushes the queue first, so system
 * and sent rows never overtake frames that arrived before them.
 */
export function bufferReceivedMessage(connectionId: string, item: WebSocketMessageInput): void {
  inbound.push(connectionId, { timestamp: Date.now(), ...item });
}

/** Deliver buffered received frames now (connection teardown). */
export function flushReceivedMessages(connectionId: string): void {
  inbound.flush(connectionId);
}

export const useWebSocketStore = create<WebSocketState>()(
  persist(
    (set, get) => ({
      connections: {},
      activeConnectionId: null,
      connectionByTabId: {},
      messageFilter: 'all',
      searchQuery: '',

      createConnection: (url = ECHO_URLS.websocket) => {
        const id = uuidv4();
        const connection: WebSocketConnection = {
          id,
          url,
          status: 'disconnected',
          messages: [],
          headers: [],
          protocols: [],
          autoReconnect: true,
          reconnectAttempts: 0,
          maxReconnectAttempts: DEFAULT_MAX_RECONNECT_ATTEMPTS,
          reconnectDelay: DEFAULT_RECONNECT_DELAY,
          createdAt: Date.now(),
          heartbeatInterval: 0,
          heartbeatMessage: 'ping',
          templates: [],
        };

        set((state) => ({
          connections: { ...state.connections, [id]: connection },
          activeConnectionId: id,
        }));

        return id;
      },

      removeConnection: (id) => {
        clearComposerDrafts(id);
        set((state) => {
          const { [id]: _, ...rest } = state.connections;
          const nextMap = Object.fromEntries(
            Object.entries(state.connectionByTabId).filter(([, cid]) => cid !== id)
          );
          return {
            connections: rest,
            connectionByTabId: nextMap,
            activeConnectionId: state.activeConnectionId === id ? null : state.activeConnectionId,
          };
        });
      },

      setActiveConnection: (id) => set({ activeConnectionId: id }),

      ensureConnectionForTab: (tabId, url = ECHO_URLS.websocket) => {
        const existing = get().connectionByTabId[tabId];
        if (existing && get().connections[existing]) {
          if (get().activeConnectionId !== existing) set({ activeConnectionId: existing });
          return existing;
        }
        const id = get().createConnection(url);
        set((state) => ({
          connectionByTabId: { ...state.connectionByTabId, [tabId]: id },
          activeConnectionId: id,
        }));
        return id;
      },

      cleanupConnectionForTab: (tabId) => {
        const connectionId = get().connectionByTabId[tabId];
        if (!connectionId) return;
        clearComposerDrafts(connectionId);
        set((state) => {
          const { [connectionId]: _drop, ...restConns } = state.connections;
          const { [tabId]: _dropTab, ...restMap } = state.connectionByTabId;
          return {
            connections: restConns,
            connectionByTabId: restMap,
            activeConnectionId:
              state.activeConnectionId === connectionId ? null : state.activeConnectionId,
          };
        });
      },

      updateConnectionStatus: (id, status) =>
        set((state) => patchConnection(state, id, { status })),

      updateConnectionUrl: (id, url) => set((state) => patchConnection(state, id, { url })),

      setReconnectAttempts: (id, attempts) =>
        set((state) => patchConnection(state, id, { reconnectAttempts: attempts })),

      setAutoReconnect: (id, enabled) =>
        set((state) => patchConnection(state, id, { autoReconnect: enabled })),

      setLastConnectedAt: (id, timestamp) =>
        set((state) => patchConnection(state, id, { lastConnectedAt: timestamp })),

      addMessage: (connectionId, type, content, dataType = 'text', binaryData) => {
        // Anything buffered by `bufferReceivedMessage` arrived earlier: land it first.
        inbound.flush(connectionId);
        get().addMessages(connectionId, [
          { type, content, dataType, ...(binaryData !== undefined ? { binaryData } : {}) },
        ]);
      },

      addMessages: (connectionId, items) => {
        if (items.length === 0 || !get().connections[connectionId]) return;

        const built: WebSocketMessage[] = items.map((item) => ({
          id: uuidv4(),
          type: item.type,
          dataType: item.dataType ?? 'text',
          content: item.content,
          ...(item.binaryData !== undefined ? { binaryData: item.binaryData } : {}),
          timestamp: item.timestamp ?? Date.now(),
        }));

        let appended = false;
        set((state) => {
          const connection = state.connections[connectionId];
          if (!connection) return state;
          appended = true;

          let messages = connection.messages.concat(built);
          let droppedCount = connection.droppedCount ?? 0;
          let evicted = connection.evicted;

          // Keep only the latest MAX_MESSAGES_PER_CONNECTION
          if (messages.length > MAX_MESSAGES_PER_CONNECTION) {
            const over = messages.length - MAX_MESSAGES_PER_CONNECTION;
            droppedCount += over;
            evicted = addEvicted(
              evicted,
              messages.slice(0, over).map((m) => m.type)
            );
            messages = messages.slice(-MAX_MESSAGES_PER_CONNECTION);
          }

          return {
            connections: {
              ...state.connections,
              [connectionId]: { ...connection, messages, droppedCount, evicted },
            },
          };
        });
        if (!appended) return;

        // Side effects run after the state update, never inside the updater.
        // One console update per batch (not per frame): each addFrame copies the
        // frame log and notifies every console subscriber.
        const consoleFrames: Array<Omit<ConsoleFrame, 'id'>> = [];
        for (const newMessage of built) {
          const { type, dataType, content, binaryData } = newMessage;
          const direction = type === 'sent' ? 'out' : type === 'received' ? 'in' : 'system';
          // Mirror to the unified console so WS frames show up alongside
          // HTTP entries in the same UI.
          consoleFrames.push({
            timestamp: newMessage.timestamp,
            protocol: 'websocket',
            direction,
            connectionId,
            ...(dataType === 'binary' ? { label: 'binary' } : {}),
            payload: content,
            ...(binaryData ? { bytes: binaryData.byteLength } : {}),
          });
          emitStreamEvent({
            ts: newMessage.timestamp,
            protocol: 'websocket',
            connectionId,
            direction,
            label: dataType,
            payload: content,
            ...(binaryData ? { size: binaryData.byteLength } : {}),
          });
        }
        useConsoleStore.getState().addFrames(consoleFrames);
      },

      clearMessages: (connectionId) =>
        set((state) => {
          // Drop frames still buffered for the next flush, or they'd reappear.
          inbound.discard(connectionId);
          const connection = state.connections[connectionId];
          if (!connection) return state;

          return {
            connections: {
              ...state.connections,
              [connectionId]: {
                ...connection,
                messages: [],
                droppedCount: 0,
                evicted: undefined,
              },
            },
          };
        }),

      setHeaders: (connectionId, headers) =>
        set((state) => patchConnection(state, connectionId, { headers })),

      setProtocols: (connectionId, protocols) =>
        set((state) => patchConnection(state, connectionId, { protocols })),

      setAuth: (connectionId, auth) =>
        set((state) => patchConnection(state, connectionId, { auth })),

      patchControlState: (connectionId, patch) =>
        set((state) => patchConnection(state, connectionId, { ...patch })),

      setTemplates: (connectionId, templates) =>
        set((state) => patchConnection(state, connectionId, { templates })),

      setFrameAssertion: (connectionId, frameAssertion) =>
        set((state) => patchConnection(state, connectionId, { frameAssertion })),

      setMessageAssertion: (connectionId, messageId, assertion) =>
        set((state) => {
          const connection = state.connections[connectionId];
          if (!connection) return state;
          const index = connection.messages.findIndex((m) => m.id === messageId);
          if (index < 0) return state;
          const messages = [...connection.messages];
          messages[index] = { ...(messages[index] as WebSocketMessage), assertion };
          return {
            connections: { ...state.connections, [connectionId]: { ...connection, messages } },
          };
        }),

      setHeartbeatConfig: (connectionId, interval, message) =>
        set((state) => {
          const connection = state.connections[connectionId];
          if (!connection) return state;

          return {
            connections: {
              ...state.connections,
              [connectionId]: {
                ...connection,
                heartbeatInterval: interval,
                heartbeatMessage: message,
              },
            },
          };
        }),

      setMessageFilter: (filter) => set({ messageFilter: filter }),

      setSearchQuery: (query) => set({ searchQuery: query }),

      getActiveConnection: () => {
        const { connections, activeConnectionId } = get();
        return activeConnectionId ? (connections[activeConnectionId] ?? null) : null;
      },

      getFilteredMessages: (connectionId) => {
        const { connections, messageFilter, searchQuery } = get();
        const connection = connections[connectionId];
        if (!connection) return [];

        let messages = connection.messages;

        // Filter by type
        if (messageFilter !== 'all') {
          messages = messages.filter((m) => m.type === messageFilter);
        }

        // Filter by search query
        if (searchQuery.trim()) {
          const query = searchQuery.toLowerCase();
          messages = messages.filter((m) => m.content.toLowerCase().includes(query));
        }

        return messages;
      },
    }),
    createPersistedStore<WebSocketState>({
      store: 'websocketConnections',
      persistName: 'websocket-storage',
      version: 3,
      steps: [
        {
          name: 'add-message-templates',
          fromVersion: 1,
          apply: (state) => ({
            state: migrateConnectionTemplates(state, webSocketTemplateSchema, coerceFrameAssertion),
          }),
        },
        {
          // #928: blobs written before credential redaction (web only).
          name: 'redact-web-credentials',
          fromVersion: 2,
          apply: (state) => ({
            state: scrubPersistedConnections(state, redactWebSocketForWebPersistence),
          }),
        },
      ],
      merge: (row, current) => ({
        ...current,
        ...restoreComposers('websocket', row as Partial<typeof current> | undefined),
      }),
      partialize: (state) => ({
        // Don't persist messages or connection status to avoid stale data
        connections: Object.fromEntries(
          Object.entries(state.connections).map(([id, conn]) => [
            id,
            {
              // #928: the browser's IndexedDB is unencrypted; desktop passes through.
              ...redactWebSocketForWebPersistence(conn),
              status: 'disconnected' as const,
              messages: [], // Don't persist messages
              droppedCount: undefined,
              evicted: undefined,
              reconnectAttempts: 0,
              negotiated: undefined, // runtime-only (#923)
              lastPingRttMs: undefined, // runtime-only (#919)
              ...composerRow('websocket', id),
            },
          ])
        ),
        activeConnectionId: state.activeConnectionId,
        connectionByTabId: state.connectionByTabId,
      }),
    })
  )
);

persistComposers('websocket', () => useWebSocketStore.setState({}));
