import type { GrpcResponse } from '@/types';

/**
 * Why a failed call failed, for the toast and the Trailers tab. Every transport
 * puts the server's `grpc-message` (or its own reason) in an `{ error }` body;
 * `grpcStatusText` alone is often just the status name.
 */
export function grpcFailureMessage(
  response: Pick<GrpcResponse, 'body' | 'grpcStatusText'>
): string {
  try {
    const error = (JSON.parse(response.body) as { error?: unknown } | null)?.error;
    if (typeof error === 'string' && error) return error;
  } catch {
    // Not JSON: fall through to the status.
  }
  return response.grpcStatusText || 'Unknown error';
}
