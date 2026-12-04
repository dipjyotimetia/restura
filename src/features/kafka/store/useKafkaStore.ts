import {
  isExternalSecretRef,
  isSecretHandle,
  type SecretValue,
  unwrapSecret,
} from '@shared/secrets/secret-ref';
import { v4 as uuidv4 } from 'uuid';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { reapKafkaConnectionSecrets } from '@/features/kafka/lib/kafkaSecretReaper';
import { capMessages, droppedByCap, MAX_MESSAGES_PER_CONNECTION } from '@/lib/shared/message-cap';
import { createPersistedStore } from '@/lib/shared/persistence/createPersistedStore';
import { clearComposerDrafts } from '@/lib/shared/streaming/composerDrafts';
import { migrateConnectionTemplates } from '@/lib/shared/streaming/messageTemplates';
import { type ConsoleFrame, useConsoleStore } from '@/store/useConsoleStore';
import { emitStreamEvent } from '@/store/useStreamTimelineStore';
import { type KafkaProduceTemplate, kafkaTemplateSchema } from '../lib/kafkaTemplates';

export type KafkaSecurityProtocol = 'PLAINTEXT' | 'SASL_PLAINTEXT' | 'SASL_SSL' | 'SSL';
export type KafkaSaslMechanism =
  | 'PLAIN'
  | 'SCRAM-SHA-256'
  | 'SCRAM-SHA-512'
  | 'OAUTHBEARER'
  | 'GSSAPI'
  | 'AWS_MSK_IAM';
export type KafkaPasswordMechanism = 'PLAIN' | 'SCRAM-SHA-256' | 'SCRAM-SHA-512';
export type KafkaCompression = 'none' | 'gzip' | 'snappy' | 'lz4' | 'zstd';
export type KafkaAcks = 0 | 1 | -1;

/**
 * Sentinel marker for secrets the store must never serialize in clear.
 * The real value lives in the main-process secret-handle store under the
 * deterministic handle for `kafka:<connectionId>:<field>`
 * (`src/lib/shared/broker-secrets.ts`); `kafkaManager` sends that handle — never
 * the plaintext — and main resolves it at connect (SEC-K3).
 */
export const KAFKA_SECRET_SENTINEL = '__restura_secret__';

/**
 * Opaque reference to a secret held in the main-process SecretRef handle store
 * (ADR-0007). The renderer never sees the plaintext — main resolves it at
 * connect / token-refresh time. Only handles are ever persisted.
 */
export interface KafkaSecretHandle {
  kind: 'handle';
  id: string;
  label?: string;
}

export interface KafkaOAuthClientCredentialsSasl {
  mechanism: 'OAUTHBEARER';
  mode: 'client-credentials';
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: KafkaSecretHandle;
  scope?: string;
  extensions?: Record<string, string>;
}

export interface KafkaMskIamSasl {
  mechanism: 'AWS_MSK_IAM';
  region: string;
  credentialSource: 'static' | 'profile';
  accessKeyId?: string;
  secretAccessKey?: KafkaSecretHandle;
  sessionToken?: KafkaSecretHandle;
  /** Named profile from ~/.aws/config|credentials (resolved in main). */
  profile?: string;
  /**
   * Explicit opt-in to send the signed MSK IAM token to brokers that are not
   * `*.kafka.<region>.amazonaws.com` hosts (PrivateLink / custom DNS).
   */
  allowNonAwsBrokerHosts?: boolean;
}

export type KafkaSasl =
  | {
      mechanism: KafkaPasswordMechanism;
      username: string;
      /** Persisted as the sentinel; real value lives in a main-process handle */
      password: string;
    }
  | {
      mechanism: 'OAUTHBEARER';
      /** Absent on configs saved before client-credentials support. */
      mode?: 'static';
      /** Persisted as the sentinel; real value lives in a main-process handle */
      token: string;
      extensions?: Record<string, string>;
    }
  | KafkaOAuthClientCredentialsSasl
  | { mechanism: 'GSSAPI'; serviceName?: string; principal?: string }
  | KafkaMskIamSasl;

export function isKafkaPasswordSasl(
  sasl: KafkaSasl | undefined
): sasl is Extract<KafkaSasl, { mechanism: KafkaPasswordMechanism }> {
  return (
    sasl?.mechanism === 'PLAIN' ||
    sasl?.mechanism === 'SCRAM-SHA-256' ||
    sasl?.mechanism === 'SCRAM-SHA-512'
  );
}

