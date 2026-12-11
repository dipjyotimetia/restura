import { validatePublishTopic, validateTopicFilter } from '@/features/mqtt/lib/mqttTopic';
import type {
  MqttConnection,
  MqttMessage,
  MqttQoS,
  MqttSubscriptionOptions,
} from '@/features/mqtt/store/useMqttStore';
import {
  DEFAULT_MQTT_CONNECT_TIMEOUT,
  MQTT_SECRET_SENTINEL,
  onMqttBeforeAppend,
  onMqttMessagesCleared,
  useMqttStore,
} from '@/features/mqtt/store/useMqttStore';
import { brokerSecretRef, ensureBrokerSecret } from '@/lib/shared/broker-secrets';
import { getElectronAPI } from '@/lib/shared/platform';
import { createChannelBinder } from '@/lib/shared/streaming/channelBinding';
import { CoalescingBuffer } from '@/lib/shared/streaming/coalescingBuffer';
import { connectionChannels } from '@/lib/shared/streaming/desktopStreamAdapter';
import { EVENT_PREFIX } from '../../../../electron/shared/channels';
import type {
  MqttBinaryEncoding,
  MqttConnectedEvent,
  MqttConnectIpc,
  MqttMessageEvent,
  MqttRequestResult,
  MqttServerDisconnectEvent,
} from '../../../../electron/types/electron-api';
import { describeServerDisconnect } from './mqttReasonCodes';

/**
 * Inbound PUBLISH messages are buffered and flushed to the store on this
 * interval rather than per-message. MQTT topics (sensor/IoT streams) can push
 * hundreds of messages/sec; coalescing keeps the store update + console-frame
 * write + message-list re-render to ~10 Hz regardless of message rate.
 */
const FLUSH_INTERVAL_MS = 100;

type ReceivedInput = Omit<MqttMessage, 'id' | 'timestamp'> & { timestamp?: number };

import { type MqttSecretField, mqttSecretStorageKey } from '@shared/protocol/broker-secret-id';
import { hasCapability } from '@/lib/shared/capabilityHere';

export type { MqttSecretField };

export function mqttSecretKey(connectionId: string, field: MqttSecretField): string {
  // Storage key of the main-process secret handle (`broker-secrets.ts`); main
  // derives the same key to bind the handle to this connection + field. Older
  // builds used the same key in secureStorage, which `ensureBrokerSecret`
  // migrates on first use.
  return mqttSecretStorageKey(connectionId, field);
}

export const MQTT_SECRET_LABELS: Record<MqttSecretField, string> = {
  password: 'MQTT password',
  'tls-passphrase': 'MQTT TLS key passphrase',
  'auth-data': 'MQTT enhanced-auth data',
};

/**
 * The IPC form of a stored secret field: a handle reference for a
 * sentinel-marked value (migrating a legacy secureStorage copy first), the
 * inline string otherwise. `null` = marked as stored but nothing is stored.
 */
async function secretField(
  connectionId: string,
  field: MqttSecretField,
  value: string | undefined
): Promise<MqttConnectIpc['password'] | null | undefined> {
  if (!value) return undefined;
  if (value !== MQTT_SECRET_SENTINEL) return value;
  const key = mqttSecretKey(connectionId, field);
  return (await ensureBrokerSecret(key, MQTT_SECRET_LABELS[field])) ? brokerSecretRef(key) : null;
}

/**
 * Drop `undefined` keys only — `''` is a real value (an empty payload clears a
 * retained message), and form fields already map blank input to undefined.
 */
function defined<T extends Record<string, unknown>>(
  obj: T
): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
}

/**
 * Resolve the persisted MqttConnection into the wire format expected by the
 * Electron IPC handler. Secrets cross as SecretRef handles and TLS material as
 * file paths — main resolves both at wire time, so plaintext and key PEMs
 * never enter the renderer (ADR-0007, SEC-K3). Returns null when required
 * material is missing.
 */
