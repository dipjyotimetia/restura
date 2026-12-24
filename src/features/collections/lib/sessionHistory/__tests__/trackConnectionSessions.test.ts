import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useKafkaStore } from '@/features/kafka/store/useKafkaStore';
import { useMqttStore } from '@/features/mqtt/store/useMqttStore';
import { useSocketIOStore } from '@/features/socketio/store/useSocketIOStore';
import { useWebSocketStore } from '@/features/websocket/store/useWebSocketStore';
import { HISTORY_SESSION_LIMITS } from '@/store/lib/historySession';
import { useHistoryStore } from '@/store/useHistoryStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { KafkaRequest, MqttRequest, SocketIoRequest, WebSocketRequest } from '@/types';
import { trackKafkaSessions } from '../kafkaSessions';
import { trackMqttSessions } from '../mqttSessions';
import { trackSocketIoSessions } from '../socketioSessions';
import { jsonText } from '../trackConnectionSessions';
import { trackWebSocketSessions } from '../websocketSessions';

const stops: Array<() => void> = [];
const history = () => useHistoryStore.getState().history;

beforeEach(() => {
  useHistoryStore.setState({ history: [], favorites: [] });
});

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

describe('WebSocket sessions in history (#904)', () => {
  beforeEach(() => stops.push(trackWebSocketSessions()));

  it('writes one entry when the session ends, with counts, a sample and the connection', () => {
    const ws = useWebSocketStore.getState();
    const id = ws.createConnection('wss://user:pw@echo.test/socket?token=abc');
    ws.setHeaders(id, [
      { id: 'h1', key: 'Authorization', value: 'Bearer live-secret-token', enabled: true },
      { id: 'h2', key: 'X-Trace', value: 'keep-me', enabled: true },
    ]);
    ws.addMessage(id, 'sent', 'before connect: not this session');
    ws.updateConnectionStatus(id, 'connecting');
    ws.updateConnectionStatus(id, 'connected');
    expect(history()).toHaveLength(0);

    ws.addMessage(id, 'sent', 'hello');
    ws.addMessage(id, 'received', 'world');
    ws.addMessage(id, 'system', 'Connected');
    // An auto-reconnect stays inside the session.
    ws.updateConnectionStatus(id, 'reconnecting');
    ws.updateConnectionStatus(id, 'connected');
    ws.addMessage(id, 'received', 'again');
    ws.updateConnectionStatus(id, 'disconnected');

    expect(history()).toHaveLength(1);
    const [entry] = history();
    const request = entry?.request as WebSocketRequest;
    expect(request.type).toBe('websocket');
    expect(request.templates).toEqual([]);
    expect(entry?.session).toMatchObject({ sent: 1, received: 2, omitted: 0 });
    expect(entry?.session?.sample.map((m) => [m.direction, m.preview])).toEqual([
      ['sent', 'hello'],
      ['received', 'world'],
      ['received', 'again'],
    ]);
    expect(entry?.session?.endedAt).toBeGreaterThanOrEqual(entry?.session?.startedAt ?? 0);
    // Handshake credentials are never stored in plaintext.
    const json = JSON.stringify(entry);
    expect(json).not.toContain('live-secret-token');
    expect(json).not.toContain(':pw@');
    expect(json).not.toContain('token=abc');
    expect(json).toContain('keep-me');

    // A later update writes nothing more.
    ws.addMessage(id, 'received', 'late');
    expect(history()).toHaveLength(1);
  });

  it('counts messages of a flood that never fitted in the capped log', () => {
    const ws = useWebSocketStore.getState();
    const id = ws.createConnection('wss://echo.test');
    ws.updateConnectionStatus(id, 'connected');
    const flood = (count: number) =>
      ws.addMessages(
        id,
        Array.from({ length: count }, () => ({ type: 'received' as const, content: 'x' }))
      );
    ws.addMessage(id, 'sent', 'go');
    flood(3000);
    flood(200);
    ws.clearMessages(id);
    flood(1500);
    ws.updateConnectionStatus(id, 'disconnected');

    expect(history()[0]?.session).toMatchObject({ sent: 1, received: 4700, omitted: 4691 });
  });

  it('records nothing for a connection that never connected', () => {
    const ws = useWebSocketStore.getState();
    const id = ws.createConnection('wss://echo.test');
    ws.updateConnectionStatus(id, 'connecting');
    ws.updateConnectionStatus(id, 'disconnected');
    expect(history()).toHaveLength(0);
  });

  it('records a live session when its tab closes, named after the tab', () => {
    const tabId = useRequestStore.getState().openTabWithMode('websocket');
    useRequestStore.getState().renameTab(tabId, 'Chat feed');
    const ws = useWebSocketStore.getState();
    const id = ws.ensureConnectionForTab(tabId, 'wss://echo.test');
    ws.updateConnectionStatus(id, 'connected');
    ws.addMessage(id, 'received', 'tick');
    ws.cleanupConnectionForTab(tabId);
    expect(history()).toHaveLength(1);
    expect(history()[0]?.request.name).toBe('Chat feed');
    expect(history()[0]?.session?.received).toBe(1);
  });

  it('bounds a long session: full counts, first and last messages, clipped previews', () => {
    const ws = useWebSocketStore.getState();
    const id = ws.createConnection('wss://echo.test');
    ws.updateConnectionStatus(id, 'connected');
    const big = 'x'.repeat(HISTORY_SESSION_LIMITS.previewChars * 4);
    for (let i = 0; i < 60; i++) ws.addMessage(id, i % 2 ? 'received' : 'sent', `${i}:${big}`);
    ws.updateConnectionStatus(id, 'disconnected');
    const session = history()[0]?.session;
    expect(session).toMatchObject({ sent: 30, received: 30, omitted: 50 });
    expect(session?.sample).toHaveLength(HISTORY_SESSION_LIMITS.head + HISTORY_SESSION_LIMITS.tail);
    expect(session?.sample[0]?.preview.startsWith('0:')).toBe(true);
    expect(session?.sample.at(-1)?.preview.startsWith('59:')).toBe(true);
    for (const m of session?.sample ?? []) {
      expect(m.truncated).toBe(true);
      expect(m.preview.length).toBeLessThanOrEqual(HISTORY_SESSION_LIMITS.previewChars + 1);
    }
    expect(JSON.stringify(history()[0]).length).toBeLessThan(16 * 1024);
  });

  it('redacts credentials in the transcript sample', () => {
    const ws = useWebSocketStore.getState();
    const id = ws.createConnection('wss://echo.test');
    ws.updateConnectionStatus(id, 'connected');
    ws.addMessage(id, 'sent', JSON.stringify({ password: 'hunter2-secret-value', op: 'login' }));
    ws.updateConnectionStatus(id, 'disconnected');
    const json = JSON.stringify(history()[0]);
    expect(json).not.toContain('hunter2-secret-value');
    expect(json).toContain('login');
  });

  it('marks binary frames in the transcript', () => {
    const ws = useWebSocketStore.getState();
    const id = ws.createConnection('wss://echo.test');
    ws.updateConnectionStatus(id, 'connected');
    ws.addMessage(id, 'received', 'AAEC', 'binary');
    ws.updateConnectionStatus(id, 'disconnected');
    expect(history()[0]?.session?.sample.map((m) => m.preview)).toEqual(['[binary] AAEC']);
  });

  it('writes nothing when history is turned off', async () => {
    const { useSettingsStore } = await import('@/store/useSettingsStore');
    const before = useSettingsStore.getState().settings;
    useSettingsStore.setState({ settings: { ...before, autoSaveHistory: false } });
    try {
      const ws = useWebSocketStore.getState();
      const id = ws.createConnection('wss://echo.test');
      ws.updateConnectionStatus(id, 'connected');
      ws.updateConnectionStatus(id, 'disconnected');
      expect(history()).toHaveLength(0);
    } finally {
      useSettingsStore.setState({ settings: before });
    }
  });
});

