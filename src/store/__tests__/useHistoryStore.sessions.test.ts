import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  HistoryItem,
  HistorySession,
  HttpRequest,
  KafkaRequest,
  WebSocketRequest,
} from '@/types';
import {
  createSessionRecorder,
  HISTORY_SESSION_LIMITS,
  toHistorySession,
} from '../lib/historySession';
import { useEnvironmentStore } from '../useEnvironmentStore';
import { useHistoryStore } from '../useHistoryStore';
import { useSettingsStore } from '../useSettingsStore';

const ws = (overrides: Partial<WebSocketRequest> = {}): WebSocketRequest => ({
  id: `ws-${Math.random().toString(36).slice(2)}`,
  name: 'Socket',
  type: 'websocket',
  url: 'wss://echo.test/live',
  protocols: [],
  headers: [],
  message: { body: '', format: 'text' },
  templates: [],
  ...overrides,
});

const kafka: KafkaRequest = {
  id: 'k1',
  name: 'Orders',
  type: 'kafka',
  connection: {
    bootstrapBrokers: ['broker.test:9092'],
    clientId: 'restura',
    securityProtocol: 'PLAINTEXT',
    acks: -1,
    compression: 'none',
    idempotent: false,
  },
  produce: {
    topic: 'orders',
    key: '',
    keyEncoding: 'utf8',
    value: '',
    valueEncoding: 'utf8',
    headers: [],
  },
  consume: { groupId: 'g', topics: ['orders'], mode: 'latest' },
};

const session = (overrides: Partial<HistorySession> = {}): HistorySession => ({
  startedAt: 1_000,
  endedAt: 2_000,
  sent: 1,
  received: 1,
  sample: [
    { direction: 'sent', preview: 'ping', timestamp: 1_100 },
    { direction: 'received', preview: 'pong', timestamp: 1_200 },
  ],
  omitted: 0,
  ...overrides,
});

const defaultSettings = { ...useSettingsStore.getState().settings };

beforeEach(() => {
  useHistoryStore.setState({ history: [], favorites: [], pageSize: 20 });
  useSettingsStore.setState({ settings: { ...defaultSettings } });
});
afterEach(() => useSettingsStore.setState({ settings: { ...defaultSettings } }));

describe('session recorder bounds (#904)', () => {
  it('keeps full counts but only the first and last messages, clipped', () => {
    const recorder = createSessionRecorder(10);
    for (let i = 0; i < 25; i++) {
      recorder.push({ direction: i < 5 ? 'sent' : 'received', payload: `${i}`.padEnd(2_000, '.') });
    }
    const s = recorder.finish(20);
    expect(s).toMatchObject({ startedAt: 10, endedAt: 20, sent: 5, received: 20, omitted: 15 });
    expect(s.sample.map((m) => Number.parseInt(m.preview, 10))).toEqual([
      0, 1, 2, 3, 4, 20, 21, 22, 23, 24,
    ]);
    for (const m of s.sample) {
      expect(m.preview.length).toBeLessThanOrEqual(HISTORY_SESSION_LIMITS.previewChars + 1);
      expect(m.truncated).toBe(true);
    }
  });

  it('treats a payload that is not text as empty', () => {
    const recorder = createSessionRecorder(1);
    recorder.push({ direction: 'received', payload: undefined as unknown as string, timestamp: 2 });
    expect(recorder.finish(3).sample).toEqual([
      { direction: 'received', preview: '', timestamp: 2 },
    ]);
  });

  it('an empty session has an empty sample', () => {
    expect(createSessionRecorder(5).finish(4)).toEqual({
      startedAt: 5,
      endedAt: 5,
      sent: 0,
      received: 0,
      sample: [],
      omitted: 0,
    });
  });
});

describe('history: streaming-session entries (#904)', () => {
  it('stores a session entry with its summary and the connection snapshot', () => {
    useHistoryStore.getState().addHistoryItem(ws(), undefined, undefined, session());
    const [entry] = useHistoryStore.getState().history;
    expect(entry?.request.type).toBe('websocket');
    expect(entry?.session).toEqual(session());
  });

  it('redacts handshake credentials (headers, URL, inline auth) but keeps {{var}} references', () => {
    useHistoryStore.getState().addHistoryItem(
      ws({
        url: 'wss://user:ws-pass@echo.test/live?api_key=query-secret',
        headers: [
          { id: 'h1', key: 'Authorization', value: 'Bearer header-secret', enabled: true },
          { id: 'h2', key: 'X-Api-Key', value: '{{apiKey}}', enabled: true },
        ],
        auth: { type: 'bearer', bearer: { token: 'auth-block-secret' } },
      }),
      undefined,
      undefined,
      session()
    );
    const json = JSON.stringify(useHistoryStore.getState().history);
    for (const leaked of ['ws-pass', 'query-secret', 'header-secret', 'auth-block-secret']) {
      expect(json).not.toContain(leaked);
    }
    expect(json).toContain('{{apiKey}}');
  });

  it('masks resolved secret-variable values in the transcript sample', () => {
    const env = useEnvironmentStore.getState();
    const envId = 'env-history-sessions';
    env.addEnvironment({
      id: envId,
      name: 'Prod',
      variables: [
        { id: 'v1', key: 'token', value: 'tok-very-secret-123', enabled: true, secret: true },
      ],
    });
    env.setActiveEnvironment(envId);
    try {
      useHistoryStore.getState().addHistoryItem(
        ws(),
        undefined,
        undefined,
        session({
          sample: [{ direction: 'sent', preview: 'auth tok-very-secret-123', timestamp: 1 }],
        })
      );
      const json = JSON.stringify(useHistoryStore.getState().history);
      expect(json).not.toContain('tok-very-secret-123');
      expect(json).toContain('[REDACTED]');
    } finally {
      env.setActiveEnvironment(null);
      env.removeEnvironment(envId);
    }
  });

  it('session entries count toward the total cap and stay out of the HTTP / gRPC views', () => {
    useSettingsStore.setState({ settings: { ...defaultSettings, maxHistoryItems: 2 } });
    const http: HttpRequest = {
      id: 'h',
      name: 'h',
      type: 'http',
      method: 'GET',
      url: 'https://a.test',
      headers: [],
      params: [],
      body: { type: 'none' },
      auth: { type: 'none' },
    };
    const store = useHistoryStore.getState();
    store.addHistoryItem(http);
    store.addHistoryItem(ws(), undefined, undefined, session());
    store.addHistoryItem(kafka, undefined, undefined, session());
    const { history } = useHistoryStore.getState();
    expect(history.map((h) => h.request.type)).toEqual(['kafka', 'websocket']);
    expect(useHistoryStore.getState().getHttpHistory()).toEqual([]);
    expect(useHistoryStore.getState().getGrpcHistory()).toEqual([]);
    expect(useHistoryStore.getState().getRecentGrpcMethods()).toEqual([]);
  });

  it('drops a malformed session summary instead of storing it', () => {
    useHistoryStore
      .getState()
      .addHistoryItem(ws(), undefined, undefined, { sent: -1 } as unknown as HistorySession);
    expect(useHistoryStore.getState().history[0]).not.toHaveProperty('session');
  });
});

