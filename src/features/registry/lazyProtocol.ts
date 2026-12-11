import { isChunkLoadError, offerReloadForStaleChunk } from './staleChunk';
import type { ProtocolModule, RunContext } from './types';

/**
 * The parts of a protocol module the app needs before the protocol is used:
 * metadata, request defaults, variable injection and the tab connection
 * binding. A protocol keeps them in its `protocolMeta.ts`, shared by the full
 * module and the registry entry; keep its imports light — it lands in the
 * entry chunk.
 */
export type ProtocolMeta = Omit<ProtocolModule, 'runRequest' | 'startStream'>;

export interface LazyProtocolSpec extends ProtocolMeta {
  /** Loads the full protocol module (transport, scripts, codecs). */
  load: () => Promise<ProtocolModule>;
  /** Whether the full module implements `startStream`. */
  streams?: boolean;
  /** Extra import attempts after the first failure (default 2). */
  retries?: number;
  /** Base backoff before a retry; doubles per attempt (default 400ms). */
  retryDelayMs?: number;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function abortError(signal: AbortSignal): unknown {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException('Request aborted', 'AbortError');
}

/**
 * Settles with `promise`, or rejects as soon as `signal` aborts, so Cancel
 * takes effect while the module is still loading. The load itself carries on
 * and is cached for the next run.
 */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

/**
 * A registry entry whose runtime loads on first use. `runRequest` and
 * `startStream` are already async, so callers see the same contract; the
 * module behind them is fetched as its own chunk instead of riding in the
 * entry. The import is retried with backoff (a flaky network often succeeds on
 * a second try), raced against the run's abort signal, and a failed load is not
 * cached, so the next call retries it. When the chunk is gone after a deploy,
 * the user is offered a reload.
 */
export function lazyProtocol({
  load,
  streams,
  retries = 2,
  retryDelayMs = 400,
  ...eager
}: LazyProtocolSpec): ProtocolModule {
  let pending: Promise<ProtocolModule> | undefined;
  const loadWithRetry = async (): Promise<ProtocolModule> => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await load();
      } catch (error) {
        if (attempt >= retries) throw error;
        await sleep(retryDelayMs * 2 ** attempt);
      }
    }
  };
  const loadModule = (signal: AbortSignal): Promise<ProtocolModule> => {
    // Already cancelled: don't start a load nobody waits for.
    if (signal.aborted) return Promise.reject(abortError(signal));
    pending ??= loadWithRetry().catch((error: unknown) => {
      pending = undefined;
      if (isChunkLoadError(error)) offerReloadForStaleChunk();
      throw error;
    });
    return raceAbort(pending, signal);
  };
  return {
    ...eager,
    runRequest: async (request, ctx) => (await loadModule(ctx.signal)).runRequest(request, ctx),
    ...(streams
      ? {
          startStream: async (request: unknown, ctx: RunContext) => {
            const module = await loadModule(ctx.signal);
            if (!module.startStream) {
              throw new Error(`Protocol ${module.id} does not support streaming`);
            }
            return module.startStream(request, ctx);
          },
        }
      : {}),
  };
}
