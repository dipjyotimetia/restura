import { describe, expect, it } from 'vitest';
import { exportPostmanV3Tree } from '../collections/postman/export-v3';
import type {
  Collection,
  CollectionRequest,
  KafkaRequest,
  MqttRequest,
  SocketIoRequest,
} from '../types';
import { kafkaEntryToInternal, kafkaToOC, mqttEntryToInternal, mqttToOC } from './broker-items';
import { messageAssertionFromOC, messageAssertionToOC } from './message-assertion';
import { socketIoEntryToInternal, socketIoToOC } from './stream-items';

/** The per-message assertion config of Socket.IO / MQTT / Kafka items (#936). */

const CONFIG = { enabled: true, script: "pm.test('ok', () => {})" };

const SIO: SocketIoRequest = {
  id: 's',
  name: 'S',
  type: 'socketio',
  url: 'https://x',
  namespace: '/',
  path: '/socket.io',
  handshakeAuth: [],
  query: [],
  headers: [],
  transports: ['websocket', 'polling'],
  subscribedEvents: [],
  emit: { eventName: 'message', args: '', ack: false },
  templates: [],
};

const MQTT: MqttRequest = {
  id: 'm',
  name: 'M',
  type: 'mqtt',
  connection: {
    brokerUrl: 'mqtt://b',
    protocolVersion: 5,
    clientId: '',
    keepalive: 60,
    cleanStart: true,
    connectTimeout: 1000,
    autoReconnect: true,
  },
  publish: { topic: '', payload: '', qos: 0, retain: false },
  subscribe: { topicFilter: '', qos: 0 },
  templates: [],
};

const KAFKA: KafkaRequest = {
  id: 'k',
  name: 'K',
  type: 'kafka',
  connection: {
    bootstrapBrokers: ['k:1'],
    clientId: 'c',
    securityProtocol: 'PLAINTEXT',
    acks: 1,
    compression: 'none',
    idempotent: false,
  },
  produce: {
    topic: 't',
    key: '',
    keyEncoding: 'utf8',
    value: '',
    valueEncoding: 'utf8',
    headers: [],
  },
  consume: { groupId: '', topics: ['t'], mode: 'latest' },
};

describe('messageAssertion OpenCollection helpers', () => {
  it('field-picks on export and shape-checks on import', () => {
    expect(messageAssertionToOC(undefined)).toBeUndefined();
    expect(messageAssertionToOC({ ...CONFIG, extra: 1 } as typeof CONFIG)).toEqual(CONFIG);
    expect(messageAssertionFromOC(CONFIG)).toEqual(CONFIG);
    for (const bad of [undefined, null, 'x', { enabled: 'yes', script: 's' }, { enabled: true }]) {
      expect(messageAssertionFromOC(bad)).toBeUndefined();
    }
  });

  it('round-trips through each protocol entry and drops a malformed value', () => {
    const sio = socketIoToOC('S', { ...SIO, messageAssertion: CONFIG }) as {
      socketio: Record<string, unknown>;
    };
    expect(socketIoEntryToInternal(sio).messageAssertion).toEqual(CONFIG);
    sio.socketio.messageAssertion = { enabled: 1 };
    expect(socketIoEntryToInternal(sio)).not.toHaveProperty('messageAssertion');

    const mqtt = mqttToOC('M', { ...MQTT, messageAssertion: CONFIG }) as {
      mqtt: Record<string, unknown>;
    };
    expect(mqttEntryToInternal(mqtt).messageAssertion).toEqual(CONFIG);
    mqtt.mqtt.messageAssertion = 'nope';
    expect(mqttEntryToInternal(mqtt)).not.toHaveProperty('messageAssertion');

    const kafka = kafkaToOC('K', { ...KAFKA, messageAssertion: CONFIG }) as {
      kafka: Record<string, unknown>;
    };
    expect(kafkaEntryToInternal(kafka).messageAssertion).toEqual(CONFIG);
    kafka.kafka.messageAssertion = { script: 's' };
    expect(kafkaEntryToInternal(kafka)).not.toHaveProperty('messageAssertion');
    expect(kafkaToOC('K', KAFKA)).not.toHaveProperty('kafka.messageAssertion');
  });
});

describe('Postman v3 export', () => {
  it('reports the assertion as a dropped Restura-only extra for each protocol', () => {
    const requests = [
      { ...SIO, messageAssertion: CONFIG },
      { ...MQTT, messageAssertion: CONFIG },
      { ...KAFKA, messageAssertion: CONFIG },
    ] as CollectionRequest[];
    const collection: Collection = {
      id: 'c',
      name: 'C',
      items: requests.map((request) => ({
        id: request.id,
        name: request.name,
        type: 'request',
        request,
      })),
    };
    const { report } = exportPostmanV3Tree(collection);
    const detail = (construct: string) =>
      report.entries.find((e) => e.construct === construct)?.detail;
    expect(detail('socketio-extras')).toMatch(/event assertion/);
    expect(detail('mqtt-extras')).toMatch(/message assertion/);
    expect(detail('kafka-extras')).toMatch(/record assertion/);
  });
});
