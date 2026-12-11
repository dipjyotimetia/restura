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
}

/**
 * A registry entry whose runtime loads on first use. `runRequest` and
 * `startStream` are already async, so callers see the same contract; the
 * module behind them is fetched as its own chunk instead of riding in the
 * entry. A failed load is not cached, so the next call retries the import.
 */
export function lazyProtocol({ load, streams, ...eager }: LazyProtocolSpec): ProtocolModule {
  let pending: Promise<ProtocolModule> | undefined;
  const loadModule = (): Promise<ProtocolModule> => {
    pending ??= load().catch((error: unknown) => {
      pending = undefined;
      throw error;
    });
    return pending;
  };
  return {
    ...eager,
    runRequest: async (request, ctx) => (await loadModule()).runRequest(request, ctx),
    ...(streams
      ? {
          startStream: async (request: unknown, ctx: RunContext) => {
            const module = await loadModule();
            if (!module.startStream) {
              throw new Error(`Protocol ${module.id} does not support streaming`);
            }
            return module.startStream(request, ctx);
          },
        }
      : {}),
  };
}
