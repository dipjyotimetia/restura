import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { reapMqttConnectionSecrets } from '@/features/mqtt/lib/mqttSecretReaper';
import { emitMqttTimeline, toConsoleFrame } from '@/features/mqtt/lib/mqttStreamMirror';
import { appendToConnectionLog } from '@/lib/shared/message-cap';
import { createPersistedStore } from '@/lib/shared/persistence/createPersistedStore';
import {
  clearComposerDrafts,
  composerRow,
  persistComposers,
  restoreComposers,
} from '@/lib/shared/streaming/composerDrafts';
import { createConnectionListeners } from '@/lib/shared/streaming/connectionListeners';
import {
  type MessageAssertionConfig,
  type MessageAssertionResult,
  sanitizeAssertionConfigs,
} from '@/lib/shared/streaming/messageAssertionState';
import {
  type MqttPublishTemplate,
  migrateConnectionTemplates,
  mqttTemplateSchema,
} from '@/lib/shared/streaming/messageTemplates';
import { useConsoleStore } from '@/store/useConsoleStore';

/** 4 = MQTT 3.1.1, 5 = MQTT 5.0. */
export type MqttProtocolVersion = 4 | 5;
export type MqttQoS = 0 | 1 | 2;
export type MqttMessageDirection = 'sent' | 'received' | 'system';

/**
 * Sentinel marker for secrets the store must never serialize in clear.
 * The real value lives in a main-process secret handle keyed by the
 * connection + field (`src/lib/shared/broker-secrets.ts`); `mqttManager` sends
 * the handle reference and main resolves it at wire time (ADR-0007).
 */
export const MQTT_SECRET_SENTINEL = '__restura_secret__';
export const DEFAULT_MQTT_CONNECT_TIMEOUT = 30_000;

export interface MqttTls {
  caPath?: string;
  certPath?: string;
  keyPath?: string;
  /** Persisted as the sentinel; real value comes from secureStorage */
  passphrase?: string;
  rejectUnauthorized?: boolean;
}

/** MQTT 5.0 Will Properties (§3.1.3.2) — sent only on a v5 connection. */
export interface MqttWillProperties {
  willDelayInterval?: number;
  messageExpiryInterval?: number;
  contentType?: string;
  responseTopic?: string;
  /** UTF-8 correlation token. */
  correlationData?: string;
  payloadFormatIndicator?: boolean;
  userProperties?: Record<string, string>;
}

export interface MqttLwt {
  topic: string;
  payload: string;
  qos: MqttQoS;
  retain: boolean;
  properties?: MqttWillProperties;
}

/** MQTT 5.0 CONNECT Properties (§3.1.2.11) beyond Session Expiry. */
export interface MqttConnectProperties {
  receiveMaximum?: number;
  maximumPacketSize?: number;
  topicAliasMaximum?: number;
  requestResponseInformation?: boolean;
  requestProblemInformation?: boolean;
  userProperties?: Record<string, string>;
  authenticationMethod?: string;
  /** UTF-8 initial authentication data — persisted as the sentinel (secret handle). */
  authenticationData?: string;
}

/** MQTT 5.0 Subscription Options (§3.8.3.1). */
export interface MqttSubscriptionOptions {
  noLocal?: boolean;
  retainAsPublished?: boolean;
  retainHandling?: 0 | 1 | 2;
}

export interface MqttSubscription {
  topicFilter: string;
  requestedQos: MqttQoS;
  grantedQos?: MqttQoS;
  status: 'subscribing' | 'subscribed' | 'error';
  options?: MqttSubscriptionOptions;
  subscriptionIdentifier?: number;
}

const storedSubscriptionSchema = z.object({
  topicFilter: z.string().min(1),
  requestedQos: z.union([z.literal(0), z.literal(1), z.literal(2)]),
  options: z
    .object({
      noLocal: z.boolean().optional(),
      retainAsPublished: z.boolean().optional(),
      retainHandling: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
    })
    .optional(),
  subscriptionIdentifier: z.number().int().positive().optional(),
});

/** Subscriptions read back from disk; a malformed one is dropped. */
function storedSubscriptions(value: unknown): MqttSubscription[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): MqttSubscription[] => {
    const parsed = storedSubscriptionSchema.safeParse(entry);
    if (!parsed.success) return [];
    const { options, subscriptionIdentifier, ...asked } = parsed.data;
    return [
      {
        ...asked,
        ...(options ? { options: options as MqttSubscriptionOptions } : {}),
        ...(subscriptionIdentifier !== undefined ? { subscriptionIdentifier } : {}),
        status: 'subscribing',
      },
    ];
  });
}

