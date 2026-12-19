import { kafkaPasswordLogin } from '@shared/arazzo/broker-login';
import {
  type ArazzoMessage,
  type ArazzoSubscription,
  createBufferedSubscription,
  decodeMessagePayload,
  encodeMessagePayload,
} from '@shared/arazzo/messages';
import type { ArazzoMessageTarget } from '@shared/arazzo/sources';
import {
  kafkaBoundSecretHandleId,
  kafkaSecretStorageKey,
  mqttBoundSecretHandleId,
  mqttSecretStorageKey,
} from '@shared/protocol/broker-secret-id';
import { handleSecret, type SecretRef } from '@shared/secrets/secret-ref';
import { EVENT_PREFIX, eventChannel } from '../../../../electron/shared/channels';
import type {
  ElectronKafkaAPI,
  ElectronMqttAPI,
  ElectronSseAPI,
  KafkaAuthIpc,
  MqttMessageEvent,
} from '../../../../electron/types/electron-api';
import type { ArazzoDesktopLogin, ArazzoSecretOps } from './arazzoBrokerLogins';

/**
 * Desktop transport for Arazzo message steps. It drives the same Electron
 * Kafka, MQTT and SSE clients as the protocol tabs, over their existing IPC,
 * so main's broker guards (Kafka bootstrap / advertised-broker checks, MQTT
 * broker address resolution, the SSE SSRF guard) apply unchanged. Every run
 * opens its own short-lived connections (`arazzo-<uuid>`) and `dispose()`
 * closes them; nothing is written to a saved connection or tab.
 *
 * Kafka receives use browse membership (ListOffsets at the latest offset, no
 * consumer group, no commits), so a run never moves another group's offsets.
 * Broker logins (Kafka SASL, MQTT user name / password) come from
 * `ArazzoDesktopLogins`: the password is a SecretRef handle resolved in main.
 */
export interface ArazzoDesktopBridge {
  kafka: Pick<
    ElectronKafkaAPI,
    'connect' | 'produce' | 'subscribe' | 'unsubscribe' | 'disconnect' | 'on' | 'removeListener'
  >;
  mqtt: Pick<
    ElectronMqttAPI,
    'connect' | 'publish' | 'subscribe' | 'disconnect' | 'on' | 'removeListener'
  >;
  sse: Pick<ElectronSseAPI, 'connect' | 'disconnect' | 'on' | 'removeListener'>;
}

export interface ArazzoDesktopTransport {
  send(target: ArazzoMessageTarget, message: ArazzoMessage): Promise<void>;
  subscribe(target: ArazzoMessageTarget): Promise<ArazzoSubscription>;
  /** Closes every connection this run opened. Safe to call twice. */
  dispose(): Promise<void>;
}

type Listener = (...args: unknown[]) => void;

interface KafkaConsumedEvent {
  value?: string;
  valueEncoding?: 'utf8' | 'base64';
  tombstone?: boolean;
  headers?: Record<string, string>;
}