export function isKafkaStaticOAuthSasl(
  sasl: KafkaSasl | undefined
): sasl is Extract<KafkaSasl, { mechanism: 'OAUTHBEARER'; token: string }> {
  return sasl?.mechanism === 'OAUTHBEARER' && sasl.mode !== 'client-credentials';
}

/** Default SASL block when the user picks a mechanism in the connection form. */
export function defaultKafkaSasl(mechanism: KafkaSaslMechanism): KafkaSasl {
  switch (mechanism) {
    case 'OAUTHBEARER':
      return { mechanism, mode: 'static', token: '' };
    case 'GSSAPI':
      return { mechanism, serviceName: 'kafka' };
    case 'AWS_MSK_IAM':
      return { mechanism, region: '', credentialSource: 'static' };
    default:
      return { mechanism, username: '', password: '' };
  }
}

export interface KafkaTls {
  caPath?: string;
  certPath?: string;
  keyPath?: string;
  /** Persisted as the sentinel; real value lives in a main-process handle */
  passphrase?: string;
  rejectUnauthorized?: boolean;
}

export interface KafkaAuth {
  securityProtocol: KafkaSecurityProtocol;
  sasl?: KafkaSasl;
  tls?: KafkaTls;
}

/**
 * Confluent Schema Registry config. When set, the consumer decodes
 * Avro/Protobuf/JSON Schema messages via the registry. Auth secrets persist as
 * the sentinel; real values live in main-process handles (resolved in main).
 * HTTPS uses the Settings TLS policy (custom CA, mTLS, verify) for its host.
 */
export interface KafkaRegistry {
  url: string;
  /** Registry auth scheme; absent means HTTP Basic (the pre-bearer shape). */
  authType?: 'basic' | 'bearer';
  auth?: {
    username?: string;
    /** Persisted as the sentinel; real value lives in a main-process handle */
    password?: string;
  };
  /**
   * Bearer token (ADR-0007): keychain handles / external references persist
   * as-is and resolve only in main; an inline token persists as the sentinel.
   */
  bearerToken?: SecretValue;
}

/** Registry schema that decoded a consumed field. */
export interface KafkaSchemaRef {
  id: number;
  subject?: string;
  version?: number;
}

export interface KafkaProducedAck {
  topic: string;
  partition: number;
  offset: string;
  timestamp: number;
}

export type KafkaMessageDirection = 'sent' | 'received' | 'system';
export type KafkaPayloadEncoding = 'utf8' | 'base64';

export interface KafkaMessage {
  id: string;
  direction: KafkaMessageDirection;
  topic: string;
  partition?: number;
  offset?: string;
  key?: string;
  keyEncoding?: KafkaPayloadEncoding;
  keySchema?: KafkaSchemaRef;
  value: string;
  valueEncoding?: KafkaPayloadEncoding;
  valueSchema?: KafkaSchemaRef;
  tombstone?: boolean;
  headers?: Record<string, string>;
  binaryHeaders?: { key: string; value: string }[];
  commitToken?: string;
  timestamp: number;
  error?: string;
}

/**
 * `browse` reads without joining/creating a consumer group or committing
 * offsets (#930); `group` is a regular group member. Absent means `group` —
 * the behaviour every connection had before browse mode existed.
 */
export type KafkaConsumerMembership = 'browse' | 'group';

/** Default "last N per partition" for a fresh browse. */
export const KAFKA_DEFAULT_BROWSE_LAST_N = 50;

export interface KafkaConsumerState {
  membership?: KafkaConsumerMembership;
  /** Used in group mode only. */
  groupId: string;
  topics: string[];
  fromBeginning: boolean;
  mode: 'committed' | 'latest' | 'earliest' | 'manual' | 'timestamp' | 'last-n';
  /** Browse `last-n` start: records per partition. */
  lastN?: number;
  /** Browse only: stop after this many records in total. */
  maxMessages?: number;
  fallbackMode: 'latest' | 'earliest' | 'fail';
  commitPolicy: 'auto' | 'manual';
  isolation: 'read-uncommitted' | 'read-committed';
  groupProtocol: 'classic' | 'consumer';
  groupState?: string;
  lag?: { topic: string; offsets: string[] }[];
  groupInstanceId?: string;
  groupRemoteAssignor?: string;
  sessionTimeoutMs?: number;
  rebalanceTimeoutMs?: number;
  heartbeatIntervalMs?: number;
  autoCommitIntervalMs?: number;
  minBytes?: number;
  maxBytes?: number;
  maxBytesPerPartition?: number;
  maxWaitTimeMs?: number;
  highWaterMark?: number;
  /**
   * Partitions (`topic:partition`) paused on the live consumer. Runtime-only:
   * cleared whenever the subscription leaves 'subscribed' and never persisted.
   */
  pausedPartitions?: string[];
  status: 'idle' | 'subscribing' | 'subscribed' | 'error';
}

