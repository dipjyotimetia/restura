// Leading headers of a failed gRPC call. connect only reports them for a call that
// succeeds: an error carries one `metadata` bag with trailers and headers mixed, so
// a failed call showed its leading metadata as trailers.
import type { IncomingHttpHeaders } from 'node:http2';
import { Http2SessionManager } from '@connectrpc/connect-node';

export type LeadingHeadersSink = (headers: Record<string, string>) => void;

function toRecord(headers: IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || name.startsWith(':')) continue;
    out[name] = Array.isArray(value) ? value.join(', ') : String(value);
  }
  return out;
}

/** connect-node's own session manager, plus a report of each response's header block. */
export class ReportingSessionManager extends Http2SessionManager {
  private readonly onLeadingHeaders: LeadingHeadersSink;

  constructor(
    onLeadingHeaders: LeadingHeadersSink,
    ...args: ConstructorParameters<typeof Http2SessionManager>
  ) {
    super(...args);
    this.onLeadingHeaders = onLeadingHeaders;
  }

  override async request(
    ...args: Parameters<Http2SessionManager['request']>
  ): ReturnType<Http2SessionManager['request']> {
    const stream = await super.request(...args);
    stream.once('response', (headers) => this.onLeadingHeaders(toRecord(headers)));
    return stream;
  }
}

/**
 * Split a failed call's metadata back into headers and trailers, given the
 * leading headers seen on the wire. A key sent in both holds "trailer, header"
 * (connect appends). A trailers-only response has a single block, which is the
 * trailers. With no headers seen (gRPC-Web over HTTP/1.1) it all counts as trailers.
 */
export function splitErrorMetadata(
  metadata: Headers,
  leading: Record<string, string>
): { headers: Record<string, string>; trailers: Record<string, string> } {
  const trailersOnly = 'grpc-status' in leading;
  // A Connect unary response carries its trailers as `trailer-*` headers.
  const headers = Object.fromEntries(
    Object.entries(trailersOnly ? {} : leading).filter(([key]) => !key.startsWith('trailer-'))
  );
  const trailers: Record<string, string> = {};
  metadata.forEach((value, key) => {
    const header = headers[key];
    if (header === undefined) trailers[key] = value;
    else if (value.endsWith(`, ${header}`)) trailers[key] = value.slice(0, -header.length - 2);
    else if (value !== header) trailers[key] = value;
  });
  return { headers, trailers };
}