describe('Socket.IO sessions in history (#904)', () => {
  beforeEach(() => stops.push(trackSocketIoSessions()));

  it('counts emits and events once (an ack update does not recount) and blanks handshake auth', () => {
    const sio = useSocketIOStore.getState();
    const id = sio.createConnection('https://sio.test');
    sio.setKv(id, 'auth', [
      { id: 'a1', key: 'token', value: 'sio-handshake-secret', enabled: true },
      { id: 'a2', key: 'user', value: '{{userId}}', enabled: true },
    ]);
    sio.updateConnectionStatus(id, 'connected');
    sio.addEvent(id, { direction: 'sent', eventName: 'join', args: [{ room: 'a' }], ackId: 'k1' });
    sio.addEvent(id, { direction: 'received', eventName: 'joined', args: ['a'] });
    sio.resolveAck(id, 'k1', ['ok'], 'ok');
    sio.addEvent(id, { direction: 'system', eventName: 'connect', args: [] });
    sio.updateConnectionStatus(id, 'disconnected');

    const [entry] = history();
    const request = entry?.request as SocketIoRequest;
    expect(request.type).toBe('socketio');
    expect(request.handshakeAuth).toEqual([
      { id: 'a1', key: 'token', value: '', enabled: true },
      { id: 'a2', key: 'user', value: '{{userId}}', enabled: true },
    ]);
    // join (sent), joined (received), the ack (received).
    expect(entry?.session).toMatchObject({ sent: 1, received: 2 });
    expect(entry?.session?.sample[0]).toMatchObject({ label: 'join', preview: '[{"room":"a"}]' });
    expect(JSON.stringify(entry)).not.toContain('sio-handshake-secret');
  });
});