export interface KafkaConnection {
  id: string;
  name: string;
  clientId: string;
  bootstrapBrokers: string[];
  auth: KafkaAuth;
  status: 'disconnected' | 'connecting' | 'connected';
  defaultTopic: string;
  defaultPartitionKey: string;
  acks: KafkaAcks;
  compression: KafkaCompression;
  /** Idempotent producer — exactly-once-per-partition dedup; forces acks=-1. */
  idempotent: boolean;
  transactionalId?: string;
  /** Optional Confluent Schema Registry — enables Avro/Protobuf/JSON decode. */
  registry?: KafkaRegistry;
  consumer: KafkaConsumerState;
  messages: KafkaMessage[];
  /** Saved produces (stored unresolved; `{{var}}` resolves at send time). */
  templates?: KafkaProduceTemplate[];
  /** Runtime only: entries evicted by the 1,000-entry cap since the last clear. */
  droppedCount?: number;
  createdAt: number;
  lastConnectedAt?: number;
}

interface KafkaState {
  connections: Record<string, KafkaConnection>;
  activeConnectionId: string | null;
  /** Workspace-tab → connection mapping (mirrors useWebSocketStore). */
  connectionByTabId: Record<string, string>;
  messageFilter: KafkaMessageDirection | 'all';
  searchQuery: string;

  // Lifecycle
  createConnection: (
    init?: Partial<Pick<KafkaConnection, 'name' | 'bootstrapBrokers' | 'clientId'>>
  ) => string;
  removeConnection: (id: string) => void;
  setActiveConnection: (id: string | null) => void;
  /** Idempotent — returns the existing tab connection or creates a fresh one. */
  ensureConnectionForTab: (tabId: string) => string;
  /** Disconnects (async, best-effort) and removes the connection bound to `tabId`. */
  cleanupConnectionForTab: (tabId: string) => void;

  // Connection metadata
  updateConnection: (
    id: string,
    patch: Partial<Omit<KafkaConnection, 'id' | 'createdAt' | 'messages' | 'consumer'>>
  ) => void;
  updateAuth: (id: string, auth: KafkaAuth) => void;
  updateConsumer: (id: string, patch: Partial<KafkaConsumerState>) => void;
  /**
   * Setting `status` to `'connected'` also stamps `lastConnectedAt`. Co-locating
   * the two writes keeps callers from accidentally setting one without the other.
   */
  updateStatus: (id: string, status: KafkaConnection['status']) => void;

  // Messages
  addMessage: (connectionId: string, message: KafkaMessageInput) => void;
  /**
   * Append a batch in one store update (one console write, one re-render).
   * Used by the consumer path, which buffers inbound records and flushes ~10 Hz.
   */
  addMessages: (connectionId: string, messages: KafkaMessageInput[]) => void;
  /** Count records evicted before they reached the log (inbound buffer overflow). */
  addDropped: (connectionId: string, count: number) => void;
  clearMessages: (connectionId: string) => void;

  // Filter
  setMessageFilter: (filter: KafkaMessageDirection | 'all') => void;
  setSearchQuery: (q: string) => void;

  // Selectors
  getActiveConnection: () => KafkaConnection | null;
  getFilteredMessages: (connectionId: string) => KafkaMessage[];
}

const clearListeners = new Set<(connectionId: string) => void>();

/** Notified when a connection's message log is cleared (the inbound buffer drops pending records). */
export function onKafkaMessagesCleared(listener: (connectionId: string) => void): () => void {
  clearListeners.add(listener);
  return () => clearListeners.delete(listener);
}

export type KafkaMessageInput = Omit<KafkaMessage, 'id' | 'timestamp'> & { timestamp?: number };

function buildKafkaMessage(message: KafkaMessageInput): KafkaMessage {
  return { ...message, id: uuidv4(), timestamp: message.timestamp ?? Date.now() };
}

function frameDirection(direction: KafkaMessageDirection): 'out' | 'in' | 'system' {
  return direction === 'sent' ? 'out' : direction === 'received' ? 'in' : 'system';
}