export interface MqttMessage {
  id: string;
  direction: MqttMessageDirection;
  topic: string;
  qos: MqttQoS;
  retain: boolean;
  dup?: boolean;
  /** UTF-8 text, or base64 when `payloadEncoding === 'base64'` (non-UTF-8 bytes). */
  payload: string;
  payloadEncoding?: 'utf8' | 'base64';
  // MQTT 5.0 metadata (undefined on a v3.1.1 connection)
  userProperties?: Record<string, string | string[]>;
  messageExpiryInterval?: number;
  contentType?: string;
  responseTopic?: string;
  // MQTT 5 request/response correlation token (received messages).
  correlationData?: string;
  correlationDataEncoding?: 'utf8' | 'base64';
  payloadFormatIndicator?: boolean;
  /** Request/response round-trip time, on the matched reply. */
  latencyMs?: number;
  // MQTT 5 subscription identifier(s) — which subscription matched this message.
  subscriptionIdentifier?: number | number[];
  reasonCode?: number;
  packetId?: number;
  timestamp: number;
  error?: string;
  /** Outcome of the connection's assertion script (received messages only, #936). */
  assertion?: MessageAssertionResult;
}

export interface MqttConnection {
  id: string;
  name: string;
  brokerUrl: string;
  protocolVersion: MqttProtocolVersion;
  clientId: string;
  keepalive: number;
  cleanStart: boolean;
  connectTimeout: number;
  autoReconnect: boolean;
  username?: string;
  /** Persisted as the sentinel; real value comes from secureStorage */
  password?: string;
  tls?: MqttTls;
  lwt?: MqttLwt;
  /** MQTT 5.0 only */
  sessionExpiryInterval?: number;
  /** MQTT 5.0 only */
  connectProperties?: MqttConnectProperties;
  status: 'disconnected' | 'connecting' | 'connected' | 'reconnecting';
  /** Runtime (not persisted): client id assigned by the broker for an empty one. */
  assignedClientId?: string;
  /** Runtime (not persisted): broker's CONNACK Topic Alias Maximum. */
  serverTopicAliasMaximum?: number;
  // Active subscriptions
  subscriptions: MqttSubscription[];
  messages: MqttMessage[];
  /** Runtime only: entries evicted by the 1,000-entry cap since the last clear. */
  droppedCount?: number;
  /** Saved publishes, stored unresolved — `{{var}}` is substituted at publish time. */
  templates: MqttPublishTemplate[];
  /** QuickJS assertion script run on every received message (#936). */
  messageAssertion?: MessageAssertionConfig;
  createdAt: number;
  lastConnectedAt?: number;
}

interface MqttState {
  connections: Record<string, MqttConnection>;
  activeConnectionId: string | null;
  /** Workspace-tab → connection mapping (mirrors useKafkaStore). */
  connectionByTabId: Record<string, string>;
  messageFilter: MqttMessageDirection | 'all';
  searchQuery: string;

  // Lifecycle
  createConnection: (
    init?: Partial<Pick<MqttConnection, 'name' | 'brokerUrl' | 'clientId'>>
  ) => string;
  removeConnection: (id: string) => void;
  setActiveConnection: (id: string | null) => void;
  ensureConnectionForTab: (tabId: string) => string;
  cleanupConnectionForTab: (tabId: string) => void;

  // Connection metadata
  updateConnection: (
    id: string,
    patch: Partial<Omit<MqttConnection, 'id' | 'createdAt' | 'messages' | 'subscriptions'>>
  ) => void;
  updateTls: (id: string, tls: MqttTls | undefined) => void;
  updateLwt: (id: string, lwt: MqttLwt | undefined) => void;
  updateStatus: (id: string, status: MqttConnection['status']) => void;

  // Subscriptions
  upsertSubscription: (connectionId: string, sub: MqttSubscription) => void;
  patchSubscription: (
    connectionId: string,
    topicFilter: string,
    patch: Partial<MqttSubscription>
  ) => void;
  removeSubscription: (connectionId: string, topicFilter: string) => void;

  // Messages
  addMessage: (
    connectionId: string,
    message: Omit<MqttMessage, 'id' | 'timestamp'> & { timestamp?: number }
  ) => void;
  /** Batch append — one store update + one console-frame batch for many inbound messages. */
  addMessages: (
    connectionId: string,
    messages: Array<Omit<MqttMessage, 'id' | 'timestamp'> & { timestamp?: number }>
  ) => void;
  clearMessages: (connectionId: string) => void;

  // Filter
  setMessageFilter: (filter: MqttMessageDirection | 'all') => void;
  setSearchQuery: (q: string) => void;

  // Selectors
  getActiveConnection: () => MqttConnection | null;
  getFilteredMessages: (connectionId: string) => MqttMessage[];
}

type MqttMessageInput = Omit<MqttMessage, 'id' | 'timestamp'> & { timestamp?: number };

function buildMqttMessage(message: MqttMessageInput): MqttMessage {
  return { ...message, id: uuidv4(), timestamp: message.timestamp ?? Date.now() };
}