describe('MQTT sessions in history (#904)', () => {
  beforeEach(() => stops.push(trackMqttSessions()));

  it('records topics and counts, without broker userinfo', () => {
    const mqtt = useMqttStore.getState();
    const id = mqtt.createConnection({ brokerUrl: 'mqtts://u:mqtt-pass@broker.test:8883' });
    mqtt.updateStatus(id, 'connected');
    mqtt.addMessage(id, { direction: 'sent', topic: 'a/b', qos: 0, retain: false, payload: 'on' });
    mqtt.addMessages(id, [
      { direction: 'received', topic: 'a/c', qos: 1, retain: false, payload: '21.5' },
      { direction: 'received', topic: 'a/d', qos: 1, retain: false, payload: '22.0' },
    ]);
    mqtt.updateStatus(id, 'disconnected');

    const [entry] = history();
    expect((entry?.request as MqttRequest).type).toBe('mqtt');
    expect((entry?.request as MqttRequest).connection.brokerUrl).not.toContain('mqtt-pass');
    expect(entry?.session).toMatchObject({ sent: 1, received: 2 });
    expect(entry?.session?.sample.map((m) => m.label)).toEqual(['a/b', 'a/c', 'a/d']);
  });

  it('marks base64 payloads and leaves system lines out of the transcript', () => {
    const mqtt = useMqttStore.getState();
    const id = mqtt.createConnection({ brokerUrl: 'mqtt://broker.test:1883' });
    mqtt.updateStatus(id, 'connected');
    mqtt.addMessage(id, {
      direction: 'system',
      topic: '',
      qos: 0,
      retain: false,
      payload: 'Subscribed',
    });
    mqtt.addMessage(id, {
      direction: 'received',
      topic: 'raw',
      qos: 0,
      retain: false,
      payload: 'AAEC',
      payloadEncoding: 'base64',
    });
    mqtt.updateStatus(id, 'disconnected');

    const [entry] = history();
    expect(entry?.session).toMatchObject({ sent: 0, received: 1 });
    expect(entry?.session?.sample.map((m) => m.preview)).toEqual(['[base64] AAEC']);
  });
});

describe('Kafka sessions in history (#904)', () => {
  beforeEach(() => stops.push(trackKafkaSessions()));

  it('records produced and consumed records on disconnect', () => {
    const kafka = useKafkaStore.getState();
    const id = kafka.createConnection({ bootstrapBrokers: ['svc:kafka-pass@broker.test:9092'] });
    kafka.updateStatus(id, 'connected');
    kafka.addMessage(id, { direction: 'sent', topic: 'orders', value: '{"id":1}' });
    kafka.addMessage(id, { direction: 'received', topic: 'orders', value: '{"id":1}' });
    kafka.addMessage(id, { direction: 'system', topic: '', value: 'Subscribed' });
    kafka.updateStatus(id, 'disconnected');

    const [entry] = history();
    const request = entry?.request as KafkaRequest;
    expect(request.type).toBe('kafka');
    expect(request.connection.bootstrapBrokers.join()).not.toContain('kafka-pass');
    expect(entry?.session).toMatchObject({ sent: 1, received: 1 });
    expect(entry?.session?.sample.map((m) => m.label)).toEqual(['orders', 'orders']);
  });

  it('marks base64 record values in the transcript', () => {
    const kafka = useKafkaStore.getState();
    const id = kafka.createConnection({ bootstrapBrokers: ['broker.test:9092'] });
    kafka.updateStatus(id, 'connected');
    kafka.addMessage(id, {
      direction: 'received',
      topic: 'blobs',
      value: 'AAEC',
      valueEncoding: 'base64',
    });
    kafka.updateStatus(id, 'disconnected');

    const [entry] = history();
    expect(entry?.session?.sample.map((m) => m.preview)).toEqual(['[base64] AAEC']);
  });
});

it('links a session to the saved item its tab was opened from', () => {
  stops.push(trackWebSocketSessions());
  const tabId = useRequestStore.getState().openTabWithMode('websocket');
  useRequestStore.getState().renameTab(tabId, ' ');
  useRequestStore.getState().linkTabToSavedRequest(tabId, 'item-1');
  const ws = useWebSocketStore.getState();
  const id = ws.ensureConnectionForTab(tabId, 'wss://echo.test');
  ws.updateConnectionStatus(id, 'connected');
  ws.updateConnectionStatus(id, 'disconnected');
  expect(history()).toMatchObject([
    { originItemId: 'item-1', request: { name: 'WebSocket session' } },
  ]);
});

it('writes an event argument that JSON cannot hold as text', () => {
  const loop: unknown[] = [];
  loop.push(loop);
  expect([jsonText({ a: 1 }), jsonText(undefined), jsonText(1n), jsonText(loop)]).toEqual([
    '{"a":1}',
    '',
    '1',
    '',
  ]);
});