describe('history load: tolerant of the widened entry (#904)', () => {
  it('normalises a stored session on load and rewrites once', async () => {
    const oversized = session({
      sent: 30,
      received: 0,
      sample: Array.from({ length: 30 }, (_, i) => ({
        direction: 'sent' as const,
        preview: `${i}:${'y'.repeat(5_000)}`,
        timestamp: i,
      })),
      omitted: 0,
    });
    const row = {
      state: {
        history: [
          { id: 'ok', timestamp: 3, request: ws(), session: session() },
          { id: 'big', timestamp: 2, request: kafka, session: oversized },
          { id: 'bad', timestamp: 1, request: ws(), session: { sample: 'nope' } },
        ] as unknown as HistoryItem[],
        favorites: [],
      },
      version: useHistoryStore.persist.getOptions().version,
    };
    const saved = new Map<string, unknown>([['history-storage', row]]);
    const setItem = vi.fn((name: string, value: unknown) => {
      saved.set(name, value);
    });
    const original = useHistoryStore.persist.getOptions().storage;
    useHistoryStore.persist.setOptions({
      storage: {
        getItem: (name) => structuredClone(saved.get(name)) as never,
        setItem,
        removeItem: (name) => {
          saved.delete(name);
        },
      },
    });
    try {
      await useHistoryStore.persist.rehydrate();
      const [ok, big, bad] = useHistoryStore.getState().history;
      expect(ok?.session).toEqual(session());
      expect(big?.request.type).toBe('kafka');
      expect(big?.session?.sample).toHaveLength(
        HISTORY_SESSION_LIMITS.head + HISTORY_SESSION_LIMITS.tail
      );
      expect(big?.session?.omitted).toBe(20);
      for (const m of big?.session?.sample ?? []) {
        expect(m.preview.length).toBeLessThanOrEqual(HISTORY_SESSION_LIMITS.previewChars + 1);
      }
      expect(bad?.request.type).toBe('websocket');
      expect(bad).not.toHaveProperty('session');
      expect(setItem).toHaveBeenCalledTimes(1);

      setItem.mockClear();
      await useHistoryStore.persist.rehydrate();
      expect(setItem).not.toHaveBeenCalled();
    } finally {
      useHistoryStore.persist.setOptions({ storage: original });
    }
  });

  it('toHistorySession returns a valid stored session unchanged', () => {
    const s = session();
    expect(toHistorySession(s)).toBe(s);
    expect(toHistorySession(null)).toBeUndefined();
    expect(toHistorySession({ ...s, endedAt: 'x' })).toBeUndefined();
    expect(toHistorySession({ ...s, sample: 'nope' })).toBeUndefined();
    expect(toHistorySession({ ...s, omitted: -1 })).toBeUndefined();
  });

  it('toHistorySession drops malformed sample rows and caps an oversized sample', () => {
    const good = (i: number) => ({ direction: 'sent', preview: `m${i}`, timestamp: i });
    const rebuilt = toHistorySession({
      ...session(),
      sent: 12,
      received: 0,
      sample: [
        null,
        { direction: 'sideways', preview: 'x' },
        { direction: 'received', preview: 42 },
        { direction: 'received', preview: 'no time', label: 'topic' },
        good(4),
        ...Array.from({ length: 6 }, (_, i) => good(i + 5)),
        good(11),
      ],
    });
    // First five rows (three malformed) and the last five are kept: a stored
    // row is never trusted wholesale.
    expect(rebuilt?.sample.map((m) => m.preview)).toEqual([
      'no time',
      'm4',
      'm7',
      'm8',
      'm9',
      'm10',
      'm11',
    ]);
    expect(rebuilt?.sample[0]).toMatchObject({ label: 'topic', timestamp: 0 });
    expect(rebuilt?.omitted).toBe(5);
  });
});
