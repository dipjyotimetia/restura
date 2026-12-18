/**
 * In-process message bus with the same send/subscribe shape as the broker
 * adapters. Used by tests (and fixtures) to run message steps without a broker:
 * a send delivers to every open subscription on the same protocol and address.
 */
import {
  type ArazzoMessage,
  type BufferedSubscription,
  createBufferedSubscription,
} from './messages';
import type { ArazzoMessageTarget } from './sources';

export interface InMemoryMessageBus {
  send(target: ArazzoMessageTarget, message: ArazzoMessage, signal?: AbortSignal): Promise<void>;
  subscribe(
    target: ArazzoMessageTarget,
    signal?: AbortSignal
  ): Promise<BufferedSubscription['subscription']>;
  /** Publishes as an external producer would (e.g. a fixture service). */
  publish(protocol: string, address: string, message: ArazzoMessage): void;
  /** Every message sent through the bus, in order. */
  readonly sent: Array<{ protocol: string; address: string; message: ArazzoMessage }>;
}

export function createInMemoryMessageBus(): InMemoryMessageBus {
  const subscribers = new Map<string, Set<BufferedSubscription>>();
  const sent: InMemoryMessageBus['sent'] = [];
  const key = (protocol: string, address: string) => `${protocol}:${address}`;
  const publish = (protocol: string, address: string, message: ArazzoMessage) => {
    sent.push({ protocol, address, message });
    for (const subscriber of subscribers.get(key(protocol, address)) ?? [])
      subscriber.push(message);
  };
  return {
    sent,
    publish,
    async send(target, message) {
      publish(target.protocol, target.address, message);
    },
    async subscribe(target) {
      const id = key(target.protocol, target.address);
      const entry = createBufferedSubscription(() => {
        subscribers.get(id)?.delete(entry);
      });
      const set = subscribers.get(id) ?? new Set<BufferedSubscription>();
      set.add(entry);
      subscribers.set(id, set);
      return entry.subscription;
    },
  };
}
