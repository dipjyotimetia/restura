import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mqttManager, mqttSecretKey } from '@/features/mqtt/lib/mqttManager';
import { useMqttStore } from '@/features/mqtt/store/useMqttStore';
import { brokerSecretHandleId } from '@/lib/shared/broker-secrets';
import { createFakeEventBridge } from '@/lib/shared/streaming/__tests__/fakeEventBridge';
import { createFakeElectronStore } from '../../../../../tests/helpers/fakeSecretsApi';

type AnyFn = ReturnType<typeof vi.fn>;

function installElectronMock() {
  const fake = createFakeEventBridge();
  const mqtt = {
    connect: vi.fn(async (_input: unknown) => ({ success: true })) as AnyFn,
    publish: vi.fn(async (_input: unknown) => ({ success: true })) as AnyFn,
    subscribe: vi.fn(async (_input: unknown) => ({ success: true })) as AnyFn,
    request: vi.fn(async (_input: unknown) => ({ success: true })) as AnyFn,
    unsubscribe: vi.fn(async () => ({ success: true })),
    disconnect: vi.fn(async () => ({ success: true })),
    ...fake.bridge,
    removeListener: () => {},
  };
  const secrets = {
    delete: vi.fn(async (_id: string) => ({ ok: true })),
    describe: vi.fn(async () => ({ ok: true, handle: undefined })),
  };
  (window as unknown as { electron: unknown }).electron = {
    isElectron: true,
    mqtt,
    secrets,
    store: createFakeElectronStore().api,
    fs: { readFile: vi.fn(async () => ({ success: true, content: '' })) },
  };
  return { mqtt, secrets, emit: fake.emit, handlerCount: fake.listenerCount };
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

const lastMessage = (id: string) => {
  const msgs = useMqttStore.getState().connections[id]!.messages;
  return msgs[msgs.length - 1]!;
};

afterEach(() => {
  delete (window as unknown as { electron?: unknown }).electron;
});

describe('mqttManager connect attempts (T-1)', () => {
  beforeEach(() => resetStore());

  it('ignores a stale connect failure that lands after a newer connect started', async () => {
    const { mqtt, handlerCount } = installElectronMock();
    const id = useMqttStore.getState().createConnection();

    let failFirst: (v: { success: false; error: string }) => void = () => {};
    mqtt.connect.mockImplementationOnce(
      () => new Promise((resolve) => (failFirst = resolve as typeof failFirst))
    );
    const first = mqttManager.connect(useMqttStore.getState().connections[id]!);
    await vi.waitFor(() => expect(mqtt.connect).toHaveBeenCalledTimes(1));

    // Second attempt (e.g. Disconnect then Connect) is still in flight.
    let resolveSecond: (v: { success: true }) => void = () => {};
    mqtt.connect.mockImplementationOnce(
      () => new Promise((resolve) => (resolveSecond = resolve as typeof resolveSecond))
    );
    const second = mqttManager.connect(useMqttStore.getState().connections[id]!);
    await vi.waitFor(() => expect(mqtt.connect).toHaveBeenCalledTimes(2));

    failFirst({ success: false, error: 'boom' });
    await expect(first).resolves.toMatchObject({ ok: false });

    const conn = useMqttStore.getState().connections[id]!;
    expect(conn.status).toBe('connecting');
    expect(conn.messages.some((m) => m.error === 'boom')).toBe(false);
    expect(handlerCount(`mqtt:message:${id}`)).toBe(1);

    resolveSecond({ success: true });
    await expect(second).resolves.toEqual({ ok: true });
    expect(handlerCount(`mqtt:message:${id}`)).toBe(1);
  });
});

describe('mqttManager IPC rejections and topic validation (T-2)', () => {
  beforeEach(() => resetStore());

  it('maps a rejected publish to an error row instead of throwing', async () => {
    const { mqtt } = installElectronMock();
    const id = useMqttStore.getState().createConnection();
    mqtt.publish.mockRejectedValueOnce(new Error('ipc down'));

    const res = await mqttManager.publish({
      connectionId: id,
      topic: 'a/b',
      payload: 'x',
      qos: 0,
      retain: false,
    });

    expect(res).toEqual({ ok: false, error: 'ipc down' });
    expect(lastMessage(id).error).toBe('ipc down');
  });

  it('marks the subscription as error when subscribe rejects', async () => {
    const { mqtt } = installElectronMock();
    const id = useMqttStore.getState().createConnection();
    mqtt.subscribe.mockRejectedValueOnce(new Error('ipc down'));

    const res = await mqttManager.subscribe({ connectionId: id, topicFilter: 'a/#', qos: 0 });

    expect(res).toEqual({ ok: false, error: 'ipc down' });
    const sub = useMqttStore
      .getState()
      .connections[id]!.subscriptions.find((s) => s.topicFilter === 'a/#');
    expect(sub?.status).toBe('error');
  });

  it('maps a rejected request to a failed result', async () => {
    const { mqtt } = installElectronMock();
    const id = useMqttStore.getState().createConnection();
    mqtt.request.mockRejectedValueOnce(new Error('ipc down'));

    const res = await mqttManager.request({
      connectionId: id,
      requestId: 'r1',
      topic: 'a/b',
      payload: 'x',
      qos: 0,
      retain: false,
      timeoutMs: 100,
    });

    expect(res).toMatchObject({ success: false, error: 'ipc down' });
  });

  it('refuses wildcard publish topics without calling main', async () => {
    const { mqtt } = installElectronMock();
    const id = useMqttStore.getState().createConnection();

    const res = await mqttManager.publish({
      connectionId: id,
      topic: 'a/+/b',
      payload: 'x',
      qos: 0,
      retain: false,
    });

    expect(res.ok).toBe(false);
    expect(mqtt.publish).not.toHaveBeenCalled();
    expect(lastMessage(id).error).toMatch(/wildcard/i);
  });

  it("refuses a '#' that is not the last level of a filter without calling main", async () => {
    const { mqtt } = installElectronMock();
    const id = useMqttStore.getState().createConnection();

    const res = await mqttManager.subscribe({ connectionId: id, topicFilter: 'a/#/b', qos: 0 });

    expect(res.ok).toBe(false);
    expect(mqtt.subscribe).not.toHaveBeenCalled();
    expect(useMqttStore.getState().connections[id]!.subscriptions).toHaveLength(0);
  });
});

describe('MQTT broker secret lifetime (T-6)', () => {
  beforeEach(() => resetStore());

  it('deletes every credential handle when the connection is removed', () => {
    const { secrets } = installElectronMock();
    const id = useMqttStore.getState().createConnection();

    useMqttStore.getState().removeConnection(id);

    const deleted = secrets.delete.mock.calls.map((c) => c[0]);
    for (const field of ['password', 'tls-passphrase', 'auth-data'] as const) {
      expect(deleted).toContain(brokerSecretHandleId(mqttSecretKey(id, field)));
    }
  });

  it('deletes every credential handle when the tab is cleaned up', () => {
    const { secrets } = installElectronMock();
    const id = useMqttStore.getState().ensureConnectionForTab('tab-1');

    useMqttStore.getState().cleanupConnectionForTab('tab-1');

    expect(secrets.delete).toHaveBeenCalledTimes(3);
    expect(useMqttStore.getState().connections[id]).toBeUndefined();
  });
});
