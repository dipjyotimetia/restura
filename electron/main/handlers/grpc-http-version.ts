// Which HTTP version a desktop gRPC origin speaks. Native gRPC and bidirectional
// streaming need HTTP/2, but many Connect servers answer HTTP/1.1 only, and with
// http:// there is no ALPN to ask. So a Connect call goes out over HTTP/2 and,
// when the peer turns out not to speak it, once more over HTTP/1.1.
import { ConnectError } from '@connectrpc/connect';

export type GrpcHttpVersion = '2' | '1.1';

/**
 * True when the peer does not speak the HTTP version the attempt used. Each of
 * these fails before the peer could parse the request, so it never ran it and
 * sending it again is safe:
 *  - an HTTP/1.1 server answers the HTTP/2 preface with text ("Protocol error");
 *  - a TLS server without h2 refuses the ALPN offer;
 *  - an HTTP/2-only server answers an HTTP/1.1 request with a binary frame.
 */
export function isWrongHttpVersion(err: unknown): boolean {
  if (!(err instanceof ConnectError)) return false;
  const cause = err.cause as { code?: unknown; message?: unknown } | undefined;
  return (
    (cause?.code === 'ERR_HTTP2_ERROR' && cause.message === 'Protocol error') ||
    cause?.code === 'ERR_SSL_TLSV1_ALERT_NO_APPLICATION_PROTOCOL' ||
    cause?.code === 'HPE_INVALID_CONSTANT'
  );
}

/** The error text for a call that ended on {@link isWrongHttpVersion}. */
export function describeCallError(err: ConnectError): string {
  if (!isWrongHttpVersion(err)) return err.rawMessage;
  return (err.cause as { code?: string }).code === 'HPE_INVALID_CONSTANT'
    ? 'The server did not answer with HTTP/1.1'
    : 'The server does not speak HTTP/2, which this call needs';
}

// Origins whose last successful call was over HTTP/1.1, so the next one starts
// there (bounded, oldest out). Only an order: HTTP/2 stays the second attempt.
const HTTP1_ORIGINS_MAX = 100;
const http1Origins = new Set<string>();

export function prefersHttp1(baseUrl: string): boolean {
  return http1Origins.has(baseUrl);
}

export function noteHttpVersion(baseUrl: string, version: GrpcHttpVersion): void {
  http1Origins.delete(baseUrl);
  if (version !== '1.1') return;
  http1Origins.add(baseUrl);
  if (http1Origins.size > HTTP1_ORIGINS_MAX) {
    const oldest = http1Origins.values().next().value;
    if (oldest !== undefined) http1Origins.delete(oldest);
  }
}

export function resetHttpVersionsForTests(): void {
  http1Origins.clear();
}
