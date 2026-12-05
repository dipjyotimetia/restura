import type { GrpcResponse } from '@/types';

/** True for the `AbortError` a cancelled run rejects with (DOMException or Error). */
export function isAbortError(error: unknown): boolean {
  return (error instanceof Error || error instanceof DOMException) && error.name === 'AbortError';
}

/**
 * Run a unary call, retrying on a non-OK gRPC status up to `maxAttempts`.
 * Each attempt re-runs the full pipeline, so every attempt gets its own history
 * entry. `isCancelled` is checked after each retry delay: a Cancel pressed
 * while waiting has no in-flight call to abort, so the loop must stop itself.
 */
export async function runUnaryWithRetry<R extends { response: unknown }>(opts: {
  runOnce: () => Promise<R>;
  maxAttempts: number;
  delayMs: number;
  isCancelled: () => boolean;
  onRetry: (attempt: number) => void;
}): Promise<R> {
  let result = await opts.runOnce();
  for (
    let attempt = 2;
    attempt <= opts.maxAttempts && (result.response as GrpcResponse).grpcStatus !== 0;
    attempt++
  ) {
    if (opts.delayMs > 0) await new Promise((r) => setTimeout(r, opts.delayMs));
    if (opts.isCancelled()) throw new DOMException('Request aborted', 'AbortError');
    opts.onRetry(attempt);
    result = await opts.runOnce();
  }
  return result;
}
