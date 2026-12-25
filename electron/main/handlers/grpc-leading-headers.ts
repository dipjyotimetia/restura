// Leading headers of a failed gRPC call. connect only reports them for a call that
// succeeds: an error carries one `metadata` bag with trailers and headers mixed, so
// a failed call showed its leading metadata as trailers. `GrpcSessionManager` reports them.
export type LeadingHeadersSink = (headers: Record<string, string>) => void;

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