function toConsoleFrame(connectionId: string, m: KafkaMessage): Omit<ConsoleFrame, 'id'> {
  return {
    timestamp: m.timestamp,
    protocol: 'kafka',
    direction: frameDirection(m.direction),
    connectionId,
    label: m.topic,
    payload: m.value ?? '',
  };
}

function emitKafkaTimeline(connectionId: string, m: KafkaMessage): void {
  emitStreamEvent({
    ts: m.timestamp,
    protocol: 'kafka',
    connectionId,
    direction: frameDirection(m.direction),
    kind: m.error ? 'error' : undefined,
    label: m.topic,
    payload: m.value ?? '',
    meta: { partition: m.partition, offset: m.offset, key: m.key, tombstone: m.tombstone },
  });
}

function makeDefaultConnection(
  init?: Partial<Pick<KafkaConnection, 'name' | 'bootstrapBrokers' | 'clientId'>>
): KafkaConnection {
  const id = uuidv4();
  return {
    id,
    name: init?.name ?? 'Kafka connection',
    clientId: init?.clientId ?? `restura-${id.slice(0, 8)}`,
    bootstrapBrokers: init?.bootstrapBrokers ?? ['localhost:9092'],
    auth: { securityProtocol: 'PLAINTEXT' },
    status: 'disconnected',
    defaultTopic: '',
    defaultPartitionKey: '',
    acks: 1,
    compression: 'none',
    idempotent: false,
    consumer: {
      membership: 'browse',
      groupId: `restura-${id.slice(0, 8)}`,
      topics: [],
      fromBeginning: false,
      mode: 'last-n',
      lastN: KAFKA_DEFAULT_BROWSE_LAST_N,
      fallbackMode: 'latest',
      commitPolicy: 'auto',
      isolation: 'read-uncommitted',
      groupProtocol: 'classic',
      status: 'idle',
    },
    messages: [],
    templates: [],
    createdAt: Date.now(),
  };
}

export function migrateKafkaV1ToV2(state: unknown): unknown {
  if (!state || typeof state !== 'object') return state;
  const root = state as { connections?: Record<string, KafkaConnection> };
  if (!root.connections) return state;
  return {
    ...root,
    connections: Object.fromEntries(
      Object.entries(root.connections).map(([id, connection]) => [
        id,
        {
          ...connection,
          consumer: {
            ...connection.consumer,
            mode: connection.consumer.fromBeginning ? 'earliest' : 'latest',
            fallbackMode: 'latest',
            commitPolicy: 'auto',
            isolation: 'read-uncommitted',
            groupProtocol: 'classic',
          },
        },
      ])
    ),
  };
}

/**
 * v3 adds `membership`. A connection whose group id was changed from the
 * generated `restura-<id8>` default was deliberately pointed at a group, so it
 * stays in group mode. Untouched defaults move to browse — the side-effect-free
 * default for new tabs — and a `committed` start (meaningless without a group)
 * becomes "last N per partition".
 */
export function migrateKafkaV2ToV3(state: unknown): unknown {
  if (!state || typeof state !== 'object') return state;
  const root = state as { connections?: Record<string, KafkaConnection> };
  if (!root.connections) return state;
  return {
    ...root,
    connections: Object.fromEntries(
      Object.entries(root.connections).map(([key, connection]) => {
        const consumer = connection.consumer;
        if (!consumer || consumer.membership) return [key, connection];
        const id = connection.id ?? key;
        if (consumer.groupId !== `restura-${id.slice(0, 8)}`) {
          return [key, { ...connection, consumer: { ...consumer, membership: 'group' } }];
        }
        const browse: KafkaConsumerState = { ...consumer, membership: 'browse' };
        if (consumer.mode === 'committed') {
          browse.mode = 'last-n';
          browse.lastN = KAFKA_DEFAULT_BROWSE_LAST_N;
        }
        return [key, { ...connection, consumer: browse }];
      })
    ),
  };
}

