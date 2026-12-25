/**
 * Copies a WebSocket / Socket.IO / Kafka / MQTT tab's connection onto another
 * tab: "Duplicate" and "Reopen Closed Tab". Settings, saved messages and the
 * composer draft are copied; live state (status, log, subscriptions) is not.
 *
 * Kafka / MQTT credentials live in secure storage under the connection they
 * were entered for and are deleted with it, so they are never copied from tab
 * to tab. A reopened tab that is linked to a saved preset gets the preset's
 * own stored credentials back, the way opening the preset does.
 */

import { isExternalSecretRef, isSecretHandle } from '@shared/secrets/secret-ref';
import { toast } from 'sonner';
import { kafkaDraftOf } from '@/features/kafka/lib/kafkaPreset';
import {
  isKafkaPasswordSasl,
  isKafkaStaticOAuthSasl,
  type KafkaConnection,
  type KafkaSasl,
  useKafkaStore,
} from '@/features/kafka/store/useKafkaStore';
import { mqttDraftOf } from '@/features/mqtt/lib/mqttPreset';
import { type MqttConnection, useMqttStore } from '@/features/mqtt/store/useMqttStore';
import { socketIoDraftOf } from '@/features/socketio/lib/socketioPreset';
import {
  type SocketIOConnection,
  useSocketIOStore,
} from '@/features/socketio/store/useSocketIOStore';
import { webSocketDraftOf } from '@/features/websocket/lib/websocketPreset';
import {
  useWebSocketStore,
  type WebSocketConnection,
} from '@/features/websocket/store/useWebSocketStore';
import {
  setKafkaProduceDraft,
  setMqttComposerDraft,
  setSocketIoComposerDraft,
  setWebSocketComposerDraft,
} from '@/lib/shared/streaming/composerDrafts';
import type { CaptureTabConnection, RestoreTabConnection } from '@/store/lib/tabConnections';
import { restoreSavedPresetCredentials } from './brokerPresets';

interface TabConnectionStore<C> {
  getState: () => {
    connections: Record<string, C>;
    connectionByTabId: Record<string, string>;
    ensureConnectionForTab: (tabId: string) => string;
  };
  setState: (
    update: (state: { connections: Record<string, C> }) => {
      connections: Record<string, C>;
    }
  ) => void;
}

/** The connection a tab owns, detached from the store; null when it has none yet. */
function connectionOf<C>(store: TabConnectionStore<C>, tabId: string): C | null {
  const state = store.getState();
  const conn = state.connections[state.connectionByTabId[tabId] ?? ''];
  return conn ?? null;
}

/** Create the target tab's connection with `settings` on top of the defaults; returns its id. */
function seed<C extends { id: string }>(
  store: TabConnectionStore<C>,
  tabId: string,
  settings: (fresh: C) => Partial<C>
): string {
  const id = store.getState().ensureConnectionForTab(tabId);
  store.setState((state) => {
    const fresh = state.connections[id];
    if (!fresh) return state;
    return {
      connections: {
        ...state.connections,
        [id]: { ...fresh, ...structuredClone(settings(fresh)) },
      },
    };
  });
  return id;
}

/** Ids generated from the connection id must stay unique per tab (MQTT kicks a duplicate client). */
const ownId = (value: string, sourceId: string, freshValue: string): string =>
  value === `restura-${sourceId.slice(0, 8)}` ? freshValue : value;

function captureWebSocket(conn: WebSocketConnection): RestoreTabConnection {
  const draft = webSocketDraftOf(conn.id);
  const {
    id: _id,
    createdAt: _createdAt,
    status: _status,
    messages: _messages,
    droppedCount: _dropped,
    reconnectAttempts: _attempts,
    lastConnectedAt: _last,
    negotiated: _negotiated,
    lastPingRttMs: _rtt,
    ...settings
  } = conn;
  return (target) => {
    const id = seed(useWebSocketStore, target.id, () => settings);
    if (draft) setWebSocketComposerDraft(id, { ...draft });
  };
}

function captureSocketIo(conn: SocketIOConnection): RestoreTabConnection {
  const draft = socketIoDraftOf(conn.id);
  const {
    id: _id,
    createdAt: _createdAt,
    status: _status,
    events: _events,
    droppedCount: _dropped,
    reconnectAttemptCount: _attempts,
    lastConnectedAt: _last,
    ...settings
  } = conn;
  return (target) => {
    const id = seed(useSocketIOStore, target.id, () => settings);
    if (draft) setSocketIoComposerDraft(id, { ...draft });
  };
}

function withoutSaslSecrets(sasl: KafkaSasl): KafkaSasl {
  if (isKafkaPasswordSasl(sasl)) return { ...sasl, password: '' };
  if (isKafkaStaticOAuthSasl(sasl)) return { ...sasl, token: '' };
  if (sasl.mechanism === 'OAUTHBEARER') {
    const { clientSecret: _secret, ...rest } = sasl;
    return rest;
  }
  if (sasl.mechanism === 'AWS_MSK_IAM') {
    const { secretAccessKey: _key, sessionToken: _token, ...rest } = sasl;
    return rest;
  }
  return sasl;
}

