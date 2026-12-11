import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveMqttConnectFields, resolveMqttText } from '@/features/mqtt/lib/mqttVariables';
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

describe('resolveMqttConnectFields (#890)', () => {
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
    const resolved = resolveMqttConnectFields(stored, vars);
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
    resolveMqttConnectFields(stored, scope);
    const messages = useMqttStore.getState().connections[id]!.messages;
    expect(messages).toHaveLength(1);
    expect(messages[0]!.payload).toBe('Unresolved variables sent literally: {{cid}}, {{who}}');
  });
});
