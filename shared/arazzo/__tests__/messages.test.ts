import { describe, expect, it, vi } from 'vitest';
import {
  type ArazzoSubscription,
  armSubscription,
  createBufferedSubscription,
  decodeMessagePayload,
  encodeMessagePayload,
  readCorrelation,
} from '../messages';

const live = () => new AbortController().signal;

describe('decodeMessagePayload', () => {
  it('maps null and undefined to null', () => {
    expect(decodeMessagePayload(null)).toBeNull();
    expect(decodeMessagePayload(undefined)).toBeNull();
  });

  it('parses JSON text and bytes', () => {
    expect(decodeMessagePayload(' {"a":1} ')).toEqual({ a: 1 });
    expect(decodeMessagePayload(new TextEncoder().encode('[1,2]'))).toEqual([1, 2]);
  });

  it('keeps blank and non-JSON text as the original string', () => {
    expect(decodeMessagePayload('   ')).toBe('   ');
    expect(decodeMessagePayload(new TextEncoder().encode('hello'))).toBe('hello');
  });
});

describe('encodeMessagePayload', () => {
  it('keeps strings and JSON-encodes everything else', () => {
    expect(encodeMessagePayload('raw')).toBe('raw');
    expect(encodeMessagePayload({ a: 1 })).toBe('{"a":1}');
    expect(encodeMessagePayload(undefined)).toBe('null');
  });
});

describe('createBufferedSubscription', () => {
  it('resolves a waiter when a matching message is pushed later', async () => {
    const buffered = createBufferedSubscription(() => undefined);
    const pending = buffered.subscription.next((m) => m.payload === 2, 1000, live());
    buffered.push({ headers: {}, payload: 1 });
    buffered.push({ headers: {}, payload: 2 });
    await expect(pending).resolves.toEqual({ headers: {}, payload: 2 });
    // The unmatched message stays buffered for the next waiter.
    await expect(buffered.subscription.next(() => true, 10, live())).resolves.toEqual({
      headers: {},
      payload: 1,
    });
  });

  it('rejects pending and future waiters once the consumer fails', async () => {
    const buffered = createBufferedSubscription(() => undefined);
    const pending = buffered.subscription.next(() => false, 1000, live());
    buffered.fail(new Error('broker gone'));
    await expect(pending).rejects.toThrow('broker gone');
    await expect(buffered.subscription.next(() => false, 1000, live())).rejects.toThrow(
      'broker gone'
    );
  });

  it('still delivers a buffered match after a failure', async () => {
    const buffered = createBufferedSubscription(() => undefined);
    buffered.push({ headers: {}, payload: 'kept' });
    buffered.fail(new Error('later failure'));
    await expect(buffered.subscription.next(() => true, 10, live())).resolves.toMatchObject({
      payload: 'kept',
    });
  });

  it('rejects immediately on an already aborted signal, with its reason or a default', async () => {
    const buffered = createBufferedSubscription(() => undefined);
    const withReason = new AbortController();
    withReason.abort(new Error('custom stop'));
    await expect(buffered.subscription.next(() => true, 10, withReason.signal)).rejects.toThrow(
      'custom stop'
    );
    const plain = new AbortController();
    plain.abort('not an error');
    await expect(buffered.subscription.next(() => true, 10, plain.signal)).rejects.toThrow(
      'Stopped.'
    );
  });

  it('rejects a waiter when its signal aborts while waiting', async () => {
    const buffered = createBufferedSubscription(() => undefined);
    const controller = new AbortController();
    const pending = buffered.subscription.next(() => true, 1000, controller.signal);
    controller.abort(new Error('halt'));
    await expect(pending).rejects.toThrow('halt');
  });

  it('times out with fake timers', async () => {
    vi.useFakeTimers();
    try {
      const buffered = createBufferedSubscription(() => undefined);
      const pending = buffered.subscription.next(() => true, 50, live());
      const assertion = expect(pending).rejects.toThrow(
        'No matching message arrived within 50 ms.'
      );
      await vi.advanceTimersByTimeAsync(50);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes once, drops the buffer and ignores pushes after close', async () => {
    const onClose = vi.fn();
    const buffered = createBufferedSubscription(onClose);
    buffered.push({ headers: {}, payload: 1 });
    await buffered.subscription.close();
    await buffered.subscription.close();
    expect(onClose).toHaveBeenCalledTimes(1);
    buffered.push({ headers: {}, payload: 2 });
    await expect(buffered.subscription.next(() => true, 5, live())).rejects.toThrow(
      'No matching message'
    );
  });
});

describe('readCorrelation', () => {
  const message = { headers: { 'X-Request-Id': 'r-1' }, payload: { order: { id: 7 } } };

  it('reads a header case-insensitively', () => {
    expect(readCorrelation(message, '$message.header#/x-request-id')).toBe('r-1');
    expect(readCorrelation(message, '$message.header#/missing')).toBeUndefined();
  });

  it('evaluates other locations as runtime expressions over the message', () => {
    expect(readCorrelation(message, '$message.payload#/order/id')).toBe(7);
  });
});

describe('armSubscription', () => {
  const fakeSubscription = (): ArazzoSubscription & { close: ReturnType<typeof vi.fn> } => ({
    next: () => new Promise(() => {}),
    close: vi.fn(async () => undefined),
  });

  it('resolves with the opened subscription', async () => {
    const subscription = fakeSubscription();
    await expect(armSubscription(Promise.resolve(subscription), live())).resolves.toBe(
      subscription
    );
    expect(subscription.close).not.toHaveBeenCalled();
  });

  it('rejects with the open error', async () => {
    await expect(armSubscription(Promise.reject(new Error('no broker')), live())).rejects.toThrow(
      'no broker'
    );
  });

  it('rejects at once on an aborted signal and closes the subscription when it opens', async () => {
    const subscription = fakeSubscription();
    const controller = new AbortController();
    controller.abort('plain reason');
    await expect(armSubscription(Promise.resolve(subscription), controller.signal)).rejects.toThrow(
      'Stopped.'
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(subscription.close).toHaveBeenCalledTimes(1);
  });

  it('swallows an open failure after an abort', async () => {
    const controller = new AbortController();
    let fail: ((error: Error) => void) | undefined;
    const pending = new Promise<ArazzoSubscription>((_resolve, reject) => {
      fail = reject;
    });
    const armed = armSubscription(pending, controller.signal);
    controller.abort(new Error('stop now'));
    await expect(armed).rejects.toThrow('stop now');
    fail?.(new Error('late failure'));
    await expect(pending).rejects.toThrow('late failure');
  });
});