const clearListeners = createConnectionListeners();
const beforeAppendListeners = createConnectionListeners();

/** Notified when a connection's message log is cleared (the inbound buffer drops pending messages). */
export const onMqttMessagesCleared = clearListeners.subscribe;

/**
 * Notified before a single sent/system row is appended, so the manager can
 * flush buffered inbound messages first (keeps the log in arrival order).
 */
export const onMqttBeforeAppend = beforeAppendListeners.subscribe;

/** The single capped append both `addMessage` and `addMessages` go through. */
function appendToConnection(
  state: MqttState,
  connectionId: string,
  built: MqttMessage[]
): Partial<MqttState> | MqttState {
  const connections = appendToConnectionLog(state.connections, connectionId, built);
  return connections ? { connections } : state;
}

function makeDefaultConnection(
  init?: Partial<Pick<MqttConnection, 'name' | 'brokerUrl' | 'clientId'>>
): MqttConnection {
  const id = uuidv4();
  return {
    id,
    name: init?.name ?? 'MQTT connection',
    brokerUrl: init?.brokerUrl ?? 'mqtt://localhost:1883',
    protocolVersion: 5,
    clientId: init?.clientId ?? `restura-${id.slice(0, 8)}`,
    keepalive: 60,
    cleanStart: true,
    connectTimeout: DEFAULT_MQTT_CONNECT_TIMEOUT,
    autoReconnect: true,
    status: 'disconnected',
    subscriptions: [],
    messages: [],
    templates: [],
    createdAt: Date.now(),
  };
}

