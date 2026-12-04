import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mqttManager } from '@/features/mqtt/lib/mqttManager';
import { MQTT_SECRET_SENTINEL, useMqttStore } from '@/features/mqtt/store/useMqttStore';
import { createFakeEventBridge } from '@/lib/shared/streaming/__tests__/fakeEventBridge';
import { createFakeElectronStore } from '../../../../../tests/helpers/fakeSecretsApi';

type AnyFn = ReturnType<typeof vi.fn>;

function installElectron(describeImpl?: () => Promise<unknown>) {
  const fake = createFakeEventBridge();
  const mqtt = {
    connect: vi.fn(async (_input: unknown) => ({ success: true })) as AnyFn,
    publish: vi.fn(async (_input: unknown) => ({ success: true })) as AnyFn,
    subscribe: vi.fn(async (_input: unknown) => ({ success: true })) as AnyFn,
    request: vi.fn(async (_input: unknown) => ({ success: true })) as AnyFn,
    unsubscribe: vi.fn(async (_input: unknown) => ({ success: true })) as AnyFn,
    disconnect: vi.fn(async () => ({ success: true })),
    cancelRequest: vi.fn(async () => ({ success: true })),
    ...fake.bridge,
    removeListener: () => {},
  };
  const secrets = {
    delete: vi.fn(async (_id: string) => ({ ok: true })),
    describe: vi.fn(describeImpl ?? (async () => ({ ok: true, handle: undefined }))),
  };
  (window as unknown as { electron: unknown }).electron = {
    isElectron: true,
    mqtt,
    secrets,
    store: createFakeElectronStore().api,
    fs: { readFile: vi.fn(async () => ({ success: true, content: '' })) },
  };
  return { mqtt, secrets };
}

function resetStore() {
  useMqttStore.setState({
    connections: {},
    activeConnectionId: null,
    connectionByTabId: {},
    messageFilter: 'all',
    searchQuery: '',
  });
}

function conn() {
  const id = useMqttStore.getState().createConnection();
  return useMqttStore.getState().connections[id]!;
}

const messages = (id: string) => useMqttStore.getState().connections[id]!.messages;

afterEach(() => {
  delete (window as unknown as { electron?: unknown }).electron;
});

describe('mqttManager stale connect attempts', () => {
  beforeEach(resetStore);

  it('reports a credential-resolution failure, using a generic text for non-Errors', async () => {
    installElectron(async () => {
      throw new Error('secret store down');
    });
    const base = conn();
    const result = await mqttManager.connect({ ...base, password: MQTT_SECRET_SENTINEL });
    expect(result).toEqual({ ok: false, error: 'secret store down' });
    expect(useMqttStore.getState().connections[base.id]!.status).toBe('disconnected');
    expect(messages(base.id).at(-1)?.error).toBe('secret store down');
  });

  it('uses the generic credentials message when the resolver throws a non-Error', async () => {
    installElectron(async () => {
      throw 'plain string';
    });
    const base = conn();
    const result = await mqttManager.connect({ ...base, password: MQTT_SECRET_SENTINEL });
    expect(result).toEqual({ ok: false, error: 'Failed to resolve MQTT credentials' });
  });

  it('drops the credential failure of a connect superseded while resolving', async () => {
    const { mqtt } = installElectron(async () => {
      throw new Error('secret store down');
    });
    const base = conn();
    const first = mqttManager.connect({ ...base, password: MQTT_SECRET_SENTINEL });
    const second = mqttManager.connect(base);
    await expect(first).resolves.toEqual({
      ok: false,
      error: 'Connection attempt was superseded.',
    });
    await expect(second).resolves.toEqual({ ok: true });
    expect(mqtt.connect).toHaveBeenCalledTimes(1);
    expect(messages(base.id).some((m) => m.error)).toBe(false);
  });

  it('drops a successfully resolved connect superseded before it reaches main', async () => {
    const { mqtt } = installElectron();
    const base = conn();
    const first = mqttManager.connect(base);
    const second = mqttManager.connect(base);
    await expect(first).resolves.toEqual({
      ok: false,
      error: 'Connection attempt was superseded.',
    });
    await expect(second).resolves.toEqual({ ok: true });
    expect(mqtt.connect).toHaveBeenCalledTimes(1);
  });

  it('drops a connect IPC rejection once a newer attempt owns the connection', async () => {
    const { mqtt } = installElectron();
    const base = conn();
    let rejectFirst: (e: unknown) => void = () => {};
    mqtt.connect.mockImplementationOnce(
      () => new Promise((_res, rej) => (rejectFirst = rej as typeof rejectFirst))
    );
    const first = mqttManager.connect(base);
    await vi.waitFor(() => expect(mqtt.connect).toHaveBeenCalledTimes(1));
    const second = mqttManager.connect(base);
    await vi.waitFor(() => expect(mqtt.connect).toHaveBeenCalledTimes(2));
    rejectFirst(new Error('late'));
    await expect(first).resolves.toEqual({
      ok: false,
      error: 'Connection attempt was superseded.',
    });
    await expect(second).resolves.toEqual({ ok: true });
    expect(messages(base.id).some((m) => m.error === 'late')).toBe(false);
  });
});

