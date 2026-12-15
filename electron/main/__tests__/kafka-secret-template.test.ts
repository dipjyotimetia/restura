import { describe, expect, it } from 'vitest';
import {
  KafkaConnectTemplateSchema,
  KafkaProduceTemplateSchema,
} from '../ipc/validators/kafka-secret-template';

const ref = { kind: 'handle', id: 'h' } as const;
const connect = (extra: Record<string, unknown>) => ({
  connectionId: 'c',
  clientId: 'restura',
  bootstrapBrokers: ['{{host}}:9092'],
  auth: {
    securityProtocol: 'SASL_SSL',
    sasl: { mechanism: 'PLAIN', username: '{{user}}', password: 'pw' },
  },
  ...extra,
});
const produce = (record: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  connectionId: 'c',
  acks: 1,
  record: { topic: 'orders', value: { encoding: 'utf8', data: 'v' }, ...record },
  ...extra,
});

describe('Kafka secret-variable templates (#890)', () => {
  it('accepts tokens of named secret variables and returns the templates intact', () => {
    const out = KafkaConnectTemplateSchema.parse(
      connect({ secretVariables: { host: ref, user: ref } })
    );
    expect(out.bootstrapBrokers).toEqual(['{{host}}:9092']);
    expect(out.auth).toMatchObject({ sasl: { username: '{{user}}' } });
  });

  it('still rejects a template without secret variables, or a token not among them', () => {
    expect(KafkaConnectTemplateSchema.safeParse(connect({})).success).toBe(false);
    const other = KafkaConnectTemplateSchema.safeParse(connect({ secretVariables: { user: ref } }));
    expect(other.success).toBe(false);
    expect(other.error?.issues[0]?.path).toEqual(['bootstrapBrokers', 0]);
  });

  it('still applies the strict rules around a token', () => {
    const bad = connect({
      bootstrapBrokers: ['{{host}}'],
      secretVariables: { host: ref, user: ref },
    });
    expect(KafkaConnectTemplateSchema.safeParse(bad).success).toBe(false);
  });

  it('templates topic, UTF-8 key / value and headers of a produce, not Base64 data', () => {
    const vars = { secretVariables: { t: ref }, secretJson: { value: true } };
    const out = KafkaProduceTemplateSchema.parse(
      produce(
        {
          topic: 'orders-{{t}}',
          key: { encoding: 'utf8', data: '{{t}}' },
          headers: [
            { key: { encoding: 'utf8', data: 'h' }, value: { encoding: 'utf8', data: '{{t}}' } },
          ],
        },
        vars
      )
    );
    expect(out.record.topic).toBe('orders-{{t}}');
    expect(out.secretJson).toEqual({ value: true });
    const base64 = produce({ value: { encoding: 'base64', data: '{{t}}' } }, vars);
    expect(KafkaProduceTemplateSchema.safeParse(base64).success).toBe(false);
  });

  it('passes a produce without secret variables through the strict schema unchanged', () => {
    expect(KafkaProduceTemplateSchema.parse(produce({})).record.topic).toBe('orders');
    expect(KafkaProduceTemplateSchema.safeParse(produce({ topic: 'bad topic' })).success).toBe(
      false
    );
  });
});
