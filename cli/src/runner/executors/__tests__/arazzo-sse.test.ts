import type { ArazzoMessageTarget } from '@shared/arazzo/sources';
import { describe, expect, it } from 'vitest';
import { subscribeSse } from '../arazzo-sse';
import type { executeSse } from '../sse';
import type { ExecuteOptions, ExecuteOutcome } from '../types';

const target: ArazzoMessageTarget = {
  kind: 'message',
  source: 'events',
  action: 'receive',
  protocol: 'sse',
  serverUrl: 'http://localhost:8080',
  address: '/events',
  requiresAuth: false,
};
const outcome = (errorMessage?: string): ExecuteOutcome =>
  ({
    status: 200,
    passed: !errorMessage,
    durationMs: 1,
    bodyBytes: 0,
    errorMessage,
  }) as ExecuteOutcome;

describe('Arazzo SSE subscription', () => {
  it('resolves only once the stream is open, then delivers events', async () => {
    let options: ExecuteOptions | undefined;
    let finish: (() => void) | undefined;
    const execute = ((_item, opts) => {
      options = opts;
      return new Promise<ExecuteOutcome>((resolve) => {
        finish = () => resolve(outcome());
        opts.signal?.addEventListener('abort', () => resolve(outcome()));
      });
    }) as typeof executeSse;
    let resolved = false;
    const pending = subscribeSse(target, { allowLocalhost: true }, execute).then((s) => {
      resolved = true;
      return s;
    });
    await new Promise((r) => setTimeout(r, 5));
    expect(resolved).toBe(false);
    expect(options?.sseStreamOnly).toBe(true);
    expect(options?.literal).toBe(true);
    options?.sseOnOpen?.();
    const subscription = await pending;
    options?.sseOnEvent?.({ event: 'order', data: '{"id":1}', timestamp: 0 });
    await expect(
      subscription.next(() => true, 1000, new AbortController().signal)
    ).resolves.toEqual({ headers: { event: 'order' }, payload: { id: 1 } });
    await subscription.close();
    finish?.();
  });

  it('rejects when the stream fails before it opens', async () => {
    const execute = (async () => outcome('SSE upstream returned 503')) as typeof executeSse;
    await expect(subscribeSse(target, { allowLocalhost: true }, execute)).rejects.toThrow(
      'SSE upstream returned 503'
    );
  });

  it('aborts the stream when the run stops before it opens', async () => {
    const controller = new AbortController();
    const execute = ((_item, opts) =>
      new Promise<ExecuteOutcome>((resolve) =>
        opts.signal?.addEventListener('abort', () => resolve(outcome('aborted')))
      )) as typeof executeSse;
    const pending = subscribeSse(target, { allowLocalhost: true }, execute, controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow('aborted');
  });
});
