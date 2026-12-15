import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { kafkaManager } from '@/features/kafka/lib/kafkaManager';
import {
  produceWithVariables,
  resolveKafkaConnectFields,
  resolveKafkaList,
  warnUnresolved,
} from '@/features/kafka/lib/kafkaVariables';
import { useKafkaStore } from '@/features/kafka/store/useKafkaStore';
import type { StreamingVariableScope } from '@/lib/shared/streaming/messageVariables';

const scope: StreamingVariableScope = {
  values: { host: 'broker', env: 'prod', token: 's3cr3t', quote: 'a"b' },
  secretNames: new Set(['token']),
  handleNames: new Set(),
};

describe('kafka {{var}} resolution (#984)', () => {
  let id: string;
  let produce: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    id = useKafkaStore.getState().createConnection();
    produce = vi.spyOn(kafkaManager, 'produce').mockResolvedValue({
      ok: true,
      ack: { topic: 't', partition: 0, offset: '0', timestamp: 0 },
    });
  });

  afterEach(() => {
    useKafkaStore.getState().removeConnection(id);
    vi.restoreAllMocks();
  });

  it('resolves broker / topic lists and reports unresolved names once', () => {
    expect(resolveKafkaList(['{{host}}:9092', '{{missing}}:1', '{{missing}}:2'], scope)).toEqual({
      values: ['broker:9092', '{{missing}}:1', '{{missing}}:2'],
      unresolved: ['missing'],
    });
  });

  it('flags unresolved names on the transcript and ignores an empty list', () => {
    warnUnresolved(id, 'orders', []);
    expect(useKafkaStore.getState().connections[id]!.messages).toHaveLength(0);
    warnUnresolved(id, 'orders', ['missing']);
    expect(useKafkaStore.getState().connections[id]!.messages[0]).toMatchObject({
      direction: 'system',
      topic: 'orders',
      value: 'Unresolved variables sent literally: {{missing}}',
    });
  });

  it('resolves topic, key, value and headers; masks secrets in the transcript copy', async () => {
    await produceWithVariables(
      {
        connectionId: id,
        topic: 'orders.{{env}}',
        key: 'k-{{env}}',
        value: '{"t":"{{token}}","q":"{{quote}}"}',
        headers: { 'x-{{env}}': 'Bearer {{token}}' },
        acks: 1,
      },
      { json: true },
      scope
    );
    expect(produce).toHaveBeenCalledWith({
      connectionId: id,
      topic: 'orders.prod',
      key: 'k-prod',
      value: '{"t":"s3cr3t","q":"a\\"b"}',
      headers: { 'x-prod': 'Bearer s3cr3t' },
      acks: 1,
      display: {
        key: 'k-prod',
        value: '{"t":"••••••","q":"a\\"b"}',
        headers: { 'x-prod': 'Bearer ••••••' },
      },
    });
  });

  it('JSON-escapes a variable inside a JSON-mode key (#1130 review)', async () => {
    await produceWithVariables(
      { connectionId: id, topic: 't', key: '{"k":"{{quote}}"}', value: 'v', acks: 1 },
      { keyJson: true },
      scope
    );
    expect(produce).toHaveBeenCalledWith(expect.objectContaining({ key: '{"k":"a\\"b"}' }));
    expect(JSON.parse(produce.mock.calls[0]![0].key as string)).toEqual({ k: 'a"b' });
  });

  it('passes tombstones through and omits display when no secret was used', async () => {
    await produceWithVariables(
      { connectionId: id, topic: '{{nope}}', value: null, acks: 0 },
      {},
      scope
    );
    expect(produce).toHaveBeenCalledWith({
      connectionId: id,
      topic: '{{nope}}',
      value: null,
      acks: 0,
    });
    expect(useKafkaStore.getState().connections[id]!.messages[0]?.value).toContain('{{nope}}');
  });

  it('resolves the SASL username with the brokers at connect (#890)', () => {
    const auth = {
      securityProtocol: 'SASL_SSL' as const,
      sasl: { mechanism: 'SCRAM-SHA-256' as const, username: '{{env}}-svc', password: '__s__' },
    };
    const out = resolveKafkaConnectFields(
      { bootstrapBrokers: ['{{host}}:9092'], auth },
      { ...scope, values: { ...scope.values } }
    );
    expect(out.connection.bootstrapBrokers).toEqual(['broker:9092']);
    expect(out.connection.auth.sasl).toEqual({
      mechanism: 'SCRAM-SHA-256',
      username: 'prod-svc',
      password: '__s__',
    });
    expect(auth.sasl.username).toBe('{{env}}-svc');
    const missing = resolveKafkaConnectFields(
      { bootstrapBrokers: [], auth: { ...auth, sasl: { ...auth.sasl, username: '{{who}}' } } },
      scope
    );
    expect(missing.unresolved).toEqual(['who']);
  });
});

