import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mqttManager } from '@/features/mqtt/lib/mqttManager';
import {
  connectMqttWithVariables,
  resolveMqttConnect,
  resolveMqttText,
} from '@/features/mqtt/lib/mqttVariables';
import { useMqttStore } from '@/features/mqtt/store/useMqttStore';
import type { StreamingVariableScope } from '@/lib/shared/streaming/messageVariables';

const scope: StreamingVariableScope = {
  values: { host: 'broker.local' },
  secretNames: new Set(),
  handleNames: new Set(),
};

describe('resolveMqttText (#984)', () => {
  let id: string;
  beforeEach(() => {
    id = useMqttStore.getState().createConnection();
  });
  afterEach(() => useMqttStore.getState().removeConnection(id));

  it('resolves the broker URL without touching the transcript', () => {
    expect(resolveMqttText(id, 'mqtt://{{host}}:1883', scope)).toBe('mqtt://broker.local:1883');
    expect(useMqttStore.getState().connections[id]!.messages).toHaveLength(0);
  });

  it('sends unresolved tokens literally and flags them', () => {
    expect(resolveMqttText(id, 'devices/{{site}}/#', scope)).toBe('devices/{{site}}/#');
    expect(useMqttStore.getState().connections[id]!.messages[0]).toMatchObject({
      direction: 'system',
      payload: 'Unresolved variables sent literally: {{site}}',
    });
  });
});

describe('resolveMqttConnect (#890)', () => {
  let id: string;
  beforeEach(() => {
    id = useMqttStore.getState().createConnection();
  });
  afterEach(() => useMqttStore.getState().removeConnection(id));

  it('resolves the broker URL, username, client id and last will for this connect only', () => {
    const vars: StreamingVariableScope = {
      ...scope,
      values: { host: 'broker.local', user: 'alice', dev: 'd7' },
    };
    const stored = {
      ...useMqttStore.getState().connections[id]!,
      brokerUrl: 'mqtt://{{host}}:1883',
      username: '{{user}}',
      clientId: 'client-{{dev}}',
      lwt: {
        topic: 'devices/{{dev}}/status',
        payload: '{{dev}} offline',
        qos: 1 as const,
        retain: true,
      },
    };
    const resolved = resolveMqttConnect(stored, vars).connection;
    expect(resolved).toMatchObject({
      brokerUrl: 'mqtt://broker.local:1883',
      username: 'alice',
      clientId: 'client-d7',
      lwt: { topic: 'devices/d7/status', payload: 'd7 offline', qos: 1, retain: true },
    });
    expect(stored.username).toBe('{{user}}');
    expect(useMqttStore.getState().connections[id]!.messages).toHaveLength(0);
  });

  it('flags every unresolved connect field in one warning', () => {
    const stored = {
      ...useMqttStore.getState().connections[id]!,
      username: '{{who}}',
      clientId: '{{cid}}',
    };
    resolveMqttConnect(stored, scope);
    const messages = useMqttStore.getState().connections[id]!.messages;
    expect(messages).toHaveLength(1);
    expect(messages[0]!.payload).toBe('Unresolved variables sent literally: {{cid}}, {{who}}');
  });
});

describe('desktop secret variables in MQTT connect fields (#890)', () => {
  const handle = { kind: 'handle' as const, id: 'h-host' };
  const desk: StreamingVariableScope = {
    ...scope,
    handleNames: new Set(['secretHost']),
    secretVariables: { secretHost: handle },
  };
  let id: string;
  let connect: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    id = useMqttStore.getState().createConnection();
    connect = vi.spyOn(mqttManager, 'connect').mockResolvedValue({ ok: true });
  });
  afterEach(() => {
    useMqttStore.getState().removeConnection(id);
    vi.restoreAllMocks();
  });
  const stored = (patch: Record<string, unknown>) => ({
    ...useMqttStore.getState().connections[id]!,
    ...patch,
  });

  it('keeps the token for main and connects with its SecretRef', async () => {
    const conn = stored({ brokerUrl: 'mqtt://{{secretHost}}:1883', username: '{{host}}' });
    expect(resolveMqttConnect(conn, desk)).toMatchObject({
      connection: { brokerUrl: 'mqtt://{{secretHost}}:1883', username: 'broker.local' },
      secretVariables: { secretHost: handle },
    });
    await connectMqttWithVariables(conn, desk);
    expect(connect).toHaveBeenCalledWith(
      expect.objectContaining({ brokerUrl: 'mqtt://{{secretHost}}:1883' }),
      { secretHost: handle }
    );
    expect(useMqttStore.getState().connections[id]!.messages).toHaveLength(0);
  });

  it('connects without SecretRefs when no desktop secret is used', async () => {
    const conn = stored({ brokerUrl: 'mqtt://{{host}}:1883' });
    await connectMqttWithVariables(conn, desk);
    expect(connect).toHaveBeenCalledWith(
      expect.objectContaining({ brokerUrl: 'mqtt://broker.local:1883' })
    );
    expect(connect.mock.calls[0]).toHaveLength(1);
  });

  it('refuses a value that smuggles a desktop secret token, without dialling', async () => {
    const sneaky: StreamingVariableScope = { ...desk, values: { x: '{{secretHost}}' } };
    await connectMqttWithVariables(stored({ clientId: '{{x}}' }), sneaky);
    expect(connect).not.toHaveBeenCalled();
    expect(useMqttStore.getState().connections[id]!.messages[0]).toMatchObject({
      direction: 'system',
      error: expect.stringMatching(/^Not connected: /),
    });
  });
});
