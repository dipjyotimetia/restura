import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@/features/registry/bootstrap';
import { kafkaSecretKey } from '@/features/kafka/lib/kafkaSecretKeys';
import {
  KAFKA_SECRET_SENTINEL,
  type KafkaAuth,
  type KafkaRegistry,
  useKafkaStore,
} from '@/features/kafka/store/useKafkaStore';
import { mqttSecretKey } from '@/features/mqtt/lib/mqttSecretKeys';
import {
  MQTT_SECRET_SENTINEL,
  type MqttConnection,
  useMqttStore,
} from '@/features/mqtt/store/useMqttStore';
import { useSocketIOStore } from '@/features/socketio/store/useSocketIOStore';
import { useWebSocketStore } from '@/features/websocket/store/useWebSocketStore';
import { brokerSecretHandleId } from '@/lib/shared/broker-secrets';
import {
  getKafkaProduceDraft,
  getMqttComposerDraft,
  getSocketIoComposerDraft,
  getWebSocketComposerDraft,
  setKafkaProduceDraft,
  setMqttComposerDraft,
  setSocketIoComposerDraft,
  setWebSocketComposerDraft,
} from '@/lib/shared/streaming/composerDrafts';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { BrokerRequest, TabModeOverride } from '@/types';
import { createFakeSecretsApi } from '../../../../../tests/helpers/fakeSecretsApi';
import { bindBrokerPresetCredentials, snapshotBrokerTab } from '../brokerPresets';
import { canSaveTab, saveTabBackToCollection } from '../saveBack';
import { captureTabConnection } from '../tabConnectionCopy';

vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/platform')>()),
  isElectron: () => true,
}));
const toastInfo = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: vi.fn(), warning: vi.fn(), info: toastInfo } }));
const vault = vi.hoisted(() => new Map<string, string>());
vi.mock('@/lib/shared/secure-storage', () => ({
  secureStorage: {
    get: (key: string) => vault.get(key) ?? null,
    getAsync: async (key: string) => vault.get(key) ?? null,
    set: (key: string, value: string) => vault.set(key, value),
    remove: (key: string) => vault.delete(key),
  },
}));

let secrets = createFakeSecretsApi();
const requests = () => useRequestStore.getState();

const ws = {
  store: useWebSocketStore,
  of: (tabId: string) => {
    const s = useWebSocketStore.getState();
    return s.connections[s.connectionByTabId[tabId] ?? ''];
  },
};
const sio = (tabId: string) => {
  const s = useSocketIOStore.getState();
  return s.connections[s.connectionByTabId[tabId] ?? ''];
};
const kafka = (tabId: string) => {
  const s = useKafkaStore.getState();
  return s.connections[s.connectionByTabId[tabId] ?? ''];
};
const mqtt = (tabId: string) => {
  const s = useMqttStore.getState();
  return s.connections[s.connectionByTabId[tabId] ?? ''];
};

/** Reopen the last closed tab / duplicate `tabId`, and return the new tab's id. */
const copies: Array<[string, (tabId: string) => string]> = [
  [
    'reopened',
    (tabId) => {
      requests().closeTab(tabId);
      requests().reopenClosedTab();
      return requests().activeTabId!;
    },
  ],
  [
    'reopened after a bulk close',
    () => {
      requests().closeAllTabs();
      requests().reopenClosedTab();
      return requests().activeTabId!;
    },
  ],
  ['duplicated', (tabId) => requests().duplicateTab(tabId)!],
];

beforeEach(() => {
  toastInfo.mockClear();
  vault.clear();
  secrets = createFakeSecretsApi();
  Object.defineProperty(window, 'electron', {
    value: { secrets: secrets.api },
    configurable: true,
  });
  useRequestStore.setState({ tabs: [], activeTabId: null, closedTabs: [] });
  const empty = { connections: {}, activeConnectionId: null, connectionByTabId: {} };
  useWebSocketStore.setState(empty);
  useSocketIOStore.setState(empty);
  useKafkaStore.setState(empty);
  useMqttStore.setState(empty);
  useCollectionStore.setState({ collections: [] });
});

