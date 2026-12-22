import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { subscribeKafka } from '../executors/arazzo-kafka';

const stream = Object.assign(new EventEmitter(), { close: vi.fn(async () => {}) });

vi.mock('@platformatic/kafka', () => ({
  Consumer: class {
    listOffsets = async () => new Map([['orders', [0n]]]);
    consume = async () => stream;
    close = async () => {};
  },
  MessagesStreamModes: { MANUAL: 'manual' },
  stringDeserializers: {},
}));

describe('subscribeKafka', () => {
  it('fails a pending receive when the topic is deleted, instead of waiting for the timeout', async () => {
    const subscription = await subscribeKafka(
      {
        kind: 'message',
        source: 'events',
        action: 'receive',
        protocol: 'kafka',
        serverUrl: 'kafka://127.0.0.1:9092',
        address: 'orders',
        requiresAuth: false,
      },
      { allowLocalhost: true }
    );
    const received = subscription.next(() => true, 60_000, new AbortController().signal);
    stream.emit('topicDeleted', 'orders');
    await expect(received).rejects.toThrow('Topic "orders" no longer exists on the broker.');
  });
});