export async function resolveConnect(connection: MqttConnection): Promise<MqttConnectIpc | null> {
  const v5 = connection.protocolVersion === 5;
  const ipc: MqttConnectIpc = {
    connectionId: connection.id,
    brokerUrl: connection.brokerUrl,
    protocolVersion: connection.protocolVersion,
    clientId: connection.clientId,
    keepalive: connection.keepalive,
    cleanStart: connection.cleanStart,
    autoReconnect: connection.autoReconnect,
  };

  // The stored 30s value is the legacy/default UI value, not a deliberate
  // per-connection override. Omitting it lets Electron apply the current
  // acknowledged global timeout; a user-selected non-default value still wins.
  if (connection.connectTimeout !== DEFAULT_MQTT_CONNECT_TIMEOUT) {
    ipc.connectTimeout = connection.connectTimeout;
  }

  if (connection.username) ipc.username = connection.username;

  const password = await secretField(connection.id, 'password', connection.password);
  if (password === null) return null;
  if (password !== undefined) ipc.password = password;

  if (v5 && connection.sessionExpiryInterval !== undefined) {
    ipc.sessionExpiryInterval = connection.sessionExpiryInterval;
  }

  if (v5 && connection.connectProperties) {
    const { authenticationData, ...rest } = connection.connectProperties;
    const properties: NonNullable<MqttConnectIpc['properties']> = defined({
      ...rest,
      ...(rest.userProperties && Object.keys(rest.userProperties).length === 0
        ? { userProperties: undefined }
        : {}),
    });
    if (rest.authenticationMethod) {
      // Auth data is often a credential: stored as a handle, resolved in main.
      const data = await secretField(connection.id, 'auth-data', authenticationData);
      if (data === null) return null;
      if (data !== undefined) {
        properties.authenticationData = data;
        properties.authenticationDataEncoding = 'utf8';
      }
    }
    if (Object.keys(properties).length > 0) ipc.properties = properties;
  }

  if (connection.lwt) {
    const { properties, ...lwt } = connection.lwt;
    ipc.lwt = { topic: lwt.topic, payload: lwt.payload, qos: lwt.qos, retain: lwt.retain };
    if (v5 && properties) {
      const will = defined({
        ...properties,
        ...(properties.userProperties && Object.keys(properties.userProperties).length === 0
          ? { userProperties: undefined }
          : {}),
      });
      if (will.correlationData) Object.assign(will, { correlationDataEncoding: 'utf8' });
      if (Object.keys(will).length > 0) ipc.lwt.properties = will;
    }
  }

  // TLS applies to mqtts:// and wss:// brokers.
  if (/^(mqtts|wss):\/\//i.test(connection.brokerUrl) && connection.tls) {
    const tls: NonNullable<MqttConnectIpc['tls']> = {};
    if (connection.tls.rejectUnauthorized !== undefined) {
      tls.rejectUnauthorized = connection.tls.rejectUnauthorized;
    }
    if (connection.tls.caPath) tls.caPath = connection.tls.caPath;
    if (connection.tls.certPath) tls.certPath = connection.tls.certPath;
    if (connection.tls.keyPath) tls.keyPath = connection.tls.keyPath;
    const passphrase = await secretField(
      connection.id,
      'tls-passphrase',
      connection.tls.passphrase
    );
    if (passphrase) tls.passphrase = passphrase;
    ipc.tls = tls;
  }

  return ipc;
}

/** MQTT 5 publish extras shared by publish and request. */
export interface MqttPublishExtras {
  payloadEncoding?: MqttBinaryEncoding;
  userProperties?: Record<string, string | string[]>;
  messageExpiryInterval?: number;
  contentType?: string;
  payloadFormatIndicator?: boolean;
  responseTopic?: string;
  correlationData?: string;
  correlationDataEncoding?: MqttBinaryEncoding;
}