export const useMqttStore = create<MqttState>()(
  persist(
    (set, get) => ({
      connections: {},
      activeConnectionId: null,
      connectionByTabId: {},
      messageFilter: 'all',
      searchQuery: '',

      createConnection: (init) => {
        const conn = makeDefaultConnection(init);
        set((state) => ({
          connections: { ...state.connections, [conn.id]: conn },
          activeConnectionId: conn.id,
        }));
        return conn.id;
      },

      ensureConnectionForTab: (tabId) => {
        const existing = get().connectionByTabId[tabId];
        if (existing && get().connections[existing]) {
          if (get().activeConnectionId !== existing) set({ activeConnectionId: existing });
          return existing;
        }
        const id = get().createConnection();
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
        reapMqttConnectionSecrets(connectionId);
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

      removeConnection: (id) =>
        set((state) => {
          clearComposerDrafts(id);
          reapMqttConnectionSecrets(id);
          const { [id]: _removed, ...rest } = state.connections;
          const nextMap = Object.fromEntries(
            Object.entries(state.connectionByTabId).filter(([, cid]) => cid !== id)
          );
          return {
            connections: rest,
            connectionByTabId: nextMap,
            activeConnectionId: state.activeConnectionId === id ? null : state.activeConnectionId,
          };
        }),

      setActiveConnection: (id) => set({ activeConnectionId: id }),

      updateConnection: (id, patch) =>
        set((state) => {
          const conn = state.connections[id];
          if (!conn) return state;
          return { connections: { ...state.connections, [id]: { ...conn, ...patch } } };
        }),

      updateTls: (id, tls) =>
        set((state) => {
          const conn = state.connections[id];
          if (!conn) return state;
          const next = { ...conn };
          if (tls === undefined) delete next.tls;
          else next.tls = tls;
          return { connections: { ...state.connections, [id]: next } };
        }),

      updateLwt: (id, lwt) =>
        set((state) => {
          const conn = state.connections[id];
          if (!conn) return state;
          const next = { ...conn };
          if (lwt === undefined) delete next.lwt;
          else next.lwt = lwt;
          return { connections: { ...state.connections, [id]: next } };
        }),

      updateStatus: (id, status) =>
        set((state) => {
          const conn = state.connections[id];
          if (!conn) return state;
          const next: MqttConnection =
            status === 'connected'
              ? { ...conn, status, lastConnectedAt: Date.now() }
              : { ...conn, status };
          return { connections: { ...state.connections, [id]: next } };
        }),

      upsertSubscription: (connectionId, sub) =>
        set((state) => {
          const conn = state.connections[connectionId];
          if (!conn) return state;
          const others = conn.subscriptions.filter((s) => s.topicFilter !== sub.topicFilter);
          return {
            connections: {
              ...state.connections,
              [connectionId]: { ...conn, subscriptions: [...others, sub] },
            },
          };
        }),

      patchSubscription: (connectionId, topicFilter, patch) =>
        set((state) => {
          const conn = state.connections[connectionId];
          if (!conn) return state;
          return {
            connections: {
              ...state.connections,
              [connectionId]: {
                ...conn,
                subscriptions: conn.subscriptions.map((s) =>
                  s.topicFilter === topicFilter ? { ...s, ...patch } : s
                ),
              },
            },
          };
        }),

      removeSubscription: (connectionId, topicFilter) =>
        set((state) => {
          const conn = state.connections[connectionId];
          if (!conn) return state;
          return {
            connections: {
              ...state.connections,
              [connectionId]: {
                ...conn,
                subscriptions: conn.subscriptions.filter((s) => s.topicFilter !== topicFilter),
              },
            },
          };
        }),

      addMessage: (connectionId, message) => {
        // Inbound messages still in the coalescing buffer arrived before this
        // sent/system row — flush them first so the log keeps arrival order.
        beforeAppendListeners.notify(connectionId);
        const conn = get().connections[connectionId];
        if (!conn) return;
        const next = buildMqttMessage(message);
        set((state) => appendToConnection(state, connectionId, [next]));
        useConsoleStore.getState().addFrame(toConsoleFrame(connectionId, next));
        emitMqttTimeline(connectionId, next);
      },

      addMessages: (connectionId, messages) => {
        const conn = get().connections[connectionId];
        if (!conn || messages.length === 0) return;
        const built = messages.map(buildMqttMessage);
        set((state) => appendToConnection(state, connectionId, built));
        useConsoleStore.getState().addFrames(built.map((m) => toConsoleFrame(connectionId, m)));
        for (const m of built) emitMqttTimeline(connectionId, m);
      },

      clearMessages: (connectionId) => {
        // Drop messages still buffered for the next flush, or they'd reappear.
        clearListeners.notify(connectionId);
        set((state) => {
          const conn = state.connections[connectionId];
          if (!conn) return state;
          return {
            connections: {
              ...state.connections,
              [connectionId]: { ...conn, messages: [], droppedCount: 0 },
            },
          };
        });
      },

      setMessageFilter: (filter) => set({ messageFilter: filter }),
      setSearchQuery: (q) => set({ searchQuery: q }),

      getActiveConnection: () => {
        const { connections, activeConnectionId } = get();
        return activeConnectionId ? (connections[activeConnectionId] ?? null) : null;
      },

      getFilteredMessages: (connectionId) => {
        const { connections, messageFilter, searchQuery } = get();
        const conn = connections[connectionId];
        if (!conn) return [];
        let messages = conn.messages;
        if (messageFilter !== 'all') {
          messages = messages.filter((m) => m.direction === messageFilter);
        }
        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase();
          messages = messages.filter(
            (m) => m.payload.toLowerCase().includes(q) || m.topic.toLowerCase().includes(q)
          );
        }
        return messages;
      },
    }),
    createPersistedStore<MqttState>({
      store: 'mqttConnections',
      persistName: 'mqtt-storage',
      version: 2,
      steps: [
        {
          name: 'add-publish-templates',
          fromVersion: 1,
          apply: (state) => ({
            state: migrateConnectionTemplates(state, mqttTemplateSchema),
          }),
        },
      ],
      onRehydrate: (state) => {
        sanitizeAssertionConfigs(state?.connections, 'messageAssertion');
        for (const conn of Object.values(state?.connections ?? {})) {
          conn.subscriptions = storedSubscriptions(conn.subscriptions);
        }
      },
      merge: (row, current) => ({
        ...current,
        ...restoreComposers('mqtt', row as Partial<typeof current> | undefined),
      }),
      partialize: (state) => ({
        connections: Object.fromEntries(
          Object.entries(state.connections).map(([id, conn]) => [
            id,
            {
              ...conn,
              // Never persist runtime state — and never persist plaintext
              // secrets. The renderer keeps sentinels; resolution happens at
              // IPC time in the main process.
              status: 'disconnected' as const,
              messages: [] as MqttMessage[],
              ...composerRow('mqtt', id),
              droppedCount: undefined,
              // What the user asked for; Connect sends it to the broker again.
              subscriptions: conn.subscriptions.map(
                ({ grantedQos: _granted, ...asked }): MqttSubscription => ({
                  ...asked,
                  status: 'subscribing',
                })
              ),
              assignedClientId: undefined,
              serverTopicAliasMaximum: undefined,
              ...(conn.connectProperties?.authenticationData
                ? {
                    connectProperties: {
                      ...conn.connectProperties,
                      authenticationData: MQTT_SECRET_SENTINEL,
                    },
                  }
                : {}),
              password: conn.password ? MQTT_SECRET_SENTINEL : undefined,
              ...(conn.tls
                ? {
                    tls: {
                      ...conn.tls,
                      passphrase: conn.tls.passphrase ? MQTT_SECRET_SENTINEL : undefined,
                    },
                  }
                : {}),
            },
          ])
        ),
        activeConnectionId: state.activeConnectionId,
        connectionByTabId: state.connectionByTabId,
      }),
    })
  )
);

persistComposers('mqtt', () => useMqttStore.setState({}));
