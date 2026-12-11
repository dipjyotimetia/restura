import type { RequestRunResult } from '../reporters/types.js';
import type { ExecuteOutcome } from './executors/types.js';

/**
 * The protocol-specific fields of an outcome a request result carries: the
 * gRPC status (with error details, #1100), a gRPC server stream's counts
 * (#1099; its messages go to test scripts, never into reports) and SSE /
 * WebSocket events.
 */
export function protocolResultFields(
  outcome: ExecuteOutcome
): Pick<RequestRunResult, 'grpcStatus' | 'grpcStream' | 'streamEvents'> {
  const stream = outcome.grpcStream;
  return {
    ...(outcome.grpcStatus ? { grpcStatus: outcome.grpcStatus } : {}),
    ...(stream
      ? {
          grpcStream: {
            received: stream.received,
            retained: stream.retained,
            dropped: stream.dropped,
          },
        }
      : {}),
    ...(outcome.streamEvents ? { streamEvents: outcome.streamEvents } : {}),
  };
}