describe.each(copies)('a %s connection tab', (_label, copy) => {
  it('keeps the WebSocket settings and composer text, not the live state', () => {
    const tabId = requests().openTabWithMode('websocket');
    const id = ws.store.getState().ensureConnectionForTab(tabId, 'ws://example.test/chat');
    const store = ws.store.getState();
    store.setHeaders(id, [{ id: 'h', key: 'X-A', value: '1', enabled: true }]);
    store.setProtocols(id, ['chat']);
    store.addMessage(id, 'received', 'hello');
    store.updateConnectionStatus(id, 'disconnected');
    setWebSocketComposerDraft(id, { body: '{"a":1}', format: 'json' });

    const conn = ws.of(copy(tabId))!;

    expect(conn).toMatchObject({
      url: 'ws://example.test/chat',
      protocols: ['chat'],
      headers: [{ key: 'X-A', value: '1' }],
      messages: [],
      status: 'disconnected',
    });
    expect(conn.id).not.toBe(id);
    expect(getWebSocketComposerDraft(conn.id)).toEqual({ body: '{"a":1}', format: 'json' });
  });

  it('keeps the Socket.IO settings and draft', () => {
    const tabId = requests().openTabWithMode('socketio');
    const store = useSocketIOStore.getState();
    const id = store.ensureConnectionForTab(tabId, 'http://example.test');
    store.updateConnectionField(id, 'namespace', '/admin');
    store.updateConnectionField(id, 'subscribedEvents', ['news']);
    setSocketIoComposerDraft(id, { eventName: 'join', args: '["a"]', ack: true });

    const conn = sio(copy(tabId))!;

    expect(conn).toMatchObject({
      url: 'http://example.test',
      namespace: '/admin',
      subscribedEvents: ['news'],
    });
    expect(getSocketIoComposerDraft(conn.id)?.eventName).toBe('join');
  });

  it('keeps the Kafka settings, a group id of its own and no credentials', async () => {
    const tabId = requests().openTabWithMode('kafka');
    const store = useKafkaStore.getState();
    const id = store.ensureConnectionForTab(tabId);
    store.updateConnection(id, {
      bootstrapBrokers: ['b1:9092', 'b2:9092'],
      defaultTopic: 'orders',
    });
    store.updateAuth(id, {
      securityProtocol: 'SASL_PLAINTEXT',
      sasl: { mechanism: 'PLAIN', username: 'alice', password: KAFKA_SECRET_SENTINEL },
    });
    store.updateConsumer(id, { topics: ['orders'], lastN: 7, status: 'subscribed' });
    setKafkaProduceDraft(id, {
      key: 'k',
      keyEncoding: 'utf8',
      value: 'v',
      valueEncoding: 'utf8',
      headers: [],
      partition: '',
    });
    const groupId = kafka(tabId)!.consumer.groupId;

    const conn = kafka(copy(tabId))!;

    expect(conn).toMatchObject({
      bootstrapBrokers: ['b1:9092', 'b2:9092'],
      defaultTopic: 'orders',
      auth: { sasl: { mechanism: 'PLAIN', username: 'alice', password: '' } },
      consumer: { topics: ['orders'], mode: 'last-n', lastN: 7, status: 'idle' },
    });
    expect(conn.consumer.groupId).not.toBe(groupId);
    expect(getKafkaProduceDraft(conn.id)?.value).toBe('v');
    await vi.waitFor(() => expect(toastInfo).toHaveBeenCalledOnce());
    expect(secrets.api.copy).not.toHaveBeenCalled();
    expect(secrets.api.store).not.toHaveBeenCalled();
  });

  it('keeps the MQTT settings, a client id of its own and no password', () => {
    const tabId = requests().openTabWithMode('mqtt');
    const store = useMqttStore.getState();
    const id = store.ensureConnectionForTab(tabId);
    store.updateConnection(id, {
      brokerUrl: 'mqtt://b:1883',
      username: 'bob',
      password: MQTT_SECRET_SENTINEL,
      connectProperties: { userProperties: { a: '1' }, authenticationData: MQTT_SECRET_SENTINEL },
    });
    setMqttComposerDraft(id, {
      pubTopic: 't',
      pubPayload: 'p',
      pubQos: 1,
      pubRetain: false,
      subTopic: 's/#',
      subQos: 0,
    });
    const clientId = mqtt(tabId)!.clientId;

    const conn = mqtt(copy(tabId))!;

    expect(conn).toMatchObject({
      brokerUrl: 'mqtt://b:1883',
      username: 'bob',
      connectProperties: { userProperties: { a: '1' } },
    });
    expect(conn.password).toBeUndefined();
    expect(conn.connectProperties?.authenticationData).toBeUndefined();
    expect(conn.clientId).not.toBe(clientId);
    expect(getMqttComposerDraft(conn.id)?.subTopic).toBe('s/#');
  });
});

/** The connection of a duplicate of `tabId`, once any credential notice was shown. */
async function duplicated<C>(tabId: string, of: (id: string) => C) {
  const conn = of(requests().duplicateTab(tabId)!);
  await Promise.resolve();
  return { conn, told: toastInfo.mock.calls.length > 0 };
}

