/**
 * Give a scheme-less request URL the scheme a send defaults to: `http://` for a
 * loopback / unspecified host (localhost, 127.x, [::1], 0.0.0.0, with or without a
 * port), `https://` for anything else. A URL that already has a `scheme://` is
 * returned unchanged. `localhost:3000/x` is host:port, not a "localhost:" scheme.
 */
const HAS_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
// The host part of a scheme-less URL: optional userinfo@, then the host up to :port, / ? or #.
const LOCAL_HOST =
  /^(?:[^/?#@]*@)?(?:localhost|127(?:\.\d{1,3}){3}|\[::1\]|0\.0\.0\.0)(?::\d*)?(?:[/?#]|$)/i;

export function withDefaultScheme(url: string): string {
  if (HAS_SCHEME.test(url)) return url;
  const trimmed = url.trimStart();
  if (HAS_SCHEME.test(trimmed)) return trimmed;
  return `${LOCAL_HOST.test(trimmed) ? 'http' : 'https'}://${trimmed}`;
}

/** {@link withDefaultScheme}, except that a blank URL stays blank for the caller to report. */
export function withStreamScheme(url: string): string {
  return url.trim() === '' ? url : withDefaultScheme(url);
}

/** {@link withStreamScheme} for a WebSocket: `ws` where a send uses `http`, `wss` for `https`. */
export function withWebSocketScheme(url: string): string {
  return HAS_SCHEME.test(url.trimStart()) ? url : withStreamScheme(url).replace(/^http/, 'ws');
}