function captureKafka(conn: KafkaConnection): RestoreTabConnection {
  const draft = kafkaDraftOf(conn.id);
  const {
    id: sourceId,
    createdAt: _createdAt,
    status: _status,
    messages: _messages,
    droppedCount: _dropped,
    lastConnectedAt: _last,
    auth,
    registry,
    consumer,
    ...settings
  } = conn;
  const { passphrase: tlsPassphrase, ...tls } = auth.tls ?? {};
  const cleanAuth: KafkaConnection['auth'] = {
    securityProtocol: auth.securityProtocol,
    ...(auth.sasl ? { sasl: withoutSaslSecrets(auth.sasl) } : {}),
    ...(auth.tls ? { tls } : {}),
  };
  const token = registry?.bearerToken;
  // Keychain handles / external references are the user's own, not this connection's.
  const keepToken = isSecretHandle(token) || isExternalSecretRef(token);
  const cleanRegistry: KafkaConnection['registry'] = registry && {
    url: registry.url,
    ...(registry.authType ? { authType: registry.authType } : {}),
    ...(registry.auth?.username !== undefined
      ? { auth: { username: registry.auth.username } }
      : {}),
    ...(keepToken ? { bearerToken: token } : {}),
  };
  const hadCredentials =
    JSON.stringify(cleanAuth.sasl) !== JSON.stringify(auth.sasl) ||
    !!tlsPassphrase ||
    !!registry?.auth?.password ||
    (!!token && !keepToken);
  return (target) => {
    const id = seed(useKafkaStore, target.id, (fresh) => ({
      ...settings,
      clientId: ownId(settings.clientId, sourceId, fresh.clientId),
      auth: cleanAuth,
      ...(cleanRegistry ? { registry: cleanRegistry } : {}),
      consumer: {
        ...consumer,
        groupId: ownId(consumer.groupId, sourceId, fresh.consumer.groupId),
        status: 'idle',
        groupState: undefined,
        lag: undefined,
        paused: undefined,
        pausedPartitions: undefined,
      } as KafkaConnection['consumer'],
    }));
    if (draft) setKafkaProduceDraft(id, structuredClone(draft));
    void restoreCredentials(target, id, hadCredentials);
  };
}

function captureMqtt(conn: MqttConnection): RestoreTabConnection {
  const draft = mqttDraftOf(conn.id);
  const {
    id: sourceId,
    createdAt: _createdAt,
    status: _status,
    messages: _messages,
    subscriptions: _subscriptions,
    droppedCount: _dropped,
    assignedClientId: _assigned,
    serverTopicAliasMaximum: _alias,
    lastConnectedAt: _last,
    password,
    tls,
    connectProperties,
    ...settings
  } = conn;
  const { passphrase, ...cleanTls } = tls ?? {};
  const { authenticationData, ...cleanProperties } = connectProperties ?? {};
  const hadCredentials = !!password || !!passphrase || !!authenticationData;
  return (target) => {
    const id = seed(useMqttStore, target.id, (fresh) => ({
      ...settings,
      clientId: ownId(settings.clientId, sourceId, fresh.clientId),
      ...(tls ? { tls: cleanTls } : {}),
      ...(connectProperties ? { connectProperties: cleanProperties } : {}),
    }));
    if (draft) setMqttComposerDraft(id, { ...draft });
    void restoreCredentials(target, id, hadCredentials);
  };
}

async function restoreCredentials(
  target: Parameters<RestoreTabConnection>[0],
  connectionId: string,
  hadCredentials: boolean
): Promise<void> {
  if (!hadCredentials) return;
  if (target.savedRequestId) {
    const restored = await restoreSavedPresetCredentials(target, connectionId).catch(() => false);
    if (restored) return;
  }
  toast.info('Passwords and tokens were not copied to this tab. Enter them before connecting');
}

/** Bound to the request store in `registry/bootstrap`. */
export const captureTabConnection: CaptureTabConnection = (tab) => {
  switch (tab.modeOverride) {
    case 'websocket': {
      const conn = connectionOf(useWebSocketStore, tab.id);
      return conn && captureWebSocket(conn);
    }
    case 'socketio': {
      const conn = connectionOf(useSocketIOStore, tab.id);
      return conn && captureSocketIo(conn);
    }
    case 'kafka': {
      const conn = connectionOf(useKafkaStore, tab.id);
      return conn && captureKafka(conn);
    }
    case 'mqtt': {
      const conn = connectionOf(useMqttStore, tab.id);
      return conn && captureMqtt(conn);
    }
    default:
      return null;
  }
};