const handle = { kind: 'handle' as const, id: 'h1' };

describe('what a duplicated Kafka tab keeps of its security settings', () => {
  it.each<[string, KafkaAuth, KafkaAuth, boolean]>([
    ['no auth', { securityProtocol: 'PLAINTEXT' }, { securityProtocol: 'PLAINTEXT' }, false],
    [
      'an OAuth token',
      { securityProtocol: 'SASL_SSL', sasl: { mechanism: 'OAUTHBEARER', token: 't' } },
      { securityProtocol: 'SASL_SSL', sasl: { mechanism: 'OAUTHBEARER', token: '' } },
      true,
    ],
    [
      'an OAuth client',
      {
        securityProtocol: 'SASL_SSL',
        sasl: {
          mechanism: 'OAUTHBEARER',
          mode: 'client-credentials',
          tokenEndpoint: 'https://a.test/token',
          clientId: 'id',
          clientSecret: handle,
        },
      },
      {
        securityProtocol: 'SASL_SSL',
        sasl: {
          mechanism: 'OAUTHBEARER',
          mode: 'client-credentials',
          tokenEndpoint: 'https://a.test/token',
          clientId: 'id',
        },
      },
      true,
    ],
    [
      'AWS keys',
      {
        securityProtocol: 'SASL_SSL',
        sasl: {
          mechanism: 'AWS_MSK_IAM',
          region: 'eu-west-1',
          credentialSource: 'static',
          accessKeyId: 'AK',
          secretAccessKey: handle,
          sessionToken: handle,
        },
      },
      {
        securityProtocol: 'SASL_SSL',
        sasl: {
          mechanism: 'AWS_MSK_IAM',
          region: 'eu-west-1',
          credentialSource: 'static',
          accessKeyId: 'AK',
        },
      },
      true,
    ],
    [
      'Kerberos',
      { securityProtocol: 'SASL_SSL', sasl: { mechanism: 'GSSAPI', serviceName: 'kafka' } },
      { securityProtocol: 'SASL_SSL', sasl: { mechanism: 'GSSAPI', serviceName: 'kafka' } },
      false,
    ],
    [
      'a client certificate with a passphrase',
      { securityProtocol: 'SSL', tls: { certPath: '/c.pem', passphrase: 'pp' } },
      { securityProtocol: 'SSL', tls: { certPath: '/c.pem' } },
      true,
    ],
  ])('%s', async (_label, auth, kept, told) => {
    const tabId = requests().openTabWithMode('kafka');
    const store = useKafkaStore.getState();
    store.updateAuth(store.ensureConnectionForTab(tabId), auth);

    const copy = await duplicated(tabId, kafka);
    expect(copy.conn?.auth).toEqual(kept);
    expect(copy.told).toBe(told);
  });

  it.each<[string, KafkaRegistry, KafkaRegistry, boolean]>([
    ['an open registry', { url: 'https://r.test' }, { url: 'https://r.test' }, false],
    [
      'a registry login',
      { url: 'https://r.test', authType: 'basic', auth: { username: 'u', password: 'p' } },
      { url: 'https://r.test', authType: 'basic', auth: { username: 'u' } },
      true,
    ],
    [
      'a typed registry token',
      { url: 'https://r.test', authType: 'bearer', bearerToken: 't' },
      { url: 'https://r.test', authType: 'bearer' },
      true,
    ],
    [
      "a registry token from the user's keychain",
      { url: 'https://r.test', authType: 'bearer', bearerToken: handle },
      { url: 'https://r.test', authType: 'bearer', bearerToken: handle },
      false,
    ],
  ])('%s', async (_label, registry, kept, told) => {
    const tabId = requests().openTabWithMode('kafka');
    const store = useKafkaStore.getState();
    store.updateConnection(store.ensureConnectionForTab(tabId), { registry });

    const copy = await duplicated(tabId, kafka);
    expect(copy.conn?.registry).toEqual(kept);
    expect(copy.told).toBe(told);
  });
});