/** Map an inbound MESSAGE event onto a store message. */
function receivedFromEvent(msg: MqttMessageEvent): ReceivedInput {
  return {
    direction: 'received',
    topic: msg.topic,
    payload: msg.payload,
    ...(msg.payloadEncoding === 'base64' ? { payloadEncoding: 'base64' as const } : {}),
    qos: msg.qos,
    retain: msg.retain,
    ...(msg.dup !== undefined ? { dup: msg.dup } : {}),
    ...(msg.userProperties ? { userProperties: msg.userProperties } : {}),
    ...(msg.messageExpiryInterval !== undefined
      ? { messageExpiryInterval: msg.messageExpiryInterval }
      : {}),
    ...(msg.contentType ? { contentType: msg.contentType } : {}),
    ...(msg.payloadFormatIndicator !== undefined
      ? { payloadFormatIndicator: msg.payloadFormatIndicator }
      : {}),
    ...(msg.responseTopic ? { responseTopic: msg.responseTopic } : {}),
    ...(msg.correlationData !== undefined ? { correlationData: msg.correlationData } : {}),
    ...(msg.correlationDataEncoding === 'base64'
      ? { correlationDataEncoding: 'base64' as const }
      : {}),
    ...(msg.subscriptionIdentifier !== undefined
      ? { subscriptionIdentifier: msg.subscriptionIdentifier }
      : {}),
    timestamp: msg.timestamp,
  };
}

function systemMessage(
  connectionId: string,
  payload: string,
  extra: { topic?: string; error?: boolean } = {}
): void {
  useMqttStore.getState().addMessage(connectionId, {
    direction: 'system',
    topic: extra.topic ?? '',
    payload,
    qos: 0,
    retain: false,
    ...(extra.error ? { error: payload } : {}),
  });
}

class MqttManager {
  /** Per-connection buffer of inbound messages awaiting the next flush. */
  private inbound = new CoalescingBuffer<ReceivedInput>(
    (connectionId, batch) => useMqttStore.getState().addMessages(connectionId, batch),
    { intervalMs: FLUSH_INTERVAL_MS }
  );
  private channels = createChannelBinder({
    bridge: () => getElectronAPI()?.mqtt,
    channels: (id) => connectionChannels(EVENT_PREFIX.mqtt, id),
    // Drain anything still buffered before detaching — otherwise the last
    // ~100ms of inbound messages would be silently dropped on disconnect.
    drain: (id) => this.flushBuffer(id),
  });

  constructor() {
    // Clearing the log must also drop messages still waiting for the next flush.
    onMqttMessagesCleared((id) => this.inbound.discard(id));
    // A sent/system row must land after the inbound messages that preceded it.
    onMqttBeforeAppend((id) => this.inbound.flush(id));
  }

  /** Per-connection attempt token: a result from an older connect/disconnect must not touch the current one. */
  private attempts = new Map<string, number>();

  /**
   * Connections whose next CONNACK belongs to a brand-new client (a `connect()`
   * call, not an mqtt.js auto-reconnect). mqtt.js re-subscribes on its own
   * auto-reconnects; a new client starts with no subscriptions, so the stored
   * rows must be re-issued unless the broker resumed the session.
   */
  private freshClients = new Set<string>();

  private nextAttempt(connectionId: string): number {
    const n = (this.attempts.get(connectionId) ?? 0) + 1;
    this.attempts.set(connectionId, n);
    return n;
  }

  private isCurrent(connectionId: string, attempt: number): boolean {
    return this.attempts.get(connectionId) === attempt;
  }