describe('mqttManager wrapped IPC rejections', () => {
  beforeEach(resetStore);
  const params = (connectionId: string, topic = 't') => ({
    connectionId,
    requestId: 'r1',
    topic,
    payload: 'p',
    qos: 1 as const,
    retain: false,
    timeoutMs: 1000,
  });

  it('turns non-Error rejections into generic publish, subscribe and unsubscribe failures', async () => {
    const { mqtt } = installElectron();
    const base = conn();
    mqtt.publish.mockRejectedValueOnce('x');
    await expect(
      mqttManager.publish({
        connectionId: base.id,
        topic: 't',
        payload: 'p',
        qos: 0,
        retain: false,
      })
    ).resolves.toEqual({ ok: false, error: 'Publish failed' });
    mqtt.subscribe.mockRejectedValueOnce('x');
    await expect(
      mqttManager.subscribe({ connectionId: base.id, topicFilter: 'a/#', qos: 0 })
    ).resolves.toEqual({ ok: false, error: 'Subscribe failed' });
    mqtt.unsubscribe.mockRejectedValueOnce('x');
    await expect(mqttManager.unsubscribe(base.id, 'a/#')).resolves.toEqual({
      ok: false,
      error: 'Unsubscribe failed',
    });
  });

  it('reports an unsubscribe that fails without detail', async () => {
    const { mqtt } = installElectron();
    const base = conn();
    mqtt.unsubscribe.mockResolvedValueOnce({ success: false });
    await expect(mqttManager.unsubscribe(base.id, 'a/b')).resolves.toEqual({
      ok: false,
      error: 'Unsubscribe failed',
    });
    expect(messages(base.id).at(-1)?.payload).toBe(
      'Unsubscribe from a/b failed: Unsubscribe failed'
    );
  });

  it('surfaces an Error message when unsubscribe rejects', async () => {
    const { mqtt } = installElectron();
    const base = conn();
    mqtt.unsubscribe.mockRejectedValueOnce(new Error('ipc down'));
    await expect(mqttManager.unsubscribe(base.id, 'a/b')).resolves.toEqual({
      ok: false,
      error: 'ipc down',
    });
  });

  it('refuses a request to an empty topic without sending anything', async () => {
    const { mqtt } = installElectron();
    const base = conn();
    const result = await mqttManager.request(params(base.id, ''));
    expect(result).toEqual({ success: false, error: 'Topic must not be empty.' });
    expect(mqtt.request).not.toHaveBeenCalled();
    expect(messages(base.id).at(-1)?.error).toBe('Topic must not be empty.');
  });

  it('refuses a request to a wildcard topic', async () => {
    installElectron();
    const base = conn();
    const result = await mqttManager.request(params(base.id, 'a/+'));
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/wildcard/i);
  });

  it('maps a rejected request IPC to a logged failure, generic for non-Errors', async () => {
    const { mqtt } = installElectron();
    const base = conn();
    mqtt.request.mockRejectedValueOnce(new Error('ipc down'));
    await expect(mqttManager.request(params(base.id))).resolves.toEqual({
      success: false,
      error: 'ipc down',
    });
    expect(messages(base.id).at(-1)?.error).toBe('ipc down');
    mqtt.request.mockRejectedValueOnce('x');
    await expect(mqttManager.request(params(base.id))).resolves.toEqual({
      success: false,
      error: 'Request failed',
    });
  });

  it('refuses publish, subscribe and request when the bridge vanishes after the Electron check', async () => {
    const base = conn();
    const vanishing = () => {
      let reads = 0;
      Object.defineProperty(window, 'electron', {
        configurable: true,
        get: () => (reads++ === 0 ? { isElectron: true } : null),
      });
    };
    vanishing();
    await expect(
      mqttManager.publish({
        connectionId: base.id,
        topic: 't',
        payload: 'p',
        qos: 0,
        retain: false,
      })
    ).resolves.toEqual({ ok: false, error: 'Electron API unavailable.' });
    vanishing();
    await expect(
      mqttManager.subscribe({ connectionId: base.id, topicFilter: 't', qos: 0 })
    ).resolves.toEqual({ ok: false, error: 'Electron API unavailable.' });
    delete (window as unknown as { electron?: unknown }).electron;
  });
});
