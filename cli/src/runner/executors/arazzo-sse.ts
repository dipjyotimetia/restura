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
  execute: typeof executeSse = executeSse
): Promise<ArazzoSubscription> {
  const controller = new AbortController();
  const buffered = createBufferedSubscription(() => controller.abort());
  const run = execute(sseRequestFor(target), {
    vars: {},
    timeoutMs: ARAZZO_SSE_MAX_STREAM_MS,
    allowLocalhost: options.allowLocalhost,
    ...(options.allowPrivateIps ? { allowPrivateIps: true } : {}),
    ...(options.dispatcher ? { dispatcher: options.dispatcher } : {}),
    signal: controller.signal,
    sseDurationMs: ARAZZO_SSE_MAX_STREAM_MS,
    sseOnEvent: (event) =>
      buffered.push({
        headers: { event: event.event ?? 'message' },
        payload: decodeMessagePayload(event.data),
      }),
  });
  void run.then(
    (outcome) => {
      if (!controller.signal.aborted && outcome.errorMessage) {
        buffered.fail(new Error(`SSE stream ${target.address} failed: ${outcome.errorMessage}`));
      }
    },
    (error: unknown) => buffered.fail(error instanceof Error ? error : new Error(String(error)))
  );
  return buffered.subscription;
}