it.each<[string, Partial<MqttConnection>, Partial<MqttConnection>, boolean]>([
  ['no credentials', { username: 'bob' }, { username: 'bob' }, false],
  [
    'a client certificate with a passphrase',
    { tls: { certPath: '/c.pem', passphrase: 'pp' } },
    { tls: { certPath: '/c.pem' } },
    true,
  ],
  [
    'enhanced authentication data',
    { connectProperties: { authenticationMethod: 'm', authenticationData: 'd' } },
    { connectProperties: { authenticationMethod: 'm' } },
    true,
  ],
])('a duplicated MQTT tab with %s', async (_label, settings, kept, told) => {
  const tabId = requests().openTabWithMode('mqtt');
  const store = useMqttStore.getState();
  store.updateConnection(store.ensureConnectionForTab(tabId), settings);

  const copy = await duplicated(tabId, mqtt);
  expect(copy.conn).toMatchObject(kept);
  expect(JSON.stringify(copy.conn)).not.toMatch(/passphrase|authenticationData/);
  expect(copy.told).toBe(told);
});

it('keeps a client id the user typed, and does without a draft', async () => {
  const tabId = requests().openTabWithMode('mqtt');
  const store = useMqttStore.getState();
  store.updateConnection(store.ensureConnectionForTab(tabId), { clientId: 'sensor-1' });
  const mqttCopy = await duplicated(tabId, mqtt);
  expect(mqttCopy.conn?.clientId).toBe('sensor-1');
  expect(getMqttComposerDraft(mqttCopy.conn!.id)).toBeUndefined();

  const sioTab = requests().openTabWithMode('socketio');
  useSocketIOStore.getState().ensureConnectionForTab(sioTab, 'http://a.test');
  const sioCopy = await duplicated(sioTab, sio);
  expect(sioCopy.conn?.url).toBe('http://a.test');
  expect(getSocketIoComposerDraft(sioCopy.conn!.id)).toBeUndefined();
});

it.each(['websocket', 'socketio', 'kafka', 'mqtt'] as const)(
  'duplicates a %s tab that has no connection yet',
  (mode) => {
    const tabId = requests().openTabWithMode(mode);
    useWebSocketStore.setState({ connections: {}, connectionByTabId: {} });
    useSocketIOStore.setState({ connections: {}, connectionByTabId: {} });
    const copy = requests().duplicateTab(tabId)!;
    expect(requests().tabs.find((t) => t.id === copy)?.modeOverride).toBe(mode);
    expect(captureTabConnection(requests().tabs.find((t) => t.id === tabId)!)).toBeNull();
  }
);

describe('a reopened tab linked to a preset without usable credentials', () => {
  const mqttPreset = (password?: string) => {
    const tabId = requests().openTabWithMode('mqtt');
    const store = useMqttStore.getState();
    const id = store.ensureConnectionForTab(tabId);
    store.updateConnection(id, {
      brokerUrl: 'mqtt://b:1883',
      ...(password ? { password: MQTT_SECRET_SENTINEL } : {}),
    });
    if (password) {
      secrets.records.set(brokerSecretHandleId(mqttSecretKey(id, 'password')), { value: password });
    }
    return { tabId, id };
  };
  const link = async (tabId: string, name: string) => {
    const snapshot = snapshotBrokerTab(requests().tabs.find((t) => t.id === tabId)!, name, 'req')!;
    await snapshot.persistSecrets();
    const collections = useCollectionStore.getState();
    const collection = collections.createNewCollection('C');
    collections.addCollection(collection);
    collections.addItemToCollection(collection.id, {
      id: 'item',
      name,
      type: 'request',
      request: snapshot.request,
    });
    requests().linkTabToSavedRequest(tabId, 'item');
  };
  const reopen = (tabId: string) => {
    requests().closeTab(tabId);
    requests().reopenClosedTab();
    return requests().activeTabId!;
  };

  it('gives an MQTT tab the password stored for its preset', async () => {
    const { tabId } = mqttPreset('pw');
    await link(tabId, 'Sensors');
    const reopened = reopen(tabId);
    await vi.waitFor(() => expect(mqtt(reopened)?.password).toBe(MQTT_SECRET_SENTINEL));
    const key = brokerSecretHandleId(mqttSecretKey(mqtt(reopened)!.id, 'password'));
    expect(secrets.records.get(key)?.value).toBe('pw');
    expect(toastInfo).not.toHaveBeenCalled();
  });

  it('asks for them when the tab points at another broker', async () => {
    const { tabId, id } = mqttPreset('pw');
    await link(tabId, 'Sensors');
    useMqttStore.getState().updateConnection(id, { brokerUrl: 'mqtt://other:1883' });
    const reopened = reopen(tabId);
    await vi.waitFor(() => expect(toastInfo).toHaveBeenCalledOnce());
    expect(mqtt(reopened)?.password).toBeUndefined();
  });

  it('asks for them when the preset was deleted', async () => {
    const { tabId } = mqttPreset('pw');
    requests().linkTabToSavedRequest(tabId, 'gone');
    reopen(tabId);
    await vi.waitFor(() => expect(toastInfo).toHaveBeenCalledOnce());
  });

  it.each(['mqtt', 'kafka'] as const)(
    'asks for them when the %s preset was saved without any',
    async (mode) => {
      const tabId = requests().openTabWithMode(mode);
      if (mode === 'mqtt') useMqttStore.getState().ensureConnectionForTab(tabId);
      else useKafkaStore.getState().ensureConnectionForTab(tabId);
      await link(tabId, 'Bare');
      bindBrokerPresetCredentials(
        useCollectionStore.getState().getCollectionByItemId('item')!.items[0]!
          .request as BrokerRequest
      );
      if (mode === 'mqtt') {
        useMqttStore.getState().updateConnection(mqtt(tabId)!.id, { password: 'typed' });
      } else {
        useKafkaStore.getState().updateAuth(kafka(tabId)!.id, {
          securityProtocol: 'SASL_PLAINTEXT',
          sasl: { mechanism: 'PLAIN', username: 'u', password: 'typed' },
        });
      }
      reopen(tabId);
      await vi.waitFor(() => expect(toastInfo).toHaveBeenCalledOnce());
      expect(secrets.api.copy).not.toHaveBeenCalled();
    }
  );
});

