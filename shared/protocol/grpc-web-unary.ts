/**
 * Unary reply cardinality for the gRPC-Web relay callers (renderer and CLI).
 * Kept apart from `grpc-web-proxy.ts` so the renderer can use it without
 * bundling the relay core.
 */
import { GrpcStatusCode, GrpcStatusCodeName } from './grpc-status';
import type { GrpcWebEndEvent } from './grpc-web-proxy';

/** connect-es's wording for a unary reply with no message. */
export const UNARY_MISSING_OUTPUT_MESSAGE =
  'protocol error: missing output message for unary method';
/** connect-es's wording for a unary reply with more than one message. */
export const UNARY_EXTRA_OUTPUT_MESSAGE =
  'protocol error: received extra output message for unary method';

/**
 * A unary call answers with exactly one message. Apply connect-es's rule (the
 * desktop transport) to a relayed unary result so web and CLI fail where
 * desktop does: a second message is UNIMPLEMENTED whatever the final status
 * (connect-es throws as it reads it), and an OK end with no message is
 * UNIMPLEMENTED. Trailers and size are kept.
 */
export function enforceUnaryCardinality(
  end: GrpcWebEndEvent,
  messageCount: number
): GrpcWebEndEvent {
  const fail = (grpcMessage: string): GrpcWebEndEvent => ({
    type: 'end',
    grpcStatus: GrpcStatusCode.UNIMPLEMENTED,
    grpcStatusText: GrpcStatusCodeName[GrpcStatusCode.UNIMPLEMENTED] ?? 'UNIMPLEMENTED',
    grpcMessage,
    trailers: end.trailers,
    size: end.size,
  });
  if (messageCount > 1) return fail(UNARY_EXTRA_OUTPUT_MESSAGE);
  if (messageCount === 0 && end.grpcStatus === GrpcStatusCode.OK) {
    return fail(UNARY_MISSING_OUTPUT_MESSAGE);
  }
  return end;
}