  async connect(connection: MqttConnection): Promise<{ ok: true } | { ok: false; error: string }> {
    if (!hasCapability('mqtt.basic')) {
      return { ok: false, error: 'MQTT is only available in the Restura desktop app.' };
    }
    const api = getElectronAPI();
    if (!api) return { ok: false, error: 'Electron API unavailable.' };

    const store = useMqttStore.getState();
    const attempt = this.nextAttempt(connection.id);
    const superseded = (): { ok: false; error: string } => ({
      ok: false,
      error: 'Connection attempt was superseded.',
    });
    store.updateStatus(connection.id, 'connecting');

    let ipc: MqttConnectIpc | null;
    try {
      ipc = await resolveConnect(connection);
    } catch (err) {
      if (!this.isCurrent(connection.id, attempt)) return superseded();
      const msg = err instanceof Error ? err.message : 'Failed to resolve MQTT credentials';
      store.updateStatus(connection.id, 'disconnected');
      store.addMessage(connection.id, {
        direction: 'system',
        topic: '',
        payload: msg,
        qos: 0,
        retain: false,
        error: msg,
      });
      return { ok: false, error: msg };
    }
    if (!this.isCurrent(connection.id, attempt)) return superseded();
    if (!ipc) {
      store.updateStatus(connection.id, 'disconnected');
      const msg = 'Missing password or TLS material — re-enter credentials.';
      store.addMessage(connection.id, {
        direction: 'system',
        topic: '',
        payload: msg,
        qos: 0,
        retain: false,
        error: msg,
      });
      return { ok: false, error: msg };
    }

    // `bind` starts from a clean listener set — a previous failed/closed attempt
    // on this connectionId may have left handlers bound, and binding again
    // would double-handle every subsequent event.
    this.bindListeners(connection.id);
    this.freshClients.add(connection.id);

    let result: Awaited<ReturnType<typeof api.mqtt.connect>>;
    try {
      result = await api.mqtt.connect(ipc);
    } catch (err) {
      if (!this.isCurrent(connection.id, attempt)) return superseded();
      const msg = err instanceof Error ? err.message : 'MQTT connect failed';
      store.updateStatus(connection.id, 'disconnected');
      store.addMessage(connection.id, {
        direction: 'system',
        topic: '',
        payload: msg,
        qos: 0,
        retain: false,
        error: msg,
      });
      this.channels.unbind(connection.id);
      return { ok: false, error: msg };
    }
    if (!this.isCurrent(connection.id, attempt)) return superseded();
    if (!result.success) {
      store.updateStatus(connection.id, 'disconnected');
      const msg = result.error ?? 'MQTT connect failed';
      store.addMessage(connection.id, {
        direction: 'system',
        topic: '',
        payload: msg,
        qos: 0,
        retain: false,
        error: msg,
      });
      this.channels.unbind(connection.id);
      return { ok: false, error: msg };
    }

    // Status flips to 'connected' when the CONNACK arrives via the CONNECTED
    // channel. Leave it at 'connecting' here.
    return { ok: true };
  }

  async publish(
    params: {
      connectionId: string;
      topic: string;
      payload: string;
      qos: MqttQoS;
      retain: boolean;
      topicAlias?: number;
      /**
       * Transcript copy of topic/payload — keeps resolved secret `{{var}}`
       * values out of the message log (#974). Defaults to what was sent.
       */
      display?: { topic: string; payload: string };
    } & MqttPublishExtras
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    if (!hasCapability('mqtt.basic')) return { ok: false, error: 'MQTT is desktop-only.' };
    const api = getElectronAPI();
    if (!api) return { ok: false, error: 'Electron API unavailable.' };

    const store = useMqttStore.getState();
    const { display: _display, ...wire } = params;
    const topicError = validatePublishTopic(params.topic);
    if (topicError) return this.refuse(params.connectionId, params.topic, params.qos, topicError);
    let result: Awaited<ReturnType<typeof api.mqtt.publish>>;
    try {
      result = await api.mqtt.publish(defined(wire) as typeof wire);
    } catch (err) {
      result = { success: false, error: err instanceof Error ? err.message : 'Publish failed' };
    }

    if (!result.success) {
      const msg = result.error ?? 'Publish failed';
      store.addMessage(params.connectionId, {
        direction: 'system',
        topic: params.display?.topic ?? params.topic,
        payload: msg,
        qos: params.qos,
        retain: params.retain,
        error: msg,
      });
      return { ok: false, error: msg };
    }

    store.addMessage(params.connectionId, {
      direction: 'sent',
      topic: params.display?.topic ?? params.topic,
      payload: params.display?.payload ?? params.payload,
      ...(params.payloadEncoding === 'base64' ? { payloadEncoding: 'base64' as const } : {}),
      qos: params.qos,
      retain: params.retain,
      ...(result.ack?.packetId !== undefined ? { packetId: result.ack.packetId } : {}),
      ...(result.ack?.reasonCode !== undefined ? { reasonCode: result.ack.reasonCode } : {}),
      ...(params.userProperties ? { userProperties: params.userProperties } : {}),
    });
    return { ok: true };
  }

