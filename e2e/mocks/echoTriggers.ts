/**
 * Testing aids of `echo.v1.EchoService`, shared by the Connect mock
 * (`grpcServer.ts`) and the public echo Worker (`echo/handlers/connect.ts`).
 * Runs in a Worker, so no Node imports. The native dev server is plain .mjs and
 * keeps its own copy: `scripts/grpc-dev-server.mjs`.
 */
import { Code, ConnectError, type HandlerContext } from '@connectrpc/connect';
import { EchoReplySchema } from './proto/gen/echo_pb';

/**
 * Magic message values that drive the server into specific error paths
 * without changing the proto. Tests reference these via `FAIL_TRIGGERS.X`
 * (typed const) so a typo is a compile error rather than a silent
 * happy-path. `slowMessage(ms, body)` produces the corresponding control
 * string for delay-based tests.
 */
export const FAIL_TRIGGERS = {
  NotFound: 'FAIL_NOT_FOUND',
  InvalidArgument: 'FAIL_INVALID_ARGUMENT',
  PermissionDenied: 'FAIL_PERMISSION_DENIED',
  Unauthenticated: 'FAIL_UNAUTHENTICATED',
  ResourceExhausted: 'FAIL_RESOURCE_EXHAUSTED',
  Internal: 'FAIL_INTERNAL',
  Unavailable: 'FAIL_UNAVAILABLE',
  DeadlineExceeded: 'FAIL_DEADLINE_EXCEEDED',
  Unimplemented: 'FAIL_UNIMPLEMENTED',
  /** FAILED_PRECONDITION carrying a google.rpc.Status detail (an EchoReply). */
  WithDetails: 'FAIL_WITH_DETAILS',
} as const;

const ERROR_TRIGGERS = new Map<string, Code>([
  [FAIL_TRIGGERS.NotFound, Code.NotFound],
  [FAIL_TRIGGERS.InvalidArgument, Code.InvalidArgument],
  [FAIL_TRIGGERS.PermissionDenied, Code.PermissionDenied],
  [FAIL_TRIGGERS.Unauthenticated, Code.Unauthenticated],
  [FAIL_TRIGGERS.ResourceExhausted, Code.ResourceExhausted],
  [FAIL_TRIGGERS.Internal, Code.Internal],
  [FAIL_TRIGGERS.Unavailable, Code.Unavailable],
  [FAIL_TRIGGERS.DeadlineExceeded, Code.DeadlineExceeded],
  [FAIL_TRIGGERS.Unimplemented, Code.Unimplemented],
]);

export function slowMessage(ms: number, body: string): string {
  return `SLOW_${ms}:${body}`;
}

const MAX_DELAY_MS = 5_000;

/** `SLOW_<ms>:<body>` gives the delay before each reply; any other message has none. */
export function slowSpec(message: string): { delayMs: number; body: string } {
  const match = /^SLOW_(\d+):(.*)$/s.exec(message);
  if (!match) return { delayMs: 0, body: message };
  return { delayMs: Math.min(Number(match[1]), MAX_DELAY_MS), body: match[2] ?? '' };
}

export function throwIfTriggered(message: string): void {
  if (message === FAIL_TRIGGERS.WithDetails) {
    // Rich error details: a schema type the client must decode with its own
    // registry (grpc-status-details-bin on gRPC / gRPC-Web, JSON on Connect).
    throw new ConnectError(
      'mock-server triggered FAIL_WITH_DETAILS',
      Code.FailedPrecondition,
      undefined,
      [{ desc: EchoReplySchema, value: { message: 'detail', index: 7 } }]
    );
  }
  const code = ERROR_TRIGGERS.get(message);
  if (code !== undefined) {
    throw new ConnectError(`mock-server triggered ${message}`, code);
  }
}

type EchoContext = Pick<HandlerContext, 'requestHeader' | 'responseHeader' | 'responseTrailer'>;

/** Mirrors every inbound `x-echo-*` header onto the response headers. */
export function mirrorMetadata(ctx: EchoContext): void {
  for (const [name, value] of ctx.requestHeader) {
    if (name.toLowerCase().startsWith('x-echo-')) ctx.responseHeader.set(name, value);
  }
}

/** Sets the `x-echo-count` trailer, which ends a successful call. */
export function setCountTrailer(ctx: EchoContext, count: number): void {
  ctx.responseTrailer.set('x-echo-count', String(count));
}
