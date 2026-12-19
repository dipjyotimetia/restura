import {
  type ArazzoSubscription,
  createBufferedSubscription,
  decodeMessagePayload,
} from '@shared/arazzo/messages';
import type { ArazzoMessageTarget } from '@shared/arazzo/sources';
import type { LoadedRequestOf } from '../collectionLoader';
import { executeSse } from './sse';
import type { ExecuteOptions } from './types';

/**
 * SSE transport for Arazzo receive steps. It runs the CLI's own SSE executor
 * (shared streaming orchestrator, SSRF guard, header policy) for the life of
 * the subscription and buffers each event as a message whose `event` header
 * is the SSE event name and whose payload is the decoded `data`.
 */
export const ARAZZO_SSE_MAX_STREAM_MS = 10 * 60_000;

export function sseRequestFor(target: ArazzoMessageTarget): LoadedRequestOf<'sse'> {
  const base = target.serverUrl.replace(/\/+$/, '');
  const path = target.address.startsWith('/') ? target.address : `/${target.address}`;
  return {
    type: 'sse',
    relativePath: `arazzo/${target.source}${path}`,
    folderPath: [],
    request: {
      id: `arazzo-sse-${target.source}`,
      name: `receive ${base}${path}`,
      type: 'sse',
      url: `${base}${path}`,
      headers: [],
      params: [],
      auth: { type: 'none' },
      autoReconnect: false,
    },
  };
}

export async function subscribeSse(
  target: ArazzoMessageTarget,
  options: Pick<ExecuteOptions, 'allowLocalhost' | 'allowPrivateIps' | 'dispatcher'>,
  execute: typeof executeSse = executeSse,
  signal?: AbortSignal
): Promise<ArazzoSubscription> {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const buffered = createBufferedSubscription(() => {
    signal?.removeEventListener('abort', onAbort);
    controller.abort();
  });
  // Resolves once the stream answered 2xx, so an event that an earlier step
  // triggers cannot arrive before the subscription is listening.
  let opened!: () => void;
  const open = new Promise<void>((resolve) => {
    opened = resolve;
  });
  const run = execute(sseRequestFor(target), {
    vars: {},
    literal: true,
    timeoutMs: ARAZZO_SSE_MAX_STREAM_MS,
    allowLocalhost: options.allowLocalhost,
    ...(options.allowPrivateIps ? { allowPrivateIps: true } : {}),
    ...(options.dispatcher ? { dispatcher: options.dispatcher } : {}),
    signal: controller.signal,
    sseDurationMs: ARAZZO_SSE_MAX_STREAM_MS,
    sseStreamOnly: true,
    sseOnOpen: () => opened(),
    sseOnEvent: (event) =>
      buffered.push({
        headers: { event: event.event ?? 'message' },
        payload: decodeMessagePayload(event.data),
      }),
  });
  const ended = run.then(
    (outcome) => {
      const error = new Error(
        `SSE stream ${target.address} ${outcome.errorMessage ? `failed: ${outcome.errorMessage}` : 'ended.'}`
      );
      if (!controller.signal.aborted) buffered.fail(error);
      return error;
    },
    (error: unknown) => {
      const failure = error instanceof Error ? error : new Error(String(error));
      buffered.fail(failure);
      return failure;
    }
  );
  const first = await Promise.race([open.then(() => undefined), ended]);
  if (first instanceof Error) {
    await buffered.subscription.close();
    throw first;
  }
  return buffered.subscription;
}
