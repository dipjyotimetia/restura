/** The canonical URI of an AWS SigV4 request, shared by the web, CLI and desktop signers. */

/** RFC 3986 percent-encoding (encodeURIComponent leaves !'()* unescaped). */
export function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

/**
 * Services whose SigV4 canonical URI is the request path itself: encoded once,
 * not normalised (S3 object keys may legitimately contain `//` or `..`).
 * Every other AWS service normalises the path and encodes it again.
 */
const S3_SIGNING_SERVICES = new Set(['s3', 's3-object-lambda', 's3express']);

export function isS3SigningService(service: string): boolean {
  return S3_SIGNING_SERVICES.has(service.trim().toLowerCase());
}

/**
 * One path segment as S3 encodes it when it checks a signature: decoded, then
 * every byte but the unreserved ones escaped. A URL leaves `(`, `+`, `=`, `:` …
 * as typed, so the wire path alone does not match.
 */
function s3Segment(segment: string): string {
  try {
    return encodeRfc3986(decodeURIComponent(segment));
  } catch {
    // Not UTF-8: keep the escapes and encode the rest.
    return segment.replace(/%[0-9a-f]{2}|[^A-Za-z0-9\-._~]/gi, (match) =>
      match.length === 3 ? match.toUpperCase() : encodeRfc3986(match)
    );
  }
}

/**
 * Canonical URI for SigV4 from the wire path (`URL.pathname`, already
 * percent-encoded once). With `doubleEncode` (every service but S3) the path
 * is normalised — empty and `.` segments dropped, `..` resolved, a trailing
 * slash kept — then URI-encoded again with `/` preserved. This is
 * `@smithy/signature-v4`'s `getCanonicalPath`, which the desktop signer uses,
 * so web, desktop and CLI sign the same bytes. For S3 see {@link s3Segment}.
 */
export function canonicalSigV4Uri(path: string, doubleEncode: boolean): string {
  if (!doubleEncode) return path.split('/').map(s3Segment).join('/');
  const segments: string[] = [];
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') segments.pop();
    else segments.push(segment);
  }
  const trailing = segments.length > 0 && path.endsWith('/') ? '/' : '';
  const normalized = `${path.startsWith('/') ? '/' : ''}${segments.join('/')}${trailing}`;
  return encodeRfc3986(normalized).replace(/%2F/g, '/');
}