it('saving a reopened WebSocket tab keeps the saved item as it was', () => {
  const tabId = requests().openTabWithMode('websocket');
  requests().renameTab(tabId, 'Chat');
  const id = useWebSocketStore.getState().ensureConnectionForTab(tabId, 'ws://example.test/chat');
  expect(ws.of(tabId)?.id).toBe(id);
  const store = useCollectionStore.getState();
  const collection = store.createNewCollection('C');
  store.addCollection(collection);
  const saved = {
    id: 'req',
    name: 'Chat',
    type: 'websocket' as const,
    url: 'ws://example.test/chat',
    protocols: [],
    headers: [],
    message: { body: '', format: 'text' as const },
    templates: [],
  };
  store.addItemToCollection(collection.id, {
    id: 'item',
    name: 'Chat',
    type: 'request',
    request: saved,
  });
  requests().linkTabToSavedRequest(tabId, 'item');

  requests().closeTab(tabId);
  requests().reopenClosedTab();
  const tab = requests().getActiveTab()!;
  expect(saveTabBackToCollection(tab.request, 'item', tab)).toBe(true);

  const [item] = useCollectionStore.getState().getCollectionByItemId('item')!.items;
  expect(item?.request).toMatchObject({ id: 'req', url: 'ws://example.test/chat' });
});

it('a reopened tab linked to a Kafka preset gets the preset credentials back', async () => {
  const tabId = requests().openTabWithMode('kafka');
  const store = useKafkaStore.getState();
  const id = store.ensureConnectionForTab(tabId);
  store.updateAuth(id, {
    securityProtocol: 'SASL_PLAINTEXT',
    sasl: { mechanism: 'PLAIN', username: 'alice', password: KAFKA_SECRET_SENTINEL },
  });
  secrets.records.set(brokerSecretHandleId(kafkaSecretKey(id, 'sasl-password')), { value: 'pw' });
  const snapshot = snapshotBrokerTab(requests().getActiveTab()!, 'Orders', 'req')!;
  await snapshot.persistSecrets();
  const collections = useCollectionStore.getState();
  const collection = collections.createNewCollection('C');
  collections.addCollection(collection);
  collections.addItemToCollection(collection.id, {
    id: 'item',
    name: 'Orders',
    type: 'request',
    request: snapshot.request,
  });
  requests().linkTabToSavedRequest(tabId, 'item');

  requests().closeTab(tabId);
  requests().reopenClosedTab();

  const reopened = requests().activeTabId!;
  await vi.waitFor(() =>
    expect(kafka(reopened)?.auth.sasl).toMatchObject({ password: KAFKA_SECRET_SENTINEL })
  );
  const handle = brokerSecretHandleId(kafkaSecretKey(kafka(reopened)!.id, 'sasl-password'));
  expect(secrets.records.get(handle)?.value).toBe('pw');
  expect(toastInfo).not.toHaveBeenCalled();
});

it('the save shortcut works on a never-saved connection tab', () => {
  for (const modeOverride of ['websocket', 'socketio', 'kafka', 'mqtt'] as TabModeOverride[]) {
    expect(canSaveTab({ isDirty: false, modeOverride })).toBe(true);
  }
  expect(canSaveTab({ isDirty: false })).toBe(false);
  expect(canSaveTab({ isDirty: true })).toBe(true);
});