function base64Text(value: string): string {
  const bytes = Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function messageText(value: string | undefined, encoding: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return encoding === 'base64' ? base64Text(value) : value;
}

function brokerUrl(target: ArazzoMessageTarget, schemes: readonly string[]): URL {
  let url: URL;
  try {
    url = new URL(target.serverUrl);
  } catch {
    throw new Error(`Server ${target.serverName ?? target.source} has an invalid URL.`);
  }
  if (!schemes.includes(url.protocol)) {
    throw new Error(
      `Server ${target.serverName ?? target.source} uses ${url.protocol}; expected ${schemes.join(' or ')}.`
    );
  }
  if (url.username || url.password) {
    throw new Error(
      `Server ${target.serverName ?? target.source} carries credentials in its URL; remove them.`
    );
  }
  return url;
}

function sseUrl(target: ArazzoMessageTarget): string {
  const base = brokerUrl(target, ['http:', 'https:']).href.replace(/\/+$/, '');
  return `${base}${target.address.startsWith('/') ? '' : '/'}${target.address}`;
}

function failure(action: string, result: { success: boolean; error?: string }): void {
  if (!result.success) throw new Error(`${action} failed: ${result.error ?? 'unknown error'}`);
}

export interface ArazzoDesktopLogins {
  /** The login for a broker, if the user saved one (`desktopLoginResolver`). */
  resolve(target: ArazzoMessageTarget): ArazzoDesktopLogin | undefined;
  secrets: ArazzoSecretOps;
}

export function createArazzoDesktopTransport(
  bridge: ArazzoDesktopBridge,
  newId: () => string = () => crypto.randomUUID(),
  logins?: ArazzoDesktopLogins
): ArazzoDesktopTransport {
  const cleanups = new Set<() => Promise<void>>();
  const kafkaProducers = new Map<string, Promise<string>>();
  const mqttPublishers = new Map<string, Promise<string>>();
  let disposed = false;

  const track = (cleanup: () => Promise<void>) => {
    const once = async () => {
      cleanups.delete(once);
      await cleanup().catch(() => {});
    };
    cleanups.add(once);
    return once;
  };
  const assertOpen = () => {
    if (disposed) throw new Error('The workflow run has ended.');
  };

  /**
   * Copies a saved password, in main, to the handle bound to this run's
   * connection (the only one the broker handler accepts for it) and returns
   * that handle; the copy is deleted when the connection closes.
   */
  async function boundPassword(
    login: ArazzoDesktopLogin,
    boundKey: string,
    boundId: string
  ): Promise<SecretRef | undefined> {
    if (!login.passwordKey || !logins) return undefined;
    const { secrets } = logins;
    track(async () => {
      await secrets.remove(boundKey);
    });
    if (!(await secrets.copy(login.passwordKey, boundKey))) {
      throw new Error('The saved broker password is missing; enter it again in Broker logins.');
    }
    return handleSecret(boundId);
  }

  async function connectKafka(target: ArazzoMessageTarget): Promise<string> {
    const url = brokerUrl(target, ['kafka:', 'kafkas:']);
    const connectionId = `arazzo-${newId()}`;
    const close = track(async () => {
      await bridge.kafka.disconnect({ connectionId });
    });
    const secure = url.protocol === 'kafkas:';
    const login = logins?.resolve(target);
    let auth: KafkaAuthIpc = secure
      ? { securityProtocol: 'SSL', tls: {} }
      : { securityProtocol: 'PLAINTEXT' };
    if (login) {
      const password = await boundPassword(
        login,
        kafkaSecretStorageKey(connectionId, 'sasl-password'),
        kafkaBoundSecretHandleId(connectionId, 'sasl-password')
      );
      if (!password) {
        throw new Error(
          `Broker login for ${target.source} has no password; enter one in Broker logins.`
        );
      }
      const passwordLogin = kafkaPasswordLogin(login);
      if (!passwordLogin) {
        throw new Error(`Broker login for ${target.source} uses a mechanism this run cannot send.`);
      }
      const sasl = { ...passwordLogin, password };
      auth = secure
        ? { securityProtocol: 'SASL_SSL', sasl, tls: {} }
        : { securityProtocol: 'SASL_PLAINTEXT', sasl };
    }
    const result = await bridge.kafka.connect({
      connectionId,
      clientId: 'restura-arazzo',
      bootstrapBrokers: [url.host],
      auth,
    });
    if (!result.success || disposed) await close();
    failure(`Kafka connect to ${url.host}`, result);
    assertOpen();
    return connectionId;
  }

  async function connectMqtt(target: ArazzoMessageTarget): Promise<string> {
    const url = brokerUrl(target, ['mqtt:', 'mqtts:']);
    const connectionId = `arazzo-${newId()}`;
    const close = track(async () => {
      await bridge.mqtt.disconnect({ connectionId });
    });
    const login = logins?.resolve(target);
    const password = login
      ? await boundPassword(
          login,
          mqttSecretStorageKey(connectionId, 'password'),
          mqttBoundSecretHandleId(connectionId, 'password')
        )
      : undefined;
    const result = await bridge.mqtt.connect({
      connectionId,
      ...(login ? { username: login.username } : {}),
      ...(password ? { password } : {}),
      brokerUrl: url.href,
      protocolVersion: 5,
      clientId: '',
      keepalive: 30,
      cleanStart: true,
      autoReconnect: false,
    });
    if (!result.success || disposed) await close();
    failure(`MQTT connect to ${url.host}`, result);
    assertOpen();
    return connectionId;
  }

  /** One producer connection per server for the whole run. */
  function shared(
    cache: Map<string, Promise<string>>,
    target: ArazzoMessageTarget,
    connect: (target: ArazzoMessageTarget) => Promise<string>
  ): Promise<string> {
    // Per server and login, so two logins to one broker never share a connection.
    const cacheKey = `${target.source}.${target.serverName ?? ''}|${target.serverUrl}`;
    let pending = cache.get(cacheKey);
    if (!pending) {
      pending = connect(target);
      cache.set(cacheKey, pending);
      pending.catch(() => cache.delete(cacheKey));
    }
    return pending;
  }

  function listen(
    api: { on(channel: string, cb: Listener): void; removeListener(c: string, cb: Listener): void },
    channel: string,
    callback: Listener
  ): () => void {
    api.on(channel, callback);
    return () => api.removeListener(channel, callback);
  }

  async function subscribeKafka(target: ArazzoMessageTarget): Promise<ArazzoSubscription> {
    const connectionId = await connectKafka(target);
    const stops: (() => void)[] = [];
    const close = track(async () => {
      for (const stop of stops) stop();
      await bridge.kafka.unsubscribe({ connectionId }).catch(() => {});
      await bridge.kafka.disconnect({ connectionId });
    });
    const buffered = createBufferedSubscription(close);
    stops.push(
      listen(bridge.kafka, eventChannel(EVENT_PREFIX.kafka.message, connectionId), (payload) => {
        const record = payload as KafkaConsumedEvent;
        const text = record.tombstone ? null : messageText(record.value, record.valueEncoding);
        buffered.push({ headers: { ...record.headers }, payload: decodeMessagePayload(text) });
      }),
      listen(bridge.kafka, eventChannel(EVENT_PREFIX.kafka.error, connectionId), (payload) => {
        const message = (payload as { message?: string } | undefined)?.message;
        buffered.fail(
          new Error(`Kafka consumer for ${target.address} failed: ${message ?? 'error'}`)
        );
      }),
      listen(bridge.kafka, eventChannel(EVENT_PREFIX.kafka.consumerClosed, connectionId), () => {
        buffered.fail(new Error(`Kafka consumer for ${target.address} closed.`));
      })
    );
    const result = await bridge.kafka.subscribe({
      connectionId,
      membership: 'browse',
      topics: [target.address],
      mode: 'latest',
    });
    if (!result.success || disposed) await close();
    failure(`Kafka subscribe to ${target.address}`, result);
    assertOpen();
    return buffered.subscription;
  }

  async function subscribeMqtt(target: ArazzoMessageTarget): Promise<ArazzoSubscription> {
    const connectionId = await connectMqtt(target);
    const stops: (() => void)[] = [];
    const close = track(async () => {
      for (const stop of stops) stop();
      await bridge.mqtt.disconnect({ connectionId });
    });
    const buffered = createBufferedSubscription(close);
    stops.push(
      listen(bridge.mqtt, eventChannel(EVENT_PREFIX.mqtt.message, connectionId), (payload) => {
        const event = payload as MqttMessageEvent;
        const headers: Record<string, string> = {};
        for (const [key, value] of Object.entries(event.userProperties ?? {})) {
          headers[key] = Array.isArray(value) ? value.join(', ') : value;
        }
        buffered.push({
          headers,
          payload: decodeMessagePayload(messageText(event.payload, event.payloadEncoding)),
        });
      }),
      listen(bridge.mqtt, eventChannel(EVENT_PREFIX.mqtt.close, connectionId), () => {
        buffered.fail(new Error(`MQTT connection for ${target.address} closed.`));
      })
    );
    const result = await bridge.mqtt.subscribe({
      connectionId,
      topicFilter: target.address,
      qos: 1,
    });
    if (!result.success || disposed) await close();
    failure(`MQTT subscribe to ${target.address}`, result);
    assertOpen();
    return buffered.subscription;
  }

  async function subscribeSse(target: ArazzoMessageTarget): Promise<ArazzoSubscription> {
    const url = sseUrl(target);
    const connectionId = `arazzo-${newId()}`;
    const stops: (() => void)[] = [];
    const close = track(async () => {
      for (const stop of stops) stop();
      await bridge.sse.disconnect({ connectionId });
    });
    const buffered = createBufferedSubscription(close);
    stops.push(
      listen(bridge.sse, eventChannel(EVENT_PREFIX.sse.event, connectionId), (payload) => {
        const event = payload as { event?: string; data?: string };
        buffered.push({
          headers: { event: event.event || 'message' },
          payload: decodeMessagePayload(event.data),
        });
      }),
      listen(bridge.sse, eventChannel(EVENT_PREFIX.sse.close, connectionId), (payload) => {
        const reason = (payload as { reason?: string } | undefined)?.reason;
        buffered.fail(new Error(`SSE stream ${url} closed${reason ? `: ${reason}` : ''}.`));
      })
    );
    const result = await bridge.sse.connect({ connectionId, url });
    if (!result.success || disposed) await close();
    failure(`SSE connect to ${url}`, {
      success: result.success,
      error: result.error ?? (result.status ? `HTTP ${result.status}` : undefined),
    });
    assertOpen();
    return buffered.subscription;
  }

  return {
    async send(target, message) {
      assertOpen();
      const payload = encodeMessagePayload(message.payload);
      if (target.protocol === 'kafka') {
        const connectionId = await shared(kafkaProducers, target, connectKafka);
        assertOpen();
        const result = await bridge.kafka.produce({
          connectionId,
          acks: -1,
          record: {
            topic: target.address,
            value: { encoding: 'utf8', data: payload },
            headers: Object.entries(message.headers).map(([key, value]) => ({
              key: { encoding: 'utf8', data: key },
              value: { encoding: 'utf8', data: value },
            })),
          },
        });
        failure(`Kafka produce to ${target.address}`, result);
        return;
      }
      if (target.protocol === 'mqtt') {
        const connectionId = await shared(mqttPublishers, target, connectMqtt);
        assertOpen();
        const result = await bridge.mqtt.publish({
          connectionId,
          topic: target.address,
          payload,
          qos: 1,
          retain: false,
          ...(Object.keys(message.headers).length > 0 ? { userProperties: message.headers } : {}),
        });
        failure(`MQTT publish to ${target.address}`, result);
        return;
      }
      throw new Error('SSE is receive-only: an Arazzo step cannot send to an SSE channel.');
    },
    async subscribe(target) {
      assertOpen();
      if (target.protocol === 'kafka') return subscribeKafka(target);
      if (target.protocol === 'mqtt') return subscribeMqtt(target);
      return subscribeSse(target);
    },
    async dispose() {
      disposed = true;
      await Promise.all([...cleanups].map((cleanup) => cleanup()));
      kafkaProducers.clear();
      mqttPublishers.clear();
    },
  };
}