  async subscribe(params: {
    connectionId: string;
    topicFilter: string;
    qos: MqttQoS;
    options?: MqttSubscriptionOptions;
    subscriptionIdentifier?: number;
  }): Promise<{ ok: true } | { ok: false; error: string }> {
    if (!hasCapability('mqtt.basic')) return { ok: false, error: 'MQTT is desktop-only.' };
    const api = getElectronAPI();
    if (!api) return { ok: false, error: 'Electron API unavailable.' };

    const store = useMqttStore.getState();
    const filterError = validateTopicFilter(params.topicFilter);
    if (filterError) {
      return this.refuse(params.connectionId, params.topicFilter, params.qos, filterError);
    }
    store.upsertSubscription(params.connectionId, {
      topicFilter: params.topicFilter,
      requestedQos: params.qos,
      status: 'subscribing',
      ...(params.options ? { options: params.options } : {}),
      ...(params.subscriptionIdentifier !== undefined
        ? { subscriptionIdentifier: params.subscriptionIdentifier }
        : {}),
    });

    let result: Awaited<ReturnType<typeof api.mqtt.subscribe>>;
    try {
      result = await api.mqtt.subscribe(params);
    } catch (err) {
      result = { success: false, error: err instanceof Error ? err.message : 'Subscribe failed' };
    }
    if (!result.success) {
      store.patchSubscription(params.connectionId, params.topicFilter, { status: 'error' });
      const msg = result.error ?? 'Subscribe failed';
      store.addMessage(params.connectionId, {
        direction: 'system',
        topic: params.topicFilter,
        payload: msg,
        qos: params.qos,
        retain: false,
        error: msg,
      });
      return { ok: false, error: msg };
    }
    // SUBSCRIBED channel patches status → 'subscribed' with grantedQos.
    return { ok: true };
  }

  /**
   * MQTT 5 request/response (O-10): publish with a response topic + correlation
   * data and wait (in main) for the matching reply. The request and the matched
   * reply are logged; the reply carries the round-trip latency.
   */
  async request(
    params: {
      connectionId: string;
      requestId: string;
      topic: string;
      payload: string;
      qos: MqttQoS;
      retain: boolean;
      timeoutMs: number;
      display?: { topic: string; payload: string };
    } & MqttPublishExtras
  ): Promise<MqttRequestResult> {
    if (!hasCapability('mqtt.basic')) return { success: false, error: 'MQTT is desktop-only.' };
    const api = getElectronAPI();
    if (!api) return { success: false, error: 'Electron API unavailable.' };

    const store = useMqttStore.getState();
    const { display, ...wire } = params;
    const topicError = validatePublishTopic(params.topic);
    if (topicError) {
      this.refuse(params.connectionId, params.topic, params.qos, topicError);
      return { success: false, error: topicError };
    }
    store.addMessage(params.connectionId, {
      direction: 'sent',
      topic: display?.topic ?? params.topic,
      payload: display?.payload ?? params.payload,
      ...(params.payloadEncoding === 'base64' ? { payloadEncoding: 'base64' as const } : {}),
      qos: params.qos,
      retain: params.retain,
      ...(params.responseTopic ? { responseTopic: params.responseTopic } : {}),
    });
    let result: MqttRequestResult;
    try {
      result = await api.mqtt.request(defined(wire) as typeof wire);
    } catch (err) {
      result = { success: false, error: err instanceof Error ? err.message : 'Request failed' };
    }
    if (result.success && result.response) {
      // The reply is also delivered through the MESSAGE channel; flush first so
      // the log reads request → reply → summary.
      this.flushBuffer(params.connectionId);
      systemMessage(
        params.connectionId,
        `Response on ${result.responseTopic} in ${result.latencyMs} ms`,
        { topic: result.responseTopic ?? '' }
      );
    } else {
      systemMessage(params.connectionId, result.error ?? 'Request failed', {
        topic: result.responseTopic ?? params.topic,
        error: !result.cancelled,
      });
    }
    return result;
  }

  async cancelRequest(connectionId: string, requestId: string): Promise<void> {
    await getElectronAPI()?.mqtt.cancelRequest({ connectionId, requestId });
  }