describe('desktop secret variables in Kafka connect and produce (#890)', () => {
  const handle = { kind: 'handle' as const, id: 'h-pw' };
  const desk: StreamingVariableScope = {
    ...scope,
    handleNames: new Set(['pw']),
    secretVariables: { pw: handle },
  };
  let id: string;
  let produce: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    id = useKafkaStore.getState().createConnection();
    produce = vi.spyOn(kafkaManager, 'produce').mockResolvedValue({
      ok: true,
      ack: { topic: 't', partition: 0, offset: '0', timestamp: 0 },
    });
  });
  afterEach(() => {
    useKafkaStore.getState().removeConnection(id);
    vi.restoreAllMocks();
  });
  const auth = {
    securityProtocol: 'SASL_SSL' as const,
    sasl: { mechanism: 'PLAIN' as const, username: 'u-{{pw}}', password: '__s__' },
  };

  it('keeps desktop secret tokens in brokers / username and returns their SecretRefs', () => {
    const out = resolveKafkaConnectFields(
      { bootstrapBrokers: ['{{pw}}.{{host}}:9092'], auth },
      desk
    );
    expect(out.connection.bootstrapBrokers).toEqual(['{{pw}}.broker:9092']);
    expect(out.connection.auth.sasl).toMatchObject({ username: 'u-{{pw}}' });
    expect(out.secretVariables).toEqual({ pw: handle });
    expect(out.unresolved).toEqual([]);
  });

  it('returns no SecretRefs when no desktop secret is used', () => {
    const out = resolveKafkaConnectFields({ bootstrapBrokers: ['{{host}}:1'], auth }, scope);
    expect(out.secretVariables).toBeUndefined();
  });

  it('refuses a connect field whose value smuggles a desktop secret token', () => {
    const sneaky: StreamingVariableScope = { ...desk, values: { x: '{{pw}}' } };
    const out = resolveKafkaConnectFields({ bootstrapBrokers: ['{{x}}:1'], auth }, sneaky);
    expect(out.refusal).toBeTruthy();
    expect(out.secretVariables).toBeUndefined();
  });

  it('defers secret tokens in topic, key, value and headers to main with JSON flags', async () => {
    await produceWithVariables(
      {
        connectionId: id,
        topic: 't-{{pw}}',
        key: '{"k":"{{pw}}"}',
        value: '{"v":"{{pw}}","e":"{{env}}"}',
        headers: { 'x-{{env}}': 'Bearer {{pw}}' },
        acks: 1,
      },
      { json: true, keyJson: true },
      desk
    );
    expect(produce).toHaveBeenCalledWith(
      expect.objectContaining({
        topic: 't-{{pw}}',
        key: '{"k":"{{pw}}"}',
        value: '{"v":"{{pw}}","e":"prod"}',
        headers: { 'x-prod': 'Bearer {{pw}}' },
        secrets: { secretVariables: { pw: handle }, secretJson: { key: true, value: true } },
      })
    );
    expect(useKafkaStore.getState().connections[id]!.messages).toHaveLength(0);
  });

  it('does not defer a token inside a Base64 value (main decodes it to bytes)', async () => {
    await produceWithVariables(
      { connectionId: id, topic: 't', value: '{{pw}}', valueEncoding: 'base64', acks: 1 },
      {},
      desk
    );
    const sent = produce.mock.calls[0]![0] as Record<string, unknown>;
    expect(sent).not.toHaveProperty('secrets');
  });

  it('refuses a produce whose value smuggles a desktop secret token, without sending', async () => {
    const sneaky: StreamingVariableScope = { ...desk, values: { x: '{{pw}}' } };
    const out = await produceWithVariables(
      { connectionId: id, topic: 'orders', value: '{{x}}', acks: 1 },
      {},
      sneaky
    );
    expect(produce).not.toHaveBeenCalled();
    expect(out.ok ? '' : out.error).toMatch(/^Not sent: /);
    expect(useKafkaStore.getState().connections[id]!.messages[0]).toMatchObject({
      direction: 'system',
      error: expect.stringMatching(/^Not sent: /),
    });
  });
});