export const useKafkaStore = create<KafkaState>()(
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
        reapKafkaConnectionSecrets(connectionId, get().connections[connectionId]?.auth.sasl);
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
          reapKafkaConnectionSecrets(id, state.connections[id]?.auth.sasl);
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
          return {
            connections: { ...state.connections, [id]: { ...conn, ...patch } },
          };
        }),

      updateAuth: (id, auth) =>
        set((state) => {
          const conn = state.connections[id];
          if (!conn) return state;
          return {
            connections: { ...state.connections, [id]: { ...conn, auth } },
          };
        }),

      updateConsumer: (id, patch) =>
        set((state) => {
          const conn = state.connections[id];
          if (!conn) return state;
          const consumer = { ...conn.consumer, ...patch };
          // A subscription that ended (or restarts) starts with every partition running.
          if (patch.status && patch.status !== 'subscribed') delete consumer.pausedPartitions;
          return { connections: { ...state.connections, [id]: { ...conn, consumer } } };
        }),

      updateStatus: (id, status) =>
        set((state) => {
          const conn = state.connections[id];
          if (!conn) return state;
          const next: KafkaConnection =
            status === 'connected'
              ? { ...conn, status, lastConnectedAt: Date.now() }
              : { ...conn, status };
          return { connections: { ...state.connections, [id]: next } };
        }),

      addMessage: (connectionId, message) =>
        set((state) => {
          const conn = state.connections[connectionId];
          if (!conn) return state;
          const next = buildKafkaMessage(message);
          useConsoleStore.getState().addFrame(toConsoleFrame(connectionId, next));
          emitKafkaTimeline(connectionId, next);
          return {
            connections: {
              ...state.connections,
              [connectionId]: {
                ...conn,
                messages: capMessages(conn.messages, next),
                droppedCount: (conn.droppedCount ?? 0) + droppedByCap(conn.messages.length, 1),
              },
            },
          };
        }),

      addMessages: (connectionId, messages) =>
        set((state) => {
          const conn = state.connections[connectionId];
          if (!conn || messages.length === 0) return state;
          const built = messages.map(buildKafkaMessage);
          useConsoleStore.getState().addFrames(built.map((m) => toConsoleFrame(connectionId, m)));
          for (const m of built) emitKafkaTimeline(connectionId, m);
          const merged = conn.messages.concat(built);
          const capped =
            merged.length > MAX_MESSAGES_PER_CONNECTION
              ? merged.slice(merged.length - MAX_MESSAGES_PER_CONNECTION)
              : merged;
          return {
            connections: {
              ...state.connections,
              [connectionId]: {
                ...conn,
                messages: capped,
                droppedCount: (conn.droppedCount ?? 0) + (merged.length - capped.length),
              },
            },
          };
        }),

      addDropped: (connectionId, count) =>
        set((state) => {
          const conn = state.connections[connectionId];
          if (!conn || count <= 0) return state;
          return {
            connections: {
              ...state.connections,
              [connectionId]: { ...conn, droppedCount: (conn.droppedCount ?? 0) + count },
            },
          };
        }),

      clearMessages: (connectionId) =>
        set((state) => {
          // Drop records still buffered for the next flush, or they'd reappear.
          for (const listener of clearListeners) listener(connectionId);
          const conn = state.connections[connectionId];
          if (!conn) return state;
          return {
            connections: {
              ...state.connections,
              [connectionId]: { ...conn, messages: [], droppedCount: 0 },
            },
          };
        }),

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
            (m) =>
              m.value.toLowerCase().includes(q) ||
              (m.key?.toLowerCase().includes(q) ?? false) ||
              m.topic.toLowerCase().includes(q)
          );
        }
        return messages;
      },
    }),
    createPersistedStore<KafkaState>({
      store: 'kafkaConnections',
      persistName: 'kafka-storage',
      version: 4,
      steps: [
        {
          name: 'kafka-consumer-v2-committed-defaults',
          fromVersion: 1,
          apply: (state) => ({ state: migrateKafkaV1ToV2(state) }),
        },
        {
          name: 'kafka-consumer-v3-browse-membership',
          fromVersion: 2,
          apply: (state) => ({ state: migrateKafkaV2ToV3(state) }),
        },
        {
          name: 'kafka-v4-produce-templates',
          fromVersion: 3,
          apply: (state) => ({ state: migrateConnectionTemplates(state, kafkaTemplateSchema) }),
        },
      ],
      partialize: (state) => ({
        connections: Object.fromEntries(
          Object.entries(state.connections).map(([id, conn]) => [
            id,
            {
              ...conn,
              // Never persist runtime state — and never persist plaintext secrets.
              // The renderer keeps sentinels; resolution happens at IPC time.
              status: 'disconnected' as const,
              messages: [] as KafkaMessage[],
              droppedCount: undefined,
              auth: redactSecrets(conn.auth),
              registry: conn.registry ? redactRegistry(conn.registry) : undefined,
              consumer: { ...conn.consumer, status: 'idle' as const, pausedPartitions: undefined },
            },
          ])
        ),
        activeConnectionId: state.activeConnectionId,
        connectionByTabId: state.connectionByTabId,
      }),
    })
  )
);