  async unsubscribe(
    connectionId: string,
    topicFilter: string
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const api = getElectronAPI();
    if (!api) return { ok: false, error: 'Electron API unavailable.' };
    let result: Awaited<ReturnType<typeof api.mqtt.unsubscribe>>;
    try {
      result = await api.mqtt.unsubscribe({ connectionId, topicFilter });
    } catch (err) {
      result = { success: false, error: err instanceof Error ? err.message : 'Unsubscribe failed' };
    }
    if (!result.success) {
      const msg = result.error ?? 'Unsubscribe failed';
      const store = useMqttStore.getState();
      if (msg === 'Not connected') {
        // No live client holds it, so there is nothing to unsubscribe from:
        // drop the row locally (like kafkaManager.unsubscribe) instead of
        // leaving it stuck — and re-issued on the next connect.
        store.removeSubscription(connectionId, topicFilter);
        return { ok: true };
      }
      // The broker never confirmed it, so the subscription stays listed (it is
      // still active); the failure is logged where the user sees it.
      store.addMessage(connectionId, {
        direction: 'system',
        topic: topicFilter,
        payload: `Unsubscribe from ${topicFilter} failed: ${msg}`,
        qos: 0,
        retain: false,
        error: msg,
      });
      return { ok: false, error: msg };
    }
    // UNSUBSCRIBED channel removes the subscription from the store.
    return { ok: true };
  }

  /** Re-issue every stored subscription on a new client (see `freshClients`). */
  private resubscribeAll(connectionId: string): void {
    const subs = useMqttStore.getState().connections[connectionId]?.subscriptions ?? [];
    for (const sub of subs) {
      void this.subscribe({
        connectionId,
        topicFilter: sub.topicFilter,
        qos: sub.requestedQos,
        ...(sub.options ? { options: sub.options } : {}),
        ...(sub.subscriptionIdentifier !== undefined
          ? { subscriptionIdentifier: sub.subscriptionIdentifier }
          : {}),
      });
    }
  }

  /** Log a client-side refusal (invalid topic) the way a broker/IPC failure is logged. */
  private refuse(
    connectionId: string,
    topic: string,
    qos: MqttQoS,
    msg: string
  ): { ok: false; error: string } {
    useMqttStore.getState().addMessage(connectionId, {
      direction: 'system',
      topic,
      payload: msg,
      qos,
      retain: false,
      error: msg,
    });
    return { ok: false, error: msg };
  }

  async disconnect(connectionId: string): Promise<void> {
    const api = getElectronAPI();
    if (!api) return;
    // Invalidate any in-flight connect so its late result is ignored.
    this.nextAttempt(connectionId);
    this.freshClients.delete(connectionId);
    try {
      await api.mqtt.disconnect({ connectionId });
    } finally {
      // A rejected IPC must not leave listeners bound and the UI "connected":
      // the user asked to disconnect, and main drops the entry with the window.
      this.channels.unbind(connectionId);
      useMqttStore.getState().updateStatus(connectionId, 'disconnected');
    }
  }