/** Keep only opaque handles — anything else must never reach persistence. */
function onlyHandle(value: unknown): KafkaSecretHandle | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const ref = value as { kind?: unknown; id?: unknown; label?: unknown };
  if (ref.kind !== 'handle' || typeof ref.id !== 'string') return undefined;
  return {
    kind: 'handle',
    id: ref.id,
    ...(typeof ref.label === 'string' ? { label: ref.label } : {}),
  };
}

export function redactKafkaSasl(sasl: KafkaSasl): KafkaSasl {
  if (isKafkaPasswordSasl(sasl)) {
    return {
      mechanism: sasl.mechanism,
      username: sasl.username,
      password: sasl.password ? KAFKA_SECRET_SENTINEL : '',
    };
  }
  if (isKafkaStaticOAuthSasl(sasl)) {
    return {
      mechanism: 'OAUTHBEARER',
      ...(sasl.mode ? { mode: sasl.mode } : {}),
      token: sasl.token ? KAFKA_SECRET_SENTINEL : '',
      ...(sasl.extensions ? { extensions: sasl.extensions } : {}),
    };
  }
  if (sasl.mechanism === 'OAUTHBEARER') {
    const clientSecret = onlyHandle(sasl.clientSecret);
    return {
      mechanism: 'OAUTHBEARER',
      mode: 'client-credentials',
      tokenEndpoint: sasl.tokenEndpoint,
      clientId: sasl.clientId,
      ...(clientSecret ? { clientSecret } : {}),
      ...(sasl.scope ? { scope: sasl.scope } : {}),
      ...(sasl.extensions ? { extensions: sasl.extensions } : {}),
    };
  }
  if (sasl.mechanism === 'GSSAPI') {
    return {
      mechanism: 'GSSAPI',
      ...(sasl.serviceName ? { serviceName: sasl.serviceName } : {}),
      ...(sasl.principal ? { principal: sasl.principal } : {}),
    };
  }
  const secretAccessKey = onlyHandle(sasl.secretAccessKey);
  const sessionToken = onlyHandle(sasl.sessionToken);
  return {
    mechanism: 'AWS_MSK_IAM',
    region: sasl.region,
    credentialSource: sasl.credentialSource,
    ...(sasl.accessKeyId ? { accessKeyId: sasl.accessKeyId } : {}),
    ...(secretAccessKey ? { secretAccessKey } : {}),
    ...(sessionToken ? { sessionToken } : {}),
    ...(sasl.profile ? { profile: sasl.profile } : {}),
    ...(sasl.allowNonAwsBrokerHosts === true ? { allowNonAwsBrokerHosts: true } : {}),
  };
}

function redactSecrets(auth: KafkaAuth): KafkaAuth {
  const next: KafkaAuth = { securityProtocol: auth.securityProtocol };
  if (auth.sasl) next.sasl = redactKafkaSasl(auth.sasl);
  if (auth.tls) {
    const tls: KafkaTls = {};
    if (auth.tls.caPath !== undefined) tls.caPath = auth.tls.caPath;
    if (auth.tls.certPath !== undefined) tls.certPath = auth.tls.certPath;
    if (auth.tls.keyPath !== undefined) tls.keyPath = auth.tls.keyPath;
    if (auth.tls.passphrase) tls.passphrase = KAFKA_SECRET_SENTINEL;
    if (auth.tls.rejectUnauthorized !== undefined)
      tls.rejectUnauthorized = auth.tls.rejectUnauthorized;
    next.tls = tls;
  }
  return next;
}

export function redactRegistry(registry: KafkaRegistry): KafkaRegistry {
  const next: KafkaRegistry = { url: registry.url };
  if (registry.authType) next.authType = registry.authType;
  if (registry.auth) {
    const auth: NonNullable<KafkaRegistry['auth']> = {};
    if (registry.auth.username !== undefined) auth.username = registry.auth.username;
    if (registry.auth.password) auth.password = KAFKA_SECRET_SENTINEL;
    next.auth = auth;
  }
  const token = registry.bearerToken;
  if (isSecretHandle(token) || isExternalSecretRef(token)) next.bearerToken = token;
  else if (unwrapSecret(token)) {
    next.bearerToken = KAFKA_SECRET_SENTINEL;
  }
  return next;
}