  private bindListeners(connectionId: string): void {
    // mqtt.js retry cycle: drive 'reconnecting' from main, logged once per drop.
    const markReconnecting = (): void => {
      this.flushBuffer(connectionId);
      const store = useMqttStore.getState();
      const conn = store.connections[connectionId];
      if (!conn || conn.status === 'reconnecting' || conn.status === 'disconnected') return;
      store.updateStatus(connectionId, 'reconnecting');
      systemMessage(connectionId, 'Connection lost — reconnecting…');
    };

    this.channels.bind(connectionId, {
      connected: (payload) => {
        const p = payload as MqttConnectedEvent;
        const store = useMqttStore.getState();
        store.updateStatus(connectionId, 'connected');
        // Runtime CONNACK facts — explicitly cleared when the broker omits them.
        store.updateConnection(connectionId, {
          assignedClientId: p.assignedClientIdentifier,
          serverTopicAliasMaximum: p.topicAliasMaximum,
        } as Partial<MqttConnection>);
        const notes = [
          p.sessionPresent ? 'session present' : '',
          p.assignedClientIdentifier ? `assigned client ID ${p.assignedClientIdentifier}` : '',
          p.topicAliasMaximum ? `topic alias max ${p.topicAliasMaximum}` : '',
          p.serverKeepAlive !== undefined ? `server keep-alive ${p.serverKeepAlive}s` : '',
        ].filter(Boolean);
        systemMessage(connectionId, `Connected${notes.length ? ` (${notes.join(', ')})` : ''}`);
        // A new client starts with no subscriptions: unless the broker resumed
        // the session, re-issue the stored ones so a row shown as subscribed
        // really is. (mqtt.js re-subscribes on its own auto-reconnects.)
        if (this.freshClients.delete(connectionId) && !p.sessionPresent) {
          this.resubscribeAll(connectionId);
        }
      },

      // Broker-initiated MQTT 5 DISCONNECT — explain why before CLOSE arrives.
      disconnected: (payload) => {
        this.flushBuffer(connectionId);
        const p = payload as MqttServerDisconnectEvent;
        systemMessage(connectionId, describeServerDisconnect(p), { error: p.reasonCode >= 0x80 });
      },

      offline: () => {
        if (useMqttStore.getState().connections[connectionId]?.autoReconnect) markReconnecting();
      },
      reconnect: markReconnecting,

      message: (payload) => {
        this.inbound.push(connectionId, receivedFromEvent(payload as MqttMessageEvent));
      },

      subscribed: (payload) => {
        const p = payload as {
          topicFilter: string;
          grantedQos?: MqttQoS;
          subscriptionIdentifier?: number;
        };
        const store = useMqttStore.getState();
        store.patchSubscription(connectionId, p.topicFilter, {
          status: 'subscribed',
          ...(p.grantedQos !== undefined ? { grantedQos: p.grantedQos } : {}),
        });
        store.addMessage(connectionId, {
          direction: 'system',
          topic: p.topicFilter,
          payload: `Subscribed to ${p.topicFilter} (QoS ${p.grantedQos ?? '?'}${
            p.subscriptionIdentifier !== undefined ? `, id ${p.subscriptionIdentifier}` : ''
          })`,
          qos: 0,
          retain: false,
        });
      },

      unsubscribed: (payload) => {
        const p = payload as { topicFilter: string };
        const store = useMqttStore.getState();
        store.removeSubscription(connectionId, p.topicFilter);
        store.addMessage(connectionId, {
          direction: 'system',
          topic: p.topicFilter,
          payload: `Unsubscribed from ${p.topicFilter}`,
          qos: 0,
          retain: false,
        });
      },

      error: (payload) => {
        this.flushBuffer(connectionId);
        const store = useMqttStore.getState();
        // With auto-reconnect on, an unreachable broker emits an error every
        // retry cycle. Surface the first one, then stay quiet while reconnecting
        // so the log isn't flooded.
        if (store.connections[connectionId]?.status === 'reconnecting') return;
        const err = payload as { message?: string };
        const msg = err.message ?? 'MQTT error';
        store.addMessage(connectionId, {
          direction: 'system',
          topic: '',
          payload: msg,
          qos: 0,
          retain: false,
          error: msg,
        });
      },

      close: (payload) => {
        this.flushBuffer(connectionId);
        const store = useMqttStore.getState();
        const conn = store.connections[connectionId];
        // A user-initiated disconnect unbinds these listeners before the CLOSE
        // event is delivered, so reaching here means the broker (or network)
        // dropped the connection.
        if (!conn) return;
        // The broker refused CONNACK: mqtt.js won't retry and main has dropped
        // the connection, so this is final whatever autoReconnect says. The
        // refusal itself was already logged by the error event.
        if ((payload as { refused?: string } | undefined)?.refused !== undefined) {
          this.channels.unbind(connectionId);
          store.updateStatus(connectionId, 'disconnected');
          return;
        }
        if (conn.autoReconnect) {
          // mqtt.js retries under the hood; reflect that as 'reconnecting' and
          // only log the transition once per drop.
          if (conn.status === 'reconnecting') return;
          store.updateStatus(connectionId, 'reconnecting');
          store.addMessage(connectionId, {
            direction: 'system',
            topic: '',
            payload: 'Connection lost — reconnecting…',
            qos: 0,
            retain: false,
          });
          return;
        }
        store.updateStatus(connectionId, 'disconnected');
        store.addMessage(connectionId, {
          direction: 'system',
          topic: '',
          payload: 'Connection closed',
          qos: 0,
          retain: false,
        });
      },
    });
  }

  /** Drain the buffer for a connection into the store in a single update. */
  flushBuffer(connectionId: string): void {
    this.inbound.flush(connectionId);
  }
}

export const mqttManager = new MqttManager();
